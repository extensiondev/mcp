import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { describe, it, expect, vi, afterEach } from "vitest";

import { readyContract } from "./fixtures/engine-answers";

import type { ChildProcess } from "node:child_process";
import type * as ExecModule from "../lib/exec";
import type { SpawnedCli } from "../lib/exec";


const spawned: ChildProcess[] = [];
const spawnedArgs: string[][] = [];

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
      spawnedArgs.push(args);

      return fakeCli();
    },
  };
});

vi.mock("../lib/boot-verdict", () => ({
  pollBootVerdict: async () => ({
    verdict: { kind: "started" },
    warnings: [],
    evidenceTail: "",
  }),
}));

const start = await import("../tools/start");
const { removeSession } = await import("../lib/process-manager");

const tmpDirs: string[] = [];

function tmpProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-start-output-"));
  tmpDirs.push(dir);

  return dir;
}

afterEach(() => {
  for (const child of spawned.splice(0)) {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  }

  spawnedArgs.length = 0;

  for (const dir of tmpDirs.splice(0)) {
    try {
      removeSession(dir, "chrome");
    } catch {
    }

    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("extension_start runs a prebuilt unpacked extension through the engine's preview verb", () => {
  it("passes an existing directory as --output-path and never builds", async () => {
    const project = tmpProject();
    const built = path.join(project, "build", "firefox");
    fs.mkdirSync(built, { recursive: true });
    fs.writeFileSync(path.join(built, "manifest.json"), JSON.stringify({ manifest_version: 2, name: "Z" }));

    const result = JSON.parse(
      await start.handler({ wait: false, projectPath: project, browser: "firefox", outputPath: "build/firefox" }),
    );

    expect(result.ok).toBe(true);
    expect(spawnedArgs).toHaveLength(1);
    expect(spawnedArgs[0][0]).toBe("preview");
    expect(spawnedArgs[0]).toContain("--output-path");
    expect(spawnedArgs[0][spawnedArgs[0].indexOf("--output-path") + 1]).toBe(built);
    expect(spawnedArgs[0]).not.toContain("--polyfill");
  });

  it("refuses a directory with no manifest before anything launches", async () => {
    const project = tmpProject();
    fs.mkdirSync(path.join(project, "empty"), { recursive: true });

    const result = JSON.parse(
      await start.handler({ wait: false, projectPath: project, outputPath: "empty" }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_NO_DIST");
    expect(result.error.message).toContain("manifest.json");
    expect(spawnedArgs).toEqual([]);
  });

  it("still builds and starts when no outputPath is given", async () => {
    const project = tmpProject();

    await start.handler({ wait: false, projectPath: project });

    expect(spawnedArgs[0][0]).toBe("start");
    expect(spawnedArgs[0]).not.toContain("--output-path");
    expect(spawnedArgs[0]).not.toContain("--polyfill");
  });

  it("hands the engine the polyfill choice either way, since 4.1.40 leaves it off unless asked", async () => {
    await start.handler({ wait: false, projectPath: tmpProject(), polyfill: true });
    await start.handler({ wait: false, projectPath: tmpProject(), polyfill: false });

    expect(spawnedArgs[0].slice(spawnedArgs[0].indexOf("--polyfill"), spawnedArgs[0].indexOf("--polyfill") + 2)).toEqual(["--polyfill", "true"]);
    expect(spawnedArgs[1].slice(spawnedArgs[1].indexOf("--polyfill"), spawnedArgs[1].indexOf("--polyfill") + 2)).toEqual(["--polyfill", "false"]);
  });
});

describe("extension_start on a kept profile with the control channel (ledger 2065)", () => {
  const prefs = (profile: string, settings: Record<string, unknown>) => {
    fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
    fs.writeFileSync(path.join(profile, "Default", "Secure Preferences"), JSON.stringify({ extensions: { settings } }));
  };

  const unpacked = (project: string) => {
    fs.mkdirSync(path.join(project, "out"), { recursive: true });
    fs.writeFileSync(path.join(project, "out", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Z", version: "1", background: { service_worker: "sw.js" } }));
  };

  it("refuses before it spawns when the kept profile already holds a controlled copy", async () => {
    const project = tmpProject();
    unpacked(project);
    prefs(path.join(project, "kept"), { hhihloaekmmbpoalmcjddogaigcglmfa: { location: 4, path: "/var/folders/T/extension-js/abc/chrome/controlled" } });

    const refused = JSON.parse(await start.handler({ wait: false, projectPath: project, outputPath: "out", allowEval: true, headless: true, profile: "kept" }));

    expect(spawnedArgs).toEqual([]);
    expect([refused.ok, refused.status, refused.error.code, refused.value.profile]).toEqual([false, "profile-holds-controlled-copy", "E_KEPT_PROFILE_CONTROLLED", { path: path.join(project, "kept"), kept: true }]);
    expect(refused.hint).toContain("Drop allowControl and allowEval to run on this profile with its data");
  });

  it("never answers ready when the profile lists the launched extension as disabled", async () => {
    const project = tmpProject();
    unpacked(project);
    const contract = path.join(project, "dist", "extension-js", "chrome", "ready.json");
    fs.mkdirSync(path.dirname(contract), { recursive: true });
    fs.writeFileSync(contract, JSON.stringify(readyContract("preview", "chrome", { pid: null, distPath: path.join(project, "out"), profilePath: path.join(project, "kept") })));
    fs.utimesSync(contract, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
    prefs(path.join(project, "kept"), { kgdaecdpfkikjncaalnmmnjjfpofkcbl: { location: 8, disable_reasons: [16777216] } });

    const blocked = JSON.parse(await start.handler({ wait: false, projectPath: project, outputPath: "out", profile: "kept" }));

    expect([blocked.ok, blocked.status, blocked.error.code, blocked.value.extensionEnabled, blocked.value.disableReasons]).toEqual([false, "extension-disabled", "E_EXTENSION_DISABLED", false, [16777216]]);
    expect(blocked.error.message).toContain("ERR_BLOCKED_BY_CLIENT");
  });
});

describe("extension_start on a kept profile after the build changed (ledger 2077)", () => {
  it("clears the service worker cache only when the build's scripts changed, and keeps the profile's data", async () => {
    const project = tmpProject();
    const out = path.join(project, "out");
    const worker = path.join(project, "kept", "Default", "Service Worker");
    const storage = path.join(project, "kept", "Default", "Local Storage", "leveldb");
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Z", version: "1", background: { service_worker: "sw.js" } }));
    fs.writeFileSync(path.join(out, "sw.js"), "self.state = {};");
    fs.mkdirSync(storage, { recursive: true });

    const seedWorker = () => {
      for (const name of ["ScriptCache", "Database"]) fs.mkdirSync(path.join(worker, name), { recursive: true });
    };

    const startOn = async () => {
      const answer = JSON.parse(await start.handler({ wait: false, projectPath: project, outputPath: "out", profile: "kept", headless: true }));
      const child = spawned.pop()!;
      await new Promise((resolve) => {
        child.once("exit", resolve);
        child.kill("SIGKILL");
      });

      return [answer.value.profile.workerCacheCleared ?? false, fs.existsSync(path.join(worker, "ScriptCache")), fs.existsSync(path.join(worker, "Database"))];
    };

    seedWorker();
    expect(await startOn()).toEqual([true, false, false]);

    seedWorker();
    expect(await startOn()).toEqual([false, true, true]);

    fs.writeFileSync(path.join(out, "sw.js"), "self.state = { fresh: true };");
    expect(await startOn()).toEqual([true, false, false]);
    expect(fs.existsSync(storage)).toBe(true);
  });
});
