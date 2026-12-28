// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { handler as openSurface, navigateToUrl, TITLE_REREAD_MS } from "../tools/open";
import { actFrameJson, addWarning, patchValue } from "./act";
import { clickRoute, declaresActiveTab, earlierGrantWords, type HostAccess } from "./active-tab-grant";
import { isChromiumFamily, WEBKIT_FAMILY } from "./browser-family";
import { activePageAccess, CLICK_AND_OBSERVE } from "./chromium-toolbar-click";
import { envelope } from "./envelope";
import { surfaceForExtensionUrl } from "./extension-surfaces";
import { parseFrameObject } from "./frame-json";
import { cutAt } from "./linear-text";
import { withPopupSize } from "./popup-size";
import { isSourceManifest, readBuiltManifest } from "./project-manifest";
import { resolveSessionBrowser } from "./session-browser";
import { OVERRIDE_SURFACES } from "./surface-targets";

export const OPENABLE_SURFACES: readonly string[] = ["popup", "options", "side-panel", "newtab", "history", "bookmarks"];

export interface OpenRequest {
  command: string;
  projectPath: string;
  browser: string;
  surface: string;
  timeout?: number;
  asTab?: boolean;
}

export type SurfaceOpen = { opened: boolean; answer: Record<string, any> };

interface ReaderArgs {
  projectPath: string;
  browser?: string;
  context?: string;
  targetId?: string;
  timeout?: number;
}

export function surfaceOpening(
  command: string,
  args: ReaderArgs,
  asTab: (surface: string, browser: string) => boolean = () => false,
  clicksToolbar = false,
): OpenRequest | null {
  const surface = args.context;
  if (!surface || !OPENABLE_SURFACES.includes(surface) || args.targetId) return null;

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  if (WEBKIT_FAMILY.has(browser)) return null;

  return {
    command,
    projectPath: args.projectPath,
    browser,
    surface,
    timeout: args.timeout,
    ...(asTab(surface, browser) || (!clicksToolbar && readsCopy(surface, browser)) ? { asTab: true } : {}),
  };
}

/* @invariant A READ NEVER CLICKS THE TOOLBAR, EXCEPT A SCREENSHOT.
 * extension_open with surface "popup" clicks by default on Chromium, which
 * can grant activeTab. An eval, inspect, snapshot or assert that finds the
 * popup closed renders the tab copy instead and says so. A screenshot of a
 * closed popup sends the click the way extension_open does, since a tab copy
 * is not the picture asked for and the real one then took a second call
 * (ledger 1958); where the click is refused or does not land, it captures
 * the tab copy and says why. */
export function readsCopy(surface: string, browser: string): boolean {
  return surface === "popup" && isChromiumFamily(browser);
}

export const POPUP_TAB_COPY = `This capture shows the popup's page rendered in a tab, a copy, not the real toolbar popup: it holds no toolbar click and no activeTab grant. To capture the real popup, call ${CLICK_AND_OBSERVE}, which answers a screenshot of it while it is open.`;

export function surfaceClosed(frame: Record<string, any> | null): boolean {
  if (!frame || frame.ok !== false) return false;

  const code = String(frame.error?.code ?? "");
  if (frame.status === "no-target" || code === "E_NO_TARGET" || code === "E_TARGET_NOT_FOUND") return true;

  return /\bis not open\b/i.test(String(frame.error?.message ?? ""));
}

export function openCall(request: Pick<OpenRequest, "surface" | "asTab">): string {
  return `extension_open surface: "${request.surface}"${request.asTab ? ", asTab: true" : ""}`;
}

/* @invariant A READ NEVER RELOADS OR NAVIGATES A TAB THAT IS ALREADY OPEN.
 * eval and screenshot by context: "bookmarks" missed the open chrome://
 * bookmarks tab, and the open step they fall back on navigated that same tab
 * to chrome://bookmarks/ again, a reload that wiped the filter the person had
 * typed, and the read then failed anyway (ledger 1770). An override page a
 * read opens goes to a new tab, so whatever tab the lookup missed keeps its
 * state.
 */
export async function openClosedSurface(request: OpenRequest): Promise<SurfaceOpen> {
  const raw = await openSurface({
    projectPath: request.projectPath,
    browser: request.browser,
    surface: request.surface,
    timeout: request.timeout,
    ...(request.asTab ? { asTab: true } : {}),
    ...(OVERRIDE_SURFACES.includes(request.surface) ? { newTab: true } : {}),
  });
  const answer = parseFrameObject(raw) ?? {
    ok: false,
    status: "open-unreadable",
    error: {
      code: "E_SURFACE_DID_NOT_OPEN",
      name: "SurfaceDidNotOpen",
      message: `extension_open answered something this server could not read: ${raw.slice(0, 200)}`,
    },
  };

  return { opened: answer.ok === true, answer };
}

export function openFailedSentence(answer: Record<string, any>): string {
  const undrawn = answer.value?.drawn === false ? "the popup loaded but was not drawn over the window" : "no reason was given";

  return `extension_open answered ${String(answer.status ?? "nothing")}: ${String(answer.error?.message ?? undrawn)}`;
}

function openFailedRefusal(request: OpenRequest, read: Record<string, any> | null, answer: Record<string, any>): string {
  const readValue = read?.value && typeof read.value === "object" && !Array.isArray(read.value) ? read.value : {};
  const readWords = typeof read?.error?.message === "string" ? ` (${read.error.message})` : "";

  return envelope({
    ok: false,
    command: request.command,
    status: typeof answer.status === "string" ? answer.status : "surface-did-not-open",
    error: {
      code: typeof answer.error?.code === "string" ? answer.error.code : "E_SURFACE_DID_NOT_OPEN",
      name: typeof answer.error?.name === "string" ? answer.error.name : "SurfaceDidNotOpen",
      message: `The ${request.surface.replace("-", " ")} was not open${readWords}, and opening it the way ${openCall(request)} does did not land it: ${String(answer.error?.message ?? "no reason was given")}`,
      ...(typeof answer.error?.engine === "string" ? { engine: answer.error.engine } : {}),
    },
    value: {
      ...readValue,
      surface: request.surface,
      opened: false,
      ...(answer.value !== undefined && answer.value !== null ? { openAnswer: answer.value } : {}),
    },
    ...(typeof answer.hint === "string" ? { hint: answer.hint } : {}),
    warnings: Array.isArray(answer.warnings) ? answer.warnings : [],
  });
}

function stillClosedHint(request: OpenRequest, answer: Record<string, any>): string {
  const opened = `This call opened the ${request.surface.replace("-", " ")} (extension_open answered ${String(answer.status ?? "ok")}) and the read that followed still found it closed`;
  if (request.surface === "popup") return `${opened}; a popup window closes when focus leaves it. Open it as a tab with extension_open surface: "popup", asTab: true and pass the targetId it answers.`;

  const target = answer.value?.target?.targetId ?? answer.target?.targetId;

  return typeof target === "string" && target
    ? `${opened}. Pass targetId: "${target}", the tab it opened, to read that tab.`
    : `${opened}. Call extension_open surface: "${request.surface}" and pass the targetId it answers.`;
}

/* @invariant A POPUP THIS SERVER OPENED SAYS WHERE IT RENDERED AND WHAT IT
 * CANNOT SEE. A read that opened the popup answered opened: true, and the
 * popup's host-gated call on the person's page failed with nothing to tell
 * an extension bug from an artifact of how the server opened it (ledger
 * 1541). A popup rendered as a tab answers an active-tab query with its own
 * tab; one the openPopup call opened is the real toolbar popup but holds no
 * activeTab grant. Either way the answer names the honest route: the
 * person's click on the toolbar button, then the same read.
 */
function popupRendering(request: OpenRequest, answer: Record<string, any>, access: HostAccess | null, clickTried: boolean): { as: "tab" | "toolbar-popup"; words: string } {
  const value = answer.value && typeof answer.value === "object" ? answer.value : {};
  const grant = access ? (access.covered ? "" : ` ${earlierGrantWords(request.projectPath, request.browser, access.unless)}`) : " It holds no activeTab grant either, which only the person's click gives.";
  const tail = "then read it again with the same call: a popup that is already open is read as it is, never reopened.";
  const click = `${clickRoute(request.browser, "ask the person to click the extension's toolbar button on their page")}, ${tail}`;
  const asPerson = `To read the popup as the person sees it, ${click}`;

  if (value.renderedAsTab) {
    const target = value.target ?? answer.target;
    const where = typeof target?.url === "string" ? ` (${target.url})` : "";

    return {
      as: "tab",
      words: `This popup was rendered as a tab${where}, not in the real toolbar popup, so it is not the real popup context: in it, tabs.query({active: true, currentWindow: true}) answers this tab itself or another extension's page (such as the dev helper's welcome tab, which it cannot read), not the page the person is on.${grant}${clickTried ? "" : ` ${asPerson}`}`,
    };
  }

  if (value.gesture === "simulated-toolbar-click") {
    return { as: "toolbar-popup", words: "It was opened by Chrome's own toolbar click, which this call sent, so this is the real toolbar popup at its own size." };
  }

  return {
    as: "toolbar-popup",
    words: `This popup was opened by the extension's own openPopup call, not by the person's click: it is the real toolbar popup over the focused window, and its active-tab query sees the person's page.${grant}${access?.covered ? "" : ` ${access ? `If a host-gated call fails on host access, ${click}` : asPerson}`}`,
  };
}

/* @invariant A READ THAT OPENED A SURFACE CARRIES ONLY WARNINGS ITS ANSWER
 * DOES NOT DISPROVE. A Firefox popup eval that opened the popup answered
 * five warnings, about 2.5k characters: "could not confirm a document" next
 * to a value read from that document, and the generic activeTab warning
 * ("fail here too") next to the openPopup one (ledger 1584). Once the read
 * answered from the surface, the open's unconfirmed-document warning is
 * dropped; for a popup the open's generic activeTab warning gives way to the
 * one sentence that says how this popup was opened, merged with the note
 * that this call opened it.
 */
const UNCONFIRMED_DOCUMENT = /could not confirm a document/;
const GENERIC_ACTIVE_TAB = /^This extension declares activeTab, which the browser grants only when/;

export type StillLoading = (frame: Record<string, any>) => boolean;

/* @invariant A PAGE THIS CALL OPENED IS NOT ANSWERED HALF LOADED WITH NO
 * WORD (ledger 1913). extension_inspect opened a url and answered its read
 * with meta.readyState "loading". A read after this call's own open that
 * the caller sees as loading waits TITLE_REREAD_MS once and reads again, as
 * extension_open does for the title (ledger 1858); still loading, it answers
 * that read and says so. A page that was already open is never waited on.
 */
async function readAfterOpen(read: () => Promise<string>, loading?: StillLoading): Promise<string> {
  const isLoading = (raw: string) => {
    const frame = parseFrameObject(raw);

    return frame?.ok === true && loading?.(frame) === true ? frame : null;
  };

  const first = await read();
  if (!isLoading(first)) return first;

  await new Promise((resolve) => setTimeout(resolve, TITLE_REREAD_MS));

  const second = await read();
  const frame = isLoading(second);
  if (!frame) return second;

  addWarning(frame, `The page this call opened was still loading when read, after one wait of ${TITLE_REREAD_MS} ms, so this answer may be partial; the page is open now, and the same call again reads it once loaded.`);

  return actFrameJson(frame);
}

export async function readOpeningIfClosed(read: (afterOpen?: boolean) => Promise<string>, request: OpenRequest | null, loading?: StillLoading): Promise<string> {
  const answered = await readOrOpen(read, request, loading);

  return request?.surface === "popup" ? withPopupSize(answered, request.projectPath, request.browser) : answered;
}

async function readOrOpen(read: (afterOpen?: boolean) => Promise<string>, request: OpenRequest | null, loading?: StillLoading): Promise<string> {
  const first = await read();
  if (!request) return first;

  const refused = parseFrameObject(first);
  if (!surfaceClosed(refused)) return first;

  const clickTried = request.surface === "popup" && !request.asTab && readsCopy(request.surface, request.browser);
  let opening = request;
  let open = await openClosedSurface(request);
  let clickMissed: string | null = null;

  if ((!open.opened || open.answer.value?.drawn === false) && clickTried) {
    const copy = await openClosedSurface({ ...request, asTab: true });

    if (copy.opened) {
      clickMissed = `The toolbar click did not open the popup (${openFailedSentence(open.answer)}), so this call captured the tab copy instead. For the real popup, call extension_open surface: "popup" with foreground: true, which raises the window first, or ask the person to click the toolbar button; then read it again with the same call.`;
      opening = { ...request, asTab: true };
      open = copy;
    }
  }

  if (!open.opened) return openFailedRefusal(request, refused, open.answer);

  const second = await readAfterOpen(() => read(true), loading);
  const frame = parseFrameObject(second);
  if (!frame) return second;

  const wrapped = frame.value !== null && frame.value !== undefined && (typeof frame.value !== "object" || Array.isArray(frame.value));
  patchValue(frame, { opened: true });

  const answered = frame.ok === true && !surfaceClosed(frame);
  const popup = request.surface === "popup";

  for (const warning of Array.isArray(open.answer.warnings) ? open.answer.warnings : []) {
    const text = String(warning);
    if (answered && UNCONFIRMED_DOCUMENT.test(text)) continue;
    if (popup && GENERIC_ACTIVE_TAB.test(text)) continue;

    addWarning(frame, warning);
  }

  const opened = `The ${request.surface.replace("-", " ")} was closed, so this call opened it the way ${openCall(opening)} does, then read it; value.opened says so${wrapped ? " and value.result holds what the read answered" : ""}.`;

  if (popup) {
    const access = declaresActiveTab(request.projectPath, request.browser) ? await activePageAccess(request.projectPath, request.browser) : null;
    const rendering = popupRendering(opening, open.answer, access, clickTried);
    patchValue(frame, { renderedAs: rendering.as });

    if (rendering.as === "tab" && Array.isArray(frame.warnings)) frame.warnings = frame.warnings.filter((w: unknown) => w !== POPUP_TAB_COPY);

    addWarning(frame, `${opened} ${rendering.words}`);
    if (clickMissed) addWarning(frame, clickMissed);
  } else {
    addWarning(frame, opened);
  }

  if (surfaceClosed(frame)) frame.hint = stillClosedHint(opening, open.answer);

  return actFrameJson(frame);
}

export const FULL_WEB_URL = /^https?:\/\/[^\s*]+$/i;

export interface UrlOpening {
  projectPath: string;
  browser: string;
  url: string;
  timeout?: number;
  before: string;
}

/* @invariant A READ OF A FULL URL NO TAB SHOWS OPENS IT IN A NEW BACKGROUND
 * TAB, NEVER IN A TAB THAT IS OPEN (ledgers 1865, 1876). extension_screenshot
 * opened such a url and extension_dom_snapshot refused it, naming a `tab` the
 * caller never passed, so the same page cost one call there and two here.
 * The caller decides which input shape qualifies (a full http(s) url, no
 * targetId, a page context) and which refusal means no tab shows it; this
 * opens it the way extension_open {url, newTab: true} does, reads again, and
 * answers opened: true with a warning that the tab stays open. A failed open
 * keeps the refusal and says why.
 */
export async function readOpeningUrl(request: UrlOpening | null, read: () => Promise<string>, noTabShows: (frame: Record<string, any>) => boolean, loading?: StillLoading): Promise<string> {
  const first = await read();
  if (!request) return first;

  const refused = parseFrameObject(first);
  if (refused?.ok !== false || !noTabShows(refused)) return first;

  const open = parseFrameObject(await navigateToUrl(request.projectPath, request.browser, request.url, request.timeout, { newTab: true }));

  if (open?.ok !== true) {
    addWarning(refused, `No open tab showed ${request.url}, and opening it in a new tab failed: ${String(open?.error?.message ?? "extension_open answered no frame")}`);

    return actFrameJson(refused);
  }

  const frame = parseFrameObject(await readAfterOpen(read, loading));
  if (!frame) return first;

  const openedId: unknown = open.value?.target?.targetId;
  const targetId = isChromiumFamily(request.browser) && typeof openedId === "string" ? ` (targetId ${openedId})` : "";

  patchValue(frame, { opened: true });
  addWarning(frame, `No open tab showed ${request.url}, so this call opened it in a new background tab${targetId} the way extension_open {url, newTab: true} does before ${request.before}; value.opened says so, and the tab stays open.`);

  return actFrameJson(frame);
}

export const OPENABLE_URL = /^(https?|file|chrome-extension|moz-extension):\/\/[^\s*]+$/i;

export interface ExtensionPage {
  document: string;
  surface?: string;
}

/* @invariant A URL WITHOUT A SCHEME THAT NAMES A PAGE OF THE BUILD IS THAT
 * PAGE, NEVER A WEB ADDRESS (ledger 1907). extension_inspect {url:
 * "action/index.html"} with the popup closed sent the bare path to an
 * unrelated open tab as an address and the browser refused it. A path the
 * manifest declares as a surface answers that surface; any other html file
 * in the built output answers its path.
 */
export function extensionPageAt(projectPath: string, browser: string, url: string): ExtensionPage | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return null;

  const declared = surfaceForExtensionUrl(projectPath, browser, url);
  if (declared) return { document: declared.document, surface: declared.context };

  const bare = cutAt(url.replace(/^\.?\//, ""), "?#");
  if (!/\.html?$/i.test(bare) || bare.split("/").includes("..")) return null;

  const built = readBuiltManifest(projectPath, browser);
  if (!built || isSourceManifest(built.file, projectPath)) return null;

  return fs.existsSync(path.join(path.dirname(built.file), bare)) ? { document: bare } : null;
}

const LIST_OPEN = "extension_dom_snapshot {listTargets: true}";

/* @invariant A URL NO OPEN TAB SHOWS IS NEVER LOADED INTO A TAB THAT IS
 * OPEN (ledger 1907). The refusal says what the url was taken for: a closed
 * surface (opened by the caller's surface route), a full address (opened in
 * a new background tab by readOpeningUrl, whose warning says how that went),
 * a page of the extension whose id is unknown, or none of these.
 */
export function unshownUrlRefusal(command: string, url: string, page: ExtensionPage | null, value: Record<string, unknown>): string {
  const refuse = (code: string, message: string, hint: string) =>
    envelope({ ok: false, command, status: "no-matching-target", error: { code, name: code === "E_TARGET_NOT_FOUND" ? "TargetNotFound" : "NoMatchingTarget", message }, value: { ...value, requestedUrl: url }, hint });
  const surface = page?.surface?.replace("-", " ");

  if (page?.surface && OPENABLE_SURFACES.includes(page.surface)) {
    return refuse("E_TARGET_NOT_FOUND", `${page.document} is the extension's ${surface} document, and the ${surface} is not open.`, `extension_dom_snapshot context: "${page.surface}" opens and reads it.`);
  }

  if (page) {
    return refuse("E_NO_MATCHING_TARGET", `${page.document} is a page of this extension, and no open tab shows it; the extension's id is not known yet, so it was not opened by path.`, page.surface ? `extension_dom_snapshot context: "${page.surface}" reads it.` : `Pass its full url, chrome-extension://<id>/${page.document}, which opens in a new background tab; ${LIST_OPEN} lists the open pages with their urls.`);
  }

  if (OPENABLE_URL.test(url)) {
    return refuse("E_NO_MATCHING_TARGET", `No open tab shows ${url}.`, `This call opens a full url no tab shows in a new background tab before reading it, and the warnings say what that open answered. Check the url, or call ${LIST_OPEN} for the open tabs.`);
  }

  return refuse("E_NO_MATCHING_TARGET", `No open tab's url contains ${url}, and it is neither a full address nor a page of this extension, so nothing was opened or inspected.`, `Pass part of an open tab's url (${LIST_OPEN} lists them), a full address with its scheme such as https://, which opens in a new background tab, or a page of the extension by its path in the build, such as the manifest's popup document.`);
}
