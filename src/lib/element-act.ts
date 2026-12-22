// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { setTimeout as sleep } from "node:timers/promises";

import { CDPClient } from "./cdp";
import { navigatedSince, pageStateOf, type ElementHandle, type PageState, type StaleReason } from "./element-handle";
import { INPUT_ACTIONS, isInputAction, sendInput, type HeldButton, type InputOutcome, type InputRequest, type MouseButton } from "./element-input";
import { ELEMENT_REFS_SOURCE } from "./element-refs";
import { SECRET_FIELD_SOURCE } from "./secret-field";
import { unresolved, type ElementSummary, type NotEditableReason, type PageRead, type Point } from "./element-types";

export type { ElementSummary, NotEditableReason, Point } from "./element-types";

export const ELEMENT_ACTIONS = ["click", "fill", "text", "wait", ...INPUT_ACTIONS] as const;

export type ElementAction = (typeof ELEMENT_ACTIONS)[number];

export const WAIT_DEFAULT_MS = 10_000;
export const WAIT_MIN_MS = 500;
export const WAIT_MAX_MS = 30_000;
export const WAIT_POLL_MS = 250;
export const TEXT_CAP = 4_000;

export type ClipboardSign = "wrote" | "copy-control";

const CLIPBOARD_WRITES = "__extensionDevClipboardWrites";

export type ElementOutcome =
  | { kind: "acted"; action: "click" | "fill"; element: ElementSummary; input: "mouse" | "dom"; note?: string; scrolled?: Point; clipboard?: ClipboardSign; hidden?: boolean }
  | { kind: "text"; element: ElementSummary; text: string; truncated: boolean; state?: PageState }
  | { kind: "visible"; element: ElementSummary; polls: number; elapsedMs: number; state?: PageState }
  | { kind: "stale"; reason: StaleReason; now: PageState; matches?: number }
  | { kind: "no-match"; polls?: number; elapsedMs?: number }
  | { kind: "ambiguous"; matches: number; elements: ElementSummary[] }
  | { kind: "not-editable"; element: ElementSummary; reason: NotEditableReason }
  | { kind: "timeout"; matches: number; element?: ElementSummary; polls: number; elapsedMs: number }
  | { kind: "bad-selector"; message: string }
  | { kind: "failed"; message: string; timedOut: boolean }
  | InputOutcome;

const SUMMARY_SOURCE = `function summary(el) {
  var rect = el.getBoundingClientRect();
  var inputType = el.tagName === "INPUT" ? String(el.type || "text").toLowerCase() : "";
  var holdsValue = el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el.tagName === "INPUT" && !/^(button|submit|reset|checkbox|radio|file|hidden|image)$/.test(inputType));
  var labeled = el.tagName === "INPUT" && /^(button|submit|reset)$/.test(inputType);
  var text = (labeled ? String(el.value || "") : holdsValue || el.tagName === "INPUT" ? "" : (el.innerText || el.textContent || "")).replace(/\\s+/g, " ").trim();
  var style = window.getComputedStyle(el);
  var visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none" && (typeof el.checkVisibility !== "function" || el.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
  var field = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable === true;
  var buttonLike = el.tagName === "INPUT" && /^(button|submit|reset|checkbox|radio|file|hidden|image|color|range)$/.test(String(el.type || "text").toLowerCase());
  var out = {
    tag: el.tagName.toLowerCase(),
    text: text.slice(0, 80),
    disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true",
    readOnly: el.readOnly === true,
    editable: field && !buttonLike && el.disabled !== true && el.readOnly !== true,
    visible: visible,
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
  };
  if (holdsValue && typeof el.value === "string") out.value = secretField(el) ? (el.value ? "(hidden)" : "") : el.value.slice(0, 200);
  if (inputType === "checkbox" || inputType === "radio") out.checked = el.checked === true;
  if (el.id) out.id = el.id;
  if (el.getAttribute("name")) out.name = el.getAttribute("name");
  if (el.tagName === "INPUT" || el.tagName === "BUTTON") out.type = String(el.type || "").toLowerCase();
  if (el.getAttribute("role")) out.role = el.getAttribute("role");
  return out;
}`;

const RESOLVE_SOURCE = `function resolve(selector) {
  var list;
  if (/^@e\\d+$/.test(selector)) { var held = nodeForRef(selector); if (!held) return { matches: 0, goneRef: selector }; list = [held]; }
  else try { list = document.querySelectorAll(selector); } catch (e) { return { invalidSelector: String((e && e.message) || e) }; }
  if (list.length === 0) return { matches: 0 };
  if (list.length > 1) return { matches: list.length, elements: Array.prototype.slice.call(list, 0, 5).map(summary) };
  return { matches: 1, el: list[0], element: summary(list[0]) };
}`;

function script(selector: string, body: string): string {
  return `(function () {
  ${SECRET_FIELD_SOURCE}
  ${ELEMENT_REFS_SOURCE}
  ${SUMMARY_SOURCE}
  ${RESOLVE_SOURCE}
  var found = resolve(${JSON.stringify(selector)});
  if (found.matches !== 1) return found;
  var el = found.el;
  ${body}
})()`;
}

export function locateScript(selector: string): string {
  return script(selector, "return { matches: 1, element: found.element };");
}

export function textScript(selector: string): string {
  return script(
    selector,
    `var full = (el.value !== undefined && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ? String(el.value) : (el.innerText || el.textContent || "")).replace(/[ \\t\\r]+/g, " ").replace(/\\n\\s*\\n+/g, "\\n").trim();
  var cap = ${TEXT_CAP};
  return { matches: 1, element: found.element, text: full.slice(0, cap), truncated: full.length > cap };`,
  );
}

const CLIPBOARD_WATCH = `extra.copyLike = /clipboard|copy(?!right)/i.test([el.innerText, el.id, el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("class"), el.getAttribute("data-action")].join(" "));
  window.${CLIPBOARD_WRITES} = 0;
  var board = navigator.clipboard;
  if (board && !board.${CLIPBOARD_WRITES}) {
    ["writeText", "write"].forEach(function (name) {
      var original = board[name];
      if (typeof original !== "function") return;
      board[name] = function () { window.${CLIPBOARD_WRITES} += 1; return original.apply(board, arguments); };
    });
    board.${CLIPBOARD_WRITES} = true;
    document.addEventListener("copy", function () { window.${CLIPBOARD_WRITES} += 1; }, true);
  }`;

export function pointScript(selector: string, watchClipboard = false): string {
  return script(
    selector,
    `var start = el.getBoundingClientRect();
  if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", inline: "center" });
  var element = summary(el);
  var rect = el.getBoundingClientRect();
  var moved = { x: Math.round(start.x - rect.x), y: Math.round(start.y - rect.y) };
  var extra = moved.x || moved.y ? { scrolled: moved } : {};
  ${watchClipboard ? CLIPBOARD_WATCH : ""}
  if (document.visibilityState === "hidden") extra.hidden = true;
  if (!element.visible) return Object.assign({ matches: 1, element: element }, extra);
  var x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  var top = document.elementFromPoint(x, y);
  var covered = !top || !(top === el || el.contains(top) || top.contains(el));
  return Object.assign({ matches: 1, element: element, point: { x: x, y: y }, covered: covered }, extra);`,
  );
}

export function clipboardWritesScript(): string {
  return `({ matches: 0, clipboardWrites: window.${CLIPBOARD_WRITES} || 0 })`;
}

export function focusScript(selector: string): string {
  return script(
    selector,
    `if (typeof el.focus === "function") el.focus();
  return { matches: 1, element: summary(el), focused: document.activeElement === el };`,
  );
}

export function domClickScript(selector: string): string {
  return script(selector, "el.click(); return { matches: 1, element: summary(el), clicked: true };");
}

export function fillScript(selector: string, value: string): string {
  return script(
    selector,
    `var element = found.element;
  if (element.disabled) return { matches: 1, element: element, notEditable: "disabled" };
  if (element.readOnly) return { matches: 1, element: element, notEditable: "read-only" };
  if (!element.editable) return { matches: 1, element: element, notEditable: "not-a-field" };
  var value = ${JSON.stringify(value)};
  if (typeof el.focus === "function") el.focus();
  if (el.tagName === "SELECT") {
    var option = Array.prototype.find.call(el.options, function (o) { return o.value === value; }) ||
      Array.prototype.find.call(el.options, function (o) { return (o.textContent || "").trim() === value; });
    if (!option) return { matches: 1, element: element, notEditable: "no-such-option" };
    el.value = option.value;
  } else if (el.isContentEditable === true && !/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
    el.textContent = value;
  } else {
    var proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    var descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor && descriptor.set) descriptor.set.call(el, value); else el.value = value;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { matches: 1, element: summary(el), filled: true };`,
  );
}

export interface ElementRequest extends Omit<InputRequest, "action"> {
  action: ElementAction;
  selector?: string;
  value?: string;
  timeoutMs?: number;
}

export function waitBudget(timeoutMs: number | undefined): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs)) return WAIT_DEFAULT_MS;

  return Math.min(WAIT_MAX_MS, Math.max(WAIT_MIN_MS, Math.round(timeoutMs)));
}

type EvaluateResponse = {
  result?: { value?: unknown };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
};

const heldButtons = new Map<string, MouseButton>();

export interface PageReader {
  read(expression: string): Promise<PageRead>;
}

export class PageSession implements PageReader {
  private readonly cdp = new CDPClient();
  private sessionId = "";

  constructor(
    private readonly port: number,
    private readonly targetId: string,
    private readonly commandTimeoutMs: number | undefined,
  ) {}

  async open(): Promise<void> {
    await this.cdp.connect(await CDPClient.discoverBrowserWsUrl(this.port));
    this.sessionId = await this.cdp.attachToTarget(this.targetId);
  }

  async read(expression: string): Promise<PageRead> {
    const response = (await this.cdp.sendCommand(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: false, userGesture: true },
      this.sessionId,
      this.commandTimeoutMs,
    )) as EvaluateResponse | undefined;

    if (response?.exceptionDetails) {
      const details = response.exceptionDetails;

      throw new Error(`the page threw while locating the element: ${details.exception?.description ?? details.text ?? "unknown error"}`);
    }

    const value = response?.result?.value;
    if (!value || typeof value !== "object") throw new Error("the page answered no element read");

    return value as PageRead;
  }

  async state(): Promise<PageState | null> {
    try {
      const tree = await this.cdp.sendCommand("Page.getFrameTree", {}, this.sessionId, this.commandTimeoutMs);
      const history = await this.cdp.sendCommand("Page.getNavigationHistory", {}, this.sessionId, this.commandTimeoutMs);

      return pageStateOf(tree, history);
    } catch {
      return null;
    }
  }

  async send(method: string, params: Record<string, unknown>): Promise<void> {
    await this.cdp.sendCommand(method, params, this.sessionId, this.commandTimeoutMs);
  }

  post(method: string, params: Record<string, unknown>): void {
    this.cdp.sendCommand(method, params, this.sessionId, this.commandTimeoutMs).catch(() => undefined);
  }

  async hidden(): Promise<boolean> {
    try {
      const response = (await this.cdp.sendCommand(
        "Runtime.evaluate",
        { expression: "document.visibilityState", returnByValue: true },
        this.sessionId,
        this.commandTimeoutMs,
      )) as EvaluateResponse | undefined;

      return response?.result?.value === "hidden";
    } catch {
      return false;
    }
  }

  get held(): HeldButton {
    const key = `${this.port}/${this.targetId}`;

    return {
      get: () => heldButtons.get(key),
      set: (button) => (button ? heldButtons.set(key, button) : heldButtons.delete(key)),
    };
  }

  async mouseClick(point: { x: number; y: number }, hidden = false): Promise<void> {
    const at = { x: Math.round(point.x), y: Math.round(point.y) };

    if (hidden) this.post("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    else await this.cdp.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }, this.sessionId, this.commandTimeoutMs);

    await this.cdp.sendCommand(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...at },
      this.sessionId,
      this.commandTimeoutMs,
    );

    await this.cdp.sendCommand(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...at },
      this.sessionId,
      this.commandTimeoutMs,
    );

    this.held.set(undefined);
  }

  close(): void {
    try {
      this.cdp.disconnect();
    } catch {
    }
  }
}

export async function waitVisible(page: PageReader, request: ElementRequest, clock = { now: () => Date.now(), sleep }): Promise<ElementOutcome> {
  const budgetMs = waitBudget(request.timeoutMs);
  const started = clock.now();
  let polls = 0;
  let last: PageRead = { matches: 0 };

  for (;;) {
    polls += 1;
    last = await page.read(locateScript(request.selector ?? ""));
    if ("invalidSelector" in last) return { kind: "bad-selector", message: last.invalidSelector };

    if (last.matches === 1 && "element" in last && last.element.visible) {
      return { kind: "visible", element: last.element, polls, elapsedMs: clock.now() - started };
    }

    if (clock.now() - started + WAIT_POLL_MS >= budgetMs) break;

    await clock.sleep(WAIT_POLL_MS);
  }

  const elapsedMs = clock.now() - started;
  const element = last.matches === 1 && "element" in last ? last.element : undefined;

  return { kind: "timeout", matches: last.matches, ...(element ? { element } : {}), polls, elapsedMs };
}

async function clipboardSign(page: PageSession, copyLike: boolean | undefined): Promise<{ clipboard?: ClipboardSign }> {
  let writes = 0;

  try {
    const read = (await page.read(clipboardWritesScript())) as unknown as { clipboardWrites?: unknown };
    writes = typeof read.clipboardWrites === "number" ? read.clipboardWrites : 0;
  } catch {
    writes = 0;
  }

  return writes > 0 ? { clipboard: "wrote" } : copyLike ? { clipboard: "copy-control" } : {};
}

async function clickOnce(page: PageSession, selector: string): Promise<ElementOutcome> {
  const located = await page.read(pointScript(selector, true));
  const refused = unresolved(located);
  if (refused) return refused;
  if (!("element" in located)) return { kind: "no-match" };

  const scrolled = located.scrolled ? { scrolled: located.scrolled } : {};

  if (located.point && !located.covered) {
    await page.mouseClick(located.point, located.hidden === true);

    const after = await page.read(locateScript(selector));
    const element = "element" in after && after.matches === 1 ? after.element : located.element;

    return {
      kind: "acted",
      action: "click",
      element,
      input: "mouse",
      ...scrolled,
      ...(located.hidden ? { hidden: true } : {}),
      ...(await clipboardSign(page, located.copyLike)),
    };
  }

  const clicked = await page.read(domClickScript(selector));
  const gone = unresolved(clicked);
  if (gone) return gone;

  return {
    kind: "acted",
    action: "click",
    element: "element" in clicked ? clicked.element : located.element,
    input: "dom",
    ...scrolled,
    ...(await clipboardSign(page, located.copyLike)),
    note: located.point
      ? "another element covers the center of this one, so the click was sent as a DOM click() on the element itself instead of a mouse press at that point; whatever covers it (an overlay, a modal) did not receive it."
      : "the element has no visible box (it is hidden or empty), so the click was sent as a DOM click() on it instead of a mouse press; listeners that need a pointer position did not see one.",
  };
}

async function fillOnce(page: PageSession, request: ElementRequest): Promise<ElementOutcome> {
  const filled = await page.read(fillScript(request.selector ?? "", request.value ?? ""));
  const refused = unresolved(filled);
  if (refused) return refused;
  if (!("element" in filled)) return { kind: "no-match" };
  if (filled.notEditable) return { kind: "not-editable", element: filled.element, reason: filled.notEditable };

  return { kind: "acted", action: "fill", element: filled.element, input: "dom" };
}

export async function textOnce(page: PageReader, selector: string): Promise<ElementOutcome> {
  const read = await page.read(textScript(selector));
  const refused = unresolved(read);
  if (refused) return refused;
  if (!("element" in read)) return { kind: "no-match" };

  return { kind: "text", element: read.element, text: read.text ?? "", truncated: read.truncated === true };
}

async function actOnce(page: PageSession, request: ElementRequest): Promise<ElementOutcome> {
  if (isInputAction(request.action)) return sendInput(page, { ...request, action: request.action }, { point: pointScript, focus: focusScript, locate: locateScript }, page.held);
  if (request.action === "wait") return waitVisible(page, request);
  if (request.action === "click") return clickOnce(page, request.selector ?? "");
  if (request.action === "fill") return fillOnce(page, request);

  return textOnce(page, request.selector ?? "");
}

const READS = new Set<ElementAction>(["text", "wait"]);

export const isReadAction = (action: ElementAction): action is "text" | "wait" => READS.has(action);

export async function actOnElement(
  port: number,
  targetId: string,
  request: ElementRequest,
  commandTimeoutMs?: number,
  handle: ElementHandle | null = null,
): Promise<ElementOutcome> {
  const page = new PageSession(port, targetId, commandTimeoutMs);

  try {
    await page.open();

    const before = handle || READS.has(request.action) ? await page.state() : null;

    if (handle && before && navigatedSince(handle, before)) return { kind: "stale", reason: "navigated", now: before };

    const outcome = await actOnce(page, request);

    if (handle && before && request.selector === handle.selector && (outcome.kind === "no-match" || outcome.kind === "ambiguous")) {
      return { kind: "stale", reason: "re-rendered", now: before, matches: outcome.kind === "ambiguous" ? outcome.matches : 0 };
    }

    const read = outcome.kind === "visible" ? await page.state() : before;

    return read && (outcome.kind === "text" || outcome.kind === "visible") ? { ...outcome, state: read } : outcome;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return { kind: "failed", message, timedOut: /timed out/i.test(message) };
  } finally {
    page.close();
  }
}
