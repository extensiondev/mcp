// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { HOST_ACCESS_REFUSED, popupPermissionClause } from "./active-tab-grant";
import { evalReachable } from "./eval-reach";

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

function namesExtensionPage(url: string | undefined, message: string): boolean {
  if (typeof url === "string" && (EXTENSION_PAGE.test(url) || RELATIVE_DOCUMENT.test(url.trim()))) return true;

  return EXTENSION_PAGE.test(message);
}

/* @invariant A REFUSED INJECTION SAYS ITS HINT ONCE (ledger 1877). The
 * refusal writes its own short error.hint, so the frame's hint is not copied
 * into it, and the hint holds the cause, the one next call that works here,
 * and at most one sentence for this situation: the browser page and the
 * store are named only for those urls, the extension's own pages only when
 * no url was named, and the Firefox popup click (ledger 1840) only on a
 * refusal for want of host access.
 */
export function nameRefusedInjection(frame: any, target: InjectionTarget): void {
  if (!frame || frame.ok !== false || !refusedInjection(frame.error)) return;

  const browser = target.browser ?? "the browser";
  const message = String(frame.error.message ?? "");

  frame.error.cliCode = frame.error.code;

  if (namesExtensionPage(target.url, message)) {
    frame.status = "extension-page-unreachable";
    frame.error.code = "E_EXTENSION_PAGE_UNREACHABLE";
    frame.hint = `The tab is open, but ${browser} refuses script injection into the extension's own pages, so nothing ran there. Reach the page through its surface instead: context: "options", "popup", "side-panel" or "newtab" on an extension_dev session, whose pages carry the relay; extension_dom_snapshot with the same context reads its DOM.`;
    frame.error.hint = "Pass the page's surface as context instead of a tab or url.";

    return;
  }

  frame.status = "page-not-scriptable";
  frame.error.code = "E_PAGE_NOT_SCRIPTABLE";

  const url = target.url?.trim();
  const read = target.projectPath && target.browser && !evalReachable(target.projectPath, target.browser) ? "extension_inspect with url" : 'extension_eval with context: "page" and url';

  if ((url && BROWSER_PAGE.test(url)) || /cannot access a chrome/i.test(message)) {
    frame.hint = "A browser page (chrome://, about:) is never scriptable, so nothing ran there. Pick a web page instead; extension_dom_snapshot with listTabs: true lists the open tabs.";
    frame.error.hint = "Pass the url or tab of a web page instead.";

    return;
  }

  const store = (url && STORE_PAGE.test(url)) || /extensions gallery/i.test(message);
  const why = store ? "the extension store refuses injection even with host access" : HOST_ACCESS_REFUSED.test(message) ? "the extension has no host access to this page" : "a web page needs host access (host_permissions, or activeTab after a click on the extension)";
  const further = store ? "" : HOST_ACCESS_REFUSED.test(message) && target.projectPath && target.browser ? popupPermissionClause(target.projectPath, target.browser) : "";
  const unnamed = url ? "" : " One of the extension's own pages is read with its surface context instead (context: \"options\", \"popup\", \"side-panel\" or \"newtab\").";

  frame.hint = `The tab is open, but ${browser} refused to script it, so nothing ran there: ${why}. ${read} reads it over the debugger protocol when the session records a debugger port, so keep the manifest as it is.${further || unnamed}`;
  frame.error.hint = `Read the page with ${read}.`;
}
