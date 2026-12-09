// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { CDPClient } from "./cdp";
import { evaluateOnExtensionPage, matchExtensionPageTargets } from "./cdp-extension-page";
import { devtoolsTargets, listDocumentTargets, type PageTarget } from "./cdp-targets";
import { cutAt } from "./linear-text";
import { openedSurfaces } from "./local-state";

export const OVERRIDE_SURFACES: readonly string[] = ["newtab", "history", "bookmarks"];

export function overriddenBrowserPageUrl(surface: string): string {
  return `chrome://${surface}/`;
}

export function showsOverriddenBrowserPage(url: string, surface: string): boolean {
  return new RegExp(`^(chrome|edge)://${surface}/?([?#]|$)`).test(url);
}

export function servesOverride(shown: string, documentUrl: string): boolean {
  return cutAt(cutAt(shown, "#"), "?") === documentUrl;
}

const surfaceKey = (projectPath: string, browser: string, surface: string): string => `${path.resolve(projectPath)}::${browser}::${surface}`;

export function rememberOpenedSurface(projectPath: string, browser: string, surface: string, targetId: unknown): void {
  if (typeof targetId === "string" && targetId) openedSurfaces().set(surfaceKey(projectPath, browser, surface), targetId);
}

export function openedSurfaceTarget(projectPath: string, browser: string, surface: string): string | null {
  return openedSurfaces().get(surfaceKey(projectPath, browser, surface)) ?? null;
}

export type SurfaceTargetsRead =
  | { targets: PageTarget[]; wanted: string[]; note: string | null; noTargetHint?: string; pairSentence?: string }
  | { unreadable: string; wanted: string[] };

const BROWSER_ERROR_PAGE = /^(chrome|edge)-error:\/\//;

async function servedHere(port: number, candidates: PageTarget[], documentUrl: string): Promise<Set<string>> {
  const shown = await Promise.all(
    candidates.map(async (t) => {
      const read = await evaluateOnExtensionPage(port, t.targetId, "location.href", 2_000).catch(() => null);

      return read?.ok && typeof read.value === "string" && servesOverride(read.value, documentUrl) ? t.targetId : null;
    }),
  );

  return new Set(shown.filter((id): id is string => id !== null));
}

function pickNote(surface: string, targets: PageTarget[], openedLast: boolean): string | null {
  if (targets.length < 2) return null;

  const why = openedLast ? "the one extension_open opened last" : "the most recently active one (Chromium lists its targets by last activity)";

  return `${targets.length} open tabs show the ${surface} (${targets.map((t) => `${t.targetId} at ${t.url}`).join(", ")}); this used targetId ${targets[0]!.targetId}, ${why}. Pass targetId to pick another.`;
}

export type DevtoolsPair = { panel: PageTarget; devtoolsPage: PageTarget | null; devtoolsPageUrl: string; note: string; sentence: string };

const extensionIdOf = (url: string): string => /^chrome-extension:\/\/([^/]+)\//.exec(url)?.[1] ?? "";

function devtoolsPageWords(devtoolsPageUrl: string, devtoolsPage: PageTarget | null): string {
  return devtoolsPage
    ? `the extension's devtools page that registers it (${devtoolsPageUrl}) is targetId ${devtoolsPage.targetId}: pass that targetId to read it`
    : `the extension's devtools page that registers it (${devtoolsPageUrl}) is not open`;
}

/* @invariant ONE NOTE NAMES THE DEVTOOLS PAIR IN EVERY TOOL (ledger
 * 1791). eval, dom_snapshot and element named the devtools page, logs_read
 * named none and screenshot named the DevTools front end, so each tool
 * pointed at a different "other" document. Every answer about a DevTools
 * panel names the panel's targetId and the targetId of the extension's
 * devtools page (devtools_page), never the devtools:// window. A healthy
 * answer carries the short note (at most about 120 characters, ledger 1820:
 * the full sentence on every call cost about 700 characters for nothing);
 * the full sentence stays on refusals, on answers that may have read the
 * wrong document (an expression that threw, several panels open) and in
 * extension_open's answer. */
export function devtoolsPairNote(panel: PageTarget, devtoolsPageUrl: string, devtoolsPage: PageTarget | null): string {
  return `context: "devtools" is the extension's DevTools panel (${panel.url}, targetId ${panel.targetId}); ${devtoolsPageWords(devtoolsPageUrl, devtoolsPage)}.`;
}

export function devtoolsPairShort(panel: PageTarget, devtoolsPage: PageTarget | null): string {
  return `DevTools panel targetId ${panel.targetId}; devtools page ${devtoolsPage ? `targetId ${devtoolsPage.targetId}` : "not open"}.`;
}

export function devtoolsPairOf(raw: Parameters<typeof devtoolsTargets>[0], devtoolsPageUrl: string, panelTargetId?: string): DevtoolsPair | null {
  const read = devtoolsTargets(raw, extensionIdOf(devtoolsPageUrl), devtoolsPageUrl);
  const panel = panelTargetId === undefined ? read.panels[0] : read.panels.find((t) => t.targetId === panelTargetId);
  if (!panel) return null;

  return { panel, devtoolsPage: read.devtoolsPage, devtoolsPageUrl, note: devtoolsPairShort(panel, read.devtoolsPage), sentence: devtoolsPairNote(panel, devtoolsPageUrl, read.devtoolsPage) };
}

export async function panelPairOf(port: number, targetId: string, devtoolsPageUrl: () => Promise<string | null>): Promise<DevtoolsPair | null> {
  const raw: Array<{ id: string; type: string; url: string; title: string; parentId?: string }> = await CDPClient.discoverTargets(port).catch(() => []);
  const target = raw.find((t) => String(t.id) === targetId);
  const holder = target?.parentId ? raw.find((t) => String(t.id) === target.parentId) : undefined;
  if (target?.type !== "iframe" || !String(holder?.url ?? "").startsWith("devtools://")) return null;

  const pageUrl = await devtoolsPageUrl();

  return pageUrl ? devtoolsPairOf(raw, pageUrl, targetId) : null;
}

/* @invariant context: "devtools" IS THE EXTENSION'S DEVTOOLS PANEL IN EVERY
 * TOOL. element_read read the panel while eval and dom_snapshot read the
 * hidden devtools page that only registers it, so a selector read through one
 * tool was null through the next (ledger 1771). The name means what
 * extension_open surface: "devtools" opens, the panel a person sees, and every
 * answer names the devtools page's own targetId as the way to read that one.
 */
async function readDevtoolsTargets(port: number, devtoolsPageUrl: string): Promise<SurfaceTargetsRead> {
  const extensionId = extensionIdOf(devtoolsPageUrl);
  const wanted = [`a DevTools panel of chrome-extension://${extensionId}/`];
  let raw: Awaited<ReturnType<typeof CDPClient.discoverTargets>>;

  try {
    raw = await CDPClient.discoverTargets(port);
  } catch (err) {
    return { unreadable: err instanceof Error ? err.message : String(err), wanted };
  }

  const { panels, devtoolsPage } = devtoolsTargets(raw, extensionId, devtoolsPageUrl);
  const first = panels[0];

  if (!first) {
    const other = devtoolsPageWords(devtoolsPageUrl, devtoolsPage);

    return {
      targets: [],
      wanted,
      note: null,
      noTargetHint: `context: "devtools" is the extension's DevTools panel; open it with extension_open surface: "devtools", panel: "<its title>", then call the same tool again. ${other.charAt(0).toUpperCase()}${other.slice(1)}.`,
    };
  }

  const more = panels.length > 1 ? ` ${panels.length} panels of this extension are open (${panels.map((t) => t.targetId).join(", ")}); this used the first. Pass targetId to pick another.` : "";

  const pairSentence = `${devtoolsPairNote(first, devtoolsPageUrl, devtoolsPage)}${more}`;

  return { targets: panels, wanted, note: more ? pairSentence : devtoolsPairShort(first, devtoolsPage), pairSentence };
}

/* @invariant A SURFACE IS FOUND UNDER EVERY URL ITS OPEN TAB CARRIES. An
 * overridden history, bookmarks or new tab page keeps the browser's own url
 * (chrome://history/) while its document is the extension's page, so a
 * context lookup matches the extension url and the browser url whose
 * document is this extension's override, prefers the tab extension_open
 * opened last, and names both forms when none is open (ledger 1769).
 */
export async function readSurfaceTargets(
  port: number,
  session: { projectPath: string; browser: string; surface: string },
  documentUrl: string,
): Promise<SurfaceTargetsRead> {
  if (session.surface === "devtools") return readDevtoolsTargets(port, documentUrl);

  const browserPage = OVERRIDE_SURFACES.includes(session.surface) ? overriddenBrowserPageUrl(session.surface) : null;
  const wanted = browserPage ? [documentUrl, browserPage] : [documentUrl];
  let listed: PageTarget[];

  try {
    listed = (await listDocumentTargets(port)).filter((t) => !BROWSER_ERROR_PAGE.test(t.url));
  } catch (err) {
    return { unreadable: err instanceof Error ? err.message : String(err), wanted };
  }

  const own = new Set(matchExtensionPageTargets(listed, documentUrl).map((t) => t.targetId));
  const shown = browserPage ? listed.filter((t) => !own.has(t.targetId) && showsOverriddenBrowserPage(t.url, session.surface)) : [];
  const served = await servedHere(port, shown, documentUrl);
  const matched = listed.filter((t) => own.has(t.targetId) || served.has(t.targetId));
  const opened = openedSurfaceTarget(session.projectPath, session.browser, session.surface);
  const first = matched.find((t) => t.targetId === opened);
  const targets = first ? [first, ...matched.filter((t) => t !== first)] : matched;

  return { targets, wanted, note: pickNote(session.surface, targets, Boolean(first)) };
}

export function wantedWords(wanted: string[]): string {
  return wanted.length > 1 ? `${wanted[0]} or ${wanted.slice(1).join(" or ")} showing it` : wanted[0]!;
}
