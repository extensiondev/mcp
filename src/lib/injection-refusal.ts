// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { HOST_ACCESS_REFUSED, popupPermissionClause, unownedSession } from "./active-tab-grant";
import { isGeckoFamily } from "./browser-family";
import { evalReachable } from "./eval-reach";
import { coveringMatches } from "./match-patterns";
import { declaredOptional, readBuiltManifest } from "./project-manifest";

const REFUSED_INJECTION =
  /missing host permission|cannot access contents|cannot be scripted|cannot access a chrome|extensions gallery/i;

const EXTENSION_PAGE = /\b(?:moz|chrome|safari-web|ms-browser)-extension:\/\//i;

const BROWSER_PAGE = /^(?:chrome|about|edge|brave|opera|vivaldi|view-source|resource):/i;

const STORE_PAGE = /^https:\/\/(?:chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons|addons\.mozilla\.org)(?:\/|$)/i;

const RELATIVE_DOCUMENT = /^(?![a-z][a-z0-9+.-]*:)(?!\*)[^\s]*\.html?(?:[?#][\s\S]*)?$/i;

export interface InjectionTarget {
  browser?: string;
  url?: string;
  projectPath?: string;
}

function refusedInjection(error: Record<string, unknown> | null | undefined): boolean {
  if (!error || error.code !== "E_COMMAND_UNSUPPORTED_FOR_TARGET") return false;

  return error.name === "InjectionRefused" || REFUSED_INJECTION.test(String(error.message ?? ""));
}

function hostGrantWords(projectPath: string, browser: string, url: string | undefined): { why?: string; further: string } {
  const manifest = isGeckoFamily(browser) && url ? readBuiltManifest(projectPath, browser)?.manifest : undefined;
  if (!manifest || !url) return { further: popupPermissionClause(projectPath, browser) };

  const pattern = coveringMatches(declaredOptional(manifest).origins, url)[0];

  if (pattern) {
    return { further: unownedSession(projectPath, browser) === null ? ` To let the extension script it, call extension_open {grantPermissions: {origins: [${JSON.stringify(pattern)}]}}, which grants it without the person's click.` : popupPermissionClause(projectPath, browser) };
  }

  const required = manifest.manifest_version === 2 && Array.isArray(manifest.permissions) ? manifest.permissions.filter((p): p is string => typeof p === "string") : [];

  return coveringMatches(required, url).length > 0 ? { further: "" } : { why: "the manifest declares no host access for this page, optional or not", further: "" };
}

function namesExtensionPage(url: string | undefined, message: string): boolean {
  if (typeof url === "string" && (EXTENSION_PAGE.test(url) || RELATIVE_DOCUMENT.test(url.trim()))) return true;

  return EXTENSION_PAGE.test(message);
}

/* @invariant A REFUSED INJECTION SAYS ITS HINT ONCE (ledger 1877). The
 * hint is the frame's, error carries none (ledger 1884), and it holds the
 * cause, the one next call that works here, and at most one sentence for
 * this situation: the browser page and the store are named only for those
 * urls, the extension's own pages only when no url was named, and the
 * Firefox popup click (ledger 1840) only on a refusal for want of host
 * access. On Firefox with a url, the click and the grant are named only
 * when an optional pattern of the built manifest covers the page, the grant
 * as the exact call with that pattern where this server owns the session;
 * with none, the hint says the manifest declares no host access for the
 * page, and the debug read is the one route (ledger 1897).
 */
export function nameRefusedInjection(frame: any, target: InjectionTarget): void {
  if (!frame || frame.ok !== false || !refusedInjection(frame.error)) return;

  const browser = target.browser ?? "the browser";
  const message = String(frame.error.message ?? "");

  frame.error.cliCode = frame.error.code;
  delete frame.error.hint;

  if (namesExtensionPage(target.url, message)) {
    frame.status = "extension-page-unreachable";
    frame.error.code = "E_EXTENSION_PAGE_UNREACHABLE";
    frame.hint = `The tab is open, but ${browser} refuses script injection into the extension's own pages, so nothing ran there. Reach the page through its surface instead: context: "options", "popup", "side-panel" or "newtab" on an extension_dev session, whose pages carry the relay; extension_dom_snapshot with the same context reads its DOM.`;

    return;
  }

  frame.status = "page-not-scriptable";
  frame.error.code = "E_PAGE_NOT_SCRIPTABLE";

  const url = target.url?.trim();
  const read = target.projectPath && target.browser && !evalReachable(target.projectPath, target.browser) ? "extension_inspect with url" : 'extension_eval with context: "page" and url';

  if ((url && BROWSER_PAGE.test(url)) || /cannot access a chrome/i.test(message)) {
    frame.hint = "A browser page (chrome://, about:) is never scriptable, so nothing ran there. Pick a web page instead; extension_dom_snapshot with listTabs: true lists the open tabs.";

    return;
  }

  const store = (url && STORE_PAGE.test(url)) || /extensions gallery/i.test(message);
  const host = !store && HOST_ACCESS_REFUSED.test(message) && target.projectPath && target.browser ? hostGrantWords(target.projectPath, target.browser, url) : { further: "" };
  const why = store ? "the extension store refuses injection even with host access" : host.why ?? (HOST_ACCESS_REFUSED.test(message) ? "the extension has no host access to this page" : "a web page needs host access (host_permissions, or activeTab after a click on the extension)");
  const further = host.further;
  const unnamed = url ? "" : " One of the extension's own pages is read with its surface context instead (context: \"options\", \"popup\", \"side-panel\" or \"newtab\").";

  frame.hint = `The tab is open, but ${browser} refused to script it, so nothing ran there: ${why}. ${read} reads it over the debugger protocol when the session records a debugger port, so keep the manifest as it is.${further || unnamed}`;
}
