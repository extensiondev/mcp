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

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { handler } from "../tools/wait";
import { CDPClient } from "../lib/cdp";
import {
  registerSession,
  removeSession,
  removeSessionMarker,
} from "../lib/process-manager";
import {
  NO_ATTACH_DIAGNOSIS_NOTE,
  freshProfilePath,
} from "../lib/compiled-not-attached";
import { browserProfileRootDir } from "../lib/session-paths";
import { helperNewTabNote } from "../lib/theme-session";
import { systemChromiumBinary } from "../lib/unpacked-refusal";
import { onlyFakeChromeFetch, startFakeChrome, type FakeChrome } from "./fixtures/fake-chrome";
import {
  writeCompiledUnattachedContract,
  writeModernContract,
} from "./fixtures/ready-contract";

const PROFILE = "/tmp/pii-shield/dist/extension-profile-chrome";
const HINT =
  "Chrome (pid 66462) is up, but the extension has not connected after 15 s.\n" +
  `Profile ${PROFILE} had been run before: a profile picker, a restore prompt or a stale copy of the extension in it can keep the extension from connecting.\n` +
  'Dismiss any dialog there, or stop this session and run again on a fresh profile (delete that folder, or pass --profile <new path>). The session keeps waiting and says "ready" once the extension connects.';

function stamp(dir: string, browser = "chrome"): void {
  writeCompiledUnattachedContract(dir, browser, {
    pid: process.pid,
    browserPid: 66462,
    profilePath: PROFILE,
    profileReused: true,
    browserUpNotAttachedAt: "2026-10-24T01:39:15.000Z",
    browserUpNotAttachedWaitMs: 15_000,
    browserUpNotAttachedHint: HINT,
  });
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-wait-not-attached-"));
});

afterEach(() => {
  vi.useRealTimers();

  for (const browser of ["chrome", "safari"]) {
    removeSession(dir, browser);
    removeSessionMarker(dir, browser);
  }

  fs.rmSync(dir, { recursive: true, force: true });
});

describe("extension_wait answers the engine's own attach diagnosis as soon as ready.json carries it", () => {
  it("returns on the first poll with the hint verbatim, the profile facts and the fresh-profile relaunch, spending none of the budget", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    stamp(dir);

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome" }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("compiled-not-attached");
    expect(result.error.code).toBe("E_NOT_ATTACHED");
    expect(result.value.budgetMs).toBe(45_000);
    expect(result.value.elapsedMs).toBe(0);
    expect(result.value).toMatchObject({
      compiled: true,
      browserAttached: false,
      browserUpNotAttachedHint: HINT,
      browserUpNotAttachedAt: "2026-10-24T01:39:15.000Z",
      profilePath: PROFILE,
      profileReused: true,
      browserPid: 66462,
      waitedMs: 15_000,
    });

    expect(result.value.nextStep.tool).toBe("extension_dev");
    expect(result.value.nextStep.args).toMatchObject({ projectPath: dir, browser: "chrome", replace: true });
    expect(result.value.nextStep.args.profile).toMatch(new RegExp(`^${PROFILE}-fresh-\\d{12}$`));
    expect(result.value.sayToPerson.startsWith(HINT)).toBe(true);
    expect(result.value.sayToPerson).toContain("replace: true and profile:");
    expect(result.hint.startsWith(HINT)).toBe(true);
    expect(result.error.message).toContain(HINT);
  });

  it("keeps the budget-long answer for an engine that stamps no diagnosis, and says so in the message", async () => {
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    writeCompiledUnattachedContract(dir, "chrome", { pid: process.pid });

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }));

    expect(result.status).toBe("compiled-not-attached");
    expect(result.error.code).toBe("E_NOT_ATTACHED");
    expect(result.value.elapsedMs).toBeGreaterThanOrEqual(1500);
    expect(result.error.message).toContain(NO_ATTACH_DIAGNOSIS_NOTE);
    expect(result.hint).toContain("This is usually transient: call extension_wait again");
    expect(result.value.browserUpNotAttachedHint).toBeUndefined();
    expect(result.value.nextStep).toBeUndefined();
  }, 10_000);

  it("answers a theme ready at once, since a theme has nothing to attach, and names the helper's new tab", async () => {
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Simple Dark", version: "1.0.0", theme: { colors: { frame: [20, 20, 20] } } }));
    writeCompiledUnattachedContract(dir, "chrome", { pid: process.pid, browserPid: process.pid });

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 5000 }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("ready");
    expect(result.value).toMatchObject({ compiled: true, browserAttached: false, theme: true });
    expect(result.value.elapsedMs).toBeLessThan(4000);
    expect(result.hint).not.toContain("never loaded");
    expect(result.hint).toContain("extension_theme_verify");
    expect(result.hint).toContain(`extension_screenshot {context: "window"} pictures the browser's own window`);
    expect(result.warnings.join(" ")).toContain("dev helper overrides chrome://newtab");
  }, 10_000);

  it("does not call a theme ready while its browser is still launching, and answers the crash that follows with extension_start", async () => {
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Simple Dark", version: "1.0.0", theme: { colors: { frame: [20, 20, 20] } } }));
    const launched = { pid: process.pid, browserPid: process.pid, browserStartedAt: new Date().toISOString() };
    writeCompiledUnattachedContract(dir, "chrome", launched);

    const answer = handler({ projectPath: dir, browser: "chrome", timeoutMs: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    writeCompiledUnattachedContract(dir, "chrome", { ...launched, browserPid: 999999, browserExitedAt: new Date().toISOString(), browserExitCode: null, browserExitSignal: "SIGSEGV" });
    const result = JSON.parse(await answer);

    expect(result.ok).toBe(false);
    expect(result.status).toBe("browser-gone");
    expect(result.value.browserExitSignal).toBe("SIGSEGV");
    expect(result.hint).toContain("call extension_start");
    expect(result.hint).not.toContain("extension_dev again;");
    expect(helperNewTabNote(dir, "chrome")).toContain("dev helper overrides");
    writeCompiledUnattachedContract(dir, "chrome", { ...launched, toolchainVersion: "4.4.4" });
    expect(helperNewTabNote(dir, "chrome")).toBeNull();

    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "start" });
    expect(helperNewTabNote(dir, "chrome")).toBeNull();
  }, 10_000);

  it("leaves the Safari not-enabled answer without the engine-update sentence, since Safari's cause is already named", async () => {
    registerSession({ pid: process.pid, browser: "safari", projectPath: dir, command: "dev" });
    writeCompiledUnattachedContract(dir, "safari", { pid: process.pid });

    const result = JSON.parse(await handler({ projectPath: dir, browser: "safari", timeoutMs: 1500 }));

    expect(result.status).toBe("compiled-not-attached");
    expect(result.error.message).not.toContain(NO_ATTACH_DIAGNOSIS_NOTE);
    expect(result.hint).toContain("The extension is not enabled in Safari yet");
  }, 10_000);

  it("answers ready once the first attach clears the three fields on the same contract", async () => {
    const targets = vi.spyOn(CDPClient, "discoverTargets").mockRejectedValue(new TypeError("fetch failed"));
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    stamp(dir);

    const early = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }));

    expect(early.status).toBe("compiled-not-attached");

    writeModernContract(dir, "chrome", { pid: process.pid, browserPid: 66462, profilePath: PROFILE, profileReused: true });

    const later = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }));

    expect(later.ok).toBe(true);
    expect(later.status).toBe("ready");
    expect(later.value.browserAttached).toBe(true);
    expect(later.value.browserUpNotAttachedHint).toBeUndefined();
    expect(later.value.nextStep).toBeUndefined();

    targets.mockRestore();
  }, 10_000);
});

describe("extension_wait reads the extension's own state when branded Chrome turned the unpacked copy off", () => {
  const EXTENSION_ID = "kgdaecdpfkikjncaalnmmnjjfpofkcbl";
  let chrome: FakeChrome | null = null;

  afterEach(async () => {
    await chrome?.close();
    chrome = null;
    vi.unstubAllGlobals();
  });

  async function refusingChrome(flip: boolean, onFlip: () => void = () => {}): Promise<FakeChrome> {
    let enabled = false;
    chrome = await startFakeChrome([], (command) => {
      if (command.method === "Target.createTarget") return { targetId: "EXTENSIONS" };
      if (command.method !== "Runtime.evaluate") return undefined;

      const expression = String(command.params.expression);

      if (expression.includes("updateProfileConfiguration")) {
        enabled = flip;
        if (flip) onFlip();

        return { result: { type: "boolean", value: flip } };
      }

      if (expression.includes("getExtensionInfo")) {
        return { result: { type: "object", value: enabled ? { state: "ENABLED", reasons: [] } : { state: "DISABLED", reasons: ["unsupportedDeveloperExtension"] } } };
      }

      return undefined;
    });

    vi.stubGlobal("fetch", onlyFakeChromeFetch(() => chrome!.port));

    return chrome;
  }

  it("names unsupportedDeveloperExtension instead of a profile picker and offers the Chromium relaunch when developer mode will not turn on", async () => {
    const fake = await refusingChrome(false);
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    writeCompiledUnattachedContract(dir, "chrome", {
      pid: process.pid,
      cdpPort: fake.port,
      extensionId: EXTENSION_ID,
      profilePath: PROFILE,
      profileReused: true,
      browserUpNotAttachedAt: "2026-11-25T20:37:15.000Z",
      browserUpNotAttachedWaitMs: 15_000,
      browserUpNotAttachedHint: HINT,
    });

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 40_000 }));
    const binary = systemChromiumBinary();

    expect(result.status).toBe("compiled-not-attached");
    expect(result.error.message).toContain("the browser turned the extension off");
    expect(result.error.message).toContain("after waiting 15s");
    expect(result.hint).not.toContain("profile picker");
    expect(result.hint).toContain(`Chrome 151 turned this unpacked extension off: chrome://extensions reads ${EXTENSION_ID} as DISABLED with disableReasons.unsupportedDeveloperExtension`);
    expect(result.hint).toContain("A fresh profile does not change that.");
    expect(result.value.unpackedRefusal).toMatchObject({ extensionId: EXTENSION_ID, state: "DISABLED", developerModeTurnedOn: false });
    expect(result.value.nextStep.args).toEqual(
      binary
        ? { projectPath: dir, browser: "chrome", replace: true, chromiumBinary: binary }
        : { projectPath: dir, browser: "chromium", replace: true },
    );

    expect(fake.commands.some((c) => c.method === "Target.closeTarget")).toBe(true);
  }, 10_000);

  it("turns developer mode on, keeps waiting, and answers ready with the repair named once the background connects", async () => {
    const fake = await refusingChrome(true, () => {
      setTimeout(() => writeModernContract(dir, "chrome", { pid: process.pid, cdpPort: chrome!.port, extensionId: EXTENSION_ID }), 50);
    });
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    writeCompiledUnattachedContract(dir, "chrome", {
      pid: process.pid,
      cdpPort: fake.port,
      extensionId: EXTENSION_ID,
      browserUpNotAttachedAt: "2026-11-25T20:37:15.000Z",
      browserUpNotAttachedWaitMs: 15_000,
      browserUpNotAttachedHint: HINT,
    });

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 5_000 }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("ready");
    expect(result.warnings.join("\n")).toContain("This server turned developer mode on in the session's profile and Chrome enabled the extension again");
  }, 10_000);
});

describe("the fresh profile path is a sibling of the one the engine named", () => {
  const now = new Date(2026, 9, 24, 1, 39);

  it("appends -fresh-<yyyymmddhhmm> to the profile the contract carries, trailing slash dropped", () => {
    expect(freshProfilePath({ profilePath: PROFILE, projectPath: "/p", browser: "chrome", now })).toBe(`${PROFILE}-fresh-202610240139`);
    expect(freshProfilePath({ profilePath: `${PROFILE}/`, projectPath: "/p", browser: "chrome", now })).toBe(`${PROFILE}-fresh-202610240139`);
  });

  it("falls back to a fresh directory under the managed profile root when the contract names no profile", () => {
    expect(freshProfilePath({ profilePath: null, projectPath: "/p", browser: "chrome", now })).toBe(
      path.join(browserProfileRootDir("/p", "chrome"), "fresh-202610240139"),
    );
  });
});
