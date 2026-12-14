// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  matchesLogQuery,
  readLogEvents as engineReadLogEvents,
  type LogQuery,
} from "extension-develop/bridge";

import { engineProjectRoot } from "../lib/session-paths";

export { type LogQuery };

export function readLogEvents(
  projectPath: string,
  browser: string,
  query: LogQuery,
): ReturnType<typeof engineReadLogEvents> {
  return engineReadLogEvents(engineProjectRoot(projectPath), browser, query).filter(
    (event) => typeof (event as { type?: unknown }).type !== "string",
  ) as ReturnType<typeof engineReadLogEvents>;
}

export function readLogDropped(projectPath: string, browser: string): number {
  return engineReadLogEvents(engineProjectRoot(projectPath), browser, {}).reduce((sum, event) => {
    const record = event as { type?: unknown; dropped?: unknown };

    return record.type === "gap" && typeof record.dropped === "number" ? sum + record.dropped : sum;
  }, 0);
}

export interface LogsArgs {
  projectPath: string;
  browser?: string;
  level?: string;
  context?: string[] | string;
  signalsOnly?: boolean;
  since?: number;
  url?: string;
  tab?: number;
  follow?: boolean;
  followMs?: number;
  limit?: number;
  match?: string;
}

export function textMatcher(args: LogsArgs): ((event: unknown) => boolean) | null {
  const raw = String(args.match ?? "");
  if (!raw) return null;

  let pattern: RegExp | null = null;

  try {
    pattern = new RegExp(raw, "i");
  } catch {
    pattern = null;
  }

  const needle = raw.toLowerCase();

  return (event: unknown): boolean => {
    const record = (event ?? {}) as { message?: unknown; messageParts?: unknown };
    const parts = Array.isArray(record.messageParts) ? record.messageParts : [];
    const line = [record.message, ...parts]
      .map((part) => (typeof part === "string" ? part : part === undefined ? "" : JSON.stringify(part)))
      .filter(Boolean)
      .join(" ");

    return pattern ? pattern.test(line) : line.toLowerCase().includes(needle);
  };
}

export const ENGINE_STORAGE_KEYS = ["__extjsPendingErrors"];

export function isEngineStorageEcho(event: unknown): boolean {
  const record = (event ?? {}) as { message?: unknown; messageParts?: unknown };
  const parts = Array.isArray(record.messageParts) ? record.messageParts : [];
  const line = [record.message, ...parts].map((part) => (typeof part === "string" ? part : JSON.stringify(part) ?? "")).join(" ");

  return ENGINE_STORAGE_KEYS.some((key) => line.includes(key));
}

export function engineEchoNote(count: number): string | undefined {
  if (count === 0) return undefined;

  return `Left out ${count} line${count === 1 ? "" : "s"} the extension logged about ${ENGINE_STORAGE_KEYS.join(", ")}: the dev engine (Extension.js) writes that key to chrome.storage.local while its log channel connects, so the extension's storage.onChanged listener saw writes the extension never made.`;
}

export function makeFilter(args: LogsArgs): (event: unknown) => boolean {
  const level = String(args.level || "all").toLowerCase();
  const loggingOff = level === "off";
  const query = {
    context: args.context,
    level: loggingOff ? "all" : level,
    signalsOnly: Boolean(args.signalsOnly) || loggingOff,
    since: args.since,
    url: args.url,
    tab: args.tab,
  };

  const text = textMatcher(args);

  return (event: unknown): boolean => matchesLogQuery(event as never, query) && (!text || text(event));
}

export function isBrowserChannelEvent(event: unknown): boolean {
  const data = (event as { data?: { channel?: unknown } })?.data;

  return data?.channel === "browser";
}

export function browserEventBelongsTo(event: unknown, guestIds: string[]): boolean {
  if (!isBrowserChannelEvent(event)) return true;

  const url = String((event as { url?: unknown })?.url ?? "");

  return guestIds.some((id) => url.startsWith(`chrome-extension://${id}/`));
}

export function errorEventText(event: unknown): string {
  const ev = (event ?? {}) as { messageParts?: unknown[]; message?: unknown; errorName?: unknown };
  const parts = Array.isArray(ev.messageParts) ? ev.messageParts : null;
  let text = parts
    ? parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ")
    : typeof ev.message === "string"
      ? ev.message
      : "";
  if (!text.trim() && typeof ev.errorName === "string") text = ev.errorName;

  return text;
}

export type ErrorAuthor = "extension" | "page" | "unattributed";

const EXTENSION_ORIGIN = /\b(?:chrome|moz|safari-web|ms-browser)-extension:\/\//i;
const SCRIPT_URL = /\b(?:https?|file|blob):\/\/\S+/i;
const WINDOW_NOTICES = [/^ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i, /^Script error\.?$/i];

/* @invariant A CONTENT-CONTEXT ERROR COUNTS AGAINST THE EXTENSION ONLY WHEN
 * IT CAN BE TOLD APART FROM THE PAGE'S OWN (ledger 1987). The engine's
 * content relay listens for window error events, and a content script shares
 * its window with the page, so YouTube's own "ResizeObserver loop completed
 * with undelivered notifications" reached the log as context "content" and
 * console-errors-empty failed the extension for it. An error whose text or
 * source names an extension origin is the extension's; one whose stack
 * frames or uncaught-error source name only web scripts is the page's; a
 * window notice the browser raises with no stack and no source (a
 * ResizeObserver loop, a cross-origin "Script error.") is unattributed.
 * Anything else in the content context came through the content script's
 * own console, which the page cannot reach, and stays the extension's.
 */
export function errorAuthor(event: unknown): ErrorAuthor {
  const record = (event ?? {}) as { context?: unknown; url?: unknown };
  if (record.context !== "content") return "extension";

  const text = errorEventText(event);
  const url = typeof record.url === "string" ? record.url : "";
  if (EXTENSION_ORIGIN.test(text) || EXTENSION_ORIGIN.test(url)) return "extension";

  const [head = "", ...rest] = text.split(/\r?\n|\\n/);
  const frames = rest.filter((line) => SCRIPT_URL.test(line));
  if (frames.length) return "page";

  const first = head.trim();
  if (WINDOW_NOTICES.some((notice) => notice.test(first))) return "unattributed";
  if (/^Uncaught\b/.test(first) && SCRIPT_URL.test(url)) return "page";

  return "extension";
}

