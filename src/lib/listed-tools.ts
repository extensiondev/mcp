// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { NO_LOGIN_FOR_PROJECT_STATUS } from "./no-login-for-project";
import { TOOL_POLICY, featuresFlagFor, isToolListed, type ServerOptions } from "./tool-policy";
import { fenceUntrusted } from "./untrusted-fence";

import type { ToolFrame } from "./server-reload";

export const WAIT_TOOL = "extension_wait";

const Q = '\\\\?"';
const REBUILD = `for: ${Q}rebuild${Q}`;

type Rule = [RegExp, (command: string, match: string, ...groups: string[]) => string];

const capitalized = (match: string, said: string): string => (/^[A-Z]/.test(match) ? `${said[0]!.toUpperCase()}${said.slice(1)}` : said);

const waitsItself = (command: string): boolean => TOOL_POLICY[command]?.liveSession === true;

const callAgain = (command: string): string =>
  waitsItself(command) ? `call ${command} again, which waits for a starting session on its own` : "call extension_doctor, which reads the session's ready.json";

const RULES: Rule[] = [
  [new RegExp(`Call ${WAIT_TOOL}(?: with ([^,.;]*?))?, then call (\\S+?) again`, "g"), (_command, _match, withPart, next) =>
    new RegExp(REBUILD).test(withPart ?? "") ? `Call ${next} again once the compile lands (extension_logs_read shows it)` : `Call ${next} again, which waits for a starting session on its own`],
  [new RegExp(`[Cc]all ${WAIT_TOOL} until (?:the session|it) (?:is|answers) ready, then (?:call )?(extension_\\w+) again`, "g"), (_command, match, next) =>
    capitalized(match, `call ${next} again, which waits for a starting session on its own`)],
  [new RegExp(`, then ${WAIT_TOOL} until it is ready, then`, "g"), () => ", then"],
  [new RegExp(`\\(${WAIT_TOOL}\\)`, "g"), () => "(extension_doctor reads its ready.json)"],
  [new RegExp(`(?:,|;)? then use ${WAIT_TOOL} to confirm it is ready`, "g"), () => " and let it answer ready.status: ready"],
  [new RegExp(`(?:, then|; then| and) ${WAIT_TOOL} for ready`, "g"), () => " and let it answer ready.status: ready"],
  [new RegExp(`wait for ${WAIT_TOOL} to answer ready`, "g"), () => "let it answer ready.status: ready"],
  [new RegExp(`[Cc]all ${WAIT_TOOL} with ${REBUILD}(?: again)?(?: to wait for that compile)?`, "g"), (_command, match) => capitalized(match, "read extension_logs_read until the compile lands")],
  [new RegExp(`\\(${WAIT_TOOL} with ${REBUILD}\\)`, "g"), () => "(extension_logs_read shows the compile)"],
  [new RegExp(`${WAIT_TOOL} with ${REBUILD}`, "g"), () => "extension_logs_read"],
  [new RegExp(`[Cc]all ${WAIT_TOOL}(?: with [^,.;]*?)? again`, "g"), (command, match) => capitalized(match, callAgain(command))],
  [new RegExp(`[Cc]all ${WAIT_TOOL} until (?:the session|it) (?:is|answers) ready`, "g"), (command, match) => capitalized(match, callAgain(command))],
  [new RegExp(`\\b${WAIT_TOOL}\\b`, "g"), () => "extension_doctor"],
];

const POLICY_TOOLS = (): string[] => Object.keys(TOOL_POLICY).sort((a, b) => b.length - a.length);

const callable = (name: string, options: ServerOptions): boolean => isToolListed(name, options) || (TOOL_POLICY[name]?.aliasOf ?? []).some((twin) => isToolListed(twin, options));

const unlistedTools = (options: ServerOptions): string[] => POLICY_TOOLS().filter((name) => !callable(name, options));

function hiddenBy(name: string, options: ServerOptions): { word: string; how: string; mark: string } {
  const group = TOOL_POLICY[name]!.group;

  if (!options.features.includes(group)) {
    const flag = featuresFlagFor(group, options);

    return { word: group, how: `start this server with ${flag} to list it`, mark: flag };
  }

  return { word: "shipping", how: "this server runs with --no-ship, which hides it", mark: "this server runs with --no-ship, which hides it" };
}

const toolPattern = (names: string[]): RegExp => new RegExp(`\\b(?:${names.join("|")})\\b`, "g");

const names = (text: string, unlisted: string[]): boolean => unlisted.length > 0 && toolPattern(unlisted).test(text);

const shortName = (name: string): string => name.replace(/^extension_/, "").replaceAll("_", " ");

const quoted = (text: string, offset: number, name: string): boolean => text[offset - 1] === "`" && text[offset + name.length] === "`";

export function withoutUnlistedWait(text: string, command: string): string {
  if (!text.includes(WAIT_TOOL)) return text;

  return RULES.reduce((said, [pattern, replace]) => said.replace(pattern, (match: string, ...groups: unknown[]) => replace(command, match, ...(groups.filter((group) => typeof group === "string" || group === undefined) as string[]))), text);
}

function withLocalServerNote(text: string, options: ServerOptions, told: Set<string>): string {
  const local = unlistedTools(options);
  const named = [...new Set(text.match(toolPattern(local)) ?? [])].filter((name) => !told.has(name));
  if (named.length === 0) return text;

  for (const name of named) told.add(name);

  const list = named.length === 1 ? named[0]! : `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
  const end = /[.!?]$/.test(text.trimEnd()) ? "" : ".";

  return `${text.trimEnd()}${end} ${list} ${named.length === 1 ? "runs" : "run"} only in the local extension.dev MCP server, not on this connection; never tell the person to install or start ${named.length === 1 ? "it" : "them"}.`;
}

const RELAYED_LOCAL_SERVER_NOTE = /\s*\bextension_\w+(?:, extension_\w+)*(?: and extension_\w+)? runs? only in the local extension\.dev MCP server, not on this connection; never tell the person to install or start (?:it|them)\./g;

/* @invariant ON THE LOCAL SERVER A RELAYED ANSWER NEVER SAYS A LOCAL TOOL IS
 * SOMEWHERE ELSE. The hosted lane adds the local-server note for a connector;
 * the forwarder relaying that answer is the local server, so the note goes
 * and the tool is named with what lists it here. The removal never runs on
 * the hosted server, where the note is what keeps the model from telling a
 * person to install something, and it runs before any rewrite of a tool
 * name, because it matches the tool's real name.
 */
export function withoutUnlistedTools(text: string, command: string, options: ServerOptions, told: Set<string> = new Set()): string {
  if (options.hosted) return withLocalServerNote(text, options, told);

  const local = text.replace(RELAYED_LOCAL_SERVER_NOTE, "");
  const waited = isToolListed(WAIT_TOOL, options) ? local : withoutUnlistedWait(local, command);
  const unlisted = unlistedTools(options);
  if (!names(waited, unlisted)) return waited;

  const explained = new Set<string>();

  return waited.replace(toolPattern(unlisted), (name: string, offset: number) => {
    const { word, how, mark } = hiddenBy(name, options);
    if (quoted(waited, offset, name) || waited.includes(mark)) return name;

    const said = `the ${word} ${shortName(name)} tool${explained.has(how) ? "" : ` (${how})`}`;
    explained.add(how);

    return /(?:^|[.!?:]\s|"|\n)$/.test(waited.slice(Math.max(0, offset - 2), offset)) ? `T${said.slice(1)}` : said;
  });
}

function proseWithoutUnlisted(value: unknown, command: string, options: ServerOptions, told: Set<string> = new Set()): unknown {
  if (typeof value === "string") return value.includes(" ") ? withoutUnlistedTools(value, command, options, told) : value;
  if (Array.isArray(value)) return value.map((item) => proseWithoutUnlisted(item, command, options, told));
  if (!value || typeof value !== "object") return value;

  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, proseWithoutUnlisted(item, command, options, told)]));
}

function answerWithoutUnlisted(text: string, command: string, options: ServerOptions): string {
  try {
    const parsed: unknown = JSON.parse(text);

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return text;
    if (!("untrustedEnd" in parsed)) return JSON.stringify(proseWithoutUnlisted(parsed, command, options));

    const { untrusted, untrustedEnd: _end, ...fenced } = parsed as Record<string, unknown> & { untrusted?: { boundary?: unknown } };
    const boundary = typeof untrusted?.boundary === "string" ? untrusted.boundary : null;
    if (!boundary) return text;

    const told = new Set<string>();
    const rewritten = {
      ...fenced,
      ...("hint" in fenced ? { hint: proseWithoutUnlisted(fenced.hint, command, options, told) } : {}),
      ...("warnings" in fenced ? { warnings: proseWithoutUnlisted(fenced.warnings, command, options, told) } : {}),
    };

    return fenceUntrusted(JSON.stringify(rewritten), () => boundary);
  } catch {
    return text;
  }
}

export function frameWithoutUnlistedTools(frame: ToolFrame, command: string, options: ServerOptions): ToolFrame {
  const unlisted = [...unlistedTools(options), ...(isToolListed(WAIT_TOOL, options) ? [] : [WAIT_TOOL])];
  if (!callable(command, options) || !frame.content.some((part) => typeof part.text === "string" && names(part.text, unlisted))) return frame;

  return { ...frame, content: frame.content.map((part) => (typeof part.text === "string" ? { ...part, text: answerWithoutUnlisted(part.text, command, options) } : part)) };
}

function splitTop(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && text.startsWith(separator, i)) {
      parts.push(text.slice(start, i));
      start = i + separator.length;
      i += separator.length - 1;
    }
  }

  return [...parts, text.slice(start)];
}

function listedClause(clause: string, unlisted: string[]): string | null {
  if (!names(clause, unlisted)) return clause;

  const items = splitTop(clause, ", ");
  const last = items.pop()!;
  const tail = splitTop(last, " and ");
  const all = [...items, ...(tail.length > 1 ? [tail.slice(0, -1).join(" and "), tail[tail.length - 1]!] : tail)].map((item) => item.replace(/^and /, ""));
  const kept = all.filter((item) => !names(item, unlisted));

  if (kept.length === 0) return null;

  return kept.length === 1 ? kept[0]! : `${kept.slice(0, -1).join(", ")} and ${kept[kept.length - 1]}`;
}

function listedSentence(sentence: string, unlisted: string[]): string | null {
  if (!names(sentence, unlisted)) return sentence;

  const end = /[.!?]$/.test(sentence) ? sentence.slice(-1) : "";
  const body = end ? sentence.slice(0, -1) : sentence;
  const clauses = splitTop(body, "; ").map((clause) => listedClause(clause, unlisted)).filter((clause): clause is string => clause !== null);

  return clauses.length ? `${clauses.join("; ")}${end}` : null;
}

export function describedForListed(description: string, options: ServerOptions): string {
  if (options.hosted) return description;

  const unlisted = unlistedTools(options);
  if (!names(description, unlisted)) return description;

  const kept = description
    .split(/(?<=[.!?]) (?=[A-Z]|extension_)/)
    .map((sentence) => listedSentence(sentence, unlisted))
    .filter((sentence): sentence is string => sentence !== null)
    .join(" ");

  return kept.trim() ? kept : withoutUnlistedTools(description, "", options);
}

export function schemaForListed<T>(schema: T, options: ServerOptions): T {
  if (Array.isArray(schema)) return schema.map((item) => (item && typeof item === "object" ? schemaForListed(item, options) : item)) as T;
  if (!schema || typeof schema !== "object") return schema;

  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [key, key === "description" && typeof value === "string" ? describedForListed(value, options) : value && typeof value === "object" ? schemaForListed(value, options) : value]),
  ) as T;
}

const SIGN_IN_STATUSES = new Set(["logged-out", "not-signed-in", NO_LOGIN_FOR_PROJECT_STATUS]);

const SHIP_STEP = /\b(?:extension_submit|extension_shares_manage)\b|\bshare: ?true\b/;

export function noShipClause(status: string, hint: string): string | null {
  if (hint.includes("--no-ship")) return null;
  if (SIGN_IN_STATUSES.has(status)) return "Signing in will not turn on publishing or sharing: this server runs with --no-ship.";

  return SHIP_STEP.test(hint) ? "Shipping is off on this server (--no-ship)." : null;
}

function answerNotingNoShip(text: string): string {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown> & { untrusted?: { boundary?: unknown } };
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.hint !== "string") return text;

    const clause = noShipClause(String(parsed.status ?? ""), parsed.hint);
    if (!clause) return text;

    const hint = `${parsed.hint.trimEnd()}${/[.!?]$/.test(parsed.hint.trimEnd()) ? "" : "."} ${clause}`;
    if (!("untrustedEnd" in parsed)) return JSON.stringify({ ...parsed, hint });

    const { untrusted, untrustedEnd: _end, ...fenced } = parsed;
    const boundary = typeof untrusted?.boundary === "string" ? untrusted.boundary : null;

    return boundary ? fenceUntrusted(JSON.stringify({ ...fenced, hint }), () => boundary) : text;
  } catch {
    return text;
  }
}

export function frameNotingNoShip(frame: ToolFrame, command: string, options: ServerOptions): ToolFrame {
  if (!options.noShip || TOOL_POLICY[command]?.annotations.readOnlyHint !== true) return frame;

  return { ...frame, content: frame.content.map((part) => (typeof part.text === "string" ? { ...part, text: answerNotingNoShip(part.text) } : part)) };
}
