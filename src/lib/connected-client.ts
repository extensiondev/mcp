// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CLIENT_INFO_META_KEY, type Server } from "@modelcontextprotocol/server";

import { isRow } from "./row";

import type { ClientId } from "../clients/index";

const CLIENT_NAMES: ReadonlyArray<[RegExp, ClientId]> = [
  [/claude[-_ ]?code/, "claude-code"],
  [/codex/, "codex"],
  [/cursor|grok/, "cursor"],
  [/visual[-_ ]?studio[-_ ]?code|^vs[-_ ]?code/, "vscode"],
  [/antigravity/, "antigravity"],
  [/kiro/, "kiro"],
  [/devin|windsurf/, "devin"],
  [/goose/, "goose"],
  [/opencode/, "opencode"],
  [/^amp\b/, "amp"],
];

/* @invariant THE CLIENT THAT CONNECTED IS ONE FACT FOR THE WHOLE PROCESS.
 * A reload runs a newer build's dispatcher as a fresh module instance in
 * this same process, so the client is kept on globalThis under a registered
 * symbol, never in this module's own scope: every loaded generation reads
 * the one value the initialize handshake or the latest call set. Cursor
 * sends no per-call clientInfo, and after its server reloaded in place the
 * doctor lost the client and fell back to the generic recipe (ledger 1681).
 */
const CONNECTED = Symbol.for("extension.dev/mcp connected client");

type ClientHolder = { [CONNECTED]?: ClientId | null };

const holder = globalThis as ClientHolder;

export function clientIdFromName(name: unknown): ClientId | null {
  if (typeof name !== "string") return null;

  const lowered = name.trim().toLowerCase();

  return CLIENT_NAMES.find(([pattern]) => pattern.test(lowered))?.[1] ?? null;
}

export function noteConnectedClient(name: unknown): void {
  holder[CONNECTED] = clientIdFromName(name);
}

export function noteClientOfCall<Call extends { envelope?: unknown }>(server: Pick<Server, "getClientVersion">, call: Call): Call {
  const sent = isRow(call.envelope) && isRow(call.envelope[CLIENT_INFO_META_KEY]) ? call.envelope[CLIENT_INFO_META_KEY].name : undefined;

  noteConnectedClient(sent ?? server.getClientVersion()?.name);

  return call;
}

export function connectedClient(): ClientId | null {
  return holder[CONNECTED] ?? null;
}
