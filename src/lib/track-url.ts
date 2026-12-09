// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  ConsoleProjectPage,
  consoleProjectPath,
  consoleWorkspacePath,
  withQuery,
} from "@extension.dev/urls/paths";

import { consoleBase } from "./console-urls";
import { resolveCredential } from "./credential-source";
import { MEMBER_PROJECT } from "./credentials";
import { isEnvelope, type Envelope, reframed } from "./envelope";
import { PLATFORM_HOLD_STATUS } from "./platform-hold";
import { resolveProjectIdentity } from "./project-identity";
import { ONE_STORE_ACTS, storesActLacks } from "./submit-action-safety";

type Row = Record<string, unknown>;

export type TrackPage =
  | "console"
  | "workspace"
  | "project"
  | "builds"
  | "build"
  | "releases"
  | "release"
  | "submissions"
  | "store"
  | "submission"
  | "build-settings"
  | "project-settings"
  | "environment"
  | "store-settings"
  | "channels"
  | "visibility"
  | "share-links"
  | "access-tokens"
  | "team"
  | "connected-apps"
  | "activity"
  | "members";

export interface TrackTarget {
  workspace?: string;
  project?: string;
  buildId?: string;
  browser?: string;
  channel?: string;
  releaseId?: string;
  store?: string;
  submissionId?: string;
}

const PROJECT_PAGES: Record<Exclude<TrackPage, "console" | "workspace" | "members">, (t: TrackTarget) => string> = {
  project: () => ConsoleProjectPage.overview,
  builds: () => ConsoleProjectPage.builds,
  build: (t) => (t.buildId ? ConsoleProjectPage.build(t.buildId, t.browser) : ConsoleProjectPage.builds),
  releases: (t) => withQuery(ConsoleProjectPage.releases, { channel: t.channel }),
  release: (t) =>
    t.releaseId ? ConsoleProjectPage.release(t.releaseId) : withQuery(ConsoleProjectPage.releases, { channel: t.channel }),
  submissions: () => ConsoleProjectPage.submissions,
  store: (t) => (t.store ? ConsoleProjectPage.store(t.store) : ConsoleProjectPage.submissions),
  submission: (t) =>
    t.store && t.submissionId
      ? ConsoleProjectPage.submission(t.store, t.submissionId)
      : t.store
        ? ConsoleProjectPage.storeSubmissions(t.store)
        : ConsoleProjectPage.submissions,
  "build-settings": () => ConsoleProjectPage.projectSettingsSection("build"),
  "project-settings": () => ConsoleProjectPage.projectSettingsSection("general"),
  environment: () => ConsoleProjectPage.projectSettingsSection("environment"),
  "store-settings": () => ConsoleProjectPage.projectSettingsSection("stores"),
  channels: () => ConsoleProjectPage.projectSettingsSection("channels"),
  visibility: () => ConsoleProjectPage.projectSettingsSection("visibility"),
  "share-links": () => ConsoleProjectPage.projectSettingsSection("share-links"),
  "access-tokens": () => ConsoleProjectPage.projectSettingsSection("access-tokens"),
  team: () => ConsoleProjectPage.projectSettingsSection("team"),
  "connected-apps": () => ConsoleProjectPage.projectSettingsSection("connected-apps"),
  activity: () => ConsoleProjectPage.activity,
};

const WORKSPACE_INCLUDE_PAGES: Record<string, TrackPage> = {
  team: "team",
  tokens: "access-tokens",
  apps: "connected-apps",
  activity: "activity",
  members: "members",
  environment: "environment",
};

export function trackUrl(page: TrackPage, target: TrackTarget, api?: string): string {
  const base = consoleBase(api);
  const workspace = text(target.workspace);
  const project = text(target.project);

  if (page === "console" || !workspace) return base;
  if (page === "members") return `${base}${consoleWorkspacePath(workspace)}/settings/members`;
  if (page === "workspace" || !project) return `${base}${consoleWorkspacePath(workspace)}`;

  return `${base}${consoleProjectPath({ workspace, project }, PROJECT_PAGES[page](target))}`;
}

export interface TrackStep {
  page: TrackPage;
  target?: TrackTarget;
}

export interface TrackPlan {
  track: TrackStep;
  also?: TrackStep[];
  url?: string;
}

export interface TrackCall {
  args: Row;
  status: string;
  value: Row;
}

const STORE_CONNECT_STATUSES = new Set(["store-not-connected", "store-publishing-off", "store-connection-failed", "store-connection-unverified", "store-item-not-linked", "first-submission-in-partner-center"]);
const APPROVAL_STATUSES = new Set(["approval-required", "approval-pending", "authorization-pending"]);
const UNREACHED_CODES = new Set(["E_NETWORK", "E_SERVER_STALE"]);

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

function isRow(value: unknown): value is Row {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function firstBrowser(args: Row): string {
  const browsers = Array.isArray(args.browsers) ? args.browsers.map(text).filter(Boolean) : [];
  const [only] = browsers;

  return browsers.length === 1 && only ? only : text(args.store);
}

const FULL_SHA = /^[a-f0-9]{40}$/i;

/* @invariant A BUILD PAGE LINK NAMES THE BUILD BY ITS NUMBER WHEN IT HAS
 * ONE (ledger 1546). The console and the public build pages address a
 * numbered build by its number and rewrite the commit form to it, so a
 * link built from the sha is a redirect, not the page. www mints the number
 * when it queues a build, so only a build made before numbering began has
 * none, and its page keeps the commit.
 */
export function buildPageRef(buildId: string, buildNumber: unknown): string {
  const number = typeof buildNumber === "number" ? buildNumber : Number(text(buildNumber) || NaN);
  if (Number.isInteger(number) && number > 0) return String(number);

  return FULL_SHA.test(buildId) ? buildId.slice(0, 7).toLowerCase() : buildId;
}

const SHA_BUILD_SEGMENT = /\/builds\/[0-9a-f]{7,40}(?=[/?#]|$)/i;

export function numberedBuildUrl(url: string, buildNumber: unknown): string {
  const ref = buildPageRef("", buildNumber);

  return ref ? url.replace(SHA_BUILD_SEGMENT, `/builds/${ref}`) : url;
}

function buildOf(call: TrackCall): string {
  const build = isRow(call.value.build) ? call.value.build : {};
  const id = text(build.buildId) || text(call.value.buildSha) || text(call.value.buildId) || text(call.value.commit) || text(call.args.buildSha) || text(call.args.buildId);

  return buildPageRef(id, build.buildNumber ?? call.value.buildNumber);
}

function shareSteps(buildId: string): TrackPlan {
  return { track: { page: "share-links" }, also: buildId ? [{ page: "build", target: { buildId } }] : [] };
}

function submitPlan(call: TrackCall): TrackPlan {
  const action = text(call.args.action) || "submit";

  if (action === "cancel") {
    return { track: { page: "submission", target: { store: text(call.args.store) || "chrome", submissionId: text(call.args.submissionId) } } };
  }

  const only = ONE_STORE_ACTS[action]?.store;

  if (only && storesActLacks(action, call.args).length) return { track: { page: "submissions" } };

  if (action === "rollout" || action === "listing-visibility") return { track: { page: "store", target: { store: only } } };

  if (action === "release") {
    const submissionId = text(call.value.submissionId) || text(call.args.submissionId);

    return { track: { page: submissionId ? "submission" : "store", target: { store: only, submissionId } } };
  }

  if (action === "configure-store" || action === "mint-signing") return { track: { page: "store-settings" } };

  if (action === "publish" || action === "review") {
    const submissionId = text(call.value.submissionId) || text(call.args.submissionId);
    const store = text(call.value.store) || firstBrowser(call.args) || "chrome";

    return { track: { page: submissionId ? "submission" : "store", target: { store, submissionId } } };
  }

  if (action === "preflight" && STORE_CONNECT_STATUSES.has(call.status)) return { track: { page: "store-settings" } };

  if (action === "preflight" || action === "sync-listing" || action === "status") {
    const answered = action === "status" && Array.isArray(call.value.stores) ? call.value.stores.filter(isRow).map((row) => text(row.store)) : [];
    const store = firstBrowser(call.args) || (answered.length === 1 ? answered[0] : "");

    return { track: { page: store ? "store" : "submissions", target: { store } } };
  }

  const retried = new Map(
    (Array.isArray(call.value.retried) ? call.value.retried : [])
      .filter(isRow)
      .map((row) => [text(row.store), text(row.submissionId)] as const),
  );
  const recorded = (call.args.dryRun === false && Array.isArray(call.value.submissions) ? call.value.submissions : [])
    .filter(isRow)
    .map((row) => ({
      store: text(row.store),
      submissionId: retried.get(text(row.store)) || text(row.id) || text(row.submissionId),
    }))
    .filter((row) => row.store);

  if (recorded.length) {
    const [first, ...rest] = recorded;

    return { track: { page: "submission", target: first }, also: rest.map((target) => ({ page: "submission", target })) };
  }

  const store = firstBrowser(call.args);

  return { track: { page: store ? "store" : "submissions", target: { store } } };
}

function releaseStatusPlan(call: TrackCall): TrackPlan {
  const releaseId = text(call.args.releaseId);
  if (releaseId) return { track: { page: "release", target: { releaseId } } };

  const include = Array.isArray(call.args.include) ? call.args.include.map(text) : [];
  const listingOnly = include.length > 0 && include.every((section) => section === "listing");

  if (listingOnly) {
    const store = text(call.args.store);

    return { track: store ? { page: "store", target: { store } } : { page: "submissions" } };
  }

  const storeOnly = include.length > 0 && include.every((section) => section === "stores" || section === "rollout");

  if (storeOnly) return { track: include.includes("stores") ? { page: "submissions" } : { page: "store", target: { store: "chrome" } } };

  return { track: { page: "releases" } };
}

function batchWorkspace(entries: unknown[]): string {
  const workspaces = new Set(entries.map((entry) => (isRow(entry) ? text(entry.project) : text(entry)).split("/")[0]?.toLowerCase() ?? ""));
  const [only] = [...workspaces];

  return workspaces.size === 1 && only ? only : "";
}

/* @invariant A CREATE LINKS THE PROJECT PAGE ONLY WHEN THE PROJECT IS THERE
 * OR AN APPROVAL IS WAITING FOR IT. The project named in a refused create
 * does not exist, so its console page is a 404. A refusal that names its own
 * page (the plan page of a full workspace) keeps it; every other status of a
 * single create links none.
 */
const CREATE_HAS_A_PROJECT_PAGE = new Set([
  "authorization-pending",
  "approval-required",
  "approval-pending",
  "created",
  "reseeded",
  "creating",
  "create-stuck",
  "create-unconfirmed",
  "project-exists",
  "project-exists-logged-in",
]);

export const TRACK_ACTS: Record<string, (call: TrackCall) => TrackPlan | null> = {
  extension_project_create: (call) => {
    if (!Array.isArray(call.args.projects)) return CREATE_HAS_A_PROJECT_PAGE.has(call.status) ? { track: { page: "project" } } : null;

    const workspace = batchWorkspace(call.args.projects);

    return { track: workspace ? { page: "workspace", target: { workspace } } : { page: "console" } };
  },
  extension_workspace_create: (call) => (call.status === "lane-closed" ? null : { track: { page: "workspace" } }),
  extension_builds: (call) => {
    const action = text(call.args.action) || "list";
    const buildId = buildOf(call);

    if (action === "get" || action === "download") return { track: { page: "build", target: { buildId } } };
    if (action === "logs") return { track: { page: "build", target: { buildId, browser: text(call.args.browser).toLowerCase() } } };

    return { track: { page: "builds" } };
  },
  extension_builds_act: (call) => {
    const action = text(call.args.action);

    if (action === "rebuild" || action === "recheck") return { track: { page: "build", target: { buildId: buildOf(call) } } };
    if (action === "configure") return { track: { page: "build-settings" } };
    if (action === "create-channel" || action === "delete-channel") return { track: { page: "channels" } };

    if (action === "configure-channel") {
      const row = isRow(call.value.channel) ? call.value.channel : {};

      return { track: { page: "releases", target: { channel: text(row.name) || text(call.args.channel).toLowerCase() } } };
    }

    return { track: { page: "builds" } };
  },
  extension_release_promote: (call) => {
    const action = text(call.args.action) || "promote";
    const channel = text(call.args.channel) || text(call.value.targetChannel) || text(call.value.channel);

    if (action === "cut") return { track: { page: "releases", target: { channel } } };

    return { track: { page: "release", target: { releaseId: text(call.value.releaseId), channel } } };
  },
  extension_release_read: releaseStatusPlan,
  extension_approvals: () => ({ track: { page: "project" } }),
  extension_submit: submitPlan,
  extension_publish: (call) => {
    if (text(call.args.action) !== "sync-captures") return shareSteps(buildOf(call));

    return text(call.value.trackUrl) ? null : { track: { page: "project-settings" } };
  },
  extension_shares: (call) => {
    const action = text(call.args.action) || "list";

    return action === "create" ? shareSteps(buildOf(call)) : { track: { page: "share-links" } };
  },
  extension_preview_web: (call) => (call.args.share === true ? { track: { page: "share-links" } } : null),
  extension_workspace: (call) => {
    const action = text(call.args.action) || "info";
    const include = Array.isArray(call.args.include) ? call.args.include.map(text) : [];
    const included = include.map((section) => WORKSPACE_INCLUDE_PAGES[section]).find(Boolean);

    if (included) return { track: { page: included } };
    if (action === "configure-project" || action === "rename-slug") return { track: { page: "project-settings" } };
    if (action === "set-environment") return { track: { page: "environment" } };

    return action === "settings" ? { track: { page: "build-settings" } } : { track: { page: "workspace" } };
  },
  extension_auth: (call) => {
    const action = text(call.args.action) || "status";

    if (action === "logout") {
      const revokeUrl = text(call.value.revokeUrl);

      return call.value.tokenGone === true ? null : { track: { page: "access-tokens" }, ...(revokeUrl ? { url: revokeUrl } : {}) };
    }

    if (call.status === "logged-out") return { track: { page: "console" } };

    if (call.args.projects === MEMBER_PROJECT && text(call.args.workspace)) {
      return { track: { page: "workspace", target: { workspace: text(call.args.workspace).toLowerCase() } } };
    }

    if (Array.isArray(call.args.projects) && call.args.projects.length) {
      const named = call.args.projects.map((entry) => splitPair(text(entry).toLowerCase()));
      const [one] = named;
      if (named.length === 1 && one) return { track: { page: "project", target: one } };

      const workspace = batchWorkspace(call.args.projects);

      return { track: workspace ? { page: "workspace", target: { workspace } } : { page: "console" } };
    }

    if (Array.isArray(call.value.logins) && !text(call.value.projectSlug)) return { track: { page: "workspace" } };

    return { track: { page: "project" } };
  },
};

/* @invariant A WILDCARD IS NEVER A PROJECT ON A PAGE (ledgers 1722, 1723).
 * `<workspace>/*` names a member login for every project of the workspace,
 * and no console page lives under `*`. A login for every project checks the
 * workspace's page, never the one project an older stored login names, and
 * a ref read from `*` keeps only its workspace.
 */
function splitPair(value: string): { workspace: string; project: string } | null {
  const [workspace, project, ...rest] = value.split("/");

  return workspace && project && project !== MEMBER_PROJECT && !rest.length ? { workspace, project } : null;
}

function refOf(call: TrackCall): TrackTarget {
  const ref = namedRefOf(call);
  if (!ref.workspace || !ref.project) return ref;

  const current = resolveProjectIdentity(text(call.args.api) || undefined, `${ref.workspace}/${ref.project}`)?.current;
  const [workspace = ref.workspace, project = ref.project] = current && current !== `${ref.workspace}/${ref.project}`.toLowerCase() ? current.split("/") : [];

  return { ...ref, workspace, project };
}

function namedRefOf(call: TrackCall): TrackTarget {
  const ref = anyRefOf(call);

  return ref.project === MEMBER_PROJECT ? { workspace: ref.workspace } : ref;
}

function anyRefOf(call: TrackCall): TrackTarget {
  const v = call.value;
  const a = call.args;
  const [pair] = [text(v.project), text(a.project)].map(splitPair).filter(Boolean) as Array<{ workspace: string; project: string }>;

  if (text(v.workspaceSlug) && text(v.projectSlug)) return { workspace: text(v.workspaceSlug), project: text(v.projectSlug) };
  if (pair) return pair;
  if (text(v.workspace) && text(v.project)) return { workspace: text(v.workspace), project: text(v.project) };
  if (text(a.workspace) && text(a.project) && !text(a.project).includes("/")) return { workspace: text(a.workspace), project: text(a.project) };

  const workspace = text(v.workspaceSlug) || text(a.workspace) || (isRow(v.workspace) ? text(v.workspace.slug) : text(v.workspace));
  const credential = resolveCredential({ project: text(a.project) || undefined, api: text(a.api) || undefined });

  if (credential.ref && (!workspace || credential.ref.workspace === workspace.toLowerCase())) return { ...credential.ref };

  return workspace ? { workspace } : {};
}

function approvalPageOf(value: Row): string {
  return text(value.approvalUrl) || text(value.verificationUriComplete) || text(value.verificationUri);
}

function urlOf(step: TrackStep, ref: TrackTarget, api?: string): string {
  return trackUrl(step.page, { ...ref, ...(step.target ?? {}) }, api);
}

export interface TrackFields {
  trackUrl: string;
  checkUrl?: string;
  trackLinks?: string[];
}

interface NamedPage {
  url: string;
  said: string;
}

/* @invariant A SECOND PAGE AN ANSWER NAMES IS CALLED WHAT IT IS. A share
 * answer's second page is the build's page; a submit to two stores has one
 * submission page per store, and until 2026-11-15 the second store's page
 * was introduced as "the build page". Each further page is said by the
 * kind of page its step names, with the store when the step has one.
 */
function saidPage(step: TrackStep): string {
  const store = text(step.target?.store);

  return step.page === "submission" && store ? `The ${store} submission page` : `The ${step.page} page`;
}

function trackPages(command: string, call: TrackCall, projectOnly: boolean): { fields: TrackFields; also: NamedPage[] } | null {
  const plan = TRACK_ACTS[command]?.(call);
  if (!plan) return null;

  const api = text(call.args.api) || undefined;
  const ref = refOf(call);
  if (projectOnly && !ref.project) return null;

  const primary = plan.url || urlOf(plan.track, ref, api);
  const also = (plan.also ?? []).map((step) => ({ url: urlOf(step, ref, api), said: saidPage(step) }));
  const approvalPage = APPROVAL_STATUSES.has(call.status) ? approvalPageOf(call.value) : "";

  if (approvalPage) return { fields: { trackUrl: approvalPage, checkUrl: primary }, also: [] };

  return { fields: also.length ? { trackUrl: primary, trackLinks: [primary, ...also.map((page) => page.url)] } : { trackUrl: primary }, also };
}

export function trackFields(command: string, call: TrackCall, projectOnly = false): TrackFields | null {
  return trackPages(command, call, projectOnly)?.fields ?? null;
}

function trackSentences(fields: TrackFields, hint: string, also: NamedPage[], unreached = false, linkNamed = false): string[] {
  const out: string[] = [];

  if (unreached) return hint.includes(fields.trackUrl) ? out : [`The console page is ${fields.trackUrl}.`];
  if (!linkNamed && !hint.includes(fields.trackUrl)) out.push(fields.checkUrl ? `Approve it at ${fields.trackUrl}.` : `Track it at ${fields.trackUrl}.`);
  if (fields.checkUrl && !hint.includes(fields.checkUrl)) out.push(`Once it is approved and done, check ${fields.checkUrl}.`);

  for (const page of also) if (!hint.includes(page.url)) out.push(`${page.said} is ${page.url}.`);

  return out;
}

function ambiguousFields(value: Row, api?: string): TrackFields | null {
  const logins = Array.isArray(value.logins) ? value.logins.map(text).filter(Boolean) : [];
  const workspaces = new Set(logins.map((ref) => ref.split("/")[0]?.toLowerCase() ?? ""));
  const [workspace] = [...workspaces];

  return workspaces.size === 1 && workspace ? { trackUrl: trackUrl("workspace", { workspace }, api) } : null;
}

export function attachTrack(command: string, args: Row, result: string): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(result);
  } catch {
    return result;
  }

  if (!isEnvelope(parsed)) return result;

  const frame = parsed as Envelope & { hint?: string };
  const value = isRow(frame.value) ? frame.value : {};
  const unreached = frame.ok === false && UNREACHED_CODES.has(String(frame.error?.code ?? ""));
  const refusal = frame.ok !== true && !APPROVAL_STATUSES.has(String(frame.status)) && !unreached;
  if (String(frame.status) === PLATFORM_HOLD_STATUS) return result;
  if (refusal && (text(value.trackUrl) || frame.error?.code === "E_NO_LOGIN_FOR_PROJECT")) return result;

  const ambiguous = frame.error?.code === "E_PROJECT_AMBIGUOUS";
  const pages = ambiguous ? null : trackPages(command, { args, status: String(frame.status), value }, refusal);
  const fields = ambiguous ? ambiguousFields(value, text(args.api) || undefined) : (pages?.fields ?? null);
  if (!fields) return result;

  const hint = typeof frame.hint === "string" ? frame.hint.trim() : "";
  const deviceLink = String(frame.status) === "authorization-pending" && [text(value.verificationUriComplete), text(value.verificationUri)].includes(fields.trackUrl);
  const links = Array.isArray(value.links) && !fields.checkUrl && !value.links.some((row) => isRow(row) && row.url === fields.trackUrl)
    ? { links: [{ kind: "track", url: fields.trackUrl, audience: "workspace members", expiresAt: null, made: false }, ...value.links] }
    : {};

  return reframed({
    ok: frame.ok,
    command: frame.command,
    status: frame.status,
    value: { ...value, ...fields, ...links },
    error: frame.error ?? undefined,
    warnings: frame.warnings,
    ...(frame.truncated !== undefined ? { truncated: frame.truncated } : {}),
    hint: [hint, ...trackSentences(fields, hint, pages?.also ?? [], unreached || refusal, deviceLink)].filter(Boolean).join(" "),
  });
}
