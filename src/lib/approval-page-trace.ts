// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export interface ApprovalPageTrace {
  openedAt: string | null;
  openedBy?: string;
  openCount: number;
  signedOutAt?: string;
  blockedAt?: string;
  blockedAs?: BlockedAs;
  blockedCount?: number;
}

export type BlockedAs = "not-a-member" | "unchecked" | "read-only" | "owner-required" | "admin-required" | "requester-required";

const BLOCKED_WORDS: Record<BlockedAs, string> = {
  "not-a-member": "not a member of this workspace",
  unchecked: "its role in this workspace could not be read",
  "read-only": "a read-only member",
  "owner-required": "this needs a workspace owner",
  "admin-required": "this needs a workspace owner or admin",
  "requester-required": "this needs the account that asked for it",
};

const APPROVERS: Record<string, string> = { owner: "a workspace owner", admin: "a workspace owner or admin", member: "a workspace member" };

export function approverOf(role: unknown): string | undefined {
  return typeof role === "string" ? APPROVERS[role] : undefined;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export function readPageTrace(raw: unknown): ApprovalPageTrace | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const row = raw as Record<string, unknown>;
  const openedAt = text(row.openedAt);
  const openedBy = text(row.openedBy);
  const signedOutAt = text(row.signedOutAt);
  const count = Number(row.openCount);
  const blockedAt = text(row.blockedAt);
  const blockedAs = text(row.blockedAs);
  const blockedCount = Number(row.blockedCount);

  return {
    openedAt: openedAt || null,
    ...(openedBy ? { openedBy } : {}),
    openCount: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
    ...(signedOutAt ? { signedOutAt } : {}),
    ...(blockedAt ? { blockedAt } : {}),
    ...(blockedAt && blockedAs in BLOCKED_WORDS ? { blockedAs: blockedAs as BlockedAs } : {}),
    ...(blockedAt && Number.isFinite(blockedCount) && blockedCount > 0 ? { blockedCount: Math.floor(blockedCount) } : {}),
  };
}

function blockedSentence(trace: ApprovalPageTrace & { blockedAt: string }, approverRole: unknown): string {
  const notes = [trace.blockedCount && trace.blockedCount > 1 ? `${trace.blockedCount} times` : "", trace.blockedAs ? `most recent: ${BLOCKED_WORDS[trace.blockedAs]}` : ""].filter(Boolean);
  const said = notes.length ? ` (${notes.join("; ")})` : "";
  const approver = approverOf(approverRole);
  const signIn =
    trace.blockedAs === "requester-required"
      ? "sign in as the account that asked for it"
      : approver
        ? `sign in as ${approver} of this workspace`
        : "sign in with an account that can decide it in this workspace";

  return ` An account that cannot decide this had the approval page open at ${trace.blockedAt}${said}; that is a hint from a page view, not proof of who clicked, since anyone with the link can open it. Nothing was decided: ask the person to ${signIn} and open the link again.`;
}

export function pageTraceSentence(trace: ApprovalPageTrace | null, approverRole?: unknown): string {
  if (!trace) return "";

  const signedOut = trace.signedOutAt ? ` It was last shown signed out at ${trace.signedOutAt}.` : "";

  if (trace.blockedAt) {
    const blocked = blockedSentence({ ...trace, blockedAt: trace.blockedAt }, approverRole);
    const who = trace.openedBy ? ` by ${trace.openedBy}` : "";
    const opened = trace.openedAt ? ` An account that can decide it last had the page open${who} at ${trace.openedAt}, and no decision was recorded.` : "";

    return `${blocked}${opened}${signedOut}`;
  }

  if (!trace.openedAt) {
    return ` Nobody has had the approval page open while signed in since it was asked for.${signedOut} If the person says they approved it, the click never reached the platform: ask them to open the link, sign in if asked, and press Approve.`;
  }

  const who = trace.openedBy ? ` by ${trace.openedBy}` : "";
  const times = trace.openCount > 1 ? ` (${trace.openCount} times)` : "";

  return ` The approval page was last open${who} at ${trace.openedAt}${times}, and no decision was recorded.${signedOut} If the person says they approved it, the click did not count: ask them to open the link again and press Approve.`;
}
