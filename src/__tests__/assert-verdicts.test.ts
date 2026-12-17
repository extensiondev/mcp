import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";
import { logsPath, readyContractPath } from "../lib/session-paths";
import { logEvent, logHeader } from "./fixtures/engine-answers";

const GUEST_ID = "abcdefghijklmnopabcdefghijklmnop";
const COMPANION_ID = "kgdaecdpfkikjncaalnmmnjjfpofkcbl";

type Target = { id: string; type: string; url: string; title?: string };

const live = vi.hoisted(() => ({
  targets: [] as Target[],
  render: null as Record<string, unknown> | null,
  probeCount: 0,
  storageFrame: "",
  probeError: null as string | null,
  port: 9222 as number | null,
  runtimeIds: {} as Record<string, string | null>,
  tabs: null as null | { active: number; urls: Record<number, string>; stuck: boolean },
  consoles: {} as Record<string, Array<{ level: string; text: string }>>,
}));

vi.mock("../lib/cdp", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  class FakeCdp {
    static async discoverTargets() {
      return live.targets;
    }
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:9222/devtools/browser/fake";
    }
    async connect() {}
    async attachToTarget(id: string) {
      return `session-${id}`;
    }
    async enableDomains() {}
    replayed: Array<{ level: string; text: string; source: string; timestamp: number }> = [];
    resetConsole() {
      this.replayed = [];
    }
    getConsoleMessages() {
      return this.replayed;
    }
    async getRenderEvidence() {
      return live.render;
    }
    async probeSelectors(_sessionId: string, selectors: string[]) {
      return selectors.map((selector) => ({
        selector,
        count: live.probeError ? 0 : live.probeCount,
        samples: [],
        ...(live.probeError ? { error: live.probeError } : {}),
      }));
    }
    async evaluate(sessionId: string, expression: string) {
      return expression.includes("chrome.runtime.id") ? live.runtimeIds[sessionId] : undefined;
    }
    async sendCommand(method: string, params: { expression?: string }, sessionId?: string) {
      if (method === "Target.detachFromTarget") return {};

      if (method === "Runtime.enable") {
        const kept = live.consoles[String(sessionId).replace(/^session-/, "")];
        if (!kept) throw new Error("this target does not answer in this cell");

        this.replayed.push(...kept.map((line) => ({ ...line, source: "console-api", timestamp: 1 })));

        return {};
      }

      if (method !== "Runtime.evaluate" || !live.tabs) throw new Error(`${method} has no answer in this cell`);

      const update = /tabs\.update\((\d+)/.exec(String(params.expression));
      if (update && !live.tabs.stuck) live.tabs.active = Number(update[1]);

      return { result: { value: { id: live.tabs.active, url: live.tabs.urls[live.tabs.active] ?? null } } };
    }
    disconnect() {}
  }

  return { ...actual, CDPClient: FakeCdp };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  return {
    ...actual,
    resolveCdpPort: async () =>
      live.port === null ? null : { port: live.port },
  };
});

vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  return { ...actual, runActVerb: async () => live.storageFrame };
});

const opens = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  answer: null as null | ((args: Record<string, unknown>) => string),
}));

vi.mock("../tools/open", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  return {
    ...actual,
    handler: async (args: Record<string, unknown>) => {
      opens.calls.push(args);

      return opens.answer
        ? opens.answer(args)
        : JSON.stringify({ ok: false, command: "extension_open", status: "no-session", error: { code: "E_NO_SESSION", name: "NoSession", message: "no live session answers in this cell" } });
    },
  };
});

const { handler } = await import("../tools/assert");
const { matchPatternCovers, contentScriptsForbidden } = await import(
  "../lib/match-patterns"
);

const BROWSER = "chrome";

let project: string;

function writeManifest(manifest: Record<string, unknown>): void {
  const file = path.join(project, "dist", BROWSER, "manifest.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(manifest));
}

function writeReady(contract: Record<string, unknown>): void {
  const file = readyContractPath(project, BROWSER);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(contract));
}

function writeLogs(events: Array<Record<string, unknown>>): void {
  const file = logsPath(project, BROWSER);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
}

function liveSession(): void {
  writeReady({
    status: "ready",
    pid: process.pid,
    runId: "run-1",
    instanceId: "inst-1",
    distPath: path.join(project, "dist", BROWSER),
    extensionId: GUEST_ID,
    cdpPort: 9222,
  });
}

async function assertOnce(clause: Record<string, unknown>) {
  const raw = await handler({
    projectPath: project,
    browser: BROWSER,
    expect: [clause],
  });
  const frame = JSON.parse(raw);

  return { frame, check: frame.value?.checks?.[0] };
}

beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-assert-"));
  opens.calls = [];
  opens.answer = null;
  live.targets = [];
  live.runtimeIds = {};
  live.tabs = null;
  live.consoles = {};
  live.render = null;
  live.probeCount = 0;
  live.port = 9222;
  live.storageFrame = JSON.stringify({
    schema: 1,
    ok: true,
    command: "extension_assert",
    status: "ok",
    value: {},
    error: null,
    warnings: [],
  });
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
});

describe("background-worker-booted", () => {
  it("passes on a live worker target belonging to the guest", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    live.targets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/sw.js` },
    ];

    const { frame, check } = await assertOnce({
      assert: "background-worker-booted",
    });
    expect(check.outcome).toBe("pass");
    expect(frame.ok).toBe(true);
    expect(frame.value.passed).toBe(true);
  });

  it("1697: fails when two live service workers share the background url, the state where chrome.* throws No SW", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    live.targets = [
      { id: "sw-old", type: "service_worker", url: `chrome-extension://${GUEST_ID}/sw.js` },
      { id: "sw-new", type: "service_worker", url: `chrome-extension://${GUEST_ID}/sw.js` },
    ];

    const { frame, check } = await assertOnce({ assert: "background-worker-booted" });

    expect(check.outcome).toBe("fail");
    expect(frame.value.passed).toBe(false);
    expect(check.detail).toContain("No SW");
    expect(check.detail).toContain("extension_stop");
    expect(check.evidence.splitWorkers).toEqual([{ url: `chrome-extension://${GUEST_ID}/sw.js`, count: 2 }]);
  });

  it("does not pass an MV3 service worker on an open offscreen document or a dedicated worker", async () => {
    writeManifest({ manifest_version: 3, background: { service_worker: "sw.js" } });
    liveSession();
    live.targets = [
      { id: "offscreen", type: "background_page", url: `chrome-extension://${GUEST_ID}/offscreen.html` },
      { id: "worker", type: "worker", url: `chrome-extension://${GUEST_ID}/decoder.js` },
    ];

    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).not.toBe("pass");
  });

  it("passes an MV2 background page on its background_page target", async () => {
    writeManifest({ manifest_version: 2, background: { page: "background.html" } });
    liveSession();
    live.targets = [
      { id: "bg", type: "background_page", url: `chrome-extension://${GUEST_ID}/background.html` },
    ];

    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("pass");
  });

  it("fails when the manifest declares no background at all", async () => {
    writeManifest({ name: "x" });
    liveSession();
    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("fail");
    expect(check.detail).toContain("declares no background");
  });

  it("does not pass background-worker-booted on another extension's worker", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    live.targets = [
      { id: "sw", type: "service_worker", url: "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/sw.js" },
    ];

    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).not.toBe("pass");
    expect(JSON.stringify(check)).toContain("ponmlkjihgfedcbaponmlkjihgfedcba");
  });

  it("fails only when the contract says the browser refused the load", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    writeReady({
      status: "error",
      code: "extension_load_refused",
      extensionLoadRefusedReason: "Manifest file is missing or unreadable",
      pid: process.pid,
      runId: "run-1",
      instanceId: "inst-1",
      distPath: path.join(project, "dist", BROWSER),
      extensionId: GUEST_ID,
      cdpPort: 9222,
    });

    live.targets = [];
    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("fail");
    expect(check.detail).toContain("Manifest file is missing");
  });

  it("is inconclusive when a selector the page rejects is probed", async () => {
    writeManifest({ action: { default_popup: "popup.html" } });
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    live.render = { readyState: "complete", renderedElementCount: 3, renderedTextLength: 9 };
    live.probeError = "SyntaxError: 'div[' is not a valid selector";

    try {
      const { check } = await assertOnce({ assert: "surface-rendered", surface: "popup", selector: "div[" });
      expect(check.outcome).toBe("inconclusive");
      expect(check.detail).toContain("not a valid selector");
    } finally {
      live.probeError = null;
    }
  });

  it("is inconclusive, not a fail, when no target is listed and the contract records no refusal", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    live.targets = [
      { id: "companion", type: "page", url: `chrome-extension://${COMPANION_ID}/x.html` },
    ];

    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toContain("no other target of this extension");
  });

  it("is inconclusive when the guest is loaded but no worker target and no background log exist, the shape of a dormant MV3 worker", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    const { frame, check } = await assertOnce({
      assert: "background-worker-booted",
    });
    expect(check.outcome).toBe("inconclusive");
    expect(check.settledBy).toContain("extension_open");
    expect(frame.ok).toBe(false);
    expect(frame.status).toBe("inconclusive");
  });

  it("passes on a background log line from the live run when the worker has idled out", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { context: "background", level: "info", seq: 1, messageParts: ["booted"] },
    ]);

    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("pass");
    expect(check.detail).toContain("run run-1");
  });

  it("does not pass on background lines the browser relayed rather than the extension wrote", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    live.targets = [{ id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` }];
    writeLogs([
      logHeader("run-1"),
      { v: 1, id: "e1", timestamp: 1, level: "error", context: "background", messageParts: ["Failed to load resource: 404"], url: `chrome-extension://${GUEST_ID}/x.png`, data: { channel: "browser" }, runId: "run-1", seq: 1 },
    ]);

    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toMatch(/relayed by the browser/);
    expect(check.evidence?.relayedLines ?? check.relayedLines ?? 1).toBe(1);
  });

  it("is inconclusive on a worker the dev build injected for a project that declares no background", async () => {
    writeManifest({ background: { service_worker: "background/service_worker.js" } });
    fs.mkdirSync(path.join(project, "src"), { recursive: true });
    fs.writeFileSync(path.join(project, "package.json"), "{}");
    fs.writeFileSync(path.join(project, "src", "manifest.json"), JSON.stringify({ name: "x", action: { default_popup: "popup.html" } }));
    liveSession();
    live.targets = [{ id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/background/service_worker.js` }];
    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toMatch(/injects one of its own/);
  });

  it("does not read a past run's background lines as this run's boot", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    writeReady({
      status: "ready",
      pid: process.pid,
      runId: "run-2",
      instanceId: "inst-2",
      distPath: path.join(project, "dist", BROWSER),
      extensionId: GUEST_ID,
    });

    writeLogs([
      logHeader("run-1"),
      { context: "background", level: "info", seq: 1, messageParts: ["booted"] },
    ]);

    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("inconclusive");
  });

  it("is inconclusive with no session rather than reporting a boot failure", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    live.port = null;
    const { check } = await assertOnce({ assert: "background-worker-booted" });
    expect(check.outcome).toBe("inconclusive");
  });
});

describe("surface-rendered", () => {
  const withPopup = { action: { default_popup: "popup.html" } };

  it("fails when the extension declares no such surface", async () => {
    writeManifest({ options_ui: { page: "options.html" } });
    liveSession();
    const { check } = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
    });
    expect(check.outcome).toBe("fail");
    expect(check.detail).toContain("declares no popup");
    expect(check.detail).toContain("options");
    expect(opens.calls).toEqual([]);
  });

  it("518: opens a closed popup the way extension_open does, reads it and passes with opened: true", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/background/service_worker.js` },
      { id: "tab", type: "page", url: "https://example.test/" },
    ];

    live.render = { readyState: "complete", bodyElementCount: 5, textLength: 9 };

    opens.answer = () => {
      live.targets = [...live.targets, { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` }];

      return JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: { surface: "popup", opened: true } });
    };

    const { check } = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
    });

    expect(opens.calls).toEqual([{ projectPath: project, browser: BROWSER, surface: "popup", timeout: undefined, asTab: true }]);
    expect(check.outcome).toBe("pass");
    expect(check.evidence.opened).toBe(true);
    expect(check.detail).toContain("rendering");
  });

  it("518: is not ready, naming the open's own reason, when the closed popup does not open", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [{ id: "tab", type: "page", url: "https://example.test/" }];
    opens.answer = () =>
      JSON.stringify({
        ok: false,
        command: "extension_open",
        status: "surface-did-not-open",
        error: { code: "E_SURFACE_DID_NOT_OPEN", name: "SurfaceDidNotOpen", message: "The engine reported the popup as opened, but no document for it appeared within 3s." },
      });

    const { check } = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
    });

    expect(opens.calls).toHaveLength(1);
    expect(check.outcome).toBe("inconclusive");
    expect(check.reason).toBe("not-ready");
    expect(check.detail).toContain("no page target");
    expect(check.detail).toContain("extension_open answered surface-did-not-open: The engine reported the popup as opened, but no document for it appeared within 3s.");
    expect(check.evidence).toMatchObject({ opened: false });
    expect(check.settledBy).toContain('extension_open surface: "popup"');
  });

  it("518: fails on the read that follows the open when the popup still has no page target", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [{ id: "tab", type: "page", url: "https://example.test/" }];
    opens.answer = () => JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: { surface: "popup", opened: true } });

    const { check } = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
    });

    expect(opens.calls).toHaveLength(1);
    expect(check.outcome).toBe("fail");
    expect(check.detail).toContain("no page target");
    expect(check.detail).toContain("this check opened it");
    expect(check.detail).not.toContain("before asserting");
    expect(check.evidence.opened).toBe(true);
  });

  it("passes on a new tab override Chrome lists as chrome://newtab/ once the page answers with this extension's id", async () => {
    writeManifest({ chrome_url_overrides: { newtab: "newtab.html" } });
    liveSession();
    live.targets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/background/service_worker.js` },
      { id: "ntp", type: "page", url: "chrome://newtab/" },
    ];

    live.runtimeIds = { "session-ntp": GUEST_ID };
    live.render = { readyState: "complete", bodyElementCount: 12, textLength: 40 };

    const { check } = await assertOnce({ assert: "surface-rendered", surface: "newtab" });
    expect(check.outcome).toBe("pass");
  });

  it("never takes a chrome://newtab/ page that belongs to Chrome or another extension for ours, and opens our own instead", async () => {
    writeManifest({ chrome_url_overrides: { newtab: "newtab.html" } });
    liveSession();
    live.targets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/background/service_worker.js` },
      { id: "ntp", type: "page", url: "chrome://newtab/" },
    ];

    live.runtimeIds = { "session-ntp": COMPANION_ID };
    live.render = { readyState: "complete", bodyElementCount: 12, textLength: 40 };

    const { check } = await assertOnce({ assert: "surface-rendered", surface: "newtab" });
    expect(opens.calls).toEqual([{ projectPath: project, browser: BROWSER, surface: "newtab", newTab: true, timeout: undefined }]);
    expect(check.outcome).toBe("inconclusive");
    expect(check.reason).toBe("not-ready");
    expect(check.detail).toContain("no page target");
  });

  it("passes when the surface document holds rendered content", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    live.render = {
      readyState: "complete",
      bodyElementCount: 12,
      textLength: 40,
    };

    const { check } = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
    });
    expect(check.outcome).toBe("pass");
  });

  it("fails on a mount point with nothing mounted into it", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    live.render = { readyState: "complete", bodyElementCount: 1, textLength: 0 };
    const { check } = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
    });
    expect(check.outcome).toBe("fail");
    expect(check.detail).toContain("nothing rendered into it");
  });

  it("is inconclusive while the document is still loading", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    live.render = { readyState: "loading", bodyElementCount: 0, textLength: 0 };
    const { check } = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
    });
    expect(check.outcome).toBe("inconclusive");
  });

  it("counts selector matches against minNodes", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    live.render = { readyState: "complete", bodyElementCount: 9, textLength: 5 };
    live.probeCount = 2;
    const enough = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
      selector: "li",
      minNodes: 2,
    });
    expect(enough.check.outcome).toBe("pass");
    const short = await assertOnce({
      assert: "surface-rendered",
      surface: "popup",
      selector: "li",
      minNodes: 3,
    });
    expect(short.check.outcome).toBe("fail");
    expect(short.check.detail).toContain("fewer than the 3 expected");
  });
});

describe("surface-rendered reads what a person would see", () => {
  const withPopup = { action: { default_popup: "popup.html" } };

  it("fails an unmounted template whose only text is the noscript sentence", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    live.render = {
      readyState: "complete",
      bodyElementCount: 3,
      textLength: 52,
      renderedElementCount: 1,
      visualElementCount: 0,
      renderedTextLength: 0,
    };

    const { check } = await assertOnce({ assert: "surface-rendered", surface: "popup" });
    expect(check.outcome).toBe("fail");
  });

  it("passes a popup that is a single canvas", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    live.render = {
      readyState: "complete",
      bodyElementCount: 1,
      textLength: 0,
      renderedElementCount: 1,
      visualElementCount: 1,
      renderedTextLength: 0,
    };

    const { check } = await assertOnce({ assert: "surface-rendered", surface: "popup" });
    expect(check.outcome).toBe("pass");
  });

  it("takes minNodes without a selector as a floor on rendered elements", async () => {
    writeManifest(withPopup);
    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    live.render = { readyState: "complete", renderedElementCount: 2, renderedTextLength: 9 };
    const low = await assertOnce({ assert: "surface-rendered", surface: "popup", minNodes: 5 });
    expect(low.check.outcome).toBe("fail");
    const ok = await assertOnce({ assert: "surface-rendered", surface: "popup", minNodes: 2 });
    expect(ok.check.outcome).toBe("pass");
  });
});

describe("console-errors-empty judges the scope it was given", () => {
  it("is inconclusive for a context with no events, even when others logged", async () => {
    liveSession();
    writeLogs([logHeader("run-1"), { context: "background", level: "info", seq: 1, messageParts: ["booted"] }]);
    const { check } = await assertOnce({ assert: "console-errors-empty", context: ["popup"] });
    expect(check.outcome).toBe("inconclusive");
  });

  it("is inconclusive for a since cursor past this run's newest seq", async () => {
    liveSession();
    writeLogs([logHeader("run-1"), { context: "background", level: "info", seq: 5, messageParts: ["booted"] }]);
    const { check } = await assertOnce({ assert: "console-errors-empty", since: 800 });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toContain("another run");
  });

  it("counts an error event with no message text", async () => {
    liveSession();
    writeLogs([logHeader("run-1"), { context: "background", level: "error", seq: 1, messageParts: [""] }]);
    const { check } = await assertOnce({ assert: "console-errors-empty" });
    expect(check.outcome).toBe("fail");
    expect(check.detail).toContain("no message text");
  });
});

describe("content-script-injected matches the page, in this build", () => {
  const withContent = {
    manifest_version: 3,
    name: "F",
    version: "1.0.0",
    content_scripts: [{ matches: ["https://shop.example/*"], js: ["content.js"] }],
  };

  it("does not take a line from a longer path or a foreign page for the one asked", async () => {
    writeManifest(withContent);
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { context: "content", level: "info", seq: 1, url: "https://shop.example/cart/checkout?step=2", messageParts: ["hi"] },
      { context: "content", level: "info", seq: 2, url: "https://evil.test/?next=https://shop.example/cart", messageParts: ["hi"] },
    ]);

    const { check } = await assertOnce({ assert: "content-script-injected", url: "https://shop.example/cart" });
    expect(check.outcome).toBe("inconclusive");
  });

  it("ignores a line written before the current compile", async () => {
    writeManifest(withContent);
    writeReady({
      status: "ready",
      pid: process.pid,
      runId: "run-1",
      instanceId: "inst-1",
      distPath: path.join(project, "dist", BROWSER),
      extensionId: GUEST_ID,
      cdpPort: 9222,
      compiledAt: "2026-10-05T12:00:00.000Z",
    });

    writeLogs([
      logHeader("run-1"),
      { context: "content", level: "info", seq: 1, url: "https://shop.example/cart", timestamp: Date.parse("2026-10-05T11:59:00.000Z"), messageParts: ["old"] },
    ]);

    const { check } = await assertOnce({ assert: "content-script-injected", url: "https://shop.example/cart" });
    expect(check.outcome).toBe("inconclusive");
  });
});

describe("content-script-injected", () => {
  const withMatch = {
    content_scripts: [{ matches: ["https://shop.example/*"], js: ["cs.js"] }],
  };

  it("fails on a url no content script can ever reach", async () => {
    writeManifest(withMatch);
    liveSession();
    const { check } = await assertOnce({
      assert: "content-script-injected",
      url: "chrome://extensions/",
    });
    expect(check.outcome).toBe("fail");
    expect(check.detail).toContain("browser interface");
  });

  it("refuses to pass on a declared match alone", async () => {
    writeManifest(withMatch);
    liveSession();
    const { check } = await assertOnce({
      assert: "content-script-injected",
      url: "https://shop.example/cart",
    });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toContain("https://shop.example/*");
    expect(check.detail).toContain("isolated world");
    expect(check.settledBy).toBe(
      "Have the content script write one line, a console call or a dx.signal, and this check reads it from the log stream. To settle it now, read a marker the script sets with extension_eval (context: 'content', url: the page), which runs in the same isolated world the content script does.",
    );

    registerSession({ pid: process.pid, browser: BROWSER, projectPath: project, command: "dev", allowEval: false });
    const refused = await assertOnce({ assert: "content-script-injected", url: "https://shop.example/cart" }).finally(() => {
      removeSession(project, BROWSER, process.pid);
      removeSessionMarker(project, BROWSER, process.pid);
    });

    expect(refused.check.settledBy).toBe(
      "Have the content script write one line, a console call or a dx.signal, and this check reads it from the log stream. To settle it now, probe a DOM marker the script sets with extension_inspect (url: the page, probe: [its selector]).",
    );
  });

  it("passes on a line the content script itself wrote at that url", async () => {
    writeManifest(withMatch);
    liveSession();
    writeLogs([
      logHeader("run-1"),
      {
        context: "content",
        level: "info",
        seq: 1,
        url: "https://shop.example/cart",
        messageParts: ["hello"],
      },
    ]);

    const { check } = await assertOnce({
      assert: "content-script-injected",
      url: "https://shop.example/cart",
    });
    expect(check.outcome).toBe("pass");
  });

  it("is inconclusive, not failed, when no static match covers the url", async () => {
    writeManifest({ content_scripts: [{ matches: ["https://other.test/*"] }] });
    liveSession();
    const { check } = await assertOnce({
      assert: "content-script-injected",
      url: "https://shop.example/cart",
    });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toContain("chrome.scripting.registerContentScripts");
  });
});

describe("storage-key-present", () => {
  const frameWith = (value: unknown, ok = true) =>
    JSON.stringify({
      schema: 1,
      ok,
      command: "extension_assert",
      status: ok ? "ok" : "no-control-channel",
      value,
      error: ok
        ? null
        : {
            code: "E_NO_CONTROL_CHANNEL",
            message: "No active control channel found for chrome.",
          },
      warnings: [],
    });

  it("is inconclusive when the platform refused the read", async () => {
    liveSession();
    live.storageFrame = frameWith(null, false);
    const { check } = await assertOnce({
      assert: "storage-key-present",
      key: "token",
    });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toContain("refused the read");
  });

  it("fails when the area holds no such key", async () => {
    liveSession();
    live.storageFrame = frameWith({ other: 1 });
    const { check } = await assertOnce({
      assert: "storage-key-present",
      key: "token",
    });
    expect(check.outcome).toBe("fail");
  });

  it("compares equals structurally, whatever the key order", async () => {
    liveSession();
    live.storageFrame = frameWith({ prefs: { b: 2, a: { y: 1, x: [1, 2] } } });
    const { check } = await assertOnce({
      assert: "storage-key-present",
      key: "prefs",
      equals: { a: { x: [1, 2], y: 1 }, b: 2 },
    });
    expect(check.outcome).toBe("pass");
  });

  it("passes when the key is there, and compares equals when given", async () => {
    liveSession();
    live.storageFrame = frameWith({ token: "abc" });
    const present = await assertOnce({
      assert: "storage-key-present",
      key: "token",
    });
    expect(present.check.outcome).toBe("pass");
    const match = await assertOnce({
      assert: "storage-key-present",
      key: "token",
      equals: "abc",
    });
    expect(match.check.outcome).toBe("pass");
    const mismatch = await assertOnce({
      assert: "storage-key-present",
      key: "token",
      equals: "xyz",
    });
    expect(mismatch.check.outcome).toBe("fail");
  });

  it("is inconclusive over a frame shape it cannot read", async () => {
    liveSession();
    live.storageFrame = frameWith(["surprise"]);
    const { check } = await assertOnce({
      assert: "storage-key-present",
      key: "token",
    });
    expect(check.outcome).toBe("inconclusive");
  });
});

describe("console-errors-empty", () => {
  it("is inconclusive over an empty timeline instead of passing", async () => {
    liveSession();
    const { frame, check } = await assertOnce({
      assert: "console-errors-empty",
    });
    expect(check.outcome).toBe("inconclusive");
    expect(frame.ok).toBe(false);
    expect(check.settledBy).toContain("only when the extension calls console.* or throws");
  });

  describe("2036: reads the consoles of open extension pages over the debug port when no line reached the log", () => {
    const panel = { id: "panel", type: "page", url: `chrome-extension://${GUEST_ID}/sidepanel.html` };
    const options = { id: "options", type: "page", url: `chrome-extension://${GUEST_ID}/options.html` };
    const foreign = { id: "other", type: "page", url: `chrome-extension://${COMPANION_ID}/sidepanel.html` };

    beforeEach(() => {
      liveSession();
      writeManifest({ manifest_version: 3, side_panel: { default_path: "sidepanel.html" }, options_page: "options.html" });
      live.targets = [panel, options, foreign];
    });

    it("passes a driven side panel and options page whose consoles hold no error", async () => {
      live.consoles = { panel: [{ level: "log", text: "sent" }], options: [{ level: "warning", text: "slow" }], other: [{ level: "error", text: "not ours" }] };
      const { check } = await assertOnce({ assert: "console-errors-empty" });
      expect([check.outcome, check.evidence.targets.map((t: { context: string }) => t.context)]).toEqual(["pass", ["sidebar", "options"]]);
      expect(check.detail).toContain("no error among 2 line(s)");
    });

    it("fails on an error the side panel logged, and keeps to the context asked", async () => {
      live.consoles = { panel: [{ level: "error", text: "fetch failed" }], options: [] };
      const failed = await assertOnce({ assert: "console-errors-empty" });
      expect([failed.check.outcome, failed.check.evidence.errors]).toEqual(["fail", ["fetch failed"]]);
      const scoped = await assertOnce({ assert: "console-errors-empty", context: ["options"] });
      expect(scoped.check.outcome).toBe("pass");
    });
  });

  it("names the broken session as the reason when there is no build", async () => {
    const { check } = await assertOnce({ assert: "console-errors-empty" });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toContain("no dev session has produced a build here");
  });

  it("is inconclusive when the file belongs to a past run", async () => {
    writeReady({
      status: "ready",
      pid: process.pid,
      runId: "run-9",
      instanceId: "inst-9",
    });

    writeLogs([
      logHeader("run-1"),
      { context: "popup", level: "info", seq: 1, messageParts: ["hi"] },
    ]);

    const { check } = await assertOnce({ assert: "console-errors-empty" });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toContain("do not belong to a live run");
  });

  it("does not count a browser-relayed error from another origin", async () => {
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { v: 1, id: "e1", timestamp: 1, level: "log", context: "background", messageParts: ["hello"], runId: "run-1", seq: 1 },
      { v: 1, id: "e2", timestamp: 2, level: "error", context: "background", messageParts: ["Uncaught TypeError in sw"], url: "https://www.youtube.com/sw.js", data: { channel: "browser" }, runId: "run-1", seq: 2 },
    ]);

    const { check } = await assertOnce({ assert: "console-errors-empty" });
    expect(check.outcome).toBe("pass");
    expect(check.detail).toMatch(/1 browser-relayed error/);
  });

  it("still counts a browser-relayed error from the extension's own origin", async () => {
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { v: 1, id: "e2", timestamp: 2, level: "error", context: "background", messageParts: ["Uncaught TypeError in sw"], url: `chrome-extension://${GUEST_ID}/sw.js`, data: { channel: "browser" }, runId: "run-1", seq: 2 },
    ]);

    const { check } = await assertOnce({ assert: "console-errors-empty" });
    expect(check.outcome).toBe("fail");
  });

  it("fails on error events and quotes them", async () => {
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { context: "background", level: "error", seq: 1, messageParts: ["boom"] },
      { context: "popup", level: "info", seq: 2, messageParts: ["fine"] },
    ]);

    const { check } = await assertOnce({ assert: "console-errors-empty" });
    expect(check.outcome).toBe("fail");
    expect(check.detail).toContain("boom");
  });

  it("does not count a gap sentinel as an event", async () => {
    liveSession();
    writeLogs([logHeader("run-1"), { v: 1, type: "gap", reason: "disk_slow", dropped: 4 }]);
    const { check } = await assertOnce({ assert: "console-errors-empty" });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).not.toMatch(/among 1 event/);
  });

  it("is inconclusive, not a pass, when the writer dropped lines from the run", async () => {
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { context: "popup", level: "info", seq: 1, messageParts: ["fine"] },
      { v: 1, type: "gap", reason: "disk_slow", dropped: 7 },
    ]);

    const { check } = await assertOnce({ assert: "console-errors-empty" });
    expect(check.outcome).toBe("inconclusive");
    expect(check.detail).toMatch(/dropped 7 line/);
  });

  it("passes on a live timeline with no error, and honors ignore", async () => {
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { context: "popup", level: "info", seq: 1, messageParts: ["fine"] },
    ]);

    const clean = await assertOnce({ assert: "console-errors-empty" });
    expect(clean.check.outcome).toBe("pass");

    writeLogs([
      logHeader("run-1"),
      {
        context: "background",
        level: "error",
        seq: 1,
        messageParts: ["ResizeObserver loop limit exceeded"],
      },
    ]);

    const ignored = await assertOnce({
      assert: "console-errors-empty",
      ignore: ["ResizeObserver"],
    });
    expect(ignored.check.outcome).toBe("pass");
  });

  describe("never fails the extension for an error the host page raised", () => {
    const PAGE = "https://www.youtube.com/results?search_query=extensions";
    const relayed = (text: string, url = PAGE) => logEvent("content", "error", [text], { runId: "run-1", url, tabId: 1, frameId: 0 });

    it("is inconclusive on a ResizeObserver loop notice with no stack, listing it apart and naming ignore", async () => {
      liveSession();
      writeLogs([logHeader("run-1"), relayed("ResizeObserver loop completed with undelivered notifications.")]);

      const { check } = await assertOnce({ assert: "console-errors-empty" });

      expect(check.outcome).toBe("inconclusive");
      expect(check.evidence.unattributedErrors).toEqual(["ResizeObserver loop completed with undelivered notifications."]);
      expect(check.settledBy).toContain('ignore: ["ResizeObserver loop');
    });

    it("passes over an error whose stack names only the page's scripts, and lists it", async () => {
      liveSession();
      writeLogs([logHeader("run-1"), relayed("Uncaught TypeError: a is null\n@https://www.youtube.com/s/desktop/base.js:12:7")]);

      const { check } = await assertOnce({ assert: "console-errors-empty" });

      expect(check.outcome).toBe("pass");
      expect(check.evidence.pageErrors).toHaveLength(1);
      expect(check.detail).toContain("host page threw");
    });

    it("still fails on an error thrown in the content script's own file", async () => {
      liveSession();
      writeLogs([logHeader("run-1"), relayed("TypeError: x is undefined\n@moz-extension://1e5c8097-57a9-4052-bd54-d5d37a7086de/content_scripts/content-0.js:3:5")]);

      const { check } = await assertOnce({ assert: "console-errors-empty" });

      expect(check.outcome).toBe("fail");
    });
  });

  it("scopes to the contexts it was given", async () => {
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { context: "content", level: "error", seq: 1, messageParts: ["page blew up"] },
      { context: "background", level: "info", seq: 2, messageParts: ["fine"] },
    ]);

    const scoped = await assertOnce({
      assert: "console-errors-empty",
      context: ["background"],
    });
    expect(scoped.check.outcome).toBe("pass");
    const unscoped = await assertOnce({ assert: "console-errors-empty" });
    expect(unscoped.check.outcome).toBe("fail");
  });
});

describe("the verdict document", () => {
  it("names the failed build, not platform coverage, when ready.json holds compile errors", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    writeReady({
      status: "error",
      code: "compile_error",
      errors: ["Module not found: ./missing"],
      pid: process.pid,
      runId: "run-1",
      instanceId: "inst-1",
      distPath: path.join(project, "dist", BROWSER),
      extensionId: GUEST_ID,
      cdpPort: 9222,
    });

    live.targets = [];
    const { frame } = await assertOnce({ assert: "background-worker-booted" });
    expect(frame.warnings.join("\n")).toMatch(/records 1 compile error/);
    expect(frame.hint).toMatch(/build failed .*Module not found/);
  });

  it("is a pass only when every check passed", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { context: "background", level: "info", seq: 1, messageParts: ["booted"] },
    ]);

    live.targets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/sw.js` },
    ];

    const frame = JSON.parse(
      await handler({
        projectPath: project,
        browser: BROWSER,
        expect: [
          { assert: "background-worker-booted" },
          { assert: "console-errors-empty" },
        ],
      }),
    );
    expect(frame.value.outcome).toBe("pass");
    expect(frame.value.passed).toBe(true);
    expect(frame.ok).toBe(true);
    expect(frame.value.contract).toBe("extension.dev/assert-verdict");
  });

  it("never reports a pass while a check is inconclusive", async () => {
    writeManifest({ background: { service_worker: "sw.js" } });
    liveSession();
    writeLogs([
      logHeader("run-1"),
      { context: "background", level: "info", seq: 1, messageParts: ["booted"] },
    ]);

    live.targets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/sw.js` },
    ];

    const frame = JSON.parse(
      await handler({
        projectPath: project,
        browser: BROWSER,
        expect: [
          { assert: "background-worker-booted" },
          { assert: "content-script-injected", url: "https://shop.example/x" },
        ],
      }),
    );
    expect(frame.value.checks.map((c: { outcome: string }) => c.outcome)).toEqual([
      "pass",
      "inconclusive",
    ]);

    expect(frame.value.outcome).toBe("inconclusive");
    expect(frame.value.passed).toBe(false);
    expect(frame.ok).toBe(false);
    expect(frame.warnings.join(" ")).toContain("Inconclusive");
    expect(frame.error.code).toBe("E_ASSERT_FAILED");
    expect(frame.error.name).toBe("AssertFailed");
    expect(frame.error.message).toMatch(/^The verdict is inconclusive: /);
    expect(frame.hint).toMatch(/^1\/2 passed, 1 inconclusive/);
    expect(frame.hint.endsWith(" Nothing failed, but not every check could be judged: do what each inconclusive check in value.checks names in settledBy or detail, then call extension_assert again.")).toBe(true);
    expect(frame.error.hint).toBeUndefined();
  });

  it("refuses a stage that states nothing", async () => {
    const frame = JSON.parse(
      await handler({ projectPath: project, browser: BROWSER, expect: [] }),
    );
    expect(frame.ok).toBe(false);
    expect(frame.error.message).toContain("cannot report a pass");
  });

  it("refuses two clauses that judge the same subject", async () => {
    const frame = JSON.parse(
      await handler({
        projectPath: project,
        browser: BROWSER,
        expect: [
          { assert: "surface-rendered", surface: "popup" },
          { assert: "surface-rendered", surface: "popup" },
        ],
      }),
    );
    expect(frame.ok).toBe(false);
    expect(frame.error.message).toContain("undecidable");
  });

  it("judges the same check over two subjects in one run", async () => {
    writeManifest({
      action: { default_popup: "popup.html" },
      options_ui: { page: "options.html" },
    });

    liveSession();
    live.targets = [
      { id: "popup", type: "page", url: `chrome-extension://${GUEST_ID}/popup.html` },
    ];

    opens.answer = () => {
      live.targets = [...live.targets, { id: "options", type: "page", url: `chrome-extension://${GUEST_ID}/options.html` }];

      return JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: { surface: "options", opened: true } });
    };

    live.render = { readyState: "complete", bodyElementCount: 5, textLength: 9 };
    const frame = JSON.parse(
      await handler({
        projectPath: project,
        browser: BROWSER,
        expect: [
          { assert: "surface-rendered", surface: "popup" },
          { assert: "surface-rendered", surface: "options" },
        ],
      }),
    );
    expect(frame.value.checks.map((c: { subject: string }) => c.subject)).toEqual([
      "popup",
      "options",
    ]);

    expect(frame.value.checks.map((c: { outcome: string }) => c.outcome)).toEqual([
      "pass",
      "pass",
    ]);

    expect(frame.value.checks.map((c: { evidence: { opened?: boolean } }) => c.evidence.opened)).toEqual([undefined, true]);
  });

  it("1706: makes the tab that was active before the check opened the options active again, and warns naming the tab when it cannot", async () => {
    writeManifest({ options_ui: { page: "options.html" } });
    liveSession();
    const options = `chrome-extension://${GUEST_ID}/options.html`;

    const run = async (stuck: boolean) => {
      live.targets = [
        { id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/sw.js` },
        { id: "article", type: "page", url: "https://example.test/article" },
      ];

      live.tabs = { active: 7, urls: { 7: "https://example.test/article", 9: options }, stuck };

      opens.answer = () => {
        live.targets = [...live.targets, { id: "options", type: "page", url: options }];
        live.tabs!.active = 9;

        return JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: { surface: "options", opened: true } });
      };

      return (await assertOnce({ assert: "surface-rendered", surface: "options" })).frame;
    };

    live.render = { readyState: "complete", bodyElementCount: 5, textLength: 9 };

    const restored = await run(false);
    expect(restored.value.checks[0].outcome).toBe("pass");
    expect(live.tabs!.active).toBe(7);
    expect(restored.warnings.join(" ")).not.toContain("This assert opened");

    const stuck = await run(true);
    expect(live.tabs!.active).toBe(9);
    expect(stuck.warnings).toContain(
      `This assert opened the options to check it, and could not make tab 7 (https://example.test/article) active again: the active tab is tab 9 (${options}), so a command replay or an active-tab query now goes to the tab left active, not to the page the person was on.`,
    );
  });

  it("names the checks it knows when handed one it does not", async () => {
    const frame = JSON.parse(
      await handler({
        projectPath: project,
        browser: BROWSER,
        expect: [{ assert: "it-works" }],
      }),
    );
    expect(frame.ok).toBe(false);
    expect(frame.error.message).toContain("background-worker-booted");
  });
});

describe("match patterns decide wording, never a pass", () => {
  it("reads the grammar Chrome documents", () => {
    expect(matchPatternCovers("https://shop.example/*", "https://shop.example/cart")).toBe(true);
    expect(matchPatternCovers("*://shop.example/*", "http://shop.example/")).toBe(true);
    expect(matchPatternCovers("*://*.example/*", "https://a.b.example/x")).toBe(true);
    expect(matchPatternCovers("<all_urls>", "https://anything.test/")).toBe(true);
    expect(matchPatternCovers("https://shop.example/*", "https://evil.test/")).toBe(false);
    expect(matchPatternCovers("*://shop.example/*", "ftp://shop.example/")).toBe(false);
    expect(matchPatternCovers("https://shop.example/cart*", "https://shop.example/other")).toBe(false);
    expect(matchPatternCovers("https://*.example/*", "https://example.test/")).toBe(false);
  });

  it("names only the pages the browser refuses outright", () => {
    expect(contentScriptsForbidden("chrome://extensions/")).toContain("browser interface");
    expect(contentScriptsForbidden("https://chromewebstore.google.com/detail/x")).toContain("Web Store");
    expect(contentScriptsForbidden(`chrome-extension://${GUEST_ID}/popup.html`)).toContain("extension page");
    expect(contentScriptsForbidden("about:blank")).toBeNull();
    expect(contentScriptsForbidden("file:///tmp/x.html")).toBeNull();
    expect(contentScriptsForbidden("https://shop.example/")).toBeNull();
  });
});

describe("the Web Store rule is Chrome's alone", () => {
  it("forbids the store page on Chromium and not on Gecko or WebKit", () => {
    const url = "https://chromewebstore.google.com/detail/x";
    expect(contentScriptsForbidden(url, "chrome")).toBeTruthy();
    expect(contentScriptsForbidden(url, "edge")).toBeTruthy();
    expect(contentScriptsForbidden(url, "firefox")).toBeNull();
    expect(contentScriptsForbidden(url, "safari")).toBeNull();
    expect(contentScriptsForbidden("chrome-extension://abc/x.html", "firefox")).toBeTruthy();
  });
});
