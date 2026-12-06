// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { isChromiumFamily } from "./browser-family";
import { announcedReloads } from "./local-state";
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

export function simulatedClickRoute(browser: string): string {
  return isChromiumFamily(browser)
    ? ' On Chromium, extension_open surface: "popup" with toolbarClick: true simulates that click in a session this server launched, as a test step; a store user still clicks the button themselves.'
    : "";
}

export function hostAccessCause(browser: string): string {
  return `${browser} refused the call because the extension holds no host permission and no activeTab grant for that tab. ${ACTIVE_TAB_LIFETIME} To restore it, ask the person to click the extension's toolbar button on that tab again, or add a host permission for the site to the manifest.${simulatedClickRoute(browser)}`;
}

export function contextWords(context: string): string {
  return context === "background" ? "the extension's background" : `the extension's ${context.replace("-", " ")} page`;
}

export function declaresActiveTab(projectPath: string, browser: string): boolean {
  const permissions = readBuiltManifest(projectPath, browser)?.manifest.permissions;

  return Array.isArray(permissions) && permissions.includes("activeTab");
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

  const key = `${path.resolve(projectPath)}|${browser}|${String(contract.runId ?? "")}`;
  if (announcedReloads().get(key) === contract.reloadedAt) return null;

  announcedReloads().set(key, contract.reloadedAt);

  const label = typeof contract.reloadLabel === "string" && contract.reloadLabel ? `: ${contract.reloadLabel}` : "";
  const what = kind ? `a ${kind} reload${label}` : `a reload of an unrecorded kind${label}`;

  if (kind && RUNTIME_RESTARTS.has(kind)) {
    return `The extension reloaded at ${contract.reloadedAt} after a source edit (${what}), so any activeTab grant a toolbar click gave before then has ended. ${ACTIVE_TAB_LIFETIME} Before a host-gated call on the page (chrome.scripting.executeScript, tabs.captureVisibleTab), ask the person to click the extension's toolbar button on that tab again.${simulatedClickRoute(browser)}`;
  }

  return `The extension reloaded at ${contract.reloadedAt} after a source edit (${what}), which may have restarted it and ended any activeTab grant a toolbar click gave before then. ${ACTIVE_TAB_LIFETIME} If a host-gated call on the page (chrome.scripting.executeScript, tabs.captureVisibleTab) fails on host access, ask the person to click the extension's toolbar button on that tab again.${simulatedClickRoute(browser)}`;
}

export function reloadEndedGrantWarning(name: string, args: Record<string, unknown>): string | undefined {
  if (!GRANT_READERS.has(name)) return undefined;

  const projectPath = typeof args.projectPath === "string" && args.projectPath ? args.projectPath : null;
  if (!projectPath) return undefined;

  const { browser } = resolveSessionBrowser(projectPath, typeof args.browser === "string" && args.browser ? args.browser : undefined);

  return reloadEndedGrantNote(projectPath, browser) ?? undefined;
}
