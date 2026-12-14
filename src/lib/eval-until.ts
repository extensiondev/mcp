// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { setTimeout as sleep } from "node:timers/promises";

import { envelope, type EnvelopeError } from "./envelope";
import { retryVerdict } from "./retry";
import { ruleDuration } from "./time-rule";

export interface EvalUntil {
  timeoutMs?: number;
  intervalMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 50_000;
const DEFAULT_INTERVAL_MS = 500;
const MIN_INTERVAL_MS = 100;
const MAX_INTERVAL_MS = 10_000;
const MIN_POLL_TIMEOUT_MS = 300;

export const EVAL_UNTIL_PROPERTY = {
  type: "object",
  description:
    "Re-run until the value is truthy; {} for the default interval and limit.",
  properties: {
    timeoutMs: {
      type: "number",
      default: DEFAULT_TIMEOUT_MS,
      description: `Whole wait in ms, max ${MAX_TIMEOUT_MS}.`,
    },
    intervalMs: {
      type: "number",
      default: DEFAULT_INTERVAL_MS,
      description: "Pause in ms.",
    },
  },
};

const TERMINAL_EVAL_STATUSES = new Set([
  "eval-disabled",
  "bad-request",
  "no-extension-id",
  "no-surface",
  "webdriver-session-ended",
  "safari-context-unreachable",
  "input-invalid",
  "browser-required",
]);

const NO_SESSION_CODES = new Set(["E_SESSION_NOT_FOUND", "E_NO_SESSION"]);

function errorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null | undefined)?.code;

  return typeof code === "string" ? code : null;
}

/* @invariant A POLL THAT NO RETRY CHANGES ENDS THE WAIT (ledger 1984). On
 * 2026-12-14 a Firefox extension_start session of a build with no background
 * answered every poll E_CONTROL_UNAVAILABLE, retry "no", "no retry changes
 * that", and until polled it for 25 seconds, then answered E_WAIT_TIMEOUT with
 * a hint to call again. A retry "no" refusal ends the wait on that poll and is
 * the answer. Two kinds stay polled, because their "no" is about one call and
 * a later poll can see something else: the expression's own throw or a tab
 * that is not there yet (the page is still changing), and a control channel
 * whose executor has not connected yet, unless the engine says that no retry
 * changes it.
 */
const PAGE_STILL_CHANGING_CODES = new Set([
  "E_EVAL",
  "E_TIMEOUT",
  "E_TARGET_NOT_FOUND",
  "E_NO_MATCHING_TARGET",
  "E_TARGET_CLOSED",
  "E_PAGE_NOT_SCRIPTABLE",
  "E_PAGE_PAUSED",
]);

const CHANNEL_CODES = new Set(["E_CONTROL_UNAVAILABLE", "E_CONTROL_DENIED", "E_NO_CONTROL_CHANNEL", "E_NOT_ATTACHED"]);

const NO_RETRY_SAID = /\bno retry changes that\b/;

function noRetryChangesIt(error: unknown, command: string): boolean {
  const said = error as { code?: unknown; retry?: unknown; message?: unknown } | null | undefined;
  if (!said || retryVerdict(said, command) !== "no") return false;

  const code = errorCode(error) ?? "";
  if (PAGE_STILL_CHANGING_CODES.has(code) || NO_SESSION_CODES.has(code)) return false;

  return CHANNEL_CODES.has(code) ? NO_RETRY_SAID.test(String(said.message ?? "")) : true;
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;

  return Math.min(max, Math.max(min, Math.round(value)));
}

function truthy(value: unknown): boolean {
  return Boolean(value) && !(typeof value === "number" && Number.isNaN(value));
}

function resultOf(frame: { value?: unknown }): unknown {
  const value = frame.value as Record<string, unknown> | null | undefined;

  if (value && typeof value === "object" && !Array.isArray(value) && "result" in value) return value.result;

  return frame.value ?? null;
}

export function pollTimeoutWithin(callTimeoutMs: number | undefined, remainingMs: number): number {
  const bounded = Math.max(MIN_POLL_TIMEOUT_MS, Math.round(remainingMs));

  return typeof callTimeoutMs === "number" && Number.isFinite(callTimeoutMs) ? Math.min(callTimeoutMs, bounded) : bounded;
}

export async function evalUntilTruthy(
  command: string,
  evaluate: (pollTimeoutMs: number) => Promise<string>,
  browser: string,
  _context: string | undefined,
  until: EvalUntil,
  sessionKnown: () => boolean = () => true,
): Promise<string> {
  const budgetMs = clamp(until.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const intervalMs = clamp(until.intervalMs, DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS, MAX_INTERVAL_MS);
  const start = Date.now();
  let polls = 0;
  let lastResult: unknown = null;
  let lastStatus: string | null = null;
  let lastError: unknown = null;
  let warnings: string[] = [];

  while (polls === 0 || Date.now() - start < budgetMs) {
    polls += 1;
    const raw = await evaluate(pollTimeoutWithin(undefined, budgetMs - (Date.now() - start)));
    let frame: { ok: boolean; status: string; value?: unknown; error?: unknown; warnings?: string[]; hint?: unknown };

    try {
      frame = JSON.parse(raw);
    } catch {
      return raw;
    }

    lastStatus = frame.status;
    warnings = Array.isArray(frame.warnings) ? frame.warnings : [];

    if (frame.ok) {
      lastResult = resultOf(frame);
      lastError = null;

      if (truthy(lastResult)) {
        return envelope({
          ok: true,
          command,
          status: "condition-met",
          value: { result: lastResult, polls, browser, budgetMs, intervalMs, elapsedMs: Date.now() - start },
          warnings,
          hint: "The expression evaluated truthy; value.result is what it returned on that poll.",
        });
      }
    } else {
      lastError = frame.error ?? null;

      if (noRetryChangesIt(frame.error, command)) {
        return envelope({
          ok: false,
          command,
          status: frame.status,
          error: frame.error as EnvelopeError,
          value: { polls, budgetMs, intervalMs, elapsedMs: Date.now() - start },
          warnings,
          hint: `The wait ended on poll ${polls}: this refusal says no retry changes it, so polling stopped. ${typeof frame.hint === "string" && frame.hint ? frame.hint : `Fix what error.message names, then call ${command} again.`}`,
        });
      }

      if (TERMINAL_EVAL_STATUSES.has(frame.status) || (NO_SESSION_CODES.has(errorCode(frame.error) ?? "") && !sessionKnown())) {
        return envelope({
          ok: false,
          command,
          status: frame.status,
          error: frame.error as EnvelopeError,
          value: { polls, budgetMs, intervalMs, elapsedMs: Date.now() - start },
          warnings,
          hint: `The eval was refused for a reason polling cannot change; fix that (the error says what), then call ${command} with until again.`,
        });
      }
    }

    if (Date.now() - start + intervalMs >= budgetMs) break;

    await sleep(intervalMs);
  }

  return envelope({
    ok: false,
    command,
    status: "timeout",
    error: {
      code: "E_WAIT_TIMEOUT",
      message: `The expression did not evaluate truthy in ${polls} poll${polls === 1 ? "" : "s"} over ${ruleDuration(Date.now() - start, { sentence: true })}.`,
    },
    value: { lastResult, lastStatus, ...(lastError ? { lastError } : {}), polls, budgetMs, intervalMs, elapsedMs: Date.now() - start },
    warnings,
    hint: `Call ${command} with the same expression and until to keep waiting; value.lastResult is the value the last poll returned${lastError ? ", and value.lastError why the last poll failed" : ""}. Never sleep or tail the session log in a shell to wait.`,
  });
}
