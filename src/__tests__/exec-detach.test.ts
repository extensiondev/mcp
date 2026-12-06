import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { describe, it, expect, afterEach, vi } from "vitest";

import { lineBreakRefusal, runExtensionCli, runPackageInstall, spawnExtensionCli, type SpawnedCli } from "../lib/exec";


const cleanups: Array<() => void> = [];
let live: SpawnedCli | undefined;

function fakeProject(binScript: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-exec-detach-"));
  const binDir = path.join(dir, "node_modules", ".bin");
  fs.mkdirSync(binDir, { recursive: true });
  const bin = path.join(binDir, "extension");
  fs.writeFileSync(bin, `#!/bin/sh\n${binScript}\n`);
  fs.chmodSync(bin, 0o755);
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

afterEach(() => {
  if (live?.child.pid) {
    try {
      process.kill(-live.child.pid, "SIGKILL");
    } catch {
      try {
        live.child.kill("SIGKILL");
      } catch {
      }
    }
  }

  live = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0)) fn();
});

const posixOnly = process.platform === "win32" ? it.skip : it;

function nodeLauncher(dir: string, name: string, script: string): string {
  const launcher = path.join(dir, process.platform === "win32" ? `${name}.cmd` : name);

  fs.writeFileSync(
    launcher,
    process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
    { mode: 0o755 },
  );

  return launcher;
}

function argvEcho(dir: string): string {
  const script = path.join(dir, "argv.cjs");

  fs.writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");

  return script;
}

function projectWithEngine(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-exec-engine-"));
  const engineDir = path.join(dir, "node_modules", "extension");
  const binDir = path.join(dir, "node_modules", ".bin");

  fs.mkdirSync(engineDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(engineDir, "package.json"), JSON.stringify({ name: "extension", bin: { extension: "argv.cjs" } }));
  nodeLauncher(binDir, "extension", argvEcho(engineDir));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

describe("arguments that cmd.exe would reparse", () => {
  it("hands a project's engine a multi-line expression and shell characters exactly as given", async () => {
    const project = projectWithEngine();
    const args = ["eval", "const a = 1;\nconst b = \"x & y\";\r\na + b", project, "--context", "background"];

    const result = await runExtensionCli(args, { cwd: project, timeoutMs: 10_000 });

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(args);
  });

  it("passes a workspace member's folder name to the package manager as one argument", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-exec-install-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const manager = nodeLauncher(dir, "fake-pm", argvEcho(dir));
    const args = ["install", "--ignore-scripts", "--filter", "{apps/a & b (c) ^d}..."];

    const result = await runPackageInstall(manager, args, { cwd: dir, timeoutMs: 10_000 });

    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toEqual(args);
  });

  it("refuses a line break before starting a Windows batch file, and nowhere else", () => {
    const multiLine = ["eval", "1\n+ 1"];

    expect(lineBreakRefusal("npx", multiLine, "win32")).toMatch(/line break.*cmd\.exe.*one line/);
    expect(lineBreakRefusal("C:\\proj\\node_modules\\.bin\\extension.CMD", ["eval", "1\r+ 1"], "win32")).toMatch(/line break/);
    expect(lineBreakRefusal("C:\\proj\\node_modules\\.bin\\extension.cmd", ["eval", "1 + 1"], "win32")).toBeNull();
    expect(lineBreakRefusal("C:\\nodejs\\node.exe", multiLine, "win32")).toBeNull();
    expect(lineBreakRefusal("npx", multiLine, "linux")).toBeNull();
  });
});

describe("spawnExtensionCli detach contract", () => {
  posixOnly("gives the child file-backed stdio, not pipes", async () => {
    const project = fakeProject('echo "session log line"; sleep 60');
    live = spawnExtensionCli(["dev", project], { projectDir: project });

    expect(live.child.stdout).toBeNull();
    expect(live.child.stderr).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(live.readOutput()).toContain("session log line");
    expect(fs.readFileSync(live.logPath, "utf8")).toContain("session log line");
  });

  posixOnly("puts the child in its own process group", async () => {
    const project = fakeProject("sleep 60");
    live = spawnExtensionCli(["dev", project], { projectDir: project });
    const pid = live.child.pid!;

    const pgid = Number(
      execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], {
        encoding: "utf8",
      }).trim(),
    );
    const ownPgid = Number(
      execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], {
        encoding: "utf8",
      }).trim(),
    );
    expect(pgid).toBe(pid);
    expect(pgid).not.toBe(ownPgid);
  });

  posixOnly(
    "survives a spawn failure instead of crashing the server on an unhandled error event",
    async () => {
      const previousPath = process.env.PATH;
      process.env.PATH = "/nonexistent-mcp-test-bin";

      try {
        const spawned = spawnExtensionCli(["--version"]);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(spawned.child.pid).toBeUndefined();
        expect(spawned.spawnError?.()).toBeInstanceOf(Error);
      } finally {
        process.env.PATH = previousPath;
      }
    },
  );
});

describe("runExtensionCli outer kill timer", () => {
  posixOnly(
    "says when it was the one that killed the run",
    async () => {
      const project = fakeProject("sleep 30");
      const started = Date.now();

      const result = await runExtensionCli(["build", project], {
        cwd: project,
        timeoutMs: 200,
      });

      expect(Date.now() - started).toBeLessThan(12_000);
      expect(result.code).toBeNull();
      expect(result.timedOut).toBe(true);
      expect(result.signal).toBe("SIGTERM");
    },
    20_000,
  );

  posixOnly(
    "signals nothing once the run it stopped has closed",
    async () => {
      const project = fakeProject("sleep 30");
      let pid = 0;

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      const pending = runExtensionCli(["build", project], { cwd: project, timeoutMs: 200, onSpawn: (spawned) => (pid = spawned) });

      vi.advanceTimersByTime(5_200);

      expect((await pending).signal).toBe("SIGTERM");

      const signalled = vi.spyOn(process, "kill");

      vi.advanceTimersByTime(60_000);

      expect(signalled.mock.calls.filter(([target]) => target === pid)).toEqual([]);
    },
    20_000,
  );

  posixOnly("returns the end of a package manager's output, never the whole of a long one", async () => {
    const dir = fakeProject("exit 0");
    const manager = path.join(dir, "prints-a-lot");
    fs.writeFileSync(manager, "#!/bin/sh\nhead -c 300000 /dev/zero | tr '\\0' x\necho\necho npm error the registry refused\nexit 1\n", { mode: 0o755 });

    const result = await runPackageInstall(manager, ["install"], { cwd: dir, timeoutMs: 10_000 });

    expect(result.code).toBe(1);
    expect(result.output.length).toBeLessThanOrEqual(64 * 1024);
    expect(result.output.endsWith("npm error the registry refused\n")).toBe(true);
  });

  posixOnly(
    "941: leaves the run alive past its budget when leaveRunning says so, and names its pid",
    async () => {
      const project = fakeProject('echo "Installing the project dependencies with npm"; sleep 60');
      const asked: number[] = [];

      const result = await runExtensionCli(["build", project], {
        cwd: project,
        timeoutMs: 200,
        leaveRunning: (pid) => {
          asked.push(pid);

          return true;
        },
      });
      const pid = result.leftRunningPid!;

      cleanups.push(() => {
        try {
          execFileSync("pkill", ["-P", String(pid)]);
        } catch {
        }

        try {
          process.kill(pid, "SIGKILL");
        } catch {
        }
      });

      expect(result).toMatchObject({ code: null, timedOut: true, signal: null });
      expect(asked).toEqual([pid]);
      expect(result.stdout).toContain("Installing the project dependencies");
      expect(() => process.kill(pid, 0)).not.toThrow();
    },
    20_000,
  );

  posixOnly(
    "gives the engine's own --timeout envelope headroom to land before the SIGTERM",
    async () => {
      const project = fakeProject('sleep 1.5; echo "engine timeout frame"');

      const result = await runExtensionCli(["eval", "1"], {
        cwd: project,
        timeoutMs: 500,
      });

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("engine timeout frame");
    },
    15_000,
  );
});
