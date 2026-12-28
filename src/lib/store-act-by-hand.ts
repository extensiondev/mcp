// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export const STORE_ACT_NOT_ON_LANE_CODE = "STORE_ACT_NOT_ON_LANE";

export interface StoreActByHand {
  handPath?: string;
  handUrl?: string;
}

export interface ByHandStep {
  kind: "dashboard";
  say: string;
  url: string | null;
}

export interface ByHandFields {
  owner: "store";
  handPath?: string;
  handUrl?: string;
  sayToPerson: string;
  nextStep: ByHandStep;
}

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const closed = (sentence: string): string => (!sentence || /[.!?]$/.test(sentence) ? sentence : `${sentence}.`);

export function offLaneHandOf(code: unknown, body: unknown): StoreActByHand | null {
  if (str(code) !== STORE_ACT_NOT_ON_LANE_CODE) return null;

  const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const handPath = str(row.handPath);
  if (!handPath) return null;

  const handUrl = str(row.handUrl);

  return { handPath, ...(handUrl ? { handUrl } : {}) };
}

const OFF_LANE_TRUTHS: Record<string, Record<string, string>> = {
  firefox: {
    publish: 'Firefox has no publish act; Mozilla reviews a Firefox version when it is submitted. Leave firefox out of publish, and submit the version with extension_submit (browsers: ["firefox"], dryRun: false).',
  },
};

export function offLaneTruthOf(code: unknown, body: unknown): string | null {
  if (str(code) !== STORE_ACT_NOT_ON_LANE_CODE) return null;

  const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};

  return OFF_LANE_TRUTHS[str(row.store)]?.[str(row.act)] ?? null;
}

/* @invariant A GROUP WORD IS NEVER SAID AS A PATH. The platform names a
 * by-hand act with one closed word, and its message already ends with that
 * group's sentence, so the word is never appended as "To do it now, ...". A
 * store-limit answer closes in the first person for chat, and a not-yet or
 * setup answer carries no link. A free-text path keeps the old append.
 */
export const HAND_GROUPS = ["ours", "store-limit", "not-yet", "setup"] as const;

const UNLINKED_GROUPS = new Set(["not-yet", "setup"]);

const STORE_LIMIT_CLOSE = "Once it is done, ask for the status again.";

const CHAT_CLOSE = "Tell me when it is done and I will read the new status.";

const isGroup = (path: string | undefined): boolean => (HAND_GROUPS as readonly string[]).includes(str(path));

export function byHandSentence(message: string, hand: StoreActByHand): string {
  const said = closed(str(message));

  if (isGroup(hand.handPath)) return hand.handPath === "store-limit" && said.endsWith(STORE_LIMIT_CLOSE) ? `${said.slice(0, -STORE_LIMIT_CLOSE.length)}${CHAT_CLOSE}` : said;
  if (!hand.handPath || said.includes(hand.handPath)) return said;

  return `${said ? `${said} ` : ""}To do it now, ${hand.handPath}.`;
}

export function byHandFields(say: string, hand: StoreActByHand): ByHandFields {
  const handUrl = UNLINKED_GROUPS.has(str(hand.handPath)) ? "" : hand.handUrl;

  return {
    owner: "store",
    ...(hand.handPath ? { handPath: hand.handPath } : {}),
    ...(handUrl ? { handUrl } : {}),
    sayToPerson: say,
    nextStep: { kind: "dashboard", say, url: handUrl || null },
  };
}
