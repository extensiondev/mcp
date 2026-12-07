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

let connected: ClientId | null = null;

export function clientIdFromName(name: unknown): ClientId | null {
  if (typeof name !== "string") return null;

  const lowered = name.trim().toLowerCase();

  return CLIENT_NAMES.find(([pattern]) => pattern.test(lowered))?.[1] ?? null;
}

export function noteConnectedClient(name: unknown): void {
  connected = clientIdFromName(name);
}

export function noteClientOfCall<Call extends { envelope?: unknown }>(server: Pick<Server, "getClientVersion">, call: Call): Call {
  const sent = isRow(call.envelope) && isRow(call.envelope[CLIENT_INFO_META_KEY]) ? call.envelope[CLIENT_INFO_META_KEY].name : undefined;

  noteConnectedClient(sent ?? server.getClientVersion()?.name);

  return call;
}

export function connectedClient(): ClientId | null {
  return connected;
}
