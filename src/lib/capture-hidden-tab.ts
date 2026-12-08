// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CDPClient } from "./cdp";
import { evaluateOnExtensionPage } from "./cdp-extension-page";
import { extensionPageKind } from "./extension-page-kind";
import { scriptLiteral } from "./script-literal";
import { foregroundedRecently } from "./tab-foreground";
import { tabsWorker, windowOf } from "./tab-switch-worker";
import { ruleDuration } from "./time-rule";

export const ANIMATION_SETTLE_MS = 2_000;

const JUST_FOREGROUNDED = "extension_open foreground: true made it the active tab of its window moments ago, so the hidden state comes from its window, not from another tab";
const ACTIVE_IN_ITS_WINDOW = "the browser lists it as the active tab of its window, so the hidden state comes from its window, not from another tab";

export type HiddenTab =
  | { hidden: true; shown: false; reason: string; activeTab?: true; tabChecked?: false }
  | { hidden: true; shown: true; restored: boolean; animationsFinished: boolean };

export interface HiddenTabShowing {
  restore: () => Promise<HiddenTab | undefined>;
}

export type PopupWindowCheck = () => Promise<boolean>;

export function popupWindowCheck(port: number, targetId: string): PopupWindowCheck {
  let asked: Promise<boolean> | null = null;

  return () => {
    asked ??= targetUrl(port, targetId).then((url) => (url ? extensionPageKind(port, targetId, url) : "unknown")).then((kind) => kind === "popup-window");

    return asked;
  };
}

export const SETTLE_ANIMATIONS_SCRIPT =
  "(async () => { const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); await frame(); " +
  "const ends = document.getAnimations().filter((a) => a.playState === \"running\" && Number.isFinite(a.effect && a.effect.getComputedTiming().endTime)).map((a) => a.finished.then(() => true, () => true)); " +
  `const finished = await Promise.race([Promise.all(ends).then(() => true), new Promise((r) => setTimeout(() => r(false), ${ANIMATION_SETTLE_MS}))]); await frame(); return finished; })()`;

function said(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function done(state?: HiddenTab): HiddenTabShowing {
  return { restore: async () => state };
}

async function targetUrl(port: number, targetId: string): Promise<string | null> {
  try {
    const found = (await CDPClient.discoverTargets(port)).find((t) => String(t.id) === targetId);

    return found ? String(found.url ?? "") : null;
  } catch {
    return null;
  }
}

/* @invariant A HIDDEN PAGE THAT IS ITS WINDOW'S ACTIVE TAB IS NOT CALLED A
 * HIDDEN TAB. A theme session has no extension background, so the screenshot
 * could not check the tabs and told the person to bring the window forward,
 * though extension_open had just read the same tab as visible and the
 * capture was complete (ledger 1654). Chrome's own tab targets say which tab
 * of a window is active, with no background: when it is this page, the
 * hidden state comes from its window, which may be behind another app's
 * window, and the answer says the capture completed and names no hand step.
 */
async function activeInItsWindow(port: number, url: string): Promise<boolean | null> {
  const cdp = new CDPClient();

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));
    const listed = (await cdp.sendCommand("Target.getTargets", { filter: [{}] }, undefined, 3_000)) as { targetInfos?: Array<Record<string, any>> } | undefined;
    const tabs = (listed?.targetInfos ?? []).filter((t) => t.type === "tab" && String(t.url ?? "") === url);

    return tabs.length === 1 && typeof tabs[0]!.embedderData?.tabActive === "boolean" ? tabs[0]!.embedderData.tabActive : null;
  } catch {
    return null;
  } finally {
    cdp.disconnect();
  }
}

function showScript(windowId: number, url: string): string {
  return `(async () => { const [shown] = await chrome.tabs.query({ active: true, windowId: ${scriptLiteral(windowId)} }); const matches = (await chrome.tabs.query({ windowId: ${scriptLiteral(windowId)} })).filter((t) => t.url === ${scriptLiteral(url)}); if (matches.length !== 1) return { matched: matches.length, readable: matches.length > 0 || (shown ? typeof shown.url === "string" : true) }; await chrome.tabs.update(matches[0].id, { active: true }); return { matched: 1, shownId: shown ? shown.id : null }; })()`;
}

/* @invariant AN EXTENSION PAGE NAMES ITS OWN TAB, SO TWO TABS ON ONE URL ARE
 * TOLD APART. The url match could not choose between two popup tabs though
 * the capture already held the target (ledger 1597). The page's own
 * chrome.tabs.getCurrent answers the exact tab. Target.activateTarget is not
 * used: Chrome activates the browser window with the tab, and a capture
 * never brings a window forward.
 */
const SHOW_OWN_TAB_SCRIPT =
  "(async () => { const tabs = globalThis.chrome && globalThis.chrome.tabs; const own = tabs && typeof tabs.getCurrent === \"function\" ? await tabs.getCurrent() : null; if (!own) return { matched: 0 }; " +
  "const [shown] = await tabs.query({ active: true, windowId: own.windowId }); await tabs.update(own.id, { active: true }); return { matched: 1, shownId: shown ? shown.id : null }; })()";

type Switched = { runner: string; shownId: number | null };

const shownTabId = (value: { shownId?: unknown }): number | null => (typeof value.shownId === "number" ? value.shownId : null);

async function showOwnTab(port: number, targetId: string, url: string): Promise<Switched | null> {
  if (!url.startsWith("chrome-extension://")) return null;

  const shown = await evaluateOnExtensionPage(port, targetId, SHOW_OWN_TAB_SCRIPT, 3_000);
  const found = (shown.ok ? (shown.value ?? {}) : {}) as { matched?: unknown; shownId?: unknown };

  return found.matched === 1 ? { runner: targetId, shownId: shownTabId(found) } : null;
}

async function showTabByUrl(port: number, targetId: string, url: string, session: { projectPath: string; browser: string }): Promise<Switched | { refused: HiddenTab }> {
  const refused = (reason: string): { refused: HiddenTab } => ({ refused: { hidden: true, shown: false, reason } });

  const windowId = await windowOf(port, targetId);
  if (windowId === null) return refused("the browser did not say which window holds the page");

  const worker = await tabsWorker(port, session.projectPath, session.browser);
  if ("reason" in worker) return { refused: { hidden: true, shown: false, tabChecked: false, reason: worker.reason } };

  const shown = await evaluateOnExtensionPage(port, worker.targetId, showScript(windowId, url), 3_000);
  if (!shown.ok) return refused(`the extension background could not switch tabs: ${shown.message}`);

  const found = (shown.value ?? {}) as { matched?: unknown; readable?: unknown; shownId?: unknown };
  if (found.matched !== 1) return refused(unmatched(found, url));

  return { runner: worker.targetId, shownId: shownTabId(found) };
}

function unmatched(found: { matched?: unknown; readable?: unknown }, url: string): string {
  if (found.readable === false) return "the extension cannot read tab urls (no \"tabs\" permission in this build), so this tool could not tell which tab of the window holds the page";

  return found.matched === 0
    ? `no tab of the page's window reports ${url}`
    : `${String(found.matched)} tabs of the page's window show ${url}, so this tool could not tell which one to show`;
}

export async function showHiddenTab(
  port: number,
  targetId: string,
  session: { projectPath: string; browser: string },
  isPopupWindow: PopupWindowCheck = popupWindowCheck(port, targetId),
): Promise<HiddenTabShowing> {
  const visibility = await evaluateOnExtensionPage(port, targetId, "document.visibilityState", 2_000);
  if (!visibility.ok || visibility.value !== "hidden") return done();
  if (await isPopupWindow()) return done();
  if (foregroundedRecently(targetId)) return done({ hidden: true, shown: false, activeTab: true, reason: JUST_FOREGROUNDED });

  const url = await targetUrl(port, targetId);
  if (!url) return done({ hidden: true, shown: false, reason: "the browser's target list did not name the page's url" });
  if ((await activeInItsWindow(port, url)) === true) return done({ hidden: true, shown: false, activeTab: true, reason: ACTIVE_IN_ITS_WINDOW });

  const switched = (await showOwnTab(port, targetId, url)) ?? (await showTabByUrl(port, targetId, url, session));
  if ("refused" in switched) return done(switched.refused);

  const { runner, shownId } = switched;
  const settled = await evaluateOnExtensionPage(port, targetId, SETTLE_ANIMATIONS_SCRIPT, ANIMATION_SETTLE_MS + 2_000);
  const animationsFinished = settled.ok && settled.value === true;

  return {
    restore: async () => {
      if (shownId === null) return { hidden: true, shown: true, restored: true, animationsFinished };

      const back = await evaluateOnExtensionPage(
        port,
        runner,
        `(async () => { await chrome.tabs.update(${shownId}, { active: true }); return true; })()`,
        3_000,
      ).catch((error: unknown) => ({ ok: false as const, message: said(error) }));

      return { hidden: true, shown: true, restored: back.ok, animationsFinished };
    },
  };
}

export function hiddenTabSentence(state: HiddenTab | undefined): string | null {
  if (!state) return null;

  const paused = "the browser pauses CSS animations, requestAnimationFrame and timers there, so the image may show a mid-animation state";

  if (!state.shown && state.activeTab) {
    return `The capture completed. The page is the active tab of its window${state.reason === JUST_FOREGROUNDED ? ", as extension_open foreground: true made it" : ""}, yet it reports document.visibilityState "hidden": its window may be behind another app's window or minimized, and Chrome may report the pages of a covered window as hidden, as when the person works in another app. Visibility is read at each call, so an earlier "visible" can turn "hidden" once the window is covered. Only CSS animations, requestAnimationFrame and timers are paused there, so a moving part may show a mid-animation frame; the rest of the picture is the page as rendered. Opening it again changes nothing.`;
  }

  if (!state.shown && state.tabChecked === false) {
    return `The capture completed. The page reports document.visibilityState "hidden", so ${paused}. This tool could not check whether another tab of its window is shown or the window itself is covered, and could not switch tabs (${state.reason}). If another tab is shown, extension_open foreground: true shows this one.`;
  }

  if (!state.shown) {
    return `The page is a hidden tab (document.visibilityState "hidden"), where the browser pauses CSS animations, requestAnimationFrame and timers, so the image may show a mid-animation state; this tool could not show it for the capture (${state.reason}). Open it with extension_open foreground: true and capture again.`;
  }

  return `The page was a hidden tab, where the browser pauses CSS animations, requestAnimationFrame and timers, so this tool made it the shown tab of its window for the capture, ${
    state.animationsFinished ? "let its running animations finish" : `waited ${ruleDuration(ANIMATION_SETTLE_MS, { sentence: true })} for its running animations (some were still running)`
  }, and ${state.restored ? "switched back" : "could NOT switch back to the tab shown before"}; it never brought the window forward or took the keyboard.`;
}
