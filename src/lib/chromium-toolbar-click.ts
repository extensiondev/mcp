// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { setTimeout as sleep } from "node:timers/promises";

import { declaresActiveTab, hostAccess, popupPermissionClause, rememberClickedPopup, unownedSession, type HostAccess } from "./active-tab-grant";
import { isChromiumFamily, isGeckoFamily } from "./browser-family";
import { CDPClient } from "./cdp";
import { evaluateOnExtensionPage } from "./cdp-extension-page";
import { resolveCdpPort } from "./cdp-port";
import { envelope } from "./envelope";
import { evalReachable } from "./eval-reach";
import { extensionPageKind } from "./extension-page-kind";
import { envIsHeadless } from "./launch-flags";
import { declaredToolbarButton, geckoPopupViewCount, POPUP_VIEW_WAIT_MS, replayToolbarClick } from "./gecko-toolbar-click";
import { activateAppByPid } from "./frontmost-window";
import { findSessionInfo } from "./process-manager";
import { sidePanelPath } from "./side-panel-click";
import { rememberOpenedSurface } from "./surface-targets";
import { raiseSessionWindow, sessionBrowserPid, toolbarRaiseSentence, type Foreground } from "./tab-foreground";
import { tabsWorker, tabsWorkers } from "./tab-switch-worker";

export const SIMULATED_CLICK = "simulated-toolbar-click";

const TOOL = "extension_open";
const WEB_PAGE = /^(https?|file):/i;
const STORE_PAGE = /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)(\/|$)/i;
const PASS_TAB = "pass tab with a chrome.tabs id from extension_dom_snapshot listTabs: true";
export const POPUP_CLOSES = "A real popup closes when it loses focus (Chrome loses focus whenever the person works in another app), when the extension reloads, or when its own code closes it; extension_open with surface: \"popup\" and asTab: true renders a copy that stays open, without the click or its activeTab grant.";
export const REAL_POPUP_CLOSES = "The real popup closes when Chrome loses focus or the extension reloads, so its target.targetId may be gone by the next call.";
export const CLICK_AND_OBSERVE = 'extension_open with surface: "popup", toolbarClick: true and observe: true';
const CLICK_AND_OBSERVE_RAISED = 'extension_open with surface: "popup", toolbarClick: true, foreground: true and observe: true';
export const CLICKED_POPUP_HINT = `${REAL_POPUP_CLOSES} To read it, call ${CLICK_AND_OBSERVE}: that answer carries its text and a screenshot taken while it is open.`;
const UNFOCUSED = "its window did not have the focus, and Chrome may not show a toolbar popup over a window without it, as when the person works in another app";
const AS_TAB_ROUTE = 'For the popup\'s document without the click, call extension_open with surface: "popup" and asTab: true, which holds no activeTab grant.';
const ASK_PERSON = "Ask the person to click the extension's toolbar button on that tab instead.";

const POPUP_WAIT_MS = 3_000;
const DRAW_WAIT_MS = 1_000;

const NO_POPUP_HINT = {
  onClicked: "The button has no popup, so the click fired action.onClicked with that tab. Read what the listener did with extension_logs_read.",
  sidePanel: 'openPanelOnActionClick is true, so the click opens the side panel. Read it with extension_dom_snapshot context: "side-panel".',
  nothing: "Nothing ran, so there is nothing to read.",
  unread: "The button has no popup, and what the click ran could not be read from the background. Look for it in extension_logs_read.",
} as const;

type TabTarget = { targetId: string; url: string; active: boolean | null; index: number | null };

function refused(message: string, hint = ASK_PERSON): string {
  return envelope({
    ok: false,
    command: TOOL,
    status: "toolbar-click-refused",
    error: { code: "E_TOOLBAR_CLICK_REFUSED", name: "ToolbarClickRefused", message },
    value: { gesture: SIMULATED_CLICK, granted: false },
    hint,
  });
}

/* @invariant ON FIREFOX toolbarClick IS THE BROWSER'S OWN TOOLBAR ACTION
 * (ledger 2089). Firefox has no debugger call for a toolbar click, but its
 * parent process holds the add-on's toolbar action, whose triggerAction is
 * the path the _execute_ shortcut takes: it opens the real popup hanging
 * from the button, or fires onClicked, with the front window's selected tab,
 * and grants activeTab there as a click does. The refusal steered agents to
 * a tab copy of the popup, which is not the toolbar popup. The popup counts
 * as shown only when Firefox counts a popup view of the add-on; a tab copy
 * is never offered in its place.
 */
async function geckoToolbarClick(projectPath: string, browser: string, tab: number | undefined, foreground: boolean): Promise<string> {
  const button = declaredToolbarButton(projectPath, browser);
  const limit = popupPermissionClause(projectPath, browser);

  if (!button) return refused("The built manifest declares no toolbar button (action, browser_action or page_action), so there is nothing to click.", `Declare one in the manifest and rebuild.${limit}`);

  if (tab !== undefined) {
    return refused(
      "On Firefox the toolbar click goes to the selected tab of the front window, so it takes no tab input; no click was simulated.",
      `Show that tab with extension_open {url, foreground: true}, then click again without tab.${limit}`,
    );
  }

  const session = findSessionInfo(projectPath, browser);
  const headless = typeof session?.headless === "boolean" ? session.headless : envIsHeadless(process.env);
  const focus = foreground && !headless;
  const pid = focus && process.platform === "darwin" ? sessionBrowserPid(projectPath, browser) : null;
  const activation = pid === null ? null : activateAppByPid(pid);
  const why = await replayToolbarClick(projectPath, browser, button, undefined, focus);

  if (why !== null) return refused(`No toolbar click was simulated: Firefox's toolbar action for this add-on did not run in its parent process (${why}).`, `${ASK_PERSON}${limit}`);

  const raised = !foreground
    ? []
    : headless
      ? ["foreground: true raised nothing: the session is headless, so it has no window in front of the person's apps."]
      : [
          `As foreground: true asked, the session's Firefox window was focused before the click${activation === null ? "" : "activated" in activation ? `, after a macOS activation of the browser's own process (pid ${pid})` : ` (activating the browser's app failed: ${activation.failed})`}.`,
        ];
  const clicked = `Simulated toolbar click: Firefox's own toolbar action for this add-on (the path its _execute_ shortcut takes) ran in the parent process over the debugger protocol, on the selected tab of the front window, which gets the activeTab grant as from a click. It is a test step; a store user still clicks the button themselves.`;
  const value = { gesture: SIMULATED_CLICK, manifestKey: button.key, via: "browser-toolbar-action" };

  if (!button.popup) {
    return envelope({
      ok: true,
      command: TOOL,
      status: "triggered",
      value: { ...value, triggered: "onClicked" },
      warnings: [...raised, clicked],
      hint: "The button has no popup, so the click fired action.onClicked. Read what the listener did with extension_logs_read, or the state it changes (extension_storage_read, or extension_dom_snapshot with listTabs: true).",
    });
  }

  const read = await geckoPopupViewCount(projectPath, browser);

  if ("count" in read && read.count === 0) {
    return envelope({
      ok: false,
      command: TOOL,
      status: "popup-did-not-open",
      error: {
        code: "E_SURFACE_DID_NOT_OPEN",
        name: "PopupDidNotOpen",
        message: `Firefox ran the toolbar action, but counted no popup view of this extension within ${POPUP_VIEW_WAIT_MS / 1000}s, so the toolbar popup did not show or closed when the focus moved.`,
      },
      value: { ...value, target: null },
      warnings: [...raised, clicked],
      hint: `${focus ? ASK_PERSON : "Call extension_open again with the same arguments plus foreground: true, which focuses the session's window before the click."} A tab copy of the popup (asTab: true) is not the toolbar popup, so never show it as one.${limit}`,
    });
  }

  const confirmation = "count" in read
    ? `Firefox counts ${read.count} popup view${read.count === 1 ? "" : "s"} of this extension open (the views extension.getViews({type: 'popup'}) lists, which a tab copy of the popup document is not)`
    : `Firefox's count of this extension's popup views could not be read (${read.unread})`;

  return envelope({
    ok: true,
    command: TOOL,
    status: "triggered",
    value: { ...value, pageKind: "toolbar-popup", confirmed: "count" in read, confirmation },
    warnings: [...raised, clicked],
    hint: `The real popup hangs from the toolbar button and closes when Firefox loses focus. Read it with extension_screenshot or extension_dom_snapshot with context: "popup", which find the open toolbar popup before any tab copy.`,
  });
}

/* @invariant A SIMULATED TOOLBAR CLICK RUNS ONLY IN A BROWSER THIS SERVER
 * LAUNCHED ON A PROFILE IT MADE. Chrome's Extensions.triggerAction and
 * Firefox's toolbar action are the toolbar click itself: they grant activeTab
 * to the tab, as the person's click does (ledger 1571). In a browser started
 * by hand, or on a profile the caller named (the person's own, or "false" for
 * the real one), it would act as the person in their own browser, so it is
 * refused there and says why.
 */
export function toolbarClickRefusal(projectPath: string, browser: string): string | null {
  const gecko = isGeckoFamily(browser);

  if (!gecko && !isChromiumFamily(browser)) return refused(`toolbarClick runs on Chromium and Firefox; ${browser} has no debugger call for a toolbar click.`);

  const limit = gecko ? popupPermissionClause(projectPath, browser) : "";
  const unowned = unownedSession(projectPath, browser);

  if (unowned === "outside") {
    return refused(
      "The toolbar click runs only in a session extension_dev or extension_start launched. This browser was started outside this server, so a simulated click would act as the person in a browser this server does not own.",
      `${ASK_PERSON} Or call extension_dev to launch a session this server owns.${limit}`,
    );
  }

  if (unowned === "profile-named") {
    return refused(
      "The toolbar click runs only on the profile this server makes for a session. This session was launched with a profile the caller named, which may be the person's own, so a simulated click would act as them there.",
      `${ASK_PERSON} Or relaunch with replace: true and no profile.${limit}`,
    );
  }

  return null;
}

async function windowOfTarget(cdp: CDPClient, targetId: string): Promise<number | null> {
  try {
    const found = (await cdp.sendCommand("Browser.getWindowForTarget", { targetId }, undefined, 3_000)) as { windowId?: unknown } | undefined;

    return typeof found?.windowId === "number" ? found.windowId : null;
  } catch {
    return null;
  }
}

async function tabTargets(cdp: CDPClient): Promise<TabTarget[]> {
  const listed = (await cdp.sendCommand("Target.getTargets", { filter: [{}] })) as { targetInfos?: Array<Record<string, any>> } | undefined;

  return (listed?.targetInfos ?? [])
    .filter((t) => t.type === "tab")
    .map((t) => ({
      targetId: String(t.targetId),
      url: String(t.url ?? ""),
      active: typeof t.embedderData?.tabActive === "boolean" ? t.embedderData.tabActive : null,
      index: typeof t.embedderData?.tabStripIndex === "number" ? t.embedderData.tabStripIndex : null,
    }));
}

/* @invariant THE CLICKED TAB IS NAMED BY THE TARGETID THE OTHER TOOLS TAKE.
 * Chrome lists each tab twice: a "tab" target, which Extensions.triggerAction
 * and Target.activateTarget take, and the "page" target inside it, under a
 * different id, which is the one extension_eval, extension_dom_snapshot and
 * extension_screenshot read and list in liveTargets. The answer named the
 * "tab" id, so the same tab showed a second id in the next answer's
 * liveTargets and looked replaced (ledger 1648). value.tab.targetId is the
 * page target that shows the tab's url, and is left out when more than one
 * page shows it.
 */
async function pageTargetOf(port: number, url: string): Promise<string | null> {
  const pages = (await CDPClient.discoverTargets(port).catch(() => [])).filter((t) => t.type === "page" && String(t.url ?? "") === url);

  return pages.length === 1 ? String(pages[0]!.id) : null;
}

async function namedTab(
  cdp: CDPClient,
  port: number,
  projectPath: string,
  browser: string,
  tab: number,
): Promise<TabTarget | string> {
  const worker = await tabsWorker(port, projectPath, browser);
  if ("reason" in worker) return `tab ${tab} could not be activated: ${worker.reason}`;

  const ran = await evaluateOnExtensionPage(
    port,
    worker.targetId,
    `(async () => { const t = await chrome.tabs.update(${tab}, { active: true }); return { windowId: t.windowId, index: t.index }; })()`,
    3_000,
  );
  if (!ran.ok) return `chrome.tabs.update(${tab}, { active: true }) refused: ${ran.message}`;

  const { windowId, index } = (ran.value ?? {}) as { windowId?: unknown; index?: unknown };

  for (const target of await tabTargets(cdp)) {
    if (target.index !== null && target.index !== index) continue;
    if ((await windowOfTarget(cdp, target.targetId)) === windowId) return target;
  }

  return `no tab target of the browser matches tab ${tab}`;
}

function defaultTab(targets: TabTarget[]): TabTarget | string {
  const web = targets.filter((t) => WEB_PAGE.test(t.url));
  const active = web.filter((t) => t.active === true);

  if (active.length === 1) return active[0]!;
  if (web.length === 1) return web[0]!;
  if (web.length === 0 && targets.length > 0) return `the open tabs are browser pages (${targets.map((t) => t.url).join(", ")}) and none is the one active tab; ${PASS_TAB}`;
  if (web.length === 0) return "no tab is open in the browser; open a web page with extension_open url first";

  return `${web.length} web pages are open (${web.map((t) => t.url).join(", ")}) and none is the one active tab; ${PASS_TAB}`;
}

async function activeWebPage(projectPath: string, browser: string): Promise<string | null> {
  if (!isChromiumFamily(browser)) return null;

  const cdp = new CDPClient();

  try {
    const resolved = await resolveCdpPort(projectPath, browser);
    if (!resolved?.port) return null;

    await cdp.connect(await CDPClient.discoverBrowserWsUrl(resolved.port));
    const found = defaultTab(await tabTargets(cdp));

    return typeof found === "string" ? null : found.url;
  } catch {
    return null;
  } finally {
    cdp.disconnect();
  }
}

export async function activePageAccess(projectPath: string, browser: string): Promise<HostAccess> {
  const access = hostAccess(projectPath, browser);
  if (access.covered || !access.unless) return access;

  return hostAccess(projectPath, browser, await activeWebPage(projectPath, browser));
}

type PanelTarget = { id: string; url: string; title?: string };

async function panelTargets(port: number, wanted: string | null): Promise<PanelTarget[]> {
  if (!wanted) return [];

  return (await CDPClient.discoverTargets(port).catch(() => [])).filter((t) => t.type === "page" && t.url.split(/[?#]/)[0] === wanted);
}

async function panelAfterClick(port: number, wanted: string | null, before: PanelTarget[]): Promise<{ target?: PanelTarget; closed?: true }> {
  if (!wanted) return {};

  const seen = new Set(before.map((t) => t.id));

  for (let waited = 0; waited <= 2_000; waited += 250) {
    const now = await panelTargets(port, wanted);
    const fresh = now.find((t) => !seen.has(t.id));

    if (fresh) return { target: fresh };
    if (before.length > 0 && now.length === 0) return { closed: true };

    await sleep(250);
  }

  return {};
}

async function popupTarget(port: number, extensionId: string, popup: string, budget: () => Promise<number> = async () => POPUP_WAIT_MS): Promise<{ targetId: string; url: string; title: string; pageKind: string } | null> {
  const wanted = new URL(popup, `chrome-extension://${extensionId}/`).href.split(/[?#]/)[0];

  let waitMs: number | null = null;

  for (let waited = 0; ; waited += 250) {
    const shown = (await CDPClient.discoverTargets(port).catch(() => [])).filter((t) => t.type === "page" && t.url.split(/[?#]/)[0] === wanted);

    for (const found of shown) {
      const pageKind = await extensionPageKind(port, found.id, found.url);
      if (pageKind !== "tab") return { targetId: found.id, url: found.url, title: found.title, pageKind };
    }

    waitMs ??= await budget();
    if (waited >= waitMs) break;

    await sleep(250);
  }

  return null;
}

/* @invariant A GRANT IS CLAIMED ONLY WHEN THE EXTENSION ITSELF SHOWS IT. When
 * no host permission covers the clicked page, only activeTab lets the
 * extension inject there, so after the click it injects a function that does
 * nothing: success proves the grant and a refusal disproves it. A dev build
 * always holds scripting, which Extension.js adds, along with tabs, so a
 * readable tab url proves nothing. Without scripting, or with a host
 * permission for the page, the answer is "unread".
 */
const clickReadScript = (url: string, probe: boolean): string => `(async () => {
  var api = chrome.action || chrome.browserAction || chrome.pageAction;
  var tabs = await chrome.tabs.query({ active: true });
  var last = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] || tabs[0];
  var panel = chrome.sidePanel && chrome.sidePanel.getPanelBehavior ? await chrome.sidePanel.getPanelBehavior() : null;
  var access = null;
  var clicked = ${probe} && chrome.scripting ? [last].concat(tabs).find(function (t) { return t && (!t.url || t.url.split("#")[0] === ${JSON.stringify(url.split("#")[0])}); }) : null;
  if (clicked) access = await chrome.scripting.executeScript({ target: { tabId: clicked.id }, func: function () {}, injectImmediately: true }).then(function () { return true; }, function (e) { return /cannot access|permission/i.test(String(e && e.message)) ? false : null; });
  return { access: access, popup: await api.getPopup(last ? { tabId: last.id } : {}), panel: !!(panel && panel.openPanelOnActionClick) };
})()`;

const LISTENING_SCRIPT = "(chrome.action || chrome.browserAction || chrome.pageAction).onClicked.hasListeners()";

type ClickRead = { access: boolean | null; popup: string; panel: boolean };

async function extensionWorker(port: number, projectPath: string, browser: string, extensionId: string): Promise<string | null> {
  const found = await tabsWorkers(port, projectPath, browser);

  return "reason" in found ? null : (found.workers.find((w) => w.url.startsWith(`chrome-extension://${extensionId}/`))?.targetId ?? null);
}

async function readClick(port: number, targetId: string | null, url: string, probe: boolean): Promise<ClickRead | null> {
  if (!targetId) return null;

  const ran = await evaluateOnExtensionPage(port, targetId, clickReadScript(url, probe), 3_000).catch(() => null);
  const value = ran?.ok ? (ran.value as Partial<ClickRead> | null) : null;

  return value && typeof value === "object" && "popup" in value ? { access: value.access ?? null, popup: String(value.popup ?? ""), panel: value.panel === true } : null;
}

function grantReadable(projectPath: string, browser: string, url: string): boolean {
  return declaresActiveTab(projectPath, browser) && readableByExtensions(url) && !hostAccess(projectPath, browser, url).covered;
}

function grantOf(projectPath: string, browser: string, url: string, read: ClickRead | null): boolean | "unread" {
  if (!declaresActiveTab(projectPath, browser) || !readableByExtensions(url)) return false;

  return grantReadable(projectPath, browser, url) ? (read?.access ?? "unread") : "unread";
}

function readableByExtensions(url: string): boolean {
  return WEB_PAGE.test(url) && !STORE_PAGE.test(url);
}

function grantWords(projectPath: string, browser: string, url: string, granted: boolean | "unread"): string {
  if (!readableByExtensions(url)) return `Extensions cannot read that page, so the click gave no access to it. To click on a web page, open one with extension_open url, then ${PASS_TAB}.`;
  if (!declaresActiveTab(projectPath, browser)) return "The manifest declares no activeTab, so the click granted no page access.";
  if (granted === true) return "It granted activeTab on that tab, until the tab navigates to another site or closes.";

  return granted === false
    ? "The extension still cannot reach that page, so activeTab was not granted there."
    : hostAccess(projectPath, browser, url).covered
      ? "The manifest's host permissions already cover that page, so it needs no activeTab grant."
      : "Whether it granted activeTab there could not be read.";
}

type ClickedTab = { tabId?: number; active?: boolean; status?: string; errorPage?: boolean; windowFocused?: boolean };

const clickedTabScript = (url: string, tab: number | undefined): string => `(async () => {
  var all = await chrome.tabs.query({});
  var same = function (t) { return (t.url || t.pendingUrl || "").split("#")[0] === ${JSON.stringify(url.split("#")[0])}; };
  var t = ${tab === undefined ? "all.find(function (x) { return x.active && same(x); }) || all.find(same)" : `all.find(function (x) { return x.id === ${tab}; })`};
  if (!t) return null;
  var w = await chrome.windows.get(t.windowId);
  return { tabId: t.id, active: t.active, status: t.status, windowFocused: w.focused };
})()`;

async function readClickedTab(port: number, worker: string | null, url: string, tab: number | undefined): Promise<ClickedTab | null> {
  const read = worker ? await evaluateOnExtensionPage(port, worker, clickedTabScript(url, tab), 3_000).catch(() => null) : null;

  return read?.ok && read.value && typeof read.value === "object" ? (read.value as ClickedTab) : null;
}

/* @invariant A CLICK THAT OPENS NO POPUP SAYS WHAT IT FOUND, AND toolbarClick
 * REFUSES IT. After a first click opened the popup, later clicks answered
 * ok: true, "No popup was open within 3s" and a hint that pointed at a null
 * target.targetId (ledger 1649). The answer now reads the clicked tab
 * (active, loading or loaded, an error page) and its window's focus, and
 * names any copy of the popup open in a tab. With toolbarClick: true it is
 * ok: false with E_SURFACE_DID_NOT_OPEN; without it, it stays ok with that
 * reason as a warning, and no hint names a target that is not there.
 */
async function missedPopup(
  port: number,
  worker: string | null,
  url: string,
  tab: number | undefined,
  pageTargetId: string | null,
  extensionId: string,
  popup: string | null,
  raised: boolean,
  waited: boolean,
): Promise<{ message: string; hint: string; clickedTab: ClickedTab }> {
  const found = (await readClickedTab(port, worker, url, tab)) ?? {};
  const where = pageTargetId ? await evaluateOnExtensionPage(port, pageTargetId, "location.href", 1_500).catch(() => null) : null;
  const errorPage = where?.ok === true && /^chrome-error:/.test(String(where.value));
  const clickedTab: ClickedTab = { ...found, ...(where?.ok ? { errorPage } : {}) };
  const wanted = popup ? new URL(popup, `chrome-extension://${extensionId}/`).href.split(/[?#]/)[0] : null;
  const copies = wanted ? (await CDPClient.discoverTargets(port).catch(() => [])).filter((t) => t.type === "page" && t.url.split(/[?#]/)[0] === wanted).map((t) => t.id) : [];
  const facts = [
    clickedTab.windowFocused === false ? UNFOCUSED : null,
    clickedTab.active === false ? "it was not the active tab of its window" : null,
    clickedTab.status === "loading" ? "its page was still loading" : null,
    errorPage ? "it showed the browser's error page" : null,
  ].filter(Boolean);
  const copyWords = copies.length ? ` A copy of the popup is open in a tab (targetId ${copies.join(", ")}); it is not the real popup, and no read of this click comes from it.` : "";
  const state = facts.length
    ? ` On that tab, ${facts.join("; ")}.`
    : Object.keys(found).length
      ? " That tab was active and loaded, and its window had the focus."
      : " The clicked tab's state could not be read from the extension's background.";
  const retry =
    clickedTab.windowFocused !== false
      ? `call ${CLICK_AND_OBSERVE} again.`
      : raised
        ? `ask the person to bring the session's browser window to the front, then call ${CLICK_AND_OBSERVE} again.`
        : `call ${CLICK_AND_OBSERVE_RAISED}: foreground: true raises the session's browser window in front of the person's other apps before the click.`;

  return {
    message: `The toolbar click was sent to ${url}${typeof found.tabId === "number" ? ` (tab ${found.tabId})` : ""}, and ${waited ? "no popup opened within 3s" : "no popup had opened, so none was waited for"}.${state}${copyWords}`,
    hint: `To read the real popup, ${retry} ${AS_TAB_ROUTE}`,
    clickedTab,
  };
}

/* @invariant A HEADED TOOLBAR CLICK ON AN UNFOCUSED WINDOW IS REFUSED BEFORE
 * IT IS SENT (ledger 1761). The late read of the clicked tab already showed
 * windowFocused: false, yet the click went out, the popup wait spent 3s and
 * the answer then named foreground: true, so every headed popup read cost a
 * retry. With no foreground and a declared popup, the window's focus is read
 * first; when it reads false the call answers the same refusal with no click
 * and no wait, naming the retry with foreground: true. surface "popup" and
 * "action" without toolbarClick follow the same rule and honor foreground
 * (ledger 1772). The server never raises the window unasked, since that
 * takes the person's focus. An unread focus, or a headless session, keeps
 * the click, and a click whose popup did not show never answers a bare
 * triggered. A manifest that also declares a side panel kept the click and
 * the 3s wait (ledger 1795): its focus is read the same way, and the click
 * is refused when the action's live popup is set and the panel does not
 * open on a click. After any click on a window that reads unfocused, with
 * no foreground, no time is spent waiting for a popup.
 */
async function popupExpected(port: number, worker: string | null, url: string, declaredPopup: string | null, panelUrl: string | null): Promise<boolean> {
  if (!panelUrl) return declaredPopup !== null;

  const read = await readClick(port, worker, url, false);

  return read !== null && !read.panel && read.popup !== "";
}

function unfocusedRefusal(url: string, pageTargetId: string | null, clickedTab: ClickedTab): string {
  return envelope({
    ok: false,
    command: TOOL,
    status: "popup-did-not-open",
    error: {
      code: "E_SURFACE_DID_NOT_OPEN",
      name: "PopupDidNotOpen",
      message: `No toolbar click was sent to ${url}${typeof clickedTab.tabId === "number" ? ` (tab ${clickedTab.tabId})` : ""}: ${UNFOCUSED}.`,
    },
    value: { gesture: SIMULATED_CLICK, clicked: false, waitedForPopup: false, granted: false, tab: { ...(pageTargetId ? { targetId: pageTargetId } : {}), url }, target: null, clickedTab },
    hint: `To read the real popup, call extension_open again with the same arguments plus foreground: true, which raises the session's browser window in front of the person's other apps before the click, so it takes the person's focus. ${AS_TAB_ROUTE}`,
  });
}

export async function openPopupWindow(port: number, url: string): Promise<boolean> {
  for (const t of await CDPClient.discoverTargets(port).catch(() => [])) {
    if (t.type === "page" && t.url.split(/[?#]/)[0] === url && (await extensionPageKind(port, t.id, t.url)) === "popup-window") return true;
  }

  return false;
}

/* @invariant A HEADED TOOLBAR POPUP COUNTS AS SHOWN ONLY WHEN IT IS DRAWN.
 * A popup view whose document.visibilityState stays "hidden" is not over the
 * window, so a picture of it shows no popup. After a headed click that found
 * the popup view, its
 * visibilityState is read for up to DRAW_WAIT_MS; while it stays "hidden" the
 * answer is popup-not-drawn with drawn: false, never triggered, and names the
 * tab copy for a picture. An unread state keeps triggered. toolbarClick: true
 * makes it ok: false; the default call stays ok with the reason as a warning.
 */
async function popupHidden(port: number, targetId: string): Promise<boolean> {
  for (let waited = 0; ; waited += 250) {
    const read = await evaluateOnExtensionPage(port, targetId, "document.visibilityState", 1_500).catch(() => null);
    if (!read?.ok || read.value !== "hidden") return false;
    if (waited >= DRAW_WAIT_MS) return true;

    await sleep(250);
  }
}

function notDrawnWords(url: string): { message: string; hint: string } {
  return {
    message: `The toolbar click was sent to ${url} and the browser loaded the popup document, but did not draw it over the window: its document.visibilityState read "hidden" for ${DRAW_WAIT_MS / 1000}s, so a screenshot shows no popup.`,
    hint: `Its document still answers extension_eval and extension_dom_snapshot with context: "popup". For a picture of the popup, call extension_open with surface: "popup" and asTab: true, then extension_screenshot on that tab: the same document, without the click or its activeTab grant. For the real toolbar popup, ${ASK_PERSON.charAt(0).toLowerCase()}${ASK_PERSON.slice(1)}`,
  };
}

export async function simulateToolbarClick(
  projectPath: string,
  browser: string,
  extensionId: string | null,
  tab?: number,
  strict = true,
  foreground = false,
): Promise<string> {
  const refusal = toolbarClickRefusal(projectPath, browser);
  if (refusal) return refusal;

  if (isGeckoFamily(browser)) return geckoToolbarClick(projectPath, browser, tab, foreground);

  if (!extensionId) return refused("The extension's id could not be read from the session, so there is no toolbar button to click.");

  const resolved = await resolveCdpPort(projectPath, browser, { waitMs: 2_000 }).catch(() => null);
  if (!resolved?.port) return refused("The session records no debug port to reach the browser through.");

  const { port } = resolved;
  const cdp = new CDPClient();
  let chosen: TabTarget | string;
  const panelPath = sidePanelPath(projectPath, browser);
  const panelUrl = panelPath ? `chrome-extension://${extensionId}/${panelPath}` : null;
  let panelBefore: PanelTarget[] = [];
  let raised: Foreground | null = null;
  let headless = false;
  let focusBefore: boolean | undefined;

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));

    /* @invariant THE CLICK GOES TO THE ACTIVE TAB, WHATEVER IT SHOWS. With
     * chrome://version in front and one web page behind it, the click was
     * sent to the web page, so the popup ran on a page the person had not
     * clicked on and its "cannot read this page" path could not be tested
     * (ledger 1719). The one active tab takes the click, as a person's click
     * does; another tab only through tab. */
    if (tab === undefined) {
      const targets = await tabTargets(cdp);
      const active = targets.filter((t) => t.active === true);
      chosen = active.length === 1 ? active[0]! : defaultTab(targets);
    } else {
      chosen = await namedTab(cdp, port, projectPath, browser, tab);
    }

    if (typeof chosen === "string") {
      cdp.disconnect();

      return refused(`No toolbar click was simulated: ${chosen}.`, tab === undefined ? `Open a web page with extension_open url, or ${PASS_TAB}, then click again.` : ASK_PERSON);
    }

    const session = findSessionInfo(projectPath, browser);
    headless = typeof session?.headless === "boolean" ? session.headless : envIsHeadless(process.env);
    const declaredPopup = declaredToolbarButton(projectPath, browser)?.popup ?? null;

    if (!foreground && !headless && (declaredPopup || panelUrl)) {
      const worker = await extensionWorker(port, projectPath, browser, extensionId);
      const before = await readClickedTab(port, worker, chosen.url, tab);
      focusBefore = before?.windowFocused;

      if (before?.windowFocused === false && (await popupExpected(port, worker, chosen.url, declaredPopup, panelUrl))) {
        cdp.disconnect();

        return unfocusedRefusal(chosen.url, await pageTargetOf(port, chosen.url), before);
      }
    }

    if (chosen.active !== true) await cdp.sendCommand("Target.activateTarget", { targetId: chosen.targetId });

    if (foreground) {
      raised = await raiseSessionWindow(cdp, (await pageTargetOf(port, chosen.url)) ?? chosen.targetId, {
        headless,
        browserPid: sessionBrowserPid(projectPath, browser),
      });
    }

    panelBefore = await panelTargets(port, panelUrl);

    await cdp.sendCommand("Extensions.triggerAction", { id: extensionId, targetId: chosen.targetId });
  } catch (err) {
    cdp.disconnect();

    return refused(
      `The browser refused the simulated toolbar click (Extensions.triggerAction: ${err instanceof Error ? err.message : String(err)}).`,
    );
  }

  cdp.disconnect();

  const clickedUrl = chosen.url;
  let popupWait: number | null = null;

  const waitBudget = async (): Promise<number> => {
    popupWait ??= foreground || headless || focusBefore === true
      ? POPUP_WAIT_MS
      : (await readClickedTab(port, await extensionWorker(port, projectPath, browser, extensionId), clickedUrl, tab))?.windowFocused === false
        ? 0
        : POPUP_WAIT_MS;

    return popupWait;
  };

  const button = declaredToolbarButton(projectPath, browser);
  let opened = button?.popup && !panelUrl ? await popupTarget(port, extensionId, button.popup, waitBudget) : null;
  const worker = opened ? null : await extensionWorker(port, projectPath, browser, extensionId);
  const read = await readClick(port, opened?.targetId ?? worker, chosen.url, grantReadable(projectPath, browser, chosen.url));
  const panel = read?.panel ? await panelAfterClick(port, panelUrl, panelBefore) : null;
  const popup = panel ? null : (button?.popup ?? (read?.popup || null));

  if (!opened && popup && (panelUrl || !button?.popup)) opened = await popupTarget(port, extensionId, popup, waitBudget);

  /* @invariant THE POPUP A CLICK OPENED IS THE POPUP EVERY LATER READ USES.
   * A tab copy of the popup that an earlier read opened stayed the target
   * extension_open "opened last", so after a click drew the real popup,
   * extension_eval context: "popup" read the hidden copy (visibilityState
   * "hidden" at the tab's viewport) and extension_screenshot showed the copy,
   * switching to its tab, which closed the real popup: on headed Edge the
   * drawn popup was reported as never drawn. The clicked popup is now the
   * surface opened last; once it closes, reads fall back to the copy and say
   * it is one. */
  if (opened) {
    rememberClickedPopup(opened.targetId);
    rememberOpenedSurface(projectPath, browser, "popup", opened.targetId);
  }

  const hasPopup = !panel && Boolean(opened || (read ? read.popup : button?.popup));
  const listening = hasPopup || panel || !worker ? null : await evaluateOnExtensionPage(port, worker, LISTENING_SCRIPT, 3_000).catch(() => null);
  const triggered = panel ? "sidePanel" : listening?.ok ? (listening.value === true ? "onClicked" : "nothing") : "unread";
  const granted = grantOf(projectPath, browser, chosen.url, read);
  const pageTargetId = await pageTargetOf(port, chosen.url);
  const raiseWords = raised ? [toolbarRaiseSentence(raised)] : [];
  const missed = hasPopup && !opened ? await missedPopup(port, worker, chosen.url, tab, pageTargetId, extensionId, popup, raised !== null, popupWait !== 0) : null;
  const hidden = opened?.pageKind === "popup-window" && !headless && (await popupHidden(port, opened.targetId)) ? notDrawnWords(chosen.url) : null;
  const shownTarget = opened ? { targetId: opened.targetId, title: opened.title, url: opened.url } : null;

  if (hidden && strict) {
    return envelope({
      ok: false,
      command: TOOL,
      status: "popup-not-drawn",
      error: { code: "E_SURFACE_DID_NOT_OPEN", name: "PopupNotDrawn", message: hidden.message },
      value: {
        gesture: SIMULATED_CLICK,
        granted,
        tab: { ...(pageTargetId ? { targetId: pageTargetId } : {}), url: chosen.url },
        pageKind: opened!.pageKind,
        drawn: false,
        target: shownTarget,
        ...(raised ? { foreground: raised } : {}),
      },
      warnings: [...raiseWords, `Simulated toolbar click: Chrome's own toolbar action (Extensions.triggerAction) ran on ${chosen.url}. ${grantWords(projectPath, browser, chosen.url, granted)}`],
      hint: hidden.hint,
    });
  }

  if (missed && strict) {
    return envelope({
      ok: false,
      command: TOOL,
      status: "popup-did-not-open",
      error: { code: "E_SURFACE_DID_NOT_OPEN", name: "PopupDidNotOpen", message: missed.message },
      value: {
        gesture: SIMULATED_CLICK,
        granted,
        tab: { ...(pageTargetId ? { targetId: pageTargetId } : {}), url: chosen.url },
        target: null,
        clickedTab: missed.clickedTab,
        ...(raised ? { foreground: raised } : {}),
      },
      warnings: [...raiseWords, `Simulated toolbar click: Chrome's own toolbar action (Extensions.triggerAction) ran on ${chosen.url}.`],
      hint: missed.hint,
    });
  }

  return envelope({
    ok: true,
    command: TOOL,
    status: missed ? "triggered-no-popup" : hidden ? "popup-not-drawn" : "triggered",
    value: {
      gesture: SIMULATED_CLICK,
      granted,
      tab: { ...(pageTargetId ? { targetId: pageTargetId } : {}), url: chosen.url },
      ...(hasPopup
        ? opened
          ? { pageKind: opened.pageKind, ...(hidden ? { drawn: false } : {}), target: shownTarget }
          : { target: null, ...(missed ? { clickedTab: missed.clickedTab } : {}) }
        : { triggered }),
      ...(panel?.target ? { target: { targetId: panel.target.id, title: panel.target.title ?? "", url: panel.target.url } } : {}),
      ...(panel?.closed ? { closed: true } : {}),
      ...(raised ? { foreground: raised } : {}),
    },
    warnings: [
      ...raiseWords,
      `Simulated toolbar click: Chrome's own toolbar action (Extensions.triggerAction) ran on ${chosen.url}. ${grantWords(projectPath, browser, chosen.url, granted)} It is a test step; a store user still clicks the button themselves.`,
      ...(missed ? [missed.message] : []),
      ...(hidden ? [hidden.message] : []),
      ...(!hasPopup && triggered === "nothing"
        ? ["The button has no popup, no onClicked listener and no side panel set to open on a click, so the click did nothing. Register an action.onClicked listener at the top level of the background script."]
        : []),
    ],
    hint: missed
      ? missed.hint
      : hidden
      ? hidden.hint
      : hasPopup
      ? CLICKED_POPUP_HINT
      : panel?.target
        ? `The click opened the side panel: pass target.targetId as targetId to ${evalReachable(projectPath, browser) ? "extension_eval, " : ""}extension_dom_snapshot or extension_screenshot to read it.`
        : panel?.closed
          ? "The side panel was open, so the click closed it, as a person's click does. Click again (extension_open with surface: \"action\") to open it."
          : NO_POPUP_HINT[triggered],
  });
}
