// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

/* @invariant A REFUSAL FOR WANT OF HOST ACCESS IS NAMED AS ONE, WITH THE
 * GRANT'S LIFETIME. Firefox answers "Missing host permission for the tab"
 * when the extension holds neither a host permission nor an activeTab grant
 * for the tab, and Firefox drops an activeTab grant when the tab reloads,
 * where Chrome kept it in the same walk (ledger 1540). The answer says the
 * grant is per tab, ends on navigation, and that this server cannot read it.
 */
export const HOST_ACCESS_REFUSED = /missing host permission/i;

export const ACTIVE_TAB_LIFETIME =
  "An activeTab grant covers only the tab the person clicked the toolbar button on and ends when that tab navigates; Firefox also ends it when the tab reloads (Chrome kept it through a reload in testing), and this server cannot read whether a tab holds it.";

export function hostAccessCause(browser: string): string {
  return `${browser} refused the call because the extension holds no host permission and no activeTab grant for that tab. ${ACTIVE_TAB_LIFETIME} To restore it, ask the person to click the extension's toolbar button on that tab again, or add a host permission for the site to the manifest.`;
}

export function contextWords(context: string): string {
  return context === "background" ? "the extension's background" : `the extension's ${context.replace("-", " ")} page`;
}
