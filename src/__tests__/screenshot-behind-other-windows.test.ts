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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { outcomeClock } from "../lib/outcome-clock";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";
import { readyContractPath } from "../lib/session-paths";
import { readyContract } from "./fixtures/engine-answers";
import { HANG, onlyFakeChromeFetch, startFakeChrome, type FakeAnswer, type FakeChrome, type FakeCommand } from "./fixtures/fake-chrome";
import { noisePng, solidPng } from "./fixtures/png";

const screenshot = await import("../tools/screenshot");

const EXTENSION_ID = "gilebldjbffpkjnbciipghplepdmpjde";
const WINDOW_ID = 1945307085;
const PAGE = { id: "PAGE1", type: "page", url: "https://www.google.com/search?q=jobim" };
const WORKER = { id: "SW1", type: "service_worker", url: `chrome-extension://${EXTENSION_ID}/background/service_worker.js` };

let dir: string;
let chrome: FakeChrome | null;

function evaluated(fragment: string): FakeCommand[] {
  return (chrome?.commands ?? []).filter((c) => c.method === "Runtime.evaluate" && String(c.params.expression).includes(fragment));
}

async function browserWithPageBehindOtherWindows(targets = [PAGE, WORKER]): Promise<FakeChrome> {
  let shownTab = 11;

  chrome = await startFakeChrome(targets, (command) => {
    if (command.method === "Browser.getWindowForTarget") return { windowId: WINDOW_ID, bounds: { windowState: "normal" } };

    if (command.method === "Runtime.evaluate") {
      const expression = String(command.params.expression);

      if (expression.includes("chrome.tabs.create")) {
        shownTab = 99;

        return { result: { type: "object", value: { shownId: 11, blankId: 99 } } };
      }

      if (expression.includes("chrome.tabs.remove")) {
        shownTab = 11;

        return { result: { type: "boolean", value: true } };
      }
    }

    if (command.method === "Page.captureScreenshot") {
      return shownTab === 11 ? HANG : { data: solidPng(640, 480).toString("base64") };
    }

    return undefined;
  });

  session(chrome.port);

  return chrome;
}

interface Pixels {
  width: number;
  height: number;
}

async function retinaBrowserBehindOtherWindows(answerPixels: (pixels: Pixels) => Pixels = (pixels) => pixels): Promise<{ view: () => Pixels }> {
  const ratio = 2;
  let shownTab = 11;
  let view: Pixels = { width: 1200, height: 762 };
  let before: Pixels | null = null;
  let emulated: (Pixels & { deviceScaleFactor: number }) | null = null;

  chrome = await startFakeChrome([PAGE, WORKER], (command) => {
    if (command.method === "Browser.getWindowForTarget") return { windowId: WINDOW_ID, bounds: { windowState: "normal" } };

    if (command.method === "Runtime.evaluate") {
      const expression = String(command.params.expression);

      if (expression.includes("chrome.tabs.create")) {
        shownTab = 99;

        return { result: { type: "object", value: { shownId: 11, blankId: 99 } } };
      }

      if (expression.includes("chrome.tabs.remove")) {
        shownTab = 11;

        return { result: { type: "boolean", value: true } };
      }
    }

    if (command.method === "Emulation.setDeviceMetricsOverride") {
      emulated = { width: Number(command.params.width), height: Number(command.params.height), deviceScaleFactor: Number(command.params.deviceScaleFactor) };
      before ??= view;
      view = { width: emulated.width, height: emulated.height };

      return {};
    }

    if (command.method === "Emulation.clearDeviceMetricsOverride") {
      if (before && emulated && view.width === emulated.width && view.height === emulated.height) view = before;

      before = null;
      emulated = null;

      return {};
    }

    if (command.method === "Page.getLayoutMetrics") {
      const css = emulated ?? view;

      return { cssLayoutViewport: { clientWidth: css.width, clientHeight: css.height } };
    }

    if (command.method === "Page.captureScreenshot") {
      const original = view;
      const dpfactor = emulated ? (emulated.deviceScaleFactor || ratio) / ratio : 1;
      if (emulated) view = { width: Math.floor(emulated.width * dpfactor), height: Math.floor(emulated.height * dpfactor) };
      if (shownTab === 11) return HANG;

      const pixels = emulated
        ? { width: Math.round(emulated.width * dpfactor * ratio), height: Math.round(emulated.height * dpfactor * ratio) }
        : { width: view.width * ratio, height: view.height * ratio };
      view = original;
      const answered = answerPixels(pixels);

      return { data: solidPng(answered.width, answered.height).toString("base64") };
    }

    return undefined;
  });

  session(chrome.port);

  return { view: () => view };
}

function session(port: number): void {
  vi.stubGlobal("fetch", onlyFakeChromeFetch(() => port));
  const file = readyContractPath(dir, "chrome");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(readyContract("dev", "chrome", { extensionId: EXTENSION_ID, cdpPort: port, distPath: path.join(dir, "dist", "chrome") })));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-shot-behind-"));
  chrome = null;
  vi.stubGlobal("fetch", () => {
    throw new Error("these specs reach only their fake browser");
  });
});

afterEach(async () => {
  await chrome?.close();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe("extension_screenshot captures the shown tab of a window behind other windows without bringing it forward", () => {
  it("shows a blank tab in that window for the capture, switches back, and answers captured", async () => {
    await browserWithPageBehindOtherWindows();

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, path: "shots/google.png", timeout: 6_000 }));

    expect(result.status).toBe("captured");
    expect(result.value.behindWindow).toEqual({ tried: true, shown: true, restored: true, windowState: "normal" });
    expect(fs.existsSync(path.join(dir, "shots", "google.png"))).toBe(true);
    expect(result.warnings.join(" ")).toContain("never brought the window forward");

    const created = evaluated("chrome.tabs.create");
    expect(created).toHaveLength(1);
    expect(String(created[0]!.params.expression)).toContain(`windowId: ${WINDOW_ID}`);
    expect(created[0]!.sessionId).toBe("S-SW1");
    expect(String(evaluated("chrome.tabs.remove")[0]!.params.expression)).toContain("chrome.tabs.update(11, { active: true })");
    expect((chrome?.commands ?? []).map((c) => c.method)).not.toContain("Page.bringToFront");
    expect((chrome?.commands ?? []).map((c) => c.method)).not.toContain("Target.activateTarget");
  }, 20_000);

  it("captures a painted page at once and switches no tab", async () => {
    chrome = await startFakeChrome([PAGE, WORKER], (command) => (command.method === "Page.captureScreenshot" ? { data: solidPng(640, 480).toString("base64") } : undefined));
    session(chrome.port);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id }));

    expect(result.status).toBe("captured");
    expect(result.value.behindWindow).toBeUndefined();
    expect(evaluated("chrome.tabs.create")).toHaveLength(0);
  }, 20_000);

  it("432: skips a background without the tabs API and opens the blank tab from the next one", async () => {
    const other = { id: "SW2", type: "service_worker", url: "chrome-extension://abcdefghijklmnopabcdefghijklmnop/background.js" };
    let shownTab = 11;

    chrome = await startFakeChrome([PAGE, WORKER, other], (command) => {
      if (command.method === "Browser.getWindowForTarget") return { windowId: WINDOW_ID, bounds: { windowState: "normal" } };

      if (command.method === "Runtime.evaluate") {
        const expression = String(command.params.expression);

        if (expression.includes("chrome.tabs.create")) {
          if (command.sessionId === "S-SW1") return { result: { type: "object", value: { noTabs: true } } };

          shownTab = 99;

          return { result: { type: "object", value: { shownId: 11, blankId: 99 } } };
        }

        if (expression.includes("chrome.tabs.remove")) {
          shownTab = 11;

          return { result: { type: "boolean", value: true } };
        }
      }

      if (command.method === "Page.captureScreenshot") return shownTab === 11 ? HANG : { data: solidPng(640, 480).toString("base64") };

      return undefined;
    });

    session(chrome.port);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, path: "shots/google.png", timeout: 6_000 }));

    expect(result.status).toBe("captured");
    expect(result.value.behindWindow).toEqual({ tried: true, shown: true, restored: true, windowState: "normal" });
    expect(evaluated("chrome.tabs.create").map((c) => c.sessionId)).toEqual(["S-SW1", "S-SW2"]);
    expect(String(evaluated("chrome.tabs.create")[0]!.params.expression)).toContain('typeof tabs.query !== "function"');
    expect(evaluated("chrome.tabs.remove")[0]!.sessionId).toBe("S-SW2");
  }, 20_000);

  it("432: names the background that lacks the tabs API in plain words and points at extension_open foreground, never a thrown message", async () => {
    chrome = await startFakeChrome([PAGE, WORKER], (command) => {
      if (command.method === "Browser.getWindowForTarget") return { windowId: WINDOW_ID, bounds: { windowState: "normal" } };
      if (command.method === "Runtime.evaluate" && String(command.params.expression).includes("chrome.tabs.create")) return { result: { type: "object", value: { noTabs: true } } };
      if (command.method === "Page.captureScreenshot") return HANG;

      return undefined;
    });

    session(chrome.port);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, timeout: 4_000 }));

    expect(result.status).toBe("capture-timeout");
    expect(result.hint).toContain(`the extension background at chrome-extension://${EXTENSION_ID} exposes no chrome.tabs API`);
    expect(result.hint).toContain("extension_open {url, foreground: true}");
    expect(result.hint).not.toContain("TypeError");
    expect(result.hint).toContain("never brings a window forward");
  }, 30_000);

  it("says why it could not show another tab when no extension background runs, and still never brings the window forward", async () => {
    await browserWithPageBehindOtherWindows([PAGE]);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, timeout: 4_000 }));

    expect(result.status).toBe("capture-timeout");
    expect(result.hint).toContain("could not show another tab in the page's window");
    expect(result.hint).toContain("never brings a window forward");
  }, 30_000);

  it("437: spends the whole timeout on the capture when no blank tab can be shown, and names the budget and the window", async () => {
    await browserWithPageBehindOtherWindows([PAGE]);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, timeout: 4_600 }));

    expect(result.status).toBe("capture-timeout");
    expect(result.error.message).toContain("did not answer within 4s in all (4s, then under 1s");
    expect(result.error.message).not.toContain("(4s)");
    expect((chrome?.commands ?? []).filter((c) => c.method === "Page.captureScreenshot")).toHaveLength(2);
    expect(result.hint).toContain("on another macOS Space");
    expect(result.hint).toContain("the browser reports its window as normal");
    expect(result.hint).toContain("spent on the capture in full");
    expect(result.hint).not.toContain("run the session headless (the default), or retry with a larger timeout.");
    expect(result.value?.behindWindow ?? result.behindWindow).toBeUndefined();
  }, 30_000);

  it("1536: a toolbar popup that does not paint gets no blank tab and no advice to reopen it", async () => {
    const popup = { id: "POPUP1", type: "page", url: `chrome-extension://${EXTENSION_ID}/action/index.html` };

    chrome = await startFakeChrome([popup, WORKER], (command) => {
      if (command.method === "Runtime.evaluate" && String(command.params.expression).includes("getViews({ type: \"popup\" })")) {
        return { result: { type: "string", value: "popup-window" } };
      }

      return command.method === "Page.captureScreenshot" ? HANG : undefined;
    });

    session(chrome.port);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: popup.id, timeout: 1_500 }));

    expect(result.status).toBe("capture-timeout");
    expect(result.hint).toContain("toolbar popup the person opened");
    expect(result.hint).not.toContain("foreground: true");
    expect(result.hint).toContain('extension_open {surface: "popup"} reopens it with Chrome\'s own toolbar click');
    expect(evaluated("chrome.tabs.create")).toHaveLength(0);
  }, 30_000);

  it("437: a timeout under the first-try bound is spent once and named as given", async () => {
    await browserWithPageBehindOtherWindows([PAGE]);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, timeout: 1_500 }));

    expect(result.status).toBe("capture-timeout");
    expect(result.error.message).toContain("(1s)");
    expect((chrome?.commands ?? []).filter((c) => c.method === "Page.captureScreenshot")).toHaveLength(1);
  }, 30_000);
});

describe("495: deviceScaleFactor alone on a Retina display, when the first capture times out and the blank-tab retry paints", () => {
  it("answers a 1200x762 image for factor 1 of a 1200x762 viewport, overrides at that size each time, and gives the view its size back", async () => {
    const retina = await retinaBrowserBehindOtherWindows();

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, path: "shots/demo.png", deviceScaleFactor: 1, timeout: 6_000 }));

    expect(result.status).toBe("captured");
    expect(result.value.behindWindow).toMatchObject({ tried: true, shown: true });
    expect([result.value.width, result.value.height]).toEqual([1200, 762]);
    expect(result.warnings.join(" ")).not.toContain("was expected");

    const overrides = (chrome?.commands ?? []).filter((c) => c.method === "Emulation.setDeviceMetricsOverride").map((c) => c.params);
    expect(overrides.length).toBeGreaterThan(1);
    for (const override of overrides) expect(override).toMatchObject({ width: 1200, height: 762, deviceScaleFactor: 1 });

    const page = (chrome?.commands ?? []).filter((c) => c.sessionId === `S-${PAGE.id}`).map((c) => c.method);
    const hung = page.indexOf("Page.captureScreenshot");
    expect(page.slice(hung, hung + 3)).toEqual(["Page.captureScreenshot", "Emulation.setDeviceMetricsOverride", "Emulation.clearDeviceMetricsOverride"]);
    expect(retina.view()).toEqual({ width: 1200, height: 762 });
  }, 20_000);

  it("answers 600x381 for factor 0.5 of the same viewport, the factor times the CSS size", async () => {
    await retinaBrowserBehindOtherWindows();

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, path: "shots/demo.png", deviceScaleFactor: 0.5, timeout: 6_000 }));

    expect(result.status).toBe("captured");
    expect([result.value.width, result.value.height]).toEqual([600, 381]);
    const overrides = (chrome?.commands ?? []).filter((c) => c.method === "Emulation.setDeviceMetricsOverride");
    expect(overrides[overrides.length - 1]?.params).toMatchObject({ width: 1200, height: 762, deviceScaleFactor: 0.5 });
  }, 20_000);

  it("names the size the browser answered against the one asked when they differ", async () => {
    await retinaBrowserBehindOtherWindows((pixels) => ({ width: pixels.width / 2, height: Math.floor(pixels.height / 2) }));

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, path: "shots/demo.png", deviceScaleFactor: 1, timeout: 6_000 }));

    expect(result.status).toBe("captured");
    expect([result.value.width, result.value.height]).toEqual([600, 381]);
    expect(result.warnings.join(" ")).toContain("answered a 600 x 381 image where 1200 x 762 was expected (a 1200 x 762 CSS viewport at deviceScaleFactor 1)");
  }, 20_000);
});

describe("1699: a DevTools panel is captured through the DevTools window that holds it", () => {
  const FRONT = { id: "FRONT", type: "page", url: "devtools://devtools/bundled/devtools_app.html" };
  const PANEL = { id: "PANEL", type: "iframe", url: `chrome-extension://${EXTENSION_ID}/panel/index.html`, parentId: "FRONT" };
  const LOOSE = { id: "LOOSE", type: "iframe", url: `chrome-extension://${EXTENSION_ID}/loose.html` };

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("1823, 1824: cuts a panel with no pair out of a whole capture of its DevTools window with no clip, cuts a frame in a page listTargets names out of a whole capture of that page too, and refuses a frame with no holder without retry advice", async () => {
    const EMBED = { id: "EMBED", type: "iframe", url: "https://www.youtube.com/embed/jobim", parentId: PAGE.id };

    chrome = await startFakeChrome([FRONT, PANEL, LOOSE, PAGE, EMBED, WORKER], (command) => {
      if (command.method === "DOM.getFrameOwner") return { backendNodeId: 33 };
      if (command.method === "DOM.getBoxModel") return { model: { content: [200, 30, 520, 30, 520, 270, 200, 270] } };
      if (command.method === "Page.getLayoutMetrics") return { cssVisualViewport: { clientWidth: 640, clientHeight: 480 } };
      if (command.method !== "Page.captureScreenshot") return undefined;
      if (command.sessionId !== "S-FRONT" && command.sessionId !== "S-PAGE1") return { cdpError: "Command can only be executed on top-level targets" };

      const clip = command.params.clip as { width: number; height: number } | undefined;

      return { data: noisePng(clip?.width ?? 640, clip?.height ?? 480).toString("base64") };
    });

    session(chrome.port);

    const listed = JSON.parse(await (await import("../tools/dom-snapshot")).handler({ projectPath: dir, listTargets: true, browser: "chrome" }));
    expect([listed.value.targets.map((t: Record<string, string>) => [t.targetId, t.parentId ?? t.type, t.kind ?? null]), listed.warnings.filter((w: string) => w.startsWith("A parentId with no row is a DevTools window")).length]).toEqual([[["PANEL", "FRONT", null], ["LOOSE", "iframe", null], ["PAGE1", "page", null], ["EMBED", "PAGE1", null]], 1]);

    const panel = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PANEL.id, path: "shots/panel.png" }));
    const embed = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: listed.value.targets.find((t: { url: string }) => t.url === EMBED.url).targetId, path: "shots/embed.png" }));

    expect(panel).toMatchObject({ ok: true, value: { url: PANEL.url, width: 320, height: 240, capture: { windowTargetId: FRONT.id, clip: { x: 200, y: 30, width: 320, height: 240, whole: { width: 640, height: 480 }, at: { x: 200, y: 30 } } } } });
    expect(embed).toMatchObject({ ok: true, value: { url: EMBED.url, width: 320, height: 240, capture: { pageTargetId: PAGE.id, clip: { x: 200, y: 30, at: { x: 200, y: 30 } } } } });
    expect(chrome.commands.filter((c) => c.method === "Page.captureScreenshot").map((c) => [c.sessionId, c.params.clip])).toEqual([["S-FRONT", undefined], ["S-PAGE1", undefined]]);

    const window = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: FRONT.id, path: "shots/devtools.png" }));

    expect(window).toMatchObject({ ok: true, value: { url: FRONT.url, width: 640, height: 480 } });

    const loose = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: LOOSE.id, path: "shots/loose.png" }));

    expect([loose.ok, loose.error.code, loose.error.message.includes("-32000"), /then retry/.test(loose.hint)]).toEqual([false, "E_SURFACE_NOT_CAPTURABLE", false, false]);
  });

  const devtoolsSession = async (
    answerCapture: (attempt: number) => FakeAnswer | Promise<FakeAnswer>,
    answerFirst: (command: FakeCommand) => FakeAnswer | Promise<FakeAnswer> = () => undefined,
  ): Promise<{ dock: (side: string) => void }> => {
    let dock = "right";
    let attempts = 0;

    chrome = await startFakeChrome([FRONT, PANEL, WORKER], async (command) => {
      const first = await answerFirst(command);
      if (first !== undefined) return first;
      if (command.method === "Browser.getWindowForTarget") return { windowId: WINDOW_ID, bounds: { windowState: "normal" } };
      if (command.method === "DOM.getFrameOwner") return { backendNodeId: 33 };
      if (command.method === "Page.getLayoutMetrics") return { cssVisualViewport: { clientWidth: 640, clientHeight: 480 } };
      if (command.method === "DOM.getBoxModel") return { model: { content: [200, 30, 520, 30, 520, 270, 200, 270] } };
      if (command.method === "Runtime.evaluate" && String(command.params.expression).includes("DockController")) return { result: { type: "string", value: dock } };
      if (command.method === "Page.captureScreenshot") return answerCapture(++attempts);

      return undefined;
    });

    session(chrome.port);
    fs.mkdirSync(path.join(dir, "dist", "chrome"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "D", devtools_page: "devtools/index.html" }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(outcomeClock, "now").mockImplementation(() => Date.now());

    return { dock: (side) => (dock = side) };
  };

  const timed = async (args: Record<string, unknown>): Promise<{ answer: Record<string, any>; ms: number }> => {
    const started = Date.now();
    const settled: { text: string | null } = { text: null };
    const call = screenshot.handler({ projectPath: dir, path: "shots/devtools.png", ...args } as Parameters<typeof screenshot.handler>[0]).then((text) => (settled.text = text));

    while (settled.text === null) await new Promise((resolve) => setImmediate(resolve)).then(() => vi.advanceTimersByTimeAsync(10));

    return { answer: JSON.parse(await call), ms: Date.now() - started };
  };

  it("1812: tries twice inside 8s, answers devtools-capture-unanswered with value.capture, claims no window-state cause and opens no blank tab", async () => {
    const browser = await devtoolsSession(() => HANG);

    try {
      const docked = await timed({ targetId: PANEL.id });

      expect(docked.answer).toMatchObject({ ok: false, status: "devtools-capture-unanswered", error: { code: "E_DEVTOOLS_CAPTURE_UNANSWERED", retry: "safe" }, hint: 'extension_dom_snapshot {context: "devtools"} and extension_eval {context: "devtools"} read the panel without a picture. Calling extension_screenshot again, or with a longer timeout (spent in full on the tries), may capture it; no tool docks or undocks DevTools.' });
      expect(docked.ms).toBeGreaterThanOrEqual(7_900);
      expect(docked.ms).toBeLessThan(9_000);
      expect(docked.answer.value.capture).toMatchObject({ dockSide: "right", steps: [{ step: "capture", outcome: "timed-out" }, { step: "capture-again", outcome: "timed-out" }] });
      expect(docked.answer.value.capture.totalMs).toBeLessThan(9_000);
      expect(docked.answer.error.message).toContain(`No image of ${PANEL.url}, the DevTools panel inside the DevTools window (targetId FRONT) was made: DevTools, docked to the right of the inspected tab, did not answer the capture`);
      expect(`${docked.answer.error.message} ${docked.answer.hint}`).not.toMatch(/on screen|paints only|behind another app/i);
      expect(chrome!.commands.filter((c) => c.method === "Page.captureScreenshot").map((c) => c.sessionId)).toEqual(["S-FRONT", "S-FRONT"]);

      registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev", allowEval: false });
      browser.dock("undocked");
      const window = await timed({ targetId: FRONT.id, timeout: 12_000 });

      expect(window.answer).toMatchObject({ ok: false, status: "devtools-capture-unanswered", value: { capture: { dockSide: "undocked" } }, hint: 'extension_dom_snapshot {context: "devtools"} reads the panel without a picture. Calling extension_screenshot again, or with a longer timeout (spent in full on the tries), may capture it; no tool docks or undocks DevTools.' });
      expect(window.ms).toBeGreaterThanOrEqual(11_900);
      expect(window.answer.error.message).toContain("DevTools, undocked in a window of its own, did not answer the capture within 12s");
      expect(evaluated("chrome.tabs.create")).toEqual([]);
    } finally {
      for (const drop of [removeSession, removeSessionMarker]) drop(dir, "chrome", process.pid);
      vi.useRealTimers();
      vi.mocked(outcomeClock.now).mockRestore();
    }
  });

  it("1812: a capture that answers on the second try is captured and names both steps in value.capture", async () => {
    await devtoolsSession((attempt) => (attempt === 1 ? HANG : { data: noisePng(640, 480).toString("base64") }));

    try {
      const shot = await timed({ targetId: PANEL.id });

      expect(shot.answer).toMatchObject({ ok: true, status: "captured", value: { width: 320, height: 240, capture: { dockSide: "right", steps: [{ step: "capture", outcome: "timed-out" }, { step: "capture-again", outcome: "captured" }] } } });
      expect(shot.answer.value.capture.steps[0].ms).toBeGreaterThanOrEqual(1_500);
      expect(shot.answer.value.capture.steps[0].ms).toBeLessThan(2_000);
      expect(shot.answer.value.capture.clip).toEqual({ x: 200, y: 30, width: 320, height: 240, scale: 1, whole: { width: 640, height: 480 }, at: { x: 200, y: 30 }, image: { width: 320, height: 240 } });
      expect([shot.answer.warnings.join(" ").match(/reaches past|one color|box moved|whole DevTools window/), shot.answer.value.capture.blankSuspected, shot.answer.value.capture.boxAfter]).toEqual([null, undefined, undefined]);
    } finally {
      vi.useRealTimers();
      vi.mocked(outcomeClock.now).mockRestore();
    }
  });

  it("1816: reads the dock side and the box before the first try, never beside it, and moves no window", async () => {
    let dockReadUntil = 0;

    const slowDockRead = (command: FakeCommand): FakeAnswer | Promise<FakeAnswer> => {
      if (command.method !== "Runtime.evaluate" || !String(command.params.expression).includes("DockController")) return undefined;

      dockReadUntil = Date.now() + 300;

      return new Promise((resolve) => setTimeout(() => resolve({ result: { type: "string", value: "right" } }), 300));
    };

    await devtoolsSession(() => (Date.now() < dockReadUntil ? HANG : { data: solidPng(640, 480).toString("base64") }), slowDockRead);
    const shot = await timed({ targetId: PANEL.id });

    expect(shot.answer).toMatchObject({ ok: true, status: "captured", value: { capture: { dockSide: "right", steps: [{ step: "capture", outcome: "captured" }] } } });
    expect(shot.answer.value.capture.readMs).toBeGreaterThanOrEqual(300);
    expect(shot.answer.value.capture.totalMs).toBeLessThan(1_000);
    expect(evaluated("DockController").map((c) => c.params.userGesture)).toEqual([undefined]);

    const sent = chrome!.commands.map((c) => c.method);

    expect([sent.indexOf("Page.captureScreenshot") > sent.indexOf("DOM.getBoxModel"), shot.answer.value.capture.clip.image, "clip" in chrome!.commands.find((c) => c.method === "Page.captureScreenshot")!.params]).toEqual([true, { width: 320, height: 240 }, false]);
    expect(sent.filter((m) => /^(Target\.activateTarget|Target\.createTarget|Page\.bringToFront|Browser\.setWindowBounds|Emulation\.setFocusEmulationEnabled)$/.test(m))).toEqual([]);
  });

  it("1815, 1821, 1823: both steps capture the whole window, send no clip and cut the box read once; a one-color or moved panel is flagged", async () => {
    let boxReads = 0;

    const shifted = (command: FakeCommand): FakeAnswer => {
      if (command.method === "Runtime.evaluate" && command.params.expression === "devicePixelRatio") return { result: { type: "number", value: 2 } };
      if (command.method === "Page.getLayoutMetrics") return { cssVisualViewport: { clientWidth: 1200, clientHeight: 762 } };
      if (command.method !== "DOM.getBoxModel") return undefined;

      boxReads += 1;

      return { model: { content: boxReads === 1 ? [646, 27, 1200, 27, 1200, 762, 646, 762] : [151, 27, 554, 27, 554, 735, 151, 735] } };
    };

    await devtoolsSession((attempt) => (attempt === 1 ? HANG : { data: solidPng(2400, 1524).toString("base64") }), shifted);
    const shot = await timed({ targetId: PANEL.id, timeout: 20_000 });
    const box = { x: 646, y: 27, width: 554, height: 735 };

    expect(chrome!.commands.filter((c) => c.method === "Page.captureScreenshot").map((c) => "clip" in c.params)).toEqual([false, false]);
    expect(shot.answer).toMatchObject({ ok: true, status: "captured", value: { width: 1108, height: 1470, capture: { steps: [{ step: "capture", outcome: "timed-out" }, { step: "capture-again", outcome: "captured" }] } } });
    expect(shot.answer.value.capture.clip).toEqual({ ...box, scale: 2, whole: { width: 2400, height: 1524 }, at: { x: 1292, y: 54 }, image: { width: 1108, height: 1470 } });
    expect(shot.answer.value.capture).toMatchObject({ blankSuspected: true, boxAfter: { x: 151, y: 27, width: 403, height: 708 } });
    expect(shot.answer.warnings[0]).toContain("Every pixel of this picture is one color: the first try timed out");
    expect(shot.answer.warnings[1]).toContain("The panel's box moved while the capture ran (x 646, y 27, 554 x 735 before, x 151, y 27, 403 x 708 after");
    expect(shot.answer.warnings[1]).toContain("call extension_screenshot again to cut the box as it is now");
  });
});
