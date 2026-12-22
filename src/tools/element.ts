// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { ELEMENT_REF_PATTERN } from "../lib/element-refs";
import { withPopupSize } from "../lib/popup-size";
import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { SESSION_BROWSER, SESSION_PROJECT_PATH } from "../lib/common-schema";
import { isChromiumFamily, isGeckoFamily } from "../lib/browser-family";
import { CDP_PORT_MISSING_HINT, resolveCdpPort } from "../lib/cdp-port";
import { actOnElement, ELEMENT_ACTIONS, isReadAction, WAIT_DEFAULT_MS, WAIT_MAX_MS, waitBudget, type ClipboardSign, type ElementAction, type ElementOutcome, type Point } from "../lib/element-act";
import { HIDDEN_PAGE_WARNING, hiddenScrollHint, hiddenScrollMessage, inputRequestRefusal, isInputAction, MODIFIERS, MOUSE_BUTTONS, UNACKED_INPUT_HINT, type InputOutcome } from "../lib/element-input";
import { mintHandle, readHandle, type ElementHandle } from "../lib/element-handle";
import { envelope, type EnvelopeInit } from "../lib/envelope";
import { evalReachable } from "../lib/eval-reach";
import { EXTENSION_PAGE_CONTEXTS } from "../lib/extension-surfaces";
import { noSessionEnvelope } from "../lib/production-receipt";
import { ambiguousSessionRefusal, resolveSessionBrowser } from "../lib/session-browser";
import { TARGET_ID_PROPERTY } from "../lib/target-pick";
import { ruleDuration } from "../lib/time-rule";
import { readElementOnGecko, unsupportedBrowser } from "./element-gecko";
import { pickTargetFor, type Picked } from "./element-target";

export const schema = {
  name: "extension_element",
  description:
    `Click, fill, read or wait for one element by CSS selector, or send trusted mouse and key input to a surface or page. Answers the element's state after, with no code or allowEval; extension_eval runs code, extension_dom_snapshot and extension_inspect only read, extension_logs_read answers console errors. Chromium; text and wait also on Firefox. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      action: {
        type: "string",
        enum: [...ELEMENT_ACTIONS],
        description: "click (a real mouse press), fill, text, wait (until visible); move, press, release, type, key, scroll send trusted input.",
      },
      selector: { type: "string", description: "CSS selector or @e ref of one element; the input point." },
      value: { type: "string", description: "fill: the value to set." },
      x: { type: "number", description: "press, release, scroll: viewport x in CSS pixels, when no selector." },
      y: { type: "number", description: "The point's y, with x." },
      points: {
        type: "array",
        items: { type: "object", properties: { x: { type: "number", description: "CSS pixels." }, y: { type: "number", description: "CSS pixels." } }, required: ["x", "y"] },
        description: "move: the path, one trusted mousemove per point; a selector's center goes first.",
      },
      button: { type: "string", enum: [...MOUSE_BUTTONS], description: "press, release: the mouse button (default left)." },
      text: { type: "string", description: "type: the characters, one key down and up each; a newline is Enter." },
      key: { type: "string", description: "key: a key name (Enter, Escape, Tab, ArrowDown, F5) or one character." },
      modifiers: { type: "array", items: { type: "string", enum: [...MODIFIERS] }, description: "Modifiers held during the input." },
      deltaX: { type: "number", description: "scroll: CSS pixels, positive right." },
      deltaY: { type: "number", description: "scroll: CSS pixels, positive down." },
      context: {
        type: "string",
        enum: [...EXTENSION_PAGE_CONTEXTS, "content", "page"],
        description: "An open surface (extension_open first); content or page: a web page's tab, by url or the one open.",
      },
      url: { type: "string", description: "A web page's tab by url." },
      targetId: TARGET_ID_PROPERTY,
      handle: { type: "string", description: "value.handle of an extension_element_read answer: its page and selector; a changed page answers E_TARGET_STALE." },
      browser: SESSION_BROWSER,
      timeout: { type: "number", description: `Timeout ms; wait polls until it (default ${WAIT_DEFAULT_MS}, max ${WAIT_MAX_MS}).` },
    },
    required: ["projectPath", "action"],
  },
};

export interface ElementArgs {
  projectPath: string;
  action: ElementAction;
  selector?: string;
  value?: string;
  x?: number;
  y?: number;
  points?: Array<{ x: number; y: number }>;
  button?: string;
  text?: string;
  key?: string;
  modifiers?: string[];
  deltaX?: number;
  deltaY?: number;
  context?: string;
  url?: string;
  targetId?: string;
  handle?: string;
  browser?: string;
  timeout?: number;
}

const refuse = (init: Omit<Extract<EnvelopeInit, { ok: false }>, "ok" | "command">): string => envelope({ ok: false, command: schema.name, ...init });

const NEXT_READ = "Read what changed with extension_element_read action: \"text\" on the element you expect to update, or extension_dom_snapshot on the same context.";

const TRUSTED_NOTE =
  "The events are trusted: they enter through the browser's input pipeline over the debug port (Input.dispatchMouseEvent, Input.dispatchKeyEvent), so page handlers see isTrusted: true and a user gesture, which nothing extension_eval dispatches can give.";

const at = (point: { x: number; y: number }): string => `(${point.x}, ${point.y})`;

function sentSentence(outcome: Extract<InputOutcome, { kind: "input" }>, where: string): string {
  switch (outcome.action) {
    case "move":
      return `${outcome.events} trusted mousemove event${outcome.events === 1 ? "" : "s"} went along the path in ${where}, ending at ${at(outcome.path![outcome.path!.length - 1]!)}.`;
    case "press":
      return `A trusted ${outcome.button} button press was sent at ${at(outcome.at!)} in ${where}; the button stays held until action: "release" at a point lets it go, so a press and a release at different points make a drag.`;
    case "release":
      return `A trusted ${outcome.button} button release was sent at ${at(outcome.at!)} in ${where}.`;
    case "scroll":
      return `A trusted wheel scroll of ${at(outcome.delta!)} was sent at ${at(outcome.at!)} in ${where}.`;
    case "type":
      return `${outcome.characters} character${outcome.characters === 1 ? "" : "s"} were typed as trusted key down and up events into the focused element of ${where}.`;
    default:
      return `A trusted ${outcome.key} key press (down and up${outcome.modifiers.length ? `, with ${outcome.modifiers.join("+")}` : ""}) was sent to the focused element of ${where}.`;
  }
}

function sentAnswer(args: ElementArgs, picked: Picked, outcome: Extract<InputOutcome, { kind: "input" }>): string {
  const { kind, ...sent } = outcome;

  return envelope({
    ok: true,
    command: schema.name,
    status: "sent",
    value: { ...sent, selector: args.selector, target: picked.target, ...(picked.context ? { context: picked.context } : {}) },
    warnings: [
      ...picked.warnings,
      outcome.covered ? "Another element covers the center of the one the selector names, so the input landed on whatever covers it (an overlay, a modal), the way a person's would." : null,
      outcome.hidden ? HIDDEN_PAGE_WARNING : null,
      outcome.focused === false ? "The element did not take focus (document.activeElement stayed elsewhere after focus()), so the keys went to whatever has focus in the page." : null,
    ],
    hint: `${sentSentence(outcome, picked.where)} ${TRUSTED_NOTE} ${NEXT_READ}`,
  });
}

function scrolledClause(scrolled: Point | undefined): string {
  if (!scrolled) return "";

  const moves = [
    scrolled.y ? `${Math.abs(scrolled.y)} px ${scrolled.y > 0 ? "down" : "up"}` : null,
    scrolled.x ? `${Math.abs(scrolled.x)} px ${scrolled.x > 0 ? "right" : "left"}` : null,
  ].filter(Boolean);

  return ` It first scrolled the element into view (${moves.join(" and ")}), so rects read before this call are stale.`;
}

function clipboardClause(sign: ClipboardSign, targetId: string, evalReach: boolean): string {
  const read = evalReach
    ? `read what it copied in that page with extension_eval {targetId: "${targetId}", expression: "navigator.clipboard.readText()"}. It needs the document focused, and an extension page needs the clipboardRead permission or a user gesture (eval runs carry one).`
    : `reading what it copied runs navigator.clipboard.readText() in that page (targetId "${targetId}"), which needs a session started with allowEval: true.`;

  return `${sign === "wrote" ? "The page wrote to the clipboard during the click" : "This looks like a copy control"}; ${read} Never read the person's own clipboard (pbpaste): it is not the session's.`;
}

function refreshCall(args: ElementArgs, targetId: string): string {
  return `extension_element_read {action: "wait", selector: ${JSON.stringify(args.selector ?? "")}, targetId: "${targetId}"}`;
}

function staleAnswer(args: ElementArgs, picked: Picked, handle: ElementHandle, outcome: Extract<ElementOutcome, { kind: "stale" }>): string {
  const reloaded = outcome.now.url === handle.url;
  const message =
    outcome.reason === "navigated"
      ? reloaded
        ? `The page in ${picked.where} reloaded since the read that made this handle, so it is a new document and nothing was done.`
        : `The page in ${picked.where} navigated since the read that made this handle: it showed ${handle.url} and now shows ${outcome.now.url}, so nothing was done.`
      : `The page in ${picked.where} re-rendered since the read that made this handle: ${JSON.stringify(handle.selector)} matched one element then and matches ${outcome.matches ?? 0} now, so nothing was done.`;

  return refuse({
    status: "stale-target",
    error: { code: "E_TARGET_STALE", name: "TargetStale", message },
    value: { action: args.action, selector: args.selector, target: picked.target, stale: outcome.reason, url: outcome.now.url, ...(outcome.reason === "re-rendered" ? { matches: outcome.matches ?? 0 } : {}) },
    warnings: picked.warnings,
    hint: `Read the element again with ${refreshCall(args, picked.target.targetId)}; its answer carries a fresh handle for this call.`,
  });
}

function withHandle(value: Record<string, unknown>, picked: Picked, args: ElementArgs, state: Extract<ElementOutcome, { kind: "text" }>["state"]): Record<string, unknown> {
  return state && args.selector ? { ...value, handle: mintHandle(picked.target.targetId, state, args.selector) } : value;
}

function answer(args: ElementArgs, picked: Picked, outcome: ElementOutcome, handle: ElementHandle | null = null, readsOnly = false): string {
  const base = { action: args.action, selector: args.selector, target: picked.target, ...(picked.context ? { context: picked.context } : {}) };
  const warnings = picked.warnings;

  switch (outcome.kind) {
    case "stale":
      return staleAnswer(args, picked, handle!, outcome);
    case "input":
      return sentAnswer(args, picked, outcome);
    case "no-box":
      return refuse({
        status: "no-visible-box",
        error: {
          code: "E_ELEMENT_NOT_VISIBLE",
          name: "ElementNotVisible",
          message: `The ${outcome.element.tag} matching ${JSON.stringify(args.selector)} in ${picked.where} has no visible box (it is hidden or empty), so there is no point to send input at; nothing was done.`,
        },
        value: { ...base, element: outcome.element },
        warnings,
        hint: 'Wait for it with action: "wait", pick an element that renders, or pass x and y for a point of the viewport.',
      });
    case "hidden-page":
      return refuse({
        status: "page-hidden",
        error: { code: "E_PAGE_HIDDEN", name: "PageHidden", message: hiddenScrollMessage(picked.where) },
        value: { ...base, at: outcome.at, ...(outcome.element ? { element: outcome.element } : {}) },
        warnings,
        hint: hiddenScrollHint(picked.target.url),
      });
    case "acted":
      return envelope({
        ok: true,
        command: schema.name,
        status: "acted",
        value: { ...base, element: outcome.element, input: outcome.input },
        warnings: [...warnings, outcome.note ? `The click reached the element, but ${outcome.note}` : null, outcome.hidden ? HIDDEN_PAGE_WARNING : null],
        hint:
          outcome.action === "click"
            ? `${outcome.input === "mouse" ? "A mouse press and release were sent at the element's center in" : "A DOM click was sent to the element in"} ${picked.where}; it carries a user gesture.${scrolledClause(outcome.scrolled)} ${outcome.clipboard ? clipboardClause(outcome.clipboard, picked.target.targetId, evalReachable(args.projectPath, resolveSessionBrowser(args.projectPath, args.browser).browser)) : NEXT_READ}`
            : `The field in ${picked.where} now holds the value, with input and change events dispatched, so a framework bound to it saw the change. ${NEXT_READ}`,
      });
    case "text":
      return envelope({
        ok: true,
        command: schema.name,
        status: "text",
        value: withHandle({ ...base, element: outcome.element, text: outcome.text, truncated: outcome.truncated }, picked, args, outcome.state),
        warnings,
        hint: `value.text is the element's ${/^(input|textarea|select)$/.test(outcome.element.tag) ? "current value" : "rendered text"} in ${picked.where}${outcome.truncated ? `, cut at ${outcome.text.length} characters` : ""}.`,
      });
    case "visible":
      return envelope({
        ok: true,
        command: schema.name,
        status: "visible",
        value: withHandle({ ...base, element: outcome.element, polls: outcome.polls, elapsedMs: outcome.elapsedMs }, picked, args, outcome.state),
        warnings,
        hint: `The element is visible in ${picked.where} after ${ruleDuration(outcome.elapsedMs, { sentence: true })}; ${readsOnly ? 'read it with action: "text"' : 'act on it with action: "click" or "fill"'}.`,
      });
    case "no-match":
      return refuse({
        status: "no-match",
        error: {
          code: "E_ELEMENT_NOT_FOUND",
          name: "ElementNotFound",
          message: ELEMENT_REF_PATTERN.test(String(args.selector))
            ? `${args.selector} no longer names an element in ${picked.where}: the page removed or replaced it, so nothing was done.`
            : `No element matches ${JSON.stringify(args.selector)} in ${picked.where}, so nothing was done.`,
        },
        value: { ...base, matches: 0 },
        warnings: picked.pairSentence ? [picked.pairSentence] : warnings,
        hint: ELEMENT_REF_PATTERN.test(String(args.selector))
          ? 'Take a new extension_dom_snapshot with include: ["elements"] on the same context and use the ref it gives now.'
          : `extension_dom_snapshot (include: ["html"]) on the same context shows the markup to pick a selector from; if the element renders late, call extension_element_read with action: "wait" first.`,
      });
    case "ambiguous":
      return refuse({
        status: "ambiguous",
        error: {
          code: "E_ELEMENT_AMBIGUOUS",
          name: "ElementAmbiguous",
          message: `${outcome.matches} elements match ${JSON.stringify(args.selector)} in ${picked.where}; refusing to guess which one you mean, so nothing was done.`,
        },
        value: { ...base, matches: outcome.matches, elements: outcome.elements },
        warnings,
        hint: "Narrow the selector until it matches one element (an id, :nth-of-type, or a text-bearing attribute); value.elements lists the first five.",
      });
    case "not-editable":
      return refuse({
        status: "not-editable",
        error: {
          code: "E_ELEMENT_NOT_EDITABLE",
          name: "ElementNotEditable",
          message: notEditableSentence(args, outcome),
        },
        value: { ...base, element: outcome.element, reason: outcome.reason },
        warnings,
        hint:
          outcome.reason === "not-a-field"
            ? 'fill takes an input, textarea, select or contenteditable element; a button, checkbox or radio is acted on with action: "click".'
            : outcome.reason === "no-such-option"
              ? "Pass an option's value or its visible label as value; extension_element_read action: \"text\" on the select reads its current value."
              : "Enable the field first (the page's own logic does that), or pick the field the page lets the person type in.",
      });
    case "timeout":
      return refuse({
        status: "timeout",
        error: {
          code: "E_WAIT_TIMEOUT",
          name: "WaitTimeout",
          message: outcome.matches === 0
              ? `No element matched ${JSON.stringify(args.selector)} in ${picked.where} within ${ruleDuration(outcome.elapsedMs, { sentence: true })} (${outcome.polls} polls).`
              : outcome.matches === 1
                ? `${JSON.stringify(args.selector)} matched one element in ${picked.where} but it never became visible within ${ruleDuration(outcome.elapsedMs, { sentence: true })} (${outcome.polls} polls).`
                : `${JSON.stringify(args.selector)} matched ${outcome.matches} elements in ${picked.where} for the whole ${ruleDuration(outcome.elapsedMs, { sentence: true })} (${outcome.polls} polls); wait needs exactly one.`,
        },
        value: { ...base, matches: outcome.matches, ...(outcome.element ? { element: outcome.element } : {}), polls: outcome.polls, elapsedMs: outcome.elapsedMs, budgetMs: waitBudget(args.timeout) },
        warnings: picked.pairSentence && outcome.matches === 0 ? [picked.pairSentence] : warnings,
        hint: `Call extension_element_read with action: "wait" again to keep waiting (timeout up to ${WAIT_MAX_MS} ms), or read the page with extension_dom_snapshot to see what rendered instead. Never sleep in a shell to wait.`,
      });
    case "bad-selector":
      return refuse({
        status: "bad-request",
        error: {
          code: "E_BAD_REQUEST",
          name: "BadSelector",
          message: `${JSON.stringify(args.selector)} is not a valid CSS selector: ${outcome.message}`,
        },
        value: base,
        warnings,
        hint: "Pass a CSS selector the page's document.querySelectorAll accepts.",
      });
    default:
      return refuse({
        status: outcome.timedOut ? "cdp-timeout" : "cdp-failed",
        error: {
          code: "E_CDP",
          name: outcome.timedOut ? "CdpTimeout" : "CdpError",
          message: `${outcome.message}${args.action === "click" || args.action === "fill" ? " The act may have run in part; read the page's state before repeating it." : ""}`,
        },
        value: base,
        warnings,
        hint: outcome.timedOut && /Input\.dispatch/.test(outcome.message) ? UNACKED_INPUT_HINT : "The session's debug port refused the call or the target went away. extension_doctor names which; a session that ended needs extension_dev again.",
      });
  }
}

function notEditableSentence(args: ElementArgs, outcome: Extract<ElementOutcome, { kind: "not-editable" }>): string {
  const what = `${outcome.element.tag}${outcome.element.type ? `[type=${outcome.element.type}]` : ""} matching ${JSON.stringify(args.selector)}`;

  if (outcome.reason === "disabled") return `The ${what} is disabled, so it takes no value; nothing was done.`;
  if (outcome.reason === "read-only") return `The ${what} is read-only, so it takes no value; nothing was done.`;
  if (outcome.reason === "no-such-option") return `The select matching ${JSON.stringify(args.selector)} has no option whose value or label is ${JSON.stringify(args.value ?? "")}; nothing was done.`;

  return `The ${what} is not a field that takes a value; nothing was done.`;
}

export async function handler(args: ElementArgs): Promise<string> {
  const raw = await runElement(args);
  if (args.context !== "popup" || args.targetId || !isReadAction(args.action)) return raw;

  return withPopupSize(raw, args.projectPath, resolveSessionBrowser(args.projectPath, args.browser).browser);
}

async function runElement(args: ElementArgs): Promise<string> {
  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const handle = args.handle === undefined ? null : readHandle(args.handle);

  if (args.handle !== undefined && !handle) {
    return refuse({
      status: "bad-request",
      error: { code: "E_BAD_REQUEST", name: "BadRequest", message: "handle is not one this server made, so nothing was done." },
      hint: 'Pass value.handle exactly as an extension_element_read answer gave it, or drop handle and name the element with selector and targetId.',
    });
  }

  if (handle) {
    args = {
      ...args,
      selector: args.selector ?? handle.selector,
      ...(args.targetId || args.context || args.url ? {} : { targetId: handle.targetId }),
    };
  }

  if (args.action === "fill" && typeof args.value !== "string") {
    return refuse({
      status: "bad-request",
      error: { code: "E_BAD_REQUEST", name: "BadRequest", message: 'action: "fill" needs value, the text to put in the field.' },
      hint: 'Pass value (an empty string clears the field); to read the field instead, use action: "text".',
    });
  }

  const refusal = isInputAction(args.action)
    ? inputRequestRefusal({ ...args, action: args.action })
    : typeof args.selector !== "string" || args.selector.trim() === ""
      ? `action: "${args.action}" needs selector, a CSS selector matching exactly one element.`
      : null;

  if (refusal) {
    return refuse({
      status: "bad-request",
      error: { code: "E_BAD_REQUEST", name: "BadRequest", message: refusal },
      hint: "Nothing was sent. extension_dom_snapshot (include: [\"elements\"]) lists the page's elements with a selector each, and their rect gives points in CSS pixels.",
    });
  }

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);

  if (isGeckoFamily(browser) && isReadAction(args.action)) {
    const read = await readElementOnGecko({ ...args, action: args.action }, browser);

    return typeof read === "string" ? read : answer(args, read.picked, read.outcome, null, true);
  }

  if (!isChromiumFamily(browser)) return unsupportedBrowser(browser, args.action);

  const resolved = await resolveCdpPort(args.projectPath, browser, { timeoutMs: args.timeout });

  if (!resolved) {
    return noSessionEnvelope({
      command: schema.name,
      projectPath: args.projectPath,
      browser,
      name: "NoSession",
      need: "so there is no page to act in",
      dev: {
        message: `No live ${browser} session with a debug port (CDP) for this project, so there is no page to act in. Start extension_dev and extension_wait for ready. ${CDP_PORT_MISSING_HINT}`,
      },
    });
  }

  const picked = await pickTargetFor(resolved.port, args, browser);
  if (typeof picked === "string") return picked;

  const heldHandle = handle && handle.targetId === picked.target.targetId ? handle : null;

  if (handle && !heldHandle) {
    return refuse({
      status: "bad-request",
      error: { code: "E_BAD_REQUEST", name: "BadRequest", message: `handle was read in targetId ${handle.targetId}, and this call names ${picked.where}; nothing was done.` },
      hint: "Drop context, url and targetId so the handle names its own page, or drop handle.",
    });
  }

  const outcome = await actOnElement(
    resolved.port,
    picked.target.targetId,
    {
      action: args.action,
      selector: args.selector,
      value: args.value,
      timeoutMs: args.timeout,
      points: args.points,
      x: args.x,
      y: args.y,
      button: args.button,
      text: args.text,
      key: args.key,
      modifiers: args.modifiers,
      deltaX: args.deltaX,
      deltaY: args.deltaY,
    },
    args.action === "wait" ? undefined : args.timeout,
    heldHandle,
  );

  return answer(args, picked, outcome, heldHandle);
}
