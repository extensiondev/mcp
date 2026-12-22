// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  CALL_TIMEOUT,
  SESSION_BROWSER,
  SESSION_PROJECT_PATH,
} from "../lib/common-schema";
import {
  runActVerb,
  actFrameJson,
  patchValue,
  type ActArgs,
  addWarning,
} from "../lib/act";
import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { envelope } from "../lib/envelope";
import { evalReachable } from "../lib/eval-reach";
import { parseFrameObject } from "../lib/frame-json";
import { noSessionBeforeExtensionId, noSessionEnvelope } from "../lib/production-receipt";
import {
  ambiguousSessionRefusal,
  resolveSessionBrowser,
} from "../lib/session-browser";
import { isChromiumFamily, isGeckoFamily } from "../lib/browser-family";
import {
  resolveCdpPort,
  resolveRdpPort,
  CDP_PORT_MISSING_HINT,
  rdpPortMissingHint,
} from "../lib/cdp-port";
import {
  filterDocumentTargets,
  listDocumentTargets,
  listPageTargets,
  matchTargetsByUrl,
  targetIdNote,
  type PageTarget,
} from "../lib/cdp-targets";
import { evaluateOnExtensionPage } from "../lib/cdp-extension-page";
import { CHROMIUM_NO_SCRIPTING, chromiumNoScriptingReason, pickChromiumWebPage } from "../lib/chromium-page-pick";
import {
  AMBIGUOUS_TARGET_HINT,
  findGeckoTab,
  geckoTabRef,
  geckoTargetId,
  identicalPickWarning,
  pickTarget,
  TARGET_ID_PROPERTY,
  targetNotFound,
  devtoolsFrontEndRefusal,
} from "../lib/target-pick";
import { CDPClient } from "../lib/cdp";
import { rdpEvaluateInTab, rdpListTabs, type RdpTab } from "../lib/rdp";
import {
  EXTENSION_PAGE_CONTEXTS,
  extensionPageUnreachable,
  geckoDocumentTab,
  geckoExtensionTabByUrl,
  mayNameExtensionTab,
  namesExtensionDocument,
  productionSessionCommand,
} from "../lib/extension-surfaces";
import { devtoolsPageUrlOf, resolveExtensionId, surfaceDocument } from "./open";
import { extensionPageKind } from "../lib/extension-page-kind";
import { FULL_WEB_URL, readOpeningIfClosed, readOpeningUrl, surfaceClosed, surfaceOpening, type UrlOpening } from "../lib/open-if-closed";
import { panelPairOf, readSurfaceTargets, wantedWords } from "../lib/surface-targets";
import { listBridgeTabs, matchTabsByUrl } from "../lib/bridge-tabs";
import {
  lacksScriptingOnMv2,
  lacksScriptingOnMv3,
  MV2_NO_PORT_HINT,
  mv2NoScriptingReason,
  readGeckoTabWithoutScripting,
} from "../lib/gecko-no-scripting";
import { ELEMENT_LIST_CAP, ELEMENT_LIST_FUNCTION, ELEMENTS_INCLUDE_NOTE } from "../lib/element-list";
import { readElementsOn, resolveObserveTarget, snapshotCallFor } from "../lib/observe-surface";
import { cutAt } from "../lib/linear-text";
import { HTML_DEFAULT_MAX_BYTES, withHtmlCap } from "../lib/html-cap";
import { readLogEvents } from "./logs-filter";

const RDP_ACTOR_NOTE =
  "actor is an RDP tab descriptor actor id, NOT a chrome.tabs id: do not pass it as `tab`. " +
  "Target a tab with `targetId` (its browserId, listed as targetId), `tabUrl` (URL substring) or `url`; if you need a numeric tab id, call extension_dom_snapshot with listTabs: true.";

const READ_LESS = 'call extension_dom_snapshot with include: ["outline"] for the page as lines with refs, or include: ["elements"] for the interactive elements with a selector each, then extension_element_read with action: "text" and one selector';
const READ_LESS_OFF_CHROMIUM = 'pass a smaller maxBytes, or include: ["summary"] alone for the counts';

export const schema = {
  name: "extension_dom_snapshot",
  description:
    `Read the DOM of one open extension surface or targetId, or list what is open (listTargets on the debug port, listTabs). Answers counts, html, elements or outline; extension_inspect reads a web page, extension_element_act acts, extension_eval runs code, extension_logs_read has console history. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      tab: { type: "number", description: "chrome.tabs id; else url, else the active tab." },
      url: { type: "string", description: "content/page: the tab by url." },
      tabUrl: {
        type: "string",
        description:
          "A tab url from the target list.",
      },
      targetId: TARGET_ID_PROPERTY,
      listTargets: {
        type: "boolean",
        default: false,
        description:
          "List pages and out-of-process frames (parentId: their page). A same-process frame has no targetId; capture its page.",
      },
      listTabs: {
        type: "boolean",
        default: false,
        description:
          "List tabs with ids.",
      },
      context: {
        type: "string",
        enum: ["content", "page", "popup", "options", "side-panel", "devtools", "newtab", "history", "bookmarks"],
        default: "content",
        description:
          "A closed surface opens first (opened: true).",
      },
      include: {
        type: "array",
        items: { type: "string", enum: ["summary", "html", "elements", "outline"] },
        default: ["summary"],
        description: "summary: counts. html: markup. elements: controls with ref, role, name, selector, state. outline: lines with @e refs, no debug port.",
      },
      maxBytes: { type: "number", default: HTML_DEFAULT_MAX_BYTES, description: "Cap on html or outline." },
      within: { type: "string", description: "Under this @e ref, or selector for elements." },
      withConsole: {
        type: ["number", "boolean"],
        description:
          "Console lines: a count, or true (50).",
      },
      browser: SESSION_BROWSER,
      timeout: CALL_TIMEOUT,
    },
    required: ["projectPath"],
  },
};

const GECKO_EXTENSION_URL = /^moz-extension:\/\//;
const OUTLINE_REF = /^@e\d+$/;

const sameDocumentUrl = (a: unknown, b: string): boolean =>
  cutAt(String(a ?? ""), "?#") === cutAt(b, "?#");

export function wantsElements(include: string[] | undefined): boolean {
  return include?.includes("elements") === true;
}

export function protocolSnapshotExpression(
  wantHtml: boolean,
  maxBytes: number,
  wantElements = false,
  root?: string,
): string {
  return `(function () {
  var doc = document;
  function countShadow(root) {
    var n = 0, els = root.querySelectorAll("*");
    for (var i = 0; i < els.length; i++) { if (els[i].shadowRoot) { n++; n += countShadow(els[i].shadowRoot); } }
    return n;
  }
  var html = doc.documentElement.outerHTML;
  var snap = {
    context: "page",
    url: String(location.href),
    title: doc.title,
    summary: {
      htmlLength: html.length,
      scriptCount: doc.querySelectorAll("script").length,
      styleCount: doc.querySelectorAll("style,link[rel=stylesheet]").length,
      extensionRootCount: doc.querySelectorAll("#extension-root,[data-extension-root]").length,
      openShadowRoots: countShadow(doc),
      bodyChildCount: doc.body ? doc.body.children.length : 0
    }
  };
  if (${wantHtml ? "true" : "false"}) {
    var cap = ${Math.max(0, Math.floor(maxBytes))};
    if (cap > 0 && html.length > cap) { snap.html = html.slice(0, cap); snap.htmlTruncated = true; }
    else { snap.html = html; }
  }
  ${wantElements ? elementsBlock(root) : ""}
  return snap;
})()`;
}

function elementsBlock(root?: string): string {
  return `var listed = (${ELEMENT_LIST_FUNCTION})(${ELEMENT_LIST_CAP}, ${JSON.stringify(root ?? "")});
  snap.elements = listed.elements;
  snap.elementCount = listed.elementCount;
  snap.elementsTruncated = listed.elementsTruncated;
  if (listed.omitted) snap.omitted = listed.omitted;
  if (listed.rootMissing) snap.rootMissing = listed.rootMissing;`;
}

function extensionPageTarget(
  args: ActArgs,
  browser: string,
  url: string | undefined,
): { label: string; extensionDocument: boolean; select: (tabs: RdpTab[]) => RdpTab | undefined } | null {
  if (url && GECKO_EXTENSION_URL.test(url)) {
    return { label: url, extensionDocument: true, select: (tabs) => tabs.find((tab) => sameDocumentUrl(tab.url, url)) };
  }

  if (url) {
    if (!mayNameExtensionTab(url)) return null;

    return {
      label: url,
      extensionDocument: namesExtensionDocument(args.projectPath, browser, url),
      select: (tabs) => geckoExtensionTabByUrl(tabs, url),
    };
  }

  const context = args.context;
  if (!context || !EXTENSION_PAGE_CONTEXTS.includes(context)) return null;

  const document = surfaceDocument(args.projectPath, browser, context);

  return document
    ? { label: `the ${context} document (${document})`, extensionDocument: true, select: (tabs) => geckoDocumentTab(tabs, document) }
    : null;
}

async function snapshotExtensionPageOverProtocol(
  args: ActArgs & { include?: string[]; maxBytes?: number; within?: string },
  browser: string,
  url: string | undefined,
  raw: string,
  consoleAsked: boolean,
): Promise<string | null> {
  if (!isGeckoFamily(browser)) return null;

  const target = extensionPageTarget(args, browser, url);
  if (!target) return null;

  try {
    const refused = JSON.parse(raw);
    if (!refused || refused.ok !== false) return null;
    if (!(url && GECKO_EXTENSION_URL.test(url)) && !["E_TARGET_NOT_FOUND", "E_PAGE_NOT_SCRIPTABLE", "E_EXTENSION_PAGE_UNREACHABLE"].includes(String(refused.error?.code))) return null;
  } catch {
    return null;
  }

  const resolved = await resolveRdpPort(args.projectPath, browser, {
    waitMs: target.extensionDocument ? 3_000 : 1_000,
    graceMs: target.extensionDocument ? 1_000 : 500,
  });

  if (!resolved?.port) {
    const production = target.extensionDocument ? productionSessionCommand(args.projectPath, browser) : null;

    return production ? extensionPageUnreachable(schema.name, browser, production, target.label) : null;
  }

  const wantHtml = args.include?.includes("html") === true;

  try {
    const outcome = await rdpEvaluateInTab(resolved.port, {
      select: target.select,
      expression: protocolSnapshotExpression(wantHtml, args.maxBytes ?? HTML_DEFAULT_MAX_BYTES, wantsElements(args.include), args.within),
      timeoutMs: args.timeout ?? 10_000,
    });

    if (!outcome.ok) {
      const production =
        outcome.name === "TargetNotFound" && target.extensionDocument
          ? productionSessionCommand(args.projectPath, browser)
          : null;

      return production ? extensionPageUnreachable(schema.name, browser, production, target.label, "no-tab") : null;
    }

    return envelope({
      ok: true,
      command: schema.name,
      status: "ok",
      value: outcome.value,
      warnings: [
        `${url ?? target.label} is a page inside the extension, which Firefox lets no script be injected into, so this snapshot was read over the debugger protocol from the tab showing it.${ 
          consoleAsked
            ? " Console lines are not collected on this path; read them with extension_logs_read."
            : ""}`,
      ],
    });
  } catch {
    return null;
  }
}

async function snapshotWithoutScripting(
  args: ActArgs & { include?: string[]; maxBytes?: number; tab?: number; within?: string },
  browser: string,
  raw: string,
  consoleAsked: boolean,
): Promise<string | null> {
  if (args.context && args.context !== "page" && args.context !== "content") return null;

  let refused: Record<string, any> | null;

  try {
    refused = JSON.parse(raw);
  } catch {
    return null;
  }

  const mv2 = lacksScriptingOnMv2(args.projectPath, browser, refused);
  if (!mv2 && !lacksScriptingOnMv3(args.projectPath, browser, refused, true)) return null;

  const read = await readGeckoTabWithoutScripting(
    args,
    browser,
    protocolSnapshotExpression(args.include?.includes("html") === true, args.maxBytes ?? HTML_DEFAULT_MAX_BYTES, wantsElements(args.include), args.within),
    schema.name,
    ...(mv2 ? [mv2NoScriptingReason(browser), MV2_NO_PORT_HINT] : []),
  );
  if ("error" in read) return read.error;

  return envelope({
    ok: true,
    command: schema.name,
    status: "ok",
    value: read.value,
    warnings: [
      `${read.note}${args.context === "content" ? ' The DOM is the same document the content scripts see, but context: "content" globals are not in this read.' : ""}`,
      consoleAsked ? "Console lines are not collected on this path; read them with extension_logs_read." : null,
    ],
  });
}


/* @invariant A CHROMIUM PAGE READ NEVER ASKS THE AUTHOR TO CHANGE THE
 * MANIFEST (ledger 2097). A production session on Chromium runs the build
 * with its own permissions, so an MV3 build without "scripting" made the
 * engine refuse every page snapshot and say to add the permission, while
 * extension_element_read read the same tab over the debug port. The page
 * is read over the debug port instead, in the page's own world; where no
 * tab can be picked, the refusal names the tools that read it.
 */
async function chromiumPageWithoutScripting(
  args: SnapshotArgs & { url?: string; tab?: number },
  browser: string,
  raw: string,
  consoleCount: number | undefined,
): Promise<string | null> {
  if (!isChromiumFamily(browser) || (args.context && args.context !== "page" && args.context !== "content")) return null;

  const refused = parseFrameObject(raw);
  if (refused?.ok !== false || !CHROMIUM_NO_SCRIPTING.test(String(refused.error?.message ?? ""))) return null;

  const reason = chromiumNoScriptingReason(browser);
  const unreadable = (why: string) =>
    envelope({
      ok: false,
      command: schema.name,
      status: "page-unreachable",
      error: { code: "E_PAGE_NOT_SCRIPTABLE", name: "PageUnreachable", message: `The page was not read: ${reason}, and ${why}.` },
      hint: "Read the tab with extension_element_read or extension_inspect, which reach it over the debug port, or pass the page's url as url. The build's manifest needs no change for this.",
    });

  const cdp = await cdpPortOrError(args.projectPath, browser, "context: \"page\"", args.timeout);
  if ("error" in cdp) return unreadable("the session records no debug port to read it over");

  const picked = await pickChromiumWebPage(cdp.port, args, browser, schema.name);
  if ("why" in picked) return unreadable(picked.why);

  return snapshotByTargetId(args, browser, picked.targetId, [
    `Because ${reason}, ${picked.url} was read over the debug port (CDP), in the page's own world (not the content-script world). The build's manifest needs no change for this.`,
  ], consoleCount);
}

type SnapshotArgs = ActArgs & { include?: string[]; maxBytes?: number; targetId?: string; within?: string };

type TargetConsole = { lines?: Array<Record<string, unknown>>; note: string | null };

function targetConsole(projectPath: string, browser: string, url: string, count: number | undefined): TargetConsole {
  if (count == null) return { note: null };

  const page = cutAt(url, "?#");
  const call = `extension_logs_read {"url": "${page}", "limit": ${count}}`;

  if (!/^(chrome|moz)-extension:\/\//i.test(page)) {
    return { note: `This page's own console is not in the session log; only extension lines are, and ${call} reads its content-script lines.` };
  }

  const lines = readLogEvents(projectPath, browser, {})
    .filter((event) => {
      const at = String((event as { url?: unknown }).url ?? "");

      return at === page || at.startsWith(`${page}?`) || at.startsWith(`${page}#`);
    })
    .slice(-count)
    .map((event) => {
      const e = event as Record<string, unknown>;

      return { seq: e.seq, level: e.level, context: e.context, message: e.message ?? e.messageParts };
    });

  return {
    lines,
    note: lines.length === 0 ? `The session log holds no line from this page yet; it is not one of this session's extension pages or it has not logged. ${call} polls it.` : null,
  };
}

function snapshotRead(
  command: string,
  value: unknown,
  target: { targetId: string; url: string },
  transport: string,
  warnings: Array<string | null>,
  consoleRead: TargetConsole = { note: null },
  context?: string,
): string {
  return envelope({
    ok: true,
    command,
    status: "ok",
    value: {
      ...(value && typeof value === "object" ? value : {}),
      ...(context ? { context } : {}),
      target: { ...target, transport },
      ...(consoleRead.lines ? { console: consoleRead.lines } : {}),
    },
    warnings: [...warnings, consoleRead.note],
  });
}

function snapshotFailed(message: string): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "snapshot-failed",
    error: { code: "E_EVAL", name: "SnapshotFailed", message },
    hint: "The target was found but the snapshot could not be read from it; it may have navigated or closed. Retry, or list what is open with listTargets: true.",
  });
}

async function snapshotByTargetId(
  args: SnapshotArgs,
  browser: string,
  targetId: string,
  warnings: Array<string | null>,
  consoleCount?: number,
  context?: string,
): Promise<string> {
  const expression = protocolSnapshotExpression(args.include?.includes("html") === true, args.maxBytes ?? HTML_DEFAULT_MAX_BYTES, wantsElements(args.include), args.within);

  if (isGeckoFamily(browser)) {
    const resolved = await resolveRdpPort(args.projectPath, browser);

    if (!resolved?.port) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "no-session",
        error: { code: "E_NO_SESSION", name: "NoSession", message: `No active dev session with a Firefox debugger server (RDP) for ${browser}, so targetId has no browser to ask. ${rdpPortMissingHint(resolved)}` },
      });
    }

    try {
      const tabs = await rdpListTabs(resolved.port);
      const tab = findGeckoTab(tabs, targetId);
      if (!tab) return targetNotFound(schema.name, targetId, tabs.map(geckoTabRef));

      const outcome = await rdpEvaluateInTab(resolved.port, {
        select: (live) => findGeckoTab(live, targetId),
        expression,
        timeoutMs: args.timeout ?? 10_000,
      });
      if (!outcome.ok) return snapshotFailed(outcome.message);

      const ref = geckoTabRef(tab);

      return snapshotRead(schema.name, outcome.value, ref, "rdp", warnings, targetConsole(args.projectPath, browser, ref.url, consoleCount));
    } catch (e) {
      return snapshotFailed(e instanceof Error ? e.message : String(e));
    }
  }

  const cdp = await cdpPortOrError(args.projectPath, browser, "targetId", args.timeout);
  if ("error" in cdp) return cdp.error;

  let targets: PageTarget[];

  try {
    targets = await listDocumentTargets(cdp.port);
  } catch (e) {
    return snapshotFailed(`Could not list page targets: ${e instanceof Error ? e.message : String(e)}`);
  }

  const target = targets.find((t) => t.targetId === targetId);
  if (!target) return devtoolsFrontEndRefusal(schema.name, targetId, await CDPClient.discoverTargets(cdp.port).catch(() => [])) ?? targetNotFound(schema.name, targetId, targets.map((t) => ({ targetId: t.targetId, url: t.url })), { projectPath: args.projectPath, browser });

  const pair = !context && target.type === "iframe" ? await panelPairOf(cdp.port, targetId, () => devtoolsPageUrlOf(args.projectPath, browser)) : null;
  const outcome = await evaluateOnExtensionPage(cdp.port, targetId, expression, args.timeout);
  if (!outcome.ok) return snapshotFailed(outcome.message);

  return snapshotRead(schema.name, outcome.value, { targetId, url: target.url }, "cdp", pair ? [...warnings, pair.note] : warnings, targetConsole(args.projectPath, browser, target.url, consoleCount), pair ? "devtools" : context);
}

/* @invariant A CHROMIUM PRODUCTION SESSION READS ITS OWN SURFACES. The
 * build carries no page relay, so the engine called every surface not open,
 * also right after this server had opened it. The surface's document is read
 * over the debug port, as the devtools panel is.
 */
async function chromiumSurfaceWithoutRelay(args: SnapshotArgs, browser: string, raw: string, consoleCount?: number): Promise<string | null> {
  const context = args.context ?? "";
  if (!isChromiumFamily(browser) || args.targetId || !productionSessionCommand(args.projectPath, browser) || !surfaceClosed(parseFrameObject(raw))) return null;

  const document = surfaceDocument(args.projectPath, browser, context);
  const resolved = document ? await resolveCdpPort(args.projectPath, browser, { timeoutMs: args.timeout }) : null;
  const extensionId = resolved ? await resolveExtensionId(args.projectPath, browser) : null;
  if (!resolved || !extensionId) return null;

  const read = await readSurfaceTargets(resolved.port, { projectPath: args.projectPath, browser, surface: context }, `chrome-extension://${extensionId}/${document}`);
  const target = "unreadable" in read ? null : read.targets[0];

  return target ? snapshotByTargetId(args, browser, target.targetId, ["note" in read ? read.note : null], consoleCount, context) : null;
}

async function snapshotDevtoolsPanel(args: SnapshotArgs, consoleCount?: number): Promise<string> {
  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const document = surfaceDocument(args.projectPath, browser, "devtools");
  const extensionId = document ? await resolveExtensionId(args.projectPath, browser) : null;
  const none = document && !extensionId ? await noSessionBeforeExtensionId(schema.name, args.projectPath, browser, "so the DevTools panel has no browser to read") : null;

  if (none) return none;

  if (!document || !extensionId) {
    return envelope({
      ok: false,
      command: schema.name,
      status: document ? "no-extension-id" : "no-surface",
      error: document
        ? { code: "E_NO_EXTENSION_ID", name: "NoExtensionId", message: "Could not resolve the extension id from the live session's CDP targets." }
        : { code: "E_NO_SURFACE_DOCUMENT", name: "NoSurfaceDocument", message: "This extension declares no devtools: nothing in its manifest sets devtools_page, so there is no DevTools panel to read." },
      hint: document ? "Confirm the session is ready (extension_wait), then retry." : "To add one, set devtools_page in the manifest and rebuild.",
    });
  }

  const cdp = await cdpPortOrError(args.projectPath, browser, "context: \"devtools\"", args.timeout);
  if ("error" in cdp) return cdp.error;

  const read = await readSurfaceTargets(cdp.port, { projectPath: args.projectPath, browser, surface: "devtools" }, `chrome-extension://${extensionId}/${document}`);
  if ("unreadable" in read) return snapshotFailed(`Could not list page targets: ${read.unreadable}`);

  const panel = read.targets[0];

  if (!panel) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "no-target",
      error: { code: "E_NO_TARGET", name: "NoTarget", message: `No open page at ${wantedWords(read.wanted)}, so there is nothing to snapshot.` },
      value: { wanted: read.wanted },
      hint: read.noTargetHint ?? 'Open the panel with extension_open surface: "devtools", then call the same tool again.',
    });
  }

  return snapshotByTargetId(args, browser, panel.targetId, [read.note], consoleCount, "devtools");
}

async function cdpPortOrError(
  projectPath: string,
  browser: string,
  feature: string,
  timeoutMs?: number,
): Promise<{ port: number } | { error: string }> {
  if (!isChromiumFamily(browser)) {
    return {
      error: envelope({
        ok: false,
        command: schema.name,
        status: "unsupported-browser",
        error: {
          code: "E_UNSUPPORTED_BROWSER",
          name: "Unsupported",
          message: `${feature} reads the browser's CDP page targets, which ${browser} does not expose. Target the tab with \`url\` or \`tab\` instead, and discover tabs with listTabs: true (agent bridge, works on every browser).`,
        },
      }),
    };
  }

  const resolved = await resolveCdpPort(projectPath, browser, { timeoutMs });

  if (!resolved) {
    return {
      error: noSessionEnvelope({
        command: schema.name,
        projectPath,
        browser,
        name: "NoSession",
        need: `so ${feature} has no browser to ask`,
        dev: {
          message: `No active dev session / CDP port for ${browser}, so ${feature} has no browser to ask. Start extension_dev and extension_wait for ready. ${CDP_PORT_MISSING_HINT}`,
        },
      }),
    };
  }

  return { port: resolved.port };
}

type SurfaceKind = "popup-window" | "popup-tab" | "extension-tab" | "unknown";

const POPUP_WINDOW_NOTE =
  "kind \"popup-window\" is the toolbar popup the person opened, which holds any activeTab grant from that click; capture or read it by its targetId and never reopen it with extension_open, which renders a separate copy in a tab without the grant. kind \"popup-tab\" is the popup document rendered in a tab.";

function isPopupDocument(url: string, popup: string | null): boolean {
  if (!popup) return false;

  try {
    return new URL(url).pathname.replace(/^\//, "") === popup.split(/[?#]/)[0];
  } catch {
    return false;
  }
}

/* @invariant LISTTARGETS LISTS THE FRAMES A CAPTURE OR A READER TAKES BY
 * targetId, NOT ONLY THE PAGES (ledger 1824). It read page targets only, so an
 * out-of-process iframe (a cross-site frame, or the extension's DevTools
 * panel and devtools page) had no listed handle although extension_screenshot,
 * dom_snapshot, element and eval take its targetId. Frames are listed with
 * parentId, the page that holds them. The DevTools window itself stays out,
 * as every reader leaves it out (ledgers 1791, 1813); a frame it holds names
 * it by parentId, and one short note says only extension_screenshot takes
 * that id. A same-process frame has no target of its own, so none is made up.
 */
const DEVTOOLS_PARENT_NOTE =
  "A parentId with no row is a DevTools window: only extension_screenshot takes it (extension_open surface \"devtools\" names it).";

/* @invariant A listTargets ROW CARRIES A TITLE ONLY WHEN IT IS ONE (ledger
 * 1836). CDP lists an out-of-process frame, and any untitled document, with
 * its url as its title, so an iframe row read its own url as "title"
 * while extension_inspect read "Example Domain" for the same targetId.
 * Reading each frame's document.title costs a round trip per frame, so a
 * title equal to the row's url is left out instead. */
function titleUnlessUrl<T extends { url: string; title: string }>(row: T): T | Omit<T, "title"> {
  if (row.title !== row.url) return row;

  const untitled: Partial<T> = { ...row };
  delete untitled.title;

  return untitled as Omit<T, "title">;
}

async function withSurfaceKinds(port: number, targets: PageTarget[], popup: string | null): Promise<Array<PageTarget & { kind?: SurfaceKind }>> {
  return Promise.all(
    targets.map(async (target) => {
      if (target.type !== "page" || !/^(chrome|moz)-extension:\/\//i.test(target.url)) return target;

      const seen = await extensionPageKind(port, target.targetId, target.url);
      const kind: SurfaceKind = seen === "tab" ? (isPopupDocument(target.url, popup) ? "popup-tab" : "extension-tab") : seen;

      return { ...target, kind };
    }),
  );
}

type ReadArgs = Parameters<typeof snapshot>[0];

function urlOpening(args: ReadArgs, browser: string): UrlOpening | null {
  const url = args.url ?? args.tabUrl;
  if (!url || (args.url && args.tabUrl) || args.targetId || args.tab != null || args.listTabs || args.listTargets) return null;
  if ((args.context && args.context !== "content" && args.context !== "page") || !FULL_WEB_URL.test(url)) return null;
  if (!isChromiumFamily(browser) && !isGeckoFamily(browser)) return null;

  return { projectPath: args.projectPath, browser, url, timeout: args.timeout, before: "reading it" };
}

const noTabShowsUrl = (frame: Record<string, any>): boolean =>
  frame.error?.code === "E_NO_MATCHING_TARGET" || (frame.error?.code === "E_TARGET_NOT_FOUND" && /^no open tab matches url/i.test(String(frame.error?.message ?? "")));

const LIST_TABS = "Call extension_dom_snapshot {listTabs: true} for the open tabs";

function noTabHint(args: ReadArgs): string {
  if (args.tab != null) return `${LIST_TABS} and their ids, then pass one as \`tab\`, or leave \`tab\` out to read the active tab.`;
  if (args.url) return `${LIST_TABS}, then pass part of one's url as \`url\`, or leave \`url\` out to read the active tab.${FULL_WEB_URL.test(args.url) ? "" : " A full http(s) url no tab shows is opened in a new tab."}`;

  return `${LIST_TABS}, then pass part of one's url as \`tabUrl\`.`;
}

/* @invariant A NO-TAB REFUSAL NAMES THE INPUT THE CALLER PASSED (ledger
 * 1876). The engine's hint for a tab it cannot find says to drop `tab`, and
 * it reached a caller that had passed `url`. The hint is rebuilt from the
 * input sent and carried at the top level, its one place (ledger 1884).
 */
function namedNoTab(raw: string, args: ReadArgs): string {
  const frame = parseFrameObject(raw);
  if (frame?.ok !== false || frame.error?.code !== "E_TARGET_NOT_FOUND" || !/drop `tab`/.test(String(frame.hint ?? ""))) return raw;

  frame.hint = noTabHint(args);

  return actFrameJson(frame);
}

export async function handler(args: ReadArgs): Promise<string> {
  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const readLess = isChromiumFamily(browser) || isGeckoFamily(browser) ? READ_LESS : READ_LESS_OFF_CHROMIUM;
  const read = () => readOpeningUrl(urlOpening(args, browser), () => snapshot(args), noTabShowsUrl);

  return withHtmlCap(outlineNamed(namedNoTab(await readOpeningIfClosed(read, surfaceOpening(schema.name, args)), args), args), args.maxBytes ?? HTML_DEFAULT_MAX_BYTES, readLess);
}

const OUTLINE_FLAG_WORDS: Array<[RegExp, string]> = [
  [/with --root (@e\d+)/g, "with within: $1"],
  [/without --root/g, "without within"],
  [/--max-chars/g, "maxBytes"],
];

function outlineNamed(answer: string, args: ReadArgs): string {
  if (!args.include?.includes("outline")) return answer;

  const raw = OUTLINE_FLAG_WORDS.reduce((text, [flag, input]) => text.replace(flag, input), answer);

  try {
    const parsed = JSON.parse(raw);
    if (parsed?.ok !== true || typeof parsed.value?.outline === "string") return raw;
    if ((parsed.warnings ?? []).some((line: unknown) => String(line).includes("outline"))) return raw;

    addWarning(
      parsed,
      args.targetId
        ? "include outline is read by the engine and targetId reads over the debug port, so this answer holds no outline. Call again with url or tab in place of targetId."
        : "include outline is read by the engine, which could not read this page, so this answer came over the debug port and holds no outline.",
    );

    return actFrameJson(parsed);
  } catch {
    return raw;
  }
}

async function snapshot(
  args: ActArgs & {
    tab?: number;
    url?: string;
    tabUrl?: string;
    targetId?: string;
    listTargets?: boolean;
    listTabs?: boolean;
    include?: string[];
    maxBytes?: number;
    within?: string;
    withConsole?: number | boolean;
  },
): Promise<string> {
  const withConsole =
    args.withConsole === true ? 50 : args.withConsole === false ? undefined : args.withConsole;

  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  if (args.listTargets) {
    const { browser } = resolveSessionBrowser(args.projectPath, args.browser);

    if (isGeckoFamily(browser)) {
      const resolved = await resolveRdpPort(args.projectPath, browser);

      if (!resolved?.port) {
        return envelope({
          ok: false,
          command: schema.name,
          status: "no-session",
          error: {
            code: "E_NO_SESSION",
            name: "NoSession",
            message: `No active dev session with a Firefox debugger server (RDP) for ${browser}, so listTargets has no browser to ask. Start extension_dev and extension_wait for ready. ${rdpPortMissingHint(resolved)}`,
          },
        });
      }

      try {
        const tabs = await rdpListTabs(resolved.port);

        return envelope({
          ok: true,
          command: schema.name,
          status: "listed-targets",
          value: {
            browser,
            transport: "rdp",
            targets: tabs.map((t) => titleUnlessUrl({
              targetId: geckoTargetId(t),
              actor: String(t.actor ?? ""),
              type: "tab",
              url: String(t.url ?? ""),
              title: String(t.title ?? ""),
              ...(t.selected === true ? { selected: true } : {}),
            })),
          },
          warnings: [RDP_ACTOR_NOTE],
        });
      } catch (e) {
        return envelope({
          ok: false,
          command: schema.name,
          status: "rdp-failed",
          error: {
            code: "E_RDP",
            name: "RdpError",
            message: `Could not list tab targets over RDP: ${e instanceof Error ? e.message : String(e)}`,
          },
          hint: "Confirm the session is ready (extension_wait), then retry. listTabs: true is the bridge alternative (rides the control channel, on unless the session was started with allowControl: false).",
        });
      }
    }

    const cdp = await cdpPortOrError(args.projectPath, browser, "listTargets", args.timeout);
    if ("error" in cdp) return cdp.error;

    try {
      const raw = await CDPClient.discoverTargets(cdp.port);
      const targets = await withSurfaceKinds(cdp.port, filterDocumentTargets(raw), surfaceDocument(args.projectPath, browser, "popup"));
      const popupNote = targets.some((t) => t.kind === "popup-window") ? POPUP_WINDOW_NOTE : null;
      const fronts = new Set(raw.filter((t) => t.type === "page" && String(t.url ?? "").startsWith("devtools://")).map((t) => String(t.id)));
      const frontNote = targets.some((t) => t.parentId !== undefined && fronts.has(t.parentId)) ? DEVTOOLS_PARENT_NOTE : null;

      return envelope({
        ok: true,
        command: schema.name,
        status: "listed-targets",
        value: { browser, targets: targets.map(titleUnlessUrl) },
        warnings: [targetIdNote(evalReachable(args.projectPath, browser)), popupNote, frontNote],
      });
    } catch (e) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "cdp-failed",
        error: {
          code: "E_CDP",
          name: "CdpError",
          message: `Could not list page targets: ${e instanceof Error ? e.message : String(e)}`,
        },
        hint: "Confirm the session is ready (extension_wait), then retry. listTabs: true is the CDP-free alternative.",
      });
    }
  }

  if (args.listTabs) {
    const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
    const raw = await runActVerb(
      ["inspect", args.projectPath, "--list-tabs", "--browser", browser, ...(args.timeout != null ? ["--timeout", String(args.timeout)] : [])],
      args.projectPath,
      args.timeout,
      schema.name,
    );
    const frame = parseFrameObject(raw);
    if (frame?.ok !== true || !Array.isArray(frame.value)) return raw;

    return actFrameJson({ ...frame, status: "listed-tabs", value: { browser, tabs: frame.value } });
  }

  if (args.targetId) {
    const { browser } = resolveSessionBrowser(args.projectPath, args.browser);

    return snapshotByTargetId(args, browser, args.targetId, [], withConsole);
  }

  if (args.context === "devtools" && isChromiumFamily(resolveSessionBrowser(args.projectPath, args.browser).browser)) return snapshotDevtoolsPanel(args, withConsole);

  let targetUrl = args.url;
  let targetTab = args.tab;
  let resolvedTarget: Record<string, unknown> | null = null;
  let tabPickWarning: string | null = null;

  if (args.tabUrl) {
    if (args.tab != null || args.url) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "bad-request",
        error: {
          code: "E_BAD_REQUEST",
          name: "BadRequest",
          message:
            "Pass ONE tab selector: `tabUrl` (URL substring, resolved against live targets), `url` (engine-side match), or `tab` (numeric chrome.tabs id), not several.",
        },
      });
    }

    const { browser } = resolveSessionBrowser(args.projectPath, args.browser);

    if (!isChromiumFamily(browser)) {
      const listed = await listBridgeTabs(
        args.projectPath,
        browser,
        args.timeout,
      );
      if ("error" in listed) return listed.error;

      const matches = matchTabsByUrl(listed.tabs, args.tabUrl);

      if (matches.length === 0) {
        return envelope({
          ok: false,
          command: schema.name,
          status: "no-matching-target",
          error: {
            code: "E_NO_MATCHING_TARGET",
            name: "NoMatchingTarget",
            message: `No open tab's url (or title) contains "${args.tabUrl}" (case-insensitive).`,
          },
          value: { availableTabs: listed.tabs },
          hint: "Pick one from availableTabs and retry with a `tabUrl` substring of its url, or open the page first (extension_open with `url`).",
        });
      }

      const sameTabs = pickTarget(
        matches,
        (t) => ({ targetId: String(t.tabId ?? ""), url: t.url }),
        (a, b) => (b.tabId ?? -1) - (a.tabId ?? -1),
      );

      if (sameTabs.kind !== "one" || (sameTabs.others.length > 0 && sameTabs.target.tabId == null)) {
        return envelope({
          ok: false,
          command: schema.name,
          status: "ambiguous-target",
          error: {
            code: "E_AMBIGUOUS_TARGET",
            name: "AmbiguousTabUrl",
            message: `${matches.length} tabs match "${args.tabUrl}"; refusing to guess which tab you mean.`,
          },
          value: { matchingTabs: matches },
          hint: "Narrow `tabUrl` to a longer substring that matches exactly one url in matchingTabs, pass its numeric tabId as `tab`, or pass a targetId from listTargets: true as `targetId`.",
        });
      }

      const picked = sameTabs.target;
      resolvedTarget = { ...picked };
      if (picked.tabId != null) targetTab = picked.tabId;
      else targetUrl = picked.url;

      if (sameTabs.others.length > 0) {
        tabPickWarning = `${matches.length} open tabs show ${picked.url}; this read tab ${picked.tabId}, the most recently created one. The others: ${sameTabs.others.map((o) => o.tabId).join(", ")}. Pass \`tab\` to pick another.`;
      }
    } else {
      const cdp = await cdpPortOrError(args.projectPath, browser, "tabUrl", args.timeout);
      if ("error" in cdp) return cdp.error;

      let targets: Awaited<ReturnType<typeof listPageTargets>>;

      try {
        targets = await listPageTargets(cdp.port);
      } catch (e) {
        return envelope({
          ok: false,
          command: schema.name,
          status: "cdp-failed",
          error: {
            code: "E_CDP",
            name: "CdpError",
            message: `Could not list page targets to resolve tabUrl: ${e instanceof Error ? e.message : String(e)}`,
          },
          hint: "Confirm the session is ready (extension_wait), then retry, or target with `url`/`tab` instead.",
        });
      }

      const matches = matchTargetsByUrl(targets, args.tabUrl);

      if (matches.length === 0) {
        return envelope({
          ok: false,
          command: schema.name,
          status: "no-matching-target",
          error: {
            code: "E_NO_MATCHING_TARGET",
            name: "NoMatchingTarget",
            message: `No open page target's url (or title) contains "${args.tabUrl}" (case-insensitive).`,
          },
          value: { availableTargets: targets },
          hint: `Pick one from availableTargets and retry with a \`tabUrl\` substring of its url, or open the page first (extension_open with \`url\`). ${targetIdNote(evalReachable(args.projectPath, browser))}`,
        });
      }

      const pick = pickTarget(matches, (t) => ({ targetId: t.targetId, url: t.url }));

      if (pick.kind === "different") {
        return envelope({
          ok: false,
          command: schema.name,
          status: "ambiguous-target",
          error: {
            code: "E_AMBIGUOUS_TARGET",
            name: "AmbiguousTabUrl",
            message: `${matches.length} page targets that show different pages match "${args.tabUrl}"; refusing to guess which tab you mean.`,
          },
          value: { matchingTargets: matches },
          hint: `${AMBIGUOUS_TARGET_HINT} ${targetIdNote(evalReachable(args.projectPath, browser))}`,
        });
      }

      if (pick.kind === "one" && pick.others.length > 0) {
        const ref = (t: PageTarget) => ({ targetId: t.targetId, url: t.url });

        return snapshotByTargetId(args, browser, pick.target.targetId, [
          identicalPickWarning(ref(pick.target), pick.others.map(ref), "chromium"),
        ], withConsole);
      }

      resolvedTarget = { ...matches[0] };
      targetUrl = matches[0].url;
    }
  }

  const cli = ["inspect", args.projectPath];
  if (targetTab != null) cli.push("--tab", String(targetTab));
  if (targetUrl) cli.push("--url", targetUrl);
  if (args.context) cli.push("--context", args.context);

  const engineInclude = (args.include ?? []).filter((item) => item !== "elements");

  if (engineInclude.length) cli.push("--include", engineInclude.join(","));
  else if (wantsElements(args.include)) cli.push("--include", "summary");

  if (args.maxBytes != null || engineInclude.includes("html")) cli.push("--max-bytes", String(args.maxBytes ?? HTML_DEFAULT_MAX_BYTES));

  if (engineInclude.includes("outline")) {
    if (args.maxBytes != null) cli.push("--max-chars", String(args.maxBytes));
    if (args.within && OUTLINE_REF.test(args.within) && !wantsElements(args.include)) cli.push("--root", args.within);
  }

  if (withConsole != null) cli.push("--with-console", String(withConsole));

  cli.push("--browser", resolveSessionBrowser(args.projectPath, args.browser).browser);
  if (args.timeout != null) cli.push("--timeout", String(args.timeout));

  const sessionBrowser = resolveSessionBrowser(args.projectPath, args.browser).browser;
  const asked = await runActVerb(cli, args.projectPath, args.timeout, schema.name);
  const overProtocol = await snapshotExtensionPageOverProtocol(
    args,
    sessionBrowser,
    targetUrl ?? (typeof resolvedTarget?.url === "string" ? resolvedTarget.url : undefined),
    asked,
    withConsole != null,
  );
  const withoutScripting = overProtocol
    ? null
    : await snapshotWithoutScripting(
        { ...args, url: targetUrl, tab: targetTab },
        sessionBrowser,
        asked,
        withConsole != null,
      );
  const chromiumPage = overProtocol || withoutScripting
    ? null
    : ((await chromiumPageWithoutScripting({ ...args, url: targetUrl, tab: targetTab }, sessionBrowser, asked, withConsole)) ??
      (await chromiumSurfaceWithoutRelay(args, sessionBrowser, asked, withConsole)));
  const raw = overProtocol ?? withoutScripting ?? chromiumPage ?? asked;
  const withElements =
    wantsElements(args.include) && !overProtocol && !withoutScripting && !chromiumPage
      ? await elementsOverDebugPort(args, sessionBrowser, raw, targetUrl ?? (typeof resolvedTarget?.url === "string" ? resolvedTarget.url : undefined), targetTab)
      : raw;
  if (!resolvedTarget) return withElements;

  try {
    const parsed = JSON.parse(withElements);
    if (tabPickWarning) addWarning(parsed, tabPickWarning);

    patchValue(parsed, {
      resolvedTarget: { ...resolvedTarget, matchedBy: "tabUrl" },
    });

    const reported =
      typeof parsed?.value?.meta?.url === "string"
        ? parsed.value.meta.url
        : typeof parsed?.value?.url === "string"
          ? parsed.value.url
          : null;
    const resolvedUrl = typeof resolvedTarget.url === "string" ? resolvedTarget.url : null;

    if (reported && resolvedUrl && cutAt(reported, "#") !== cutAt(resolvedUrl, "#")) {
      addWarning(
        parsed,
        `The snapshot reports ${reported} while the target this server resolved was ${resolvedUrl}; the tab navigated between the two reads, and the values describe what the snapshot reports.`,
      );
    }

    return actFrameJson(parsed);
  } catch {
    return withElements;
  }
}

async function elementsOverDebugPort(
  args: SnapshotArgs & { tab?: number },
  browser: string,
  raw: string,
  url: string | undefined,
  tab: number | undefined,
): Promise<string> {
  let parsed: Record<string, any> | null;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }

  if (!parsed || parsed.ok !== true) return raw;

  if (!isChromiumFamily(browser) && !isGeckoFamily(browser)) {
    patchValue(parsed, { elements: null });
    addWarning(
      parsed,
      `include elements reads the page over a browser debug port (CDP on Chromium, the debugger protocol on Firefox), which ${browser} does not expose, so value.elements is null and a retry here cannot fill it; the rest of this answer holds. For selectors on ${browser}, start the session with allowEval: true and call extension_eval with a document.querySelectorAll expression; extension_element_read and extension_element_act do not run here either. include: ["outline"] reads the page as lines with refs and needs no debug port.`,
    );

    return actFrameJson(parsed);
  }

  const surface = args.context && EXTENSION_PAGE_CONTEXTS.includes(args.context) ? args.context : undefined;
  const reported =
    typeof parsed.value?.meta?.url === "string" ? parsed.value.meta.url : typeof parsed.value?.url === "string" ? parsed.value.url : undefined;
  const target = await resolveObserveTarget(
    {
      projectPath: args.projectPath,
      browser,
      context: surface,
      url: surface ? undefined : (reported ?? url),
      tab: surface || reported || url ? undefined : tab,
      timeout: args.timeout,
    },
    { surfaceDocument, resolveExtensionId },
  );
  const read = await readElementsOn(target, args.timeout, args.within);

  if ("unavailable" in read) {
    patchValue(parsed, { elements: null });
    addWarning(
      parsed,
      `include elements could not be read over the debug port for ${read.target.label}: ${read.unavailable}. The engine's snapshot carries no element list, so this answer holds the rest. Retry with ${snapshotCallFor(read.target, surface)} once it is reachable, or pass include: ["outline"], which needs no debug port.`,
    );
  } else {
    patchValue(parsed, { ...read.list });
    addWarning(parsed, ELEMENTS_INCLUDE_NOTE);
  }

  return actFrameJson(parsed);
}
