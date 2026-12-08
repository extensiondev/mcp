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

export const TARGET_ID_NOTE =
  "targetId is a CDP target id, NOT a chrome.tabs id: do not pass it as `tab`. " +
  "Pass it as `targetId` to extension_screenshot, extension_dom_snapshot, extension_inspect or extension_eval to pick that exact page, or target a tab with `tabUrl` (URL substring) or `url`; if you need a numeric tab id, call extension_dom_snapshot with listTabs: true.";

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

/* @invariant A DEVTOOLS PANEL IS A DOCUMENT TARGET (ledger 1698). Chromium
 * hosts an extension's DevTools panel as an iframe target whose parent is
 * the devtools:// frontend, beside the devtools page that registered it.
 * The panel is the frame under that frontend that is not the devtools page;
 * every tool that picks a target reads it from here, as extension_eval does. */
export function devtoolsPanelTargets(raw: RawTarget[], extensionId: string, devtoolsPageUrl: string): PageTarget[] {
  const frontends = new Set(raw.filter((t) => String(t.url ?? "").startsWith("devtools://")).map((t) => String(t.id)));
  const origin = `chrome-extension://${extensionId}/`;

  return filterDocumentTargets(raw).filter(
    (t) =>
      t.type === "iframe" &&
      t.url.startsWith(origin) &&
      !t.url.startsWith(devtoolsPageUrl) &&
      (t.parentId === undefined || frontends.has(t.parentId)),
  );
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
