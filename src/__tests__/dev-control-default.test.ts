// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { describe, it, expect, vi, afterEach } from "vitest";

import type { ChildProcess } from "node:child_process";
import type * as ExecModule from "../lib/exec";
import type { SpawnedCli } from "../lib/exec";

const spawned: ChildProcess[] = [];
const cliArgsSeen: string[][] = [];

function fakeCli(): SpawnedCli {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-fake-cli-"));
  const logPath = path.join(logDir, "session.log");
  const fd = fs.openSync(logPath, "a");
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{}, 60000)"], {
    stdio: ["ignore", fd, fd],
  });
  fs.closeSync(fd);
  spawned.push(child);

  return {
    child,
    logPath,
    readOutput: () => {
      try {
        return fs.readFileSync(logPath, "utf8");
      } catch {
        return "";
      }
    },
  };
}

vi.mock("../lib/exec", async (importOriginal) => {
  const actual = await importOriginal<typeof ExecModule>();

  return {
    ...actual,
    spawnExtensionCli: (args: string[]) => {
      cliArgsSeen.push(args);

      return fakeCli();
    },
  };
});

const dev = await import("../tools/dev");
const { removeSession } = await import("../lib/process-manager");

const tmpDirs: string[] = [];

function tmpProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dev-control-"));
  tmpDirs.push(dir);

  return dir;
}

afterEach(() => {
  cliArgsSeen.length = 0;

  for (const child of spawned.splice(0)) {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  }

  for (const dir of tmpDirs.splice(0)) {
    try {
      removeSession(dir, "chrome");
      removeSession(dir, "firefox");
    } catch {
    }

    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("extension_dev carries the control channel unless asked not to", () => {
  it("passes --allow-control on a plain call, reports the control verbs unlocked, names the production build it compiles over and the project's dev script for that browser", async () => {
    const project = tmpProject();
    fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ scripts: { "dev:firefox": "extension dev --browser=firefox", "dev:chrome": "extension dev --browser=chrome" } }));
    fs.mkdirSync(path.join(project, "dist", "chrome"), { recursive: true });
    fs.writeFileSync(path.join(project, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "P", version: "1.0.0" }));
    const builtAt = fs.statSync(path.join(project, "dist", "chrome", "manifest.json")).mtime.toISOString();

    const result = JSON.parse(await dev.handler({ wait: false, projectPath: project }));
    const productionNote = result.warnings.find((line: string) => line.includes("production build"));

    expect(productionNote).toContain(`dist/chrome held the production build from ${builtAt}`);
    expect(productionNote).toContain('run extension_build with browser: "chrome" again');

    expect(result.status).toBe("started");
    expect(cliArgsSeen[0]).toContain("--allow-control");
    expect(cliArgsSeen[0]).not.toContain("--allow-eval");
    expect(result.value.capabilities).toMatchObject({
      allowControl: true,
      allowEval: false,
      unlocked: "storage, reload, open, dom_snapshot",
    });

    expect(result.hint).not.toMatch(/Control channel is OFF/);
    expect(result.value.runCommand).toBe("npm run dev:chrome");
    expect(result.hint).toContain("Without this server, a person runs `npm run dev:chrome`, which opens chrome with the extension loaded.");
  }, 15_000);

  it("passes no control flag and reports the session read-only when allowControl is false", async () => {
    const project = tmpProject();

    const result = JSON.parse(await dev.handler({ wait: false, projectPath: project, allowControl: false }));

    expect(result.status).toBe("started");
    expect(cliArgsSeen[0]).not.toContain("--allow-control");
    expect(cliArgsSeen[0]).not.toContain("--allow-eval");
    expect(result.value.capabilities).toMatchObject({
      allowControl: false,
      allowEval: false,
      unlocked: "none (read-only: logs, inspect, wait, doctor)",
    });

    expect(result.hint).toMatch(/Control channel is OFF/);
    expect(result.hint).toMatch(/allowControl: false/);
  }, 15_000);

  it("passes both flags when allowEval is true, since eval implies control", async () => {
    const project = tmpProject();

    const result = JSON.parse(await dev.handler({ wait: false, projectPath: project, allowEval: true }));

    expect(result.status).toBe("started");
    expect(cliArgsSeen[0]).toContain("--allow-control");
    expect(cliArgsSeen[0]).toContain("--allow-eval");
    expect(result.value.capabilities).toMatchObject({
      allowControl: true,
      allowEval: true,
      unlocked: "storage, reload, open, dom_snapshot, eval",
    });
  }, 15_000);

  it("1988: says up front that a Firefox MV3 session refuses a content eval and that page reads the same DOM", async () => {
    const project = tmpProject();
    fs.writeFileSync(path.join(project, "package.json"), "{}");
    fs.writeFileSync(path.join(project, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "P", version: "1.0.0", content_scripts: [{ matches: ["<all_urls>"], js: ["content.js"] }] }));

    const result = JSON.parse(await dev.handler({ wait: false, projectPath: project, browser: "firefox", allowEval: true }));

    expect(result.value.capabilities.unlocked).toBe(
      'storage, reload, open, dom_snapshot, eval (context "content" is refused on Firefox MV3, whose policy forbids eval of a string in the content-script world; context "page" with the same url reads the same DOM)',
    );
  }, 15_000);

  it("hands the engine the polyfill choice either way and nothing when unset, since 4.1.40 leaves it off unless asked", async () => {
    await dev.handler({ wait: false, projectPath: tmpProject() });
    await dev.handler({ wait: false, projectPath: tmpProject(), polyfill: true });
    await dev.handler({ wait: false, projectPath: tmpProject(), polyfill: false });

    expect(cliArgsSeen[0]).not.toContain("--polyfill");
    expect(cliArgsSeen[1].slice(cliArgsSeen[1].indexOf("--polyfill"), cliArgsSeen[1].indexOf("--polyfill") + 2)).toEqual(["--polyfill", "true"]);
    expect(cliArgsSeen[2].slice(cliArgsSeen[2].indexOf("--polyfill"), cliArgsSeen[2].indexOf("--polyfill") + 2)).toEqual(["--polyfill", "false"]);
  }, 15_000);
});
