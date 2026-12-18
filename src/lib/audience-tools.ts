// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  AUDIENCE_ENGINES,
  AUDIENCE_READ_TOOL,
  RELEASE_TOOL,
  SEND_TO_STORE_TOOL,
  SHARES_READ_TOOL,
  SHARE_TOOL,
  WITHDRAW_TOOL,
  isAudienceView,
  releaseRequestOf,
  withdrawDestinations,
  type AudienceView,
} from "./audience-bodies";
import { envelope } from "./envelope";
import { fenceUntrusted } from "./untrusted-fence";

import type { ToolFrame } from "./server-reload";

type Args = Record<string, unknown>;

export function viewHandler(name: string): (args: Args) => Promise<string> {
  return async () => {
    throw new Error(`${name} is answered by the engine its route names`);
  };
}

const ENGINES: ReadonlySet<string> = new Set(AUDIENCE_ENGINES);

export function isAudienceEngine(name: string): boolean {
  return ENGINES.has(name);
}

function refused(command: string, message: string, hint: string, value: Args = {}): string {
  return envelope({
    ok: false,
    command,
    status: "bad-request",
    error: { code: "E_INPUT_VALIDATION", name: "AudienceInput", message: `${message} Nothing ran.` },
    hint,
    value,
  });
}

export const AUDIENCE_VIEW_REFUSALS: Readonly<Record<AudienceView, (args: Args) => string | null>> = Object.freeze({
  [SHARE_TOOL]: (args: Args) => {
    const action = typeof args.action === "string" && args.action ? args.action : "create";

    if (action === "extend" && !(typeof args.link === "string" && args.link.trim())) {
      return refused(SHARE_TOOL, "extend needs link, the preview link's gen_ id or URL.", "extension_shares_read lists the links with their ids.");
    }

    return null;
  },
  [RELEASE_TOOL]: (args: Args) => {
    if (typeof args.raiseVersion === "string" && args.raiseVersion.trim()) return null;

    const read = releaseRequestOf(args);

    return read.ok ? null : refused(RELEASE_TOOL, read.message, 'extension_audience_read names the newest release build and each channel and store; call extension_release {buildId, channel, stores?, audience?}.');
  },
  [SEND_TO_STORE_TOOL]: () => null,
  [WITHDRAW_TOOL]: (args: Args) => {
    const named = withdrawDestinations(args);

    if (named.length === 1) return null;

    return refused(
      WITHDRAW_TOOL,
      named.length ? `A withdraw takes one destination, and this call named ${named.join(" and ")}.` : "A withdraw names one destination: channel, store or link.",
      "Call extension_withdraw once per destination; extension_audience_read lists the channels and stores, extension_shares_read the links.",
      { named },
    );
  },
  [AUDIENCE_READ_TOOL]: () => null,
});

/* @invariant AN ANSWER NAMES ONLY THE AUDIENCE TOOLS AN AGENT CAN CALL. The
 * engines behind the audience tools keep their platform names, and the
 * hosted lane serves them under those names to every forwarder older than
 * 13.0.0, so its answers can still name extension_submit or
 * extension_release_promote. An answer bound for an agent of this server
 * names, in each old name's place, the audience tool that does that act now,
 * read from the action the same sentence names; a name with no action named
 * takes the tool that does its default act.
 */
const ACTION_NAMED = /action:\s*\\?["']?([a-z][a-z-]*)/;

const TO_NEW: Readonly<Record<string, (action: string) => string>> = Object.freeze({
  extension_publish: () => SHARE_TOOL,
  extension_shares_manage: (action) => (action === "revoke" ? WITHDRAW_TOOL : SHARE_TOOL),
  extension_shares: (action) => (action === "revoke" ? WITHDRAW_TOOL : action === "create" || action === "extend" ? SHARE_TOOL : SHARES_READ_TOOL),
  extension_release_promote: (action) => (action === "rollback" ? WITHDRAW_TOOL : RELEASE_TOOL),
  extension_release_read: () => AUDIENCE_READ_TOOL,
  extension_release_status: () => AUDIENCE_READ_TOOL,
  extension_release_destinations: () => RELEASE_TOOL,
  extension_submission_read: (action) => (action === "status" ? AUDIENCE_READ_TOOL : SEND_TO_STORE_TOOL),
  extension_submit_read: (action) => (action === "status" ? AUDIENCE_READ_TOOL : SEND_TO_STORE_TOOL),
  extension_submit_check: (action) => (action === "cancel" ? WITHDRAW_TOOL : SEND_TO_STORE_TOOL),
  extension_submit: (action) => (action === "cancel" ? WITHDRAW_TOOL : action === "status" ? AUDIENCE_READ_TOOL : SEND_TO_STORE_TOOL),
});

export const OLD_AUDIENCE_NAMES: readonly string[] = Object.keys(TO_NEW);

export const RETIRED_AUDIENCE_TOOLS: ReadonlyArray<readonly [string, readonly string[], string?]> = Object.freeze([
  ["extension_publish", [SHARE_TOOL]],
  ["extension_release_promote", [RELEASE_TOOL, WITHDRAW_TOOL]],
  ["extension_release_read", [AUDIENCE_READ_TOOL], `its history: \`${AUDIENCE_READ_TOOL} {history: true}\``],
  ["extension_shares_manage", [SHARE_TOOL, WITHDRAW_TOOL]],
  ["extension_submission_read", [SEND_TO_STORE_TOOL, AUDIENCE_READ_TOOL]],
  ["extension_submit", [SEND_TO_STORE_TOOL, WITHDRAW_TOOL]],
  ["extension_submit_check", [SEND_TO_STORE_TOOL]],
] as const);

const OLD_PATTERN = `\\b(${OLD_AUDIENCE_NAMES.join("|")})\\b(?![.-][a-z])(\\s*[({][^(){}]*[)}])?`;

const OLD_NAME = new RegExp(OLD_PATTERN, "g");

const NAMES_OLD = new RegExp(OLD_PATTERN);

export function audienceToolFor(name: string, action = ""): string | null {
  return TO_NEW[name]?.(action) ?? null;
}

export function withAudienceNames(text: string): string {
  if (!NAMES_OLD.test(text) || OLD_AUDIENCE_NAMES.includes(text)) return text;

  return text.replace(OLD_NAME, (_match, name: string, call: string | undefined) => `${audienceToolFor(name, ACTION_NAMED.exec(call ?? "")?.[1] ?? "")}${call ?? ""}`);
}

const CALL_KEYS = ["args", "arguments"] as const;

function renamedCall(row: Args): Args {
  const key = ["tool", "useTool"].find((field) => typeof row[field] === "string" && OLD_AUDIENCE_NAMES.includes(row[field] as string));
  if (!key) return row;

  const inner = CALL_KEYS.map((field) => row[field]).find((value): value is Args => Boolean(value) && typeof value === "object" && !Array.isArray(value));
  const action = typeof inner?.action === "string" ? inner.action : "";

  return { ...row, [key]: audienceToolFor(row[key] as string, action) };
}

function renamed(value: unknown): unknown {
  if (typeof value === "string") return withAudienceNames(value);
  if (Array.isArray(value)) return value.map(renamed);
  if (!value || typeof value !== "object") return value;

  return Object.fromEntries(Object.entries(renamedCall(value as Args)).map(([key, inner]) => [key, renamed(inner)]));
}

export function answerWithAudienceNames(text: string): string {
  if (!NAMES_OLD.test(text)) return text;

  try {
    const parsed: unknown = JSON.parse(text);

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return text;
    if (!("untrustedEnd" in parsed)) return JSON.stringify(renamed(parsed));

    const { untrusted, untrustedEnd: _end, ...fenced } = parsed as Args & { untrusted?: { boundary?: unknown } };
    const boundary = typeof untrusted?.boundary === "string" ? untrusted.boundary : null;
    if (!boundary) return text;

    const rewritten = {
      ...fenced,
      ...("hint" in fenced ? { hint: renamed(fenced.hint) } : {}),
      ...("warnings" in fenced ? { warnings: renamed(fenced.warnings) } : {}),
    };

    return fenceUntrusted(JSON.stringify(rewritten), () => boundary);
  } catch {
    return text;
  }
}

const RETIRED_MARK = '"status":"unknown-tool"';

export function frameWithAudienceNames(frame: ToolFrame, command: string, platform: boolean): ToolFrame {
  if (!platform && !isAudienceView(command)) return frame;
  if (!frame.content.some((part) => typeof part.text === "string" && NAMES_OLD.test(part.text) && !part.text.includes(RETIRED_MARK))) return frame;

  return { ...frame, content: frame.content.map((part) => (typeof part.text === "string" ? { ...part, text: answerWithAudienceNames(part.text) } : part)) };
}

/* @invariant A FORWARDER OLDER THAN THE AUDIENCE TOOLS HEARS THE NAMES IT
 * LISTS. A 12.x forwarder lists extension_publish, extension_submit and the
 * other tools 13.0.0 replaced, so an answer the hosted lane words in the new
 * names is handed to it with each new name turned back into the old tool
 * that does the same act, read from the arguments the same sentence names.
 */
const TO_OLD: Readonly<Record<string, (call: string) => string>> = Object.freeze({
  [SHARE_TOOL]: (call: string) => (/kind:\s*\\?["']?preview|action:\s*\\?["']?extend/.test(call) ? "extension_shares_manage" : "extension_publish"),
  [RELEASE_TOOL]: () => "extension_release_promote",
  [SEND_TO_STORE_TOOL]: () => "extension_submit",
  [WITHDRAW_TOOL]: (call: string) => (/\bstore:/.test(call) ? "extension_submit" : /\bchannel:/.test(call) ? "extension_release_promote" : "extension_shares_manage"),
  [AUDIENCE_READ_TOOL]: () => "extension_release_read",
});

const NEW_PATTERN = `\\b(${Object.keys(TO_OLD).join("|")})\\b(?![.-][a-z])(\\s*[({][^(){}]*[)}])?`;

const NEW_NAME = new RegExp(NEW_PATTERN, "g");

function oldNamed(value: unknown): unknown {
  if (typeof value === "string") return Object.keys(TO_OLD).includes(value) ? TO_OLD[value]!("") : value.replace(NEW_NAME, (_match, name: string, call: string | undefined) => `${TO_OLD[name]!(call ?? "")}${call ?? ""}`);
  if (Array.isArray(value)) return value.map(oldNamed);
  if (!value || typeof value !== "object") return value;

  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, oldNamed(inner)]));
}

export function withOldAudienceNames<T>(answer: T): T {
  const named = oldNamed(answer);

  return JSON.stringify(named) === JSON.stringify(answer) ? answer : (named as T);
}
