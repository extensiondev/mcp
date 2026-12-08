// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { evaluateOnExtensionPage, matchExtensionPageTargets } from "./cdp-extension-page";
import { listDocumentTargets, type PageTarget } from "./cdp-targets";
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
  | { targets: PageTarget[]; wanted: string[]; note: string | null }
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
