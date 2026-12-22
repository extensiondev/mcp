import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { describe, it, expect, vi, afterEach } from "vitest";

import { readyContract } from "./fixtures/engine-answers";

import type { ChildProcess } from "node:child_process";
import type * as ExecModule from "../lib/exec";
import type { SpawnedCli } from "../lib/exec";


const spawned: ChildProcess[] = [];
const spawnedArgs: string[][] = [];
const spawnedEnv: Array<Record<string, string>> = [];
const builtArgs: string[][] = [];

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
    spawnExtensionCli: (args: string[], options?: { env?: Record<string, string> }) => {
      spawnedArgs.push(args);
      spawnedEnv.push(options?.env ?? {});

      return fakeCli();
    },
    runExtensionCli: async (args: string[]) => {
      builtArgs.push(args);
      const dist = path.join(path.dirname(path.dirname(args[1])), "dist", args[3]);
      fs.mkdirSync(dist, { recursive: true });
      fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Z", version: "1", background: { service_worker: "background/service_worker.js" } }));

      return { code: 0, stdout: "", stderr: "" };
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
  spawnedEnv.length = 0;
  builtArgs.length = 0;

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

  it("launches the package's build, never the source, for a manifest folder inside a package that lists extension (ledger 2163)", async () => {
    const repo = tmpProject();
    const entry = path.join(repo, "src", "entry-points");
    fs.mkdirSync(entry, { recursive: true });
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "r", devDependencies: { extension: "4.4.4" } }));
    fs.writeFileSync(path.join(entry, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Z", version: "1", background: { service_worker: "background/main.ts" } }));

    await start.handler({ wait: false, projectPath: entry, browser: "chrome", allowControl: true, headless: true });

    const launch = spawnedArgs[0] ?? [];
    expect([builtArgs.map((args) => args[0]), launch[0], launch[launch.indexOf("--output-path") + 1]]).toEqual([["build"], "preview", path.join(repo, "dist", "chrome")]);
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

  it("names the held copy as this project's own when an earlier controlled start here put it there (ledger 2100)", async () => {
    const project = tmpProject();
    unpacked(project);
    prefs(path.join(project, "kept"), { hhihloaekmmbpoalmcjddogaigcglmfa: { location: 4, path: path.join(project, "dist", "extension-js", "chrome", "controlled") } });

    const refused = JSON.parse(await start.handler({ wait: false, projectPath: project, outputPath: "out", allowControl: true, headless: true, profile: "kept" }));

    expect([refused.error.code, spawnedArgs]).toEqual(["E_KEPT_PROFILE_CONTROLLED", []]);
    expect(refused.error.message).toContain("It is this project's own controlled copy from an earlier controlled start here");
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

describe("extension_start grants browser permissions in a profile it owns", () => {
  const chromiumPathBytes = (real: string) =>
    process.platform === "win32" ? Buffer.from(real.replace(/^[a-z]:/, (drive) => drive.toUpperCase()), "utf16le") : Buffer.from(real, "utf8");
  const folderId = (dir: string) =>
    [...createHash("sha256").update(chromiumPathBytes(fs.realpathSync(dir))).digest("hex").slice(0, 32)].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");

  const unpacked = (project: string) => {
    fs.mkdirSync(path.join(project, "out"), { recursive: true });
    fs.writeFileSync(path.join(project, "out", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Z", version: "1" }));
  };

  it("allows the asked permissions for the loaded extension's origin in the kept profile before launch, keeping the profile's other preferences", async () => {
    const project = tmpProject();
    unpacked(project);
    const preferences = path.join(project, "kept", "Default", "Preferences");
    fs.mkdirSync(path.dirname(preferences), { recursive: true });
    fs.writeFileSync(preferences, JSON.stringify({ browser: { check_default_browser: false }, profile: { content_settings: { exceptions: { media_stream_mic: { "https://example.com:443,*": { setting: 2 } } } } } }));

    const answer = JSON.parse(await start.handler({ wait: false, projectPath: project, outputPath: "out", profile: "kept", headless: true, grantPermissions: ["microphone", "camera"] }));
    const written = JSON.parse(fs.readFileSync(preferences, "utf8"));
    const origin = `chrome-extension://${folderId(path.join(project, "out"))}/,*`;

    expect(spawnedArgs).toHaveLength(1);
    expect(answer.value.permissionsGranted).toEqual([{ name: "microphone", via: "profile" }, { name: "camera", via: "profile" }]);
    expect(spawnedEnv[0].EXTENSION_BROWSER_FLAGS ?? "").not.toContain("--use-fake-ui-for-media-stream");
    expect(written.browser).toEqual({ check_default_browser: false });
    expect(written.profile.content_settings.exceptions.media_stream_mic["https://example.com:443,*"]).toEqual({ setting: 2 });
    expect(written.profile.content_settings.exceptions.media_stream_mic[origin].setting).toBe(1);
    expect(written.profile.content_settings.exceptions.media_stream_camera[origin].setting).toBe(1);
    expect(written.profile.content_settings.exceptions.media_stream_mic[origin].last_modified).toMatch(/^\d{17}$/);
  });

  it.each([
    ["firefox, which keeps site permissions outside Chromium's content settings", { browser: "firefox", profile: "kept" }, /Chromium/],
    ["the person's real profile", { profile: "false" }, /real browser profile/],
    ["a build with no browser", { noBrowser: true, profile: "kept" }, /noBrowser/],
    ["a controlled run whose profile the engine names at launch", { allowControl: true }, /profile: "<folder>"/],
    ["a fresh profile, for a permission no browser flag grants", { profile: "kept", grantPermissions: ["microphone", "geolocation"] }, /start once without grantPermissions/],
  ])("refuses the grant before anything launches for %s", async (_case, extra, says) => {
    const project = tmpProject();
    unpacked(project);

    const refused = JSON.parse(await start.handler({ wait: false, projectPath: project, outputPath: "out", headless: true, grantPermissions: ["microphone"], ...extra }));

    expect(spawnedArgs).toEqual([]);
    expect([refused.ok, refused.error.code]).toEqual([false, "E_BAD_REQUEST"]);
    expect(refused.error.message).toMatch(says);
    expect(fs.existsSync(path.join(project, "kept"))).toBe(false);
  });

  it("leaves a fresh profile without Preferences, so the engine still seeds it, and accepts media prompts by a browser flag", async () => {
    const project = tmpProject();
    unpacked(project);

    const answer = JSON.parse(await start.handler({ wait: false, projectPath: project, outputPath: "out", profile: "kept", headless: true, grantPermissions: ["camera"] }));

    expect(fs.existsSync(path.join(project, "kept", "Default", "Preferences"))).toBe(false);
    expect(spawnedEnv[0].EXTENSION_BROWSER_FLAGS.split(" ")).toContain("--use-fake-ui-for-media-stream");
    expect(answer.value.permissionsGranted).toEqual([{ name: "camera", via: "flag" }]);
  });

  it("warns when the browser loaded the extension under an id other than the one granted", async () => {
    const project = tmpProject();
    unpacked(project);
    fs.mkdirSync(path.join(project, "kept", "Default"), { recursive: true });
    fs.writeFileSync(path.join(project, "kept", "Default", "Preferences"), "{}");
    const contract = path.join(project, "dist", "extension-js", "chrome", "ready.json");
    fs.mkdirSync(path.dirname(contract), { recursive: true });
    fs.writeFileSync(contract, JSON.stringify(readyContract("preview", "chrome", { pid: null, distPath: path.join(project, "out"), profilePath: path.join(project, "kept"), extensionId: "abcdefghijklmnopabcdefghijklmnop" })));
    fs.utimesSync(contract, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));

    const answer = JSON.parse(await start.handler({ wait: false, projectPath: project, outputPath: "out", profile: "kept", headless: true, grantPermissions: ["notifications"] }));

    expect(answer.warnings.join(" ")).toContain("loaded the extension as abcdefghijklmnopabcdefghijklmnop");
  });
});
