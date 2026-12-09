// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CDPClient } from "./cdp";
import { joinWildcards } from "./wildcard-join";

export interface PageTarget {
  targetId: string;
  type: string;
  url: string;
  title: string;
  parentId?: string;
}

type RawTarget = { id: string; type: string; url: string; title: string; parentId?: string };

export function targetIdNote(evalReach: boolean): string {
  return `targetId is a CDP target id, NOT a chrome.tabs id: do not pass it as \`tab\`. Pass it as \`targetId\` to extension_screenshot, extension_dom_snapshot${evalReach ? ", extension_inspect or extension_eval" : " or extension_inspect"} to pick that exact page, or target a tab with \`tabUrl\` (URL substring) or \`url\`; if you need a numeric tab id, call extension_dom_snapshot with listTabs: true.`;
}

export function filterPageTargets(
  raw: Array<{ id: string; type: string; url: string; title: string }>,
): PageTarget[] {
  return raw
    .filter(
      (t) => t.type === "page" && !String(t.url ?? "").startsWith("devtools://"),
    )
    .map((t) => ({
      targetId: String(t.id),
      type: String(t.type),
      url: String(t.url ?? ""),
      title: String(t.title ?? ""),
    }));
}

export async function listPageTargets(port: number): Promise<PageTarget[]> {
  return filterPageTargets(await CDPClient.discoverTargets(port));
}

export function filterDocumentTargets(raw: RawTarget[]): PageTarget[] {
  return raw
    .filter(
      (t) =>
        (t.type === "page" || t.type === "iframe") &&
        !String(t.url ?? "").startsWith("devtools://"),
    )
    .map((t) => ({
      targetId: String(t.id),
      type: String(t.type),
      url: String(t.url ?? ""),
      title: String(t.title ?? ""),
      ...(typeof t.parentId === "string" && t.parentId ? { parentId: t.parentId } : {}),
    }));
}

export type DevtoolsTargets = { frontends: PageTarget[]; devtoolsPage: PageTarget | null; panels: PageTarget[] };

const NOT_A_DOCUMENT = new Set(["service_worker", "shared_worker", "worker", "browser", "auction_worklet"]);

const documentPath = (url: string): string => url.split(/[?#]/)[0]!;

/* @invariant THE THREE DEVTOOLS TARGETS ARE TOLD APART BY WHAT CHROME
 * REPORTS, NEVER BY POSITION (ledgers 1698, 1791). The DevTools front end is
 * a page target at a devtools:// url. The extension's panel is an iframe
 * target at the extension's origin whose parentId is that front end. The
 * devtools page is the target at the manifest's devtools_page url, of
 * whatever type Chrome lists it as (page, other or iframe). A real Chrome
 * listed the devtools page apart from the panel while a mock nested both
 * under the front end, so a rule read off the mock named the wrong one. */
export function devtoolsTargets(raw: RawTarget[], extensionId: string, devtoolsPageUrl: string): DevtoolsTargets {
  const ref = (t: RawTarget): PageTarget => ({
    targetId: String(t.id),
    type: String(t.type),
    url: String(t.url ?? ""),
    title: String(t.title ?? ""),
    ...(typeof t.parentId === "string" && t.parentId ? { parentId: t.parentId } : {}),
  });
  const frontends = raw.filter((t) => t.type === "page" && String(t.url ?? "").startsWith("devtools://")).map(ref);
  const frontendIds = new Set(frontends.map((t) => t.targetId));
  const origin = `chrome-extension://${extensionId}/`;
  const wantedPage = documentPath(devtoolsPageUrl);
  const pages = raw.filter((t) => !NOT_A_DOCUMENT.has(t.type) && documentPath(String(t.url ?? "")) === wantedPage).map(ref);
  const panels = raw
    .map(ref)
    .filter((t) => t.type === "iframe" && t.url.startsWith(origin) && documentPath(t.url) !== wantedPage && t.parentId !== undefined && frontendIds.has(t.parentId));
  const holder = panels[0]?.parentId;
  const devtoolsPage = pages.find((t) => t.parentId !== undefined && t.parentId === holder) ?? pages.find((t) => t.type !== "iframe") ?? pages[0] ?? null;

  return { frontends, devtoolsPage, panels };
}

export function devtoolsPanelTargets(raw: RawTarget[], extensionId: string, devtoolsPageUrl: string): PageTarget[] {
  return devtoolsTargets(raw, extensionId, devtoolsPageUrl).panels;
}

export async function listDevtoolsPanelTargets(port: number, extensionId: string, devtoolsPageUrl: string): Promise<PageTarget[]> {
  return devtoolsPanelTargets(await CDPClient.discoverTargets(port), extensionId, devtoolsPageUrl);
}

export async function listCapturableTargets(port: number): Promise<PageTarget[]> {
  const raw: RawTarget[] = await CDPClient.discoverTargets(port);
  const frontends = raw.filter((t) => t.type === "page" && String(t.url ?? "").startsWith("devtools://"));

  return [...filterDocumentTargets(raw), ...frontends.map((t) => ({ targetId: String(t.id), type: "page", url: String(t.url), title: String(t.title ?? "") }))];
}

export async function listDocumentTargets(port: number): Promise<PageTarget[]> {
  return filterDocumentTargets(await CDPClient.discoverTargets(port));
}

export function urlPatternMatcher(needle: string): (text: string) => boolean {
  if (!needle.includes("*")) {
    const wanted = needle.toLowerCase();

    return (text) => text.toLowerCase().includes(wanted);
  }

  const pieces = needle.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, "\\$&"));
  const expression = new RegExp(`^${joinWildcards(pieces)}$`, "i");

  return (text) => expression.test(text);
}

export function matchTargetsByUrl(
  targets: PageTarget[],
  needle: string,
): PageTarget[] {
  const matches = urlPatternMatcher(needle);
  const byUrl = targets.filter((t) => matches(t.url));
  if (byUrl.length > 0) return byUrl;

  return targets.filter((t) => matches(t.title));
}
