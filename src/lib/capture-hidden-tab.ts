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

export const ANIMATION_SETTLE_MS = 2_000;

const JUST_FOREGROUNDED = "extension_open foreground: true made it the active tab of its window moments ago, so the hidden state comes from its window, not from another tab";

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

function showScript(windowId: number, url: string): string {
  return `(async () => { const [shown] = await chrome.tabs.query({ active: true, windowId: ${scriptLiteral(windowId)} }); const matches = (await chrome.tabs.query({ windowId: ${scriptLiteral(windowId)} })).filter((t) => t.url === ${scriptLiteral(url)}); if (matches.length !== 1) return { matched: matches.length, readable: matches.length > 0 || (shown ? typeof shown.url === "string" : true) }; await chrome.tabs.update(matches[0].id, { active: true }); return { matched: 1, shownId: shown ? shown.id : null }; })()`;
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

  const refused = (reason: string) => done({ hidden: true, shown: false, reason });
  const url = await targetUrl(port, targetId);
  if (!url) return refused("the browser's target list did not name the page's url");

  const windowId = await windowOf(port, targetId);
  if (windowId === null) return refused("the browser did not say which window holds the page");

  const worker = await tabsWorker(port, session.projectPath, session.browser);
  if ("reason" in worker) return done({ hidden: true, shown: false, tabChecked: false, reason: worker.reason });

  const shown = await evaluateOnExtensionPage(port, worker.targetId, showScript(windowId, url), 3_000);
  if (!shown.ok) return refused(`the extension background could not switch tabs: ${shown.message}`);

  const found = (shown.value ?? {}) as { matched?: unknown; readable?: unknown; shownId?: unknown };
  if (found.matched !== 1) return refused(unmatched(found, url));

  const settled = await evaluateOnExtensionPage(port, targetId, SETTLE_ANIMATIONS_SCRIPT, ANIMATION_SETTLE_MS + 2_000);
  const animationsFinished = settled.ok && settled.value === true;
  const shownId = typeof found.shownId === "number" ? found.shownId : null;

  return {
    restore: async () => {
      if (shownId === null) return { hidden: true, shown: true, restored: true, animationsFinished };

      const back = await evaluateOnExtensionPage(
        port,
        worker.targetId,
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
    return `The page is the active tab of its window, as extension_open foreground: true made it, yet it reports document.visibilityState "hidden", so its window is covered by other windows or minimized: ${paused}. Opening it again changes nothing; if the motion matters, ask the person to bring the dev browser window to the front and capture again.`;
  }

  if (!state.shown && state.tabChecked === false) {
    return `The page reports document.visibilityState "hidden", so ${paused}. This tool could not check whether another tab of its window is shown or the window itself is covered, and could not switch tabs (${state.reason}). If another tab is shown, extension_open foreground: true shows this one; if not, the person has to bring the window to the front.`;
  }

  if (!state.shown) {
    return `The page is a hidden tab (document.visibilityState "hidden"), where the browser pauses CSS animations, requestAnimationFrame and timers, so the image may show a mid-animation state; this tool could not show it for the capture (${state.reason}). Open it with extension_open foreground: true and capture again.`;
  }

  return `The page was a hidden tab, where the browser pauses CSS animations, requestAnimationFrame and timers, so this tool made it the shown tab of its window for the capture, ${
    state.animationsFinished ? "let its running animations finish" : `waited ${ANIMATION_SETTLE_MS} ms for its running animations (some were still running)`
  }, and ${state.restored ? "switched back" : "could NOT switch back to the tab shown before"}; it never brought the window forward or took the keyboard.`;
}
