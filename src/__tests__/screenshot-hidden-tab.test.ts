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
import vm from "node:vm";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { outcomeClock } from "../lib/outcome-clock";
import { decodeRgb, encodeRgb } from "../lib/png-flat";
import { readyContractPath } from "../lib/session-paths";
import { rememberForeground } from "../lib/tab-foreground";
import { readyContract } from "./fixtures/engine-answers";
import { onlyFakeChromeFetch, startFakeChrome, type FakeAnswer, type FakeChrome, type FakeCommand } from "./fixtures/fake-chrome";
import { solidPng, tiledPng } from "./fixtures/png";

import type * as OpenModule from "../tools/open";

const opens = vi.hoisted(() => ({ answer: null as null | (() => string) }));
vi.mock("../tools/open", async (importOriginal) => ({
  ...(await importOriginal<typeof OpenModule>()),
  handler: async () => opens.answer?.() ?? JSON.stringify({ ok: false, status: "no-session", error: { code: "E_NO_SESSION", message: "no session in this cell" } }),
}));

const screenshot = await import("../tools/screenshot");
const tools = { extension_eval: (await import("../tools/eval")).schema, extension_element_act: (await import("../tools/element")).schema };

const EXTENSION_ID = "gilebldjbffpkjnbciipghplepdmpjde";
const WINDOW_ID = 77;
const PAGE = { id: "PAGE1", type: "page", url: "https://rebeccat.example/toast" };
const WORKER = { id: "SW1", type: "service_worker", url: `chrome-extension://${EXTENSION_ID}/background/service_worker.js` };

let dir: string;
let chrome: FakeChrome | null;

function methods(): string[] {
  return (chrome?.commands ?? []).map((c) => (c.method === "Runtime.evaluate" ? `eval:${String(c.params.expression)}` : c.method));
}

function evaluated(fragment: string): FakeCommand[] {
  return (chrome?.commands ?? []).filter((c) => c.method === "Runtime.evaluate" && String(c.params.expression).includes(fragment));
}

async function browser(visibility: string, matched = 1, tiledShots = 0, targets: Array<typeof PAGE> = [PAGE, WORKER], first?: (command: FakeCommand) => Promise<FakeAnswer>): Promise<void> {
  let shown = visibility === "visible";
  let overridden = false;
  let tiledLeft = tiledShots;

  chrome = await startFakeChrome(targets, async (command) => {
    const answered = await first?.(command);
    if (answered) return answered;

    if (command.method === "Browser.getWindowForTarget") return { windowId: WINDOW_ID };

    if (command.method === "Runtime.evaluate") {
      const expression = String(command.params.expression);

      if (expression === "document.visibilityState") return { result: { type: "string", value: shown ? "visible" : "hidden" } };

      if (expression.includes(`chrome.tabs.query({ windowId: ${WINDOW_ID} })`)) {
        if (matched !== 1) return { result: { type: "object", value: { matched, readable: true } } };

        shown = true;

        return { result: { type: "object", value: { matched: 1, shownId: 11 } } };
      }

      if (expression.includes("document.getAnimations()")) return { result: { type: "boolean", value: shown } };

      if (expression.includes("chrome.tabs.update(11, { active: true })")) {
        shown = false;

        return { result: { type: "boolean", value: true } };
      }
    }

    if (command.method === "Emulation.setDeviceMetricsOverride") overridden = true;
    if (command.method === "Page.getLayoutMetrics") return { cssLayoutViewport: { clientWidth: 756, clientHeight: 513 } };

    if (command.method === "Page.captureScreenshot") {
      if (overridden && tiledLeft > 0) {
        tiledLeft -= 1;

        return { data: tiledPng(1280, 800, 756, 513).toString("base64") };
      }

      return { data: (overridden ? tiledPng(1280, 800, 1280, 800) : solidPng(shown ? 640 : 320, 480)).toString("base64") };
    }

    return undefined;
  });

  vi.stubGlobal("fetch", onlyFakeChromeFetch(() => chrome!.port));
  const file = readyContractPath(dir, "chrome");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(readyContract("dev", "chrome", { extensionId: EXTENSION_ID, cdpPort: chrome.port, distPath: path.join(dir, "dist", "chrome") })));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-shot-hidden-"));
  chrome = null;
  vi.stubGlobal("fetch", () => {
    throw new Error("these specs reach only their fake browser");
  });
});

afterEach(async () => {
  rememberForeground(PAGE.id, 0);
  opens.answer = null;
  await chrome?.close();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("extension_screenshot of a hidden tab shows it for the capture instead of freezing its animations mid-way", () => {
  it("shows the tab in its window, lets its animations finish, captures, switches back, and says so", async () => {
    await browser("hidden");

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id }));

    expect(result.status).toBe("captured");
    expect(result.value.width).toBe(640);
    expect(result.value.hiddenTab).toEqual({ hidden: true, shown: true, restored: true, animationsFinished: true });
    expect(result.warnings.join(" ")).toContain("made it the shown tab of its window for the capture, let its running animations finish, and switched back");

    const order = methods();
    const showAt = order.findIndex((m) => m.includes("chrome.tabs.query({ active: true"));
    const settleAt = order.findIndex((m) => m.includes("requestAnimationFrame"));
    const captureAt = order.indexOf("Page.captureScreenshot");
    const restoreAt = order.findIndex((m) => m.includes("chrome.tabs.update(11"));
    expect(showAt).toBeGreaterThan(-1);
    expect(showAt).toBeLessThan(settleAt);
    expect(settleAt).toBeLessThan(captureAt);
    expect(captureAt).toBeLessThan(restoreAt);
    expect(evaluated("chrome.tabs.query({ windowId")[0]!.sessionId).toBe("S-SW1");
    expect(String(evaluated("chrome.tabs.query({ windowId")[0]!.params.expression)).toContain(JSON.stringify(PAGE.url));
    expect(order).not.toContain("Page.bringToFront");
    expect(order).not.toContain("Target.activateTarget");
  }, 20_000);

  it("switches no tab and adds no note for a page that is already shown", async () => {
    await browser("visible");

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id }));

    expect(result.status).toBe("captured");
    expect(result.value).not.toHaveProperty("hiddenTab");
    expect(evaluated("chrome.tabs")).toHaveLength(0);
    expect(result.warnings.join(" ")).not.toContain("hidden tab");
  }, 20_000);

  it("never files the page's old layout tiled across the asked viewport, and names the fresh tab that lays it out", async () => {
    await browser("hidden", 1, 2);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, store: "chrome" }));

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_CAPTURE_FAILED");
    expect(result.error.message).toContain("the page's 756 px layout repeated across the 1280 px viewport");
    expect(result.hint).toContain(`extension_open {url: "${PAGE.url}", newTab: true}`);
    expect(chrome!.commands.filter((c) => c.method === "Page.captureScreenshot")).toHaveLength(2);
    expect(fs.existsSync(path.join(dir, "store"))).toBe(false);
  }, 20_000);

  it("captures again after two frames when only the first shot repeats the old layout", async () => {
    await browser("hidden", 1, 1);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id, width: 1280, height: 800, deviceScaleFactor: 1 }));

    expect(result.status).toBe("captured");
    expect(result.value).toMatchObject({ width: 1280, height: 800 });
    expect(chrome!.commands.filter((c) => c.method === "Page.captureScreenshot")).toHaveLength(2);
  }, 20_000);

  it("says the image may show a mid-animation state when it cannot tell which tab to show", async () => {
    await browser("hidden", 2);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id }));

    expect(result.status).toBe("captured");
    expect(result.value.hiddenTab).toEqual({ hidden: true, shown: false, reason: `2 tabs of the page's window show ${PAGE.url}, so this tool could not tell which one to show` });
    expect(result.warnings.join(" ")).toContain("the image may show a mid-animation state");
    expect(result.warnings.join(" ")).toContain("extension_open foreground: true");
    expect(evaluated("chrome.tabs.update(11")).toHaveLength(0);
  }, 20_000);

  it("1597: shows the exact popup tab it captures when two tabs hold the same popup url, with no background and no window raise", async () => {
    const url = `chrome-extension://${EXTENSION_ID}/action/index.html`;
    const tabIds: Record<string, number> = { "S-POP1": 21, "S-POP2": 22 };
    let active = 11;
    let activeAtCapture = 0;

    await browser("hidden", 2, 0, [{ ...PAGE, id: "POP1", url }, { ...PAGE, id: "POP2", url }], async (command) => {
      if (command.method === "Page.captureScreenshot") activeAtCapture = active;
      if (command.method !== "Runtime.evaluate" || !String(command.params.expression).includes("chrome.tabs")) return undefined;

      const own = tabIds[String(command.sessionId)];
      const tabs = {
        getCurrent: async () => ({ id: own, windowId: WINDOW_ID }),
        query: async () => [{ id: active }],
        update: async (id: number) => {
          active = id;
        },
      };
      const value: unknown = await vm.runInNewContext(String(command.params.expression), { chrome: { tabs } });

      return { result: { type: "object", value } };
    });

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: "POP2" }));

    expect(result.status).toBe("captured");
    expect(activeAtCapture).toBe(22);
    expect(active).toBe(11);
    expect(result.value.hiddenTab).toMatchObject({ shown: true, restored: true });
    expect(result.warnings.join(" ")).not.toContain("could not tell which one to show");
    expect(methods()).not.toContain("Target.activateTarget");
    expect(methods()).not.toContain("Page.bringToFront");
  }, 20_000);

  it("1563: trusts a foreground extension_open just confirmed, switches no tab and never advises that same call", async () => {
    await browser("hidden");
    rememberForeground(PAGE.id);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id }));

    expect(result.status).toBe("captured");
    expect(result.value.hiddenTab).toMatchObject({ hidden: true, shown: false, activeTab: true });
    expect(result.warnings.join(" ")).toContain("Opening it again changes nothing");
    expect(result.warnings.join(" ")).not.toContain("Open it with extension_open foreground: true");
    expect(evaluated("chrome.tabs")).toHaveLength(0);
  }, 20_000);

  it("1563: says it could not check the tab, not that the tab is hidden, when no extension background can switch tabs", async () => {
    await browser("hidden", 1, 0, [PAGE]);

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id }));

    expect(result.status).toBe("captured");
    expect(result.value.hiddenTab).toMatchObject({ hidden: true, shown: false, tabChecked: false, reason: "no extension background is running in the browser to switch tabs from" });
    expect(result.warnings.join(" ")).toContain("could not check whether another tab of its window is shown");
    expect(result.warnings.join(" ")).not.toContain("The page is a hidden tab");
  }, 20_000);

  it("1654: says the capture completed and names no hand step when the hidden page is the active tab of its window", async () => {
    await browser("hidden", 1, 0, [PAGE], async ({ method }) =>
      method === "Target.getTargets" ? { targetInfos: [{ targetId: "TAB1", type: "tab", url: PAGE.url, embedderData: { tabActive: true, tabStripIndex: 0 } }] } : undefined,
    );

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: PAGE.id }));
    const warnings = result.warnings.join(" ");

    expect(result.status).toBe("captured");
    expect(result.value.hiddenTab).toMatchObject({ hidden: true, shown: false, activeTab: true });
    expect(warnings).toContain("The capture completed. The page is the active tab of its window, yet it reports document.visibilityState \"hidden\": its window may be behind another app's window or minimized");
    expect(warnings).not.toMatch(/ask the person|person has to|bring the (dev browser )?window/);
  });

  it("1536: gives no hidden-tab note and no reopen advice for the toolbar popup the person opened", async () => {
    const popup = { id: "POPUP1", type: "page", url: `chrome-extension://${EXTENSION_ID}/action/index.html` };

    chrome = await startFakeChrome([popup, WORKER], (command) => {
      if (command.method === "Runtime.evaluate") {
        const expression = String(command.params.expression);

        if (expression === "document.visibilityState") return { result: { type: "string", value: "hidden" } };
        if (expression.includes("getViews({ type: \"popup\" })")) return { result: { type: "string", value: "popup-window" } };
      }

      if (command.method === "Page.captureScreenshot") return { data: solidPng(320, 480).toString("base64") };

      return undefined;
    });

    vi.stubGlobal("fetch", onlyFakeChromeFetch(() => chrome!.port));
    const file = readyContractPath(dir, "chrome");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(readyContract("dev", "chrome", { extensionId: EXTENSION_ID, cdpPort: chrome.port, distPath: path.join(dir, "dist", "chrome") })));

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: popup.id }));

    expect(result.status).toBe("captured");
    expect(result.value).not.toHaveProperty("hiddenTab");
    expect(result.warnings.join(" ")).not.toContain("extension_open");
    expect(evaluated("getViews")[0]!.sessionId).toBe("S-POPUP1");
    expect(evaluated("chrome.tabs.query")).toHaveLength(0);
  }, 20_000);

  it("1586 and 1711: says a toolbar popup window keeps its size, names store as the way to a store frame, and asks for the page under it", async () => {
    const popup = { id: "POPUP2", type: "page", url: `chrome-extension://${EXTENSION_ID}/action/index.html` };

    chrome = await startFakeChrome([popup, WORKER], (command) => {
      if (command.method === "Emulation.setDeviceMetricsOverride") return { cdpError: "Target does not support metrics override" };
      if (command.method === "Page.getLayoutMetrics") return { cssLayoutViewport: { clientWidth: 320, clientHeight: 480 } };
      if (command.method === "Runtime.evaluate" && String(command.params.expression).includes("getViews({ type: \"popup\" })")) return { result: { type: "string", value: "popup-window" } };

      return undefined;
    });

    vi.stubGlobal("fetch", onlyFakeChromeFetch(() => chrome!.port));
    const file = readyContractPath(dir, "chrome");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(readyContract("dev", "chrome", { extensionId: EXTENSION_ID, cdpPort: chrome.port, distPath: path.join(dir, "dist", "chrome") })));

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: popup.id, width: 1280, height: 800 }));

    expect(result.error.code).toBe("E_CAPTURE_FAILED");
    expect(result.error.message).toContain("toolbar popup window, which the browser will not resize");
    expect(result.error.message).not.toContain("-32000");
    expect(result.hint).toContain("or with store and url naming the page it acts on, which draws the popup over that page");
    expect(result.hint).not.toContain("Confirm the session is ready");

    const stored = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: popup.id, store: "chrome" }));

    expect(stored.error.code).toBe("E_NO_TARGET");
    expect(stored.error.message).toContain("The toolbar popup is open, but no web page is open for it to be drawn over");
    expect(stored.hint).toContain('extension_open {surface: "popup", toolbarClick: true}');
  }, 20_000);
});

describe("1625: extension_screenshot says when an extension page is taller than its window", () => {
  it.each([
    ["names the height that fits a tab", { shown: 66, full: 157, kind: "tab" }, {}, "The picture is cut: the page is 157 CSS px tall and its window shows 66. Pass targetId \"POPUP1\" and height: 157"],
    ["offers no height for a toolbar popup, which keeps its size", { shown: 600, full: 900, kind: "popup-window" }, {}, "extension_dom_snapshot reads the rest."],
    ["says nothing when the page fits", { shown: 649, full: 649, kind: "tab" }, {}, null],
    ["says nothing when the call named the height", { shown: 66, full: 157, kind: "tab" }, { height: 157 }, null],
  ])("%s", async (_name, page, size, said) => {
    const popup = { id: "POPUP1", type: "page", url: `chrome-extension://${EXTENSION_ID}/action/index.html` };
    await browser("visible", 1, 0, [popup, WORKER], async ({ method, params }) => {
      if (method !== "Runtime.evaluate") return undefined;

      const expression = String(params.expression);
      if (expression.includes("scrollHeight")) return { result: { type: "object", value: { shown: page.shown, full: page.full } } };

      return expression.includes("getViews") ? { result: { type: "string", value: page.kind } } : undefined;
    });

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: popup.id, ...size }));
    const cut = (result.warnings ?? []).filter((line: string) => line.includes("The picture is cut"));

    expect(result.status).toBe("captured");
    expect(cut).toEqual(said ? [expect.stringContaining(said)] : []);
  });
});

describe("1648: extension_screenshot with context popup and no targetId says when it captured the tab copy", () => {
  const popup = { id: "POPUP1", type: "page", url: `chrome-extension://${EXTENSION_ID}/action/index.html` };
  const copy = "a copy, not the real toolbar popup: it holds no toolbar click and no activeTab grant";

  function popupManifest(): void {
    fs.mkdirSync(path.join(dir, "dist", "chrome"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "P", action: { default_popup: "action/index.html" } }));
  }

  it.each([
    ["the tab copy, and names the click with observe", "tab", true],
    ["nothing for the real popup", "popup-window", false],
  ])("says %s", async (_name, kind, says) => {
    await browser("visible", 1, 0, [popup, WORKER], async ({ method, params }) =>
      method === "Runtime.evaluate" && String(params.expression).includes("getViews") ? { result: { type: "string", value: kind } } : undefined,
    );

    popupManifest();

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, context: "popup" }));
    const warnings = (result.warnings ?? []).join(" ");

    expect(result.status).toBe("captured");
    expect(warnings.includes(copy)).toBe(says);
    expect(warnings.includes('call extension_open with surface: "popup", toolbarClick: true and observe: true')).toBe(says);
  });

  it("says it once, in the open's own words, when this call rendered the closed popup in a tab", async () => {
    await browser("visible", 1, 0, [WORKER], async ({ method, params }) =>
      method === "Runtime.evaluate" && String(params.expression).includes("getViews") ? { result: { type: "string", value: "tab" } } : undefined,
    );

    popupManifest();

    opens.answer = () => {
      chrome!.targets.push(popup);

      return JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: { renderedAsTab: { surface: "popup" }, target: { targetId: popup.id, url: popup.url } } });
    };

    const result = JSON.parse(await screenshot.handler({ projectPath: dir, context: "popup" }));
    const warnings = (result.warnings ?? []).join(" ");

    expect(result.status).toBe("captured");
    expect(result.value.renderedAs).toBe("tab");
    expect(warnings).toContain("This popup was rendered as a tab");
    expect(warnings).not.toContain(copy);
  });
});

describe("1826: a frame in an ordinary page is cut out of a whole capture of that page's viewport, never clipped", () => {
  const FRAME = { id: "FRAME", type: "iframe", url: "https://example.org/", parentId: PAGE.id };
  const [GOLD, BLUE, WHITE, DARK] = [[250, 200, 0], [0, 120, 255], [255, 255, 255], [24, 24, 24]];
  const VIEW = { width: 600, height: 400 };
  let view = VIEW;

  function pixelAt(file: string, x: number, y: number): number[] {
    const image = decodeRgb(fs.readFileSync(file))!;

    return [...image.rgb.subarray((y * image.width + x) * 3, (y * image.width + x) * 3 + 3)];
  }

  function paint(box: number[], left: number, top: number, width: number, height: number): Buffer {
    const rgb = Buffer.alloc(width * 2 * height * 2 * 3);
    const [bx, by, bw, bh] = box as [number, number, number, number];

    for (let i = 0; i < (rgb.length / 3); i++) {
      const [x, y] = [left + (i % (width * 2)) / 2, top + Math.floor(i / (width * 2)) / 2];
      const inFrame = x >= bx && y >= by && x < bx + bw && y < by + bh;
      rgb.set(x < 0 || y < 0 || x >= view.width || y >= view.height ? DARK : !inFrame ? WHITE : x < bx + 1 || y < by + 1 ? GOLD : BLUE, i * 3);
    }

    return encodeRgb(width * 2, height * 2, rgb);
  }

  async function frameIn(first: number[], scrollY: number, page: { view?: typeof VIEW; hidden?: boolean; blank?: number; scroll?: number[]; moves?: number[][] } = {}): Promise<{ shot: Record<string, any>; clips: unknown[] }> {
    view = page.view ?? VIEW;
    let [blank, reads, box] = [page.blank ?? 0, 0, first];
    chrome = await startFakeChrome([PAGE, FRAME], (command) => {
      const [x, y, w, h] = box as [number, number, number, number];
      if (command.method === "Runtime.evaluate") return { result: { type: "object", value: command.params.expression === "devicePixelRatio" ? 2 : [view.width, view.height, page.hidden ? "hidden" : "visible", ...(page.scroll ?? [])] } };
      if (command.method === "DOM.getFrameOwner") return { backendNodeId: 33 };
      if (command.method === "DOM.getBoxModel") box = [first, ...(page.moves ?? [])][Math.min(++reads, page.moves?.length ?? 0)]!;
      if (command.method === "DOM.getBoxModel") return { model: { content: [x, y, x + w, y, x + w, y + h, x, y + h] } };
      if (command.method !== "Page.captureScreenshot") return undefined;

      const clip = command.params.clip as { x: number; y: number; width: number; height: number } | undefined;
      if (blank-- > 0) return { data: solidPng(view.width * 2, view.height * 2).toString("base64") };

      return { data: (clip ? paint(box, clip.x, clip.y - scrollY, clip.width, clip.height) : paint(box, 0, 0, view.width, view.height)).toString("base64") };
    });

    vi.stubGlobal("fetch", onlyFakeChromeFetch(() => chrome!.port));
    const file = readyContractPath(dir, "chrome");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(readyContract("dev", "chrome", { cdpPort: chrome.port, distPath: path.join(dir, "dist", "chrome") })));
    const shot = JSON.parse(await screenshot.handler({ projectPath: dir, targetId: FRAME.id, path: "shots/frame.png" }));

    return { shot, clips: chrome.commands.filter((c) => c.method === "Page.captureScreenshot").map((c) => c.params.clip) };
  }

  it("cuts the frame in view on a scrolled page at its viewport box, row for row, and names the cut in value.capture", async () => {
    const { shot, clips } = await frameIn([150, 100, 200, 150], 520);

    expect([pixelAt(shot.value.path, 0, 0), pixelAt(shot.value.path, 2, 1), pixelAt(shot.value.path, 1, 2), pixelAt(shot.value.path, 2, 2), pixelAt(shot.value.path, 399, 299)]).toEqual([GOLD, GOLD, GOLD, BLUE, BLUE]);
    expect([clips, chrome!.commands.filter((c) => c.method === "DOM.getBoxModel").length, shot.value.capture.boxAfter]).toEqual([[undefined], 2, undefined]);
    expect(shot).toMatchObject({ ok: true, status: "captured", value: { width: 400, height: 300, capture: { pageTargetId: PAGE.id, steps: [{ step: "capture", outcome: "captured" }] } } });
    expect(shot.value.capture.clip).toEqual({ x: 150, y: 100, width: 200, height: 150, scale: 2, whole: { width: 1200, height: 800 }, at: { x: 300, y: 200 }, image: { width: 400, height: 300 } });
    expect(shot.warnings.join(" ")).not.toMatch(/reaches past|clamped|moved/);
  });

  it.each([
    ["cuts a second capture at the box the scrolling page settled on", [[150, 90, 200, 150]], undefined],
    ["flags a box that keeps moving and cuts at the latest one", [[150, 90, 200, 150], [150, 80, 200, 150]], { x: 150, y: 80, width: 200, height: 150 }],
  ])("1838: %s", async (_, moves, boxAfter) => {
    const pause = vi.spyOn(outcomeClock, "sleep").mockResolvedValue();
    const { shot } = await frameIn([150, 100, 200, 150], 0, { moves });

    expect([pause.mock.calls, shot.value.capture.steps.map((s: { step: string }) => s.step), shot.value.capture.boxAfter, shot.warnings[0].startsWith("The frame's box moved while the capture ran"), ...[[0, 0], [2, 1], [2, 2], [399, 299]].map(([x, y]) => pixelAt(shot.value.path, x!, y!))]).toEqual([[[250]], ["capture", "capture-again"], boxAfter, !!boxAfter, GOLD, GOLD, BLUE, BLUE]);
  });

  it("1832: cuts a frame at a fractional y to its own 800 x 600 pixels, with no row of the holder's border", async () => {
    const { shot } = await frameIn([400, 420.75, 400, 300], 0, { view: { width: 1200, height: 762 } });

    expect(shot.value.capture.clip).toMatchObject({ y: 420.75, height: 300, scale: 2, at: { x: 800, y: 842 }, image: { width: 800, height: 600 } });
    expect([pixelAt(shot.value.path, 3, 0), pixelAt(shot.value.path, 3, 2)]).toEqual([GOLD, BLUE]);
  });

  it.each([
    ["answers the second capture with both steps when only the first cut is one color", 1, [undefined, false]],
    ["flags a cut that is still one color after a second capture", 2, [true, true]],
  ])("1830: %s", async (_, blank, flagged) => {
    const pause = vi.spyOn(outcomeClock, "sleep").mockResolvedValue();
    const { shot, clips } = await frameIn([150, 100, 200, 150], 0, { blank });

    expect([pause.mock.calls, clips]).toEqual([[[250]], [undefined, undefined]]);
    expect(shot).toMatchObject({ ok: true, status: "captured", value: { width: 400, height: 300, capture: { steps: [{ step: "capture", outcome: "captured" }, { step: "capture-again", outcome: "captured" }] } } });
    expect([shot.value.capture.blankSuspected, shot.warnings[0].startsWith("Every pixel of this picture is one color, and so was a second capture under 1s after the first")]).toEqual(flagged);
  });

  it("1830: answers a sliver of a frame in view as partial, with only the scroll a hidden page can run", async () => {
    const { shot } = await frameIn([150, 393.25, 200, 150], 0, { hidden: true });

    expect(shot.value.capture.clip).toMatchObject({ at: { x: 300, y: 787 }, image: { width: 400, height: 13 }, partial: true });
    expect([shot.warnings.join(" ").includes(`extension_eval {targetId: "${PAGE.id}", expression: "scrollBy(-50, 268)"}`), shot.warnings.join(" ").includes("extension_element_act")]).toEqual([true, false]);
  });

  it("clamps a frame partly below the viewport, marks it partial and names the scroll that centers it", async () => {
    const { shot } = await frameIn([150, 330, 200, 150], 0);

    expect(shot).toMatchObject({ ok: true, status: "captured", value: { width: 400, height: 140, capture: { clip: { at: { x: 300, y: 660 }, image: { width: 400, height: 140 }, partial: true } } } });
    expect(shot.warnings.join(" ")).toContain("reaches past that page's 600 x 400 viewport, so the cut was clamped to 400 x 140 pixels");
    expect(shot.warnings.join(" ")).toContain(`extension_eval {targetId: "${PAGE.id}", expression: "scrollBy(-50, 205)"}`);
  });

  const [wheel, evalOnly] = [["extension_eval targetId", "extension_eval expression", ...["action", "targetId", "x", "y", "deltaX", "deltaY"].map((input) => `extension_element_act ${input}`)], ["extension_eval targetId", "extension_eval expression"]];
  it.each([
    ["both scroll forms on a shown page", false, [], 'scrollBy(-50, 395)"}', "so the frame's center meets the viewport's", wheel],
    ["only the eval scroll on a hidden page, where a wheel is refused", true, [], 'scrollBy(-50, 395)"}', "so the frame's center meets the viewport's", evalOnly],
    ["1838: a scroll clamped to the page's end, which shows the whole frame", false, [0, 0, 0, 300], "deltaX: 0, deltaY: 300}", "as far as it can go toward the frame (it cannot scroll far enough to center it), which brings the whole frame into view", wheel],
    ["1838: no page scroll when even the page's end leaves the frame out of view", false, [0, 0, 0, 100], "scrollIntoView()", "and even its end leaves the frame outside its viewport, so no scroll of the page", ["extension_eval targetId"]],
  ])("1831: refuses a frame wholly below the fold before any capture, naming %s", async (_, hidden, scroll, by, says, forms) => {
    const { shot, clips } = await frameIn([150, 520, 200, 150], 0, { hidden, scroll });
    const named = [...String(shot.hint).matchAll(/(extension_\w+) \{([^}]*)\}/g)].flatMap((m) => [...m[2]!.matchAll(/(?:^|,\s*)(\w+):/g)].map((i) => `${m[1]} ${i[1]}`));

    expect(shot).toMatchObject({ ok: false, status: "frame-out-of-view", error: { code: "E_SURFACE_NOT_CAPTURABLE" }, value: { capture: { pageTargetId: PAGE.id, steps: [], box: { x: 150, y: 520, width: 200, height: 150 }, viewport: VIEW } } });
    expect(shot.error.message).toContain("lies wholly outside the 600 x 400 viewport of the page that holds it (targetId PAGE1)");
    expect([clips, shot.hint.includes(by), shot.hint.includes(says), shot.hint.includes("This tool never scrolls the page itself")]).toEqual([[], true, true, true]);
    expect(named).toEqual(forms);
    expect(named.filter((pair) => !(pair.split(" ")[1]! in (tools[pair.split(" ")[0] as keyof typeof tools].inputSchema.properties as object)))).toEqual([]);
  });
});
