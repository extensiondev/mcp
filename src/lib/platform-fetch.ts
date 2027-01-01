// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { underCallDeadline } from "./outcome-clock";
import { ruleDuration } from "./time-rule";

export const PLATFORM_READ_TIMEOUT_MS = 15_000;
export const PLATFORM_DISPATCH_TIMEOUT_MS = 60_000;

export type PlatformFetchKind = "read" | "dispatch";

export type UnreachedKind = "timeout" | "refused" | "dns" | "network";

export interface PlatformUnreached {
  kind: UnreachedKind;
  message: string;
}

export type PlatformFetchResult = { ok: true; res: Response } | { ok: false; unreached: PlatformUnreached };

export interface PlatformFetchOptions {
  kind?: PlatformFetchKind;
  boundMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function carriesBearer(input: Parameters<typeof fetch>[0], init?: RequestInit): boolean {
  if (new Headers(init?.headers).has("authorization")) return true;

  return input instanceof Request && input.headers.has("authorization");
}

export async function bearerFetch(input: Parameters<typeof fetch>[0], init?: RequestInit, impl?: typeof fetch): Promise<Response> {
  const doFetch = impl ?? globalThis.fetch;
  if (!carriesBearer(input, init)) return doFetch(input, init);

  const res = await doFetch(input, { ...init, redirect: "manual" });
  if (res.type !== "opaqueredirect" && !REDIRECT_STATUSES.has(res.status)) return res;

  await res.body?.cancel().catch(() => {});
  const status = res.type === "opaqueredirect" ? "a redirect" : `a ${res.status} redirect`;

  throw new Error(`the platform answered ${status}, and a credential is never sent to a redirect`);
}

export function withoutRedirects(impl?: typeof fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => bearerFetch(input, init, impl)) as typeof fetch;
}

export function platformBoundMs(kind: PlatformFetchKind): number {
  return kind === "dispatch" ? PLATFORM_DISPATCH_TIMEOUT_MS : PLATFORM_READ_TIMEOUT_MS;
}

const PLATFORM_SENTENCE_MAX = 300;

const SENTENCE_CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu;

/* @invariant A PLATFORM SENTENCE REACHES THE PERSON AS ONE BOUNDED LINE.
 * Every tool relays the platform's message into hint and error text, so it
 * goes through here: control and format characters (zero-width marks and
 * direction overrides among them) become a space, runs of space collapse,
 * and past 300 characters it ends in an ellipsis.
 */
export function platformSentence(text: string): string {
  const flat = text.replace(SENTENCE_CONTROL, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);

  return chars.length > PLATFORM_SENTENCE_MAX ? `${chars.slice(0, PLATFORM_SENTENCE_MAX - 1).join("").trimEnd()}…` : flat;
}

/* @invariant A PLATFORM MESSAGE NAMES THE HOST, NEVER THE ROUTE (ledger
 * 2309). The route carries project and record ids and the model relays these
 * messages to people, so a refusal or an unreached read says which host
 * answered and what it said, and the path and query stay out.
 */
export function platformHost(url: string): string {
  try {
    return new URL(url).host || "the platform";
  } catch {
    return "the platform";
  }
}

const hostOf = platformHost;

function causeCode(err: unknown): string {
  const seen = new Set<unknown>();
  let current: unknown = err;

  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;

    current = (current as { cause?: unknown }).cause;
  }

  return "";
}

const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "EAI_FAIL"]);
const REFUSED_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH"]);

export function unreachedBy(url: string, err: unknown, boundMs: number): PlatformUnreached {
  const name = err instanceof Error ? err.name : "";
  const code = causeCode(err);
  const host = hostOf(url);
  const said = (err instanceof Error ? err.message : String(err)).split(url).join(host);

  if (name === "TimeoutError" || code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT") {
    return { kind: "timeout", message: `could not reach ${host}: the platform did not answer within ${ruleDuration(boundMs, { sentence: true })}` };
  }

  if (DNS_CODES.has(code)) {
    return { kind: "dns", message: `could not reach ${host}: the name could not be resolved (DNS ${code})` };
  }

  if (REFUSED_CODES.has(code)) {
    return { kind: "refused", message: `could not reach ${host}: the connection was refused (${code})` };
  }

  return { kind: "network", message: `could not reach ${host}: ${code ? `${code}, ` : ""}${said}` };
}

/* @invariant ONE BOUNDED FETCH PER PLATFORM CALL, AND THE BOUND IS THIS
 * SERVER'S OWN TIMER. A read is given 15 s and a write that dispatches 60 s,
 * unless the caller passes boundMs (a store submit passes 60 s per store
 * asked, see submit-dispatch-bound.ts, because www submits the stores one
 * after another inside the request); nothing here retries, so a call lasts
 * at most one bound past whatever its
 * own timeout input allows. The bound is a setTimeout of this module raced
 * against the fetch, not only an AbortSignal handed to fetch, so a fetch
 * that never settles still answers at the bound, and the answer names what
 * was hit: the platform not answering, the connection refused, or DNS. The
 * 385 s `extension_builds list` of ledger 148 was none of these: the Mac
 * slept at 14:15:35 -03 for 388 s (pmset log), the call left at 14:15:37,
 * and the 20 s abort timer ran on the 14:22:03 lid wake before the socket
 * could, so the answer was a timeout stamped with the whole nap.
 */
export async function platformFetch(url: string, init: RequestInit, options: PlatformFetchOptions = {}): Promise<PlatformFetchResult> {
  const kind = options.kind ?? "read";
  const boundMs = underCallDeadline(kind, Number.isFinite(options.boundMs) && (options.boundMs as number) > 0 ? (options.boundMs as number) : platformBoundMs(kind));
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  const bound = new DOMException(`The platform did not answer within ${ruleDuration(boundMs, { sentence: true })}`, "TimeoutError");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectBound: ((reason: unknown) => void) | undefined;

  const expired = new Promise<never>((_resolve, reject) => {
    rejectBound = reject;
    timer = setTimeout(() => {
      controller.abort(bound);
      reject(bound);
    }, boundMs);

    timer.unref?.();
  });

  const onOuterAbort = () => {
    controller.abort(options.signal?.reason);
    rejectBound?.(options.signal?.reason ?? new DOMException("The call was abandoned", "AbortError"));
  };

  if (options.signal?.aborted) onOuterAbort();
  else options.signal?.addEventListener("abort", onOuterAbort, { once: true });

  try {
    const res = await Promise.race([bearerFetch(url, { ...init, signal: controller.signal }, doFetch), expired]);

    return { ok: true, res };
  } catch (err) {
    return { ok: false, unreached: unreachedBy(url, err, boundMs) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);

    options.signal?.removeEventListener("abort", onOuterAbort);
  }
}
