// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";

import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { cutAt } from "../lib/linear-text";
import {
  CALL_TIMEOUT,
  SESSION_BROWSER,
  SESSION_PROJECT_PATH,
} from "../lib/common-schema";
import {
  runActVerb,
  actFrameJson,
  addWarning,
  patchValue,
  type ActArgs,
} from "../lib/act";
import { envelope } from "../lib/envelope";
import { envIsHeadless } from "../lib/launch-flags";
import { ENGINE_4_4_4, compareVersions, resolvedEngineFacts } from "../lib/engine-version";
import { findSessionInfo } from "../lib/process-manager";
import { parseFrameObject } from "../lib/frame-json";
import { surfaceCapture } from "../lib/surface-capture";
import { closeTab } from "../lib/close-tab";
import {
  ambiguousSessionRefusal,
  resolveSessionBrowser,
} from "../lib/session-browser";
import { readyContractPath } from "../lib/session-paths";
import { readReadyContract } from "../lib/stop-ended";
import { readTabView, tabViewSentence } from "../lib/tab-view";
import {
  bringTabForward,
  confirmWindowRaised,
  foregroundSentence,
  foregroundUnsupported,
  rememberForeground,
  sessionBrowserPid,
  type Foreground,
} from "../lib/tab-foreground";
import { newTabNoteFor } from "../lib/theme-session";
import { withNavigatedTabForward } from "../lib/tab-foreground-by-id";
import { menuItemNeedsAction, replayActionClick, replayMenuItem } from "./open-menu-item";
import { CDPClient } from "../lib/cdp";
import { resolveCdpPort, resolveRdpPort, rdpPortMissingReason, CDP_PORT_MISSING_HINT } from "../lib/cdp-port";
import { noSessionBeforeExtensionId, noSessionEnvelope } from "../lib/production-receipt";
import { rdpListTabs, type RdpTab } from "../lib/rdp";
import {
  isChromiumFamily,
  isGeckoFamily,
  WEBKIT_FAMILY,
} from "../lib/browser-family";
import { safariNoBaseUrlRefusal } from "../lib/safari-base-url";
import { readWebDriverSession, WebDriverClient } from "../lib/webdriver";
import { verifyGuestLoaded } from "../lib/guest-load-oracle";
import { manifestCandidates } from "../lib/project-manifest";
import { ACTIVE_TAB_LIFETIME, clickRoute, declaresActiveTab, earlierGrantWords, hostAccess, popupPermissionLimit, recordToolbarClick, type HostAccess } from "../lib/active-tab-grant";
import {
  navigateToUrlViaBridge,
  resolveBridgeBaseUrl,
  listBridgeTabs,
  TAB_ID_HINT,
} from "../lib/bridge-tabs";
import { evaluateOnExtensionPage, openSidePanelWithSyntheticGesture } from "../lib/cdp-extension-page";
import { overriddenBrowserPageUrl, rememberOpenedSurface, servesOverride } from "../lib/surface-targets";
import { extensionPageKind, pageLoadedAtMs } from "../lib/extension-page-kind";
import { devtoolsPageRunsOn, devtoolsRefusedPage, openDevToolsPanel } from "../lib/cdp-devtools";
import { devtoolsTargets, listPageTargets, matchTargetsByUrl } from "../lib/cdp-targets";
import { observeAfterAct, observeAsked, OBSERVE_PROPERTY } from "../lib/observe-surface";
import { SURFACE_CONTEXTS } from "../lib/element-list";
import { answeredExtensionId, loadedExtensionIds, sessionGuestIdentity } from "../lib/extension-identity";
import { changeGeckoPermissions, PERMISSION_SET_PROPERTIES } from "../lib/gecko-permission-grant";
import { clickGeckoToolbarButton, declaredToolbarButton, geckoPopupViewCount, POPUP_VIEW_WAIT_MS } from "../lib/gecko-toolbar-click";
import { activePageAccess, CLICK_AND_OBSERVE, CLICKED_POPUP_HINT, openPopupWindow, POPUP_CLOSES, REAL_POPUP_CLOSES, SIMULATED_CLICK, simulateToolbarClick } from "../lib/chromium-toolbar-click";
import { geckoSidebarPanel, sidebarOpenedAnswer } from "../lib/gecko-sidebar";
import { EVAL_NEEDS_GRANT, evalReachable } from "../lib/eval-reach";
import { withSplitWorkerWarning } from "../lib/split-worker";
import { clickToolbarWithUserInput, declaresSidebarAction, noteReplayWithoutGesture } from "../lib/gecko-action-gesture";
import { IDLE_ACTION_REFUSAL, readPanelBehavior } from "../lib/side-panel-click";
import {
  extensionIdOf,
  extensionTargetsListed,
  readReloadEvidence,
  rememberExtensionTarget,
  waitForExtensionBack,
  RELOAD_RETURN_WAIT_MS,
} from "../lib/extension-reload";
import { ruleDuration } from "../lib/time-rule";

export const OVERRIDE_SURFACES = ["newtab", "history", "bookmarks"];

export const renderedTabTargets = new Set<string>();
export const openedTabTargets = new Set<string>();
export const renderedGeckoSurfaces = new Map<string, string>();
const PERSISTENT_WINDOW_SURFACES = ["side-panel"];
const OPEN_POPUP_READ = `${REAL_POPUP_CLOSES} To read it, call extension_open again with observe: true, which answers its text and a screenshot taken while it is open.`;
const SURFACES = ["popup", "options", "side-panel", "devtools", "newtab", "history", "bookmarks", "action", "command"];
export const E_USER_GESTURE_REQUIRED = "E_USER_GESTURE_REQUIRED";
const ENGINE_SURFACE_NAMES: Record<string, string> = { "side-panel": "sidebar" };
const ENGINE_UNKNOWN_SURFACE = /unknown surface: [\w-]+ \(use [^)]*\)/g;

function inToolSurfaceWords(raw: string, surface: string): string {
  return raw.replace(ENGINE_UNKNOWN_SURFACE, `unknown surface: ${surface} (use ${SURFACES.slice(0, -1).join(", ")} or ${SURFACES[SURFACES.length - 1]})`);
}

type SettledTarget = {
  id: string;
  url: string;
  title?: string;
  redirectedFrom?: string;
};

type PolledTarget = SettledTarget | null | { unreadable: string };

function targetsUnreadable(polled: PolledTarget): polled is { unreadable: string } {
  return polled !== null && "unreadable" in polled;
}

async function pollForTarget(
  port: number,
  url: string,
  budgetMs: number,
  navigatedTargetId?: string,
  previousUrl?: string,
  excludeIds?: ReadonlySet<string>,
): Promise<PolledTarget> {
  const deadline = Date.now() + budgetMs;
  const wanted = cutAt(url, "#");
  let redirected: SettledTarget | null = null;
  let listed = false;
  let lastError: string | null = null;

  for (;;) {
    try {
      const targets = await CDPClient.discoverTargets(port);
      listed = true;

      for (const t of targets) {
        const tUrl = String(t.url ?? "");
        if (t.type !== "page") continue;
        if (excludeIds?.has(String(t.id))) continue;
        if (navigatedTargetId && String(t.id) !== navigatedTargetId) continue;

        const title = typeof t.title === "string" ? t.title : undefined;

        if (tUrl === wanted || tUrl.startsWith(wanted)) {
          return { id: String(t.id), url: tUrl, title };
        }

        if (
          navigatedTargetId &&
          tUrl &&
          tUrl !== "about:blank" &&
          tUrl !== previousUrl &&
          !tUrl.startsWith("chrome-error://")
        ) {
          redirected = { id: String(t.id), url: tUrl, title, redirectedFrom: url };
        }
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    if (Date.now() >= deadline) {
      return !listed && lastError !== null ? { unreadable: lastError } : redirected;
    }

    await sleep(250);
  }
}

async function landedTarget(
  port: number,
  targetId: string,
): Promise<{ url: string; title?: string } | "unreadable"> {
  await sleep(400);

  try {
    const target = (await CDPClient.discoverTargets(port)).find(
      (t) => String(t.id) === targetId,
    );
    if (!target) return "unreadable";

    return { url: String(target.url ?? ""), title: typeof target.title === "string" ? target.title : undefined };
  } catch {
    return "unreadable";
  }
}

export const TITLE_REREAD_MS = 500;
const TITLE_SCRIPT = "({ title: document.title, readyState: document.readyState })";

async function readTitle(
  cdp: Pick<CDPClient, "attachToTarget" | "evaluate">,
  targetId: string,
): Promise<{ title?: string; readyState?: string }> {
  try {
    const read = (await cdp.evaluate(await cdp.attachToTarget(targetId), TITLE_SCRIPT)) as Record<string, unknown> | null;

    return {
      title: typeof read?.title === "string" ? read.title : undefined,
      readyState: typeof read?.readyState === "string" ? read.readyState : undefined,
    };
  } catch {
    return {};
  }
}

/* @invariant A URL OPEN ANSWERS THE DOCUMENT'S TITLE, NOT THE TITLE OF A
 * PAGE STILL LOADING (ledger 1858). The target list is read the moment it
 * shows the url, before the document has parsed its <title>, so a headed
 * open answered title "" with no warning. The list read that already
 * follows the landing supplies the title; only when that is still empty is
 * the page asked for document.title and readyState, and only a page still
 * loading is read once more after TITLE_REREAD_MS. A loaded page with no
 * title answers "" at once; one still loading after that read says so. */
async function landedTitle(
  cdp: Pick<CDPClient, "attachToTarget" | "evaluate">,
  targetId: string,
  listed: string | undefined,
): Promise<{ title?: string; stillLoading: boolean }> {
  if (listed) return { title: listed, stillLoading: false };

  const first = await readTitle(cdp, targetId);
  if (first.title || (first.readyState && first.readyState !== "loading")) return { title: first.title ?? listed, stillLoading: false };

  await sleep(TITLE_REREAD_MS);

  const second = await readTitle(cdp, targetId);

  return { title: second.title || first.title || listed || (second.title ?? first.title ?? listed), stillLoading: !second.title && second.readyState === "loading" };
}

async function browserRunsHeadless(
  projectPath: string,
  browser: string,
): Promise<boolean> {
  if (!isChromiumFamily(browser)) return false;

  try {
    const resolved = await resolveCdpPort(projectPath, browser, { waitMs: 2000 });
    if (!resolved) return false;

    const product = await CDPClient.discoverBrowserVersion(resolved.port);
    if (typeof product === "string" && /headless/i.test(product)) return true;

    const agent =
      typeof CDPClient.discoverUserAgent === "function"
        ? await CDPClient.discoverUserAgent(resolved.port)
        : null;

    return typeof agent === "string" && /headless/i.test(agent);
  } catch {
    return false;
  }
}

/* @invariant chrome://version AND chrome://version/ ARE ONE DOCUMENT. A url
 * on a scheme the URL parser does not know keeps an empty path, while Chrome
 * reports the tab at the same address with "/", so the same-url reuse missed
 * every chrome:// tab named without the slash and opened a second one
 * (ledger 1720). An empty path under a host compares as "/". */
function sameDocument(tabUrl: string, destination: string): boolean {
  const strip = (value: string) => {
    try {
      const parsed = new URL(value);
      parsed.hash = "";
      if (parsed.host && parsed.pathname === "") parsed.pathname = "/";

      return parsed.href;
    } catch {
      return cutAt(value, "#");
    }
  };

  return Boolean(tabUrl) && strip(tabUrl) === strip(destination);
}

/* @invariant A SURFACE RENDER TAKES OVER ONLY A TAB THIS TOOL RENDERED AS A
 * SURFACE. reuse: "surface" used to navigate any page target of the
 * extension's origin in place, so rendering the options page replaced the
 * welcome page the agent had opened by url seconds earlier, under the same
 * targetId and without a word (ledger 436). A tab is disposable for a
 * surface render when it is blank, a new-tab page, or a tab this tool itself
 * rendered as a surface (renderedTabTargets); a tab opened by url, by the
 * person or by the extension is never the one taken over. A taken-over tab
 * is answered as reused: true with the url it replaced. */
function isDisposableTab(
  tabUrl: string,
  destination: string,
  reuse: "blank" | "surface",
  renderedBySurface: boolean,
): boolean {
  if (!tabUrl || tabUrl === "about:blank") return true;
  if (/^chrome:\/\/(newtab|new-tab-page)/.test(tabUrl)) return true;
  if (reuse === "blank" || !renderedBySurface) return false;

  const origin = destination.match(/^chrome-extension:\/\/[a-p]{32}\//)?.[0];

  return Boolean(origin && tabUrl.startsWith(origin));
}

function isBlankTab(tabUrl: string): boolean {
  return !tabUrl || tabUrl === "about:blank" || /^chrome:\/\/(newtab|new-tab-page)/.test(tabUrl);
}

export interface NavigateOptions {
  reuse?: "blank" | "surface";
  newTab?: boolean;
  tab?: number;
  avoidUrls?: string[];
  reloadRetried?: boolean;
  foreground?: boolean;
  reloadPopupWindow?: boolean;
  reload?: boolean;
}

const SETTLE_POLL_MS = 6000;

function boundedBudget(ms: number, timeout?: number): number {
  return typeof timeout === "number" && timeout > 0 ? Math.min(ms, timeout) : ms;
}

async function navigateToUrlViaWebDriver(
  projectPath: string,
  browser: string,
  url: string,
): Promise<string> {
  const info = readWebDriverSession(projectPath, browser);
  if (!info) return navigateToUrlViaBridge(projectPath, browser, url);

  const client = new WebDriverClient(info);

  try {
    await client.navigate(url);

    return envelope({
      ok: true,
      command: schema.name,
      status: "navigated",
      value: { browser, url: await client.currentUrl().catch(() => url) },
      hint: `The Safari automation window now shows this page. Content scripts that match it ran on load; read their DOM with extension_eval or extension_assert.`,
    });
  } catch (error) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "navigate-failed",
      error: {
        code: "E_NAVIGATE_FAILED",
        name: "NavigateError",
        message: error instanceof Error ? error.message : String(error),
      },
      hint: "The automation window refused the URL or is gone. extension_doctor names which.",
    });
  }
}

/* @invariant FIREFOX REUSES A TAB THAT ALREADY SHOWS THE URL, AS CHROMIUM
 * DOES. The Gecko route asked the engine for a new tab on every call, so
 * extension_open url without newTab opened a second tab (created: true)
 * beside the tab already showing that url (ledger 1539). The tab list the
 * engine reads (tabs.query) is consulted first, and a tab whose url, hash
 * aside, is the destination is navigated in place by its tab id. Firefox's
 * toolbar popup is not a tab and never appears in that list, so the person's
 * open popup is never taken over. A list that cannot be read opens a new tab,
 * as before. */
async function bridgeTabShowing(projectPath: string, browser: string, url: string, timeout?: number): Promise<{ tabId: number } | null> {
  const listed = await listBridgeTabs(projectPath, browser, timeout, "extension_open").catch(() => null);
  if (!listed || "error" in listed) return null;

  const matches = listed.tabs.filter((tab): tab is typeof tab & { tabId: number } => typeof tab.tabId === "number" && sameDocument(tab.url, url));
  const chosen = matches.find((tab) => tab.active === true) ?? matches[0];

  return chosen ? { tabId: chosen.tabId } : null;
}

function reloadedInPlace(raw: string, url: string, tabId: number): string {
  const frame = parseFrameObject(raw);
  if (frame?.ok !== true) return raw;

  patchValue(frame, { created: false, reused: true, reloaded: true });
  addWarning(frame, startedOverWarning(`Tab ${tabId}`, url));

  return actFrameJson(frame);
}

function startedOverWarning(tab: string, url: string): string {
  return `${tab} already showed ${url}, so it was reloaded in place instead of opening a second tab: the page started over and lost the state earlier input built. foreground: true alone raises it without a reload; newTab: true opens a second tab on purpose.`;
}

function keptInPlaceHint(tab: string, url: string): string {
  return `${tab} already showed ${url}, so it was brought forward as it is and not reloaded: the page keeps its state. reload: true reloads it in place.`;
}

async function raisedInPlace(
  cdp: CDPClient,
  port: number,
  projectPath: string,
  browser: string,
  url: string,
  target: { id: unknown; url?: unknown; title?: unknown },
): Promise<string> {
  const id = String(target.id);
  const headless = sessionIsHeadless(projectPath, browser);
  const foreground = confirmWindowRaised(await bringTabForward(cdp, id), { headless, browserPid: sessionBrowserPid(projectPath, browser) });

  if (foreground.activated) rememberForeground(id);

  rememberExtensionTarget(id, String(target.url ?? ""));

  const stale = staleSince(projectPath, browser, await pageLoadedAtMs(port, id));
  const view = await readTabView(cdp, id);

  return envelope({
    ok: true,
    command: "extension_open",
    status: "raised",
    value: {
      navigated: url,
      reused: true,
      reloaded: false,
      target: { targetId: id, title: target.title, url: String(target.url ?? "") },
      ...view,
      headless,
      foreground,
      ...(stale ? { predatesRebuild: true } : {}),
    },
    hint: `${foregroundSentence(foreground, headless)} ${keptInPlaceHint(`Tab ${id}`, url)}`,
    warnings: [
      stale
        ? `The tab loaded at ${stale.loadedAt}, before the last rebuild at ${stale.compiledAt}, so it still runs the code from before that rebuild. Call extension_open again with reload: true to reload it in place with the new code.`
        : null,
      foreground.activated ? null : foregroundSentence(foreground, headless),
    ],
  });
}

function noSessionAnswer(projectPath: string, browser: string, need: string): string {
  return noSessionEnvelope({
    command: schema.name,
    projectPath,
    browser,
    name: "NoSession",
    need,
    dev: { message: `No active dev session / CDP port for ${browser}. Start extension_dev and extension_wait for ready. ${CDP_PORT_MISSING_HINT}` },
  });
}

export async function navigateToUrl(
  projectPath: string,
  browser: string,
  url: string,
  timeout?: number,
  options: NavigateOptions = {},
): Promise<string> {
  const reuse = options.reuse ?? "blank";

  if (options.tab != null) {
    const navigated = await navigateToUrlViaBridge(projectPath, browser, url, timeout, schema.name, {
      tab: options.tab,
    });
    const headless = sessionIsHeadless(projectPath, browser);

    return withSessionHeadless(
      options.foreground && (isChromiumFamily(browser) || isGeckoFamily(browser))
        ? await withNavigatedTabForward(navigated, { projectPath, browser, headless, timeout }, options.tab)
        : navigated,
      projectPath,
      browser,
    );
  }

  if (WEBKIT_FAMILY.has(browser) && readWebDriverSession(projectPath, browser)) {
    return navigateToUrlViaWebDriver(projectPath, browser, url);
  }

  if (!isChromiumFamily(browser)) {
    const shown = options.newTab !== true && isGeckoFamily(browser) ? await bridgeTabShowing(projectPath, browser, url, timeout) : null;

    if (shown && options.foreground === true && options.reload !== true) {
      const kept = envelope({
        ok: true,
        command: "extension_open",
        status: "raised",
        value: { navigated: url, created: false, reused: true, reloaded: false, tabId: shown.tabId },
        hint: keptInPlaceHint(`Tab ${shown.tabId}`, url),
      });

      return withSessionHeadless(
        await withNavigatedTabForward(kept, { projectPath, browser, headless: sessionIsHeadless(projectPath, browser), timeout }, shown.tabId),
        projectPath,
        browser,
      );
    }

    const navigated = shown
      ? reloadedInPlace(await navigateToUrlViaBridge(projectPath, browser, url, timeout, schema.name, { tab: shown.tabId }), url, shown.tabId)
      : await navigateToUrlViaBridge(projectPath, browser, url, timeout, schema.name, {
          newTab: true,
          background: options.foreground !== true,
        });

    return withSessionHeadless(
      options.foreground && isGeckoFamily(browser)
        ? await withNavigatedTabForward(navigated, { projectPath, browser, headless: sessionIsHeadless(projectPath, browser), timeout }, shown?.tabId)
        : navigated,
      projectPath,
      browser,
    );
  }

  const resolved = await resolveCdpPort(projectPath, browser, { timeoutMs: timeout });

  if (!resolved) return noSessionAnswer(projectPath, browser, `so ${url} cannot be opened`);

  const cdp = new CDPClient();

  try {
    let targets: Awaited<ReturnType<typeof CDPClient.discoverTargets>>;

    try {
      targets = await CDPClient.discoverTargets(resolved.port);
    } catch (err) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "targets-unreadable",
        error: {
          code: "E_CDP",
          name: "TargetsUnreadable",
          message: `The session's target list could not be read before navigating to ${url}: ${err instanceof Error ? err.message : String(err)}. Nothing was navigated.`,
          retry: "safe",
        },
        hint: "The session's debug port did not answer. extension_doctor says whether the browser is still up; if it is, retry.",
      });
    }

    const pageTargets = targets.filter(
      (t) => t.type === "page" && !String(t.url || "").startsWith("devtools://"),
    );
    const browserWsUrl = await CDPClient.discoverBrowserWsUrl(resolved.port);
    await cdp.connect(browserWsUrl);

    const avoid = new Set(options.avoidUrls ?? []);
    /* @invariant A URL A TAB ALREADY SHOWS IS RELOADED IN THAT TAB, NEVER
     * OPENED AGAIN. The rebuild-and-look loop calls extension_open with the
     * same url after every edit, and each call used to add a tab and a new
     * targetId while the old tab stayed open behind it (ledger 433). A tab
     * whose url, hash aside, is the destination is navigated in place, which
     * is a reload, and the answer says reused: true; newTab: true is the one
     * way to open a second tab on purpose. */
    /* @invariant THE PERSON'S TOOLBAR POPUP IS NEVER TAKEN FOR A TAB. Its
     * document is a page target at the popup url, so the same-url rule above
     * reloaded the popup the person had clicked open and answered that the
     * popup "was rendered in a tab", even under newTab: true (ledger 1537).
     * newTab: true always creates a target; otherwise a popup window that is
     * the only match is answered as the popup window, left as it is unless
     * the call asked for reload: true, and never called a tab. */
    let sameUrl: (typeof pageTargets)[number] | undefined;
    let popupWindow: (typeof pageTargets)[number] | undefined;

    if (options.newTab !== true) {
      for (const t of pageTargets.filter((target) => sameDocument(String(target.url ?? ""), url))) {
        if ((await extensionPageKind(resolved.port, String(t.id), String(t.url ?? ""))) !== "popup-window") {
          sameUrl = t;
          break;
        }

        popupWindow ??= t;
      }
    }

    if (!sameUrl && popupWindow && options.reloadPopupWindow !== true) {
      const loadedMs = await pageLoadedAtMs(resolved.port, String(popupWindow.id));

      return popupWindowLeftOpen(url, popupWindow, sessionIsHeadless(projectPath, browser), staleSince(projectPath, browser, loadedMs));
    }

    /* @invariant foreground: true RAISES A TAB THAT ALREADY SHOWS THE URL; IT
     * DOES NOT RELOAD IT. A popup document driven in a tab was reloaded by
     * extension_open { url, foreground: true }, so the state the earlier
     * input had built was gone and nothing in the call asked for a reload
     * (ledger 1693). With foreground and without reload: true, that tab is
     * brought forward as it is and answered reloaded: false; a tab loaded
     * before the last rebuild says so and names reload: true, as the
     * person's popup does (ledger 1583). Without foreground the same-url
     * reload of ledger 433 stands, and its answer says the page started over.
     */
    if (sameUrl && options.foreground === true && options.reload !== true) {
      return await raisedInPlace(cdp, resolved.port, projectPath, browser, url, sameUrl);
    }

    const reusable =
      options.newTab === true
        ? undefined
        : (sameUrl ?? (popupWindow && options.reloadPopupWindow === true ? popupWindow : undefined)) ??
          pageTargets.find(
            (t) =>
              isDisposableTab(String(t.url ?? ""), url, reuse, renderedTabTargets.has(String(t.id))) &&
              (!avoid.has(cutAt(String(t.url ?? ""), "#")) || renderedTabTargets.has(String(t.id))),
          );
    const reloadedPopupWindow = Boolean(popupWindow && reusable === popupWindow);
    let navigatedTargetId: string | undefined;
    let previousUrl: string | undefined;
    let openedNewTab = false;
    let createdInBackground = false;
    const reused = Boolean(reusable);
    const replaced = !sameUrl && !reloadedPopupWindow && reusable ? String(reusable.url ?? "") : null;

    if (reusable) {
      navigatedTargetId = String(reusable.id);
      previousUrl = String(reusable.url ?? "");
      const sessionId = await cdp.attachToTarget(navigatedTargetId);
      await cdp.enableDomains(sessionId);
      await cdp.navigate(sessionId, url);

      /* @invariant A BLANK OR NEW TAB PAGE THIS SERVER NAVIGATED IS THIS
       * SERVER'S TAB (ledger 1839). A url that took over a new tab page
       * answered plain "navigated", and close then refused that tab as the
       * person's. Such a tab held nothing but what this call put in it, so it
       * is recorded as opened here, close takes it (the last-tab rule still
       * stands), and the answer says reused: true with the page it replaced.
       * A tab that showed anything else is never recorded. */
      if (isBlankTab(previousUrl)) openedTabTargets.add(navigatedTargetId);
    } else {
      const created = (await cdp
        .sendCommand("Target.createTarget", { url, background: !options.foreground })
        .then((answer) => {
          createdInBackground = !options.foreground;

          return answer;
        })
        .catch(() => cdp.sendCommand("Target.createTarget", { url }))) as
        | { targetId?: string }
        | undefined;
      navigatedTargetId =
        typeof created?.targetId === "string" ? created.targetId : undefined;

      if (navigatedTargetId) openedTabTargets.add(navigatedTargetId);

      openedNewTab = true;
    }

    const polled = await pollForTarget(
      resolved.port,
      url,
      boundedBudget(SETTLE_POLL_MS, timeout),
      navigatedTargetId,
      previousUrl,
    );

    if (targetsUnreadable(polled)) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "targets-unreadable",
        error: {
          code: "E_CDP",
          name: "TargetsUnreadable",
          message: `The session's target list could not be read while waiting for ${url}: ${polled.unreadable}. Whether the navigation landed is unknown.`,
        },
        value: { navigated: url },
        hint: "The session's debug port did not answer. extension_doctor says whether the browser is still up; if it is, read the tabs with extension_dom_snapshot listTargets: true.",
      });
    }

    const settled = polled;
    const landed = settled
      ? await landedTarget(resolved.port, settled.id)
      : null;
    const blocked = landed && landed !== "unreadable" && /^(chrome|edge)-error:\/\//.test(landed.url) ? landed : null;
    const unreadableNote =
      landed === "unreadable"
        ? "The landed page could not be re-read after it settled, so whether the browser swapped it for its own error page was not checked."
        : null;

    if (blocked) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "navigate-blocked",
        error: {
          code: "E_NAVIGATE_FAILED",
          name: "PageBlocked",
          message: `The browser refused ${url} and shows its own error page instead${blocked.title ? ` ("${blocked.title}")` : ""}.`,
        },
        value: { navigated: url, target: { targetId: settled!.id, url: blocked.url, title: blocked.title } },
        hint: "Nothing is rendering the requested document. Read the tab title for the browser's reason (Edge, for one, blocks some extension pages with ERR_BLOCKED_BY_CLIENT); try another browser with extension_dev, or a different document of the same extension.",
      });
    }

    if (!settled) {
      const isExtensionPage = url.startsWith("chrome-extension://");
      const extensionId = extensionIdOf(url);
      let absentNote: string | null = null;

      if (extensionId && !options.reloadRetried) {
        const evidence = readReloadEvidence(projectPath, browser);
        const listedNow = evidence ? true : await extensionTargetsListed(resolved.port, extensionId);

        if (evidence || listedNow === false) {
          const came = await waitForExtensionBack(
            resolved.port,
            extensionId,
            { projectPath, browser },
            boundedBudget(RELOAD_RETURN_WAIT_MS, timeout),
          );

          if (came.outcome === "back") {
            const retried = await navigateToUrl(projectPath, browser, url, timeout, {
              ...options,
              reloadRetried: true,
            });

            try {
              const frame = JSON.parse(retried);
              addWarning(
                frame,
                `The first navigation to ${url} landed while the extension was reloading${evidence ? ` (${evidence.sentence})` : " (the browser listed no target of the extension)"}, so its tab closed; it was retried once after the extension came back ${ruleDuration(came.waitedMs, { sentence: true })} later.`,
              );

              if (frame?.ok) patchValue(frame, { retriedAfterReload: true });

              return actFrameJson(frame);
            } catch {
              return retried;
            }
          }

          if (!evidence) {
            absentNote = `The browser listed no target of the extension (${extensionId}) for ${ruleDuration(came.waitedMs, { sentence: true })} after the navigation, so the extension is not loaded in it right now; extension_doctor says whether its load was refused.`;
          }

          if (evidence) {
            return envelope({
              ok: false,
              command: schema.name,
              status: "extension-reloading",
              error: {
                code: "E_EXTENSION_RELOADING",
                name: "ExtensionReloading",
                message: `The extension is reloading (${evidence.sentence}), so ${url} could not be opened: Chrome closes an extension's pages while it reloads, and the extension was not back within ${ruleDuration(came.waitedMs, { sentence: true })}. The file is not implicated.`,
              },
              value: { navigated: url, reload: { kind: evidence.kind, at: evidence.at }, waitedMs: came.waitedMs },
              hint: "Try again in a moment. extension_wait with for: \"rebuild\" answers when the compile and its reload have landed; then call extension_open again with the same url.",
            });
          }
        }
      }

      return envelope({
        ok: false,
        command: schema.name,
        status: "navigate-failed",
        error: {
          code: "E_NAVIGATE_FAILED",
          name: "NavigateFailed",
          message: `Navigation to ${url} did not produce a live page target. ${
            isExtensionPage
              ? "The URL may not exist in the extension bundle, or Chrome refused the navigation."
              : "The page may have failed to load, or the browser refused the navigation."
          }`,
        },
        hint: isExtensionPage
          ? "Confirm the path exists in the built dist (extension_build / extension_analyze list entrypoints). For an extension page, the path must match the BUILT manifest, which may differ from your source layout."
          : "Confirm the URL loads in a normal browser and that the dev session's browser has network access. The extension under test is implicated only if it blocks the request itself (declarativeNetRequest rules or a webRequest listener); otherwise nothing about the bundle is.",
        warnings: [absentNote],
      });
    }

    rememberExtensionTarget(settled.id, settled.url);
    const headless = sessionIsHeadless(projectPath, browser);
    const foreground: Foreground | null = options.foreground
      ? confirmWindowRaised(await bringTabForward(cdp, settled.id), { headless, browserPid: sessionBrowserPid(projectPath, browser) })
      : null;

    if (foreground?.activated) rememberForeground(settled.id);

    const titled = await landedTitle(cdp, settled.id, landed && landed !== "unreadable" && landed.url === settled.url && landed.title ? landed.title : settled.title);
    const read = await readTabView(cdp, settled.id);
    const view = createdInBackground && read.tab && read.tab.active === undefined ? { ...read, tab: { active: false, ...read.tab } } : read;
    const canEval = evalReachable(projectPath, browser);
    const viewSentence = tabViewSentence(view, canEval);

    return envelope({
      ok: true,
      command: schema.name,
      status: "navigated",
      value: {
        navigated: url,
        ...(openedNewTab ? { openedNewTab: true } : {}),
        ...(reused ? { reused: true } : {}),
        ...(sameUrl || reloadedPopupWindow ? { reloaded: true } : {}),
        ...(reloadedPopupWindow ? { pageKind: "popup-window" } : {}),
        ...(replaced !== null ? { replaced } : {}),
        ...(settled.redirectedFrom
          ? {
              redirected: { from: settled.redirectedFrom, to: settled.url },
            }
          : {}),
        target: {
          targetId: settled.id,
          title: titled.title,
          url: settled.url,
        },
        ...view,
        headless,
        ...(foreground ? { foreground } : {}),
      },
      hint:
        `${foreground ? `${foregroundSentence(foreground, headless)} ` : "" 
        }Inspect it with extension_dom_snapshot or extension_inspect using url (context: 'page'), they resolve the tab themselves. ` +
        `Pass \`target.targetId\` as \`targetId\` to extension_screenshot, extension_dom_snapshot${canEval ? ", extension_inspect or extension_eval" : " or extension_inspect"} to pick this exact tab, which matters when another tab shows the same url. ` +
        `It is a CDP target id, NOT a chrome.tabs id: do not pass it as \`tab\`. If you need a numeric tab id, call extension_dom_snapshot with listTabs: true.${ 
        viewSentence ? ` ${viewSentence}` : ""}`,
      warnings: [
        sameUrl ? startedOverWarning(`Tab ${settled.id}`, url) : null,
        unreadableNote,
        titled.stillLoading ? "The page was still loading when this call answered, so target.title is empty; extension_dom_snapshot or extension_inspect reads the title once it has loaded." : null,
        foreground && !foreground.activated ? foregroundSentence(foreground, headless) : null,
        newTabNoteFor(projectPath, browser, url, settled.url),
      ],
    });
  } catch (e) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "navigate-failed",
      error: {
        code: "E_NAVIGATE_ERROR",
        name: "NavigateError",
        message: e instanceof Error ? e.message : String(e),
      },
    });
  } finally {
    try {
      cdp.disconnect();
    } catch {
    }
  }
}

export async function devtoolsPageUrlOf(projectPath: string, browser: string): Promise<string | null> {
  const document = surfaceDocument(projectPath, browser, "devtools");
  const extensionId = document ? await resolveExtensionId(projectPath, browser) : null;

  return document && extensionId ? `chrome-extension://${extensionId}/${document}` : null;
}

export async function resolveExtensionId(
  projectPath: string,
  browser: string,
): Promise<string | null> {
  const answered = answeredExtensionId(projectPath, browser);
  if (answered) return answered;

  const distPath = readDistPath(projectPath, browser);
  const computedIds: string[] = distPath ? loadedExtensionIds(distPath) : [];

  const resolved = await resolveCdpPort(projectPath, browser);
  if (!resolved) return computedIds[0] ?? null;

  const ids = new Set<string>();

  try {
    for (const t of await CDPClient.discoverTargets(resolved.port)) {
      const url = String(t.url ?? "");
      if (!url.startsWith("chrome-extension://")) continue;

      const id = url.slice("chrome-extension://".length).split("/")[0];
      if (id) ids.add(id);
    }
  } catch {
  }

  for (const id of computedIds) {
    if (ids.has(id)) return id;
  }

  if (ids.size > 0) {
    const guest = await verifyGuestLoaded(projectPath, browser);
    if (guest.checked && guest.guestIds.length === 1) return guest.guestIds[0]!;

    if (
      guest.checked &&
      sessionGuestIdentity(projectPath, browser).source !== "contract" &&
      guest.otherExtensionIds?.length === 1
    ) {
      return guest.otherExtensionIds[0]!;
    }
  }

  if (computedIds.length > 0) return computedIds[0];

  return ids.size === 1 ? [...ids][0] : null;
}

function declaredCommands(projectPath: string, browser: string): string[] | null {
  for (const file of manifestCandidates(projectPath, browser)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
      const commands = manifest?.commands;

      if (commands && typeof commands === "object") {
        return Object.keys(commands);
      }

      return [];
    } catch {
      continue;
    }
  }

  return null;
}

function readDistPath(projectPath: string, browser: string): string | null {
  try {
    const file = readyContractPath(projectPath, browser);
    const contract = JSON.parse(fs.readFileSync(file, "utf8"));

    return typeof contract?.distPath === "string" ? contract.distPath : null;
  } catch {
    return null;
  }
}

export function surfaceDocument(
  projectPath: string,
  browser: string,
  surface: string,
): string | null {
  for (const file of manifestCandidates(projectPath, browser)) {
    let manifest: Record<string, any>;

    try {
      manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }

    const action = manifest.action ?? manifest.browser_action ?? manifest.page_action;
    const ref =
      surface === "popup" || surface === "action"
        ? action?.default_popup
        : surface === "options"
          ? (manifest.options_ui?.page ?? manifest.options_page)
          : surface === "side-panel"
            ? (manifest.side_panel?.default_path ??
              manifest.sidebar_action?.default_panel)
            : surface === "devtools"
              ? manifest.devtools_page
              : surface === "newtab" || surface === "history" || surface === "bookmarks"
                ? manifest.chrome_url_overrides?.[surface]
                : null;
    if (typeof ref === "string" && ref) return ref.replace(/^\.?\//, "");
  }

  return null;
}

export const SURFACE_MANIFEST_KEYS: Record<string, string> = {
  popup: "action.default_popup (or browser_action.default_popup, page_action.default_popup)",
  action: "action (or browser_action, page_action)",
  options: "options_ui.page (or options_page)",
  "side-panel": "side_panel.default_path (or sidebar_action.default_panel)",
  devtools: "devtools_page",
  newtab: "chrome_url_overrides.newtab",
  history: "chrome_url_overrides.history",
  bookmarks: "chrome_url_overrides.bookmarks",
};

export function declaredSurfaces(
  projectPath: string,
  browser: string,
): string[] | null {
  const readable = manifestCandidates(projectPath, browser).some((file) => {
    try {
      JSON.parse(fs.readFileSync(file, "utf8"));

      return true;
    } catch {
      return false;
    }
  });
  if (!readable) return null;

  return Object.keys(SURFACE_MANIFEST_KEYS).filter(
    (s) => s !== "action" && surfaceDocument(projectPath, browser, s) !== null,
  );
}

function missingSurfaceError(
  projectPath: string,
  browser: string,
  surface: string,
  consequence: string,
): string {
  const declared = declaredSurfaces(projectPath, browser);

  if (declared === null) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "no-manifest",
      error: {
        code: "E_MANIFEST_NOT_FOUND",
        name: "NoSurfaceDocument",
        message: `No readable manifest was found for this project (checked dist/${browser}, dist, src, and the project root), so the ${surface} document cannot be resolved.`,
      },
      hint: "Check projectPath, or build the project first (extension_build).",
    });
  }

  const key = SURFACE_MANIFEST_KEYS[surface] ?? surface;
  const others = declared.filter((s) => s !== surface);
  const nextVerb =
    surface === "popup"
      ? 'To exercise the toolbar button of a popup-less extension, call extension_open with surface: "action", which replays chrome.action.onClicked. To give the extension a popup, set action.default_popup in the manifest and rebuild.'
      : `To add one, set ${key} in the manifest and rebuild.`;

  return envelope({
    ok: false,
    command: schema.name,
    status: "no-surface",
    error: {
      code: "E_NO_SURFACE_DOCUMENT",
      name: "NoSurfaceDocument",
      message: `This extension declares no ${surface}: nothing in its manifest sets ${key}, ${consequence}. That is how the extension is built, not a failure of the session or the tooling.`,
    },
    value: others.length ? { declaredSurfaces: others } : null,
    hint:
      (others.length
        ? `Surfaces this extension does declare: ${others.join(", ")}; extension_open can target those. `
        : "The manifest declares no other UI surface documents either. ") +
      nextVerb,
  });
}

const POPUP_MIN = 25;
const POPUP_MAX_WIDTH = 800;
const POPUP_MAX_HEIGHT = 600;

export function clampPopupBounds(
  width: number,
  height: number,
): { width: number; height: number; clamped: boolean } {
  const w = Math.min(Math.max(Math.ceil(width), POPUP_MIN), POPUP_MAX_WIDTH);
  const h = Math.min(Math.max(Math.ceil(height), POPUP_MIN), POPUP_MAX_HEIGHT);

  return { width: w, height: h, clamped: w !== Math.ceil(width) || h !== Math.ceil(height) };
}

async function applyPopupBounds(
  projectPath: string,
  browser: string,
  targetId: string,
): Promise<{ width: number; height: number; clamped: boolean } | null> {
  const resolved = await resolveCdpPort(projectPath, browser);
  if (!resolved) return null;

  const cdp = new CDPClient();

  try {
    const ws = await CDPClient.discoverBrowserWsUrl(resolved.port);
    await cdp.connect(ws);
    const sessionId = await cdp.attachToTarget(targetId);
    const measured = (await cdp.evaluate(
      sessionId,
      `(() => {
        const de = document.documentElement, b = document.body;
        if (!de || !b) return null;
        const prev = de.style.width;
        de.style.width = "fit-content";
        const w = Math.max(de.getBoundingClientRect().width, b.getBoundingClientRect().width);
        const h = Math.max(de.getBoundingClientRect().height, b.getBoundingClientRect().height, b.scrollHeight);
        de.style.width = prev;
        return { w: Math.ceil(w), h: Math.ceil(h), viewW: window.innerWidth, viewH: window.innerHeight };
      })()`,
    )) as { w?: number; h?: number; viewW?: number; viewH?: number } | undefined;

    if (
      !measured ||
      typeof measured.w !== "number" ||
      typeof measured.h !== "number" ||
      measured.w <= 0 ||
      measured.h <= 0
    ) {
      return null;
    }

    const bounds = clampPopupBounds(measured.w, measured.h);
    const win = (await cdp.sendCommand("Browser.getWindowForTarget", {
      targetId,
    })) as { windowId?: number; bounds?: { width?: number; height?: number } } | undefined;
    const before = win?.bounds;
    if (typeof win?.windowId !== "number" || !before?.width || !before.height || !measured.viewW || !measured.viewH) return null;

    const frame = { width: before.width - measured.viewW, height: before.height - measured.viewH };
    if (frame.width < 0 || frame.height < 0) return null;

    const outer = { width: bounds.width + frame.width, height: bounds.height + frame.height };

    await cdp.sendCommand("Browser.setWindowBounds", { windowId: win.windowId, bounds: outer });

    const after = (await cdp.sendCommand("Browser.getWindowBounds", {
      windowId: win.windowId,
    })) as { bounds?: { width?: number; height?: number } } | undefined;

    if (
      after?.bounds?.width !== outer.width ||
      after?.bounds?.height !== outer.height
    ) {
      await cdp.sendCommand("Browser.setWindowBounds", { windowId: win.windowId, bounds: { width: before.width, height: before.height } });

      return null;
    }

    return bounds;
  } catch {
    return null;
  } finally {
    try {
      cdp.disconnect();
    } catch {
    }
  }
}

type SurfaceTabOptions = { newTab?: boolean; reload?: boolean; foreground?: boolean };

function isPopupWindowAnswer(frame: Record<string, any> | null | undefined): boolean {
  return frame?.ok === true && frame.value?.pageKind === "popup-window";
}

/* @invariant THE HISTORY AND BOOKMARKS OVERRIDES OPEN WHERE A PERSON OPENS
 * THEM. chrome://history and chrome://bookmarks are opened themselves and the
 * tab's document url says whether Chrome serves this extension's override
 * there; rendering the document by its own url is the fallback only when the
 * browser page cannot be opened (ledger 1702).
 */
async function openOverriddenBrowserPage(
  projectPath: string,
  browser: string,
  surface: string,
  documentUrl: string,
  tabOptions: SurfaceTabOptions,
): Promise<string | null> {
  const pageUrl = overriddenBrowserPageUrl(surface);
  const parsed = parseFrameObject(await navigateToUrl(projectPath, browser, pageUrl, undefined, { newTab: tabOptions.newTab === true, foreground: tabOptions.foreground === true, reload: tabOptions.reload === true }));
  const targetId = parsed?.value?.target?.targetId;
  if (parsed?.ok !== true || typeof targetId !== "string") return null;

  rememberOpenedSurface(projectPath, browser, surface, targetId);

  const resolved = await resolveCdpPort(projectPath, browser);
  const read = resolved ? await evaluateOnExtensionPage(resolved.port, targetId, "location.href", 3_000) : null;
  const shown = read?.ok && typeof read.value === "string" ? read.value : null;
  const served = shown === null ? null : servesOverride(shown, documentUrl);
  const reach = `Pass ${served === true ? `context: "${surface}" or ` : ""}targetId: "${targetId}" to ${evalReachable(projectPath, browser) ? "extension_eval, " : ""}extension_dom_snapshot, extension_screenshot, extension_element_read or extension_element_act to reach this tab.`;

  patchValue(parsed, { override: { surface, page: pageUrl, served, ...(shown ? { document: shown } : {}), expected: documentUrl } });
  parsed.hint =
    served === true
      ? `Opened ${pageUrl} as a person does, and Chrome serves this extension's ${surface} override there: the tab's document is ${shown}. ${reach}`
      : served === false
        ? `Opened ${pageUrl}, and Chrome does NOT serve this extension's ${surface} override there: the tab's document is ${shown}, not ${documentUrl}. Another extension may override the page, or the built manifest for ${browser} lacks chrome_url_overrides.${surface}. ${reach}`
        : `Opened ${pageUrl}, but the tab's document url could not be read, so whether Chrome serves this extension's ${surface} override there is unknown. ${reach}`;

  return actFrameJson(parsed);
}

/* @invariant A SURFACE OPENED IN A TAB HONORS foreground OR SAYS IT DID NOT
 * (ledger 2141). Only the url route passed foreground on, so a new tab page
 * asked for in front answered "navigated" behind the starting tab, and the
 * window capture that followed showed the wrong page. A popup window the
 * person opened is no tab, so it takes no part in this.
 */
async function openSurfaceAsTab(
  projectPath: string,
  browser: string,
  surface: string,
  tabOptions: SurfaceTabOptions = {},
): Promise<string> {
  const opened = await renderSurfaceAsTab(projectPath, browser, surface, tabOptions);
  if (tabOptions.foreground !== true || isPopupWindowAnswer(parseFrameObject(opened))) return opened;

  return withForegroundRefusal(opened, projectPath, browser);
}

async function renderSurfaceAsTab(
  projectPath: string,
  browser: string,
  surface: string,
  tabOptions: SurfaceTabOptions,
): Promise<string> {
  const doc = surfaceDocument(projectPath, browser, surface);

  if (!doc) {
    return missingSurfaceError(
      projectPath,
      browser,
      surface,
      "so there is no page to render as a tab",
    );
  }

  let url: string;
  let extensionId: string | null;

  if (isChromiumFamily(browser)) {
    extensionId = await resolveExtensionId(projectPath, browser);

    if (!extensionId) {
      const command = schema.name;
      const none = await noSessionBeforeExtensionId(command, projectPath, browser, `so the ${surface} cannot be opened as a tab`);
      if (none) return none;

      return envelope({
        ok: false,
        command,
        status: "no-extension-id",
        error: {
          code: "E_NO_EXTENSION_ID",
          name: "NoExtensionId",
          message:
            "Could not resolve the extension id from the live session's CDP targets.",
        },
        hint: `Confirm the session is ready (extension_wait). ${CDP_PORT_MISSING_HINT}`,
      });
    }

    url = `chrome-extension://${extensionId}/${doc}`;
  } else {
    const base = await resolveBridgeBaseUrl(projectPath, browser);

    if (!base && WEBKIT_FAMILY.has(browser)) {
      return safariNoBaseUrlRefusal(schema.name, doc, `Could not resolve the extension's safari-web-extension:// base URL to open the ${surface} document as a tab.`);
    }

    if (!base) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "no-extension-id",
        error: {
          code: "E_NO_EXTENSION_ID",
          name: "NoExtensionId",
          message:
            "Could not resolve the extension's moz-extension:// base URL: the background eval of runtime.getURL did not answer (an extension CSP that forbids eval refuses it) and the profile's extensions.webextensions.uuids pref had no entry for the add-on id the built manifest declares.",
        },
        hint: "Confirm the session is ready (extension_wait) and was started with allowEval: true (extension_dev); the profile route needs browser_specific_settings.gecko.id in the built manifest and profilePath in the session contract.",
      });
    }

    url = `${base}${doc}`;
    extensionId = base.replace(/^.*:\/\//, "").replace(/\/$/, "");
  }

  if (isChromiumFamily(browser) && (surface === "history" || surface === "bookmarks")) {
    const served = await openOverriddenBrowserPage(projectPath, browser, surface, url, tabOptions);
    if (served) return served;
  }

  const avoidUrls = isChromiumFamily(browser)
    ? PERSISTENT_WINDOW_SURFACES.map((s) => surfaceDocument(projectPath, browser, s))
        .filter((d): d is string => typeof d === "string")
        .map((d) => `chrome-extension://${extensionId}/${d}`)
    : [];
  const raw = await navigateToUrl(projectPath, browser, url, undefined, {
    reuse: "surface",
    avoidUrls,
    newTab: tabOptions.newTab === true,
    foreground: tabOptions.foreground === true,
    reload: tabOptions.reload === true,
    reloadPopupWindow: tabOptions.reload === true,
  });

  try {
    const parsed = JSON.parse(raw);

    if (isPopupWindowAnswer(parsed)) {
      patchValue(parsed, { popupWindow: { surface, document: doc, extensionId } });

      if (parsed.value?.reloaded === true) {
        parsed.hint =
          `Reloaded the toolbar popup the person opened, in place: it is the real popup window, not a tab, and reload: true asked for the reload. ${OPEN_POPUP_READ}`;
      }

      return actFrameJson(parsed);
    }

    if (parsed?.ok) {
      const renderedAsTab: Record<string, unknown> = {
        surface,
        document: doc,
        extensionId,
      };
      patchValue(parsed, { renderedAsTab });
      const target = parsed.value?.target ?? parsed.target;
      if (typeof target?.targetId === "string") renderedTabTargets.add(target.targetId);
      if (isChromiumFamily(browser)) rememberOpenedSurface(projectPath, browser, surface === "action" ? "popup" : surface, target?.targetId);
      if (!isChromiumFamily(browser)) renderedGeckoSurfaces.set(`${path.resolve(projectPath)}::${browser}::${surface}`, url);

      let popupBounds: { width: number; height: number; clamped: boolean } | null =
        null;

      if (
        (surface === "popup" || surface === "action") &&
        typeof target?.targetId === "string"
      ) {
        popupBounds = await applyPopupBounds(
          projectPath,
          browser,
          target.targetId,
        );

        if (popupBounds) renderedAsTab.popupBounds = popupBounds;
      }

      const readerContext = surface === "action" ? "popup" : surface;
      const runIt = evalReachable(projectPath, browser)
        ? `To run code in it, call extension_eval with context: '${readerContext}' (on Chromium this goes over CDP, which the extension page CSP does not govern); ` +
          "do NOT pass this extension-page url as a tab target for script injection, which cannot reach extension pages."
        : EVAL_NEEDS_GRANT;
      const reachIt = `Inspect it with extension_dom_snapshot context: '${readerContext}' (include: ['html']), or extension_inspect with this url. ${runIt}`;
      parsed.hint = OVERRIDE_SURFACES.includes(surface)
        ? `Opened the ${surface} override document by url in a tab. Whether the browser serves it as its ${surface} page was not read: open a new ${surface === "newtab" ? "tab" : `${surface  } view`} in the dev browser to see that. ${ 
          reachIt}`
        : `Rendered the ${surface} document in a real tab, which is how you inspect a surface headlessly. ${ 
          popupBounds
            ? `The window was resized to the popup's content size (${popupBounds.width}x${popupBounds.height}${popupBounds.clamped ? ", clamped to Chrome's 25x25-800x600 popup bounds" : ""}), approximating real popup rendering. This resizes the WHOLE browser window for the session. It is the same document with the same extension APIs, opened without a user gesture (no activeTab grant, and an active-tab query can return this tab itself or another extension's page, such as the dev helper's welcome tab, which it cannot read), and window.close() closes the tab. `
            : "It is the same document with the same extension APIs, but it is NOT hosted in a popup window: no popup sizing, no user gesture (no activeTab grant, and an active-tab query can return this tab itself or another extension's page, such as the dev helper's welcome tab, which it cannot read), and window.close() closes the tab. " 
          }${reachIt}`;

      return actFrameJson(parsed);
    }
  } catch {
  }

  return raw;
}

async function confirmGeckoSurfaceTab(
  projectPath: string,
  browser: string,
  surface: string,
  doc: string,
  parsed: Record<string, any>,
  unconfirmed: (why: string) => string,
): Promise<string> {
  const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 1_000, graceMs: 500 });
  if (!resolved?.port) return unconfirmed(resolved ? rdpPortMissingReason(resolved) : "this session's contract records no debugger (RDP) port, which is how a Firefox tab list is read");

  const wanted = doc.replace(/^\.?\//, "");

  const showsDoc = (tab: RdpTab) => {
    const match = /^moz-extension:\/\/[^/]+\/([^?#]*)/.exec(String(tab.url ?? ""));

    return match !== null && match[1] === wanted;
  };

  const deadline = Date.now() + (surface === "options" ? 3_000 : 0);

  for (;;) {
    let tabs: RdpTab[];

    try {
      tabs = await rdpListTabs(resolved.port);
    } catch (err) {
      return unconfirmed(`the debugger (RDP) port ${resolved.port} did not list tabs: ${err instanceof Error ? err.message : String(err)}`);
    }

    const tab = tabs.find(showsDoc);

    if (tab) {
      patchValue(parsed, {
        confirmed: true,
        surfaceTarget: { url: String(tab.url), ...(tab.title ? { title: String(tab.title) } : {}), transport: "rdp" },
      });

      return actFrameJson(parsed);
    }

    if (Date.now() >= deadline) break;

    await sleep(250);
  }

  return unconfirmed(
    surface === "options"
      ? `no tab showed ${wanted} within 3s on the debugger (RDP) tab list`
      : `no tab shows ${wanted} on the debugger (RDP) tab list, which lists tabs only, so a ${surface} window is not seen there`,
  );
}

async function confirmSurfaceTarget(
  projectPath: string,
  browser: string,
  surface: string,
  raw: string,
): Promise<string> {
  let parsed: any;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }

  if (parsed?.ok === false) return raw;

  const unconfirmed = (why: string): string => {
    patchValue(parsed, { confirmed: false, confirmation: why });
    addWarning(
      parsed,
      `The engine reported the ${surface} as opened, and this server could not confirm a document for it: ${why}. Read it with extension_dom_snapshot context: '${surface}' to be sure.`,
    );

    return actFrameJson(parsed);
  };

  const doc = surfaceDocument(projectPath, browser, surface);

  if (isGeckoFamily(browser)) {
    if (!doc) return unconfirmed("the manifest declares no document for this surface");

    return confirmGeckoSurfaceTab(projectPath, browser, surface, doc, parsed, unconfirmed);
  }

  if (!isChromiumFamily(browser)) {
    return unconfirmed(`confirmation reads the CDP target list, which ${browser} has none of`);
  }

  if (!doc) return unconfirmed("the manifest declares no document for this surface");

  const resolved = await resolveCdpPort(projectPath, browser);
  const extensionId = resolved
    ? await resolveExtensionId(projectPath, browser)
    : null;
  if (!resolved) return unconfirmed("no CDP port is recorded for this session");
  if (!extensionId) return unconfirmed("the extension id could not be resolved from the session");

  const wanted = `chrome-extension://${extensionId}/${doc}`;
  const settled = await pollForTarget(resolved.port, wanted, 3000, undefined, undefined, renderedTabTargets);

  if (targetsUnreadable(settled)) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "surface-unconfirmed",
      error: {
        code: "E_CDP",
        name: "SurfaceUnconfirmed",
        message: `The engine reported the ${surface} as opened, but the session's target list could not be read (${settled.unreadable}), so whether a page target for ${wanted} appeared is unknown.`,
      },
      value: { engineResult: parsed },
      hint: "extension_doctor says whether the browser is still up; if it is, retry or read the targets with extension_dom_snapshot listTargets: true.",
    });
  }

  if (settled) {
    patchValue(parsed, {
      confirmed: true,
      surfaceTarget: { targetId: settled.id, url: settled.url },
    });

    return actFrameJson(parsed);
  }

  return envelope({
    ok: false,
    command: schema.name,
    status: "surface-did-not-open",
    error: {
      code: "E_SURFACE_DID_NOT_OPEN",
      name: "SurfaceDidNotOpen",
      message: `The engine reported the ${surface} as opened, but no page target for ${wanted} appeared within 3s, so nothing is there to inspect.`,
    },
    value: { engineResult: parsed },
    hint: `Retry with asTab: true to render ${doc} in a real tab, which works headed or headless. If you expected a window, check that the session is headed and that the surface is declared in the BUILT manifest.`,
  });
}

export const schema = {
  name: "extension_open",
  description:
    `Open a surface, a url, a toolbar click, or a replayed menu item or shortcut. It launches nothing; extension_dev or extension_start do (by hand: --allow-control). A url reuses a blank or new tab page, else a background tab; answers target.targetId for extension_screenshot. extension_reload reloads, extension_wait waits, extension_stop ends. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      surface: {
        type: "string",
        enum: SURFACES,
        description:
          "Surface to open. On Chromium, popup and action send Chrome's toolbar click to the active tab, which grants activeTab and can bring a headed window forward; where it cannot be sent, the answer says why and opens a copy (granted: false). command replays; devtools is Chromium only.",
      },
      name: {
        type: "string",
        description: "command: the chrome.commands name.",
      },
      menuItemId: {
        type: "string",
        description: "action: replay contextMenus.onClicked for this item instead of the toolbar click (Chromium debug port).",
      },
      panel: {
        type: "string",
        description:
          "devtools: panel title.",
      },
      waitMs: {
        type: "number",
        description:
          "devtools: ms to wait (default 15000).",
      },
      reload: {
        type: "boolean",
        default: false,
        description:
          "devtools: reload the inspected tab; popup or url: reload the toolbar popup the person opened, or a tab foreground: true would only raise.",
      },
      url: {
        type: "string",
        description:
          "Url to open (a path resolves to the extension).",
      },
      foreground: {
        type: "boolean",
        default: false,
        description:
          "Raise the tab (popup or action: the window, before the click); only for a page the person must act on.",
      },
      newTab: {
        type: "boolean",
        default: false,
        description:
          "New tab even if one shows the url or the popup.",
      },
      tab: {
        type: "number",
        description:
          "With url: navigate this chrome.tabs id (not a tab position; from dom_snapshot listTabs: true); with menuItemId, popup or action: the tab the click is for (default active).",
      },
      toolbarClick: {
        type: "boolean",
        description: "popup or action: refuse when the toolbar click cannot be sent or opens no popup, with no fallback. A headed window not in front needs foreground: true.",
      },
      asTab: {
        type: "boolean",
        default: false,
        description:
          "Render the surface in a tab: no click, no activeTab; stays open.",
      },
      close: {
        type: "boolean",
        description: "Close the tab named by tab or targetId instead; only one this server opened or a popup or side panel copy.",
      },
      targetId: {
        type: "string",
        description: "close: the page targetId.",
      },
      grantPermissions: {
        type: "object",
        properties: PERMISSION_SET_PROPERTIES,
        description:
          "Firefox, a call of its own: grant optional permissions the manifest declares, only in a session this server launched on its own profile. No prompt shows and the extension's own handler does not run; permissions.onAdded fires.",
      },
      revokePermissions: {
        type: "object",
        properties: PERMISSION_SET_PROPERTIES,
        description: "Firefox, a call of its own: revoke optional permissions under grantPermissions' limits; permissions.onRemoved fires.",
      },
      observe: OBSERVE_PROPERTY,
      browser: SESSION_BROWSER,
      timeout: CALL_TIMEOUT,
    },
    required: ["projectPath"],
  },
};

/* @invariant A POPUP LEFT AS IT IS SAYS WHEN IT PREDATES THE LAST REBUILD.
 * The person's toolbar popup is never reloaded unasked, so after a source
 * edit it kept the code from before the rebuild and the answer said only
 * "left as it is" (ledger 1583). The popup's own load time
 * (performance.timeOrigin) is compared with ready.json compiledAt; when it
 * loaded earlier, the answer says it runs the code from before that rebuild
 * and names reload: true.
 */
function staleSince(projectPath: string, browser: string, loadedMs: number | null): { loadedAt: string; compiledAt: string } | null {
  if (loadedMs === null) return null;

  const compiledAt = readReadyContract(projectPath, browser)?.compiledAt;
  const compiledMs = typeof compiledAt === "string" ? Date.parse(compiledAt) : Number.NaN;
  if (!Number.isFinite(compiledMs) || loadedMs >= compiledMs) return null;

  return { loadedAt: new Date(loadedMs).toISOString(), compiledAt: compiledAt as string };
}

function popupWindowLeftOpen(
  url: string,
  popup: { id: unknown; url?: unknown; title?: unknown },
  headless: boolean,
  stale: { loadedAt: string; compiledAt: string } | null = null,
): string {
  return envelope({
    ok: true,
    command: schema.name,
    status: "popup-window-open",
    value: {
      navigated: url,
      pageKind: "popup-window",
      reused: true,
      reloaded: false,
      target: { targetId: String(popup.id), title: popup.title, url: String(popup.url ?? "") },
      headless,
      ...(stale ? { predatesRebuild: true } : {}),
    },
    ...(stale
      ? {
          warnings: [
            `The popup loaded at ${stale.loadedAt}, before the last rebuild at ${stale.compiledAt}, so it still runs the code from before that rebuild. Call extension_open again with reload: true to reload it in place with the new code.`,
          ],
        }
      : {}),
    hint:
      `The toolbar popup is already open and shows ${url}, so it was left as it is: not reloaded and not rendered in a tab. ` +
      `${OPEN_POPUP_READ} ` +
      "reload: true reloads this popup window in place; newTab: true renders a second copy in a new tab, which holds no user gesture and no activeTab grant.",
  });
}

export function sessionIsHeadless(projectPath?: string, browser?: string): boolean {
  if (projectPath && browser) {
    const recorded = findSessionInfo(projectPath, browser)?.headless;
    if (typeof recorded === "boolean") return recorded;
  }

  return envIsHeadless(process.env);
}

function withSessionHeadless(raw: string, projectPath: string, browser: string): string {
  const frame = parseFrameObject(raw);
  if (!frame?.ok) return raw;

  patchValue(frame, { headless: sessionIsHeadless(projectPath, browser) });

  return actFrameJson(frame);
}

function headedRelaunch(projectPath: string, browser: string): string {
  const launched = findSessionInfo(projectPath, browser)?.command;
  const launcher = launched === "start" || launched === "preview" ? "extension_start" : "extension_dev";

  return `call ${launcher} again with headless: false and replace: true, which stops this session and opens a browser window the person can see`;
}

/* @invariant AN ACTIVETAB EXTENSION IS NEVER SHOWN WORKING WITHOUT THE
 * PERSON'S CLICK, AND THE ANSWER SAYS SO. The browser grants activeTab only
 * when the person clicks the toolbar button; a popup rendered as a tab, or
 * one chrome.action.openPopup opened, holds no grant, so the popup's
 * chrome.scripting call failed with "Cannot access contents of url" and no
 * answer said this extension's core action could not run without that click
 * (ledger 1535). Every popup or action answer for such an extension, and an
 * eval that failed on a host-gated or window-gated call, says so and names
 * the one honest next step: the person clicks the button. On Chromium the
 * other step is the simulated toolbar click, the default for surface popup
 * and action, which says it is one (ledger 1571); nothing else claims a grant.
 */
export { declaresActiveTab };

export function activeTabWithoutClick(
  projectPath: string,
  browser: string,
  from: "open" | "click-failed" | "eval" | "popup-window",
  access: HostAccess = { covered: false, unless: "" },
): string | null {
  if (!declaresActiveTab(projectPath, browser) || access.covered) return null;

  if (from === "popup-window") {
    return `This extension declares activeTab, and this is the popup window a toolbar click opened, so the browser granted activeTab to the tab that was active at that click if extensions can read that page. ${ACTIVE_TAB_LIFETIME} If a host-gated call (chrome.scripting.executeScript, tabs.captureVisibleTab) fails here, that tab has navigated or closed since the click: ${clickRoute(browser, "ask the person to click the toolbar button again")}.`;
  }

  const person = sessionIsHeadless(projectPath, browser)
    ? `${headedRelaunch(projectPath, browser)}, then ask the person to click the toolbar button`
    : "ask the person to click the extension's toolbar button in the session's window";
  const declares = "This extension declares activeTab, which the browser grants only when the person clicks the extension's toolbar button";

  if (from === "open" || from === "click-failed") {
    const route = from === "click-failed" ? person : clickRoute(browser, person);

    return `${declares}. This popup was opened without that click. ${earlierGrantWords(projectPath, browser, access.unless)} When one fails here (chrome.scripting.executeScript, tabs.captureVisibleTab), ${route}.`;
  }

  return `${declares}, so host-gated calls on the page (chrome.scripting.executeScript, tabs.captureVisibleTab, a tab's url and title) fail until that click${access.unless ? " on hosts the manifest's host permissions do not cover" : ""}. ${ACTIVE_TAB_LIFETIME} To show it working, ${clickRoute(browser, person)}.`;
}

/* @invariant A POPUP REFUSED BECAUSE ANOTHER PANEL IS OPEN SAYS SO. Firefox's
 * openPopup answers "cannot be called while another panel is open" when a
 * popup or panel already shows in that window, and the answer passed that
 * through as a generic failure (ledger 1539). It is read as its own cause:
 * the popup document is rendered in a tab, the warning names the open panel,
 * and nothing is retried, since asking again changes nothing until that
 * panel closes. */
const PANEL_ALREADY_OPEN = /while another panel is open|another (popup|panel) is (already )?open/i;

function panelOpenCause(browser: string): string {
  return `${isGeckoFamily(browser) ? "Firefox" : "The browser"} shows one popup or panel per window, and another popup or panel was already open in the session's window`;
}

const PANEL_OPEN_ROUTE = "For the real popup, close the open popup or panel (or ask the person to) and call again, or ask the person to click the extension's toolbar button.";

const NO_FOCUSED_WINDOW = /could not find an active browser window|inactive window/i;

const FOCUS_GECKO_WINDOW = `(async () => { const api = globalThis.browser || globalThis.chrome; if (!api || !api.windows || typeof api.windows.update !== "function") return { reason: "no windows API in the background" }; let win = null; try { win = await api.windows.getLastFocused({ windowTypes: ["normal"] }); } catch (e) { win = null; } if (!win) { const all = await api.windows.getAll({ windowTypes: ["normal"] }); win = all[0] || null; } if (!win) return { reason: "the browser has no normal window" }; await api.windows.update(win.id, { focused: true }); return { windowId: win.id }; })()`;

/* @invariant A HEADED FIREFOX POPUP REFUSED FOR AN INACTIVE WINDOW IS
 * OPENED AFTER FOCUSING THE SESSION'S WINDOW, ONCE.
 * browserAction.openPopup answers "Cannot show popup for an inactive window"
 * while another app holds the focus, and the answer blamed a missing headed
 * window in a headed session (ledger 1539). Firefox has no debug port to
 * reach the background through, so the focus rides a background eval of
 * windows.update through the engine; when that cannot run, or the browser
 * refuses again, the answer says the person's click on the toolbar button
 * is the one route to the real popup.
 */
async function focusGeckoSessionWindow(projectPath: string, browser: string, timeout?: number): Promise<{ focused: true; windowId: number } | { focused: false; reason: string }> {
  const raw = await runActVerb(
    ["eval", FOCUS_GECKO_WINDOW, projectPath, "--context", "background", "--browser", browser, ...(timeout != null ? ["--timeout", String(timeout)] : [])],
    projectPath,
    timeout,
    schema.name,
  );
  const frame = parseFrameObject(raw);
  const value = frame?.ok === true ? (frame.value as { windowId?: unknown; reason?: unknown } | null) : null;

  if (value && typeof value.windowId === "number") return { focused: true, windowId: value.windowId };

  if (frame?.ok === true) return { focused: false, reason: String(value?.reason ?? "the background answered no window") };

  return { focused: false, reason: `the background eval that focuses it failed (${String(frame?.error?.message ?? "no answer")})` };
}

/* @invariant A HEADED SESSION IS NEVER TOLD TO GO HEADED. On 2026-10-21 a
 * headed dev session opened an options page declared open_in_tab: false, no
 * page target for it appeared, and the fallback blamed a headless browser and
 * told the agent to relaunch headed, which it already was. Chrome hosts such
 * an options page inside chrome://extensions, a guest view the target list
 * does not show, and a popup closes when focus moves; the warning says which
 * of those happened and never prescribes the relaunch to a session that is
 * already headed.
 */
function headedFallbackWarning(surface: string, extensionId: string | null): string {
  const rendered = `so the ${surface} document was rendered in a tab instead (the same document and APIs)`;

  if (surface === "options") {
    return `The engine reported the options as opened, but no document for it appeared within 3s. This session is headed: with options_ui.open_in_tab false Chrome hosts the options page inside chrome://extensions${extensionId ? ` (chrome://extensions/?options=${extensionId})` : ""}, a view this server cannot list, ${rendered}; the embedded dialog may be open on screen as well.`;
  }

  return `The engine reported the ${surface} as opened, but no document for it appeared within 3s. This session is headed, so the ${surface} window may have opened and closed before this server looked (a popup closes when focus moves), ${rendered}.`;
}

function withForegroundRefusal(raw: string, projectPath: string, browser: string, tab?: number): string {
  const frame = parseFrameObject(raw);
  if (!frame?.ok || (frame.value && typeof frame.value === "object" && "foreground" in frame.value)) return raw;

  const openedActive = !isChromiumFamily(browser) && tab == null && frame.value?.tab?.active === true;
  const foreground: Foreground = openedActive
    ? {
        requested: true,
        activated: true,
        windowRaised: false,
        reason: isGeckoFamily(browser)
          ? "the engine's answer named no tab id, so the window could not be focused through the extension's windows.update"
          : `raising the window rides the Chromium debug port, and this session runs ${browser}`,
      }
    : foregroundUnsupported(
    isGeckoFamily(browser)
      ? "the engine's answer named no tab id to bring forward through the extension's tabs.update"
      : !isChromiumFamily(browser)
      ? `foreground rides the Chromium debug port, and this session runs ${browser}`
      : tab != null
        ? "a page navigated in place by `tab` has no debug-port target in the answer to bring forward"
        : "the page was opened without a debug-port target to bring forward",
  );

  patchValue(frame, { foreground });
  addWarning(frame, foregroundSentence(foreground, sessionIsHeadless(projectPath, browser)));

  return actFrameJson(frame);
}

export async function resolveExtensionDocumentUrl(
  projectPath: string,
  browser: string,
  relative: string,
): Promise<string | { refusal: string }> {
  const doc = relative.replace(/^\.?\//, "");

  if (isChromiumFamily(browser)) {
    const extensionId = await resolveExtensionId(projectPath, browser);
    if (extensionId) return `chrome-extension://${extensionId}/${doc}`;

    const none = await noSessionBeforeExtensionId(schema.name, projectPath, browser, `so "${relative}" cannot be opened`);
    if (none) return { refusal: none };

    return {
      refusal: envelope({
        ok: false,
        command: schema.name,
        status: "no-extension-id",
        error: {
          code: "E_NO_EXTENSION_ID",
          name: "NoExtensionId",
          message: `"${relative}" has no scheme, so it was read as a document inside the extension, but the extension id could not be resolved from the live session's CDP targets.`,
        },
        hint: `Confirm the session is ready (extension_wait), or pass the full chrome-extension://<id>/${doc} url. ${CDP_PORT_MISSING_HINT}`,
      }),
    };
  }

  const base = await resolveBridgeBaseUrl(projectPath, browser);
  if (base) return `${base}${doc}`;

  if (WEBKIT_FAMILY.has(browser)) {
    return { refusal: safariNoBaseUrlRefusal(schema.name, doc, `"${relative}" has no scheme, so it was read as a document inside the extension, but the extension's safari-web-extension:// base could not be resolved from the live session.`) };
  }

  return {
    refusal: envelope({
      ok: false,
      command: schema.name,
      status: "no-extension-id",
      error: {
        code: "E_NO_EXTENSION_ID",
        name: "NoExtensionId",
        message: `"${relative}" has no scheme, so it was read as a document inside the extension, but the extension's moz-extension:// base could not be resolved from the live session.`,
      },
      hint: `Pass the full moz-extension://<uuid>/${doc} url (extension_dom_snapshot with listTabs: true shows the moz-extension:// urls of open tabs; extension_installed_read reports the add-on id, not the uuid), or start the session with allowEval: true so the base can be read from the background.`,
    }),
  };
}

function isTabId(tab: unknown): tab is number {
  return typeof tab === "number" && Number.isInteger(tab) && tab > 0;
}

function tabIdRefusal(tab: unknown): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "bad-request",
    error: {
      code: "E_BAD_REQUEST",
      name: "BadRequest",
      message: `\`tab\` expects a chrome.tabs id (a positive integer), got: ${JSON.stringify(tab)}. Nothing was opened.`,
    },
    hint: TAB_ID_HINT,
  });
}

type OpenArgs = ActArgs & {
  surface?: string;
  name?: string;
  menuItemId?: string;
  panel?: string;
  waitMs?: number;
  reload?: boolean;
  url?: string;
  asTab?: boolean;
  foreground?: boolean;
  newTab?: boolean;
  toolbarClick?: boolean;
  observe?: boolean | string;
  close?: boolean;
  targetId?: string;
  grantPermissions?: unknown;
  revokePermissions?: unknown;
};

function observedSurface(surface: string | undefined): string | undefined {
  if (surface === "action" || surface === "command") return "popup";

  return surface && SURFACE_CONTEXTS.includes(surface) ? surface : undefined;
}

/* @invariant OBSERVE AFTER A TOOLBAR CLICK READS ONLY THE REAL POPUP. When
 * the click opened none, observe read the popup copy an earlier screenshot
 * had left in a tab and answered its text as the popup's beside target: null
 * (ledger 1650). A click that opened no popup answers observation: null and
 * says so; no copy is read in its place.
 */
async function observeOpened(raw: string, args: OpenArgs, browser: string): Promise<string> {
  const frame = parseFrameObject(raw);
  if (!frame || frame.ok !== true) return raw;

  const value = frame.value && typeof frame.value === "object" ? (frame.value as Record<string, any>) : {};

  /* @invariant OBSERVE ON A DEVTOOLS OPEN READS THE PANEL (ledger 1767). It
   * read the inspected page named by url and answered about 20 KB of its
   * links as the observation. The panel's own frame target is read, and with
   * no panel target the observation is null, never the page. */
  if (args.surface === "devtools") {
    const panelTargetId = typeof value.panel?.targetId === "string" ? value.panel.targetId : undefined;

    if (!panelTargetId) {
      patchValue(frame, { observation: null });
      addWarning(frame, "observation is null: the panel's own document target was not found, so there was nothing to observe. The inspected page is never read in the panel's place.");

      return actFrameJson(frame);
    }

    await observeAfterAct(frame, observeAsked(args.observe), { projectPath: args.projectPath, browser, targetId: panelTargetId, timeout: args.timeout }, { surfaceDocument, resolveExtensionId });

    return actFrameJson(frame);
  }

  const landed = value.surfaceTarget ?? value.target ?? null;
  const targetId = isChromiumFamily(browser) && typeof landed?.targetId === "string" ? landed.targetId : undefined;
  const url = typeof landed?.url === "string" ? landed.url : args.url;
  const context = value.triggered === "sidePanel" ? "side-panel" : observedSurface(args.surface);

  if (value.gesture === SIMULATED_CLICK && value.target === null) {
    patchValue(frame, { observation: null });
    addWarning(frame, "observation is null: the click opened no real popup, so there was nothing to observe. A copy of the popup in a tab is never read in its place.");

    return actFrameJson(frame);
  }

  await observeAfterAct(
    frame,
    observeAsked(args.observe),
    {
      projectPath: args.projectPath,
      browser,
      targetId,
      context: targetId || url ? undefined : context,
      url: targetId ? undefined : url,
      timeout: args.timeout,
    },
    { surfaceDocument, resolveExtensionId },
  );

  const panel = value.gesture === SIMULATED_CLICK && value.triggered === "sidePanel";
  const closed = value.gesture === SIMULATED_CLICK && !panel && targetId && frame.value?.observation === null;
  if (closed) addWarning(frame, `The popup closed before it could be observed. ${POPUP_CLOSES}`);

  if (targetId && !closed && value.drawn !== false && (panel || value.pageKind === "popup-window")) await screenshotWhileOpen(frame, args, browser, targetId, panel);

  return actFrameJson(frame);
}

/* @invariant A REAL POPUP IS READ IN THE CALL THAT OPENED IT. A toolbar
 * popup closes when Chrome loses focus or the extension reloads, so the hint
 * that sent the agent to a later extension_screenshot with its targetId met
 * E_TARGET_NOT_FOUND six seconds later (ledger 1648). With observe, the open
 * that lands on the real popup, or on the side panel a click opened, also
 * takes its screenshot the way extension_screenshot does, in value.screenshot,
 * and the hint says what is already in the answer and how to read it again.
 * A capture that fails is a warning; the open still answers.
 */
async function screenshotWhileOpen(frame: Record<string, any>, args: OpenArgs, browser: string, targetId: string, panel: boolean): Promise<void> {
  const name = panel ? "side panel" : "popup";
  const capture = surfaceCapture();
  let shot: Record<string, any> | null;

  try {
    shot = capture
      ? parseFrameObject(await capture({ projectPath: args.projectPath, browser, targetId, context: panel ? "side-panel" : "popup", timeout: args.timeout }))
      : { ok: false, error: { message: "this server has no screenshot capture loaded" } };
  } catch (err) {
    shot = { ok: false, error: { message: err instanceof Error ? err.message : String(err) } };
  }

  if (shot?.ok !== true || !shot.value || typeof shot.value.path !== "string") {
    addWarning(frame, `The screenshot of the ${name} could not be taken, so this answer has none: ${String(shot?.error?.message ?? "the capture answered nothing readable")}`);

    return;
  }

  const { path: file, width, height, devicePixelRatio, bytes, inline, tooLargeToInline } = shot.value;
  patchValue(frame, { screenshot: { path: file, width, height, ...(devicePixelRatio ? { devicePixelRatio } : {}), bytes, inline, ...(tooLargeToInline ? { tooLargeToInline } : {}) } });

  for (const warning of Array.isArray(shot.warnings) ? shot.warnings : []) addWarning(frame, warning);

  const observed = frame.value?.observation ? "text (value.observation) and a screenshot" : "screenshot";
  const has = `The ${name}'s ${observed} (value.screenshot, saved at ${file}${inline ? " and attached as an image" : ""}) ${observed === "screenshot" ? "is" : "are"} already in this answer.`;
  const hint = String(frame.hint ?? "");

  if (panel) {
    frame.hint = `${has} ${hint} A side panel stays open when Chrome loses focus, so that targetId keeps working until the panel closes or the extension reloads.`.trim();
  } else if (hint.includes(CLICKED_POPUP_HINT)) {
    frame.hint = hint.replace(CLICKED_POPUP_HINT, `${has} ${REAL_POPUP_CLOSES} To read it again, call ${CLICK_AND_OBSERVE}.`);
  } else if (hint.includes(OPEN_POPUP_READ)) {
    frame.hint = hint.replace(OPEN_POPUP_READ, `${has} ${REAL_POPUP_CLOSES} To read it again, call extension_open with observe: true.`);
  } else {
    frame.hint = `${has} ${REAL_POPUP_CLOSES}${hint ? ` ${hint}` : ""}`;
  }
}

export async function handler(args: OpenArgs): Promise<string> {
  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  if (args.grantPermissions !== undefined || args.revokePermissions !== undefined) return changePermissions(args);

  if (args.close === true) return closeOpenedTab(args);

  const opened = withPopupPermissionLimit(await withActiveTabNote(await openOnce(args), args), args);
  const raw = args.surface === "command" ? await withSplitWorkerWarning(opened, args.projectPath, resolveSessionBrowser(args.projectPath, args.browser).browser) : opened;

  return observeAsked(args.observe).on ? observeOpened(raw, args, resolveSessionBrowser(args.projectPath, args.browser).browser) : raw;
}

function changePermissions(args: OpenArgs): Promise<string> | string {
  const both = args.grantPermissions !== undefined && args.revokePermissions !== undefined;
  const other = (["surface", "url", "menuItemId", "close", "toolbarClick"] as const).filter((key) => args[key] !== undefined && args[key] !== false);

  if (both || other.length > 0) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        name: "BadRequest",
        message: `${both ? "grantPermissions and revokePermissions were both passed" : `grantPermissions and revokePermissions are each a call of their own, and this one also passed ${other.join(", ")}`}. Nothing was changed and nothing was opened.`,
      },
      hint: "Call extension_open once with grantPermissions or revokePermissions alone, then again for the surface or url.",
    });
  }

  const change = args.grantPermissions !== undefined ? "grant" : "revoke";

  return changeGeckoPermissions(schema.name, args.projectPath, resolveSessionBrowser(args.projectPath, args.browser).browser, change, change === "grant" ? args.grantPermissions : args.revokePermissions, args.timeout);
}

async function closeOpenedTab(args: OpenArgs): Promise<string> {
  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const extensionId = isChromiumFamily(browser) ? await resolveExtensionId(args.projectPath, browser).catch(() => null) : null;
  const copyUrls = extensionId
    ? ["popup", "side-panel"].map((surface) => surfaceDocument(args.projectPath, browser, surface)).filter((doc): doc is string => typeof doc === "string").map((doc) => `chrome-extension://${extensionId}/${doc}`)
    : [];
  const raw = await closeTab({
    projectPath: args.projectPath,
    browser,
    tab: args.tab,
    targetId: args.targetId,
    openedHere: (id) => renderedTabTargets.has(id) || openedTabTargets.has(id),
    copyUrls,
  });
  const closed = parseFrameObject(raw)?.value?.closed?.targetId;

  if (typeof closed === "string") {
    renderedTabTargets.delete(closed);
    openedTabTargets.delete(closed);
  }

  return raw;
}

const EXTENSION_SCHEME = /^(chrome|moz|safari-web)-extension:\/\//i;

/* @invariant ONE POPUP PERMISSION LIMIT PER FIREFOX POPUP ANSWER (ledger 1844).
 * The engine's popup open, its could-not-confirm answer and the tab copy
 * all end here, so the 1840 sentence is added once where the answer is
 * finished, and never when the answer already carries it. */
function withPopupPermissionLimit(raw: string, args: OpenArgs): string {
  if ((args.surface !== "popup" && args.surface !== "action") || args.url || args.menuItemId) return raw;

  const frame = parseFrameObject(raw);
  if (frame?.ok !== true) return raw;

  const limit = popupPermissionLimit(args.projectPath, resolveSessionBrowser(args.projectPath, args.browser).browser);
  if (!limit) return raw;
  if ([...(Array.isArray(frame.warnings) ? frame.warnings : []), frame.hint].some((text) => typeof text === "string" && text.includes(limit))) return raw;

  addWarning(frame, limit);

  return actFrameJson(frame);
}

async function withActiveTabNote(raw: string, args: OpenArgs): Promise<string> {
  const frame = parseFrameObject(raw);
  if (frame?.ok !== true) return raw;

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const popupWindow = isPopupWindowAnswer(frame);
  if (popupWindow || frame.value?.gesture === SIMULATED_CLICK) recordToolbarClick(args.projectPath, browser);
  if (frame.value?.gesture === SIMULATED_CLICK) return raw;

  const landed = String(frame.value?.target?.url ?? frame.value?.navigated ?? "");

  if (args.surface !== "popup" && args.surface !== "action") {
    if (!args.url || popupWindow || frame.value?.reused !== true || EXTENSION_SCHEME.test(landed) || !declaresActiveTab(args.projectPath, browser)) return raw;
    if (typeof frame.value?.replaced === "string" && isBlankTab(frame.value.replaced)) return raw;
    if (hostAccess(args.projectPath, browser, landed).covered) return raw;

    addWarning(
      frame,
      `This extension declares activeTab, and this call navigated a tab that was already open (target ${String(frame.value?.target?.targetId ?? "unknown")}), which ends any activeTab grant that tab held. ${ACTIVE_TAB_LIFETIME} To use the grant on this page, ${clickRoute(browser, "ask the person to click the extension's toolbar button on it")}.`,
    );

    return actFrameJson(frame);
  }

  if (!declaresActiveTab(args.projectPath, browser)) return raw;

  const note = activeTabWithoutClick(args.projectPath, browser, popupWindow ? "popup-window" : frame.value?.granted === false ? "click-failed" : "open", await activePageAccess(args.projectPath, browser));
  if (!note) return raw;

  addWarning(frame, note);

  return actFrameJson(frame);
}

async function openOnce(args: OpenArgs): Promise<string> {
  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);

  if (args.surface === "devtools") {
    return openDevToolsSurface(args, browser);
  }

  if (args.toolbarClick === true && (args.surface === "popup" || args.surface === "action")) {
    if (args.tab !== undefined && !isTabId(args.tab)) return tabIdRefusal(args.tab);

    return simulateToolbarClick(args.projectPath, browser, await resolveExtensionId(args.projectPath, browser).catch(() => null), args.tab, true, args.foreground === true);
  }

  if (typeof args.menuItemId === "string" && args.menuItemId.length > 0) {
    if (args.surface !== "action") return menuItemNeedsAction(args.surface);

    return replayMenuItem({ projectPath: args.projectPath, menuItemId: args.menuItemId, tab: args.tab, timeout: args.timeout }, browser);
  }

  if (args.url) {
    if (args.tab !== undefined && !isTabId(args.tab)) return tabIdRefusal(args.tab);

    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(args.url)
      ? args.url
      : await resolveExtensionDocumentUrl(args.projectPath, browser, args.url);
    if (typeof absolute !== "string") return absolute.refusal;

    const opened = await navigateToUrl(args.projectPath, browser, absolute, args.timeout, {
      tab: args.tab,
      foreground: args.foreground === true,
      newTab: args.newTab === true,
      reloadPopupWindow: args.reload === true,
      reload: args.reload === true,
    });

    return args.foreground === true ? withForegroundRefusal(opened, args.projectPath, browser, args.tab) : opened;
  }

  const AS_TAB_SURFACES = ["popup", "options", "side-panel", ...OVERRIDE_SURFACES];

  if (args.surface && OVERRIDE_SURFACES.includes(args.surface)) {
    return openSurfaceAsTab(args.projectPath, browser, args.surface, { newTab: args.newTab === true, reload: args.reload === true, foreground: args.foreground === true });
  }

  if ((args.asTab || args.newTab === true) && args.surface && AS_TAB_SURFACES.includes(args.surface)) {
    return openSurfaceAsTab(args.projectPath, browser, args.surface, { newTab: args.newTab === true, reload: args.reload === true, foreground: args.foreground === true });
  }

  if (!args.surface) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        name: "BadRequest",
        message:
          "Pass `surface` (popup/options/side-panel/action/command) to open a surface, or `url` to navigate a tab.",
      },
    });
  }

  if (args.surface === "command") {
    const declared = declaredCommands(args.projectPath, browser);

    if (declared && args.name && !declared.includes(args.name)) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "unknown-command",
        error: {
          code: "E_UNKNOWN_COMMAND",
          name: "UnknownCommand",
          message: `"${args.name}" is not declared in the manifest's \`commands\`, so triggering it can only ever be a no-op.`,
        },
        value: { declaredCommands: declared },
        hint: declared.length
          ? `Declared commands are: ${declared.join(", ")}. Check for a typo, or add "${args.name}" to the manifest.`
          : "This manifest declares no commands at all. Add a `commands` block, rebuild, then retry.",
      });
    }
  }

  if (["popup", "options", "side-panel"].includes(args.surface)) {
    const declared = declaredSurfaces(args.projectPath, browser);

    if (declared && !declared.includes(args.surface)) {
      return missingSurfaceError(
        args.projectPath,
        browser,
        args.surface,
        args.surface === "popup"
          ? "so there is no popup to open"
          : args.surface === "options"
            ? "so there is no options page to open"
            : "so there is no sidebar panel to open",
      );
    }
  }

  const clicksToolbar = isChromiumFamily(browser) && (args.surface === "popup" || args.surface === "action");

  if (clicksToolbar && args.tab !== undefined && !isTabId(args.tab)) return tabIdRefusal(args.tab);

  if (
    ["options", "side-panel"].includes(args.surface) &&
    !(args.surface === "side-panel" && isGeckoFamily(browser)) &&
    !sessionIsHeadless(args.projectPath, browser) &&
    (await browserRunsHeadless(args.projectPath, browser))
  ) {
    const asTab = await openSurfaceAsTab(args.projectPath, browser, args.surface, { reload: args.reload === true, foreground: args.foreground === true });

    try {
      const parsedTab = JSON.parse(asTab);
      if (parsedTab?.status === "no-surface" || parsedTab?.status === "no-manifest" || isPopupWindowAnswer(parsedTab)) return asTab;

      if (parsedTab?.ok) {
        addWarning(
          parsedTab,
          `The dev browser reports itself headless, and a headless browser never shows an options or sidebar window, so the ${args.surface} was rendered as a tab instead (the same document and APIs). For the real window, ${headedRelaunch(args.projectPath, browser)}.`,
        );

        return actFrameJson(parsedTab);
      }
    } catch {
    }
  }

  const geckoSidebarAction = args.surface === "action" && isGeckoFamily(browser) && declaresSidebarAction(args.projectPath, browser);
  const toolbarButton = geckoSidebarAction ? declaredToolbarButton(args.projectPath, browser) : null;
  let clickFailure: string | null = null;

  if (toolbarButton && !toolbarButton.popup) {
    const clicked = await clickToolbarWithUserInput(schema.name, args.projectPath, browser, toolbarButton, args.timeout);
    if ("answer" in clicked) return clicked.answer;

    clickFailure = clicked.failed;
  }

  const cli = ["open", ENGINE_SURFACE_NAMES[args.surface] ?? args.surface, args.projectPath];
  if (args.surface === "command" && args.name) cli.push("--name", args.name);

  cli.push("--browser", browser);
  if (args.timeout != null) cli.push("--timeout", String(args.timeout));

  const { surface } = args;
  const engineOpen = async (): Promise<string> => inToolSurfaceWords(await runActVerb(cli, args.projectPath, args.timeout, schema.name), surface);

  if (clicksToolbar) return openByClick(args, browser, engineOpen);

  let raw = await engineOpen();

  let refusal = readWindowRefusal(raw, args.surface, browser);
  let focusNote: string | null = null;
  let focusFailure: string | null = null;

  if (
    refusal?.kind === "no-window" &&
    (args.surface === "popup" || args.surface === "action") &&
    isGeckoFamily(browser) &&
    NO_FOCUSED_WINDOW.test(String(refusal.frame.error?.message ?? "")) &&
    !sessionIsHeadless(args.projectPath, browser)
  ) {
    const focused = await focusGeckoSessionWindow(args.projectPath, browser, args.timeout);
    const name = "Firefox";
    const click = " For the real popup, ask the person to click the extension's toolbar button in the session's window.";

    if (focused.focused) {
      const again = await engineOpen();
      const still = readWindowRefusal(again, args.surface, browser);

      if (still?.kind === "panel-open") {
        focusFailure = `${name} refused the popup at first because no browser window had the focus; this server focused the session's window (window ${focused.windowId}) and asked once more, and that ask was refused because another popup or panel is open there, so it was not retried.`;
        refusal = still;
      } else if (still) {
        focusFailure = `${name} refused the popup because no browser window had the focus, and it refused again after this server focused the session's window (window ${focused.windowId}).${click}`;
        refusal = still;
      } else {
        raw = again;
        refusal = null;
        focusNote =
          parseFrameObject(again)?.ok === true
            ? `${name} refused the popup at first because no browser window had the focus (another app was in front), so this server focused the session's window (window ${focused.windowId}) through the extension's background and opened the popup again; that window is now in front of the person's other apps.`
            : `${name} refused the popup at first because no browser window had the focus, so this server focused the session's window (window ${focused.windowId}) through the extension's background and asked again; this is the browser's answer to that second ask.${click}`;
      }
    } else {
      focusFailure = `${name} refused the popup because no browser window had the focus, and this server could not focus the session's window to try again: ${focused.reason}.${click}`;
    }
  }

  const noted = (text: string): string => {
    if (!focusNote) return text;

    const frame = parseFrameObject(text);
    if (!frame) return text;

    addWarning(frame, focusNote);

    return actFrameJson(frame);
  };

  if (refusal) {
    if (
      args.surface === "side-panel" &&
      isChromiumFamily(browser) &&
      refusal.kind === "gesture" &&
      !sessionIsHeadless(args.projectPath, browser) &&
      !(await browserRunsHeadless(args.projectPath, browser))
    ) {
      return openSidebarThroughGesture(args.projectPath, browser, refusal.frame);
    }

    if (args.surface === "side-panel" && isGeckoFamily(browser)) {
      return openGeckoSidebar(args.projectPath, browser, refusal.frame, args.timeout);
    }

    if (args.surface === "action" && isGeckoFamily(browser)) {
      const button = declaredToolbarButton(args.projectPath, browser);

      if (button && !button.popup) {
        return clickGeckoToolbarButton(
          schema.name,
          args.projectPath,
          browser,
          button,
          refusal.frame,
          declaredSurfaces(args.projectPath, browser) ?? [],
          args.timeout,
          clickFailure,
        );
      }
    }

    const fallback = await openSurfaceAsTab(args.projectPath, browser, args.surface, { reload: args.reload === true, foreground: args.foreground === true });
    const parsedFallback = parseFrameObject(fallback);

    if (parsedFallback?.status === "no-surface" || parsedFallback?.status === "no-manifest") return fallback;
    if (isPopupWindowAnswer(parsedFallback)) return noted(fallback);

    if (parsedFallback?.ok) {
      if (focusFailure) addWarning(parsedFallback, focusFailure);

      addWarning(parsedFallback, windowRefusalWarning(refusal, args.surface, browser, args.projectPath));

      return actFrameJson(parsedFallback);
    }

    if (focusFailure) addWarning(refusal.frame, focusFailure);

    addWarning(
      refusal.frame,
      `The browser refused the ${args.surface} window and the tab route failed too: ${String(parsedFallback?.error?.message ?? "no answer")}${typeof parsedFallback?.hint === "string" ? ` ${parsedFallback.hint}` : ""}`,
    );

    if (refusal.kind === "panel-open") {
      refusal.frame.hint = `${panelOpenCause(browser)}. ${PANEL_OPEN_ROUTE}`;
    } else if (focusFailure) {
      refusal.frame.hint = `The session's window is headed but did not hold the focus, and the browser opens the popup only in the focused window. Ask the person to click the extension's toolbar button in the session's window, or retry with asTab: true to render the popup document in a tab.`;
    }

    if (!refusal.frame.hint) {
      refusal.frame.hint =
        refusal.kind === "gesture"
          ? "This surface can only open from a real user gesture, which automation cannot produce. Retry with asTab: true to render the surface document in a tab instead."
          : `The dev browser has no window for this surface. Retry with asTab: true to render the surface document in a tab, or for the real window, ${headedRelaunch(args.projectPath, browser)}.`;
    }

    return actFrameJson(refusal.frame);
  }

  const alreadyOpen = isGeckoFamily(browser) && (args.surface === "popup" || args.surface === "action") ? geckoPopupAlreadyOpen(raw, args.projectPath, browser) : null;
  if (alreadyOpen) return noted(alreadyOpen);

  if (isGeckoFamily(browser) && (args.surface === "popup" || (args.surface === "action" && parseFrameObject(raw)?.value?.triggered === "popup"))) {
    return noted(await confirmGeckoToolbarPopup(raw, args.projectPath, browser, args.timeout));
  }

  if (args.surface === "action" && isGeckoFamily(browser)) return noteReplayWithoutGesture(raw, geckoSidebarAction, clickFailure);

  if (!AS_TAB_SURFACES.includes(args.surface)) return noted(raw);

  const confirmed = await confirmSurfaceTarget(args.projectPath, browser, args.surface, raw);
  const parsedConfirmed = parseFrameObject(confirmed);
  if (parsedConfirmed?.status !== "surface-did-not-open") return noted(confirmed);

  const fallback = await openSurfaceAsTab(args.projectPath, browser, args.surface, { reload: args.reload === true, foreground: args.foreground === true });
  const parsedFallback = parseFrameObject(fallback);

  if (isPopupWindowAnswer(parsedFallback)) return noted(fallback);

  if (parsedFallback?.ok) {
    const headed =
      !sessionIsHeadless(args.projectPath, browser) &&
      !(await browserRunsHeadless(args.projectPath, browser));
    const extensionId = headed ? await resolveExtensionId(args.projectPath, browser).catch(() => null) : null;

    addWarning(
      parsedFallback,
      headed
        ? headedFallbackWarning(args.surface, extensionId)
        : `The engine reported the ${args.surface} as opened, but no document for it appeared within 3s (a headless browser never shows an options or popup window), so the ${args.surface} document was rendered in a tab instead (the same document and APIs). For the real window, ${headedRelaunch(args.projectPath, browser)}.`,
    );

    patchValue(parsedFallback, { engineResult: parsedConfirmed.value?.engineResult ?? null });

    return noted(actFrameJson(parsedFallback));
  }

  return noted(confirmed);
}

/* @invariant ALREADY OPEN NAMES THE TOOLBAR POPUP (ledger 1845). The
 * engine answers alreadyOpen: true only when Firefox refused its openPopup
 * because a panel shows and the extension's background counts a popup view
 * of its own, which a tab copy of the popup document is not. The answer says
 * so, that no click was sent and nothing reopened, and confirms it from that
 * count, never from a tab at the popup's url. */
function geckoPopupAlreadyOpen(raw: string, projectPath: string, browser: string): string | null {
  const frame = parseFrameObject(raw);
  if (frame?.ok !== true || frame.value?.alreadyOpen !== true) return null;

  const doc = surfaceDocument(projectPath, browser, "popup") ?? "the popup's document";
  const hint = typeof frame.hint === "string" && frame.hint ? ` ${frame.hint}` : "";

  patchValue(frame, {
    confirmed: true,
    confirmation: "Firefox refused openPopup because a panel shows, and the extension's background counts a toolbar popup of its own open",
  });

  frame.hint = `alreadyOpen is the toolbar popup, not a tab copy of ${doc}; no target id is known for it. No click was sent and nothing was reopened. Read it with extension_dom_snapshot context: 'popup'.${hint}`;

  return actFrameJson(frame);
}

async function confirmGeckoToolbarPopup(raw: string, projectPath: string, browser: string, timeout?: number): Promise<string> {
  const frame = parseFrameObject(raw);
  if (frame?.ok !== true) return raw;

  const read = await geckoPopupViewCount(projectPath, browser, timeout);

  const unconfirmed = (why: string, next: string): string => {
    patchValue(frame, { confirmed: false, confirmation: why });
    addWarning(frame, `The engine reported the popup as opened, and this server could not confirm a document for it: ${why}. ${next}`);

    return actFrameJson(frame);
  };

  if ("unread" in read) {
    return unconfirmed(
      `Firefox's count of this extension's popup views could not be read (${read.unread}), and the debugger (RDP) tab list shows tabs, never a toolbar popup panel`,
      "Read it with extension_dom_snapshot context: 'popup' to be sure.",
    );
  }

  if (read.count === 0) {
    return unconfirmed(
      `Firefox counted no popup view of this extension within ${POPUP_VIEW_WAIT_MS / 1000}s, so the toolbar popup did not show or closed when the focus moved; a tab copy of the popup document is not a popup view`,
      "extension_dom_snapshot context: 'popup' reads it if it shows; for the popup a click opens, ask the person to click the extension's toolbar button.",
    );
  }

  patchValue(frame, {
    confirmed: true,
    confirmation: `Firefox counts ${read.count} popup view${read.count === 1 ? "" : "s"} of this extension open (the views extension.getViews({type: 'popup'}) lists, which a tab copy of the popup document is not)`,
  });

  return actFrameJson(frame);
}

async function engineOpenClicks(projectPath: string): Promise<boolean> {
  const { version } = await resolvedEngineFacts(projectPath).catch(() => ({ version: null }));

  return version !== null && (compareVersions(version, ENGINE_4_4_4) ?? -1) >= 0;
}

/* @invariant THE TOOLBAR CLICK IS THE DEFAULT, AND ITS ABSENCE IS NEVER
 * SILENT. On Chromium, surface "popup" and "action" send Chrome's own toolbar
 * click, as the engine's open verb does from 4.4.4 on, but only where
 * toolbarClickRefusal allows it. Where the click cannot be sent the popup is
 * rendered in a tab, or onClicked is replayed, and the answer gives the
 * reason with granted: false. No engine open verb runs for a popup here: from
 * 4.4.4 it would click in browsers this server does not own. Nothing else
 * raises the window. toolbarClick: true refuses instead of falling back.
 */
async function openByClick(args: OpenArgs, browser: string, engineOpen: () => Promise<string>): Promise<string> {
  const popup = declaredToolbarButton(args.projectPath, browser)?.popup ?? null;
  const extensionId = await resolveExtensionId(args.projectPath, browser).catch(() => null);
  const resolved = popup && extensionId && args.tab === undefined ? await resolveCdpPort(args.projectPath, browser).catch(() => null) : null;
  const copy = () => openSurfaceAsTab(args.projectPath, browser, "popup", { reload: args.reload === true });

  if (resolved?.port && (await openPopupWindow(resolved.port, `chrome-extension://${extensionId}/${surfaceDocument(args.projectPath, browser, "popup")}`))) {
    const shown = await copy();
    if (isPopupWindowAnswer(parseFrameObject(shown))) return shown;
  }

  const clicked = await simulateToolbarClick(args.projectPath, browser, extensionId, args.tab, false, args.foreground === true);
  const refusal = parseFrameObject(clicked);
  if (refusal?.ok !== false || refusal.status === "popup-did-not-open") return clicked;

  const reason = String(refusal.error?.message ?? "no reason was given");
  if (!popup && /timed? ?out/i.test(reason)) return clicked;

  let raw = popup ? await copy() : (await engineOpenClicks(args.projectPath)) ? await replayWithoutClick(args, browser) : await engineOpen();
  const idle = parseFrameObject(raw);

  if (!popup && idle?.ok === false && IDLE_ACTION_REFUSAL.test(String(idle.error?.message ?? ""))) raw = await clickWithNothingToReplay(args, browser, idle);

  const frame = parseFrameObject(raw);
  if (frame?.ok !== true || isPopupWindowAnswer(frame)) return raw;

  const person = sessionIsHeadless(args.projectPath, browser)
    ? `${headedRelaunch(args.projectPath, browser)} and click the toolbar icon`
    : "ask the person to click the extension's toolbar icon in the browser window this session already shows";

  patchValue(frame, { granted: false });
  addWarning(
    frame,
    `The toolbar click was not sent: ${reason} ${popup ? "The popup document was rendered in a tab instead: the same document and APIs, without the click." : "The click was replayed without a user gesture instead."} For the real click, ${person}.`,
  );

  return actFrameJson(frame);
}

async function replayWithoutClick(args: OpenArgs, browser: string): Promise<string> {
  const wake = () => runActVerb(["storage", "get", args.projectPath, "--key", "extension-dev-wake", "--browser", browser], args.projectPath, args.timeout, schema.name);
  const replayed = await replayActionClick({ projectPath: args.projectPath, timeout: args.timeout }, browser, wake);

  return replayed ?? openSurfaceAsTab(args.projectPath, browser, "popup");
}

async function clickWithNothingToReplay(args: OpenArgs, browser: string, refusal: Record<string, any>): Promise<string> {
  if (!surfaceDocument(args.projectPath, browser, "side-panel")) {
    refusal.hint =
      "A click on this toolbar button does nothing as the extension is built: no popup, no onClicked listener and no side panel. Register an action.onClicked listener at the top level of the background script, then call extension_open again.";

    return actFrameJson(refusal);
  }

  const behavior = await readPanelBehavior(args.projectPath, browser, args.timeout);

  if (behavior.read && !behavior.opensOnClick) {
    refusal.hint =
      'chrome.sidePanel.getPanelBehavior() reads openPanelOnActionClick: false in the service worker, so a click on this toolbar button does nothing. Open the side panel itself with extension_open surface: "side-panel".';

    return actFrameJson(refusal);
  }

  const opened = parseFrameObject(await openOnce({ ...args, surface: "side-panel" }));

  if (!opened) {
    refusal.hint = 'The click opens the side panel, which could not be opened from here. Call extension_open with surface: "side-panel".';

    return actFrameJson(refusal);
  }

  const why = behavior.read
    ? "chrome.sidePanel.getPanelBehavior() reads openPanelOnActionClick: true in the service worker, so a click on it opens the side panel"
    : `the manifest declares a side panel, so a click on it opens the side panel if sidePanel.setPanelBehavior hands it the click, which could not be read (${behavior.reason})`;

  addWarning(
    opened,
    `The toolbar button has no popup and no onClicked listener, and ${why}. The browser's own toolbar click cannot be replayed, so the server opened the side panel the way surface: "side-panel" does.`,
  );

  if (opened.ok === true) patchValue(opened, { triggered: "sidePanel", openPanelOnActionClick: behavior.read ? true : "unread" });

  return actFrameJson(opened);
}

type WindowRefusal = {
  kind: "gesture" | "no-window" | "unsupported" | "panel-open";
  frame: Record<string, any>;
};

function readWindowRefusal(
  raw: string,
  surface: string,
  browser: string,
): WindowRefusal | null {
  if (!["popup", "action", "side-panel", "options"].includes(surface)) return null;

  const gesture = readGestureRefusal(raw);
  if (gesture) return { kind: "gesture", frame: gesture };

  const parsed = parseFrameObject(raw);
  if (!parsed || parsed.ok !== false) return null;

  const code = typeof parsed.error?.code === "string" ? parsed.error.code : "";
  const message = String(parsed.error?.message ?? "");

  if (
    code === "E_SESSION_NOT_FOUND" ||
    code === "E_NO_SESSION" ||
    code === "E_NO_CONTROL_CHANNEL" ||
    /no active control channel/i.test(message)
  ) {
    return null;
  }

  if (PANEL_ALREADY_OPEN.test(message)) return { kind: "panel-open", frame: parsed };

  if (code === "E_TARGET_NOT_FOUND" || /active browser window|inactive window|no active|headless/i.test(message)) {
    return { kind: "no-window", frame: parsed };
  }

  if (isGeckoFamily(browser) && surface !== "options") {
    const unsupported = readUnsupportedRefusal(raw);

    if (unsupported || /popup is disabled|not implemented/i.test(message)) {
      return { kind: "unsupported", frame: parsed };
    }
  }

  return null;
}

function windowRefusalWarning(
  refusal: WindowRefusal,
  surface: string,
  browser: string,
  projectPath: string,
): string {
  const noun = surface === "side-panel" ? "side-panel" : surface === "options" ? "options page" : "popup";
  const said = String(refusal.frame.error?.message ?? "").replace(/\s+/g, " ").trim();

  if (refusal.kind === "panel-open") {
    return `The browser refused to open the ${noun} (${said}): ${panelOpenCause(browser)}. The ${noun} document was rendered in a tab instead (the same document and APIs, without the toolbar anchoring and without a user gesture or an activeTab grant). ${PANEL_OPEN_ROUTE}`;
  }

  if (isGeckoFamily(browser)) {
    return refusal.kind === "gesture"
      ? `The engine refused to open the ${noun} on ${browser} before asking the browser (its open verb carries no user gesture: ${said}), so the ${noun} document was rendered in a tab instead: the same document and APIs, without the toolbar anchoring and without a user gesture or an activeTab grant.`
      : `The engine refused to open the ${noun} on ${browser} (${said}), so the ${noun} document was rendered in a tab instead: the same document and APIs, without the toolbar anchoring and without a user gesture or an activeTab grant.`;
  }

  const realWindow = sessionIsHeadless(projectPath, browser)
    ? `${headedRelaunch(projectPath, browser)}${refusal.kind === "gesture" ? " and click the toolbar icon" : ""}`
    : `ask the person to ${noun === "popup" ? "click the extension's toolbar icon" : `open the ${noun}`} in the browser window this session already shows; this session stays as it is`;

  return refusal.kind === "gesture"
    ? `Chromium opens the ${noun} only from a real user gesture, and the engine refused before asking the browser because its open verb carries none (${said}), so the ${noun} document was rendered in a tab instead (the same document and APIs, without a user gesture or an activeTab grant). For the real window, ${realWindow}.`
    : `The engine reported no window to show the ${noun} in (${said}), so the ${noun} document was rendered in a tab instead (the same document and APIs, without a user gesture or an activeTab grant). For the real window, ${realWindow}.`;
}

const DEVTOOLS_PANEL_BUDGET_MS = 15_000;

const DEVTOOLS_PANEL_BUDGET_MAX_MS = 120_000;

/* @invariant DEVTOOLS SAYS WHEN IT PASSED OVER THE TAB IN FRONT (ledger
 * 1833). With no url, DevTools opens on the most recently active tab its
 * extension panel runs on, which may not be the tab in front: a chrome://
 * tab made active was skipped without a word. Chromium lists its targets by
 * last activity, so the first page target is the tab in front; when DevTools
 * opened elsewhere, one warning names both. */
async function openDevToolsSurface(
  args: ActArgs & { panel?: string; waitMs?: number; reload?: boolean },
  browser: string,
): Promise<string> {
  if (!isChromiumFamily(browser)) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "unsupported",
      error: {
        code: "E_UNSUPPORTED_BROWSER",
        name: "NoDevToolsAutomation",
        message: `${browser} exposes no protocol command that opens its developer tools or an extension panel, so this server cannot open the devtools surface there; Target.openDevTools is Chromium's.`,
      },
      hint: WEBKIT_FAMILY.has(browser)
        ? "Open the Web Inspector by hand in the headed Safari window and switch to the panel; extension_logs_read shows what the devtools page writes."
        : "Open the developer tools by hand in the headed Firefox window (F12) and switch to the panel, or run the same project on chrome to drive the panel from here; extension_logs_read (context: ['devtools']) shows what the devtools page writes either way.",
    });
  }

  const doc = surfaceDocument(args.projectPath, browser, "devtools");

  if (!doc) {
    return missingSurfaceError(
      args.projectPath,
      browser,
      "devtools",
      "so there is no DevTools page to register a panel",
    );
  }

  const resolved = await resolveCdpPort(args.projectPath, browser, { timeoutMs: args.timeout });

  if (!resolved) return noSessionAnswer(args.projectPath, browser, "so the devtools panel cannot be opened");

  const extensionId = await resolveExtensionId(args.projectPath, browser);

  if (!extensionId) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "no-extension-id",
      error: {
        code: "E_NO_EXTENSION_ID",
        name: "NoExtensionId",
        message:
          "Could not resolve the extension id from the live session's CDP targets.",
      },
      hint: `Confirm the session is ready (extension_wait). ${CDP_PORT_MISSING_HINT}`,
    });
  }

  const pages = await listPageTargets(resolved.port).catch(() => []);
  const candidates = args.url
    ? matchTargetsByUrl(pages, args.url)
    : pages.filter((t) => devtoolsPageRunsOn(t.url, extensionId) && !t.url.startsWith("chrome-extension://") && t.url !== "about:blank");
  const inspected = candidates[0] ?? (args.url ? undefined : pages[0]);

  if (!inspected) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "no-target",
      error: {
        code: "E_NO_TARGET",
        name: "NoTarget",
        message: args.url
          ? `No open tab matches ${args.url}, so there is nothing to open DevTools on.`
          : "No open tab to inspect: the session has no page target.",
      },
      hint: "Open the page first with extension_open (url: the address), then open the devtools surface with the same url. extension_dom_snapshot with listTargets: true lists what is open.",
    });
  }

  if (!devtoolsPageRunsOn(inspected.url, extensionId)) {
    const web = pages.find((t) => /^https?:/i.test(t.url) && devtoolsPageRunsOn(t.url, extensionId));

    return envelope({
      ok: false,
      command: schema.name,
      status: "no-target",
      error: {
        code: "E_NO_TARGET",
        name: "NoInspectablePage",
        message: `DevTools on ${inspected.url} would never load ${doc}: ${browser} runs an extension's devtools page only for DevTools on a page it may inspect, never on ${devtoolsRefusedPage(inspected.url, extensionId)}. Nothing was opened and nothing waited.`,
      },
      value: { inspected: { targetId: inspected.targetId, url: inspected.url }, ...(web ? { webPage: { targetId: web.targetId, url: web.url } } : {}) },
      hint: web
        ? `Call extension_open {surface: "devtools", url: "${web.url}"${args.panel ? `, panel: "${args.panel}"` : ""}} to open DevTools on the web page this session already shows.`
        : `Open a web page first with extension_open {url: "https://example.com"} (or start the session with extension_dev {startingUrl}), then call extension_open {surface: "devtools", url} with that address.`,
    });
  }

  const devtoolsPageUrl = `chrome-extension://${extensionId}/${doc}`;
  const budgetMs =
    typeof args.waitMs === "number" && args.waitMs > 0
      ? Math.min(args.waitMs, DEVTOOLS_PANEL_BUDGET_MAX_MS)
      : typeof args.timeout === "number" && args.timeout > 0
        ? Math.min(args.timeout, DEVTOOLS_PANEL_BUDGET_MS)
        : DEVTOOLS_PANEL_BUDGET_MS;
  const outcome = await openDevToolsPanel(resolved.port, {
    inspectedTargetId: inspected.targetId,
    extensionId,
    devtoolsPageUrl,
    panelTitle: args.panel,
    budgetMs,
    reloadInspected: args.reload === true,
  });

  if (outcome.devtoolsTargetId && !outcome.frontendWasOpen) openedTabTargets.add(outcome.devtoolsTargetId);

  if (!outcome.opened) {
    if (outcome.stage === "open" || outcome.stage === "frontend") {
      return envelope({
        ok: false,
        command: schema.name,
        status: "cdp-failed",
        error: {
          code: "E_CDP",
          name: "CdpError",
          message: `Target.openDevTools on ${inspected.url} did not open a DevTools frontend: ${outcome.reason}.`,
        },
        hint: "This browser build's protocol lacks or refused Target.openDevTools (Chrome 151 and Edge 154 honor it, headed or headless). Open DevTools by hand in a headed session, or run the project on a current Chrome; extension_logs_read (context: ['devtools']) reads the devtools page either way.",
      });
    }

    const registered = (outcome.panels ?? []).filter((id) =>
      id.startsWith(`chrome-extension://${extensionId}`),
    );

    return envelope({
      ok: false,
      command: schema.name,
      status: "surface-did-not-open",
      error: {
        code: "E_SURFACE_DID_NOT_OPEN",
        name: "PanelDidNotRegister",
        message:
          outcome.stage === "panel"
            ? `DevTools opened on ${inspected.url}${outcome.devtoolsPageLoaded === false ? "" : ` and ${doc} loaded in it`}, but ${outcome.reason}.${registered.length ? ` Panels this extension did register: ${registered.map((id) => id.slice(`chrome-extension://${extensionId}`.length)).join(", ")}.` : ""}`
            : `DevTools opened on ${inspected.url} and the panel registered, but ${outcome.reason}.`,
      },
      value: {
        inspected: { targetId: inspected.targetId, url: inspected.url },
        devtoolsTargetId: outcome.devtoolsTargetId ?? null,
        panels: outcome.panels ?? [],
      },
      hint:
        outcome.stage === "panel" && outcome.registryUnreadable
          ? "This browser build's DevTools frontend did not answer the panel-registry read this server uses, so the panel may well exist; open DevTools by hand in a headed session to see it, and extension_logs_read (context: ['devtools']) reads the devtools page either way."
          : args.panel && registered.length
          ? `No panel is titled "${args.panel}"; pass one of the registered titles as \`panel\`, or omit it for the first.`
          : `The devtools page registers panels with chrome.devtools.panels.create; extension_logs_read (context: ['devtools']) shows what ${doc} wrote or threw. An extension that creates its panel only when the page reports to it (Preact Devtools does, through its content script) needs the page loaded with DevTools already open: retry with reload: true, and waitMs for a longer wait. DevTools stays open on the tab.`,
    });
  }

  const panelUrl = outcome.panelTarget?.url ?? null;
  const front = pages[0];
  const devtoolsPage = devtoolsTargets(await CDPClient.discoverTargets(resolved.port).catch(() => []), extensionId, devtoolsPageUrl).devtoolsPage;
  const labels = `devtoolsTargetId ${outcome.devtoolsTargetId} is the DevTools front end window (devtools://), not the extension's, and only extension_screenshot takes it; devtoolsPageTargetId ${devtoolsPage?.targetId ?? "null (not listed)"} is the extension's devtools page (${doc})${outcome.panelTarget ? `; panel.targetId ${outcome.panelTarget.targetId} is the panel` : ""}.`;

  return envelope({
    ok: true,
    command: schema.name,
    status: "opened",
    value: {
      surface: "devtools",
      inspected: { targetId: inspected.targetId, url: inspected.url, title: inspected.title },
      devtoolsTargetId: outcome.devtoolsTargetId,
      panel: {
        title: outcome.panelTitle,
        id: outcome.panelId,
        targetId: outcome.panelTarget?.targetId ?? null,
        url: panelUrl,
      },
      panels: outcome.panels,
      devtoolsPage: devtoolsPageUrl,
      devtoolsPageTargetId: devtoolsPage?.targetId ?? null,
      reloadedInspected: outcome.reloadedInspected,
    },
    warnings: [
      ...(!args.url && front && front.targetId !== inspected.targetId
        ? [`DevTools opened on ${inspected.url}, not on the most recently active tab, ${front.url} (targetId ${front.targetId}); pass url to choose the tab.`]
        : []),
      ...(args.reload === true && !outcome.reloadedInspected
        ? [
            "reload: true was asked for, but the inspected tab could not be reloaded (the attach or Page.reload failed), so the panel was read without a reload.",
          ]
        : []),
      ...(outcome.panelTarget
        ? outcome.panelTargetInferred
          ? [
              "No new panel frame appeared after showPanel; the one frame of this extension already inside DevTools was taken as the panel, which is an inference, not a match.",
            ]
          : []
        : [
            (outcome.panelFrameCandidates ?? 0) > 1
              ? `The panel is shown but ${outcome.panelFrameCandidates} frames of this extension sit inside DevTools and none appeared after showPanel, so which one is the panel is unknown; its url is not given.`
              : "The panel is shown but its document target had not appeared within 3s; call extension_open surface: \"devtools\" again once it loads to get its url.",
          ]),
    ],
    hint: panelUrl
      ? `DevTools is open on ${inspected.url} with the "${outcome.panelTitle}" panel shown (${panelUrl}). context: "devtools" reads and acts on this panel in ${evalReachable(args.projectPath, browser) ? "extension_eval, " : ""}extension_dom_snapshot, extension_screenshot, extension_element_read and extension_element_act, as targetId "${outcome.panelTarget?.targetId}" does, which extension_inspect takes too; each answer names the targetId of the devtools page that registered it (${doc}). The panel is a frame inside DevTools, not a tab: extension_screenshot pictures it through the DevTools window, and extension_logs_read context: ["devtools"] carries its console. ${labels}`
      : `DevTools is open on ${inspected.url} with the "${outcome.panelTitle}" panel shown. context: "devtools" reads this panel once its frame appears; the devtools page that registered it (${doc}) is reached by the targetId those answers name. ${labels}`,
  });
}

function readGestureRefusal(raw: string): Record<string, any> | null {
  let parsed: any;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (parsed?.ok !== false) return null;

  const code = typeof parsed.error?.code === "string" ? parsed.error.code : "";
  const message = String(parsed.error?.message ?? "");

  return code === E_USER_GESTURE_REQUIRED || /user gesture/i.test(message)
    ? parsed
    : null;
}

function readUnsupportedRefusal(raw: string): Record<string, any> | null {
  let parsed: any;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (parsed?.ok !== false) return null;

  const code = typeof parsed.error?.code === "string" ? parsed.error.code : "";
  const message = String(parsed.error?.message ?? "");

  return code === "E_NOT_IMPLEMENTED" || /not available/i.test(message)
    ? parsed
    : null;
}

const GECKO_SIDEBAR_GESTURE =
  "Firefox opens a sidebar_action panel only from a user gesture (the toolbar button or View > Sidebar; Bugzilla 1392624), and the engine's open verb carries none, so it cannot open the panel";

const GECKO_PANEL_CLOSED = /E_TARGET_NOT_FOUND|not open|no sidebar/i;

export function geckoPanelClosed(signature: string): boolean {
  if (GECKO_PANEL_CLOSED.test(signature)) return true;

  const said = signature.toLowerCase();
  const no = said.indexOf("no ");

  return no !== -1 && said.includes("sidebar context", no + 3);
}

async function openGeckoSidebar(
  projectPath: string,
  browser: string,
  refusal: Record<string, any>,
  timeout?: number,
): Promise<string> {
  const doc = surfaceDocument(projectPath, browser, "side-panel");

  if (!doc) {
    return missingSurfaceError(
      projectPath,
      browser,
      "side-panel",
      "so there is no sidebar panel to open",
    );
  }

  const probe = await runActVerb(
    [
      "inspect",
      projectPath,
      "--context",
      "side-panel",
      "--include",
      "summary",
      "--browser",
      browser,
      ...(timeout != null ? ["--timeout", String(timeout)] : []),
    ],
    projectPath,
    timeout,
    schema.name,
  );
  let open: Record<string, any> | null = null;
  let probeFailure: string | null = null;

  try {
    const parsed = JSON.parse(probe);

    if (parsed?.ok === true) open = parsed;
    else {
      const signature = `${parsed?.error?.code ?? ""} ${parsed?.error?.message ?? ""}`;

      if (!geckoPanelClosed(signature)) {
        probeFailure = `${parsed?.error?.code ?? "no code"}: ${parsed?.error?.message ?? probe.slice(0, 200)}`;
      }
    }
  } catch {
    probeFailure = `unreadable answer: ${probe.slice(0, 200)}`;
  }

  if (open) {
    const url =
      typeof open.value?.url === "string"
        ? open.value.url
        : typeof open.value?.meta?.url === "string"
          ? open.value.meta.url
          : undefined;
    const renderedUrl = renderedGeckoSurfaces.get(`${path.resolve(projectPath)}::${browser}::side-panel`);
    let renderedTabListed = false;

    if (renderedUrl) {
      const listed = await listBridgeTabs(projectPath, browser);
      renderedTabListed =
        "tabs" in listed && listed.tabs.some((t) => cutAt(t.url, "#") === cutAt(renderedUrl, "#"));
    }

    return envelope({
      ok: true,
      command: schema.name,
      status: renderedTabListed ? "already-open-unverified" : "already-open",
      value: {
        surface: "side-panel",
        document: doc,
        alreadyOpen: renderedTabListed ? "unverified" : true,
        ...(url ? { url } : {}),
      },
      ...(renderedTabListed
        ? {
            warnings: [
              `A tab this server rendered earlier shows the same sidebar document (${renderedUrl}), and the relay answers a sidebar probe from either, so whether the real panel is open is unverified. Close that tab and retry to be sure.`,
            ],
          }
        : {}),
      hint: renderedTabListed
        ? `The sidebar document answered the probe, from the panel or from the tab rendered earlier. Read it with extension_dom_snapshot context: 'side-panel'; ${GECKO_SIDEBAR_GESTURE}.`
        : `The sidebar panel is open in the ${browser} window already: read it with extension_dom_snapshot context: 'side-panel'${evalReachable(projectPath, browser) ? " or run code in it with extension_eval context: 'side-panel'" : ""}. ${GECKO_SIDEBAR_GESTURE}, and it did not need to.`,
    });
  }

  const opened = await geckoSidebarPanel(projectPath, browser, { open: true, timeout });
  if ("panel" in opened && opened.panel.open) return sidebarOpenedAnswer(schema.name, doc, opened.panel, evalReachable(projectPath, browser));

  const controllerFailure = `opening it through the browser's sidebar controller over the debugger protocol did not work either (${"reason" in opened ? opened.reason : "the panel still read closed afterwards"})`;
  const fallback = await openSurfaceAsTab(projectPath, browser, "side-panel");

  try {
    const parsedFallback = JSON.parse(fallback);

    if (parsedFallback?.ok) {
      addWarning(
        parsedFallback,
        probeFailure
          ? `${GECKO_SIDEBAR_GESTURE}, whether the panel is open could not be read (${probeFailure}), and ${controllerFailure}, so the sidebar document was rendered as a tab instead. The DOM is the same document the panel would show; the panel hosting stays unverified. A person opens the real panel from the toolbar button or View > Sidebar.`
          : `${GECKO_SIDEBAR_GESTURE}, the panel is not open now, and ${controllerFailure}, so the sidebar document was rendered as a tab instead. The DOM is the same document the panel would show; the panel hosting stays unverified. A person opens the real panel from the toolbar button or View > Sidebar.`,
      );

      return actFrameJson(parsedFallback);
    }
  } catch {
  }

  refusal.error = {
    ...(refusal.error ?? {}),
    message: `${GECKO_SIDEBAR_GESTURE}. Rendering the document ${doc} as a tab failed as well.`,
  };

  refusal.hint =
    "Start the session with allowEval: true so the document can be opened by url through the bridge, or open the panel from the toolbar button in the dev browser and read it with extension_dom_snapshot context: 'side-panel'.";

  return actFrameJson(refusal);
}

const SIDEBAR_GESTURE_WARNING =
  "Chrome opens the side panel only from a user gesture and the engine's open verb carries none, so the server opened the extension's own sidebar page in a tab, dispatched a synthetic click on it over CDP and called chrome.sidePanel.open from inside that click, then asked the browser to close that tab (the close is not re-read). The panel that opened is the real one; the toolbar wiring (action.onClicked or sidePanel.setPanelBehavior) was not exercised.";

async function openSidebarThroughGesture(
  projectPath: string,
  browser: string,
  refusal: Record<string, any>,
): Promise<string> {
  const doc = surfaceDocument(projectPath, browser, "side-panel");

  if (!doc) {
    return missingSurfaceError(
      projectPath,
      browser,
      "side-panel",
      "so there is no sidebar panel to open",
    );
  }

  const resolved = doc ? await resolveCdpPort(projectPath, browser) : null;
  const extensionId = resolved
    ? await resolveExtensionId(projectPath, browser)
    : null;
  let reason =
    "the sidebar document or the session's CDP port could not be resolved";

  if (doc && resolved && extensionId) {
    const hostUrl = `chrome-extension://${extensionId}/${doc}`;
    const outcome = await openSidePanelWithSyntheticGesture(
      resolved.port,
      hostUrl,
      renderedTabTargets,
    );

    if (outcome.opened) {
      return envelope({
        ok: true,
        command: schema.name,
        status: "opened",
        value: {
          surface: "side-panel",
          gesture: "synthetic-click",
          surfaceTarget: { targetId: outcome.targetId, url: outcome.url },
        },
        warnings: [SIDEBAR_GESTURE_WARNING],
        hint: `Read the panel with extension_dom_snapshot context: 'side-panel' (include: ['html'])${evalReachable(projectPath, browser) ? " or run code in it with extension_eval context: 'side-panel'" : ""}. To exercise the toolbar path itself, a person must click the toolbar icon in the dev browser.`,
      });
    }

    reason = outcome.reason;
  }

  const fallback = await openSurfaceAsTab(projectPath, browser, "side-panel");

  try {
    const parsedFallback = JSON.parse(fallback);

    if (parsedFallback?.ok) {
      addWarning(
        parsedFallback,
        `Chrome opens the side panel only from a user gesture, the engine's open verb carries none, and the server's synthetic click did not open it either (${reason}), so the sidebar document was rendered as a tab instead. The DOM is the same React tree the panel would show; the panel hosting and the toolbar wiring stay unverified. Opening the real panel needs a toolbar click from a person in the dev browser.`,
      );

      return actFrameJson(parsedFallback);
    }
  } catch {
  }

  refusal.hint =
    `Chrome opens the side panel only from a user gesture, which the engine's open verb cannot carry, and the server's synthetic click did not open it either (${reason}). ${ 
    doc && extensionId
      ? `To read the panel page anyway, call extension_open with url: "chrome-extension://${extensionId}/${doc}" and then extension_dom_snapshot context: 'side-panel' on it. `
      : "To read the panel page anyway, open its document by url with extension_open and read it with extension_dom_snapshot context: 'side-panel'. " 
    }Opening the real panel needs a toolbar click from a person in the dev browser.`;

  return actFrameJson(refusal);
}
