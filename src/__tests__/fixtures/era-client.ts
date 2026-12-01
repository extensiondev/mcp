// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { Client, InMemoryTransport, type ClientOptions } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { createServer } from "../../index";
import { watchClientRoots } from "../../lib/client-roots";

import type { Server } from "@modelcontextprotocol/server";

/* @invariant THE TABLE SAYS WHAT EACH ERA DOES DIFFERENTLY, SO NO CELL SKIPS
 * IN SILENCE. `opens` is the request that opens the connection and carries
 * the server's identity, capabilities and instructions. `cacheFields` is
 * whether a list or a read answers ttlMs and cacheScope, which only revision
 * 2026-07-28 has. `listChanged` is how a list change reaches the client:
 * unsolicited on the 2025 revisions, and only on a subscriptions/listen
 * stream the client opened on 2026-07-28. `resultType` is the wire field
 * every 2026-07-28 result carries and no 2025 result does.
 */
export const ERAS = [
  { era: "legacy", revision: "2025-11-25", opens: "initialize", cacheFields: false, listChanged: "unsolicited", resultType: undefined },
  { era: "modern", revision: "2026-07-28", opens: "server/discover", cacheFields: true, listChanged: "subscriptions/listen", resultType: "complete" },
] as const;

export type Era = (typeof ERAS)[number]["era"];

export type Wire = { id?: string | number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } };

export type EraConnection = Awaited<ReturnType<typeof connectEra>>;

/* @invariant ONE CONNECT HELPER, THE ERA IS AN ARGUMENT. The server side is
 * the entry's own shape: serveStdio reads the opening message and asks the
 * factory for a server of that era, here over a linked in-memory pair where
 * the entry uses the process's stdio. A legacy client opens with initialize
 * and a modern one is pinned to revision 2026-07-28, so a server that stops
 * answering server/discover fails the connect and never falls back.
 * `answered` reads what the server wrote for a method, the only place the
 * wire-only fields a client strips (resultType) can be seen.
 */
export async function connectEra(era: Era, { server = createServer, client: clientOptions = {} }: { server?: () => Server; client?: ClientOptions } = {}) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const asked = new Map<string | number, string>();
  const wrote: Wire[] = [];
  const ask = clientSide.send.bind(clientSide);
  const write = serverSide.send.bind(serverSide);

  clientSide.send = async (message, options) => {
    const request = message as Wire;

    if (request.id !== undefined && request.method) asked.set(request.id, request.method);

    return ask(message, options);
  };

  serverSide.send = async (message, options) => {
    wrote.push(message as Wire);

    return write(message, options);
  };

  const served = serveStdio(
    ({ era: opened }) => {
      const built = server();

      watchClientRoots(built, opened);

      return built;
    },
    { transport: serverSide },
  );
  const { revision } = ERAS.find((row) => row.era === era)!;
  const client = new Client({ name: `${era}-probe`, version: "0.0.0" }, { ...clientOptions, versionNegotiation: { mode: era === "legacy" ? "legacy" : { pin: revision } } });

  await client.connect(clientSide);

  return {
    client,
    wrote,
    answered: (method: string) => wrote.filter((message) => message.id !== undefined && asked.get(message.id) === method).pop()?.result,
    close: () => served.close(),
  };
}

export async function toolListChanges({ client }: Pick<EraConnection, "client">): Promise<string[]> {
  const heard: string[] = [];

  client.setNotificationHandler("notifications/tools/list_changed", async () => {
    heard.push("tools/list_changed");
  });

  if (client.getProtocolEra() === "modern") await client.listen({ toolsListChanged: true });

  return heard;
}
