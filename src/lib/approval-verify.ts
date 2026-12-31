// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { endingGrantMatches, isEndingScope } from "./link-ending";
import {
  APPROVAL_DECLINED_STATUS,
  APPROVAL_EXPIRED_STATUS,
  APPROVAL_REJECTED_STATUS,
  APPROVAL_REVOKED_STATUS,
  approvalStepLink,
  pendingApproval,
} from "./approval-outcome";
import { loginRefusedOnApproval } from "./approval-login";
import { approverOf, pageTraceSentence, readPageTrace } from "./approval-page-trace";
import { mintedProjectMatches } from "./approval-record";
import { linesSentence, presentableActions, readLines } from "./approval-lines";
import { readTokenClaims } from "./credential-source";
import { bearerHeaders } from "./request-fetch";
import { tokenProjectIdentity } from "./project-identity";
import { envelope } from "./envelope";
import { parseJsonObject } from "./json-object";
import { platformHoldEnvelope, sawPlatformHold } from "./platform-hold";
import { withoutRedirects } from "./platform-fetch";
import { dropTrailing } from "./linear-text";
import { localMoment } from "./device-wait";

import type { PolicyWrite } from "./approval-policy";
import type { MintedApproval } from "./approval-record";

export {
  APPROVAL_DECLINED_STATUS,
  APPROVAL_EXPIRED_STATUS,
  APPROVAL_PENDING_STATUS,
  APPROVAL_REJECTED_STATUS,
  APPROVAL_REQUIRED_STATUS,
  APPROVAL_REVOKED_STATUS,
} from "./approval-outcome";

export type ApprovalScope = Record<string, string | string[]>;

export interface ApprovalNextCall {
  tool: string;
  args: Record<string, unknown>;
  waits?: boolean;
}

export interface ApprovalGateInput {
  command: string;
  action: string;
  scope: ApprovalScope;
  description: string;
  nextCall?: ApprovalNextCall;
  approvalId?: string;
  token: string;
  ref?: { workspace: string; project: string } | null;
  api?: string;
  fetchImpl?: typeof fetch;
  enabled?: boolean;
  now?: number;
  refusedStatus?: string;
  refusalHint?: (platformCode: string, body?: unknown) => string | undefined;
  body?: Record<string, unknown>;
  reason?: string;
  stateRead?: string;
  irreversible?: boolean;
  write?: PolicyWrite;
  platformAsked?: boolean;
  unforeseen?: boolean;
  renewing?: ExpiredApproval;
}

export type ApprovalGateResult =
  | { blocked: false; approvalId?: string; approver?: string }
  | { blocked: true; envelope: string };

export interface ExpiredApproval {
  approvalId: string;
  expiresAt: string;
}

export type ApprovalRenewer = (expired: ExpiredApproval) => Promise<ApprovalGateResult>;

export function block(
  command: string,
  status: string,
  code: string,
  name: string,
  message: string,
  value: Record<string, unknown>,
  hint?: string,
): { blocked: true; envelope: string } {
  return {
    blocked: true,
    envelope: envelope({
      ok: false,
      command,
      status,
      value,
      error: { code, name, message },
      ...(hint ? { hint } : {}),
    }),
  };
}

export async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  const read = parseJsonObject(text);

  return "value" in read ? read.value : { message: text };
}

export function actionPhrase(input: Pick<ApprovalGateInput, "irreversible">): string {
  return input.irreversible ? "this irreversible action" : "this action";
}

export function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function withoutClosingStop(text: string): string {
  return dropTrailing(text.trim(), ".!?", { whitespace: true });
}

export function namedAct(actLine: unknown, facts: string): string {
  const line = typeof actLine === "string" ? withoutClosingStop(actLine) : "";
  if (!line) return "";

  return facts && !facts.includes(line) ? `${line}. ${facts}` : `${line}.`;
}

function describedBy(input: ApprovalGateInput, minted?: MintedApproval | null, data: Record<string, unknown> = {}): string {
  const facts = minted?.description || "";

  return namedAct(data.actLine, facts) || namedAct(minted?.actLine, facts) || facts || input.description;
}

function linesAsked(scope: ApprovalScope): string[] {
  const acts = scope.acts;

  return Array.isArray(acts) ? acts.map((act) => String(act).trim().toLowerCase()).filter(Boolean) : [];
}

function scopeMismatch(input: ApprovalGateInput, approvalId: string, fingerprint: string, approvedFingerprint: string, approvedAction = ""): { blocked: true; envelope: string } {
  return block(
    input.command,
    APPROVAL_REJECTED_STATUS,
    "E_APPROVAL_REJECTED",
    "ApprovalScopeMismatch",
    `Approval ${approvalId} was granted for a different action and cannot authorize ${input.action}: ${input.description} Request a fresh approval for this exact action by calling this tool with no approvalId.`,
    {
      action: input.action,
      approvalId,
      expectedFingerprint: fingerprint,
      approvedFingerprint,
      ...(approvedAction ? { approvedAction } : {}),
    },
  );
}

function expiredBlock(input: ApprovalGateInput, approvalId: string, expiresAt?: string, reason?: string): { blocked: true; envelope: string } {
  const when = expiresAt ? ` at ${localMoment(expiresAt)}` : "";
  const cause = reason ? ` A fresh approval could not be requested: ${withoutClosingStop(reason)}.` : "";

  return block(
    input.command,
    APPROVAL_EXPIRED_STATUS,
    "E_APPROVAL_REJECTED",
    "ApprovalExpired",
    `Approval ${approvalId} expired${when}, so nothing was executed.${cause} Request a fresh approval by calling this tool with no approvalId.`,
    { action: input.action, approvalId, ...(expiresAt ? { expiresAt } : {}) },
  );
}

export function revokedBlock(input: Pick<ApprovalGateInput, "command" | "action">, approvalId: string, data: Record<string, unknown>): { blocked: true; envelope: string } {
  const revokedBy = typeof data.revokedBy === "string" ? data.revokedBy.trim() : "";
  const revokedAt = typeof data.revokedAt === "string" ? data.revokedAt.trim() : "";

  return block(
    input.command,
    APPROVAL_REVOKED_STATUS,
    "E_APPROVAL_REJECTED",
    "ApprovalRevoked",
    `Approval ${approvalId} was revoked${revokedBy ? ` by ${revokedBy}` : approverOf(data.approverRole) ? ` by ${approverOf(data.approverRole)}` : ""}${revokedAt ? ` at ${revokedAt}` : ""}, so nothing was executed and it can never be used.`,
    { action: input.action, approvalId, ...(revokedBy ? { revokedBy } : {}), ...(revokedAt ? { revokedAt } : {}) },
    `Ask the person whether they still want this before requesting a fresh approval by calling this tool with no approvalId.`,
  );
}

function renewedUrl(result: ApprovalGateResult): { url: string; reason: string } {
  if (!result.blocked) return { url: "", reason: "" };

  try {
    const parsed = JSON.parse(result.envelope) as { error?: { message?: unknown } };

    return { url: approvalStepLink(parsed), reason: typeof parsed.error?.message === "string" ? parsed.error.message : "" };
  } catch {
    return { url: "", reason: "" };
  }
}

async function renewedOrExpired(input: ApprovalGateInput, approvalId: string, expiresAt: string, renew?: ApprovalRenewer): Promise<ApprovalGateResult> {
  if (!renew) return expiredBlock(input, approvalId, expiresAt);

  const renewed = await renew({ approvalId, expiresAt });
  const fresh = renewedUrl(renewed);

  return fresh.url ? renewed : expiredBlock(input, approvalId, expiresAt, fresh.reason);
}

export async function verifyApproval(params: {
  base: string;
  fingerprint: string;
  input: ApprovalGateInput;
  doFetch: typeof fetch;
  renew?: ApprovalRenewer;
  minted?: MintedApproval | null;
}): Promise<ApprovalGateResult> {
  const { base, fingerprint, input, doFetch, renew, minted } = params;
  const approvalId = String(input.approvalId || "").trim();
  const url = `${base}/api/cli/approvals/${encodeURIComponent(approvalId)}`;
  let res: Response;

  try {
    res = await withoutRedirects(doFetch)(url, {
      method: "GET",
      headers: {
        ...bearerHeaders(input.token, input.ref),
        accept: "application/json",
      },
    });
  } catch (err: any) {
    return block(
      input.command,
      APPROVAL_REJECTED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalUnverifiable",
      `The approval ${approvalId} could not be verified with the platform (${
        err?.message || err
      }), so ${actionPhrase(input)} was refused. Nothing was executed.`,
      { action: input.action, approvalId, fingerprint },
    );
  }

  const data = await readJson(res);

  if (sawPlatformHold(res, data)) {
    return {
      blocked: true,
      envelope: platformHoldEnvelope({
        command: input.command,
        name: "ApprovalHeld",
        body: data,
        api: input.api,
        value: { action: input.action, approvalId },
      }),
    };
  }

  const platformCode = typeof data.code === "string" ? data.code : "";

  if (res.status === 401) {
    return loginRefusedOnApproval({
      input,
      approvalId,
      fingerprint,
      status: res.status,
      reason: typeof data.message === "string" ? withoutClosingStop(data.message) : "",
      minted,
    });
  }

  if (res.status === 410 && platformCode === "APPROVAL_EXPIRED") {
    const expiresAt = typeof data.expiresAt === "string" ? data.expiresAt.trim() : "";
    const expiredFingerprint = typeof data.fingerprint === "string" ? data.fingerprint.trim() : "";

    if (expiredFingerprint && expiredFingerprint !== fingerprint && !(isEndingScope(input.action, input.scope) && data.kind === input.action)) {
      return scopeMismatch(input, approvalId, fingerprint, expiredFingerprint);
    }

    return renewedOrExpired(input, approvalId, expiresAt, renew);
  }

  if (platformCode === "APPROVAL_REVOKED") return revokedBlock(input, approvalId, data);

  if (res.status === 404 && (platformCode === "APPROVAL_UNKNOWN" || platformCode === "APPROVAL_NOT_FOUND")) {
    const mintedFor = minted ? `${minted.workspace}/${minted.project}` : "";
    const claims = readTokenClaims(input.token);
    const claimed = claims ? `${claims.workspace}/${claims.project}` : "";
    const resolved = claims ? tokenProjectIdentity(input.api, input.token, claimed)?.current ?? claimed.toLowerCase() : "";
    const renamed = Boolean(resolved && resolved !== mintedFor && minted && mintedProjectMatches(input.api, minted, resolved));
    const known = !mintedFor
      ? `The platform does not know approval ${approvalId}; it may have been minted for another server or project.`
      : resolved && resolved !== mintedFor && !renamed
        ? `Approval ${approvalId} was minted for ${mintedFor} and this call resolved ${resolved}, so the platform does not know it for this project.`
        : `The platform does not know approval ${approvalId} for ${mintedFor}${renamed ? ` (now ${resolved})` : ""}, the project this machine minted it for at ${minted!.mintedAt}.`;

    return block(
      input.command,
      APPROVAL_REJECTED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalUnknown",
      `${known} ${sentenceCase(actionPhrase(input))} was refused and nothing was executed. Request a fresh approval by calling this tool with no approvalId.`,
      { action: input.action, approvalId, fingerprint, platformCode, ...(mintedFor ? { mintedFor } : {}), ...(mintedFor && resolved ? { resolved } : {}) },
    );
  }

  if (!res.ok) {
    const reason = typeof data.message === "string" ? withoutClosingStop(data.message) : "";

    return block(
      input.command,
      APPROVAL_REJECTED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalUnverifiable",
      `The platform did not confirm approval ${approvalId} (${res.status}): ${reason || "no reason given"}. ${sentenceCase(actionPhrase(input))} was refused. Request a fresh approval by calling this tool with no approvalId.`,
      { action: input.action, approvalId, fingerprint },
    );
  }

  const status = String(data.status || "")
    .trim()
    .toLowerCase();
  const storedFingerprint = String(data.fingerprint || "").trim();
  const approvedAction = typeof data.action === "string" ? data.action.trim() : "";
  const used = data.used === true;
  const now = input.now ?? Date.now();
  const expiresAt =
    typeof data.expiresAt === "string"
      ? Date.parse(data.expiresAt)
      : typeof data.expiresAt === "number" && Number.isFinite(data.expiresAt)
        ? data.expiresAt > 1e12
          ? data.expiresAt
          : data.expiresAt * 1000
        : NaN;
  const expired =
    status === "expired" || (Number.isFinite(expiresAt) && expiresAt <= now);

  if (approvedAction && !presentableActions(input.action).includes(approvedAction)) {
    return scopeMismatch(input, approvalId, fingerprint, storedFingerprint, approvedAction);
  }

  const lines = readLines(data.lines);
  const asked = lines.length ? linesAsked(input.scope) : [];
  const outside = asked.filter((id) => !lines.some((line) => line.id === id));

  if (lines.length && outside.length) {
    return block(
      input.command,
      APPROVAL_REJECTED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalScopeMismatch",
      `Approval ${approvalId} does not cover ${outside.map((id) => id.split(":")[0]).join(", ")}, so nothing was executed. It covers ${lines.map((line) => line.store).join(", ")}; call again with browsers limited to those, or with no approvalId to request an approval that names every store.`,
      { action: input.action, approvalId, lines, outside },
    );
  }

  if (!lines.length && storedFingerprint && storedFingerprint !== fingerprint && !endingGrantMatches(input.action, input.scope, { action: approvedAction, linkEnding: data.linkEnding })) {
    return scopeMismatch(input, approvalId, fingerprint, storedFingerprint);
  }

  if (status === "approved" && (!storedFingerprint || !Number.isFinite(expiresAt) || typeof data.used !== "boolean")) {
    return block(
      input.command,
      APPROVAL_REJECTED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalUnverifiable",
      `The platform's record of approval ${approvalId} reads approved but lacks ${[
        !storedFingerprint ? "its fingerprint" : null,
        !Number.isFinite(expiresAt) ? "a readable expiry" : null,
        typeof data.used !== "boolean" ? "its single-use flag" : null,
      ]
        .filter(Boolean)
        .join(", ")}, so it cannot be matched to this action. ${sentenceCase(actionPhrase(input))} was refused. Request a fresh approval by calling this tool with no approvalId.`,
      { action: input.action, approvalId, fingerprint },
    );
  }

  if (status === "revoked") return revokedBlock(input, approvalId, data);

  if (status === "denied") {
    return block(
      input.command,
      APPROVAL_DECLINED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalDeclined",
      `Approval ${approvalId} was declined${approverOf(data.approverRole) ? ` by ${approverOf(data.approverRole)}` : ""}, so nothing was executed.`,
      { action: input.action, approvalId },
      `Ask the person whether they still want it before requesting a fresh approval by calling this tool with no approvalId.`,
    );
  }

  if (expired && renew) return renewedOrExpired(input, approvalId, typeof data.expiresAt === "string" ? data.expiresAt.trim() : "", renew);

  if (expired) {
    return block(
      input.command,
      APPROVAL_EXPIRED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalExpired",
      `Approval ${approvalId} has expired, so nothing was executed. Request a fresh approval by calling this tool with no approvalId.`,
      { action: input.action, approvalId },
    );
  }

  const askedLines = lines.filter((line) => asked.includes(line.id));
  const settled = askedLines.length > 0 && askedLines.every((line) => line.state !== "pending");

  if (lines.length && status === "approved" && settled) {
    return block(
      input.command,
      APPROVAL_REJECTED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalConsumed",
      `Every line this call asks for already settled (${linesSentence(askedLines)}), so nothing was executed. Read the current state first (${input.stateRead ?? "extension_release_read for a submission"}), and request a fresh approval by calling this tool with no approvalId only if a store did not happen.`,
      { action: input.action, approvalId, lines },
    );
  }

  if (used && !lines.length) {
    return block(
      input.command,
      APPROVAL_REJECTED_STATUS,
      "E_APPROVAL_REJECTED",
      "ApprovalConsumed",
      `Approval ${approvalId} was already used once and approvals are single-use. This call executed nothing, but the call that used it may already have run the action: ${describedBy(input, minted, data)} Read the current state first (${input.stateRead ?? "extension_release_read for a promote or submission, extension_shares_read for a revoke"}), and request a fresh approval by calling this tool with no approvalId only if the action did not happen.`,
      { action: input.action, approvalId },
    );
  }

  if (status !== "approved") {
    const trace = readPageTrace(data.page);

    return {
      blocked: true,
      envelope: pendingApproval({
        command: input.command,
        approvalId,
        message: `Approval ${approvalId} has not been granted yet: ${describedBy(input, minted, data)}${pageTraceSentence(trace, data.approverRole)}`,
        undone: "Nothing was executed.",
        api: input.api,
        approvalUrl: (typeof data.approvalUrl === "string" ? data.approvalUrl.trim() : "") || minted?.approvalUrl || undefined,
        value: { action: input.action, status: status || "pending", ...(lines.length ? { lines } : {}), ...(trace ? { page: trace } : {}) },
        expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : undefined,
      }),
    };
  }

  const approver = typeof data.approver === "string" ? data.approver.trim() : "";

  return { blocked: false, approvalId, ...(approver ? { approver } : {}) };
}
