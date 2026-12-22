import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import {
  describeExtensionInvocation,
  resolveExtensionInvocation,
  runExtensionCli,
  spawnExtensionCli,
  type SpawnedCli,
} from "../lib/exec";
import { engineUpgradeCommand, readProjectEngine, runningEngine } from "../lib/project-engine-check";
import { shellPath } from "../lib/shell-words";

const cleanups: Array<() => void> = [];
const NPX_CLI = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js");
const startsThroughNpxCli = process.platform === "win32" && fs.existsSync(NPX_CLI);

function npxFallback(spec: string): { command: string; prefixArgs: string[] } {
  return startsThroughNpxCli ? { command: process.execPath, prefixArgs: [NPX_CLI, spec] } : { command: "npx", prefixArgs: [spec] };
}

let live: SpawnedCli | undefined;

function fakeProject(binScript: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-exec-cwd-"));
  const binDir = path.join(dir, "node_modules", ".bin");
  fs.mkdirSync(binDir, { recursive: true });
  const bin = path.join(binDir, "extension");
  fs.writeFileSync(bin, `#!/bin/sh\n${binScript}\n`);
  fs.chmodSync(bin, 0o755);

  if (process.platform === "win32") {
    fs.writeFileSync(path.join(binDir, "extension.cmd"), "@echo off\r\n");
  }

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
  for (const fn of cleanups.splice(0)) fn();
});

const posixOnly = process.platform === "win32" ? it.skip : it;

describe("the engine runs in the project, not where the MCP client started the server", () => {
  posixOnly("spawns the dev CLI with the project as its working directory", async () => {
    const project = fakeProject('pwd; sleep 30');
    live = spawnExtensionCli(["dev", project], { projectDir: project });
    await new Promise((resolve) => setTimeout(resolve, 400));

    const printed = live.readOutput().trim().split("\n")[0];

    expect(fs.realpathSync(printed)).toBe(fs.realpathSync(project));
    expect(printed).not.toBe(process.cwd());
  });

  posixOnly("keeps the engine's info lines whatever level the shell asks for, and leaves debug on", async () => {
    const project = fakeProject('echo "$EXTENSION_VERBOSITY"');
    cleanups.push(() => vi.unstubAllEnvs());

    vi.stubEnv("EXTENSION_VERBOSITY", "silent");
    expect((await runExtensionCli(["build"], { cwd: project })).stdout.trim()).toBe("info");

    vi.stubEnv("EXTENSION_DEBUG", "1");
    expect((await runExtensionCli(["build"], { cwd: project })).stdout.trim()).toBe("debug");
  });

  it("names the project's own engine when the project has one", () => {
    const project = fakeProject("exit 0");

    expect(describeExtensionInvocation(project)).toContain("the project's own Extension.js");
    expect(describeExtensionInvocation(project)).toContain(path.join("node_modules", ".bin", "extension"));
  });

  it("names the pinned engine when the project has none", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-exec-cwd-bare-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const described = describeExtensionInvocation(dir);
    const { command, prefixArgs } = resolveExtensionInvocation(dir);

    expect({ command, prefixArgs }).toEqual(npxFallback(prefixArgs[prefixArgs.length - 1]!));
    expect(prefixArgs[prefixArgs.length - 1]).toMatch(/^extension@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
    expect(described).toBe(`${command} ${prefixArgs.join(" ")} (this server's pinned engine; the project has no node_modules/.bin/extension)`);
  });
});

describe("a manifest subfolder or a built folder runs the engine installed at the package root", () => {
  posixOnly("walks up the node_modules folders to the nearest installed extension and names it", () => {
    const root = fakeProject("exit 0");
    const engineDir = path.join(root, "node_modules", "extension");
    fs.mkdirSync(engineDir, { recursive: true });
    fs.writeFileSync(path.join(engineDir, "package.json"), JSON.stringify({ name: "extension", version: "9.9.9-local.1" }));

    for (const folder of [path.join(root, "apps"), path.join(root, "ex-out", "edge")]) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "x", version: "1.0.0" }));

      expect(resolveExtensionInvocation(folder)).toEqual({ command: path.join(root, "node_modules", ".bin", "extension"), prefixArgs: [] });
      expect(readProjectEngine(folder)?.version).toBe("9.9.9-local.1");
      expect(runningEngine(folder)).toEqual({ source: "project", version: "9.9.9-local.1", path: fs.realpathSync(engineDir) });
      expect(engineUpgradeCommand(folder, "9.9.9")).toBe(`(cd ${shellPath(root)} && npm i -D extension@9.9.9)`);
    }
  });
});

describe("the npx fallback takes its version from the pin or the override", () => {
  it("EXTENSION_MCP_CLI_VERSION overrides the npx pin", () => {
    const prev = process.env.EXTENSION_MCP_CLI_VERSION;
    process.env.EXTENSION_MCP_CLI_VERSION = "9.9.9-skewtest.1";

    try {
      expect(resolveExtensionInvocation()).toEqual(npxFallback("extension@9.9.9-skewtest.1"));
    } finally {
      if (prev === undefined) delete process.env.EXTENSION_MCP_CLI_VERSION;
      else process.env.EXTENSION_MCP_CLI_VERSION = prev;
    }
  });

  it.runIf(process.platform === "win32")("starts npx on Windows through the npx-cli.js Node ships beside it, never through npx.cmd", () => {
    expect(fs.existsSync(NPX_CLI)).toBe(true);
    expect(resolveExtensionInvocation()).toMatchObject({ command: process.execPath, prefixArgs: [NPX_CLI, expect.stringMatching(/^extension@\d+\.\d+\.\d+/)] });
  });

  it("falls back to bare npx when Node ships no npx-cli.js", () => {
    const exists = fs.existsSync;
    const spy = vi.spyOn(fs, "existsSync").mockImplementation((file) => file !== NPX_CLI && exists(file));
    const prev = process.env.EXTENSION_MCP_CLI_VERSION;
    process.env.EXTENSION_MCP_CLI_VERSION = "9.9.9-skewtest.1";

    try {
      expect(resolveExtensionInvocation()).toEqual({ command: "npx", prefixArgs: ["extension@9.9.9-skewtest.1"] });
    } finally {
      spy.mockRestore();
      if (prev === undefined) delete process.env.EXTENSION_MCP_CLI_VERSION;
      else process.env.EXTENSION_MCP_CLI_VERSION = prev;
    }
  });
});

describe("1326: the pinned engine in the npx cache starts without the registry", () => {
  function withEnv(vars: Record<string, string>): void {
    const prev = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
    Object.assign(process.env, vars);
    cleanups.push(() => {
      for (const [key, value] of Object.entries(prev)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
  }

  function npxCache(spec: string, installed: string, finished = true): string {
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-npx-cache-"));
    cleanups.push(() => fs.rmSync(cache, { recursive: true, force: true }));
    const folder = path.join(cache, "_npx", createHash("sha512").update(spec).digest("hex").slice(0, 16));
    const engine = path.join(folder, "node_modules", "extension");
    fs.mkdirSync(path.join(engine, "bin"), { recursive: true });
    fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ _npx: { packages: [spec] } }));

    if (finished) fs.writeFileSync(path.join(folder, "node_modules", ".package-lock.json"), "{}");

    fs.writeFileSync(path.join(engine, "package.json"), JSON.stringify({ name: "extension", version: installed, bin: { extension: "./bin/extension.cjs" } }));
    fs.writeFileSync(path.join(engine, "bin", "extension.cjs"), `console.log("cached " + ${JSON.stringify(installed)} + " " + process.argv.slice(2).join(" "))\n`);

    return cache;
  }

  it("runs the cached engine directly, and npx when the cache does not hold exactly the pin", async () => {
    withEnv({ EXTENSION_MCP_CLI_VERSION: "9.9.9-offline.1", npm_config_cache: npxCache("extension@9.9.9-offline.1", "9.9.9-offline.1") });

    const invocation = resolveExtensionInvocation();
    expect(invocation.command).toBe(process.execPath);
    expect(invocation.pinnedVersion).toBe("9.9.9-offline.1");
    expect(describeExtensionInvocation()).toContain("extension@9.9.9-offline.1 from the npm cache");

    const result = await runExtensionCli(["--version"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe("cached 9.9.9-offline.1 --version");

    process.env.npm_config_cache = npxCache("extension@9.9.9-offline.1", "9.9.8");
    expect(resolveExtensionInvocation()).toEqual(npxFallback("extension@9.9.9-offline.1"));

    process.env.npm_config_cache = npxCache("extension@9.9.9-offline.1", "9.9.9-offline.1", false);
    expect(resolveExtensionInvocation()).toEqual(npxFallback("extension@9.9.9-offline.1"));

    withEnv({ EXTENSION_MCP_CLI_VERSION: "latest", npm_config_cache: npxCache("extension@latest", "9.9.9-offline.1") });
    expect(resolveExtensionInvocation()).toEqual(npxFallback("extension@latest"));
  });
});

describe("908: a spawn the operating system refuses leaves nothing behind", () => {
  function privateTmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-exec-tmp-"));
    const prev = process.env.TMPDIR;
    process.env.TMPDIR = dir;
    cleanups.push(() => {
      if (prev === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = prev;

      fs.rmSync(dir, { recursive: true, force: true });
    });

    return dir;
  }

  posixOnly("runExtensionCli rejects with the system's error and removes its capture folder", async () => {
    const project = fakeProject("exit 0");
    const tmp = privateTmp();

    await expect(runExtensionCli(["build", "a\u0000b"], { cwd: project })).rejects.toMatchObject({ code: "ERR_INVALID_ARG_VALUE" });
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  posixOnly("spawnExtensionCli throws the system's error and removes its log folder", () => {
    const project = fakeProject("exit 0");
    const tmp = privateTmp();

    expect(() => spawnExtensionCli(["dev", "a\u0000b"], { projectDir: project })).toThrow("null bytes");
    expect(fs.readdirSync(tmp)).toEqual([]);
  });
});
