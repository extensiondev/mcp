import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import { describe, it, expect, afterEach, vi } from "vitest";

import { ELEMENT_REFS_SOURCE } from "../lib/element-refs";
import { unpackedExtensionId } from "../lib/extension-identity";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";
import { evalTokenPresent } from "../lib/session-paths";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";
import type * as RdpModule from "../lib/rdp";
import type { RdpTab } from "../lib/rdp";

const cliCalls: string[][] = [];
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      cliCalls.push(cli);

      return JSON.stringify({ ok: true });
    },
  };
});

let cdpPort: { port: number; source: "contract" } | null = { port: 9222, source: "contract" };
vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => cdpPort, resolveRdpPort: async () => ({ port: 6000, source: "contract" as const }) };
});

type Target = { id: string; type: string; url: string; title: string };
type ScriptKind = "size" | "locate" | "point" | "dom-click" | "fill" | "text" | "focus" | "visibility";
let cdpTargets: Target[] = [];
const evaluations: Array<{ kind: ScriptKind; expression: string; sessionId?: string }> = [];
const mouse: Array<Record<string, unknown>> = [];
let pageAnswer: (kind: ScriptKind, polls: number) => unknown = () => ({ matches: 0 });
let attached = 0;
let disconnected = 0;
let page: { loaderId: string; entryId: number; url: string } | null = null;
let withheldMoveAcks: Array<() => void> | null = null;
let wheelTimesOut = false;
let documents: Record<string, string> = {};

function scriptKind(expression: string): ScriptKind {
  if (expression === "document.visibilityState") return "visibility";
  if (expression.includes("getViews")) return "size";
  if (expression.includes("scrollIntoView")) return "point";
  if (expression.includes("el.click()")) return "dom-click";
  if (expression.includes('new Event("input"')) return "fill";
  if (expression.includes("truncated: full.length")) return "text";
  if (expression.includes("focused:")) return "focus";

  return "locate";
}

vi.mock("../lib/cdp", () => {
  class CDPClient {
    static async discoverTargets() {
      return cdpTargets;
    }
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:9222/devtools/browser/x";
    }
    connect(): Promise<void> {
      return Promise.resolve();
    }
    async attachToTarget(targetId: string) {
      attached += 1;

      return `session-${targetId}`;
    }
    async sendCommand(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
      if (method === "Runtime.evaluate" && params.expression === "location.href") return { result: { type: "string", value: documents[String(sessionId)] ?? "chrome://history/" } };

      if (method === "Runtime.evaluate") {
        const expression = String(params.expression);
        const kind = scriptKind(expression);
        evaluations.push({ kind, expression, sessionId });

        return { result: { type: "object", value: pageAnswer(kind, evaluations.length) } };
      }

      if (method === "Input.dispatchMouseEvent") mouse.push({ ...params, sessionId });
      if (wheelTimesOut && method === "Input.dispatchMouseEvent" && params.type === "mouseWheel") throw new Error("CDP command timed out (15000ms): Input.dispatchMouseEvent");

      const held = withheldMoveAcks;
      if (held && method === "Input.dispatchMouseEvent" && params.type === "mouseMoved") return new Promise((resolve) => held.push(() => resolve({})));

      if (page && method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "F1", loaderId: page.loaderId, url: page.url, domainAndRegistry: "", securityOrigin: "chrome-extension://x", mimeType: "text/html", adFrameStatus: { adFrameType: "none" }, secureContextType: "Secure", crossOriginIsolatedContextType: "NotIsolated", gatedAPIFeatures: [] } } };
      }

      if (page && method === "Page.getNavigationHistory") {
        return { currentIndex: 1, entries: [{ id: 2, url: "about:blank", userTypedURL: "about:blank", title: "", transitionType: "typed" }, { id: page.entryId, url: page.url, userTypedURL: page.url, title: "Popup", transitionType: "link" }] };
      }

      return {};
    }
    disconnect() {
      disconnected += 1;
    }
  }

  return { CDPClient };
});

let geckoTabs: RdpTab[] = [];
let toolbarPopupOpen = false;
const rdpReads: Array<{ kind: ScriptKind; actor?: string }> = [];
vi.mock("../lib/rdp", async (importOriginal) => {
  const actual = await importOriginal<typeof RdpModule>();

  return {
    ...actual,
    rdpListTabs: async () => geckoTabs,
    rdpEvaluateInAddon: async (_port: number, options: { expression: string }) => {
      if (!toolbarPopupOpen) return { ok: false, name: "TargetNotFound", message: "no toolbar popup is open" };
      if (options.expression === "document.title") return { ok: true, value: "Lens" };
      if (options.expression.includes("getViews")) return { ok: true, value: { toolbarPopup: true, width: 24, height: 30 } };

      return { ok: true, value: pageAnswer(scriptKind(options.expression), 1) };
    },
    rdpEvaluateInTab: async (_port: number, options: { select: (tabs: RdpTab[]) => RdpTab | null | undefined; expression: string }) => {
      const picked = options.select(geckoTabs);
      if (!picked) return { ok: false, name: "TargetNotFound", message: "no open tab matches" };

      const kind = scriptKind(options.expression);
      rdpReads.push({ kind, actor: picked.actor });

      return { ok: true, value: pageAnswer(kind, rdpReads.length), tab: { url: String(picked.url), title: "" } };
    },
  };
});

const element = await import("../tools/element");
const { locateScript, pointScript, domClickScript, fillScript, textScript, focusScript, clipboardWritesScript, ELEMENT_ACTIONS } = await import("../lib/element-act");
const { tools } = await import("../index");
const { rememberOpenedSurface } = await import("../lib/surface-targets");
const { TOOL_POLICY, isToolListed, DEFAULT_SERVER_OPTIONS } = await import("../lib/tool-policy");

const tmpDirs: string[] = [];

function project(manifest: Record<string, unknown>, browser = "chrome"): { dir: string; id: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-element-"));
  tmpDirs.push(dir);
  const distPath = path.join(dir, "dist", browser);
  fs.mkdirSync(distPath, { recursive: true });
  fs.writeFileSync(path.join(distPath, "manifest.json"), JSON.stringify(manifest));
  const readyDir = path.join(dir, "dist", "extension-js", browser);
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(path.join(readyDir, "ready.json"), JSON.stringify({ status: "ready", distPath }));

  return { dir, id: unpackedExtensionId(distPath) };
}

const MV3 = { manifest_version: 3, name: "F", action: { default_popup: "popup.html" } };

const popupOpen = (id: string, targetId = "pop"): Target => ({
  id: targetId,
  type: "page",
  url: `chrome-extension://${id}/popup.html`,
  title: "Popup",
});

const button = {
  tag: "button",
  id: "save",
  type: "submit",
  text: "Save",
  disabled: false,
  readOnly: false,
  editable: false,
  visible: true,
  rect: { x: 10, y: 20, width: 80, height: 30 },
};

const field = { ...button, tag: "input", id: "name", type: "text", text: "", editable: true };

afterEach(() => {
  cliCalls.length = 0;
  evaluations.length = 0;
  mouse.length = 0;
  cdpTargets = [];
  cdpPort = { port: 9222, source: "contract" };
  pageAnswer = () => ({ matches: 0 });
  attached = 0;
  disconnected = 0;
  page = null;
  for (const ack of withheldMoveAcks ?? []) ack();
  withheldMoveAcks = null;
  wheelTimesOut = false;
  documents = {};
  geckoTabs = [];
  rdpReads.length = 0;

  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("extension_element is registered as a local act that needs no eval gate", () => {
  it("serves ten bounded actions behind an untrusted fence, both twins listed by default (ledger 1108)", () => {
    expect(tools.map((t) => t.schema.name)).toContain("extension_element");
    expect(isToolListed("extension_element", DEFAULT_SERVER_OPTIONS)).toBe(false);
    expect(isToolListed("extension_element_act", DEFAULT_SERVER_OPTIONS)).toBe(true);
    expect(TOOL_POLICY.extension_element_read).toMatchObject({ group: "local", untrusted: true, annotations: { readOnlyHint: true } });
    expect(isToolListed("extension_element_read", DEFAULT_SERVER_OPTIONS)).toBe(true);
    expect(TOOL_POLICY.extension_element).toMatchObject({ group: "local", untrusted: true });
    expect(TOOL_POLICY.extension_element.annotations.readOnlyHint).toBe(false);
    expect(ELEMENT_ACTIONS).toEqual(["click", "fill", "text", "wait", "move", "press", "release", "type", "key", "scroll"]);
    expect(element.schema.inputSchema.required).toEqual(["projectPath", "action"]);
    expect(element.schema.description).not.toMatch(/allowEval: true/);
  });

  it("builds page scripts that parse as JavaScript and carry the selector and value as data, never as code", () => {
    const selector = 'button[data-x="1"]';
    const value = '"); alert(1); ("';

    for (const source of [locateScript(selector), pointScript(selector), domClickScript(selector), fillScript(selector, value), textScript(selector), focusScript(selector)]) {
      expect(() => new vm.Script(source)).not.toThrow();
      expect(source).toContain(JSON.stringify(selector));
    }

    expect(fillScript(selector, value)).toContain(JSON.stringify(value));
    expect(fillScript(selector, value)).toContain(`var value = ${JSON.stringify(value)};`);
  });
});

describe("extension_element click", () => {
  it("sends a real mouse press and release at the element's center over CDP, with no eval token and no engine verb", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ matches: 1, element: button, point: { x: 50, y: 35 }, covered: false });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "chrome" }));

    expect(evalTokenPresent(p.dir, "chrome")).toBe(false);
    expect(cliCalls).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.status).toBe("acted");
    expect(result.value).toMatchObject({ action: "click", selector: "#save", input: "mouse", element: { tag: "button", id: "save" }, target: { targetId: "pop" } });
    expect(evaluations.map((e) => e.kind)).toEqual(["point", "locate", "locate"]);
    expect(evaluations[0].sessionId).toBe("session-pop");
    expect(mouse.map((m) => m.type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
    expect(mouse[1]).toMatchObject({ x: 50, y: 35, button: "left", clickCount: 1, sessionId: "session-pop" });
    expect(result.hint).toContain("user gesture");
    expect(result.hint).toContain("extension_element_read action: \"text\"");
    expect(disconnected).toBe(1);
  });

  it("falls back to a DOM click when another element covers the center, and says so", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = (kind) =>
      kind === "point"
        ? { matches: 1, element: button, point: { x: 50, y: 35 }, covered: true }
        : { matches: 1, element: button, clicked: true };

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "chrome" }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("acted");
    expect(result.value.input).toBe("dom");
    expect(mouse).toEqual([]);
    expect(evaluations.map((e) => e.kind)).toEqual(["point", "dom-click", "locate"]);
    expect(result.warnings.join(" ")).toContain("another element covers the center");
  });

  it("falls back to a DOM click when the element has no visible box", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = (kind) =>
      kind === "point"
        ? { matches: 1, element: { ...button, visible: false, rect: { x: 0, y: 0, width: 0, height: 0 } } }
        : { matches: 1, element: button, clicked: true };

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "chrome" }));

    expect(result.status).toBe("acted");
    expect(result.value.input).toBe("dom");
    expect(mouse).toEqual([]);
    expect(result.warnings.join(" ")).toContain("no visible box");
  });
});

describe("1576 and 1577: a click says when it scrolled and where a copy landed", () => {
  it("names the scroll distance, and points a copy click to navigator.clipboard.readText in that page, never pbpaste", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    let writes = 0;
    pageAnswer = (kind) =>
      kind === "point"
        ? { matches: 1, element: button, point: { x: 50, y: 35 }, covered: false, scrolled: { x: 0, y: 39 } }
        : { matches: 0, clipboardWrites: writes };

    const plain = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "chrome" }));

    expect(plain.hint).toContain("scrolled the element into view (39 px down)");
    expect(plain.hint).not.toContain("clipboard");

    writes = 1;
    const copied = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "chrome" }));

    expect(copied.hint).toContain("The page wrote to the clipboard during the click");
    expect(copied.hint).toContain('extension_eval {targetId: "pop", expression: "navigator.clipboard.readText()"}');
    expect(copied.hint).toContain("clipboardRead permission");
    expect(copied.hint).toMatch(/Never read the person's own clipboard \(pbpaste\)/);
    expect(copied.hint).toContain('The page wrote to the clipboard during the click; read what it copied in that page with extension_eval {targetId: "pop", expression: "navigator.clipboard.readText()"}. It needs the document focused, and an extension page needs the clipboardRead permission or a user gesture (eval runs carry one). Never');

    registerSession({ pid: process.pid, browser: "chrome", projectPath: p.dir, command: "dev", allowEval: false });
    const refused = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "chrome" })).hint;
    removeSession(p.dir, "chrome", process.pid);
    removeSessionMarker(p.dir, "chrome", process.pid);

    expect(refused).not.toContain("extension_eval");
    expect(refused).toContain('The page wrote to the clipboard during the click; reading what it copied runs navigator.clipboard.readText() in that page (targetId "pop"), which needs a session started with allowEval: true. Never read');
  });

  it("the page script measures the scroll, flags a copy control and counts clipboard writes", () => {
    const run = (html: { text: string; moved: number; writes: boolean }) => {
      const writes: string[] = [];
      let y = 91;
      const el = {
        tagName: "BUTTON",
        innerText: html.text,
        id: "",
        getAttribute: () => null,
        getBoundingClientRect: () => ({ x: 0, y, width: 40, height: 20 }),
        scrollIntoView: () => {
          y -= html.moved;
        },
      };
      const clipboard: Record<string, unknown> = { writeText: (t: string) => writes.push(t) };
      const context = vm.createContext({
        document: { querySelectorAll: () => [el], elementFromPoint: () => el, addEventListener: () => undefined },
        navigator: { clipboard },
      });
      context.window = context;
      context.window.getComputedStyle = () => ({ visibility: "visible", display: "block" });
      const located = vm.runInContext(pointScript("#b", true), context);
      if (html.writes) (clipboard.writeText as (t: string) => void)("hello");

      return { located, after: vm.runInContext(clipboardWritesScript(), context), writes };
    };

    const copy = run({ text: "Copy count", moved: 39, writes: true });

    expect(copy.located).toMatchObject({ scrolled: { x: 0, y: 39 }, copyLike: true });
    expect(copy.after.clipboardWrites).toBe(1);
    expect(copy.writes).toEqual(["hello"]);

    const still = run({ text: "Save", moved: 0, writes: false });

    expect(still.located.scrolled).toBeUndefined();
    expect(still.located.copyLike).toBe(false);
    expect(still.after.clipboardWrites).toBe(0);
  });
});

describe("extension_element fill and text", () => {
  it("fills a field and answers acted with the field's new summary", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ matches: 1, element: { ...field, text: "Ada" }, filled: true });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "fill", selector: "#name", value: "Ada", context: "popup", browser: "chrome" }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("acted");
    expect(result.value).toMatchObject({ action: "fill", input: "dom", element: { tag: "input", text: "Ada" } });
    expect(evaluations.map((e) => e.kind)).toEqual(["fill"]);
    expect(evaluations[0].expression).toContain(JSON.stringify("Ada"));
    expect(result.hint).toContain("input and change events");
  });

  it("refuses fill without a value before touching the session", async () => {
    const p = project(MV3);

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "fill", selector: "#name", context: "popup", browser: "chrome" }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("bad-request");
    expect(result.error.message).toContain("needs value");
    expect(attached).toBe(0);
  });

  it("answers not-editable with the reason for a disabled field, a read-only field, a button and a missing option", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ["disabled", { ...field, disabled: true, editable: false }, "is disabled"],
      ["read-only", { ...field, readOnly: true, editable: false }, "is read-only"],
      ["not-a-field", button, "not a field"],
      ["no-such-option", { ...field, tag: "select", type: undefined }, "has no option"],
    ];

    for (const [reason, summary, words] of cases) {
      pageAnswer = () => ({ matches: 1, element: summary, notEditable: reason });

      const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "fill", selector: "#name", value: "x", context: "popup", browser: "chrome" }));

      expect(result.ok, reason).toBe(false);
      expect(result.status, reason).toBe("not-editable");
      expect(result.error.code, reason).toBe("E_ELEMENT_NOT_EDITABLE");
      expect(result.error.message, reason).toContain(words);
      expect(result.value.reason, reason).toBe(reason);
    }

    expect(mouse).toEqual([]);
  });

  it("reads an element's text", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ matches: 1, element: { ...button, tag: "p", id: "status", type: undefined }, text: "Saved 3 items", truncated: false });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "#status", context: "popup", browser: "chrome" }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("text");
    expect(result.value.text).toBe("Saved 3 items");
    expect(result.value.truncated).toBe(false);
    expect(evaluations.map((e) => e.kind)).toEqual(["text", "size"]);
    expect(mouse).toEqual([]);
  });
});

describe("extension_element answers a fixed status when the selector does not resolve to one element", () => {
  it("no element matches", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ matches: 0 });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#nope", context: "popup", browser: "chrome" }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("no-match");
    expect(result.error.code).toBe("E_ELEMENT_NOT_FOUND");
    expect(result.error.message).toContain("nothing was done");
    expect(result.value.matches).toBe(0);
    expect(result.hint).toContain('action: "wait"');
    expect(mouse).toEqual([]);
  });

  it("N elements match, with the first few listed", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ matches: 3, elements: [button, { ...button, id: "cancel", text: "Cancel" }, { ...button, id: "close", text: "Close" }] });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "button", context: "popup", browser: "chrome" }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("ambiguous");
    expect(result.error.code).toBe("E_ELEMENT_AMBIGUOUS");
    expect(result.error.message).toContain("3 elements match");
    expect(result.value.elements.map((e: { id: string }) => e.id)).toEqual(["save", "cancel", "close"]);
    expect(mouse).toEqual([]);
  });

  it("an invalid selector is a bad request, not a page exception", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ invalidSelector: "'#[' is not a valid selector" });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "#[", context: "popup", browser: "chrome" }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("bad-request");
    expect(result.error.name).toBe("BadSelector");
  });
});

describe("extension_element wait", () => {
  it("polls until the one matching element is visible", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = (_kind, polls) => (polls < 3 ? { matches: 0 } : { matches: 1, element: button });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "wait", selector: "#save", context: "popup", browser: "chrome", timeout: 3_000 }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("visible");
    expect(result.value.polls).toBe(3);
    expect(evaluations.map((e) => e.kind)).toEqual(["locate", "locate", "locate", "size"]);
    expect(attached).toBe(2);
    expect(result.hint).toContain('action: "click"');
  });

  it("times out with the last count when the element never shows, within the bounded budget", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ matches: 1, element: { ...button, visible: false } });
    const started = Date.now();

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "wait", selector: "#save", context: "popup", browser: "chrome", timeout: 100 }));

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("timeout");
    expect(result.error.code).toBe("E_WAIT_TIMEOUT");
    expect(result.error.message).toContain("never became visible");
    expect(result.value.matches).toBe(1);
    expect(result.value.budgetMs).toBe(500);
    expect(result.value.polls).toBeGreaterThanOrEqual(2);
    expect(result.hint).toContain("Never sleep");
  });
});

describe("extension_element picks its target the way extension_eval and extension_dom_snapshot do", () => {
  it("a declared surface that is not open answers no-target with the extension_open call", async () => {
    const p = project(MV3);
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "chrome" }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("no-target");
    expect(result.error.code).toBe("E_NO_TARGET");
    expect(result.hint).toContain('extension_open surface: "popup"');
    expect(attached).toBe(0);
  });

  it("a surface the manifest does not declare answers no-surface", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "options", browser: "chrome" }));

    expect(result.status).toBe("no-surface");
    expect(result.error.code).toBe("E_NO_SURFACE_DOCUMENT");
  });

  it("a web page is picked by url, and a url that matches different pages is refused", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "a", type: "page", url: "https://example.com/", title: "Example" },
      { id: "b", type: "page", url: "https://example.com/other", title: "Other" },
    ];

    pageAnswer = () => ({ matches: 1, element: button, point: { x: 1, y: 1 }, covered: false });

    const one = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", url: "example.com/other", browser: "chrome" }));
    expect(one.status).toBe("acted");
    expect(one.value.target).toEqual({ targetId: "b", url: "https://example.com/other" });

    const two = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", url: "example.com", browser: "chrome" }));
    expect(two.ok).toBe(false);
    expect(two.status).toBe("ambiguous-target");
    expect(two.error.code).toBe("E_AMBIGUOUS_TARGET");

    const none = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", url: "nowhere.test", browser: "chrome" }));
    expect(none.status).toBe("no-matching-target");
    expect(none.error.code).toBe("E_NO_MATCHING_TARGET");
    expect(none.hint).toContain(
      "targetId is a CDP target id, NOT a chrome.tabs id: do not pass it as `tab`. Pass it as `targetId` to extension_screenshot, extension_dom_snapshot, extension_inspect or extension_eval to pick that exact page, or target a tab with `tabUrl` (URL substring) or `url`; if you need a numeric tab id, call extension_dom_snapshot with listTabs: true.",
    );

    registerSession({ pid: process.pid, browser: "chrome", projectPath: p.dir, command: "dev", allowEval: false });
    const refused = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", url: "nowhere.test", browser: "chrome" })).hint;
    removeSession(p.dir, "chrome", process.pid);
    removeSessionMarker(p.dir, "chrome", process.pid);

    expect(refused).not.toContain("extension_eval");
    expect(refused).toContain("Pass it as `targetId` to extension_screenshot, extension_dom_snapshot or extension_inspect to pick that exact page");
  });

  it("a targetId that is gone answers target-not-found with the live targets", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "#save", targetId: "gone", browser: "chrome" }));

    expect(result.status).toBe("target-not-found");
    expect(result.error.code).toBe("E_TARGET_NOT_FOUND");
    expect(result.value.liveTargets).toEqual([{ targetId: "pop", url: `chrome-extension://${p.id}/popup.html` }]);
  });

  it("1698: a DevTools panel is reached by its targetId, its url and context devtools, never the registrar", async () => {
    const p = project({ ...MV3, devtools_page: "devtools/index.html" });
    const frontend: Target = { id: "front", type: "page", url: "devtools://devtools/bundled/devtools_app.html", title: "DevTools" };
    const registrar = { id: "reg", type: "other", url: `chrome-extension://${p.id}/devtools/index.html`, title: "" };
    const panel = { id: "panel", type: "iframe", url: `chrome-extension://${p.id}/panel/index.html`, title: "", parentId: "front" };
    cdpTargets = [frontend, registrar, panel, { id: "web", type: "page", url: "https://example.com/", title: "Example" }];
    pageAnswer = () => ({ matches: 1, element: button, point: { x: 1, y: 1 }, covered: false });
    const want = { targetId: "panel", url: panel.url };

    for (const route of [{ targetId: "panel" }, { url: panel.url }, { context: "devtools" }]) {
      const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", browser: "chrome", ...route }));

      expect(result.status).toBe("acted");
      expect(result.value.target).toEqual(want);
      if ("url" in route) continue;

      expect(result.value.context).toBe("devtools");
      expect(result.warnings).toContain("DevTools panel targetId panel; devtools page targetId reg.");
    }

    pageAnswer = () => ({ matches: 0 });
    const missed = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#gone", browser: "chrome", context: "devtools" }));

    expect(missed.error.code).toBe("E_ELEMENT_NOT_FOUND");
    expect(missed.warnings).toEqual([`context: "devtools" is the extension's DevTools panel (${panel.url}, targetId panel); the extension's devtools page that registers it (chrome-extension://${p.id}/devtools/index.html) is targetId reg: pass that targetId to read it.`]);

    cdpTargets = [frontend, registrar];
    const closed = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "devtools", browser: "chrome" }));

    expect(closed.error.code).toBe("E_NO_TARGET");
    expect(closed.error.message).toContain("registers the panel");
    expect(closed.hint).toContain('extension_open surface: "devtools"');
    expect(closed.hint).toContain("is targetId reg: pass that targetId to read it");
  });

  it("1774: context content and page pick a web page's tab, by url or the one open, and name the tab when several are", async () => {
    const p = project(MV3);
    const wiki: Target = { id: "wiki", type: "page", url: "https://en.wikipedia.org/wiki/Browser_extension", title: "Wiki" };
    const news: Target = { id: "news", type: "page", url: "https://news.example.org/", title: "News" };
    pageAnswer = () => ({ matches: 1, element: button, text: "Browser extension", truncated: false });
    const read = async (extra: Record<string, unknown>) => JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "#firstHeading", browser: "chrome", ...extra }));
    const schemaContext = element.schema.inputSchema.properties.context as { enum: string[] };

    expect(schemaContext.enum).toEqual(expect.arrayContaining(["content", "page"]));

    cdpTargets = [wiki, { id: "pop", type: "page", url: `chrome-extension://${p.id}/popup.html`, title: "Popup" }];
    const only = await read({ context: "content" });

    expect(only.value.target).toEqual({ targetId: "wiki", url: wiki.url });
    expect(only.warnings.join(" ")).toContain(`the one web page open, ${wiki.url}`);

    cdpTargets = [wiki, news];
    expect((await read({ context: "content", url: "wikipedia" })).value.target).toEqual({ targetId: "wiki", url: wiki.url });

    const several = await read({ context: "page" });

    expect(several).toMatchObject({ ok: false, status: "bad-request", value: { openPages: [{ targetId: "wiki", url: wiki.url }, { targetId: "news", url: news.url }] } });
    expect(several.error.message).toBe('context: "page" needs the tab named when 2 web pages are open: pass url (a substring or * glob of its address) or targetId.');
  });

  it("1769: history, bookmarks and newtab resolve the tab that keeps the browser url while it shows this extension's override", async () => {
    const p = project({ ...MV3, chrome_url_overrides: { history: "history.html", bookmarks: "bookmarks.html", newtab: "newtab.html" } });
    const web: Target = { id: "web", type: "page", url: "https://example.com/", title: "Example" };
    pageAnswer = () => ({ matches: 1, element: field, text: "", truncated: false });
    documents = { "session-hist": `chrome-extension://${p.id}/history.html`, "session-book": `chrome-extension://${p.id}/bookmarks.html#folder=1`, "session-ntp": `chrome-extension://${p.id}/newtab.html` };
    const act = async (context: string) => JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "#filter", context, browser: "chrome" }));

    cdpTargets = [web, { id: "hist", type: "page", url: "chrome://history/", title: "History" }, { id: "book", type: "page", url: "chrome://bookmarks/", title: "Bookmarks" }, { id: "ntp", type: "page", url: "chrome://newtab/", title: "New Tab" }];
    expect((await act("history")).value.target).toEqual({ targetId: "hist", url: "chrome://history/" });
    expect((await act("bookmarks")).value.target).toEqual({ targetId: "book", url: "chrome://bookmarks/" });
    expect((await act("newtab")).value.target).toEqual({ targetId: "ntp", url: "chrome://newtab/" });

    cdpTargets = [web, { id: "own-ntp", type: "page", url: `chrome-extension://${p.id}/newtab.html`, title: "New Tab" }];
    expect((await act("newtab")).value.target).toEqual({ targetId: "own-ntp", url: `chrome-extension://${p.id}/newtab.html` });

    cdpTargets = [web, { id: "other", type: "page", url: "chrome://history/", title: "History" }];
    documents = { "session-other": "chrome-extension://abcdefghijklmnopabcdefghijklmnop/history.html" };
    const none = await act("history");

    expect(none.status).toBe("no-target");
    expect(none.error.code).toBe("E_NO_TARGET");
    expect(none.value.wanted).toEqual([`chrome-extension://${p.id}/history.html`, "chrome://history/"]);
    expect(none.error.message).toContain(`No open page at chrome-extension://${p.id}/history.html or chrome://history/ showing it`);
    expect(none.hint).toContain('Open it first with extension_open surface: "history"');
  });

  it("1769: of several tabs showing a surface, the one extension_open opened last wins, else the most recent, and the answer names the pick", async () => {
    const p = project({ ...MV3, chrome_url_overrides: { history: "history.html" } });
    pageAnswer = () => ({ matches: 1, element: field, text: "", truncated: false });
    documents = { "session-browser-page": `chrome-extension://${p.id}/history.html` };
    cdpTargets = [{ id: "rendered", type: "page", url: `chrome-extension://${p.id}/history.html`, title: "History" }, { id: "browser-page", type: "page", url: "chrome://history/", title: "History" }];
    const act = async () => JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "#filter", context: "history", browser: "chrome" }));

    const recent = await act();
    expect(recent.value.target.targetId).toBe("rendered");
    expect(recent.warnings.join(" ")).toContain("2 open tabs show the history");
    expect(recent.warnings.join(" ")).toContain("the most recently active one");

    rememberOpenedSurface(p.dir, "chrome", "history", "browser-page");
    const opened = await act();
    expect(opened.value.target).toEqual({ targetId: "browser-page", url: "chrome://history/" });
    expect(opened.warnings.join(" ")).toContain("this used targetId browser-page, the one extension_open opened last");
  });

  it("no context, url or targetId is a bad request that names the three", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "#save", browser: "chrome" }));

    expect(result.status).toBe("bad-request");
    expect(result.error.message).toContain("context");
    expect(result.error.message).toContain("targetId");
  });

  it("reads text and waits on Firefox over the debugger protocol, and an act refusal names the read that works (ledger 2104)", async () => {
    const p = project(MV3, "firefox");
    const panel = "moz-extension://1e5c8097-57a9-4052-bd54-d5d37a7086de/multi-panel/multi-panel.html";
    geckoTabs = [
      { actor: "tab1", browserId: 4, url: "https://example.com/", title: "Example" },
      { actor: "tab2", browserId: 7, url: panel, title: "Panels" },
      { actor: "tab3", browserId: 9, url: "moz-extension://1e5c8097-57a9-4052-bd54-d5d37a7086de/popup.html", title: "Popup" },
    ];

    pageAnswer = (kind) => (kind === "text" ? { matches: 1, element: { ...button, tag: "body", id: undefined }, text: "ChatGPT Claude Gemini", truncated: false } : { matches: 1, element: button });

    const text = JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "body", context: "page", url: "multi-panel/multi-panel.html", browser: "firefox" }));
    const waited = JSON.parse(await element.handler({ projectPath: p.dir, action: "wait", selector: "#save", context: "popup", browser: "firefox" }));
    const click = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "firefox" }));

    expect(text).toMatchObject({ ok: true, status: "text", value: { text: "ChatGPT Claude Gemini", truncated: false, target: { targetId: "7", url: panel }, element: { rect: { x: 10, y: 20, width: 80, height: 30 } } } });
    expect(waited).toMatchObject({ ok: true, status: "visible", value: { target: { targetId: "9" }, element: { id: "save" } } });
    expect(waited.hint).toContain('read it with action: "text"');
    expect(rdpReads).toEqual([{ kind: "text", actor: "tab2" }, { kind: "locate", actor: "tab3" }]);
    expect(click).toMatchObject({ ok: false, status: "unsupported-browser", error: { code: "E_UNSUPPORTED_BROWSER" } });
    expect(click.hint).toContain("extension_element_read");
    expect(click.hint).toContain("extension_eval");
    expect(click.hint).toContain("An eval click carries no user activation");
    expect(click.hint).not.toContain("extension_dom_snapshot still reads");
    expect(attached).toBe(0);
    expect(cliCalls).toEqual([]);
  });

  it("reads the open Firefox toolbar popup, which is no tab, by context and by the handle that read gave", async () => {
    const p = project(MV3, "firefox");
    geckoTabs = [{ actor: "tab1", browserId: 4, url: "https://example.com/", title: "Example" }];
    toolbarPopupOpen = true;
    pageAnswer = () => ({ matches: 1, element: { ...button, tag: "body", id: undefined }, text: "Saved", truncated: false });
    const read = async (named: Record<string, unknown>) => JSON.parse(await element.handler({ projectPath: p.dir, action: "text", browser: "firefox", selector: "body", ...named }));
    const byContext = await read({ context: "popup" });
    const byTarget = await read({ targetId: byContext.value.target.targetId });
    toolbarPopupOpen = false;
    const closed = await read({ context: "popup" });

    expect(byContext).toMatchObject({ ok: true, value: { text: "Saved", popupSize: { toolbarPopup: true, width: 24 } } });
    expect(byContext.warnings.join(" ")).toContain("too narrow to use");
    expect([byTarget.ok, byTarget.value.text, closed.ok, closed.status]).toEqual([true, "Saved", false, "no-target"]);
  });

  it("answers no-session when the session has no CDP port", async () => {
    const p = project(MV3);
    cdpPort = null;

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#save", context: "popup", browser: "chrome" }));

    expect(result.status).toBe("no-session");
    expect(result.error.code).toBe("E_NO_SESSION");
    expect(attached).toBe(0);
  });
});

describe("extension_element sends trusted input over the debug port", () => {
  it("answers sent with trusted: true on the picked page, warns when the point is covered, and refuses a bad request before attaching", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ matches: 1, element: button, point: { x: 50, y: 35 }, covered: true });
    const sent = JSON.parse(await element.handler({ projectPath: p.dir, context: "popup", action: "move", selector: "#save", points: [{ x: 60, y: 40 }] }));
    expect(sent).toMatchObject({ ok: true, status: "sent", value: { action: "move", trusted: true, path: [{ x: 50, y: 35 }, { x: 60, y: 40 }] } });
    expect(mouse.map((m) => [m.type, m.sessionId])).toEqual([["mouseMoved", "session-pop"], ["mouseMoved", "session-pop"]]);
    expect(sent.hint).toContain("isTrusted: true");
    expect(sent.warnings.join(" ")).toContain("covers");
    attached = 0;
    const refused = JSON.parse(await element.handler({ projectPath: p.dir, context: "popup", action: "key", key: "Hyperspace" }));
    expect(refused).toMatchObject({ ok: false, status: "bad-request" });
    expect(attached).toBe(0);
  });
});

describe("extension_element tells a stale handle from a wrong selector", () => {
  const status = { ...button, tag: "p", id: "status", type: undefined };

  async function readHandle(p: { dir: string; id: string }): Promise<string> {
    page = { loaderId: "5B1C2D8E9F0A1B2C3D4E5F6A7B8C9D0E", entryId: 7, url: `chrome-extension://${p.id}/popup.html` };
    pageAnswer = () => ({ matches: 1, element: status, text: "Saved", truncated: false });

    const read = JSON.parse(await element.handler({ projectPath: p.dir, action: "text", selector: "#status", context: "popup", browser: "chrome" }));

    expect(read.status).toBe("text");
    expect(typeof read.value.handle).toBe("string");

    return read.value.handle;
  }

  it("acts on the page the handle names with no selector or target repeated, while the page is unchanged", async () => {
    const p = project(MV3);
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }, popupOpen(p.id)];
    const handle = await readHandle(p);
    pageAnswer = () => ({ matches: 1, element: status, point: { x: 50, y: 35 }, covered: false });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", handle, browser: "chrome" }));

    expect(result.status).toBe("acted");
    expect(result.value).toMatchObject({ selector: "#status", target: { targetId: "pop" } });
    expect(mouse.map((m) => m.type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
  });

  it("answers E_TARGET_STALE naming the navigation or the reload, and the one read that refreshes the handle, with nothing done", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    const handle = await readHandle(p);
    const cases: Array<[string, { loaderId: string; entryId: number; url: string }, string]> = [
      ["another document", { loaderId: "A0B1C2D3E4F5061728394A5B6C7D8E9F", entryId: 9, url: `chrome-extension://${p.id}/next.html` }, `now shows chrome-extension://${p.id}/next.html`],
      ["a reload", { loaderId: "0F1E2D3C4B5A69788796A5B4C3D2E1F0", entryId: 7, url: `chrome-extension://${p.id}/popup.html` }, "reloaded since the read"],
      ["a history entry in the same document", { loaderId: "5B1C2D8E9F0A1B2C3D4E5F6A7B8C9D0E", entryId: 8, url: `chrome-extension://${p.id}/popup.html#done` }, "navigated since the read"],
    ];

    for (const [label, now, words] of cases) {
      page = now;
      evaluations.length = 0;
      pageAnswer = () => ({ matches: 1, element: status, point: { x: 50, y: 35 }, covered: false });

      const result = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", handle, browser: "chrome" }));

      expect(result.ok, label).toBe(false);
      expect(result.status, label).toBe("stale-target");
      expect(result.error.code, label).toBe("E_TARGET_STALE");
      expect(result.error.message, label).toContain(words);
      expect(result.value.stale, label).toBe("navigated");
      expect(result.hint, label).toContain('extension_element_read {action: "wait", selector: "#status", targetId: "pop"}');
      expect(evaluations, label).toEqual([]);
    }

    expect(mouse).toEqual([]);
  });

  it("answers E_TARGET_STALE re-rendered when the read's selector no longer names one element, and E_ELEMENT_NOT_FOUND for a new selector on the same page", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    const handle = await readHandle(p);
    pageAnswer = () => ({ matches: 0 });

    const rerendered = JSON.parse(await element.handler({ projectPath: p.dir, action: "fill", value: "x", handle, browser: "chrome" }));

    expect(rerendered.error.code).toBe("E_TARGET_STALE");
    expect(rerendered.value).toMatchObject({ stale: "re-rendered", matches: 0, selector: "#status" });
    expect(rerendered.error.message).toContain('"#status" matched one element then and matches 0 now');

    const wrong = JSON.parse(await element.handler({ projectPath: p.dir, action: "click", selector: "#nope", handle, browser: "chrome" }));

    expect(wrong.status).toBe("no-match");
    expect(wrong.error.code).toBe("E_ELEMENT_NOT_FOUND");
    expect(mouse).toEqual([]);
  });
});

describe("1689, 1690, 1691 and 1696: act answers the field's value, holds the button, and never waits on a hidden page", () => {
  const typed = (expression: string, el: Record<string, unknown>) => {
    const context = vm.createContext({ document: { querySelectorAll: () => [el] } });
    context.window = context;
    context.window.getComputedStyle = () => ({ visibility: "visible", display: "block" });

    return vm.runInContext(expression, context).element;
  };

  const input = (type: string, extra: Record<string, unknown>) => ({
    tagName: "INPUT",
    type,
    id: "",
    innerText: "",
    getAttribute: () => null,
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 40, height: 20 }),
    ...extra,
  });

  it("1689: the element summary carries an input's value, a masked password and a checkbox's checked, and type answers the value after the keys", async () => {
    expect(typed(locateScript("#note"), input("text", { value: "Hello from Claude" }))).toMatchObject({ tag: "input", text: "", value: "Hello from Claude" });
    expect(typed(locateScript("#pw"), input("password", { value: "s3cret" }))).toMatchObject({ value: "(hidden)" });
    expect(typed(locateScript("#otp"), input("text", { value: "123456", getAttribute: (name: string) => (name === "autocomplete" ? "one-time-code" : null) }))).toMatchObject({ value: "(hidden)" });
    const named: Record<string, unknown> = input("text", { value: "kept", isConnected: true });
    const other = input("text", { value: "other", isConnected: true });
    const surface = vm.createContext({ document: { querySelectorAll: () => [other] } });
    surface.window = surface;
    surface.window.getComputedStyle = () => ({ visibility: "visible", display: "block" });
    const ref = vm.runInContext(`(function () { ${ELEMENT_REFS_SOURCE}; return refFor(el); })()`, Object.assign(surface, { el: named }));
    expect(vm.runInContext(locateScript(ref), surface)).toMatchObject({ matches: 1, element: { value: "kept" } });
    named.isConnected = false;
    expect(vm.runInContext(locateScript(ref), surface)).toEqual({ matches: 0, goneRef: ref });
    expect(typed(locateScript("#ok"), input("checkbox", { value: "on", checked: true }))).toMatchObject({ checked: true });
    expect(typed(locateScript("#ok"), input("checkbox", { value: "on", checked: true })).value).toBeUndefined();

    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = (kind) =>
      kind === "focus" ? { matches: 1, element: { ...field, value: "" }, focused: true } : { matches: 1, element: { ...field, value: "Hello from Claude" } };

    const result = JSON.parse(await element.handler({ projectPath: p.dir, context: "popup", action: "type", selector: "#name", text: "Hello from Claude" }));

    expect(result.status).toBe("sent");
    expect(result.value.element.value).toBe("Hello from Claude");
    expect(evaluations.map((e) => e.kind)).toEqual(["focus", "locate"]);
  });

  it("1690: moves between a press and a release carry the held button, so pointer-capture drags move", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = () => ({ matches: 1, element: button, point: { x: 40, y: 156 }, covered: false });

    await element.handler({ projectPath: p.dir, context: "popup", action: "press", selector: "#save" });
    await element.handler({ projectPath: p.dir, context: "popup", action: "move", points: [{ x: 120, y: 156 }, { x: 220, y: 156 }] });
    await element.handler({ projectPath: p.dir, context: "popup", action: "release", x: 220, y: 156 });
    await element.handler({ projectPath: p.dir, context: "popup", action: "move", points: [{ x: 230, y: 156 }] });

    expect(mouse.map((m) => [m.type, m.x, m.button ?? null, m.buttons ?? null])).toEqual([
      ["mouseMoved", 40, null, null],
      ["mousePressed", 40, "left", 1],
      ["mouseMoved", 120, "left", 1],
      ["mouseMoved", 220, "left", 1],
      ["mouseReleased", 220, "left", 0],
      ["mouseMoved", 230, null, null],
    ]);
  });

  it("1691: a scroll on a hidden page is refused at once with the two routes, and no wheel event waits on the port", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    pageAnswer = (kind) => (kind === "visibility" ? "hidden" : { matches: 1, element: button, point: { x: 50, y: 35 }, covered: false, hidden: true });

    for (const target of [{ selector: "#history" }, { x: 50, y: 35 }]) {
      const result = JSON.parse(await element.handler({ projectPath: p.dir, context: "popup", action: "scroll", deltaY: 200, ...target }));

      expect(result).toMatchObject({ ok: false, status: "page-hidden", error: { code: "E_PAGE_HIDDEN" } });
      expect(result.error.message).toContain('document.visibilityState "hidden"');
      expect(result.hint).toContain("foreground: true");
      expect(result.hint).toContain("scrollBy");
      expect(result.hint).not.toContain("debug port");
    }

    expect(mouse).toEqual([]);
  });

  it("1742: a wheel that times out on a tab hidden by then answers the hidden-page refusal, never a dead session", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id, "F903")];
    wheelTimesOut = true;
    pageAnswer = (kind) => (kind === "visibility" ? "hidden" : { matches: 1, element: button, point: { x: 378, y: 221 }, covered: false });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, targetId: "F903", action: "scroll", selector: "#notes", deltaY: 600 }));

    expect(result).toMatchObject({ ok: false, status: "page-hidden", error: { code: "E_PAGE_HIDDEN" } });
    expect(result.hint).toContain("extension_open {foreground: true}");
    expect(result.hint).not.toContain("extension_dev");
    expect(mouse.map((m) => m.type)).toEqual(["mouseWheel"]);
  });

  it("a scroll refused on a hidden web page names extension_open with that page's url and foreground: true", async () => {
    const p = project(MV3);
    cdpTargets = [{ id: "W1", type: "page", url: "https://example.com/results", title: "Results" }];
    pageAnswer = (kind) => (kind === "visibility" ? "hidden" : { matches: 1, element: button, point: { x: 50, y: 35 }, covered: false, hidden: true });

    const result = JSON.parse(await element.handler({ projectPath: p.dir, targetId: "W1", action: "scroll", selector: "#list", deltaY: 200 }));

    expect(result).toMatchObject({ ok: false, status: "page-hidden" });
    expect(result.hint).toContain('extension_open {url: "https://example.com/results", foreground: true}');
    expect(mouse).toEqual([]);
  });

  it("1696: on a hidden page click, move and press do not wait on Chrome's withheld move ack, and say why once", async () => {
    const p = project(MV3);
    cdpTargets = [popupOpen(p.id)];
    withheldMoveAcks = [];
    pageAnswer = (kind) => (kind === "visibility" ? "hidden" : { matches: 1, element: button, point: { x: 50, y: 35 }, covered: false, hidden: true });

    const quick = async (args: Record<string, unknown>) => {
      const answer = element.handler({ projectPath: p.dir, context: "popup", ...args } as Parameters<typeof element.handler>[0]);
      const settled = await Promise.race([answer, new Promise<string>((resolve) => setTimeout(() => resolve("waited"), 500))]);

      expect(settled, JSON.stringify(args)).not.toBe("waited");

      return JSON.parse(settled);
    };

    const clicked = await quick({ action: "click", selector: "#save" });
    const moved = await quick({ action: "move", points: [{ x: 60, y: 40 }, { x: 70, y: 40 }, { x: 80, y: 40 }] });
    const pressed = await quick({ action: "press", selector: "#save" });
    await quick({ action: "release", x: 80, y: 40 });

    expect(clicked).toMatchObject({ ok: true, status: "acted", value: { input: "mouse" } });
    expect(moved).toMatchObject({ ok: true, status: "sent", value: { events: 3, hidden: true } });
    expect(pressed).toMatchObject({ ok: true, status: "sent", value: { hidden: true } });

    for (const answer of [clicked, moved, pressed]) {
      expect(answer.warnings.filter((w: string) => w.includes('visibilityState "hidden"'))).toHaveLength(1);
    }

    expect(mouse.filter((m) => m.type === "mouseMoved")).toHaveLength(5);
  });
});
