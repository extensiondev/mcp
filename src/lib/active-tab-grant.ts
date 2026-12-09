// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { isChromiumFamily, isGeckoFamily } from "./browser-family";
import { announcedReloads, seenClicks } from "./local-state";
import { envIsHeadless } from "./launch-flags";
import { coveringMatches } from "./match-patterns";
import { findSessionInfo } from "./process-manager";
import { readBuiltManifest } from "./project-manifest";
import { resolveSessionBrowser } from "./session-browser";
import { readReadyContract } from "./stop-ended";

/* @invariant A REFUSAL FOR WANT OF HOST ACCESS IS NAMED AS ONE, WITH THE
 * GRANT'S LIFETIME. Firefox answers "Missing host permission for the tab"
 * when the extension holds neither a host permission nor an activeTab grant
 * for the tab, and Firefox drops an activeTab grant when the tab reloads,
 * where Chrome kept it in the same walk (ledger 1540). The answer says the
 * grant is per tab, ends on navigation, and that this server cannot read it.
 */
export const HOST_ACCESS_REFUSED = /missing host permission/i;

export const ACTIVE_TAB_LIFETIME =
  "The grant is per tab and ends when that tab navigates or closes (Firefox also ends it on a reload, which Chrome's grant survived in testing), and this server cannot read whether a tab holds it, so no answer says it does.";

export function clickRoute(browser: string, person: string): string {
  return isChromiumFamily(browser)
    ? `call extension_open with surface: "action", which sends Chrome's own toolbar click in a session this server launched (add no permission just to test), or ${person}`
    : person;
}

export function hostAccessCause(browser: string): string {
  return `${browser} refused the call because the extension holds no host permission and no activeTab grant for that tab. ${ACTIVE_TAB_LIFETIME} To restore it, ${clickRoute(browser, "ask the person to click the extension's toolbar button on that tab again")}. Add a host permission for the site only if the extension should reach it without a click.`;
}

export function contextWords(context: string): string {
  return context === "background" ? "the extension's background" : `the extension's ${context.replace("-", " ")} page`;
}

export function declaresActiveTab(projectPath: string, browser: string): boolean {
  const permissions = readBuiltManifest(projectPath, browser)?.manifest.permissions;

  return Array.isArray(permissions) && permissions.includes("activeTab");
}

/* @invariant A PAGE THE MANIFEST'S HOST PERMISSIONS COVER NEEDS NO GRANT, AND
 * NO WARNING SAYS IT DOES. The activeTab warning read activeTab alone, so a
 * popup whose executeScript had just worked under <all_urls> was told its
 * page calls fail (ledger 1595). A known page is checked against the built
 * manifest's patterns; with no known page only patterns for the whole web
 * count as covered, and narrower ones are named in the warning. Firefox MV3
 * and Safari let the person withhold a declared host permission, so there a
 * declared pattern is named, never counted as granted.
 */
export interface HostAccess {
  covered: boolean;
  unless: string;
}

export function hostAccess(projectPath: string, browser: string, page?: string | null): HostAccess {
  const manifest = readBuiltManifest(projectPath, browser)?.manifest;
  const mv2 = manifest?.manifest_version === 2;
  const declared = mv2 ? manifest?.permissions : manifest?.host_permissions;
  const patterns = (Array.isArray(declared) ? declared : []).filter((p): p is string => typeof p === "string" && (p === "<all_urls>" || p.includes("://")));
  const matching = page ? coveringMatches(patterns, page) : patterns;
  const wholeWeb = ["<all_urls>", "*://*/*"].some((p) => patterns.includes(p)) || ["http://*/*", "https://*/*"].every((p) => patterns.includes(p));
  const granted = isChromiumFamily(browser) || (isGeckoFamily(browser) && mv2);

  if (granted && (page ? matching.length > 0 : wholeWeb)) return { covered: true, unless: "" };

  const named = `${matching.slice(0, 3).join(", ")}${matching.length > 3 ? ` and ${matching.length - 3} more` : ""}`;

  return { covered: false, unless: matching.length > 0 ? `the browser granted the manifest's host permission for that page (${named}) or ` : "" };
}

/* @invariant A RELOAD AFTER A SOURCE EDIT IS NAMED AS THE END OF THE
 * PERSON'S GRANT, ONCE, BEFORE THE NEXT CALL THAT NEEDS IT. The dev session
 * reloads the extension when a source file changes, and that reload drops
 * every activeTab grant the person's toolbar click gave; the only trace was
 * a second "background ready" log line, so the agent's next popup eval
 * failed on host access and cost the person another click (ledger 1547).
 * The engine stamps each reload it applies in ready.json (reloadedAt,
 * reloadKind, reloadLabel); the first open, eval, inspect or screenshot
 * answer after a stamp from this run, for an extension that declares
 * activeTab, says when the extension reloaded and that the person has to
 * click again. Each reload is said once per session. Only a reload that
 * restarts the extension ends the grant: a page reload (reloadKind "page",
 * a popup, options or side panel page) leaves the runtime running, and the
 * popup still ran executeScript after one (ledger 1574), so it says nothing.
 * A content reload restarts the extension only for a static content script,
 * and a kind this server does not know is not asserted either way: both say
 * the grant may have ended.
 */
const RUNTIME_RESTARTS = new Set(["full", "background", "safari-resync"]);
const RUNTIME_KEEPS = new Set(["page"]);
const GRANT_READERS = new Set(["extension_open", "extension_eval", "extension_inspect", "extension_screenshot"]);

export function reloadEndedGrantNote(projectPath: string, browser: string): string | null {
  const contract = readReadyContract(projectPath, browser) as (Record<string, unknown> & { command?: string }) | null;
  if (!contract || contract.command !== "dev" || typeof contract.reloadedAt !== "string") return null;

  const reloadedMs = Date.parse(contract.reloadedAt);
  const startedMs = typeof contract.startedAt === "string" ? Date.parse(contract.startedAt) : Number.NaN;
  if (!Number.isFinite(reloadedMs) || (Number.isFinite(startedMs) && reloadedMs <= startedMs)) return null;
  if (!declaresActiveTab(projectPath, browser)) return null;

  const kind = typeof contract.reloadKind === "string" && contract.reloadKind ? contract.reloadKind : null;
  if (kind && RUNTIME_KEEPS.has(kind)) return null;

  const access = hostAccess(projectPath, browser);
  if (access.covered) return null;

  const key = `${path.resolve(projectPath)}|${browser}|${String(contract.runId ?? "")}`;
  if (announcedReloads().get(key) === contract.reloadedAt) return null;

  announcedReloads().set(key, contract.reloadedAt);

  const label = typeof contract.reloadLabel === "string" && contract.reloadLabel ? `: ${contract.reloadLabel}` : "";
  const what = kind ? `a ${kind} reload${label}` : `a reload of an unrecorded kind${label}`;

  const click = clickRoute(browser, "ask the person to click the extension's toolbar button on that tab again");
  const page = access.unless ? "a page the manifest's host permissions do not cover" : "the page";

  if (kind && RUNTIME_RESTARTS.has(kind)) {
    return `The extension reloaded at ${contract.reloadedAt} after a source edit (${what}), so any activeTab grant a toolbar click gave before then has ended. ${ACTIVE_TAB_LIFETIME} Before a host-gated call on ${page} (chrome.scripting.executeScript, tabs.captureVisibleTab), ${click}.`;
  }

  return `The extension reloaded at ${contract.reloadedAt} after a source edit (${what}), which may have restarted it and ended any activeTab grant a toolbar click gave before then. ${ACTIVE_TAB_LIFETIME} If a host-gated call on ${page} (chrome.scripting.executeScript, tabs.captureVisibleTab) fails on host access, ${click}.`;
}

export function reloadEndedGrantWarning(name: string, args: Record<string, unknown>): string | undefined {
  if (!GRANT_READERS.has(name)) return undefined;

  const projectPath = typeof args.projectPath === "string" && args.projectPath ? args.projectPath : null;
  if (!projectPath) return undefined;

  const { browser } = resolveSessionBrowser(projectPath, typeof args.browser === "string" && args.browser ? args.browser : undefined);

  return reloadEndedGrantNote(projectPath, browser) ?? undefined;
}

/* @invariant A POPUP THIS SERVER OPENED IS NEVER SAID TO FAIL WHILE AN
 * EARLIER CLICK MAY STILL GRANT ITS TAB. A popup an openPopup call opened
 * brings no activeTab grant of its own, yet the tab keeps the grant the
 * person's earlier toolbar click gave until it navigates or closes (Firefox
 * also on a reload), and Firefox's popup read the page with it while the
 * answer said its host-gated calls "fail here too" and told the agent to
 * interrupt the person for a click that had already happened (ledger 1581).
 * The words say the calls fail unless the tab still holds a grant from an
 * earlier click; when this session saw a click (the person's popup window,
 * or a simulated toolbar click) after the last reload that restarted the
 * extension, they name it and say the grant holds there unless the tab has
 * navigated since.
 */
function clickKey(projectPath: string, browser: string): string {
  const contract = readReadyContract(projectPath, browser) as (Record<string, unknown> | null);

  return `${path.resolve(projectPath)}|${browser}|${String(contract?.runId ?? "")}`;
}

export function rememberClickedPopup(targetId: string): void {
  seenClicks().set(`popup:${targetId}`, new Date().toISOString());
}

export function wasClickedPopup(targetId: string): boolean {
  return seenClicks().has(`popup:${targetId}`);
}

export function recordToolbarClick(projectPath: string, browser: string, at = new Date()): void {
  seenClicks().set(clickKey(projectPath, browser), at.toISOString());
}

function clickSeenAfterReload(projectPath: string, browser: string): string | null {
  const seen = seenClicks().get(clickKey(projectPath, browser));
  if (!seen) return null;

  const contract = readReadyContract(projectPath, browser) as (Record<string, unknown> | null);
  const reloadedMs = typeof contract?.reloadedAt === "string" ? Date.parse(contract.reloadedAt) : Number.NaN;
  const kind = typeof contract?.reloadKind === "string" ? contract.reloadKind : null;
  if (Number.isFinite(reloadedMs) && reloadedMs > Date.parse(seen) && !(kind && RUNTIME_KEEPS.has(kind))) return null;

  return seen;
}

export function unownedSession(projectPath: string, browser: string): "outside" | "profile-named" | null {
  const session = findSessionInfo(projectPath, browser);
  if (!session) return "outside";

  return session.customProfile === true ? "profile-named" : null;
}

/* @invariant A FIREFOX POPUP BUTTON THAT ASKS FOR A PERMISSION IS NAMED AS
 * THE PERSON'S CLICK WHERE THE AGENT MEETS IT (ledger 1840). Firefox runs
 * permissions.request only inside a user-input handler. The toolbar click
 * with user input (ledger 370) reaches only the onClicked of a popup-less
 * button in a build with a sidebar_action; on Firefox element verbs are
 * Chromium only and an eval click carries no user activation (ledger 1582).
 * Measured on headless Firefox, an eval click on a popup Enable button was
 * refused "may only be called from a user input handler" with the
 * extensions.webextOptionalPermissionPrompts pref set and without it, so the
 * pref is not offered as a way through. On Firefox, for a build with a
 * toolbar popup and a permission it can ask for, the popup copy in a tab,
 * the toolbarClick refusal, an eval that needs activation and a refusal for
 * want of host access say a person clicks it, in a headed window. Where the
 * session is one this server owns, the same sentence names grantPermissions
 * as the route to the granted state, and keeps the handler as the person's.
 */
const TOOLBAR_KEYS = ["action", "browser_action", "page_action"];

export function personWindow(projectPath: string, browser: string): string {
  const session = findSessionInfo(projectPath, browser);
  const headless = typeof session?.headless === "boolean" ? session.headless : envIsHeadless(process.env);
  const launcher = session?.command === "start" || session?.command === "preview" ? "extension_start" : "extension_dev";

  return headless ? `in a headed session (${launcher} {headless: false, replace: true})` : "in the session's window";
}

export function popupPermissionLimit(projectPath: string, browser: string): string | null {
  if (!isGeckoFamily(browser)) return null;

  const manifest = readBuiltManifest(projectPath, browser)?.manifest as Record<string, any> | undefined;
  if (!manifest || !TOOLBAR_KEYS.some((key) => typeof manifest[key]?.default_popup === "string" && manifest[key].default_popup)) return null;

  const askable = ["optional_permissions", "optional_host_permissions", ...(manifest.manifest_version === 3 ? ["host_permissions"] : [])];
  if (!askable.some((key) => Array.isArray(manifest[key]) && manifest[key].length > 0)) return null;

  const where = personWindow(projectPath, browser);
  const grant = unownedSession(projectPath, browser) === null ? " To test the granted state without that click, call extension_open with grantPermissions, which runs no handler." : "";

  return `On Firefox no tool clicks in the popup with user input, and a script click's permissions.request is refused ("may only be called from a user input handler"), so a person clicks it ${where}.${grant}`;
}

export function popupPermissionClause(projectPath: string, browser: string): string {
  const limit = popupPermissionLimit(projectPath, browser);

  return limit ? ` ${limit}` : "";
}

export function earlierGrantWords(projectPath: string, browser: string, unless = ""): string {
  const seen = clickSeenAfterReload(projectPath, browser);
  const ends = `navigates or closes${isGeckoFamily(browser) ? " or reloads" : ""}`;

  if (seen) {
    return `It brings no activeTab grant of its own, but this session saw a toolbar click at ${seen}, and that grant holds on the tab clicked until it ${ends}, so host-gated calls there work unless it has since.`;
  }

  return `It brings no activeTab grant of its own, so host-gated calls on the page fail unless ${unless}the tab still holds a grant from an earlier click by the person, which lasts until that tab ${ends}.`;
}
