// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { ruleDuration } from "./time-rule";
import { callCanceled, unlessCanceled } from "./call-cancel";
import { reportProgress } from "./call-progress";
import { isEnvelope, reframed, type Envelope } from "./envelope";
import { missesSentence, outcomeClock, waitBound } from "./outcome-clock";
import { reviewStatusOf } from "./review-beside-submission";

type Args = Record<string, unknown>;

export const STORE_STATE_POLL_MS = 30_000;
export const STORE_STATE_BACKOFF_MAX_MS = 120_000;
export const STORE_REFRESH_EVERY_MS = 120_000;

const COMMAND = "extension_release_read";
const UNDER_WAY: ReadonlySet<string> = new Set(["pending", "queued", "dispatched", "submitted", "in-review", "in_review", "reviewing", "running"]);
const SETTLED: ReadonlySet<string> = new Set(["published", "approved", "rejected", "superseded", "signed", "failed", "withdrawn", "canceled"]);
const AUTH_CODES: ReadonlySet<string> = new Set(["E_AUTH_REQUIRED", "E_AUTH_DENIED"]);
const NARROWING_ARGS = ["include", "store", "submissionId", "project", "workspace", "refresh"] as const;

interface Watched {
  store: string;
  id: string;
  status: string;
  storeState: string;
  review: string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function row(value: unknown): Args | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Args) : null;
}

function parsed(answer: string): Envelope | null {
  try {
    const frame: unknown = JSON.parse(answer);

    return isEnvelope(frame) ? frame : null;
  } catch {
    return null;
  }
}

function asksStores(args: Args): boolean {
  const include = Array.isArray(args.include) ? args.include.map(String) : [];

  return include.length ? include.includes("stores") : !text(args.releaseId);
}

function watchedOf(frame: Envelope | null): Watched[] | null {
  const stores = row(row(frame?.value)?.stores);
  if (!frame?.ok || !stores) return null;

  const lookup = row(stores.submission);
  const found = lookup?.found === true ? row(lookup.submission) : null;
  if (found) return [entryOf(text(lookup?.store), found, null)];

  const rows = Array.isArray(stores.stores) ? stores.stores.map(row).filter((entry): entry is Args => entry !== null) : [];

  return rows.map((entry) => entryOf(text(entry.store), row(entry.lastSubmission), row(entry.review)));
}

function entryOf(store: string, submission: Args | null, review: Args | null): Watched {
  return {
    store,
    id: text(submission?.id),
    status: text(submission?.status).toLowerCase(),
    storeState: text(row(submission?.storeReview)?.state),
    review: text(review?.status).toLowerCase(),
  };
}

function awaitsVerdict(entry: Watched): boolean {
  if (!entry.id) return false;
  if (entry.storeState && reviewStatusOf(entry.storeState) === "pending") return true;
  if (entry.review === "pending") return true;
  if (UNDER_WAY.has(entry.status)) return true;

  return !SETTLED.has(entry.status) && !entry.storeState;
}

function stateKey(entries: Watched[]): string {
  const key = JSON.stringify(entries.map((entry) => [entry.store, entry.id, entry.status, entry.storeState, entry.review]));

  return key;
}

/* @invariant A STORE'S STATE WORD IS SAID ONLY FROM A CLOSED LIST. The
 * wait's sentence is relayed to the person, so the review or signing state a
 * store reports is printed only when it is one of the states the four stores
 * are known to answer, in its listed spelling; any other word reads "a state
 * it has not named", and the store, id and status print only in their
 * closed sets or shapes.
 */
const KNOWN_STORE_STATES = new Set(["UNREVIEWED", "AWAITING_REVIEW", "NOMINATED", "APPROVED", "PUBLIC", "DISABLED", "REJECTED", "PENDING_REVIEW", "IN_REVIEW", "STAGED", "PUBLISHED", "PUBLISHED_TO_TESTERS", "CANCELLED", "DRAFT", "IN_PROGRESS", "SUCCEEDED", "FAILED", "WAITING_FOR_REVIEW", "PENDING_DEVELOPER_RELEASE", "READY_FOR_SALE", "DEVELOPER_REJECTED", "METADATA_REJECTED", "PROCESSING_FOR_APP_STORE", "PREPARE_FOR_SUBMISSION", "INVALID_BINARY"]);

const WAIT_STORES = new Set(["chrome", "edge", "firefox", "safari"]);

const PLAIN_TOKEN = /^[A-Za-z0-9_-]{1,40}$/;

function storeStateWord(state: string): string {
  const known = state.trim().toUpperCase();

  return KNOWN_STORE_STATES.has(known) ? known : "a state it has not named";
}

function spoken(entries: Watched[]): string {
  const said = entries
    .filter((entry) => entry.id)
    .map((entry) => `${WAIT_STORES.has(entry.store) ? entry.store : "a store"} submission ${PLAIN_TOKEN.test(entry.id) ? entry.id.slice(0, 8) : ""} (${!entry.status ? "no status" : PLAIN_TOKEN.test(entry.status) ? entry.status : "a status it has not named"}${entry.storeState ? `, the store says ${storeStateWord(entry.storeState)}` : ""})`.replace("submission  (", "submission ("));

  return said.length ? said.join("; ") : "the stores' review and signing state";
}

function nextCall(args: Args, seconds: number): string {
  const kept = Object.fromEntries(NARROWING_ARGS.filter((key) => args[key] !== undefined && args[key] !== null).map((key) => [key, args[key]]));

  return `${COMMAND} ${JSON.stringify({ ...kept, waitSeconds: seconds })}`;
}

function retryAfterMs(frame: Envelope | null): number | null {
  const seconds = Number(row(frame?.value)?.retryAfterSeconds ?? row(frame?.error)?.retryAfterSeconds);

  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

function keepsRefresh(frame: Envelope, before: Envelope): Envelope {
  const value = row(frame.value) ?? {};
  const said = row(before.value)?.refresh;

  return value.refresh !== undefined || said === undefined ? frame : { ...frame, value: { ...value, refresh: said } };
}

function withStoreWait(frame: Envelope, wait: Args, said: string, warning?: string): string {
  const value = row(frame.value) ?? {};

  return reframed({
    ok: frame.ok,
    command: frame.command,
    status: frame.status,
    value: { ...value, storeWait: wait },
    error: frame.error ?? undefined,
    warnings: [...(frame.warnings ?? []), ...(warning ? [warning] : [])],
    hint: [said, text(frame.hint)].filter(Boolean).join(" "),
  });
}

/* @invariant A STORE READ THAT ASKS TO WAIT WAITS FOR THE STORE'S VERDICT,
 * NOT ONLY FOR A REFRESH. An extension_release_read naming stores and
 * waitSeconds reads the stores once; while a submission it shows still
 * awaits a review or signing verdict, the same call reads again every 30 s
 * and answers the moment any submission's status, store state or review
 * line differs from the first read. At the bound it answers the last read
 * with value.storeWait naming the seconds waited, what it waited on and the
 * one call that keeps waiting. A read refused for rate (the hosted lane
 * allows 120 platform calls a minute per login) waits the seconds the
 * refusal names, else twice the interval up to 120 s, and the call goes on;
 * other missed reads are counted and named at the bound, and a refused
 * login ends the wait with the last read. A refresh named with the wait is
 * sent again no more than once per two minutes, the platform's own refresh
 * window, and value.refresh, what the platform said about each store it was
 * asked to read, stays on the answer when a later read carries none (ledger
 * 2109). On 2026-12-08 Firefox unlisted signing took 12 reads over 9
 * minutes because waitSeconds covered only the refresh (ledger 1738).
 */
export async function answerOnceStoresMove(args: Args, call: (args: Args) => Promise<string>): Promise<string> {
  const named = args.waitSeconds !== undefined && args.waitSeconds !== null;
  const boundSeconds = named ? waitBound(args.waitSeconds) : 0;
  if (!named || boundSeconds <= 0 || !asksStores(args)) return call(args);

  const started = outcomeClock.now();
  const first = await call(args);
  const firstFrame = parsed(first);
  const baseline = watchedOf(firstFrame);
  if (!firstFrame || !baseline) return first;

  if (!baseline.some(awaitsVerdict)) {
    return withStoreWait(
      firstFrame,
      { waitedSeconds: 0, changed: false, waitingOn: null },
      `This call did not wait: no submission it read awaits a review or signing verdict (${spoken(baseline)}).`,
    );
  }

  const boundMs = boundSeconds * 1000;
  const startKey = stateKey(baseline);
  const waitingOn = spoken(baseline.filter(awaitsVerdict));
  const refresh = Array.isArray(args.refresh) && args.refresh.length ? args.refresh : null;
  const { waitSeconds: _asked, refresh: _refresh, ...plain } = args;
  const waited = (): number => Math.round((outcomeClock.now() - started) / 1000);
  let last = firstFrame;
  let intervalMs = STORE_STATE_POLL_MS;
  let pauseMs = intervalMs;
  let refreshedAt = started;
  let misses = 0;
  let lastMiss = "";

  for (;;) {
    const elapsed = outcomeClock.now() - started;

    if (elapsed >= boundMs || callCanceled()) {
      const seconds = waited();

      return withStoreWait(
        last,
        { waitedSeconds: seconds, changed: false, waitingOn, nextCall: nextCall(args, boundSeconds), pollSeconds: STORE_STATE_POLL_MS / 1000, ...(misses ? { readProblem: missesSentence(misses, seconds, lastMiss, "the stores") } : {}) },
        `This call waited ${ruleDuration(seconds * 1000, { sentence: true })} for the store's review or signing state to change, reading every ${ruleDuration(STORE_STATE_POLL_MS, { sentence: true })}, and it has not: ${waitingOn}. To keep waiting, call ${nextCall(args, boundSeconds)}.`,
        misses ? `Some reads during the wait missed: ${missesSentence(misses, seconds, lastMiss, "the stores")}.` : undefined,
      );
    }

    reportProgress(`Waiting for a store verdict on ${waitingOn} (${ruleDuration(waited() * 1000, { sentence: true })} of ${ruleDuration(boundSeconds * 1000, { sentence: true })})`);
    await unlessCanceled(outcomeClock.sleep(Math.min(pauseMs, boundMs - elapsed)));
    if (callCanceled()) continue;

    const refreshes = refresh !== null && outcomeClock.now() - refreshedAt >= STORE_REFRESH_EVERY_MS;
    const answer = await call(refreshes ? { ...plain, refresh } : plain);
    const frame = parsed(answer);
    if (refreshes) refreshedAt = outcomeClock.now();

    if (frame && !frame.ok && frame.status === "rate-limited") {
      misses += 1;
      lastMiss = frame.error?.message ?? "the platform answered rate-limited";
      intervalMs = Math.min(intervalMs * 2, STORE_STATE_BACKOFF_MAX_MS);
      pauseMs = retryAfterMs(frame) ?? intervalMs;
      continue;
    }

    pauseMs = intervalMs;

    if (frame && !frame.ok && AUTH_CODES.has(text(frame.error?.code))) {
      const seconds = waited();

      return withStoreWait(
        last,
        { waitedSeconds: seconds, changed: false, waitingOn, endedEarly: true, loginRefusal: text(frame.error?.message) || text(frame.status) },
        `This call waited ${ruleDuration(seconds * 1000, { sentence: true })} for the store's review or signing state to change and ended early: the login was refused on the next read, and value.storeWait.loginRefusal holds the refusal's own words. This is the last read.`,
      );
    }

    const now = watchedOf(frame);

    if (!frame || !now) {
      misses += 1;
      lastMiss = frame?.error?.message ?? "the read answered nothing readable";
      continue;
    }

    last = keepsRefresh(frame, last);

    if (stateKey(now) !== startKey) {
      return withStoreWait(
        last,
        { waitedSeconds: waited(), changed: true, waitingOn },
        `This call waited ${ruleDuration(waited() * 1000, { sentence: true })} for the store's review or signing state to change, and it changed: ${spoken(now)}.`,
      );
    }
  }
}
