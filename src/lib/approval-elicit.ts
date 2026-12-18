// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";

import { approvalPageUrl } from "./approval-open";
import { APPROVAL_PENDING_STATUS, APPROVAL_REQUIRED_STATUS } from "./approval-outcome";
import { waitingAsHanded } from "./approval-wait";
import { callCanceled, unlessCanceled, withCallSignal } from "./call-cancel";
import { reportProgress } from "./call-progress";
import { isEnvelope, reframed, type Envelope } from "./envelope";
import { HANDED_WAIT_SECONDS_DEFAULT, outcomeClock, underWaitDeadline, waitBound } from "./outcome-clock";
import { isRow, text } from "./row";
import { isAudienceView } from "./audience-bodies";
import { TOOL_POLICY } from "./tool-policy";
import { fenceUntrusted } from "./untrusted-fence";
import { ruleDuration } from "./time-rule";

import type { RebuiltCall, ToolFrame } from "./server-reload";

export const APPROVAL_INPUT = "approval";

export interface ApprovalAsk {
  url: string;
  message: string;
}

export type ApprovalClient =
  | { kind: "none" }
  | { kind: "request"; ask: (ask: ApprovalAsk, timeoutMs: number) => Promise<unknown>; decided?: () => void }
  | { kind: "round-trip"; responses?: Record<string, unknown>; state?: string };

export interface ApprovalInputRequired {
  resultType: "input_required";
  inputRequests: Record<string, { method: "elicitation/create"; params: { mode: "url"; url: string; message: string; elicitationId: string } }>;
  requestState: string;
}

interface AskingServer {
  getClientCapabilities(): unknown;
  createElicitationCompletionNotifier(elicitationId: string, options?: { relatedRequestId?: string | number }): () => Promise<void>;
}

interface AskedCall {
  mcpReq: {
    id: string | number;
    envelope?: unknown;
    inputResponses?: Record<string, unknown>;
    requestState: () => unknown;
    elicitInput: (params: { mode: "url"; elicitationId: string; url: string; message: string }, options?: { timeout?: number }) => Promise<unknown>;
  };
}

const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";

const showsUrl = (capabilities: unknown): boolean => isRow(capabilities) && isRow(capabilities.elicitation) && Boolean(capabilities.elicitation.url);

function approvalClient(server: AskingServer, ctx: AskedCall): ApprovalClient {
  const sent = ctx.mcpReq.envelope;

  if (isRow(sent)) {
    const state = ctx.mcpReq.requestState();

    return showsUrl(sent[CLIENT_CAPABILITIES_KEY]) ? { kind: "round-trip", responses: ctx.mcpReq.inputResponses, ...(typeof state === "string" ? { state } : {}) } : { kind: "none" };
  }

  if (!showsUrl(server.getClientCapabilities())) return { kind: "none" };

  const elicitationId = crypto.randomUUID();

  return {
    kind: "request",
    ask: (ask, timeout) => ctx.mcpReq.elicitInput({ mode: "url", elicitationId, url: ask.url, message: ask.message }, { timeout }),
    decided: () => void server.createElicitationCompletionNotifier(elicitationId, { relatedRequestId: ctx.mcpReq.id })().catch(() => undefined),
  };
}

/* @invariant ONLY AN ACT THAT TAKES THE approvalId ITSELF, ON A SERVER THAT
 * SHOWS APPROVAL PAGES, HANDS ONE TO THE CLIENT. The call that finishes the
 * act is the same tool with the approvalId added, so a tool with no such
 * argument, and a tool that only asks for the approval and names another
 * tool to run it (extension_approvals_request), keep
 * answering the envelope; an audience view (extension_release and its
 * siblings) takes the approvalId itself. The hosted server installs these handlers without
 * showing pages, so it hands nothing over.
 */
export function approvalClients(tools: Array<{ schema: { name: string; inputSchema: Record<string, unknown> } }>, shows: boolean): (name: string, server: AskingServer, ctx: AskedCall) => ApprovalClient {
  const takesApproval = new Set(tools.filter((tool) => isRow(tool.schema.inputSchema.properties) && "approvalId" in tool.schema.inputSchema.properties).map((tool) => tool.schema.name));

  return (name, server, ctx) => (shows && takesApproval.has(name) && (!TOOL_POLICY[name]?.actsAs || isAudienceView(name)) ? approvalClient(server, ctx) : { kind: "none" });
}

interface Offer extends ApprovalAsk {
  approvalId: string;
}

interface Held {
  name: string;
  args: string;
  approvalId: string;
  frame: ToolFrame;
  askedAt: number;
}

const HELD_MAX = 32;

const held = new Map<string, Held>();

const offering = new AsyncLocalStorage<true>();

function closed(sentence: string): string {
  const trimmed = sentence.trim();

  return !trimmed || /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function envelopeOf(answer: string): { status: string; value: Record<string, unknown>; name: string } | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(answer);
  } catch {
    return null;
  }

  if (!isEnvelope(parsed)) return null;

  return { status: String(parsed.status ?? ""), value: isRow(parsed.value) ? parsed.value : {}, name: isRow(parsed.error) ? text(parsed.error.name) : "" };
}

function offerOf(answer: string): Offer | null {
  const frame = envelopeOf(answer);
  if (!frame || frame.status !== APPROVAL_REQUIRED_STATUS || frame.name === "ApprovalAlreadyGranted") return null;

  const approvalId = text(frame.value.approvalId);
  const url = approvalPageUrl(text(frame.value.approvalUrl));
  if (!approvalId || !url || /[?#]/.test(url)) return null;

  const act = [closed(text(frame.value.actLine)), closed(text(frame.value.description))];

  return { approvalId, url, message: [...act, "It runs only after it is approved on this page."].filter(Boolean).join(" ") };
}

export function handedToClient(answer: string): boolean {
  return offering.getStore() === true && offerOf(answer) !== null;
}

function hold(entry: Held): string {
  const state = crypto.randomBytes(24).toString("base64url");
  held.set(state, entry);

  for (const oldest of held.keys()) {
    if (held.size <= HELD_MAX) break;

    held.delete(oldest);
  }

  return state;
}

function takeHeld(state: string, call: RebuiltCall): Held | null {
  const entry = held.get(state);
  if (!entry || entry.name !== call.name || entry.args !== JSON.stringify(call.arguments ?? {})) return null;

  held.delete(state);

  return entry;
}

/* @invariant AN ACT THAT RAN ON A PAGE THE CLIENT SHOWED SAYS SO, WITH HOW
 * LONG THE CLIENT HELD THE QUESTION. A call with no approvalId that the
 * client was handed the approval page for answers the act's own outcome, so
 * nothing in it said an approval was asked, where it was given or what the
 * minutes before the answer were: the walk of ledger 1712 read an upload
 * with no approval on record after a client kept the question open for 703
 * seconds. The answer of an act that ran carries the approvalId it spent,
 * that the page was the one this call handed over, and the seconds between
 * the question and the client's answer. Who approved and when stay the
 * platform's words (value.approval.approvedBy and approvedAt) and are kept
 * as they came, and an answer that already says this call opened the page
 * keeps its own sentence. An answer that ran nothing is left as it is.
 */
const HANDED = "page-this-call-opened";

export function withHandedApproval(frame: ToolFrame, approvalId: string, heldSeconds: number): ToolFrame {
  const answer = frame.content[0]?.text ?? "";
  let parsed: unknown;

  try {
    parsed = JSON.parse(answer);
  } catch {
    return frame;
  }

  if (!isEnvelope(parsed) || parsed.ok !== true || parsed.status === APPROVAL_PENDING_STATUS || parsed.status === APPROVAL_REQUIRED_STATUS) return frame;

  const { schema: _schema, untrusted: _untrusted, untrustedEnd: _untrustedEnd, ...envelope } = parsed as Envelope & { hint?: string; untrusted?: unknown; untrustedEnd?: unknown };
  const value = isRow(envelope.value) ? envelope.value : {};
  const said = isRow(value.approval) ? value.approval : {};
  const by = text(said.approvedBy);
  const sentence = `This call handed the client the approval page for ${approvalId}, the client held it for ${ruleDuration(heldSeconds * 1000, { sentence: true })}, and the act ran once that approval read approved${by ? ` by ${by}` : ""}. extension_approvals_read {action: "status", approvalId: "${approvalId}"} reads it.`;
  const plain = reframed({
    ...envelope,
    value: { ...value, approval: { ...said, approvalId, given: HANDED, clientHeldSeconds: heldSeconds } },
    hint: [text(said.given) === HANDED ? "" : sentence, envelope.hint ?? ""].filter(Boolean).join(" "),
  });
  const stamped = "untrustedEnd" in parsed ? fenceUntrusted(plain) : plain;

  return {
    ...frame,
    content: [{ type: "text", text: stamped }, ...frame.content.slice(1)],
    ...(frame.structuredContent ? { structuredContent: JSON.parse(stamped) as Record<string, unknown> } : {}),
  };
}

function actionOf(reply: unknown): string {
  return isRow(reply) ? text(reply.action) : "";
}

interface HandedCall {
  client: ApprovalClient;
  call: RebuiltCall;
  dispatch: (call: RebuiltCall) => Promise<ToolFrame>;
  signal?: AbortSignal;
}

/* @invariant A CLIENT THAT CAN SHOW A LINK IS HANDED THE APPROVAL PAGE, AND
 * THE ACT THEN FINISHES IN THE SAME CALL. A gated act answers approval-required
 * with the page a person approves at, and the agent has to call again with
 * the approvalId. When the client declares URL-mode elicitation, the same
 * address the envelope carries (nothing added to it, never a form asking for
 * a secret, and never an address with a query or a fragment, where a grant
 * would ride) goes to the client instead of this server opening a browser: as
 * an elicitation/create request on the 2025 revisions, and as an
 * input_required answer the client retries on 2026-07-28. Accept means only
 * that the person agreed to open the page, so the call then waits for the
 * decision with the wait an approvalId call with waitSeconds already has
 * (approval-wait.ts: the same poll) and runs the act once it is approved,
 * answers the refusal when it was declined, and answers approval-pending with
 * the approvalId when the bound passes. The bound is the call's waitSeconds
 * when it names one. When it names none it is HANDED_WAIT_SECONDS_DEFAULT,
 * whether or not the call sent a progress token: the v2 SDK client ends a
 * request after 60 seconds and resets that clock on progress only for a
 * caller that passed resetTimeoutOnProgress, which is off by default and
 * which no request shows this server, so the default leaves a default client
 * time for the last poll and the act. A call the client canceled or timed
 * out stops asking and waiting at once and never runs the act
 * (call-cancel.ts). A client that
 * declines, cancels, fails or never answers gets the approval-required
 * envelope as it stands, so the approvalId call still finishes the act; on
 * the 2025 revisions the question and the wait share one bound, so the call
 * never outlives it. A client that declares nothing is answered exactly as
 * before. What a 2026-07-28 client echoes back is only a random handle to the
 * answer held here, good once and only for the same tool and arguments.
 */
export function answeredThroughClient(input: HandedCall): Promise<ToolFrame | ApprovalInputRequired> {
  return withCallSignal(input.signal, () => answeredUnderSignal(input));
}

async function answeredUnderSignal(input: HandedCall): Promise<ToolFrame | ApprovalInputRequired> {
  const { client, call, dispatch } = input;
  const args = call.arguments ?? {};
  const named = args.waitSeconds !== undefined && args.waitSeconds !== null;
  const boundSeconds = client.kind === "none" ? 0 : named ? waitBound(args.waitSeconds) : underWaitDeadline(HANDED_WAIT_SECONDS_DEFAULT);
  if (client.kind === "none" || boundSeconds <= 0) return dispatch(call);

  const onceDecided = (approvalId: string, seconds: number, unrun: ToolFrame): Promise<ToolFrame> =>
    callCanceled() ? Promise.resolve(unrun) : waitingAsHanded(seconds, () => dispatch({ name: call.name, arguments: { ...args, approvalId } }));

  if (client.kind === "round-trip" && client.state !== undefined) {
    const kept = takeHeld(client.state, call);
    if (!kept) return dispatch(call);

    if (actionOf(client.responses?.[APPROVAL_INPUT]) !== "accept") return kept.frame;

    const heldSeconds = Math.round((outcomeClock.now() - kept.askedAt) / 1000);

    return withHandedApproval(await onceDecided(kept.approvalId, boundSeconds, kept.frame), kept.approvalId, heldSeconds);
  }

  const first = await offering.run(true, () => dispatch(call));
  const offer = offerOf(first.content[0]?.text ?? "");
  if (!offer) return first;

  /* @invariant A 2026-07-28 URL QUESTION STILL NAMES AN elicitationId.
   * Ledger 1737: the revision dropped the field, yet Codex 0.174.0 (rmcp 3.6.0)
   * declares URL elicitation and still refuses an embedded URL question
   * without it, failing the call with "-32600: unsupported MCP input request"
   * so the model saw neither the page nor the envelope. Clients on the
   * revision ignore a field they do not read.
   */
  if (client.kind === "round-trip") {
    return {
      resultType: "input_required",
      inputRequests: { [APPROVAL_INPUT]: { method: "elicitation/create", params: { mode: "url", url: offer.url, message: offer.message, elicitationId: crypto.randomUUID() } } },
      requestState: hold({ name: call.name, args: JSON.stringify(args), approvalId: offer.approvalId, frame: first, askedAt: outcomeClock.now() }),
    };
  }

  const asked = outcomeClock.now();
  reportProgress(`Waiting for the client to show the approval page for ${offer.approvalId}`);
  const reply = await unlessCanceled(client.ask({ url: offer.url, message: offer.message }, boundSeconds * 1000).then(actionOf, () => ""));
  if (reply !== "accept") return first;

  const heldSeconds = Math.round((outcomeClock.now() - asked) / 1000);
  const answer = await onceDecided(offer.approvalId, Math.max(0, boundSeconds - heldSeconds), first);
  if (envelopeOf(answer.content[0]?.text ?? "")?.status !== APPROVAL_PENDING_STATUS) client.decided?.();

  return withHandedApproval(answer, offer.approvalId, heldSeconds);
}
