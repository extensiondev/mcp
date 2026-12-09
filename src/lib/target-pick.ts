// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { wasClickedPopup } from "./active-tab-grant";
import { CLICK_AND_OBSERVE, POPUP_CLOSES } from "./chromium-toolbar-click";
import { envelope } from "./envelope";
import { readReloadEvidence, rememberedExtensionTargetUrl, type SessionRef } from "./extension-reload";

export interface TargetRef {
  targetId: string;
  url: string;
}

export type TargetPick<T> =
  | { kind: "none" }
  | { kind: "one"; target: T; others: T[] }
  | { kind: "different"; candidates: T[] };

export type TargetFamily = "chromium" | "gecko";

export const TARGET_ID_PROPERTY = {
  type: "string",
  description:
    "Page targetId (extension_open, listTargets); wins over url.",
};

export const AMBIGUOUS_TARGET_HINT =
  "Pass `targetId` with the targetId of the one you mean from matchingTargets, or a url that matches only that page (its #fragment included).";

interface GeckoTabLike {
  actor?: string;
  url?: string;
  selected?: boolean;
  browserId?: number;
}

export function geckoTargetId(tab: GeckoTabLike): string {
  return typeof tab.browserId === "number" ? String(tab.browserId) : String(tab.actor ?? "");
}

export function geckoTabRef(tab: GeckoTabLike): TargetRef {
  return { targetId: geckoTargetId(tab), url: String(tab.url ?? "") };
}

export function findGeckoTab<T extends GeckoTabLike>(tabs: T[], targetId: string): T | undefined {
  return tabs.find((tab) => geckoTargetId(tab) === targetId || tab.actor === targetId);
}

export function geckoRecency(a: GeckoTabLike, b: GeckoTabLike): number {
  if ((a.selected === true) !== (b.selected === true)) return a.selected === true ? -1 : 1;

  return (typeof b.browserId === "number" ? b.browserId : -1) - (typeof a.browserId === "number" ? a.browserId : -1);
}

export function pickTarget<T>(
  matches: T[],
  ref: (target: T) => TargetRef,
  rank?: (a: T, b: T) => number,
): TargetPick<T> {
  if (matches.length === 0) return { kind: "none" };
  if (new Set(matches.map((m) => ref(m).url)).size > 1) return { kind: "different", candidates: matches };

  const ordered = rank ? [...matches].sort(rank) : matches;

  return { kind: "one", target: ordered[0], others: ordered.slice(1) };
}

export function identicalPickWarning(picked: TargetRef, others: TargetRef[], family: TargetFamily): string | null {
  if (others.length === 0) return null;

  const rule =
    family === "chromium"
      ? "the most recently active one (Chromium lists its targets by last activity)"
      : "the selected tab, else the most recently created one";

  return `${others.length + 1} open tabs show ${picked.url}; this used targetId ${picked.targetId}, ${rule}. The others: ${others.map((o) => o.targetId).join(", ")}. Pass targetId to pick another.`;
}

export function targetNotFound(command: string, targetId: string, live: TargetRef[], session?: SessionRef): string {
  const liveList = live.length ? live.map((t) => `${t.targetId} (${t.url})`).join(", ") : "none";
  const reload = session ? readReloadEvidence(session.projectPath, session.browser) : null;
  const openedUrl = reload ? rememberedExtensionTargetUrl(targetId) : null;
  const popup = wasClickedPopup(targetId);
  const message = popup
    ? `No open target has targetId ${targetId}: it was the real popup a toolbar click opened, and it has closed. Live targets: ${liveList}.`
    : openedUrl
    ? `No open target has targetId ${targetId}: it showed ${openedUrl}, one of the extension's own pages, and the extension reloaded (${reload!.sentence}). Chrome closes an extension's pages when it reloads, so that tab is gone. Live targets: ${liveList}.`
    : reload
      ? `No open target has targetId ${targetId}; it was closed or never belonged to this session. The extension reloaded (${reload.sentence}), and Chrome closes an extension's pages when it reloads, so if that tab showed one of them it is gone. Live targets: ${liveList}.`
      : `No open target has targetId ${targetId}; it was closed or never belonged to this session. Live targets: ${liveList}.`;

  return envelope({
    ok: false,
    command,
    status: "target-not-found",
    error: {
      code: "E_TARGET_NOT_FOUND",
      name: "TargetNotFound",
      message,
    },
    value: { liveTargets: live, ...(reload ? { extensionReloaded: { kind: reload.kind, at: reload.at } } : {}) },
    hint: popup
      ? `To read the popup again, call ${CLICK_AND_OBSERVE}: that answer carries its text and a screenshot taken while it is open. ${POPUP_CLOSES}`
      : reload
      ? "Open the page again with extension_open (the same url or surface) and use the targetId it answers; that id is new after every reload. extension_dom_snapshot with listTargets: true lists what is open."
      : "Pass one of liveTargets as targetId, or pass url instead. extension_dom_snapshot with listTargets: true lists what is open.",
  });
}

interface RawTargetLike {
  id?: unknown;
  type?: unknown;
  url?: unknown;
}

/* @invariant THE READERS NAME THE DEVTOOLS FRONT END AS OPEN AND NOT THEIRS,
 * NEVER AS CLOSED (ledger 1813). eval, dom_snapshot, element_read,
 * element_act and inspect leave the devtools:// window out of the targets
 * they reach on purpose: it is Chrome's own DevTools interface, which can
 * drive the browser it inspects, and every DevTools answer points at the
 * extension's panel and devtools page, never at it (ledger 1791). Only
 * extension_screenshot takes its targetId, for a picture. A reader handed
 * the devtoolsTargetId extension_open answered used to say "closed or never
 * belonged to this session" seconds before screenshot captured it, so it
 * now says the window is open, why it does not reach it, and what does,
 * naming only inputs the refusing tool takes: inspect has no context, so
 * its hint names the panel's targetId alone (ledger 1827).
 */
const READS_DEVTOOLS_BY_CONTEXT = new Set(["extension_eval", "extension_dom_snapshot", "extension_element"]);

export function devtoolsFrontEndRefusal(command: string, targetId: string, raw: RawTargetLike[]): string | null {
  const front = raw.find((t) => String(t.id) === targetId && t.type === "page" && String(t.url ?? "").startsWith("devtools://"));
  if (!front) return null;

  return envelope({
    ok: false,
    command,
    status: "devtools-front-end",
    error: {
      code: "E_COMMAND_UNSUPPORTED_FOR_TARGET",
      name: "DevtoolsFrontEnd",
      message: `targetId ${targetId} is open: it is Chrome's own DevTools window (${String(front.url)}), the devtoolsTargetId extension_open answers. ${command} does not reach into it, because it is Chrome's DevTools interface, which can drive the browser it inspects, not a page of this session's extension; only extension_screenshot takes this targetId, for a picture.`,
    },
    value: { targetId, url: String(front.url), devtoolsFrontEnd: true },
    hint: READS_DEVTOOLS_BY_CONTEXT.has(command)
      ? 'For the extension\'s DevTools panel pass context: "devtools" (or the panel.targetId extension_open answered as targetId); for its devtools page pass devtoolsPageTargetId as targetId. extension_screenshot {targetId} pictures the DevTools window.'
      : "For the extension's DevTools panel pass the panel.targetId extension_open answered as targetId (extension_dom_snapshot {listTargets: true} lists it with a parentId); for its devtools page pass devtoolsPageTargetId as targetId. extension_screenshot {targetId} pictures the DevTools window.",
  });
}
