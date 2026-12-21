// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { isGeckoFamily } from "../lib/browser-family";
import { resolveRdpPort, rdpPortMissingHint } from "../lib/cdp-port";
import { urlPatternMatcher } from "../lib/cdp-targets";
import { textOnce, waitVisible, type ElementOutcome, type ElementRequest, type PageReader } from "../lib/element-act";
import { envelope, type EnvelopeInit } from "../lib/envelope";
import { distinctUrls, EXTENSION_PAGE_CONTEXTS, geckoDocumentTab, geckoExtensionTabsByUrl, mayNameExtensionTab } from "../lib/extension-surfaces";
import { evaluateInToolbarPopup, geckoPopupWithoutCopies, type GeckoSurfaceCopies } from "../lib/gecko-surface-copies";
import { noSessionEnvelope } from "../lib/production-receipt";
import { rdpEvaluateInTab, rdpListTabs, type RdpTab } from "../lib/rdp";
import { AMBIGUOUS_TARGET_HINT, findGeckoTab, geckoRecency, geckoTabRef, identicalPickWarning, targetNotFound } from "../lib/target-pick";
import { surfaceDocument, SURFACE_MANIFEST_KEYS } from "./open";

import type { Picked } from "./element-target";
import type { PageRead } from "../lib/element-types";

const COMMAND = "extension_element";
const TOOLBAR_POPUP = "popup";

const refuse = (init: Omit<Extract<EnvelopeInit, { ok: false }>, "ok" | "command">): string => envelope({ ok: false, command: COMMAND, ...init });

export interface GeckoReadArgs {
  projectPath: string;
  action: "text" | "wait";
  selector?: string;
  context?: string;
  url?: string;
  targetId?: string;
  timeout?: number;
}

function rdpReader(port: number, targetId: string, timeoutMs: number | undefined): PageReader {
  return {
    async read(expression: string): Promise<PageRead> {
      const outcome = await rdpEvaluateInTab(port, { select: (tabs) => findGeckoTab(tabs, targetId), expression, timeoutMs: timeoutMs ?? 10_000 });
      if (!outcome.ok) throw new Error(outcome.name === "TargetNotFound" ? `the tab with targetId ${targetId} closed before the read` : outcome.message);
      if (!outcome.value || typeof outcome.value !== "object") throw new Error("the page answered no element read");

      return outcome.value as PageRead;
    },
  };
}

function popupReader(popup: GeckoSurfaceCopies, timeoutMs: number | undefined): PageReader {
  return {
    async read(expression: string): Promise<PageRead> {
      const read = await evaluateInToolbarPopup(popup, expression, timeoutMs ?? 10_000);
      if ("thrown" in read) throw new Error(read.thrown);
      if (!read.outcome.ok) throw new Error(read.outcome.message);
      if (!read.outcome.value || typeof read.outcome.value !== "object") throw new Error("the popup answered no element read");

      return read.outcome.value as PageRead;
    },
  };
}

/* @invariant THE FIREFOX TOOLBAR POPUP IS READ WHERE IT IS (ledger 2121).
 * It is no tab, so an element read of context popup answered no-target with
 * the popup open on screen. A probe through the add-on's own target says
 * whether one is open; none open leaves the no-target answer as it was. Its
 * targetId is the word popup, so a handle from the read names it again.
 */
async function openToolbarPopup(args: GeckoReadArgs, browser: string): Promise<{ picked: Picked; popup: GeckoSurfaceCopies } | null> {
  if (args.targetId ? args.targetId !== TOOLBAR_POPUP : args.context !== "popup" || args.url) return null;

  const document = surfaceDocument(args.projectPath, browser, "popup");
  const popup = document ? await geckoPopupWithoutCopies(args.projectPath, browser, document) : null;
  const probe = popup ? await evaluateInToolbarPopup(popup, "document.title", 2_000).catch(() => null) : null;
  if (!popup || !probe || !("outcome" in probe) || !probe.outcome.ok) return null;

  const target = { targetId: TOOLBAR_POPUP, url: probe.url, title: String(probe.outcome.value ?? "") };

  return { popup, picked: { target, where: `the toolbar popup (${probe.url})`, warnings: [] } };
}

async function readElement(page: PageReader, request: ElementRequest): Promise<ElementOutcome> {
  try {
    return request.action === "wait" ? await waitVisible(page, request) : await textOnce(page, request.selector ?? "");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return { kind: "failed", message, timedOut: /timed out/i.test(message) };
  }
}

function pickedTab(tab: RdpTab, where: (url: string, targetId: string) => string, others: RdpTab[] = [], extra: string | null = null): Picked {
  const target = geckoTabRef(tab);

  return { target, where: where(target.url, target.targetId), warnings: [identicalPickWarning(target, others.map(geckoTabRef), "gecko"), extra] };
}

const plainWhere = (url: string, targetId: string): string => `${url} (targetId ${targetId})`;

function byRecency(tabs: RdpTab[]): RdpTab[] {
  return [...tabs].sort(geckoRecency);
}

function pickByUrl(tabs: RdpTab[], url: string): Picked | string {
  const own = mayNameExtensionTab(url) ? geckoExtensionTabsByUrl(tabs, url) : [];
  const matches = own.length ? own : tabs.filter((tab) => urlPatternMatcher(url)(String(tab.url ?? "")));

  if (matches.length === 0) {
    return refuse({
      status: "no-matching-target",
      error: { code: "E_NO_MATCHING_TARGET", name: "NoMatchingTarget", message: `No open tab's url matches "${url}", so there is no document to read in.` },
      value: { openTabs: tabs.map(geckoTabRef) },
      hint: "Open the page first with extension_open (url), or pass a url that matches one of value.openTabs, or its targetId.",
    });
  }

  if (distinctUrls(matches).length > 1) {
    return refuse({
      status: "ambiguous-target",
      error: {
        code: "E_AMBIGUOUS_TARGET",
        name: "AmbiguousTabUrl",
        message: `url: ${url} matches ${matches.length} open tabs that show different pages (${distinctUrls(matches).join(", ")}); refusing to guess which one you mean, so nothing was read.`,
      },
      value: { matchingTargets: matches.map(geckoTabRef) },
      hint: AMBIGUOUS_TARGET_HINT,
    });
  }

  const [first, ...others] = byRecency(matches);

  return pickedTab(first!, plainWhere, others);
}

function pickWebPage(tabs: RdpTab[], context: string): Picked | string {
  const pages = tabs.filter((tab) => /^(https?|file):/i.test(String(tab.url ?? "")));

  if (pages.length === 1) return pickedTab(pages[0]!, plainWhere, [], `No url was passed, so this used the one web page open, ${String(pages[0]!.url)}.`);

  return refuse({
    status: "bad-request",
    error: {
      code: "E_BAD_REQUEST",
      name: "BadRequest",
      message: `context: "${context}" needs the tab named when ${pages.length === 0 ? "no web page is open" : `${pages.length} web pages are open`}: pass url (a substring or * glob of its address) or targetId.`,
    },
    ...(pages.length ? { value: { openPages: pages.map(geckoTabRef) } } : {}),
    hint: pages.length ? "Pass the url of one of value.openPages, or its targetId." : "Open the page first with extension_open (url), then call the same tool again.",
  });
}

function pickSurface(tabs: RdpTab[], projectPath: string, browser: string, context: string): Picked | string {
  const document = surfaceDocument(projectPath, browser, context);

  if (!document) {
    const key = SURFACE_MANIFEST_KEYS[context] ?? context;

    return refuse({
      status: "no-surface",
      error: { code: "E_NO_SURFACE_DOCUMENT", name: "NoSurfaceDocument", message: `This extension declares no ${context}: nothing in its manifest sets ${key}, so there is no ${context} page to read in.` },
      hint: `To add one, set ${key} in the manifest and rebuild.`,
    });
  }

  const showing = byRecency(tabs.filter((tab) => geckoDocumentTab([tab], document)));
  const [first, ...others] = showing;

  if (!first) {
    return refuse({
      status: "no-target",
      error: { code: "E_NO_TARGET", name: "NoTarget", message: `No open tab shows ${document}, so there is no ${context} to read in; a surface has a target only while it is open.` },
      value: { wanted: document },
      hint: `Open it first with extension_open surface: "${context}", asTab: true, then call the same tool again. extension_dom_snapshot with listTargets: true lists what is open.`,
    });
  }

  return pickedTab(first, (url, targetId) => `the ${context} (${url}, targetId ${targetId})`, others);
}

function pickTab(tabs: RdpTab[], args: GeckoReadArgs, browser: string): Picked | string {
  if (args.targetId) {
    const tab = findGeckoTab(tabs, args.targetId);

    return tab ? pickedTab(tab, plainWhere) : targetNotFound(COMMAND, args.targetId, tabs.map(geckoTabRef));
  }

  const context = args.context ?? (args.url ? "page" : undefined);

  if (context === "page" || context === "content") return args.url ? pickByUrl(tabs, args.url) : pickWebPage(tabs, context);
  if (context && EXTENSION_PAGE_CONTEXTS.includes(context)) return pickSurface(tabs, args.projectPath, browser, context);

  return refuse({
    status: "bad-request",
    error: { code: "E_BAD_REQUEST", name: "BadRequest", message: "No element target named: pass context (an open surface such as popup or options), url for a page, or targetId." },
    hint: `Surfaces: ${EXTENSION_PAGE_CONTEXTS.join(", ")}; for a page, pass url (context: "content" or "page" is optional). extension_dom_snapshot with listTargets: true lists what is open.`,
  });
}

function rdpFailed(message: string): string {
  return refuse({
    status: "rdp-failed",
    error: { code: "E_RDP", name: "RdpError", message: `The element was not read over the debugger protocol (RDP): ${message}.` },
    hint: "The tab may have navigated or closed. extension_dom_snapshot with listTargets: true lists what is open; a session that ended needs extension_dev again.",
  });
}

export async function readElementOnGecko(args: GeckoReadArgs, browser: string): Promise<{ picked: Picked; outcome: ElementOutcome } | string> {
  const resolved = await resolveRdpPort(args.projectPath, browser, { waitMs: 1_000, graceMs: 500 });

  if (!resolved?.port) {
    return noSessionEnvelope({
      command: COMMAND,
      projectPath: args.projectPath,
      browser,
      name: "NoSession",
      need: "so there is no page to read in",
      dev: { message: `No live ${browser} session with a debugger server (RDP) for this project, so there is no page to read in. Start extension_dev and extension_wait for ready. ${rdpPortMissingHint(resolved)}` },
    });
  }

  let tabs: RdpTab[];

  try {
    tabs = await rdpListTabs(resolved.port);
  } catch (error) {
    return rdpFailed(`the tabs could not be listed (${error instanceof Error ? error.message : String(error)})`);
  }

  const readTimeout = args.action === "wait" ? undefined : args.timeout;
  const shown = await openToolbarPopup(args, browser);
  const picked = shown?.picked ?? pickTab(tabs, args, browser);
  if (typeof picked === "string") return picked;

  const outcome = await readElement(shown ? popupReader(shown.popup, readTimeout) : rdpReader(resolved.port, picked.target.targetId, readTimeout), {
    action: args.action,
    selector: args.selector,
    timeoutMs: args.timeout,
  });

  if (outcome.kind === "failed") return rdpFailed(outcome.message);

  return { picked, outcome };
}

export function unsupportedBrowser(browser: string, action: string): string {
  const gecko = isGeckoFamily(browser);

  return refuse({
    status: "unsupported-browser",
    error: {
      code: "E_UNSUPPORTED_BROWSER",
      name: "Unsupported",
      message: gecko
        ? `action: "${action}" sends input over the browser's debug port (CDP), which ${browser} does not expose, and the dev session's control channel carries no element verb, so nothing was done. On ${browser}, extension_element_read (text and wait) reads elements over the debugger protocol.`
        : `extension_element_act and extension_element_read work over a browser debug port (CDP on Chromium, the debugger protocol on Firefox), which ${browser} does not expose, and the dev session's control channel carries no element verb, so nothing was done.`,
    },
    hint: gecko
      ? `Read the element with extension_element_read (action: "text" or "wait") and the same selector, or list selectors with extension_dom_snapshot include: ["elements"]. To ${action === "fill" || action === "click" ? action : "send input"} here, start the session with allowEval: true and use extension_eval with a document.querySelector expression, or run it in a Chromium browser (extension_dev with browser: "chrome").${action === "click" ? " An eval click carries no user activation, so a handler that needs one (permissions.request and the like) is refused." : ""}`
      : `Run the session in a Chromium browser (extension_dev with browser: "chrome") for these verbs, or on this browser start it with allowEval: true and use extension_eval with a document.querySelector expression; extension_dom_snapshot include: ["html"] reads the markup here.`,
  });
}
