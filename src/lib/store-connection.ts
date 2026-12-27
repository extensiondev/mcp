// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { ConsoleProjectPage, consoleWorkspacePath } from "@extension.dev/urls/paths";

import { approvalSubjectPhrase, subjectOf } from "./approval-subject";
import { consoleBase, consoleProjectUrl } from "./console-urls";
import { composedDashboardUrl } from "./dashboard-url-meter";
import { envelope, isEnvelope, reframed } from "./envelope";
import { platformVersionNote, sourceFirstSentence } from "./hand-upload";
import { itemPackageUrl, packageAddressMode, packageFileOf, packagePathOf, type PackageScope } from "./package-address";
import { mcpOrigins } from "./origins";
import { isRow, text } from "./row";
import { dropTrailing } from "./linear-text";
import { localMoment } from "./device-wait";

import type { ProjectRef } from "./registry";

type Row = Record<string, unknown>;

export const REVIEW_PROMISE = "Nothing goes to review until you publish.";
export const NOT_CONNECTED_CODES = new Set(["STORE_NOT_CONNECTED", "STORE_CONNECTION_UNHEALTHY"]);
export const ITEM_NOT_LINKED_CODE = "STORE_ITEM_NOT_LINKED";

const CHROME_DASHBOARD = "https://chrome.google.com/webstore/devconsole";

function consolePageOnly(url: string, consoleUrl: string): string {
  try {
    const page = new URL(url);

    return page.origin === new URL(consoleUrl).origin ? page.href : "";
  } catch {
    return "";
  }
}

export type ConnectionSource = "project" | "workspace";

export interface StoreConnection {
  kind: string | null;
  source?: ConnectionSource;
  connectedAs: string | null;
  healthy: boolean | null;
  itemId: string | null;
  itemLinked?: boolean;
  reason?: string;
  cause?: string;
  itemUrl?: string;
  state?: string;
}

export const WORKSPACE_RECONNECT_STATE = "workspace-reconnect-required";

/* @invariant A WORKSPACE ACCOUNT SAVED BEFORE THE PLATFORM'S VAULT IS
 * RECONNECTED WITH THE SAME KEY, NEVER REPLACED. The platform answers such an
 * account as connection.state "workspace-reconnect-required" with its own
 * sentence in reason. On 2026-10-25 the preflight read it as not connected and
 * told Rebeccat's owner to generate a new AMO key, which revokes the old one
 * for every sibling project. So the answer is the platform's sentence and the
 * workspace's Store accounts page, never a store's key page.
 */
export function workspaceReconnectSentences(reason: string, accountsUrl: string): string {
  const said = reason.trim() || "This project uses a workspace store account saved before the platform kept store keys itself, so no run can read it yet. A workspace owner reconnects it once in the workspace's Store accounts with the same key the workspace already uses.";

  return `${said} The workspace's Store accounts page is ${accountsUrl}; then say preflight again.`;
}

export interface ItemLinkUrls {
  newItemUrl: string;
  packageUrl: string;
  linkItemUrl: string;
  head?: string;
  headRoute?: string;
}

export type NextStepKind = "connect" | "configure" | "link-item" | "submit" | "approve" | "publish" | "resubmit" | "preflight" | "watch" | "sync-listing" | "screenshot" | "dashboard" | "release" | "login" | "done";

export interface NextStep {
  kind: NextStepKind;
  say: string;
  url: string | null;
  replace?: true;
}

const DRAFT_STORES = new Set(["chrome", "edge"]);

export const CHROME_VISIBILITY_LINE = "The item's visibility is the `- Visibility:` line in STORE.md's Chrome section; the guided first listing sets it on Distribution, and a first draft is never public.";

const OPEN_SHEET_STATES: ReadonlySet<string> = new Set(["first-submission-to-do", "first-submission-waiting"]);

export const FIRST_SUBMISSION_LIVE_STATUS = "first-submission-already-live";

export function chromeItemLive(status: string, value: unknown): boolean {
  if (status === FIRST_SUBMISSION_LIVE_STATUS) return true;
  if (status !== "first-submission-done" || !value || typeof value !== "object") return false;

  const read = (value as { read?: unknown }).read;

  return Boolean(read) && typeof read === "object" && String((read as { word?: unknown }).word ?? "") === "published";
}

export function listingFillable(store: string, status: string, value: unknown): boolean {
  return OPEN_SHEET_STATES.has(status) || (store === "chrome" && chromeItemLive(status, value));
}

export function nextStep(kind: NextStepKind, say: string, url?: string): NextStep {
  return { kind, say, url: url || null };
}

const STORE_NAMES: Record<string, string> = {
  chrome: "the Chrome Web Store",
  edge: "Edge Add-ons",
  firefox: "Firefox Add-ons",
  safari: "the App Store",
};

export function storeNames(stores: string[]): string {
  const names = stores.map((store) => STORE_NAMES[store] ?? store);

  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "the store";
}

/* @invariant THE SAVED MODE DECIDES, AND THE WORDS FOLLOW IT. Cezar ruled on
 * 2026-08-05 that a machine-lane upload stops at the safe outcome only where
 * the store config never stated a mode, and that an explicit mode is honored
 * whoever saved it. Chrome's draft-until-public and Edge's draft are the
 * unstated defaults, so an upload under them stays a draft; Chrome public or
 * staged and Edge review send the upload on to review. On 2026-10-21 the
 * approval said "for store review" beside "nothing goes to review", so every
 * sentence here now reads the mode first and says which of the two is true.
 */
const DRAFT_MODE_IDS: Record<string, ReadonlySet<string>> = {
  chrome: new Set(["draft-until-public", "draft"]),
  edge: new Set(["draft"]),
};

const DRAFT_MODE_LABELS: Record<string, string> = {
  chrome: "Draft until published",
  edge: "Draft only",
};

export type ModeIds = Record<string, string | undefined>;

export function uploadStopsAtDraft(store: string, modeId?: string | null): boolean {
  if (!DRAFT_STORES.has(store)) return false;

  const id = String(modeId || "").trim();

  return !id || (DRAFT_MODE_IDS[store]?.has(id) ?? false);
}

export function broadModeSentence(store: string, modeId: string): string {
  const name = STORE_NAMES[store] ?? store;

  return `Under ${name}'s saved mode "${modeId}" this upload goes on to review after it lands; to stop at a draft instead, set that mode to "${DRAFT_MODE_LABELS[store] ?? "draft"}" in the console store settings before approving.`;
}

export type OffLaneSubmits = Record<string, string>;

/* @invariant A STORE WHOSE SUBMIT THE LANE DOES NOT RUN IS NEVER OFFERED
 * A SUBMIT. On 2026-11-30 the App Store preflight answered "Every check for
 * the App Store is green. I submit it after one owner approval" and the
 * submit then answered STORE_ACT_NOT_ON_LANE with a Transporter hand step
 * (MCP ledger 1360). The caller names each store whose submit is off the
 * lane with the platform's own sentence for it; such a store reads as a
 * ready listing whose submit runs elsewhere, and a step whose every store is
 * off the lane is a dashboard step, never kind "submit".
 */
export function submitStep(stores: string[], modes: ModeIds = {}, offLane: OffLaneSubmits = {}): NextStep {
  const away = stores.filter((store) => typeof offLane[store] === "string");

  if (away.length === 0) return laneSubmitStep(stores, modes);

  const handSay = away
    .map((store) => offLane[store]?.trim() || `Submitting to ${storeNames([store])} does not run on the extension.dev lane yet.`)
    .join(" ");
  const ready = `The listing for ${storeNames(away)} is ready, and nothing is submitted there from here. ${handSay}`;
  const onLane = stores.filter((store) => !away.includes(store));

  if (onLane.length === 0) return nextStep("dashboard", `Every check for ${storeNames(away)} is green. ${ready}`);

  return nextStep("submit", `${laneSubmitStep(onLane, modes).say} ${ready}`);
}

function laneSubmitStep(stores: string[], modes: ModeIds): NextStep {
  const drafts = stores.length > 0 && stores.every((store) => uploadStopsAtDraft(store, modes[store]));
  const broad = stores.filter((store) => DRAFT_STORES.has(store) && !uploadStopsAtDraft(store, modes[store]));

  return nextStep(
    "submit",
    drafts
      ? `Every check for ${storeNames(stores)} is green. I upload it as a store draft after one owner approval; a draft is not published and nothing goes to review until you publish.${stores.includes("chrome") ? ` This upload leaves the Chrome item's visibility as it is. ${CHROME_VISIBILITY_LINE}` : ""}`
      : broad.length > 0
        ? `Every check for ${storeNames(stores)} is green. ${broad.map((store) => broadModeSentence(store, String(modes[store]))).join(" ")} I submit it after one owner approval.`
        : `Every check for ${storeNames(stores)} is green. I submit it after one owner approval.`,
  );
}

export const PUBLISH_SENTENCE = "To send it to review, say publish; that is one more approval.";

export const PUBLISH_APPROVAL_SENTENCE = "This sends the item to Chrome's review.";

/* @invariant WHAT THE ANSWER SAYS FOLLOWS outcome.recorded, NEVER THE ACT.
 *
 * A submit the platform accepted is not a submit the platform recorded: on
 * 2026-10-24 an Edge submit answered submit-dispatched with outcome.recorded
 * false while its next step said "uploaded to Edge Add-ons as a draft,
 * recorded as uploaded", and the run had in fact failed after the upload.
 * While the record has not confirmed, the step is `watch` and says only that
 * the submission was dispatched and that the record confirms when the run
 * finishes. A record that reads `uploaded` with a failed step says the store
 * holds the package and names the step that failed after it.
 */
export function dispatchedStep(stores: string[], trackUrl: string): NextStep {
  return nextStep(
    "watch",
    `The submission to ${storeNames(stores)} is dispatched; the record confirms when the run finishes. Watch ${trackUrl}, or call extension_release_read to read the record; do not submit again before it answers.`,
    trackUrl,
  );
}

export function uploadedStepFailedStep(stores: string[], step: string, trackUrl: string): NextStep {
  return nextStep(
    "watch",
    `The platform's record says ${storeNames(stores)} took the package as a draft, not public and not in review, and that a later step of the run failed: ${step}. The upload itself landed, so do not submit the same build again; ${trackUrl} names the step and its last lines.`,
    trackUrl,
  );
}

/* @invariant A FAILED RECORD NEVER GETS THE DONE SENTENCE.
 *
 * On 2026-10-26 Rebeccat's first listed Firefox upload answered submit-failed
 * with AMO's own refusal in error.message while nextStep still said "The
 * platform recorded the submission for Firefox AMO; each store's own review
 * comes after this", because the step was judged before the failed statuses
 * were. A record that reads failed says so with the store's own words, that
 * nothing is in review, and that the same build is submitted again once the
 * cause is fixed; the track page holds the run's words.
 *
 * A RUN THAT STOPPED AT ITS OWN STEP IS NOT THE STORE'S ANSWER. The lane
 * records a run that failed before its submit step as `The step "<name>"
 * failed: <its line>`, and no store was called on it, so that failure names
 * the step and says the store was never called; only a failure the store
 * gave reads "the store answered" (ledger 876).
 */
const RUN_STEP_FAILURE = /^([a-z]+): The step "([^"]+)" failed(?:: ([\s\S]*))?$/;

export function submitFailedStep(failures: string[], trackUrl: string): NextStep {
  const lines = failures.map((line) => dropTrailing(line.trim(), ".", { whitespace: true }));
  const stopped = lines.map((line) => RUN_STEP_FAILURE.exec(line)).filter((match) => match !== null);
  const answered = lines.filter((line) => !RUN_STEP_FAILURE.test(line));
  const stores = answered.map((line) => line.split(":")[0]?.trim() ?? "").filter(Boolean);
  const stoppedSay = stopped
    .map((match) => `The ${match[1]} submit run stopped at its own step "${match[2]}" before the store was called${match[3] ? `; the step said: ${match[3]}` : ""}.`)
    .join(" ");
  const answeredSay = answered.length
    ? `The submission did not reach ${storeNames(stores)}; nothing is in review. The store answered: ${answered.join("; ")}.`
    : "Nothing was sent to a store and nothing is in review.";

  return nextStep(
    "resubmit",
    `${stoppedSay ? `${stoppedSay} ` : ""}${answeredSay} Fix the cause, then submit the same build again; ${trackUrl} holds the run's own words.`,
    trackUrl,
  );
}

export function runPublishesAfterUpload(store: string, modes: ModeIds = {}): boolean {
  return DRAFT_STORES.has(store) && !uploadStopsAtDraft(store, modes[store]);
}

export const STORES_STATUS_READ = "extension_release_read (include: ['stores'])";

function savedModeClause(stores: string[], modes: ModeIds): string {
  return stores.map((store) => `${STORE_NAMES[store] ?? store}'s saved mode "${String(modes[store])}"`).join(" and ");
}

/* @invariant UNDER A SAVED MODE THAT PUBLISHES, "SAY PUBLISH" IS NEVER THE
 * NEXT STEP. On 2026-11-09 a Chrome submit under the saved mode "public"
 * answered one second into the run that the item was a draft and that
 * sending it to review was one more approval, while the same run published
 * it thirty seconds later and the store read PENDING_REVIEW (ledger 480). The
 * run publishes under that mode, so the step says so and points at the
 * store's word; the publish sentence belongs to a draft mode alone.
 */
export function runPublishesStep(stores: string[], modes: ModeIds, confirmed: boolean, trackUrl?: string): NextStep {
  const landed = `${storeNames(stores)} took the build`;
  const say = confirmed
    ? `${landed} and, under ${savedModeClause(stores, modes)}, the same run sent it on to review; no publish approval is needed and "publish" is not a next step. Read the store's word with ${STORES_STATUS_READ}.`
    : `${landed} as a draft; under ${savedModeClause(stores, modes)} the run sends it on to review next, and the record had not confirmed that when this call stopped waiting. Read the store's word with ${STORES_STATUS_READ}; do not submit again and do not ask for a publish approval.`;

  return nextStep(confirmed ? "done" : "watch", say, trackUrl);
}

export function runPublishRefusedStep(refusals: Array<{ store: string; message: string }>, trackUrl: string): NextStep {
  const lines = refusals.map((row) => `${row.store}: ${row.message || "no reason given"}`).join("; ");

  return nextStep(
    "watch",
    `The upload landed as a draft, and the run's own publish step was refused by the store (${lines}); nothing is in review. Fix the cause, then say publish for that draft; ${trackUrl} holds the store's words.`,
    trackUrl,
  );
}

export function doneStep(stores: string[], _itemUrl: string, taken: string[] = [], modes: ModeIds = {}): NextStep {
  const publishing = stores.filter((store) => runPublishesAfterUpload(store, modes));
  if (publishing.length > 0 && publishing.length === stores.length) return runPublishesStep(publishing, modes, true);

  const drafts = stores.length > 0 && stores.every((store) => DRAFT_STORES.has(store));
  const grounded = stores.includes("chrome") || taken.some((store) => stores.includes(store));
  const uploaded = `The build is uploaded to ${storeNames(stores)} as a draft, recorded as uploaded and not public.`;
  const testers =
    "A store draft cannot be installed from the store, but testers can already install this same build from its extension.dev build link (extension_publish shares it) while the store review has not run.";

  if (publishing.length > 0) {
    const held = stores.filter((store) => !publishing.includes(store));

    return nextStep("done", `${runPublishesStep(publishing, modes, true).say} ${storeNames(held)} holds its upload as a draft, not published and not in review.`);
  }

  if (drafts && grounded) {
    return nextStep("publish", `${uploaded} ${testers} ${PUBLISH_SENTENCE}`);
  }

  return nextStep(
    "done",
    drafts
      ? `${uploaded} To send the next upload on to review, set the store's submission mode: extension_approvals_request {act: "extension_submit", args: {action: "configure-store", ...}} asks for the one owner approval and extension_submit with that approvalId saves it; or save it in the project's store settings on extension.dev.`
      : `The platform recorded the submission for ${storeNames(stores)}; each store's own review comes after this.`,
  );
}

/* @invariant THE APPROVE STEP NAMES THE CALL THAT SPENDS THE APPROVAL. On
 * 2026-11-09 an agent read an approve step that named only the approval
 * page, re-called extension_submit without the approvalId once the owner had
 * approved, and the platform minted a replacement that voided the owner's
 * click (ledger 478). The step says the follow-up call with its id in so
 * many words, and says that a fresh approval is never requested while this
 * one stands.
 */
export function afterApprovalSentence(command: string, approvalId: string): string {
  const tool = command === "extension_submit_check" || command === "extension_approvals_request" ? "extension_submit" : command;

  return `Once approved, call ${tool} again with the same arguments plus approvalId "${approvalId}"; never request a fresh approval while this one stands.`;
}

export function withApproveStep(out: string, reviewSentence: boolean | string): string {
  const closing = reviewSentence === true ? REVIEW_PROMISE : reviewSentence === false ? "" : reviewSentence;
  let parsed: unknown;

  try {
    parsed = JSON.parse(out);
  } catch {
    return out;
  }

  if (!isEnvelope(parsed) || (parsed.status !== "approval-required" && parsed.status !== "approval-pending")) return out;

  const value = isRow(parsed.value) ? parsed.value : {};
  const approvalUrl = text(value.approvalUrl);
  if (!approvalUrl) return out;

  const expiresAt = text(value.expiresAt);
  const phrase = approvalSubjectPhrase(subjectOf(value));
  const lines = Array.isArray(value.lines) ? value.lines.length : 0;
  const approvalId = text(value.approvalId);
  const pending = parsed.status === "approval-pending";
  const say = [
    pending
      ? `Approval ${approvalId} is still waiting for a workspace owner at ${approvalUrl}.`
      : `Approve ${phrase ? `submitting ${phrase}` : "the submission"} at ${approvalUrl}${expiresAt ? ` before ${localMoment(expiresAt)}` : ""}.`,
    lines > 1 && !pending ? `The page lists ${lines} stores; uncheck one to leave it out.` : "",
    approvalId ? afterApprovalSentence(parsed.command, approvalId) : "",
    pending ? "" : closing,
  ]
    .filter(Boolean)
    .join(" ");

  return reframed({
    ok: parsed.ok,
    command: parsed.command,
    status: parsed.status,
    value: { ...value, sayToPerson: say, nextStep: nextStep("approve", say, approvalUrl) },
    error: parsed.error,
    warnings: parsed.warnings,
    ...(parsed.truncated !== undefined ? { truncated: parsed.truncated } : {}),
    ...(parsed.hint ? { hint: parsed.hint } : {}),
  });
}

export function linkItemSentences(urls: ItemLinkUrls): string {
  const parsed = packageFileOf(urls.packageUrl);
  const upload = { browser: parsed?.browser || "chrome", sha: parsed?.sha ?? "", head: urls.head, headRoute: urls.headRoute };
  const first = sourceFirstSentence(upload);

  return `${first ? `${first} Then one step is left, once` : "One step is left, once"}: the Chrome Web Store item. Call extension_submit {action: "first-submission", store: "chrome"}: its guided window creates the item, attaches the platform's verified package, fills Store listing, Privacy and Distribution from the listing on extension.dev and saves the item on the project; the person only signs in and presses the panel's button. The project's stores page in the console at ${urls.linkItemUrl} shows the same first submission. ${platformVersionNote()} After that I upload every build as a draft that is not published, and nothing goes to review until you publish. ${CHROME_VISIBILITY_LINE}`;
}

export function itemLinkUrls(rows: unknown[], settingsUrl: string, scope?: PackageScope): ItemLinkUrls {
  const pick = (key: string) => rows.map((row) => (isRow(row) ? text(row[key]) : "")).find(Boolean) ?? "";

  return {
    newItemUrl: consolePageOnly(pick("newItemUrl"), settingsUrl) || `${settingsUrl}?connect=chrome`,
    packageUrl: itemPackageUrl(rows, scope, settingsUrl),
    linkItemUrl: consolePageOnly(pick("linkItemUrl"), settingsUrl) || `${settingsUrl}?connect=chrome`,
    ...(text(scope?.head) ? { head: text(scope?.head) } : {}),
    ...(text(scope?.headRoute) ? { headRoute: text(scope?.headRoute) } : {}),
  };
}

export function connectSentences(connectUrl: string): string {
  return `Connect your Chrome Web Store account once at ${connectUrl}; Google asks for one click. Then I upload it as a draft that is not published, and nothing goes to review until you publish. ${CHROME_VISIBILITY_LINE}`;
}

const ENABLED_CHECK = "store.enabled";
const CREDENTIALS_CHECK = "store.credentials_present";

function checkStatus(json: Row, id: string): string {
  const checks = Array.isArray(json.checks) ? json.checks : [];
  const check = checks.filter(isRow).find((row) => text(row.id) === id);

  return check ? text(check.status) : "";
}

/* @invariant A STORE WITH SAVED CREDENTIALS AND ITS SWITCH OFF IS "NOT
 * CONNECTED", NOT A FAILED CHECK. The console saves a store's credentials
 * and turns store publishing on with two separate controls, so on
 * 2026-10-23 a preflight run a minute after the AMO secrets were pasted
 * failed on store.enabled alone, with no link to the switch. A failing
 * store.enabled with the credentials check not failing is the connection
 * state, for every store, and the answer names the switch and its page;
 * with the credentials missing too, the missing-credentials answer wins.
 */
export function storeSwitchOff(json: Row): boolean {
  return checkStatus(json, ENABLED_CHECK) === "fail" && checkStatus(json, CREDENTIALS_CHECK) !== "fail";
}

export function storeSwitchSentences(store: string, settingsUrl: string): string {
  const name = (STORE_NAMES[store] ?? store).replace(/^the /, "");

  return `The ${name} credentials are saved for this project and only the "Store publishing" switch for that store is off, so nothing can be submitted yet; turn it on with extension_submit action:"configure-store" store:"${store}" storeSettings:{enabled:true}, a plain call under your own token, or in the store settings at ${settingsUrl}, then say preflight again.`;
}

/* @invariant A WORKSPACE'S STORE ACCOUNT FAILS FOR EVERY PROJECT IT COVERS,
 * AND THE SENTENCE SAYS WHOSE IT IS. Cezar ruled on 2026-10-24 that a store
 * account is saved once per workspace and every project without its own reads
 * it, answered by the platform as `connection.source: "workspace"`. A failing
 * check on such a connection is the workspace's account failing, so the
 * sentence names the workspace's account and its Store accounts settings,
 * where a workspace owner reconnects it once for every covered project.
 */
export function failedCheckSentence(reason: string, store = "chrome", source?: ConnectionSource | null): string {
  const said = dropTrailing(reason, ".", { whitespace: true }) || "no reason was recorded";
  const name = (STORE_NAMES[store] ?? store).replace(/^the /, "");

  return source === "workspace"
    ? `The workspace's ${name} account failed its last check: ${said}. A workspace owner reconnects it once in the workspace's Store accounts settings, and every project that uses it is covered again.`
    : `Your ${name} connection failed its last check: ${said}.`;
}

export function connectionSourceOf(value: unknown): ConnectionSource | null {
  const source = text(value);

  return source === "project" || source === "workspace" ? source : null;
}

export function storeSettingsUrl(ref: ProjectRef | null, api?: string): string {
  return consoleProjectUrl(ref, ConsoleProjectPage.projectSettingsSection("stores"), api);
}

export function fallbackConnectUrl(ref: ProjectRef | null, store: string, api?: string): string {
  return `${storeSettingsUrl(ref, api)}?connect=${encodeURIComponent(store)}`;
}

export function chromeItemUrl(row: Row): string {
  const given = text(row.itemUrl) || text(row.dashboardUrl);
  if (given) return given;

  const itemId = text(row.itemId);
  if (!itemId) return "";

  const publisherId = text(row.publisherId);

  return composedDashboardUrl(
    publisherId ? `${CHROME_DASHBOARD}/${encodeURIComponent(publisherId)}/${encodeURIComponent(itemId)}/edit` : CHROME_DASHBOARD,
  );
}

export function connectionOf(json: Row, apiHint?: string): (StoreConnection & Partial<ItemLinkUrls> & { connectUrl?: string; packageFile?: string }) | null {
  if (!isRow(json.connection)) return null;

  const row = json.connection;
  const kind = text(row.kind) || null;
  const reason = text(row.reason) || text(row.message) || text(row.lastCheckMessage);
  const connectUrl = text(json.connectUrl) || text(row.connectUrl);
  const source = connectionSourceOf(row.source) ?? connectionSourceOf(json.connectionSource);
  const packageAnswered = text(row.packageUrl) || text(json.packageUrl);
  const packageKey = packageAddressMode(apiHint) === "path" ? "packageUrl" : "packageFile";
  const links = [
    ...["newItemUrl", "linkItemUrl"].map((key) => [key, consolePageOnly(text(row[key]) || text(json[key]), mcpOrigins(apiHint).console)] as const),
    [packageKey, packageKey === "packageUrl" ? packageAnswered : packagePathOf(packageAnswered)] as const,
  ].filter(([, url]) => url);

  const state = text(row.state);
  const cause = text(row.cause);

  return {
    kind,
    ...(source ? { source } : {}),
    ...(state ? { state } : {}),
    ...(cause ? { cause } : {}),
    connectedAs: text(row.connectedAs) || null,
    healthy: typeof row.healthy === "boolean" ? row.healthy : null,
    itemId: text(row.itemId) || null,
    ...(typeof row.itemLinked === "boolean" ? { itemLinked: row.itemLinked } : {}),
    ...Object.fromEntries(links),
    ...(reason ? { reason } : {}),
    ...(connectUrl ? { connectUrl } : {}),
  };
}

export function reportConnectionSource(json: Row): ConnectionSource | null {
  const row = isRow(json.connection) ? json.connection : {};

  return connectionSourceOf(row.source) ?? connectionSourceOf(json.connectionSource);
}

export function workspaceStoreAccountsUrl(ref: ProjectRef | null, api?: string): string {
  const workspace = text(ref?.workspace);

  return workspace
    ? `${consoleBase(api)}${consoleWorkspacePath(workspace)}/settings/store-accounts`
    : storeSettingsUrl(ref, api);
}

/* @invariant A WORKSPACE STORE ACCOUNT IS CONNECTED IN THE CONSOLE, AND THE
 * CONNECT ACTION SAYS SO IN ONE STEP. The platform takes a workspace account
 * only from an owner signed in to the console (a token is refused there by
 * design), so a connect that names a workspace and no project is answered
 * here with that workspace's Store accounts page, sends nothing and lists no
 * login of any other workspace (ledger 1100).
 */
export function workspaceConnectAnswer(command: string, workspace: string, stores: string[], api?: string, project?: string): string {
  const url = workspaceStoreAccountsUrl({ workspace, project: "" }, api);
  const say = `A workspace owner connects ${storeNames(stores)} for ${workspace} at ${url}, once for every project of the workspace that has no key of its own.`;

  return envelope({
    ok: true,
    command,
    status: "workspace-connect-in-console",
    value: { workspace, ...(project ? { project } : {}), storeAccountsUrl: url, sayToPerson: say, nextStep: nextStep("connect", say, url) },
    hint: say,
  });
}

export function storeLabel(store: string): string {
  return (STORE_NAMES[store] ?? store).replace(/^the /, "");
}

/* @invariant A PROJECT THE WORKSPACE COVERS IS NEVER TOLD TO CONNECT THE
 * STORE. Cezar ruled on 2026-10-24 that AMO, Partner Center and App Store
 * Connect keys are saved once per workspace and every project without a key
 * of its own uses them. When the platform answers connection.source
 * "workspace" the answer names the workspace's account once and, when that
 * account needs attention, sends the person to the workspace's Store
 * accounts page, never to a per-project connect form.
 */
export function workspaceAccountSentence(store: string, connectedAs: string | null): string {
  return `${storeLabel(store)} uses the workspace's account${connectedAs ? ` (${connectedAs})` : ""}.`;
}

const SECRET_NAME =
  /\b(?:STORE_(?:CHROME|EDGE|FIREFOX|AMO|SAFARI)_[A-Z0-9_]+|(?:CHROME|EDGE|FIREFOX|AMO|SAFARI|APPLE|ASC|CWS)_[A-Z0-9_]*?(?:CLIENT_ID|CLIENT_SECRET|REFRESH_TOKEN|API_KEY|API_SECRET|SERVICE_ACCOUNT_JSON|SERVICE_ACCOUNT_SECRET|PUBLISHER_ID|ISSUER_ID|KEY_ID|PASSWORD|BASE64|SECRET|TOKEN))\b/g;

const SECRET_LIST = new RegExp(`${SECRET_NAME.source}(?:(?:,\\s*(?:and\\s+|or\\s+)?|\\s+(?:and|or)\\s+)${SECRET_NAME.source})+`, "g");

function opensSentence(offset: number, whole: string): boolean {
  const before = whole.slice(Math.max(0, offset - 2), offset);

  return offset === 0 || before.endsWith("\"") || /[.!?]\s$/.test(before);
}

export function withoutSecretNames(value: string): string {
  return value
    .replace(SECRET_LIST, (_list, offset: number, whole: string) => (opensSentence(offset, whole) ? "Store credentials" : "store credentials"))
    .replace(SECRET_NAME, (_name, offset: number, whole: string) => (opensSentence(offset, whole) ? "A store credential" : "a store credential"));
}

export function withReviewPromise(out: string, reviewSentence: string = REVIEW_PROMISE): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(out);
  } catch {
    return out;
  }

  if (!isEnvelope(parsed) || parsed.status !== "approval-required") return out;

  const value = isRow(parsed.value) ? parsed.value : {};
  const expiresAt = text(value.expiresAt);
  const closing = [expiresAt ? `The approval expires at ${localMoment(expiresAt)}.` : "", reviewSentence].filter(Boolean).join(" ");
  const hint = text(parsed.hint);

  return reframed({
    ok: parsed.ok,
    command: parsed.command,
    status: parsed.status,
    value: { ...value, ...(expiresAt ? { expiresAt } : {}), reviewPromise: reviewSentence },
    error: parsed.error ? { ...parsed.error, message: `${parsed.error.message} ${closing}` } : null,
    warnings: parsed.warnings,
    ...(parsed.truncated !== undefined ? { truncated: parsed.truncated } : {}),
    hint: hint ? `${hint} ${closing}` : closing,
  });
}
