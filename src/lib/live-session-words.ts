// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

/* @invariant A TOOL THAT NEEDS A LIVE SESSION SAYS SO BEFORE THE FIRST CALL.
 * A cold read of storage or an element answered E_SESSION_NOT_FOUND, and
 * the agent learned only then to call extension_dev and read again, one
 * extra round trip every take (ledger 1965). Every tool the policy marks
 * liveSession, and every twin of one, carries this clause in its
 * description. It names a running session, not a dev one, because the same
 * tools act on an extension_start session too. The tool itself never starts
 * a browser.
 */
export const LIVE_SESSION_CLAUSE = "Needs a running session; extension_dev starts one.";
