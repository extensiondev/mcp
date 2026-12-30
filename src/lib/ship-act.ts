// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { approvalOutcomeKind, approvalRoundTrip, approvalStepLink } from "./approval-outcome";
import { namedRefusalOf } from "./named-refusal";
import { billingUrl } from "./console-urls";
import { envelope, reframed, type ErrorCode, type ParsedFrame } from "./envelope";
import {
  actionFingerprint,
  requestApprovalAfterRefusal,
  type ApprovalScope,
} from "./approval-gate";
import {
  OWNER_REQUIRED_CODE,
  openProjectApi,
  platformApiGet,
  projectApiOpenFailure,
  projectApiReadFailure,
  projectApiSend,
  tokenRefusal,
  type ProjectApi,
  type ProjectApiRefusal,
} from "./project-api";
import { allowanceRefusal, allowanceValue, pricedRefusal } from "./platform-hold";
import { isRow, text } from "./row";
import { byHandFields, byHandSentence, offLaneHandOf, offLaneTruthOf } from "./store-act-by-hand";
import { ruleDuration } from "./time-rule";

import type { ExpiredApproval } from "./approval-verify";

export { isRow, text };

type Row = Record<string, unknown>;

function closed(message: string): string {
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

export interface ShipAct {
  command: string;
  act: string;
  action: string;
  route: string;
  path?: string;
  hints?: (code: string, retryAfterSeconds?: number, body?: Row) => string | undefined;
  method?: "POST" | "PUT";
  body: Row;
  approvalBody?: Row;
  approvalId?: string;
  description: string;
  reason: string;
  stateRead: string;
  irreversible?: boolean;
  scopeFits: (scope: ApprovalScope) => boolean;
  project?: string;
  apiHint?: string;
  value?: Row;
}

/* @invariant A REFUSED DISPATCH THAT GAVE THE GRANT BACK IS A RETRY, NOT A
 * FRESH ASK. The platform answers approvalRefunded true only when it proved
 * nothing ran and deleted the grant's used marker, so the same approvalId
 * spends once more; asking the owner again would be the second click day two
 * paid for. The next step says so to the person and the hint to the agent.
 */
export const REFUNDED_SAY =
  "The platform could not start it, so nothing ran and your approval still stands. Say try again and I run it again with the same approval.";

export const REFUNDED_STEP = { kind: "retry", say: REFUNDED_SAY, url: null } as const;

const ALLOWANCE = new Set(["burst_cap", "monthly_cap", "CREDIT_EXHAUSTED", "RATE_LIMITED"]);
const UNSURE = new Set(["counter_unavailable", "entitlement_unavailable", "kill_switch", "unattributed"]);
const STORES_READ = "extension_release_read (include: [\"stores\"])";
const DRAFT_LABELS = { chrome: "Chrome", edge: "Edge", safari: "Safari" } as const;
const STORE_DRAFT_LABELS: Record<string, string> = DRAFT_LABELS;

export type PublishStore = keyof typeof DRAFT_LABELS;

export const PUBLISH_STORES: readonly PublishStore[] = Object.keys(DRAFT_LABELS) as PublishStore[];

function oneOf(words: string[]): string {
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}` : words.join("");
}

export const PUBLISH_BROWSERS_WORDS = oneOf(PUBLISH_STORES.map((store) => `["${store}"]`));

const HINTS: Record<string, string> = {
  BUILD_DISPATCH_DISABLED: "Dispatch is paused for every project right now, so nothing ran. Try again later.",
  NO_SOURCE_REPO: "This project has no source repository connected, so there is no repository to open a pull request in. Connect one in the console's project settings.",
  UNKNOWN_CHANNEL: 'Pass one of the channels the message lists, or add this one with extension_builds_act (action: "create-channel") first.',
  CHANNEL_STATE_INDETERMINATE: "The platform could not read the project's channels just now. Call again in a moment.",
  NO_ROLLBACK_TARGET: "This channel has served no earlier build, so there is nothing to return to. To change what it serves, promote another build with extension_release_promote (buildId, channel).",
  ROLLBACK_HISTORY_UNREADABLE: "The platform could not read the channel's history just now, so it did not guess. Call again in a moment.",
  ROLLBACK_TARGET_MOVED: "The channel's history moved since this was asked. Call again with no approvalId for an approval of the build it would return to now.",
  RELEASE_WORKFLOW_NOT_FOUND: "The platform has no release setup for this project yet. Saving the project settings in the console sets it up again.",
  SUBMISSION_NOT_IN_REVIEW: `Only a submission the store is still reviewing can be withdrawn. Read each store's latest submission and its review state with ${STORES_READ}.`,
  SUBMISSION_NOT_FOUND: `Read the submission ids with ${STORES_READ} and pass one as submissionId.`,
  SUBMISSION_NOT_JOINABLE: `The platform cannot tie this submission to its store record, so it did not act on it. Read it with ${STORES_READ}.`,
  ROLLOUT_STORE_NOT_SUPPORTED: "A staged rollout is a Chrome Web Store feature; no other store exposes one.",
  ROLLOUT_NOT_STAGED: "This project has no Chrome staged rollout, so there is no rollout to raise. Staged publish is turned on in the project's Chrome store settings in the console and applies from the next submission.",
  ROLLOUT_NOT_HIGHER: 'Pass a deployPercentage above the current one; extension_release_read (include: ["rollout"]) reads it.',
  ROLLOUT_PERCENTAGE_INVALID: "Pass deployPercentage as a whole number from 1 to 100.",
  ROLLOUT_PERCENTAGE_OUT_OF_RANGE: "Pass deployPercentage as a whole number from 1 to 100; stopping a rollout is done in the Chrome Web Store dashboard.",
  SAFARI_NEWER_BUILD: `A newer Safari TestFlight build is a draft, so the older build was not sent and no approval was spent. Call publish with no submissionId, or with newerSubmissionId, so the approval names the newer build; ${STORES_READ} lists both.`,
  SAFARI_NEWER_BUILD_UNREAD: `A newer Safari build's run failed after its upload and Apple has not been read for it yet: the platform's message says whether the poll has not run, ran and could not read App Store Connect, or found no build number to ask with, and it asked the project's store poller again, so nothing was sent and no approval was requested. Call publish again in a few minutes; ${STORES_READ} shows the newer submission once it reads draft, and value.readBack carries the poll's own account.`,
  SAFARI_NEWER_BUILD_UNREADABLE: `A newer Safari build's run failed after its upload and the store poll could not read it back from App Store Connect after its last attempts (value.readBack says how many, when and why), so the newest build is not offered by default and no approval was requested. Name the build to send with buildNumber, or the submission with submissionId, and the platform sends that one; or fix what value.readBack names and call publish again.`,
  SAFARI_BUILD_NOT_FOUND: `No Safari submission carries the TestFlight build number named, so nothing was sent and no approval was requested; value.knownBuildNumbers lists the builds on record. Call publish with one of them, or with no buildNumber to send the newest; ${STORES_READ} shows each submission's build.`,
  SAFARI_BUILD_NUMBER_INVALID: "buildNumber is the TestFlight build number Apple shows, a whole number above zero. Nothing was sent.",
  SAFARI_VERSION_IN_REVIEW: `Apple holds another App Store version of this app for review and creates no other version meanwhile, so the draft was not sent and no approval was spent. Ask for its withdrawal with extension_approvals_request {act: "extension_submit", args: {action: "cancel", store: "safari", submissionId: value.heldSubmissionId}}, run it with extension_submit and that approvalId once a workspace owner approves it, then call publish again; ${STORES_READ} shows the held version.`,
  PUBLISH_IN_FLIGHT: `The publish you asked for is already on its way and nothing was dispatched again. Read the record with ${STORES_READ}, or call extension_submission_read {action: "status"} when it exists, and never send the draft again while it is on its way.`,
  SAFARI_NOT_PENDING_RELEASE: `App Store Connect holds no version waiting for a developer release, so nothing was released and no approval was requested; the message names the state Apple last reported. A version goes on sale here only after Apple approves it under manual release; ${STORES_READ} shows each Safari submission's state.`,
  SAFARI_RELEASE_NOT_MANUAL: "App Store Connect reads this version as releasing on its own after approval, so there is no manual release to make and no approval was requested. The release mode is the `- Release:` line under `## Safari` in STORE.md; extension_submit {action: \"sync-listing\", browsers: [\"safari\"]} carries it to App Store Connect.",
  RELEASE_STORE_NOT_SUPPORTED: "A manual release is an App Store act; Chrome, Edge and Firefox put an approved version live on their own. Call release with browsers [\"safari\"].",
  RELEASE_IN_FLIGHT: `The release you asked for is already on its way and nothing was dispatched again. Read the record with ${STORES_READ} before asking again.`,
  CANCEL_IN_FLIGHT: `The withdrawal you asked for is already on its way and nothing was dispatched again. Read the record with ${STORES_READ} before asking again.`,
  SUBMISSION_NOT_CANCELLABLE: `The store holds no review to withdraw for this submission; the platform read the store's current state before asking anyone to approve. ${STORES_READ} reads the record it settled.`,
  REVIEW_RECORD_STALE: `The store's last answer about this submission is older than a day and the platform could not read the store for this project from here, so it asked the project's poller instead of withdrawing on a stale record. Read the submission again in a few minutes with ${STORES_READ}, then call again.`,
  VERSION_NOT_AHEAD: "Pass a version above the current one, or a level instead of a version.",
  TESTING_WORKSPACE_READ_ONLY: "This is a testing workspace, which reads but does not change anything.",
};

/* @invariant A STORE REFUSAL HINT NAMES THE STORE OF THE CALL. Rebeccat's
 * Safari publish of 2026-10-28 was answered "Only a Chrome draft can be sent
 * to review" for a Safari submission, because the hint table was written when
 * Chrome was the only store with a draft act. The draft hints are written for
 * the store the act named, and a call that names none keeps Chrome.
 */
const LANE_KEY_ACTS: Record<string, string> = {
  publish: "call publish again",
  release: "call release again",
  rollout: "call rollout again",
  cancel: "call cancel again",
  submit: "submit the build again",
  upload: "submit the build again",
};

function laneKeyHint(body: unknown, act: string): string {
  const row = isRow(body) ? body : {};
  const open = "Open the project in the console to confirm it still exists";

  if (row.refusedBeforeApproval !== true) {
    return `This project has no lane key, so the queued upload had nowhere to run: nothing was sent to the store and the approval went back. ${open}, then submit the build again.`;
  }

  const named = act || text(row.act);
  const again = LANE_KEY_ACTS[named] ?? "make the same call again";

  return `This project has no lane key, so the platform had nowhere to run ${named ? `the ${named}` : "this"}: nothing was sent to the store and no approval was asked for. ${open}, then ${again}.`;
}

function storeDraftHint(code: string, store: string): string | undefined {
  const label = STORE_DRAFT_LABELS[store] ?? STORE_DRAFT_LABELS.chrome!;
  const browser = STORE_DRAFT_LABELS[store] ? store : "chrome";

  if (code === "SUBMISSION_NOT_DRAFT") {
    return `For ${label}, only a draft can be sent to review. Read each submission's state with ${STORES_READ}, or call publish with no submissionId to send the newest draft.`;
  }

  if (code === "NO_CHROME_DRAFT") {
    return `There is no ${label} draft to send yet. Submit a build with extension_submit (browsers: ["${browser}"], dryRun: false); it lands as ${browser === "safari" ? "a TestFlight draft" : "a draft"}, and publish sends that draft to review.`;
  }

  return undefined;
}

export function shipRefusalHint(code: string, retryAfterSeconds?: number, store = "", body?: unknown, act = "", billing = ""): string | undefined {
  const allowance = allowanceRefusal(body, billing);
  if (allowance) return allowance.message;

  const priced = pricedRefusal(code, body);
  if (priced) return priced.hint;

  const wait = retryAfterSeconds ? ` The platform asks to wait ${ruleDuration(retryAfterSeconds * 1000, { sentence: true })} before the next try.` : "";
  const drafted = storeDraftHint(code, store);

  if (drafted) return drafted;

  const truth = offLaneTruthOf(code, body);

  if (truth) return truth;
  if (code === "NO_LANE_KEY") return laneKeyHint(body, act);

  if (code === "burst_cap") return `The workspace dispatched too many runs in the last hour.${wait} Nothing ran.`;
  if (code === "RATE_LIMITED") return `This login made too many of these requests.${wait}`;
  if (UNSURE.has(code)) return `The platform could not confirm this is within the workspace's allowance, so it refused instead of guessing.${wait || " Try again shortly."}`;

  return HINTS[code] ?? namedRefusalOf(code)?.hint;
}

const STATE_CODES: Record<string, string> = {
  SUBMISSION_NOT_CANCELLABLE: "store-not-reviewing",
  REVIEW_RECORD_STALE: "review-record-stale",
};

const RELEASE_STATE_CODES = new Set(["SAFARI_NOT_PENDING_RELEASE", "SAFARI_RELEASE_NOT_MANUAL"]);

function refusedStatus(act: string): string {
  return `${act}-refused`;
}

/* @invariant THE STORE'S CURRENT STATE IS ANSWERED AS A STATE, WITH NO
 * APPROVAL ASKED. The platform re-polls a day-old review before it mints an
 * approval, and its refusal carries the state it read and when; the answer
 * carries the same and says it in one sentence, so an owner is never asked
 * to approve withdrawing a review the store already ended.
 */
function storeStateFields(code: string, body: Row): Row {
  const status = STATE_CODES[code];
  if (!status) return {};

  const state = text(body.state);
  const checkedAt = text(body.checkedAt);
  const visibility = text(body.visibility);
  const say =
    code === "SUBMISSION_NOT_CANCELLABLE"
      ? `The Chrome Web Store says ${state || "there is no active submission"}${visibility ? ` (${visibility})` : ""}${checkedAt ? `, read ${checkedAt}` : ""}, so there is no review to withdraw and no approval was requested. Say status to read the record.`
      : `The store's last answer about this submission${state ? ` (${state}${checkedAt ? `, ${checkedAt}` : ""})` : ""} is older than a day and the platform could not read the store from here, so it asked the project's poller and withdrew nothing; no approval was requested. Say status again in a few minutes.`;

  return {
    ...(state ? { state } : {}),
    ...(checkedAt ? { checkedAt } : {}),
    ...(visibility ? { visibility } : {}),
    ...(text(body.recordStatus) ? { recordStatus: text(body.recordStatus) } : {}),
    sayToPerson: say,
  };
}

function refusal(act: ShipAct, read: ProjectApiRefusal, api: ProjectApi): string {
  const body = isRow(read.body) ? read.body : {};
  const before = body.refusedBeforeApproval === true;
  const hand = offLaneHandOf(read.code, body);
  const handSay = hand ? byHandSentence(text(body.message) || read.message, hand) : "";
  const billing = billingUrl(api.ref.workspace, act.apiHint);
  const allowance = allowanceRefusal(read.body, billing);
  const hint = handSay || allowance?.message || (act.hints?.(read.code, read.retryAfterSeconds, body) ?? shipRefusalHint(read.code, read.retryAfterSeconds, text(act.value?.store), read.body, act.act, billing));
  const ownerOnly = read.code === OWNER_REQUIRED_CODE;
  const named = namedRefusalOf(read.code);
  const status = ownerOnly
    ? "needs-owner"
    : (named?.status ??
      STATE_CODES[read.code] ??
      (read.status === 400
        ? "bad-request"
        : ALLOWANCE.has(read.code) || read.status === 429
          ? read.code === "BUILD_DISPATCH_DISABLED"
            ? "paused"
            : "rate-limited"
          : refusedStatus(act.act)));
  const code: ErrorCode = status === "bad-request" ? "E_BAD_REQUEST" : read.status === 403 ? "E_AUTH_DENIED" : "E_PLATFORM";
  const refunded = Boolean(act.approvalId) && body.approvalRefunded === true;
  const spent = act.approvalId && !before && !refunded && !named;

  return envelope({
    ok: false,
    command: act.command,
    status,
    value: {
      action: act.act,
      project: `${api.ref.workspace}/${api.ref.project}`,
      ...(act.value ?? {}),
      ...(before ? { refusedBeforeApproval: true } : {}),
      ...(read.code === "LISTING_INCOMPLETE" ? { listingIncomplete: body } : {}),
      ...(body.row !== undefined ? { row: body.row } : {}),
      ...storeStateFields(read.code, body),
      ...(RELEASE_STATE_CODES.has(read.code)
        ? {
            ...(text(body.state) ? { state: text(body.state) } : {}),
            ...(text(body.checkedAt) ? { checkedAt: text(body.checkedAt) } : {}),
            ...(text(body.version) ? { version: text(body.version) } : {}),
            ...(text(body.buildNumber) ? { buildNumber: Number(text(body.buildNumber)) } : {}),
          }
        : {}),
      ...(act.act === "release" && text(body.connectUrl) ? { connectUrl: text(body.connectUrl) } : {}),
      ...(text(body.uploadRunState)
        ? {
            uploadRunState: text(body.uploadRunState),
            ...(text(body.submissionId) ? { submissionId: text(body.submissionId) } : {}),
            ...(text(body.buildId) ? { buildId: text(body.buildId) } : {}),
          }
        : {}),
      ...(text(body.newerSubmissionId)
        ? {
            newerSubmissionId: text(body.newerSubmissionId),
            ...(text(body.newerBuildNumber) ? { newerBuildNumber: Number(text(body.newerBuildNumber)) } : {}),
            ...(body.refreshRequested === true ? { refreshRequested: true } : {}),
          }
        : {}),
      ...(read.code === "SAFARI_BUILD_NOT_FOUND"
        ? {
            ...(text(body.buildNumber) ? { buildNumber: Number(text(body.buildNumber)) } : {}),
            ...(Array.isArray(body.knownBuildNumbers) ? { knownBuildNumbers: body.knownBuildNumbers } : {}),
            ...(text(body.submissionId) ? { submissionId: text(body.submissionId) } : {}),
          }
        : {}),
      ...(read.retryAfterSeconds ? { retryAfterSeconds: read.retryAfterSeconds } : {}),
      ...allowanceValue(allowance),
      ...(hand ? byHandFields(handSay, hand) : {}),
      ...(named ? { sayToPerson: named.say, nextStep: named.nextStep } : {}),
      ...(refunded ? { approvalId: act.approvalId, approvalRefunded: true, sayToPerson: REFUNDED_SAY, nextStep: REFUNDED_STEP } : {}),
    },
    error: {
      code,
      name: ownerOnly ? "OwnerRequired" : (named?.name ?? "ActRefused"),
      ...(read.code ? { platformCode: read.code } : {}),
      message: hand ? handSay : allowance ? allowance.message : before ? `${closed(read.message)} Nothing ran and no approval was requested.` : read.message,
    },
    ...(ownerOnly
      ? { hint: "Only a login approved by a workspace owner may do this. Ask an owner to sign in with extension_auth_login and run it, or to do it in the console." }
      : refunded
        ? { hint: `${hint ? `${hint} ` : ""}Nothing ran and the approval was not spent: call again with the same arguments and approvalId ${act.approvalId}.` }
        : hint
          ? { hint }
          : {}),
    warnings: [spent ? `This call carried approvalId ${act.approvalId}, which the platform may have spent; read ${act.stateRead} before asking for a fresh one.` : null],
  });
}

function scopeOf(raw: unknown): ApprovalScope | null {
  if (!isRow(raw)) return null;

  const scope: ApprovalScope = {};

  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") scope[key] = value;
    else if (Array.isArray(value) && value.every((v) => typeof v === "string")) scope[key] = value as string[];
    else return null;
  }

  return scope;
}

/* @invariant A SHIP ACT ASKS THE PLATFORM BEFORE IT ASKS A PERSON, AND ASKS A
 * PERSON TO APPROVE ONLY WHAT THIS CALL SENT. The act route runs every
 * precondition first and answers with the approval request it would honor;
 * that request is passed on only when it names this act and a scope that
 * matches the call's own arguments, so an owner is never shown an approval
 * that could not authorize the call the agent will repeat.
 */
function supersededSentence(earlier: Row, newUrl: string): string {
  const id = text(earlier.approvalId);
  const said = text(earlier.status) === "pending" ? "still waits on the owner and" : "is approved but unspent, yet it";

  return `Approval ${id} ${said} names build ${text(earlier.buildSha)}; the latest build is ${text(earlier.latestBuildSha)}, so ${id} will not be spent. The owner approves the new one${newUrl ? ` at ${newUrl}` : ""} instead.`;
}

function withSupersededApproval(body: unknown, out: string): string {
  const earlier = isRow(body) && isRow((body as Row).supersededApproval) ? ((body as Row).supersededApproval as Row) : null;
  if (!earlier || !text(earlier.approvalId) || !text(earlier.buildSha) || !text(earlier.latestBuildSha)) return out;

  let answer: Row;

  try {
    answer = JSON.parse(out) as Row;
  } catch {
    return out;
  }

  const value = isRow(answer.value) ? (answer.value as Row) : {};
  const said = supersededSentence(earlier, text(value.approvalUrl));
  const hint = text(answer.hint);

  return reframed({ ...answer, value: { ...value, supersededApproval: earlier }, hint: hint ? `${said} ${hint}` : said } as ParsedFrame);
}

async function askForApproval(act: ShipAct, read: ProjectApiRefusal, api: ProjectApi, renewing?: ExpiredApproval): Promise<string> {
  const asked = isRow(read.body) && isRow((read.body as Row).approvalRequest) ? ((read.body as Row).approvalRequest as Row) : {};
  const scope = scopeOf(asked.scope);
  const fits =
    text(asked.action) === act.action &&
    scope !== null &&
    actionFingerprint(act.action, scope) === text(asked.fingerprint) &&
    act.scopeFits(scope);

  if (!fits || !scope) {
    return envelope({
      ok: false,
      command: act.command,
      status: refusedStatus(act.act),
      value: { action: act.act, ...(act.value ?? {}), approvalRequest: asked },
      error: {
        code: "E_PLATFORM",
        name: "ApprovalRequestMismatch",
        message: "The platform asked for an approval of something other than what this call sent, so no approval was requested and nothing ran.",
      },
    });
  }

  return withSupersededApproval(read.body, await requestApprovalAfterRefusal({
    command: act.command,
    action: act.action,
    scope,
    description: act.description,
    token: api.token,
    api: act.apiHint,
    refusedStatus: refusedStatus(act.act),
    refusalHint: (code, body) => shipRefusalHint(code, undefined, text(act.value?.store), body, act.act, billingUrl(api.ref.workspace, act.apiHint)),
    ...(act.approvalBody ? { body: act.approvalBody } : {}),
    reason: act.reason,
    stateRead: act.stateRead,
    irreversible: act.irreversible,
    ...(renewing ? { renewing } : {}),
  }));
}

export async function openShipApi(command: string, args: { project?: string; api?: string }, value: Row): Promise<{ api: ProjectApi } | { refused: string }> {
  const opened = await openProjectApi({ command, project: args.project, api: args.api, renew: true });
  if (!opened.ok) return { refused: projectApiOpenFailure(command, opened, { api: args.api, name: "Ship", value }) };

  return { api: opened.api };
}

function answersFreshLink(out: string): boolean {
  try {
    return Boolean(approvalStepLink(JSON.parse(out)));
  } catch {
    return false;
  }
}

export async function runShipAct(act: ShipAct, api: ProjectApi, renewing?: ExpiredApproval): Promise<{ ok: true; json: Row } | { ok: false; out: string }> {
  const approvalId = text(act.approvalId);
  const body = { ...act.body, ...(approvalId ? { approvalId } : {}) };
  const sent = act.path ? await platformApiGet<Row>(api, act.path, undefined, { method: act.method ?? "POST", body }) : await projectApiSend<Row>(api, act.method ?? "POST", act.route, body);
  if (sent.ok) return { ok: true, json: isRow(sent.json) ? sent.json : {} };

  const context = { workspace: api.ref.workspace, project: `${api.ref.workspace}/${api.ref.project}` };
  const value = { action: act.act, ...(act.value ?? {}) };

  if (sent.held || sent.status === 0 || tokenRefusal(sent.code, context)) {
    return { ok: false, out: projectApiReadFailure(act.command, sent, { api: act.apiHint, name: "Ship", value, context }) };
  }

  if (!approvalId && sent.code === "APPROVAL_REQUIRED") return { ok: false, out: await askForApproval(act, sent, api, renewing) };

  const renewed = approvalId && !renewing && approvalOutcomeKind(sent.code) === "expired" ? await runShipAct({ ...act, approvalId: undefined }, api, { approvalId, expiresAt: isRow(sent.body) ? text((sent.body as Row).expiresAt) : "" }) : null;

  if (renewed && (renewed.ok || answersFreshLink(renewed.out))) return renewed;

  const answered = approvalRoundTrip({
    command: act.command,
    platformCode: sent.code,
    message: sent.message,
    approvalId,
    undone: "Nothing was done by this call.",
    api: act.apiHint,
    value,
    stateRead: act.stateRead,
    retryAfterSeconds: sent.retryAfterSeconds,
    expiresAt: isRow(sent.body) && typeof sent.body.expiresAt === "string" ? sent.body.expiresAt : undefined,
  });

  if (answered) return { ok: false, out: answered };

  return { ok: false, out: refusal(act, sent, api) };
}

export function badShipRequest(command: string, act: string, name: string, message: string): string {
  return envelope({
    ok: false,
    command,
    status: "bad-request",
    value: { action: act },
    error: { code: "E_BAD_REQUEST", name, message },
  });
}
