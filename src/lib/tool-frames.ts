// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { cappedAnswer } from "./answer-cap";
import { approvalStepLink } from "./approval-outcome";
import { collectAnswerImages } from "./answer-images";
import { composedInThisCall } from "./composed-refusal";
import { hintedAnswer, isEnvelope, type Envelope, reframed } from "./envelope";
import { fenceUntrusted } from "./untrusted-fence";

import type { ToolFrame } from "./server-reload";

function isEnvelopeText(result: string): boolean {
  try {
    return isEnvelope(JSON.parse(result));
  } catch {
    return false;
  }
}

/* @invariant NO REFUSAL LEAVES THE DISPATCHER WITHOUT error.code AND A
 * TOP-LEVEL hint, OR WITH error.hint (ledger 1884). envelope() sees to it
 * for every frame this server builds (envelope.ts), and the two serializers
 * that do not pass through it do so on purpose: an act frame the engine wrote (act.ts) and an answer the
 * hosted lane wrote, relayed as its bytes (hosted-forwarder.ts). Both
 * frames end here, so this is the one place a failure written by another
 * program, or by an engine older than the hint, is completed before the
 * client reads it (ledger 912). A frame that already says its hint is
 * returned as the same string.
 */
/* @invariant A REFUSAL THE SERVER COMPOSES ITSELF IS NEVER FENCED, AND THE
 * SITE THAT BUILDS IT SAYS SO. The untrusted fence marks text a page, an
 * extension or a remote answer wrote; a refusal over the caller's login,
 * project or arguments holds none, and on 2026-11-19 an
 * E_NO_LOGIN_FOR_PROJECT sat inside the fence, costing tokens and teaching
 * the agent to distrust the server's own refusals (ledger 954). The code
 * alone never decides it: a platform body, the hosted lane and a published
 * build index can each put their text under any of these codes (ledger
 * 1006). A refusal goes out bare only when its builder registered it with
 * composedRefusal in this same call (composed-refusal.ts), no answer of the
 * call was relayed from the lane, and its code is one of these. Every other
 * refusal of an untrusted tool is fenced.
 */
const COMPOSED_REFUSAL_CODES = new Set([
  "E_NO_LOGIN_FOR_PROJECT",
  "E_NO_PROJECT_YET",
  "E_PROJECT_AMBIGUOUS",
  "E_AUTH_REQUIRED",
  "E_AUTH_EXPIRED",
  "E_INPUT_VALIDATION",
  "E_TOOL_DISABLED",
  "E_UNKNOWN_TOOL",
  "E_SERVER_STALE",
]);

function connectStep(parsed: Envelope): boolean {
  const url = parsed.value && typeof parsed.value === "object" ? (parsed.value as { connectUrl?: unknown }).connectUrl : "";

  return parsed.status === "installation-required" && typeof url === "string" && Boolean(url.trim());
}

function firstProjectStep(parsed: Envelope): boolean {
  const next = parsed.value && typeof parsed.value === "object" ? (parsed.value as { nextStep?: unknown }).nextStep : null;
  const tool = next && typeof next === "object" ? (next as { tool?: unknown }).tool : "";

  return parsed.error?.code === "E_NO_PROJECT_YET" && typeof tool === "string" && Boolean(tool.trim());
}

function stepAnswer(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);

    return isEnvelope(parsed) && parsed.ok === false && (Boolean(approvalStepLink(parsed)) || connectStep(parsed) || firstProjectStep(parsed));
  } catch {
    return false;
  }
}

/* @invariant A STEP IS NOT A FAILED CALL (ledger 1927). An answer that is a
 * normal next step, one a person completes at a link or the agent by
 * calling again, is not sent as isError; an act that failed is. The steps
 * are an approval asked or already granted (approval-required with
 * value.approvalUrl), an approval replaced by a newer one (approval-rejected
 * named ApprovalReplaced, with the newer link), a GitHub App to connect
 * (installation-required with value.connectUrl) and a first project to
 * create (E_NO_PROJECT_YET whose value.nextStep names the tool to call, the
 * first answer of every new account, ledger 1980). Every other ok:false
 * envelope is marked isError: true, among them a real rejection (declined,
 * revoked, expired or any other approval-rejected), E_NO_SESSION, and a
 * step with no link or no next call.
 * A host shows isError as a failed call and skips the tool's view. The
 * envelope is not changed by a byte: it keeps ok:false, its status, error,
 * hint and value, so a caller that branches on ok still reads "not done".
 * Code in this server that asks whether a frame was refused reads
 * frameRefused, never the flag alone.
 */
export function toolResultFrame(answer: string, untrusted = false): ToolFrame {
  const result = hintedAnswer(cappedAnswer(answer));
  let refused: boolean;
  let composed = false;

  try {
    const parsed: unknown = JSON.parse(result);
    refused = isEnvelope(parsed) && parsed.ok === false;
    composed = refused && COMPOSED_REFUSAL_CODES.has(String((parsed as Envelope).error?.code ?? "")) && composedInThisCall(parsed as Envelope);
  } catch {
    refused = false;
  }

  const failed = refused && !stepAnswer(result);

  return {
    content: [
      {
        type: "text" as const,
        text: untrusted && !composed ? fenceUntrusted(result) : result,
      },
    ],
    ...(failed || (untrusted && !isEnvelopeText(result)) ? { isError: true } : {}),
  };
}

/* @invariant EVERY ANSWER CARRIES ITS ENVELOPE AS structuredContent ONCE,
 * AND NEVER UNFENCES WHAT THE TEXT FENCED. Each listed tool declares the
 * shared envelope as its outputSchema (ledger 1107), and the text block is
 * the serialized JSON of structuredContent, as the tools page of revisions
 * 2025-11-25 and 2026-07-28 says a server SHOULD send. A fenced answer is
 * the same object, fence keys and all, so a client that serializes it gets
 * a page's words between begin and untrustedEnd; before ledger 1450 it was
 * the whole fenced text again as an escaped string. A payload outside the
 * envelope is carried in value.text.
 */
export function withStructuredContent(frame: ToolFrame, command: string): ToolFrame {
  const text = frameText(frame);
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }

  if (isEnvelope(parsed)) {
    return { ...frame, structuredContent: parsed as unknown as Record<string, unknown> };
  }

  return {
    ...frame,
    structuredContent: {
      ok: frame.isError !== true,
      command,
      status: frame.isError ? "error" : "answered",
      value: { text },
    },
  };
}

export function refusedFrame(text: string): ToolFrame {
  return { content: [{ type: "text" as const, text: hintedAnswer(text) }], isError: true };
}

export function frameText(frame: ToolFrame): string {
  return frame.content[0]?.text ?? "";
}

export function frameRefused(frame: ToolFrame): boolean {
  return frame.isError === true || stepAnswer(frameText(frame));
}

/* @invariant A REFUSAL CARRIES AN IMAGE ONLY WHEN ITS BUILDER SAID THE
 * IMAGE IS THE EVIDENCE (ledger 1864). An image a call attached before it
 * failed belongs to no answer and is dropped. A store screenshot that wrote
 * no file answers ok:false with its picture as the only copy, and that
 * picture was dropped here while the hint said it was attached; its builder
 * calls keepAnswerImagesOnRefusal, and the image goes out beside the text.
 */
export async function framedWithImages(run: () => Promise<ToolFrame>): Promise<ToolFrame> {
  const { result, images, onRefusal } = await collectAnswerImages(run);

  return images.length && (!frameRefused(result) || onRefusal) ? { ...result, images } : result;
}

export function withImages(frame: ToolFrame, from: ToolFrame): ToolFrame {
  return from.images?.length ? { ...frame, images: from.images } : frame;
}

export function wireFrame<T>(frame: T): T {
  if (!frame || typeof frame !== "object" || !("images" in frame)) return frame;

  const { images, ...rest } = frame as T & ToolFrame;

  return (images?.length ? { ...rest, content: [...rest.content, ...images] } : rest) as T;
}

export function annotate(result: string, said: { note?: string; warning?: string }): string {
  if (!said.note && !said.warning) return result;

  let parsed: unknown;

  try {
    parsed = JSON.parse(result);
  } catch {
    return result;
  }

  if (!isEnvelope(parsed)) return result;

  const frame = parsed as Envelope & { hint?: string };
  const value = frame.value && typeof frame.value === "object" && !Array.isArray(frame.value) ? (frame.value as Record<string, unknown>) : {};
  const note = said.note ? (typeof value.note === "string" && value.note.trim() ? `${value.note.trim()} ${said.note}` : said.note) : undefined;

  return reframed({
    ok: frame.ok,
    command: frame.command,
    status: frame.status,
    value: note ? { ...value, note } : frame.value,
    error: frame.error ?? undefined,
    warnings: [...frame.warnings, said.warning],
    ...(frame.truncated !== undefined ? { truncated: frame.truncated } : {}),
    ...(frame.hint ? { hint: frame.hint } : {}),
  });
}
