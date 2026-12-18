// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { channelPhrase } from "./publish-link";
import { isRow, text } from "./row";
import { storeNames } from "./store-connection";

import type { ApprovalScope } from "./approval-gate";

type Args = Record<string, unknown>;

/* @invariant THE AUDIENCE TOOLS SPEAK ONE SET OF BODIES, AND THE HOSTED LANE
 * READS THE SAME MODULE. Cezar ruled on 2026-12-17 that the tools that reach
 * people (a share link, a release, a store send, a withdraw, and the read of
 * who has which build) work as if the feature were new, in the console's
 * verbs and display names. Each tool an agent calls is a view: its own
 * arguments become one call of the engine that runs the act on the
 * platform, and the routes below are the only place that mapping lives, so
 * the local forwarder and the hosted lane cannot drift apart. The release
 * request and answer follow www's POST releases/with-destinations, and the
 * audience answer www's GET audience with the automatic update flag of GET
 * auto-updates beside each row; nothing else is merged in.
 */
export const AUDIENCE_STORES = ["chrome", "firefox", "edge", "safari"] as const;

export type AudienceStore = (typeof AUDIENCE_STORES)[number];

export const RELEASE_AUDIENCES = ["team", "link"] as const;

export type ReleaseAudience = (typeof RELEASE_AUDIENCES)[number];

export const RELEASE_DESTINATIONS_ACTION = "extension_release.destinations";

export const RELEASE_DESTINATIONS_PATH = "releases/with-destinations";

export const AUTO_UPDATES_PATH = "auto-updates";

export const AUDIENCE_PATH = "audience";

export const RAISE_LEVELS = ["patch", "minor", "major"] as const;

export const SHARE_TOOL = "extension_share";
export const SHARES_READ_TOOL = "extension_shares_read";
export const RELEASE_TOOL = "extension_release";
export const SEND_TO_STORE_TOOL = "extension_send_to_store";
export const WITHDRAW_TOOL = "extension_withdraw";
export const AUDIENCE_READ_TOOL = "extension_audience_read";

export const PUBLISH_ENGINE = "extension_publish";
export const SHARES_ENGINE = "extension_shares";
export const PROMOTE_ENGINE = "extension_release_promote";
export const RELEASE_READ_ENGINE = "extension_release_read";
export const SUBMIT_ENGINE = "extension_submit";
export const RELEASE_ENGINE = "extension_release_destinations";

export const AUDIENCE_ENGINES = [PUBLISH_ENGINE, SHARES_ENGINE, PROMOTE_ENGINE, RELEASE_READ_ENGINE, SUBMIT_ENGINE, RELEASE_ENGINE] as const;

export const AUDIENCE_VIEWS = [SHARE_TOOL, RELEASE_TOOL, SEND_TO_STORE_TOOL, WITHDRAW_TOOL, AUDIENCE_READ_TOOL] as const;

export type AudienceView = (typeof AUDIENCE_VIEWS)[number];

export interface EngineCall {
  tool: string;
  args: Args;
}

const COMMON = ["project", "api", "approvalId"] as const;

function picked(args: Args, keys: readonly string[]): Args {
  return Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));
}

const lower = (value: unknown): string => text(value).toLowerCase();

export function shareCall(args: Args): EngineCall {
  const action = text(args.action) || "create";
  const common = picked(args, COMMON);

  if (action === "extend") {
    const link = text(args.link);

    return { tool: SHARES_ENGINE, args: { ...common, action: "extend", ...(/^https?:\/\//i.test(link) ? { url: link } : link ? { artifactId: link } : {}), ...picked(args, ["expiresInDays"]) } };
  }

  if (action === "sync-captures") return { tool: PUBLISH_ENGINE, args: { ...common, action: "sync-captures", ...picked(args, ["browsers", "projectPath", "dryRun", "waitSeconds"]) } };

  if (text(args.kind) === "preview") {
    return { tool: SHARES_ENGINE, args: { ...common, action: "create", ...(text(args.buildSha) ? { buildId: text(args.buildSha) } : {}), ...picked(args, ["browser", "expiresInDays", "projectPath"]) } };
  }

  const days = typeof args.expiresInDays === "number" ? args.expiresInDays : undefined;

  return { tool: PUBLISH_ENGINE, args: { ...common, action: "publish", ...picked(args, ["buildSha", "channel", "force", "dryRun", "waitSeconds"]), ...(days !== undefined ? { ttlHours: days * 24 } : {}) } };
}

export function withdrawCall(args: Args): EngineCall {
  const common = picked(args, COMMON);

  if (text(args.store)) return { tool: SUBMIT_ENGINE, args: { ...common, action: "cancel", store: lower(args.store), ...picked(args, ["submissionId", "waitSeconds"]) } };

  if (text(args.channel)) return { tool: PROMOTE_ENGINE, args: { ...common, action: "rollback", channel: text(args.channel), ...picked(args, ["waitSeconds"]) } };

  const link = text(args.link);

  return { tool: SHARES_ENGINE, args: { ...common, action: "revoke", ...(/^https?:\/\//i.test(link) ? { url: link } : /^gen_/.test(link) ? { artifactId: link } : link ? { tokenId: link } : {}) } };
}

export function sendToStoreCall(args: Args): EngineCall {
  const action = text(args.action) || "submit";

  if (action !== "submit") return { tool: SUBMIT_ENGINE, args: { ...args, action } };

  if (args.dryRun === true) return { tool: SUBMIT_ENGINE, args: { ...picked(args, ["project", "api", "workspace", "browsers", "projectPath", "detail"]), action: "preflight" } };

  return { tool: SUBMIT_ENGINE, args: { ...args, action: "submit", dryRun: false } };
}

export function releaseCall(args: Args): EngineCall {
  const raise = text(args.raiseVersion);
  const common = picked(args, COMMON);

  if (raise) {
    const level = (RAISE_LEVELS as readonly string[]).includes(raise.toLowerCase());

    return { tool: PROMOTE_ENGINE, args: { ...common, action: "cut", ...(level ? { level: raise.toLowerCase() } : { version: raise }), ...picked(args, ["waitSeconds"]) } };
  }

  return { tool: RELEASE_ENGINE, args: { ...common, ...picked(args, ["buildId", "channel", "stores", "audience"]) } };
}

export function audienceReadCall(args: Args): EngineCall {
  return { tool: RELEASE_READ_ENGINE, args: { ...picked(args, ["project", "workspace", "projectPath", "api"]), include: [args.history === true ? "history" : "audience"] } };
}

export function readsHistoryAlone(args: Args): boolean {
  return Array.isArray(args.include) && args.include.length === 1 && args.include[0] === "history";
}

export interface HistoryRow {
  at: string | null;
  build: { number: number | null; sha: string | null };
  channel?: { slug: string; name: string };
  store?: string;
  browser?: string;
  version?: string;
  event: string;
  by: string | null;
}

const numberOf = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null);

const firstText = (row: Args | null, keys: readonly string[]): string => keys.map((key) => text(row?.[key])).find(Boolean) ?? "";

function channelHistoryRows(release: Args): HistoryRow[] {
  const events: Array<Args | null> = Array.isArray(release.events) && release.events.some(isRow) ? release.events.filter(isRow) : [null];

  return events.map((event) => {
    const slug = firstText(event, ["channel"]) || text(release.channel);
    const browser = firstText(event, ["browser"]) || text(release.browser);
    const version = firstText(event, ["version"]) || text(release.version);

    return {
      at: (event ? text(event.timestamp) : firstText(release, ["promotedAt", "createdAt"])) || null,
      build: { number: numberOf(event?.buildNumber) ?? numberOf(release.buildNumber), sha: firstText(event, ["build"]) || text(release.build) || null },
      ...(slug ? { channel: { slug, name: channelPhrase(slug) } } : {}),
      ...(browser ? { browser } : {}),
      ...(version ? { version } : {}),
      event: event ? [text(event.event), text(event.status)].filter(Boolean).join(", ") : text(release.status),
      by: firstText(event, ["actor"]) || null,
    };
  });
}

function storeHistoryRow(row: Args): HistoryRow {
  const packaged = isRow(row.storeVersion) ? row.storeVersion : null;

  return {
    at: firstText(row, ["updatedAt", "submittedAt", "readAt"]) || null,
    build: { number: numberOf(row.buildNumber) ?? numberOf(packaged?.buildNumber), sha: text(row.buildSha) || null },
    store: text(row.store),
    ...(text(row.version) ? { version: text(row.version) } : {}),
    event: text(row.state),
    by: firstText(row, ["submittedBy", "actor"]) || null,
  };
}

const sameSha = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);

const timeOf = (row: HistoryRow): number => (row.at ? Date.parse(row.at) : Number.NaN);

/* @invariant THE RELEASE HISTORY IS ONE LIST, NEWEST FIRST. Cezar ruled on
 * 2026-12-17 to keep the history the read answered before 13.0.0 and cut the
 * rest. The platform answers it as channel releases, one per browser with
 * their recent events, beside the store releases; the read turns both into
 * one row per change, each naming its build by number where any row knows
 * it, the channel in its display name or the store, who did it and when.
 */
export function releaseHistoryRows(history: Args): HistoryRow[] {
  const rows = [
    ...(Array.isArray(history.releases) ? history.releases : []).filter(isRow).flatMap(channelHistoryRows),
    ...(Array.isArray(history.storeReleases) ? history.storeReleases : []).filter(isRow).map(storeHistoryRow),
  ];
  const numbered = rows.filter((row) => row.build.number !== null && row.build.sha);

  return rows
    .map((row) => (row.build.number !== null || !row.build.sha ? row : { ...row, build: { ...row.build, number: numbered.find((known) => sameSha(known.build.sha!, row.build.sha!))?.build.number ?? null } }))
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const [ta, tb] = [timeOf(a.row), timeOf(b.row)];

      if (Number.isNaN(ta) || Number.isNaN(tb)) return Number.isNaN(ta) === Number.isNaN(tb) ? a.index - b.index : Number.isNaN(ta) ? 1 : -1;

      return tb - ta || a.index - b.index;
    })
    .map(({ row }) => row);
}

export function historyHint(rows: HistoryRow[]): string {
  const top = rows[0];

  if (!top) return "No release is recorded for this project yet, so the history is empty; extension_release releases a release build to a channel.";

  const build = top.build.number !== null ? `build #${top.build.number}${top.build.sha ? ` (${top.build.sha})` : ""}` : top.build.sha ? `build ${top.build.sha}` : "a build with no sha recorded";
  const where = top.store ? storeNames([top.store]) : top.channel ? top.channel.name : "its destination";

  return `The first row is the newest change: ${where} on ${build}${top.event ? `, ${top.event}` : ""}${top.at ? ` at ${top.at}` : ""}${top.by ? ` by ${top.by}` : ""}; each row after it is older.`;
}

const PROMOTE_READY_WARNING = /ready to promote/;

export function historyAnswerOf(body: Args): Args {
  const value = isRow(body.value) ? body.value : null;
  const history = value && isRow(value.history) ? value.history : null;

  if (body.ok !== true || !history || !Array.isArray(history.releases)) return body;

  const rows = releaseHistoryRows(history);

  return {
    ...body,
    hint: historyHint(rows),
    value: {
      ...picked(history, ["workspace", "project"]),
      history: rows,
      ...picked(history, ["moreReleases", "storeReleasesUnread", "releasesPageUrl"]),
    },
    ...(Array.isArray(body.warnings) ? { warnings: body.warnings.filter((line) => !PROMOTE_READY_WARNING.test(String(line))) } : {}),
  };
}

export const AUDIENCE_ROUTES: Readonly<Record<AudienceView, (args: Args) => EngineCall>> = Object.freeze({
  [SHARE_TOOL]: shareCall,
  [RELEASE_TOOL]: releaseCall,
  [SEND_TO_STORE_TOOL]: sendToStoreCall,
  [WITHDRAW_TOOL]: withdrawCall,
  [AUDIENCE_READ_TOOL]: audienceReadCall,
});

export const AUDIENCE_DEFAULT_ENGINES: Readonly<Record<AudienceView, string>> = Object.freeze({
  [SHARE_TOOL]: PUBLISH_ENGINE,
  [RELEASE_TOOL]: RELEASE_ENGINE,
  [SEND_TO_STORE_TOOL]: SUBMIT_ENGINE,
  [WITHDRAW_TOOL]: SHARES_ENGINE,
  [AUDIENCE_READ_TOOL]: RELEASE_READ_ENGINE,
});

export function isAudienceView(name: string): name is AudienceView {
  return (AUDIENCE_VIEWS as readonly string[]).includes(name);
}

export function audienceRoute(name: string, args: Args): EngineCall | null {
  return isAudienceView(name) ? AUDIENCE_ROUTES[name](args) : null;
}

/* @invariant A VIEW STILL RUNS THE STORE READS AND THE WITHDRAW IT NO LONGER
 * LISTS. preflight, status and cancel are not in extension_send_to_store's
 * action list (dryRun: true answers the preflight, extension_audience_read
 * the status, extension_withdraw the cancel), yet a saved call or a sentence
 * worded before 13.0.0 may still send them, and each one runs the engine act
 * it names rather than failing validation.
 */
export const VIEW_UNLISTED_ACTIONS: Readonly<Partial<Record<AudienceView, readonly string[]>>> = Object.freeze({
  [SEND_TO_STORE_TOOL]: ["preflight", "status", "cancel"],
});

const WITHDRAW_FROM = ["channel", "store", "link"] as const;

export function withdrawDestinations(args: Args): string[] {
  return WITHDRAW_FROM.filter((key) => text(args[key]));
}

export interface ReleaseRequest {
  channel: string;
  buildId: string;
  destinations?: { stores: AudienceStore[] };
  audience?: ReleaseAudience;
  approvalId?: string;
}

export function storesOf(args: Args): string[] {
  const named = Array.isArray(args.stores) ? args.stores : [];

  return [...new Set(named.map(lower).filter(Boolean))].sort();
}

export function releaseRequestOf(args: Args): { ok: true; body: ReleaseRequest } | { ok: false; message: string } {
  const channel = text(args.channel);
  const buildId = text(args.buildId);
  const stores = storesOf(args);
  const audience = lower(args.audience);
  const approvalId = text(args.approvalId);

  if (!channel) return { ok: false, message: "channel names the channel to release to: stable (Everyone), preview (Testers) or a custom channel's slug." };

  if (!/^[0-9a-f]{7,40}$/i.test(buildId)) return { ok: false, message: "buildId is the commit sha of the release build, 7 to 40 hex characters (extension_builds_read lists them)." };

  const unknown = stores.filter((store) => !(AUDIENCE_STORES as readonly string[]).includes(store));

  if (unknown.length) return { ok: false, message: `stores takes ${AUDIENCE_STORES.join(", ")}; ${unknown.join(", ")} is not a store.` };

  if (audience && !(RELEASE_AUDIENCES as readonly string[]).includes(audience)) return { ok: false, message: "audience is team (workspace members only) or link (anyone with the link)." };

  return {
    ok: true,
    body: {
      channel,
      buildId: buildId.toLowerCase(),
      ...(stores.length ? { destinations: { stores: stores as AudienceStore[] } } : {}),
      ...(audience ? { audience: audience as ReleaseAudience } : {}),
      ...(approvalId ? { approvalId } : {}),
    },
  };
}

/* @invariant ONE RELEASE APPROVAL NAMES THE BUILD AND EVERY DESTINATION, AND
 * IS ASKED ONLY FOR THE SET THIS CALL SENT. www answers 403 APPROVAL_REQUIRED
 * with the scope it would honor: the short sha, the channel, each store with
 * the submission mode it will use, and who can open the channel (unchanged
 * when the call left it alone). An owner is shown that scope only when it is
 * the call's own set, store for store, so the approval cannot cover a store
 * the call did not name, and a store left out is not released to.
 */
export function releaseScopeFits(scope: ApprovalScope, body: ReleaseRequest): boolean {
  const scopedStores = (Array.isArray(scope.stores) ? scope.stores : typeof scope.stores === "string" && scope.stores ? [scope.stores] : []).map((entry) => entry.split("=")[0]!.toLowerCase()).sort();
  const asked = [...(body.destinations?.stores ?? [])].sort();

  return (
    typeof scope.buildSha === "string" &&
    body.buildId.startsWith(scope.buildSha.toLowerCase()) &&
    scope.channel === body.channel &&
    scope.audience === (body.audience ?? "unchanged") &&
    JSON.stringify(scopedStores) === JSON.stringify(asked)
  );
}

export interface ReleaseRow {
  status: "dispatched" | "refused";
  channel: string;
  buildId: string;
  code?: string;
  message?: string;
}

export interface ReleaseAudienceRow {
  audience: ReleaseAudience;
  status: "changed" | "refused" | "skipped";
  code?: string;
  message?: string;
}

export interface ReleaseStoreRow {
  id: AudienceStore;
  status: "submitted" | "refused" | "skipped";
  code?: string;
  message?: string;
  submissionId?: string;
  queued?: boolean;
}

export interface ReleaseAnswer {
  release: ReleaseRow;
  audience: ReleaseAudienceRow | null;
  stores: ReleaseStoreRow[];
}

function refusalFields(row: Args): { code?: string; message?: string } {
  return { ...(text(row.code) ? { code: text(row.code) } : {}), ...(text(row.message) ? { message: text(row.message) } : {}) };
}

export function releaseAnswerOf(json: unknown): ReleaseAnswer | null {
  if (!isRow(json) || !isRow(json.release)) return null;

  const release = json.release;
  const status = text(release.status);

  if (status !== "dispatched" && status !== "refused") return null;

  const audience = isRow(json.audience) ? json.audience : null;
  const stores = Array.isArray(json.stores) ? json.stores.filter(isRow) : [];

  return {
    release: { status, channel: text(release.channel), buildId: text(release.buildId), ...refusalFields(release) },
    audience: audience ? { audience: lower(audience.audience) as ReleaseAudience, status: text(audience.status) as ReleaseAudienceRow["status"], ...refusalFields(audience) } : null,
    stores: stores.map((row) => ({
      id: lower(row.id) as AudienceStore,
      status: text(row.status) as ReleaseStoreRow["status"],
      ...refusalFields(row),
      ...(text(row.submissionId) ? { submissionId: text(row.submissionId) } : {}),
      ...(row.queued === true ? { queued: true } : {}),
    })),
  };
}

export type ReleaseStatus = "released" | "released-partly" | "release-refused";

export function releaseStatusOf(answer: ReleaseAnswer): ReleaseStatus {
  if (answer.release.status === "refused") return "release-refused";

  return answer.stores.some((row) => row.status === "refused") || answer.audience?.status === "refused" ? "released-partly" : "released";
}

const AUDIENCE_WORDS: Record<ReleaseAudience, string> = { team: "workspace members only", link: "anyone with the link" };

function reason(row: { code?: string; message?: string }): string {
  return row.message || row.code || "no reason given";
}

function storeSentence(row: ReleaseStoreRow): string {
  const store = storeNames([row.id]);

  if (row.status === "submitted") return `${store}: sent${row.submissionId ? ` (submission ${row.submissionId})` : ""}${row.queued ? ", queued behind an earlier send" : ""}.`;
  if (row.status === "skipped") return `${store}: not sent, since the release did not go out.`;

  return `${store}: refused (${reason(row)}); nothing went to it, and extension_send_to_store sends this build there once that is fixed.`;
}

export function releaseHint(answer: ReleaseAnswer): string {
  const where = channelPhrase(answer.release.channel);
  const lead =
    answer.release.status === "dispatched"
      ? `Released build ${answer.release.buildId} to ${where}.`
      : `The release to ${where} was refused (${reason(answer.release)}), so nothing changed and no store was sent anything.`;
  const audience = answer.audience
    ? answer.audience.status === "changed"
      ? `Who can open it: ${AUDIENCE_WORDS[answer.audience.audience] ?? answer.audience.audience}.`
      : answer.audience.status === "refused"
        ? `Who can open it was not changed (${reason(answer.audience)}).`
        : ""
    : "";

  return [lead, audience, ...answer.stores.map(storeSentence), "extension_audience_read answers who has which build now."].filter(Boolean).join(" ");
}

export interface AudienceBuild {
  version: string | null;
  buildNumber: number | null;
  sha: string;
}

export interface AudienceChannelRow {
  kind: "channel";
  id: string;
  has: AudienceBuild | null;
  audience: "public" | "private";
  nextStep: "update" | "none" | "first-release";
  autoUpdate?: boolean;
}

export interface AudienceStoreRow {
  kind: "store";
  id: AudienceStore;
  connected: boolean;
  live: { version: string | null } | null;
  inReview: { version: string | null; phase: string } | null;
  candidate?: AudienceBuild | null;
  nextStep: "update" | "none" | "connect" | "wait-for-review" | "raise-version";
  autoUpdate?: boolean;
}

export interface ProjectAudience {
  newest: AudienceBuild | null;
  destinations: Array<AudienceChannelRow | AudienceStoreRow>;
}

export interface AutoUpdateFlag {
  kind: "channel" | "store";
  id: string;
}

/* @invariant AUTOMATIC UPDATES ARE READ, NEVER CHANGED, FROM HERE. www's
 * GET auto-updates lists the channels whose automatic update is on and every
 * store with its flag; a token cannot turn one on or off, so no tool takes
 * it, and the read only says, per destination row, whether the next passing
 * build reaches it without a release.
 */
export function autoUpdatesOf(json: unknown): AutoUpdateFlag[] | null {
  if (!isRow(json) || (!Array.isArray(json.channels) && !Array.isArray(json.stores))) return null;

  const on = (rows: unknown, kind: AutoUpdateFlag["kind"]): AutoUpdateFlag[] =>
    (Array.isArray(rows) ? rows : []).filter((row): row is Args => isRow(row) && row.autoUpdate === true && Boolean(text(row.id))).map((row) => ({ kind, id: text(row.id) }));

  return [...on(json.channels, "channel"), ...on(json.stores, "store")];
}

export function withAutoUpdate<T extends Args>(destinations: T[], flags: AutoUpdateFlag[] | null): T[] {
  if (!flags) return destinations;

  return destinations.map((row) => ({ ...row, autoUpdate: flags.some((flag) => flag.kind === text(row.kind) && flag.id === text(row.id)) }));
}
