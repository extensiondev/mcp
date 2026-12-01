// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { fileURLToPath } from "node:url";

import { CLIENT_CAPABILITIES_META_KEY, inputRequired, inputResponse, type InputRequiredResult, type Server, type ServerContext } from "@modelcontextprotocol/server";

const ROOTS_INPUT = "clientRoots";
const modern = new WeakMap<Server, { settled: boolean }>();

let reported: string[] | null = null;

export const clientDirs = {
  cwd: (): string => process.cwd(),
};

export function setClientRoots(uris: unknown[] | null): void {
  if (!uris) {
    reported = null;

    return;
  }

  reported = uris
    .map((uri) => {
      try {
        return typeof uri === "string" && uri.startsWith("file:") ? fileURLToPath(uri) : "";
      } catch {
        return "";
      }
    })
    .filter(Boolean);
}

/* @invariant THE CLIENT'S DIRECTORY ONLY EVER NARROWS AN UNNAMED CALL. When a
 * call names no project and several logins are stored, the one directory the
 * client works in (its single MCP root, or the stdio server's working
 * directory when the client reports no roots) may name the project through
 * its GitHub origin. Two roots name no one directory, so they name nothing.
 */
export function clientRoots(): string[] {
  return reported ? [...reported] : [];
}

export function clientProjectDir(): string | null {
  if (reported) return reported.length === 1 ? (reported[0] ?? null) : null;

  return clientDirs.cwd() || null;
}

/* @invariant A SERVER LEARNS ITS CLIENT'S FOLDERS THE WAY THE CONNECTION'S
 * REVISION ALLOWS, AND ONLY FROM A CLIENT THAT OFFERS THEM. A 2025 connection
 * is asked with roots/list once it opens and again on every
 * notifications/roots/list_changed. Revision 2026-07-28 has no request from
 * server to client and no such notification: there the folders ride a tool
 * call, as a roots/list input request the client answers on its retry. So a
 * watched modern server answers a tool call with that one input request
 * until a retry comes back, asks only a client whose request declares the
 * roots capability, and keeps what it heard for the rest of the connection.
 * A retry that carries no roots settles the question too: the call runs on
 * the working directory and the client is not asked again. A server nobody
 * watches (the hosted lane, a test) never asks.
 */
export function watchClientRoots(server: Server, era: "legacy" | "modern" = "legacy"): void {
  if (era === "modern") {
    modern.set(server, { settled: false });

    return;
  }

  const refresh = async () => {
    if (!server.getClientCapabilities()?.roots) return;

    try {
      const listed = await server.listRoots();
      setClientRoots(listed.roots.map((root) => root.uri));
    } catch {
      setClientRoots(null);
    }
  };

  const previous = server.oninitialized;

  server.oninitialized = () => {
    previous?.();
    void refresh();
  };

  server.setNotificationHandler("notifications/roots/list_changed", refresh);
}

export function clientRootsRequest(server: Server, call: Pick<ServerContext["mcpReq"], "envelope" | "inputResponses">): InputRequiredResult | null {
  const state = modern.get(server);
  if (!state || state.settled) return null;

  if (call.inputResponses) {
    const answered = inputResponse(call.inputResponses, ROOTS_INPUT);

    state.settled = true;
    if (answered.kind === "roots") setClientRoots(answered.roots.map((root) => (root as { uri?: unknown } | null)?.uri));

    return null;
  }

  const capabilities = (call.envelope as Record<string, { roots?: unknown } | undefined> | undefined)?.[CLIENT_CAPABILITIES_META_KEY];

  return capabilities?.roots ? inputRequired({ inputRequests: { [ROOTS_INPUT]: inputRequired.listRoots() } }) : null;
}
