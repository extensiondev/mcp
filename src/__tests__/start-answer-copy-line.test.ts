// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { describe, expect, it } from "vitest";

import { MEDIA_SETTINGS_PANE, UNKNOWN_HOST_APP, mediaPermissionFor, responsibleApp, type ProcessReader } from "../lib/media-permission";
import { startAnswer, type StartFacts } from "../lib/start-answer";
import { firstLogsRecoveryNote } from "../tools/dev";

function facts(overrides: Partial<StartFacts> = {}): StartFacts {
  return {
    command: "extension_start",
    verb: "start",
    projectPath: "/tmp/lance",
    browser: "chrome",
    pid: 4242,
    noBrowser: false,
    profileReused: false,
    headless: false,
    idleMinutes: null,
    allowControl: true,
    allowEval: false,
    controlPort: 53605,
    controlledCopy: "/tmp/lance/dist/extension-js/chrome/controlled",
    noBackground: null,
    identity: {},
    launch: { browserPid: 777, browserAlive: true, extensionLoaded: true, loadEvidence: "the target list names it." },
    contract: null,
    replacedSession: undefined,
    warnings: [],
    landing: null,
    engineExit: null,
    ...overrides,
  };
}

describe("ledger 396: extension_start says its copy is fixed and sends a watched window to extension_dev", () => {
  it("a headful controlled session says a rebuild needs replace and that extension_dev reloads in place", () => {
    const hint = String(JSON.parse(startAnswer(facts())).hint);

    expect(hint).toContain("never reads a rebuilt build folder");
    expect(hint).toContain("use extension_dev instead");
  });

  it("a headless session keeps the copy line and leaves out the watched window line", () => {
    const hint = String(JSON.parse(startAnswer(facts({ headless: true }))).hint);

    expect(hint).toContain("never reads a rebuilt build folder");
    expect(hint).not.toContain("use extension_dev instead");
  });
});

describe("ledger 515: extension_start names the idle time a session the agent owns ends at", () => {
  it("a session with an idle limit carries it in the value and the hint", () => {
    const answer = JSON.parse(startAnswer(facts({ headless: true, idleMinutes: 30 })));

    expect(answer.value.idleMinutes).toBe(30);
    expect(String(answer.hint)).toContain("ends itself after 30m");
  });

  it("a session without one says null and nothing about ending itself", () => {
    const answer = JSON.parse(startAnswer(facts()));

    expect(answer.value.idleMinutes).toBeNull();
    expect(String(answer.hint)).not.toContain("ends itself");
  });
});

describe("ledger 397: extension_dev says firstLogs holds lines from before a recovery reload", () => {
  it("names the reload time when the executor recovery attached", () => {
    expect(firstLogsRecoveryNote({ executorRecovery: { outcome: "attached", reloadedAt: "2026-11-04T22:00:00.000Z" } })).toContain("2026-11-04T22:00:00.000Z");
  });

  it("says nothing without a recovery", () => {
    expect(firstLogsRecoveryNote({})).toBeNull();
    expect(firstLogsRecoveryNote({ executorRecovery: { outcome: "not-attached", reloadedAt: "x" } })).toBeNull();
  });
});

describe("ledger 2059: a headed macOS session names the app that holds the microphone and camera", () => {
  const chain = (rows: Record<number, [number, string]>): ProcessReader => (pid) =>
    rows[pid] ? { ppid: rows[pid][0], comm: rows[pid][1] } : null;

  it("walks the parent chain to the outermost app bundle, ahead of a TERM_PROGRAM that names another editor", () => {
    const readProcess = chain({
      10: [11, "node"],
      11: [12, "claude"],
      12: [13, "/bin/zsh"],
      13: [14, "Cursor Helper: terminal pty-host"],
      14: [1, "/Applications/Cursor.app/Contents/MacOS/Cursor"],
    });

    expect(responsibleApp({ pid: 10, readProcess, env: { TERM_PROGRAM: "vscode" } })).toBe("Cursor");
    expect(
      responsibleApp({
        pid: 10,
        readProcess: chain({ 10: [1, "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)"] }),
        env: {},
      }),
    ).toBe("Visual Studio Code");
  });

  it("stops after 15 hops or a throwing reader and falls back to the environment, then to a plain description", () => {
    let reads = 0;

    const endless: ProcessReader = (pid) => {
      reads++;

      return { ppid: pid + 1, comm: "/bin/zsh" };
    };

    expect(responsibleApp({ pid: 2, readProcess: endless, env: { TERM_PROGRAM: "Apple_Terminal" } })).toBe("Terminal");
    expect(reads).toBe(15);
    expect(responsibleApp({ pid: 2, readProcess: () => { throw new Error("ps gone"); }, env: {} })).toBe(UNKNOWN_HOST_APP);
  });

  it("answers only for a headed, non-Safari session on macOS", () => {
    const readProcess = chain({ 10: [1, "/Applications/iTerm.app/Contents/MacOS/iTerm2"] });
    const on = { pid: 10, readProcess, platform: "darwin" as const };

    expect(mediaPermissionFor({ headless: false, browser: "chrome" }, on)).toEqual({ governedBy: "iTerm", settings: MEDIA_SETTINGS_PANE });
    expect(mediaPermissionFor({ headless: true, browser: "chrome" }, on)).toBeNull();
    expect(mediaPermissionFor({ headless: false, browser: "safari" }, on)).toBeNull();
    expect(mediaPermissionFor({ headless: false, browser: "chrome" }, { ...on, platform: "linux" })).toBeNull();
  });

  it("extension_start carries the app in value.mediaPermission and one hint sentence", () => {
    const mediaPermission = { governedBy: "Cursor", settings: MEDIA_SETTINGS_PANE };
    const started = JSON.parse(startAnswer(facts({ mediaPermission })));
    const landed = JSON.parse(startAnswer(facts({ mediaPermission, landing: { kind: "landed", frame: { ok: true, status: "ready", value: { elapsedMs: 900 } } } })));

    for (const answer of [started, landed]) {
      expect(answer.value.mediaPermission).toEqual(mediaPermission);
      expect(String(answer.hint)).toContain(`microphone and camera access belongs to Cursor, not to the browser, so if the extension needs them, switch it on in ${MEDIA_SETTINGS_PANE}.`);
    }
  });
});

describe("extension_start names the command a person runs without this server", () => {
  it("carries it in value.runCommand and one hint sentence, started or landed", () => {
    const started = JSON.parse(startAnswer(facts()));
    const landed = JSON.parse(startAnswer(facts({ landing: { kind: "landed", frame: { ok: true, status: "ready", value: { elapsedMs: 900 } } } })));

    for (const answer of [started, landed]) {
      expect(answer.value.runCommand).toBe("npx extension start --browser=chrome");
      expect(String(answer.hint)).toContain("Without this server, a person runs `npx extension start --browser=chrome`, which opens chrome with the extension loaded.");
    }
  });
});
