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

import { describe, it, expect, afterEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";
import { captureGeckoSettled, QUIET_GAP_MS } from "../lib/gecko-settled-capture";
import { outcomeClock } from "../lib/outcome-clock";
import { readyContractPath } from "../lib/session-paths";
import { actFailure, actVerbAnswer, attachedDevContract } from "./fixtures/engine-answers";
import { noisePng } from "./fixtures/png";
import { fakeFirefoxSidebar, POPUP_URL, SIDEBAR_ADDON_ID, SIDEBAR_URL, type FakeFirefoxSidebar } from "./fixtures/fake-firefox-sidebar";

import type * as ActModule from "../lib/act";

const gestureRefusal = () =>
  actVerbAnswer(
    actFailure("open", { name: "Unsupported", message: "sidePanel not available (engine: firefox)", engine: "firefox", code: "E_NOT_IMPLEMENTED" }),
    "extension_open",
  );
const panelClosed = () =>
  actVerbAnswer(
    actFailure("open", { code: "E_TARGET_NOT_FOUND", name: "Unsupported", message: "surface 'side-panel' is not open", engine: "firefox" }, "not-found"),
    "extension_open",
  );
const replayedWithoutGesture = () =>
  envelope({ ok: true, command: "extension_open", status: "ok", value: { triggered: "onClicked", listeners: 1, gesture: false } });

const calls: string[][] = [];
let engineOpen: () => string = gestureRefusal;
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      calls.push(cli);
      if (cli[0] === "inspect") return panelClosed();

      return engineOpen();
    },
  };
});

const open = await import("../tools/open");
const screenshot = await import("../tools/screenshot");

const dirs: string[] = [];
const fakes: FakeFirefoxSidebar[] = [];

const MV2 = {
  manifest_version: 2,
  name: "Sidebar",
  browser_specific_settings: { gecko: { id: SIDEBAR_ADDON_ID } },
  sidebar_action: { default_panel: "sidebar/index.html" },
  browser_action: { default_title: "Toggle the sidebar" },
  background: { scripts: ["background.js"] },
};

function project(manifest: Record<string, unknown>, rdpPort?: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-gecko-sidebar-controller-"));
  dirs.push(dir);
  const dist = path.join(dir, "dist", "firefox");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(manifest));

  if (rdpPort !== undefined) {
    const ready = readyContractPath(dir, "firefox");
    fs.mkdirSync(path.dirname(ready), { recursive: true });
    fs.writeFileSync(ready, JSON.stringify(attachedDevContract("firefox", { cdpPort: undefined, rdpPort, pid: process.pid, distPath: dist })));
  }

  return dir;
}

async function firefox(options: Parameters<typeof fakeFirefoxSidebar>[0] = {}): Promise<FakeFirefoxSidebar> {
  const fake = await fakeFirefoxSidebar(options);
  fakes.push(fake);

  return fake;
}

afterEach(async () => {
  vi.restoreAllMocks();
  calls.length = 0;
  engineOpen = gestureRefusal;
  open.renderedGeckoSurfaces.clear();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  await Promise.all(fakes.splice(0).map((f) => f.close()));
});

describe("extension_open surface sidebar on Firefox opens the real panel through the browser's sidebar controller", () => {
  it("opens the panel the engine cannot open, and answers its document and size", async () => {
    const fake = await firefox();
    const dir = project(MV2, fake.port);

    const result = JSON.parse(await open.handler({ projectPath: dir, browser: "firefox", surface: "side-panel", timeout: 15000 }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("opened");
    expect(result.value).toMatchObject({ surface: "side-panel", via: "browser-sidebar-controller", url: SIDEBAR_URL, panel: { width: 360, height: 700 } });
    expect(fake.opens).toBe(1);
    expect(fake.sidebarOpen()).toBe(true);
    expect(JSON.stringify(result)).not.toContain("rendered as a tab");
  }, 20_000);
});

describe("extension_screenshot context sidebar on Firefox captures the open panel", () => {
  it("captures the panel's own browsing context, not a tab", async () => {
    const fake = await firefox({ open: true });
    const dir = project(MV2, fake.port);

    const out = JSON.parse(await screenshot.handler({ projectPath: dir, browser: "firefox", context: "side-panel", timeout: 15000 }));

    expect(out.ok).toBe(true);
    expect(fake.captures).toHaveLength(1);
    expect(fake.captures[0]).toMatchObject({ browsingContextID: 77 });
    expect(out.warnings.join("\n")).toMatch(/real sidebar panel at the panel's own 360x700 CSS px/);
  }, 20_000);

  it("518: opens the closed panel through the browser's sidebar controller, the way extension_open does, then captures it and says opened: true", async () => {
    const fake = await firefox();
    const dir = project(MV2, fake.port);

    const out = JSON.parse(await screenshot.handler({ projectPath: dir, browser: "firefox", context: "side-panel", timeout: 15000 }));

    expect(out.ok).toBe(true);
    expect(out.value).toMatchObject({ context: "side-panel", url: SIDEBAR_URL, transport: "rdp", opened: true });
    expect(calls.map((cli) => cli[0])).toEqual(["open", "inspect"]);
    expect(fake.opens).toBe(1);
    expect(fake.sidebarOpen()).toBe(true);
    expect(fake.captures).toHaveLength(1);
    expect(out.warnings.join("\n")).toMatch(/opened the real panel through the browser's own sidebar controller/);
    expect(out.warnings.join("\n")).toContain('The side panel was closed, so this call opened it the way extension_open surface: "side-panel" does, then read it');
  }, 20_000);
});

describe("extension_screenshot context popup on Firefox captures the open toolbar popup", () => {
  it("captures the popup view's own browsing context before any tab copy is made", async () => {
    const fake = await firefox({ toolbarPopup: 88 });
    const dir = project({ ...MV2, browser_action: { default_popup: "popup/index.html" } }, fake.port);

    const out = JSON.parse(await screenshot.handler({ projectPath: dir, browser: "firefox", context: "popup", timeout: 15000 }));

    expect(out.ok).toBe(true);
    expect(fake.captures).toEqual([expect.objectContaining({ browsingContextID: 88 })]);
    expect(out.value).toMatchObject({ context: "popup", url: POPUP_URL, transport: "rdp", renderedAs: "toolbar-popup" });
    expect(out.value.opened).toBeUndefined();
    expect(calls.map((cli) => cli[0])).not.toContain("open");
  }, 20_000);
});

describe("a surface a call opened on Firefox is captured once it settles", () => {
  it("waits out the load, then takes pictures until two match, answering the settled one", async () => {
    const firstPaint = noisePng(320, 240, 1);
    const fromStorage = noisePng(320, 240, 2);
    const fake = await firefox({ frames: [firstPaint, fromStorage], loadingReads: 2 });
    let now = 0;
    vi.spyOn(outcomeClock, "now").mockImplementation(() => now);
    const sleep = vi.spyOn(outcomeClock, "sleep").mockImplementation(async (ms) => {
      now += ms;
    });

    const settled = await captureGeckoSettled(fake.port, 100, {}, 15000);

    expect(settled).toMatchObject({ loaded: true, quiet: true, pictures: 3, waitedMs: 2 * QUIET_GAP_MS });
    expect(settled.outcome.ok && settled.outcome.png.equals(fromStorage)).toBe(true);
    expect(sleep).toHaveBeenCalledTimes(2);
  }, 20_000);
});

describe("extension_open surface action on Firefox and the user gesture its listener may need", () => {
  it("clicks the toolbar button with user input when the build declares a sidebar_action, instead of the gesture-less replay", async () => {
    const fake = await firefox({ clickTogglesSidebar: true });
    const dir = project(MV2, fake.port);
    engineOpen = replayedWithoutGesture;

    const result = JSON.parse(await open.handler({ projectPath: dir, browser: "firefox", surface: "action", timeout: 15000 }));

    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({ triggered: "onClicked", via: "browser-toolbar-action", gesture: "user-input" });
    expect(fake.clicks).toEqual([{ userInput: true }]);
    expect(fake.sidebarOpen()).toBe(true);
    expect(calls.filter((cli) => cli[0] === "open")).toHaveLength(0);
    expect(result.hint).toBe("Check what the click did with extension_screenshot or extension_eval context: 'side-panel' (the panel), or extension_logs_read for the listener's own output.");

    registerSession({ pid: process.pid, browser: "firefox", projectPath: dir, command: "dev", allowEval: false });
    const noEval = JSON.parse(await open.handler({ projectPath: dir, browser: "firefox", surface: "action", timeout: 15000 }));
    removeSession(dir, "firefox", process.pid);
    removeSessionMarker(dir, "firefox", process.pid);

    expect(noEval.hint).toBe("Check what the click did with extension_screenshot or extension_dom_snapshot context: 'side-panel' (the panel), or extension_logs_read for the listener's own output.");
  }, 20_000);

  it("names extension_eval for an unreplayed click only when the session can evaluate (ledger 1853)", async () => {
    const dir = project(MV2);

    const hintFor = async (allowEval: boolean): Promise<Record<string, any>> => {
      registerSession({ pid: process.pid, browser: "firefox", projectPath: dir, command: "dev", allowEval });

      try {
        return JSON.parse(await open.handler({ projectPath: dir, browser: "firefox", surface: "action", timeout: 15000 }));
      } finally {
        removeSession(dir, "firefox", process.pid);
        removeSessionMarker(dir, "firefox", process.pid);
      }
    };

    const refused = await hintFor(false);
    const granted = await hintFor(true);

    expect(refused.error.code).toBe("E_ACTION_NOT_REPLAYED");
    expect(refused.hint).toBe('extension_open with surface: "side-panel" reaches the sidebar panel. Running the code the listener calls needs a session started with allowEval: true.');
    expect(granted.hint).toBe('extension_open with surface: "side-panel" reaches the sidebar panel, and extension_eval with context: "background" runs the code the listener calls.');
  }, 20_000);

  it("warns that the replay carried no user input and names the route that works when the click cannot run", async () => {
    const dir = project(MV2);
    engineOpen = replayedWithoutGesture;

    const result = JSON.parse(await open.handler({ projectPath: dir, browser: "firefox", surface: "action", timeout: 15000 }));
    const warnings = result.warnings.join("\n");

    expect(result.ok).toBe(true);
    expect(result.value.gesture).toBe(false);
    expect(warnings).toContain("without user input");
    expect(warnings).toContain("sidebarAction.toggle");
    expect(warnings).toContain('extension_open surface: "side-panel"');
    expect(warnings).toContain("did not run");
  }, 20_000);

  it("answers the engine's rdpPortError and the next step at once when Firefox opened no debug port", async () => {
    const dir = project(MV2);
    const ready = readyContractPath(dir, "firefox");
    fs.mkdirSync(path.dirname(ready), { recursive: true });
    fs.writeFileSync(ready, JSON.stringify(attachedDevContract("firefox", { cdpPort: undefined, pid: process.pid, rdpPortError: "Firefox did not open its remote debugging port 6000 within 30000ms" })));
    engineOpen = replayedWithoutGesture;

    const started = Date.now();
    const result = JSON.parse(await open.handler({ projectPath: dir, browser: "firefox", surface: "action", timeout: 15000 }));
    const warnings = result.warnings.join("\n");

    expect(Date.now() - started).toBeLessThan(3_000);
    expect(warnings).toContain("the engine says Firefox did not open its remote debugging port 6000 within 30000ms");
    expect(warnings).toContain("extension_logs_read shows the launcher's last lines, and extension_dev with replace: true starts a new session");
    expect(warnings).not.toContain("records no debugger (RDP) port");
  }, 20_000);

  it("still names the missing gesture on a build without a sidebar_action, and leaves the engine's replay in place", async () => {
    const fake = await firefox();
    const { sidebar_action: _drop, ...plain } = MV2;
    const dir = project(plain, fake.port);
    engineOpen = replayedWithoutGesture;

    const result = JSON.parse(await open.handler({ projectPath: dir, browser: "firefox", surface: "action", timeout: 15000 }));
    const warnings = result.warnings.join("\n");

    expect(fake.clicks).toHaveLength(0);
    expect(warnings).toContain("without user input");
    expect(warnings).not.toContain('extension_open surface: "side-panel"');
  }, 20_000);
});
