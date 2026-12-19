// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { spendNarration } from "./allowance";
import { tokenExpiry, isProjectRef, type StoredCredentials } from "./credentials";
import { answerIsUnknownOutcome, readCreatedProject, readPlatformNotes } from "./create-answer";
import { firstBuildValue, readFirstBuild, withheldBecause } from "./first-build";
import { WAIT_SECONDS_MAX } from "./outcome-clock";
import { answerDeadline, RESUME_POLL_MS, START_WORK_WITHIN_MS } from "./call-budget";
import { scratchShelf } from "./call-memory";
import { CREATE_LOGIN_LIFETIME, createSignInWords, pollDeviceGrant, type DeviceCodeStart, type DeviceCreatePlan, type DeviceIntent, type DeviceLifetime } from "./device-flow";
import { codeExpiryFromStart, localClock, localMoment, secondsLeft } from "./device-wait";
import { envelope, type ErrorCode, type RetryVerdict } from "./envelope";
import { kernelHook } from "./kernel-hooks";
import { fetchLoginConfig, resolveApiBase, safeApiBase } from "./login-flow";
import { closedForOf, laneClosedFacts, laneClosedHint, platformHoldEnvelope, refusedAtApproval, sawPlatformHold } from "./platform-hold";
import {
  BATCH_UNSUPPORTED_MESSAGE,
  createCapNote,
  createRateLimitNote,
  parseProjectBatch,
  sameProjectSet,
} from "./project-batch";
import { buildCreateBody, installDirectoryOf, readRef, readRootDirectory, readWorkspaceRoot, REF_INVALID, REF_WITH_UPLOAD, ROOT_DIRECTORY_INVALID, ROOT_DIRECTORY_WITH_UPLOAD, WORKSPACE_ROOT_INVALID, WORKSPACE_ROOT_WITH_UPLOAD, type CreateBodySource } from "./project-create-body";
import { projectCreateUrl, uploadProjectSource } from "./project-source-upload";
import { generatedManifestWords, type GeneratedManifest } from "./project-manifest-resolver";
import { consoleBase, consoleProjectUrl } from "./registry";
import { bearerFetch } from "./platform-fetch";
import { ruleDuration } from "./time-rule";
import { uploadSummaryOf, type UploadSummary } from "./inline-source";


const COMMAND = "extension_project_create";

const FIRST_CALL_BUDGET_MS = 8_000;
const GRANT_EXPIRY_MARGIN_SECONDS = 5;

const ENTRY_KEYS = [
  "project",
  "repo",
  "rootDirectory",
  "workspaceRoot",
  "ref",
  "projectPath",
  "displayName",
  "description",
  "installCommand",
  "buildCommand",
  "outputDirectory",
  "browsers",
  "outputDirectories",
] as const;

const ENTRY_STRING_KEYS = [
  "displayName",
  "description",
  "installCommand",
  "buildCommand",
  "outputDirectory",
] as const;

const BROWSERS = ["chrome", "edge", "firefox"];

const SINGLE_ONLY_KEYS = ["project", "repo", "rootDirectory", "workspaceRoot", "ref", "displayName", "description"];

export interface BatchCreateLocal {
  requestDeviceCode(args: { apiBase: string; path: string; project?: string; projects?: string[]; workspace?: string; workspaceName?: string; intent?: DeviceIntent; lifetime?: DeviceLifetime; plan?: DeviceCreatePlan; template?: string; repo?: string; boundRepo?: string; upload?: { digest: string; files: number; bytes: number; name?: string; version?: string; root?: string }; sources?: Record<string, { repo: string } | { upload: UploadSummary }> }): Promise<DeviceCodeStart>;
  identityHeaders(tool: string): Record<string, string>;
  writeCredentialBatch(batch: StoredCredentials[]): string | null;
}

export interface BatchUpload {
  root: string;
  zip: Buffer;
  bytes: number;
  files: number;
  generated?: GeneratedManifest;
  contents?: Array<{ path: string; data: Buffer }>;
}

type BatchStartSource = { repo: string } | { upload: UploadSummary };

/* @invariant A CREATE BATCH NAMES EVERY PROJECT'S SOURCE AT ITS START (MCP
 * ledger 2037). Each listed slug goes with its repository or its folder
 * upload's summary, the digest of the files it zips, so the page lists each
 * project with its source and the grant signs it per project; a folder whose
 * files could not be read for a summary stops the batch before any start.
 */
function batchStartSources(entries: readonly BatchEntry[]): Record<string, BatchStartSource> | null {
  const sources: Record<string, BatchStartSource> = {};

  for (const entry of entries) {
    if (entry.upload) {
      if (!entry.upload.contents) return null;

      sources[entry.slug] = { upload: uploadSummaryOf(entry.upload.contents) };
    } else {
      sources[entry.slug] = { repo: entry.repo };
    }
  }

  return sources;
}

export type PrepareBatchUpload = (projectPath: string) => { ok: true; upload: BatchUpload } | { ok: false; answer: string };

export interface BatchCreateArgs {
  projects?: unknown;
  project?: unknown;
  repo?: unknown;
  installationId?: string;
  displayName?: unknown;
  description?: unknown;
  installCommand?: string;
  buildCommand?: string;
  outputDirectory?: string;
  browsers?: string[];
  outputDirectories?: Record<string, unknown>;
  deviceCode?: string;
  api?: string;
}

interface BatchEntry {
  ref: string;
  workspace: string;
  slug: string;
  repo: string;
  owner: string;
  repoName: string;
  projectPath: string;
  rootDirectory: string;
  workspaceRoot: string;
  gitRef: string;
  upload?: BatchUpload;
  displayName?: string;
  description?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDirectory?: string;
  browsers?: string[];
  outputDirectories?: Record<string, unknown>;
}

type Row =
  | {
      project: string;
      status: "created";
      loggedIn: boolean;
      projectId: unknown;
      consoleUrl: string;
      firstBuild: { dispatched: boolean | null; reason?: string };
      expiresAt?: string | null;
      ref?: unknown;
      installDirectory?: string;
      tokenCode?: string;
      hint?: string;
      warnings?: string[];
    }
  | {
      project: string;
      status: "refused";
      httpStatus: number;
      code: string;
      message: string;
      connectUrl?: string;
      retryAfterSeconds?: number;
      hint?: string;
    }
  | { project: string; status: "unconfirmed"; message: string; hint: string }
  | { project: string; status: "not-attempted"; code: string; message: string }
  | { project: string; status: "pending" };

interface Stop {
  code: string;
  message: string;
  body?: Record<string, unknown>;
  held?: boolean;
  source?: "platform" | "client";
}

interface Session {
  apiBase: string;
  workspace: string;
  refs: string[];
  entries: BatchEntry[];
  grant: string;
  grantExpiresAt: number;
  rows: Map<string, Row>;
  busy: boolean;
  stop: Stop | null;
  lastBody: Record<string, unknown> | null;
  unanswered: number;
  persisted: boolean;
}

const openSessions = (): Map<string, Session> => scratchShelf("create-sessions");

const LIST_KEYS = ["projects", "installationId", "installCommand", "buildCommand", "outputDirectory", "browsers", "outputDirectories"] as const;

interface KeptList {
  list: Record<string, unknown>;
  expiresAt: string | null;
}

const keptLists = (): Map<string, KeptList> => scratchShelf("create-lists");

function listKey(apiBase: string, deviceCode: string): string {
  return `${apiBase}\n${deviceCode}`;
}

function listOf(args: BatchCreateArgs): Record<string, unknown> {
  return Object.fromEntries(LIST_KEYS.filter((key) => args[key] !== undefined && args[key] !== null).map((key) => [key, args[key]]));
}

function keepList(apiBase: string, deviceCode: string, args: BatchCreateArgs, expiresAt: string | null): void {
  const known = keptLists().get(listKey(apiBase, deviceCode));
  keptLists().set(listKey(apiBase, deviceCode), { list: listOf(args), expiresAt: expiresAt ?? known?.expiresAt ?? null });
}

/* @invariant A BATCH RESUME MAY CARRY THE deviceCode ALONE. The list a
 * batch started with is kept in this process from its first call and, once
 * the grant is held, beside the grant on disk, so a resume that names only
 * the deviceCode runs the same list; a call that sends the list again is
 * still checked against it. Until 2026-11-19 every resume resent about 900
 * bytes the server already held (ledger 960).
 */
export async function keptBatchArgs(args: BatchCreateArgs): Promise<BatchCreateArgs | null> {
  const deviceCode = String(args.deviceCode || "").trim();
  const checked = safeApiBase(resolveApiBase(args.api), args.api);
  if (!deviceCode || !checked.ok) return null;

  const list = keptLists().get(listKey(checked.base, deviceCode))?.list ?? (await kernelHook("approvalState")().loadHeldBatch(checked.base, deviceCode))?.list;

  return list && Array.isArray(list.projects) ? { ...list, ...args, projects: list.projects } : null;
}

const SESSION_KEEP_SECONDS = 3600;

function sweepSessions(nowSeconds: number): void {
  const sessions = openSessions();

  for (const [key, session] of sessions) {
    if (session.busy) continue;
    if (session.grantExpiresAt <= nowSeconds) session.grant = "";

    if (session.grantExpiresAt + SESSION_KEEP_SECONDS <= nowSeconds) {
      sessions.delete(key);
    }
  }
}

function fail(
  name: string,
  message: string,
  status: string,
  code: ErrorCode,
  extra?: { hint?: string; value?: Record<string, unknown>; retry?: RetryVerdict },
): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status,
    error: { code, name, message, ...(extra?.retry ? { retry: extra.retry } : {}) },
    ...(extra?.value ? { value: extra.value } : {}),
    ...(extra?.hint ? { hint: extra.hint } : {}),
  });
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseBatchCreateArgs(
  args: BatchCreateArgs,
):
  | { ok: true; workspace: string; entries: BatchEntry[] }
  | { ok: false; message: string; hint?: string } {
  for (const key of SINGLE_ONLY_KEYS) {
    const value = (args as Record<string, unknown>)[key];

    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return {
        ok: false,
        message: `With projects, ${key} belongs inside each entry, not beside the list. Pass either the single form (project, repo) or projects, not both.`,
      };
    }
  }

  if (!Array.isArray(args.projects)) {
    return {
      ok: false,
      message:
        "projects must be an array of entries shaped { project: '<workspace>/<project>', repo: '<owner>/<repo>' }.",
    };
  }

  const refs: unknown[] = [];

  for (const entry of args.projects) {
    if (!isRecord(entry)) {
      return {
        ok: false,
        message: `Every entry in projects must be an object shaped { project, repo } or { project, projectPath }; got ${JSON.stringify(entry)}. Each new project needs its own source, so a bare name is not enough.`,
      };
    }

    const unknown = Object.keys(entry).filter(
      (key) => !(ENTRY_KEYS as readonly string[]).includes(key),
    );

    if (unknown.length) {
      return {
        ok: false,
        message: `Unknown key ${unknown.map((key) => `'${key}'`).join(", ")} in a projects entry. An entry takes: ${ENTRY_KEYS.join(", ")}.`,
      };
    }

    refs.push(entry.project);
  }

  const parsed = parseProjectBatch(refs);
  if (!parsed.ok) return parsed;

  const entries: BatchEntry[] = [];

  for (const [index, raw] of (args.projects as Array<Record<string, unknown>>).entries()) {
    const ref = parsed.batch.refs[index] as string;
    const slug = parsed.batch.slugs[index] as string;
    const repo = typeof raw.repo === "string" ? raw.repo.trim() : "";
    const projectPath = typeof raw.projectPath === "string" ? raw.projectPath.trim() : "";

    if (raw.projectPath !== undefined && !projectPath) {
      return {
        ok: false,
        message: `In the entry for '${ref}', projectPath must be the folder holding that extension's manifest.json.`,
      };
    }

    if (repo && projectPath) {
      return {
        ok: false,
        message: `The entry for '${ref}' names both repo and projectPath. Pass one: projectPath uploads the folder as it is, repo names a GitHub repository the platform reads instead.`,
      };
    }

    const root = readRootDirectory(raw.rootDirectory);

    if (!root.ok) {
      return { ok: false, message: `In the entry for '${ref}', ${ROOT_DIRECTORY_INVALID}: no leading slash or drive and no '..' segment, such as 'examples/action'.` };
    }

    if (root.rootDirectory && projectPath) {
      return { ok: false, message: `In the entry for '${ref}', ${ROOT_DIRECTORY_WITH_UPLOAD}.` };
    }

    const workspaceRoot = readWorkspaceRoot(raw.workspaceRoot, root.rootDirectory);

    if (!workspaceRoot.ok) return { ok: false, message: `In the entry for '${ref}', ${WORKSPACE_ROOT_INVALID}.` };
    if (workspaceRoot.workspaceRoot && projectPath) return { ok: false, message: `In the entry for '${ref}', ${WORKSPACE_ROOT_WITH_UPLOAD}.` };

    const gitRef = readRef(raw.ref);

    if (!gitRef.ok) return { ok: false, message: `In the entry for '${ref}', ${REF_INVALID}, such as 'main', 'v1.2.0' or a 40-character sha.` };
    if (gitRef.ref && projectPath) return { ok: false, message: `In the entry for '${ref}', ${REF_WITH_UPLOAD}.` };

    if (!projectPath && !isProjectRef(repo)) {
      return {
        ok: false,
        message: `The entry for '${ref}' needs projectPath, the folder holding that extension's manifest.json, or repo as '<owner>/<repo>', a GitHub repository the platform reads its source from.`,
      };
    }

    for (const key of ENTRY_STRING_KEYS) {
      if (raw[key] !== undefined && typeof raw[key] !== "string") {
        return {
          ok: false,
          message: `In the entry for '${ref}', ${key} must be a string.`,
        };
      }
    }

    if (raw.browsers !== undefined) {
      const list = raw.browsers;

      if (
        !Array.isArray(list) ||
        list.length === 0 ||
        list.some((name) => !BROWSERS.includes(String(name)))
      ) {
        return {
          ok: false,
          message: `In the entry for '${ref}', browsers must be a non-empty array of: ${BROWSERS.join(", ")}.`,
        };
      }
    }

    if (raw.outputDirectories !== undefined && !isRecord(raw.outputDirectories)) {
      return {
        ok: false,
        message: `In the entry for '${ref}', outputDirectories must be an object such as {"edge": "build/edge"}.`,
      };
    }

    const [owner = "", repoName = ""] = repo.split("/");
    entries.push({
      ref,
      workspace: parsed.batch.workspace,
      slug,
      repo,
      owner,
      repoName,
      projectPath,
      rootDirectory: root.rootDirectory,
      workspaceRoot: workspaceRoot.workspaceRoot,
      gitRef: gitRef.ok ? gitRef.ref : "",
      displayName: raw.displayName as string | undefined,
      description: raw.description as string | undefined,
      installCommand: (raw.installCommand as string | undefined) ?? args.installCommand,
      buildCommand: (raw.buildCommand as string | undefined) ?? args.buildCommand,
      outputDirectory:
        (raw.outputDirectory as string | undefined) ?? args.outputDirectory,
      browsers: (raw.browsers as string[] | undefined) ?? args.browsers,
      outputDirectories:
        (raw.outputDirectories as Record<string, unknown> | undefined) ??
        args.outputDirectories,
    });
  }

  return { ok: true, workspace: parsed.batch.workspace, entries };
}

function shortRef(ref: string): string {
  return /^[0-9a-f]{40}$/i.test(ref) ? ref.slice(0, 7) : ref;
}

function refGroups(named: Array<[string, string]>, listed: number): string {
  const byRef = new Map<string, string[]>();

  for (const [project, ref] of named) byRef.set(ref, [...(byRef.get(ref) ?? []), project]);

  return [...byRef]
    .map(([ref, projects]) => `${projects.length === listed && listed > 1 ? `all ${listed}` : projects.join(", ")} at ${shortRef(ref)}`)
    .join(", ");
}

function pendingEnvelope(args: {
  deviceCode: string;
  refs: string[];
  verificationUri: string;
  userCode?: string;
  verificationUriComplete?: string;
  expiresAt: string | null;
  gitRefs: Record<string, string>;
  signedInFor?: string;
}): string {
  const complete = String(args.verificationUriComplete || "").trim();
  const hasCompleteLink =
    complete.length > 0 && complete !== args.verificationUri;
  const left = secondsLeft(args.expiresAt);
  const again = `then call extension_project_create again with this deviceCode${args.expiresAt ? ` before ${localClock(args.expiresAt)}, when the code expires` : ""}; the list is kept here, so the other arguments can be left out`;
  const page = `The page lists all ${args.refs.length} projects this one approval creates and says this device is also signed in to each${args.signedInFor ? ` for ${args.signedInFor}` : " for as long as it states"}`;
  const named = Object.entries(args.gitRefs);
  const built = named.length ? ` It builds ${refGroups(named, args.refs.length)}, so tell the owner before they approve.` : "";
  const hint = `${!args.userCode
    ? `Still waiting for approval at ${args.verificationUri}. Approve there, ${again}.`
    : hasCompleteLink
      ? `Open ${complete} and approve creating the projects (code ${args.userCode} is pre-filled). ${page}; ${again}. If the page asks for a code, enter ${args.userCode} at ${args.verificationUri}.`
      : `Open ${args.verificationUri}, enter code ${args.userCode} and approve creating the projects. ${page}; ${again}.`}${built}`;

  return envelope({
    ok: true,
    command: COMMAND,
    status: "authorization-pending",
    value: {
      ...(args.userCode ? { userCode: args.userCode } : {}),
      verificationUri: args.verificationUri,
      ...(args.userCode && hasCompleteLink
        ? { verificationUriComplete: complete }
        : {}),
      deviceCode: args.deviceCode,
      projects: args.refs,
      ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
      ...(left !== null ? { expiresInSeconds: left } : {}),
      ...(named.length ? { refs: args.gitRefs } : {}),
    },
    hint,
  });
}

const GRANT_LEVEL_STOP_CODES = new Set([
  "TOKEN_EXPIRED",
  "BAD_TOKEN",
  "AUTH_REQUIRED",
  "NOT_A_PROVISIONING_GRANT",
  "MEMBERSHIP_REVOKED",
  "WORKSPACE_NOT_FOUND",
  "CLI_PROJECT_CREATE_DISABLED",
  "PLATFORM_NOT_OPEN",
  "RATE_LIMITED",
  "PROJECT_LIMIT_EXCEEDED",
  "INSTALLATION_ABSENT",
  "INSTALLATION_ORG_UNSUPPORTED",
  "INSTALLATION_AMBIGUOUS",
]);

function refusalHint(code: string, ref: string, retryAfterSeconds?: number, grantSecondsLeft?: number, platformWords = ""): string | undefined {
  if (code === "PROJECT_EXISTS") {
    return `${ref} already exists, so there was nothing to create and no token came back. Sign in to it with extension_auth_login (action: login).`;
  }

  if (code === "RATE_LIMITED") {
    return `${createRateLimitNote()}${
      retryAfterSeconds ? ` The platform says to wait ${ruleDuration(retryAfterSeconds * 1000, { sentence: true })}.` : ""
    } ${
      retryAfterSeconds && typeof grantSecondsLeft === "number"
        ? retryAfterSeconds >= grantSecondsLeft
          ? `The grant has ${ruleDuration(Math.max(0, grantSecondsLeft) * 1000, { sentence: true })} left, so it will have expired by then: the projects not created need a new extension_project_create call, and its approval, after the wait.`
          : `The grant has ${ruleDuration(grantSecondsLeft * 1000, { sentence: true })} left, so a call with this deviceCode after the wait can still finish the list.`
        : "If the grant has expired by then, the projects not created need a new extension_project_create call and its approval."
    }`;
  }

  if (code === "TOKEN_EXPIRED") {
    return "The provisioning grant ran out (the platform answered TOKEN_EXPIRED). Start a new extension_project_create call for the projects not created.";
  }

  if (code === "PROJECT_LIMIT_EXCEEDED") {
    return "The workspace is at its project limit. Nothing more can be created in it until a project is removed; the console's workspace settings show the limit.";
  }

  if (code === "RESERVED_PROJECT_SLUG") {
    return platformWords ? undefined : "extension.dev keeps that name for one of its own pages. Pick another name for this project.";
  }

  return undefined;
}

type CreateOutcome = { row: Row; stop?: Stop; halt?: boolean };

async function persist(session: Session, deviceCode: string, inFlight?: BatchEntry): Promise<void> {
  const rows = rowsInOrder(session).filter((row) => row.status !== "pending");

  if (inFlight) {
    rows.push({
      project: inFlight.ref,
      status: "unconfirmed",
      message: `The call that sent the create request for ${inFlight.ref} ended before its answer was read.`,
      hint: `Whether ${inFlight.ref} now exists is unknown, so it is not sent again. Check the console at ${consoleBase(session.apiBase)}; if it exists, sign in with extension_auth_login (action: login).`,
    });
  }

  const kept = keptLists().get(listKey(session.apiBase, deviceCode));

  session.persisted = await kernelHook("approvalState")().saveHeldBatch(session.apiBase, deviceCode, {
    workspace: session.workspace,
    refs: session.refs,
    grant: session.grant,
    grantExpiresAt: session.grantExpiresAt,
    rows,
    ...(kept ? { list: kept.list } : {}),
  });
}

type SourceOutcome = { ok: true; source: CreateBodySource } | { ok: false; outcome: CreateOutcome };

async function sourceOf(local: BatchCreateLocal, session: Session, entry: BatchEntry, installationId: string | undefined, callStartedAt: number): Promise<SourceOutcome> {
  if (!entry.upload) return { ok: true, source: { kind: "github", owner: entry.owner, repoName: entry.repoName, installationId } };

  const deadline = answerDeadline(callStartedAt);
  const upload = await uploadProjectSource({
    apiBase: session.apiBase,
    token: session.grant,
    zip: entry.upload.zip,
    identity: local.identityHeaders(COMMAND),
    signal: deadline.signal,
  }).finally(() => deadline.release());

  if (upload.ok) return { ok: true, source: { kind: "upload", uploadId: upload.receipt.uploadId } };

  if (upload.kind !== "refused") {
    return {
      ok: false,
      outcome: {
        row: {
          project: entry.ref,
          status: "refused",
          httpStatus: upload.kind === "unreadable" ? upload.status : 0,
          code: "SOURCE_UPLOAD_FAILED",
          message: `The upload of ${entry.upload.root} did not complete (${upload.message}), so no create was sent for ${entry.ref}.`,
        },
      },
    };
  }

  const held = sawPlatformHold(upload.res, upload.body);
  const code = held ? "PLATFORM_NOT_OPEN" : upload.code || `HTTP_${upload.status}`;
  const row: Row = {
    project: entry.ref,
    status: "refused",
    httpStatus: upload.status,
    code,
    message: `The platform refused the source upload of ${entry.upload.root}: ${upload.message}`.slice(0, 500) + (code === "SOURCE_MANIFEST_MISSING" && entry.upload.generated ? ` ${generatedManifestWords(entry.upload.root, entry.upload.generated)}; build it and list that folder as projectPath.` : ""),
  };

  return { ok: false, outcome: GRANT_LEVEL_STOP_CODES.has(code) ? { row, stop: { code, message: upload.message, body: upload.body, held } } : { row } };
}

async function createOne(local: BatchCreateLocal, session: Session, entry: BatchEntry, installationId: string | undefined, callStartedAt: number): Promise<CreateOutcome> {
  const source = await sourceOf(local, session, entry, installationId, callStartedAt);
  if (!source.ok) return source.outcome;

  const url = projectCreateUrl(session.apiBase);
  const body = {
    ...buildCreateBody({
      workspace: entry.workspace,
      projectSlug: entry.slug,
      source: source.source,
      rootDirectory: entry.rootDirectory,
      workspaceRoot: entry.workspaceRoot,
      ref: entry.gitRef,
      displayName: entry.displayName,
      description: entry.description,
      installCommand: entry.installCommand,
      buildCommand: entry.buildCommand,
      outputDirectory: entry.outputDirectory,
      browsers: entry.browsers,
      outputDirectories: entry.outputDirectories,
    }),
    ...(String(entry.displayName || "").trim() ? { displayNameGiven: true } : {}),
    project: entry.ref,
  };
  let res: Response;
  const deadline = answerDeadline(callStartedAt);

  try {
    res = await bearerFetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${session.grant}`,
        "content-type": "application/json",
        ...local.identityHeaders(COMMAND),
      },
      body: JSON.stringify(body),
      signal: deadline.signal,
    });
  } catch (err: any) {
    deadline.release();
    session.unanswered += 1;
    const message = `Could not reach ${url}: ${err?.message || err}`;

    return {
      row: {
        project: entry.ref,
        status: "unconfirmed",
        message,
        hint: `The request for ${entry.ref} left this machine and no answer came back, so the project may or may not exist. It is not retried, because a second create racing the first would be two builds claiming one name. Check the console at ${consoleBase(session.apiBase)}; if it exists, sign in with extension_auth_login (action: login).`,
      },
      halt: true,
      ...(session.unanswered >= 2
        ? { stop: { code: "PLATFORM_UNREACHABLE", message, source: "client" as const } }
        : {}),
    };
  }

  const unknownOutcome = (message: string): CreateOutcome => {
    session.unanswered += 1;

    return {
      row: {
        project: entry.ref,
        status: "unconfirmed",
        message,
        hint: `Whether ${entry.ref} now exists is unknown. It is not retried, because a second create racing the first would be two builds claiming one name. Check the console at ${consoleBase(session.apiBase)}; if it exists, sign in with extension_auth_login (action: login).`,
      },
      halt: true,
      ...(session.unanswered >= 2
        ? { stop: { code: "PLATFORM_UNREACHABLE", message, source: "client" as const } }
        : {}),
    };
  };

  let text: string;

  try {
    text = await res.text();
  } catch (err: any) {
    return unknownOutcome(
      `The platform answered ${res.status} for ${entry.ref} and the answer could not be read: ${err?.message || err}`,
    );
  } finally {
    deadline.release();
  }

  let data: Record<string, unknown>;

  try {
    data = JSON.parse(text);
  } catch {
    data = { message: text };
  }

  if (!res.ok && !sawPlatformHold(res, data) && answerIsUnknownOutcome(res.status, data)) {
    return unknownOutcome(
      `The create request for ${entry.ref} got a ${res.status} with no platform code, which is an answer from in front of the platform while the create may still be running.`,
    );
  }

  session.unanswered = 0;

  if (!res.ok) {
    const held = sawPlatformHold(res, data);
    const code = held
      ? "PLATFORM_NOT_OPEN"
      : String(data.code || "").trim() || `HTTP_${res.status}`;
    const message = String(
      data.message || (data as { error?: unknown }).error || text || "unknown error",
    ).slice(0, 500);
    const connectUrl = String(data.connectUrl || "").trim();
    const retryAfterSeconds =
      Number(data.retryAfterSeconds || res.headers.get("retry-after") || 0) ||
      undefined;
    const platformWords = String(data.message || (data as { error?: unknown }).error || "").trim().slice(0, 500);
    const hint = refusalHint(code, entry.ref, retryAfterSeconds, session.grantExpiresAt - Math.floor(Date.now() / 1000), platformWords);
    const row: Row = {
      project: entry.ref,
      status: "refused",
      httpStatus: res.status,
      code,
      message,
      ...(connectUrl ? { connectUrl } : {}),
      ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
      ...(hint ? { hint } : {}),
    };

    return GRANT_LEVEL_STOP_CODES.has(code)
      ? { row, stop: { code, message, body: data, held } }
      : { row };
  }

  const createdAnswer = readCreatedProject(data);

  if (!createdAnswer.ok) {
    return unknownOutcome(
      `The platform answered ${res.status} for ${entry.ref} but ${createdAnswer.why}.`,
    );
  }

  session.lastBody = data;
  const finalWorkspace = createdAnswer.workspaceSlug;
  const finalProject = createdAnswer.projectSlug;
  const consoleUrl = consoleProjectUrl(
    { workspace: finalWorkspace, project: finalProject },
    "",
    session.apiBase,
  );
  const firstBuild = firstBuildValue(readFirstBuild(data));
  const notes = readPlatformNotes(data);
  const rowExtras = { ...(entry.repo ? { installDirectory: installDirectoryOf({ rootDirectory: entry.rootDirectory, workspaceRoot: entry.workspaceRoot, answered: data.installDirectory }) } : {}), ...(notes.length ? { warnings: notes } : {}) };
  const token = String(data.token || "").trim();
  const scoped =
    finalWorkspace.toLowerCase() === entry.workspace &&
    finalProject.toLowerCase() === entry.slug;

  if (data.tokenIssued === true && token && scoped) {
    const expiresAt = tokenExpiry(data.expiresAt);
    let storeFailure = "";

    try {
      local.writeCredentialBatch([
        {
          version: 1,
          token,
          workspaceSlug: finalWorkspace,
          projectSlug: finalProject,
          expiresAt,
          api: session.apiBase,
          provider: "extensiondev",
        },
      ]);
    } catch (err: any) {
      storeFailure = String(err?.message || err);
    }

    if (storeFailure) {
      return {
        row: {
          project: entry.ref,
          status: "created",
          loggedIn: false,
          projectId: createdAnswer.projectId,
          consoleUrl,
          firstBuild,
          ...rowExtras,
          tokenCode: "TOKEN_NOT_STORED",
          hint: `${entry.ref} was created, but its token could not be stored on this machine and was discarded: ${storeFailure} Sign in with extension_auth_login (action: login) once that is fixed.`,
        },
      };
    }

    return {
      row: {
        project: entry.ref,
        status: "created",
        loggedIn: true,
        projectId: createdAnswer.projectId,
        consoleUrl,
        firstBuild,
        ...rowExtras,
        expiresAt: expiresAt ? new Date(expiresAt * 1000).toISOString() : null,
        ...(data.ref && typeof data.ref === "object" ? { ref: data.ref } : {}),
      },
    };
  }

  const tokenCode = !scoped
    ? "PROJECT_NAME_MISMATCH"
    : String(data.tokenCode || "").trim() || "NO_TOKEN_IN_RESPONSE";

  return {
    row: {
      project: entry.ref,
      status: "created",
      loggedIn: false,
      projectId: createdAnswer.projectId,
      consoleUrl,
      firstBuild,
      ...rowExtras,
      tokenCode,
      hint: scoped
        ? `${entry.ref} was created but the platform issued no token for it. Sign in with extension_auth_login (action: login).`
        : `The platform registered this project as ${finalWorkspace}/${finalProject}, not the ${entry.ref} that was asked for, so no login was stored. Sign in to the name it has with extension_auth_login (action: login).`,
    },
  };
}

function rowsInOrder(session: Session): Row[] {
  return session.entries.map(
    (entry) => session.rows.get(entry.ref) ?? { project: entry.ref, status: "pending" },
  );
}

function quoteList(refs: string[]): string {
  return `[${refs.map((ref) => `'${ref}'`).join(", ")}]`;
}

function dispatchedSha(row: Row): string {
  if (row.status !== "created" || !row.ref || typeof row.ref !== "object") return "";

  const sha = (row.ref as { sha?: unknown }).sha;

  return typeof sha === "string" ? sha.trim() : "";
}

function firstBuildReads(built: Row[]): string[] {
  const bySha = new Map<string, string[]>();

  for (const row of built) {
    const sha = dispatchedSha(row);
    bySha.set(sha, [...(bySha.get(sha) ?? []), row.project]);
  }

  return [...bySha].map(([sha, projects]) =>
    sha
      ? `extension_builds_read (action: get, buildId: '${sha}', waitSeconds: ${WAIT_SECONDS_MAX}) for each of ${quoteList(projects)}, which blocks until the build finishes`
      : `extension_builds_read (action: list, waitSeconds: ${WAIT_SECONDS_MAX}) for each of ${quoteList(projects)}, which blocks until its newest build finishes`,
  );
}

function finalEnvelope(session: Session): string {
  const stop = session.stop;

  for (const entry of session.entries) {
    if (session.rows.has(entry.ref)) continue;

    session.rows.set(entry.ref, {
      project: entry.ref,
      status: "not-attempted",
      code: stop?.code ?? "NOT_ATTEMPTED",
      message: stop
        ? `Not attempted: an earlier project in this list was ${stop.source === "client" ? `stopped by this client with ${stop.code}` : `refused by the platform with ${stop.code}`}, which applies to the whole approval.`
        : "Not attempted.",
    });
  }

  const rows = rowsInOrder(session);
  const created = rows.filter((row) => row.status === "created");
  const loggedIn = created.filter((row) => row.status === "created" && row.loggedIn);
  const needLogin = [
    ...created.filter((row) => row.status === "created" && !row.loggedIn),
    ...rows.filter((row) => row.status === "refused" && row.code === "PROJECT_EXISTS"),
  ].map((row) => row.project);
  const retry = rows
    .filter(
      (row) =>
        row.status === "not-attempted" ||
        (row.status === "refused" && row.code !== "PROJECT_EXISTS"),
    )
    .map((row) => row.project);
  const unconfirmed = rows
    .filter((row) => row.status === "unconfirmed")
    .map((row) => row.project);
  const built = created.filter(
    (row) => row.status === "created" && row.firstBuild.dispatched === true,
  );
  const unbuilt = created.filter(
    (row) => row.status === "created" && row.firstBuild.dispatched !== true,
  );
  const unbuiltList = unbuilt
    .map((row) =>
      row.status === "created" && row.firstBuild.dispatched === false
        ? `${row.project} (${withheldBecause(row.firstBuild.reason ?? "unstated")})`
        : `${row.project} (the platform did not say)`,
    )
    .join("; ");
  const buildsSentence =
    unbuilt.length === 0
      ? "each first build was dispatched"
      : `${built.length} of ${created.length} first builds were dispatched`;
  const unbuiltWarning = `No first build is confirmed for: ${unbuiltList}. Each of those projects exists without a build; extension_publish has nothing to share for it until one is started from its Builds page in the console.`;

  if (created.length === 0 && stop?.held) {
    return platformHoldEnvelope({
      command: COMMAND,
      name: "CreateHeld",
      body: stop.body,
      api: session.apiBase,
      value: { workspace: session.workspace, projects: session.refs, results: rows },
    });
  }

  if (created.length === 0 && stop?.code === "CLI_PROJECT_CREATE_DISABLED") {
    return fail("CreateClosed", stop.message, "lane-closed", "E_PLATFORM", {
      retry: "no",
      hint: laneClosedHint({ api: session.apiBase, message: stop.message, closedFor: closedForOf(stop.body), subject: "projects", workspace: session.workspace }),
      value: { workspaceSlug: session.workspace, results: rows, ...laneClosedFacts({ api: session.apiBase, message: stop.message, closedFor: closedForOf(stop.body), subject: "projects" }) },
    });
  }

  const nextSteps = [
    ...(needLogin.length
      ? [`extension_auth_login (action: login, projects: ${quoteList(needLogin)})`]
      : []),
    ...(retry.length
      ? [
          `extension_project_create with projects limited to ${quoteList(retry)}, once what refused them is fixed (a new approval; a create list may only name projects that do not exist yet)`,
        ]
      : []),
    ...(unconfirmed.length
      ? [`check ${quoteList(unconfirmed)} in the console at ${consoleBase(session.apiBase)} before creating them again`]
      : []),
    ...firstBuildReads(built),
  ];
  const value = {
    workspaceSlug: session.workspace,
    results: rows,
    counts: {
      listed: rows.length,
      created: created.length,
      loggedIn: loggedIn.length,
      refused: rows.filter((row) => row.status === "refused").length,
      unconfirmed: unconfirmed.length,
      notAttempted: rows.filter((row) => row.status === "not-attempted").length,
    },
    ...(created.length
      ? {
          allowance: spendNarration({
            what: `Creating ${created.length} project${created.length === 1 ? "" : "s"}, ${
              built.length === created.length
                ? "including each first build,"
                : `including the ${built.length} first build${built.length === 1 ? "" : "s"} the platform said it dispatched,`
            }`,
            body: session.lastBody ?? undefined,
            api: session.apiBase,
          }),
        }
      : {}),
    nextSteps,
  };
  const spent =
    "The provisioning grant is spent or discarded and was never written to this machine.";

  if (created.length === rows.length) {
    return envelope({
      ok: true,
      command: COMMAND,
      status: "created",
      value,
      hint:
        needLogin.length === 0
          ? `All ${rows.length} projects exist, ${buildsSentence}, and this machine is signed in to every one of them until the expiresAt each row names. ${spent} Token-scoped tools take \`project\` to pick one.${nextSteps.length ? ` Next: ${nextSteps[0]}.` : ""}`
          : `All ${rows.length} projects exist and ${buildsSentence}, but no token was stored for ${needLogin.join(", ")}. ${spent} Sign in to those with one batch login: ${nextSteps[0]}.`,
      ...(needLogin.length || unbuilt.length
        ? {
            warnings: [
              ...(needLogin.length
                ? [
                    `Created without a stored login: ${needLogin.join(", ")}. Run ${nextSteps[0]}.`,
                  ]
                : []),
              ...(unbuilt.length ? [unbuiltWarning] : []),
            ],
          }
        : {}),
    });
  }

  return envelope({
    ok: false,
    command: COMMAND,
    status: "batch-incomplete",
    error: {
      code: "E_PLATFORM",
      name: "BatchIncomplete",
      message: `${created.length} of ${rows.length} projects were created. Each project has its own row in results with the code that stopped it (the platform's, or this client's for TOKEN_EXPIRED and PLATFORM_UNREACHABLE); nothing is retried automatically.${
        stop ? ` The list stopped at ${stop.code}: ${stop.message}` : ""
      }`,
    },
    value,
    hint: `${spent} ${
      stop?.code === "RATE_LIMITED" ? `${createRateLimitNote()} ` : ""
    }Next: ${nextSteps.join("; then ") || "read results"}.`,
    ...(unbuilt.length ? { warnings: [unbuiltWarning] } : {}),
  });
}

async function runSlice(local: BatchCreateLocal, session: Session, deviceCode: string, installationId: string | undefined, callStartedAt: number): Promise<string> {
  if (session.busy) {
    return envelope({
      ok: true,
      command: COMMAND,
      status: "creating",
      value: {
        workspaceSlug: session.workspace,
        deviceCode,
        results: rowsInOrder(session),
      },
      hint: "Another call with this deviceCode is creating projects right now. Wait for it to answer, then call again with the same deviceCode if projects are still pending.",
    });
  }

  session.busy = true;
  let halted = false;

  try {
    for (const entry of session.entries) {
      if (session.rows.has(entry.ref)) continue;
      if (session.stop) break;

      if (Math.floor(Date.now() / 1000) >= session.grantExpiresAt - GRANT_EXPIRY_MARGIN_SECONDS) {
        session.stop = {
          code: "TOKEN_EXPIRED",
          message: `The provisioning grant expired at ${localMoment(new Date(session.grantExpiresAt * 1000).toISOString())} by this client's clock; the platform did not answer that.`,
          source: "client",
        };

        break;
      }

      if (Date.now() - callStartedAt >= START_WORK_WITHIN_MS) break;

      await persist(session, deviceCode, entry);
      const outcome = await createOne(local, session, entry, installationId, callStartedAt);
      session.rows.set(entry.ref, outcome.row);
      if (outcome.stop) session.stop = outcome.stop;

      await persist(session, deviceCode);

      if (outcome.halt) {
        halted = true;
        break;
      }
    }
  } finally {
    session.busy = false;
  }

  const remaining = session.entries.filter((entry) => !session.rows.has(entry.ref));

  if (remaining.length > 0 && !session.stop) {
    const done = session.entries.length - remaining.length;

    return envelope({
      ok: true,
      command: COMMAND,
      status: "creating",
      value: {
        workspaceSlug: session.workspace,
        deviceCode,
        results: rowsInOrder(session),
        remaining: remaining.map((entry) => entry.ref),
      },
      hint: `${done} of ${session.entries.length} projects handled so far; ${remaining.length} still to create. This call answered early so the client does not time out. Call extension_project_create again with this same deviceCode to continue; the list is kept here, so the other arguments can be left out. No new approval is needed: the grant is held ${session.persisted ? "on this machine, readable only by this user, so a restarted server resumes it," : "in this server's memory, and is lost if the server restarts,"} until ${new Date(session.grantExpiresAt * 1000).toISOString()}.${
        halted ? " The last request got no answer, so its project is marked unconfirmed and is not retried." : ""
      }`,
    });
  }

  openSessions().delete(deviceCode);
  await kernelHook("approvalState")().dropHeldBatch(session.apiBase, deviceCode);

  return finalEnvelope(session);
}

async function restoreSession(
  apiBase: string,
  deviceCode: string,
  parsed: { entries: BatchEntry[] },
): Promise<Session | undefined> {
  const held = await kernelHook("approvalState")().loadHeldBatch<Row>(apiBase, deviceCode);
  if (!held) return undefined;

  const session: Session = {
    apiBase,
    workspace: held.workspace,
    refs: held.refs,
    entries: sameProjectSet(held.refs, parsed.entries.map((entry) => entry.ref)) ? parsed.entries : [],
    grant: held.grant,
    grantExpiresAt: held.grantExpiresAt,
    rows: new Map(held.rows.map((row) => [row.project, row])),
    busy: false,
    stop: null,
    lastBody: null,
    unanswered: 0,
    persisted: true,
  };

  if (session.entries.length) openSessions().set(deviceCode, session);

  return session;
}

export async function createProjectBatch(args: BatchCreateArgs, local: BatchCreateLocal, prepareUpload?: PrepareBatchUpload): Promise<string> {
  const parsed = parseBatchCreateArgs(args);

  if (!parsed.ok) {
    return fail("BadRequest", parsed.message, "bad-request", "E_BAD_REQUEST", {
      hint: parsed.hint,
    });
  }

  for (const entry of parsed.entries) {
    if (!entry.projectPath) continue;
    if (!prepareUpload) return fail("BadRequest", `This caller cannot upload ${entry.projectPath}; name repo for '${entry.ref}' instead.`, "bad-request", "E_BAD_REQUEST");

    const prepared = prepareUpload(entry.projectPath);
    if (!prepared.ok) return prepared.answer;

    entry.upload = prepared.upload;
  }

  const installationId = String(args.installationId || "").trim();

  if (installationId && !/^\d+$/.test(installationId)) {
    return fail(
      "BadRequest",
      "installationId is optional, and when given it must be the numeric extension.dev GitHub App installation id. Omit it and the platform resolves it from the approving account.",
      "bad-request",
      "E_BAD_REQUEST",
    );
  }

  const refs = parsed.entries.map((entry) => entry.ref);
  const callStartedAt = Date.now();

  const apiCheck = safeApiBase(resolveApiBase(args.api), args.api);

  if (!apiCheck.ok) {
    return fail("ConfigError", apiCheck.message, "bad-request", "E_BAD_REQUEST");
  }

  const apiBase = apiCheck.base;

  sweepSessions(Math.floor(Date.now() / 1000));
  let deviceCode = String(args.deviceCode || "").trim();
  const held = deviceCode ? (openSessions().get(deviceCode) ?? (await restoreSession(apiBase, deviceCode, parsed))) : undefined;

  if (held) {
    if (held.apiBase !== apiBase || !sameProjectSet(held.refs, refs)) {
      return fail(
        "BadRequest",
        `This deviceCode belongs to an approval for ${quoteList(held.refs)}. Call again with that same list, or start a new call without deviceCode for a different one.`,
        "bad-request",
        "E_BAD_REQUEST",
      );
    }

    keepList(apiBase, deviceCode, args, null);

    return runSlice(local, held, deviceCode, installationId || undefined, callStartedAt);
  }

  let config;

  try {
    config = await fetchLoginConfig(apiBase);
  } catch (err: any) {
    return fail(
      "ConfigError",
      err?.message || "Could not load login config.",
      "create-failed",
      "E_PLATFORM",
    );
  }

  if (!config.batch) {
    return fail(
      "CreateBatchUnsupported",
      BATCH_UNSUPPORTED_MESSAGE,
      "batch-unsupported",
      "E_PLATFORM",
      {
        value: { projects: refs },
        hint: "Create the projects one extension_project_create call each (project, repo).",
      },
    );
  }

  const createCap = config.batch.createProjectsPerApproval;

  if (refs.length > createCap) {
    return fail(
      "BadRequest",
      `projects names ${refs.length} projects to create, and one approval creates at most ${createCap} on this platform.`,
      "bad-request",
      "E_BAD_REQUEST",
      {
        value: { maxProjects: createCap, listed: refs.length },
        hint: `${createCapNote(createCap)} ${createRateLimitNote()} Nothing was started and no device code was spent.`,
      },
    );
  }

  let interval = 5;
  let budgetMs = RESUME_POLL_MS;
  let start: DeviceCodeStart | null = null;

  if (!deviceCode) {
    try {
      const sources = batchStartSources(parsed.entries);

      if (!sources) return fail("BadRequest", "A folder in the list could not be read for the summary its approval page prints, so nothing was started.", "bad-request", "E_BAD_REQUEST");

      start = await local.requestDeviceCode({
        apiBase,
        path: config.deviceCodeUrl,
        projects: refs,
        intent: "create",
        lifetime: CREATE_LOGIN_LIFETIME,
        sources,
      });
    } catch (err: any) {
      const serverCode = String(err?.serverCode || "");
      const serverMessage =
        typeof err?.serverMessage === "string" ? err.serverMessage.trim() : "";

      if (serverCode === "CLI_PROJECT_CREATE_DISABLED") {
        return fail(
          "CreateStartError",
          serverMessage || "Headless project creation is not open on this host yet.",
          "lane-closed",
          "E_PLATFORM",
          { retry: "no", hint: laneClosedHint({ api: apiBase, message: serverMessage, closedFor: err?.serverClosedFor, subject: "projects", workspace: parsed.workspace }), value: { ...laneClosedFacts({ api: apiBase, message: serverMessage, closedFor: err?.serverClosedFor, subject: "projects" }) } },
        );
      }

      return fail(
        "CreateStartError",
        String(err?.message || "Could not start the device flow."),
        "create-failed",
        "E_PLATFORM",
        {
          hint: "No device code was issued and nothing was created. Fix what the platform refused and try the list again, or create the projects one extension_project_create call each (project, repo).",
        },
      );
    }

    deviceCode = start.deviceCode;
    interval = start.interval;
    budgetMs = FIRST_CALL_BUDGET_MS;
  }

  keepList(apiBase, deviceCode, args, start ? codeExpiryFromStart(start.expiresIn) : null);

  const poll = await pollDeviceGrant({
    apiBase,
    path: config.deviceTokenUrl,
    projects: refs,
    deviceCode,
    interval,
    budgetMs,
  });

  if (!poll.ok) {
    if (poll.reason === "pending") {
      return pendingEnvelope({
        deviceCode,
        refs,
        verificationUri: start?.verificationUri ?? config.verificationUri,
        userCode: start?.userCode,
        verificationUriComplete: start?.verificationUriComplete,
        ...(start ? { signedInFor: createSignInWords(start) } : {}),
        expiresAt: keptLists().get(listKey(apiBase, deviceCode))?.expiresAt ?? null,
        gitRefs: Object.fromEntries(parsed.entries.filter((entry) => entry.gitRef).map((entry) => [entry.ref, entry.gitRef])),
      });
    }

    const code = String(poll.code || "");

    if (code === "CLI_PROJECT_CREATE_DISABLED") {
      return fail(
        "CreateClosed",
        poll.message || "Headless project creation is not open yet.",
        "lane-closed",
        "E_PLATFORM",
        { retry: "no", hint: laneClosedHint({ api: apiBase, message: poll.message, closedFor: closedForOf(poll.body), subject: "projects", workspace: parsed.workspace, atApproval: refusedAtApproval(poll.body) }), value: { ...laneClosedFacts({ api: apiBase, message: poll.message, closedFor: closedForOf(poll.body), subject: "projects" }) } },
      );
    }

    if (poll.reason === "denied") {
      return fail(
        "CreateDenied",
        "Creating the projects was denied at extension.dev/device.",
        "create-denied",
        "E_AUTH_DENIED",
      );
    }

    if (poll.reason === "expired") {
      return fail(
        "CreateExpired",
        "The device code expired or was already redeemed. If an earlier call with this deviceCode had started creating projects and this server restarted since, the grant it held is gone: the projects it created still exist.",
        "create-expired",
        "E_AUTH_EXPIRED",
        {
          hint: `Check which of ${quoteList(refs)} exist in the console at ${consoleBase(apiBase)}. Sign in to those with extension_auth_login (action: login, projects), and start a new extension_project_create call naming only the ones that do not exist yet.`,
        },
      );
    }

    return fail(
      "CreateAuthError",
      poll.message || "Device authorization failed.",
      "create-failed",
      "E_AUTH_FAILED",
      { value: { ...(code ? { code } : {}), projects: refs } },
    );
  }

  const grant = poll.data;
  const token = String(grant.token || "").trim();
  const grantWorkspace = String(grant.workspaceSlug || "").trim().toLowerCase();
  const grantSlugs = Array.isArray(grant.projectSlugs)
    ? (grant.projectSlugs as unknown[]).map((slug) => String(slug).toLowerCase())
    : null;
  const skippedSlugs =
    grant.skippedExisting === undefined
      ? []
      : Array.isArray(grant.skippedExisting)
        ? (grant.skippedExisting as unknown[]).map((slug) => String(slug).toLowerCase())
        : null;

  if (
    String(grant.tokenKind || "") !== "provisioning" ||
    !grantSlugs ||
    !skippedSlugs ||
    skippedSlugs.some((slug) => grantSlugs.includes(slug)) ||
    grantWorkspace !== parsed.workspace ||
    !sameProjectSet(
      [...grantSlugs, ...skippedSlugs],
      parsed.entries.map((entry) => entry.slug),
    )
  ) {
    return fail(
      "CreateScopeError",
      `The approval did not come back as a provisioning grant for exactly ${quoteList(refs)}, so it was discarded and nothing was created. Run extension_project_create again.`,
      "create-failed",
      "E_AUTH_FAILED",
      {
        hint: "Sign in to projects that already exist with extension_auth_login (action: login, projects) and list only new ones here.",
      },
    );
  }

  const skipped = new Set(skippedSlugs);

  const session: Session = {
    apiBase,
    workspace: parsed.workspace,
    refs,
    entries: parsed.entries,
    grant: token,
    grantExpiresAt:
      Number(grant.expiresAt || 0) || Math.floor(Date.now() / 1000) + 900,
    rows: new Map(
      parsed.entries
        .filter((entry) => skipped.has(entry.slug))
        .map((entry): [string, Row] => [
          entry.ref,
          {
            project: entry.ref,
            status: "refused",
            httpStatus: 409,
            code: "PROJECT_EXISTS",
            message: `${entry.ref} already existed when the approval was given, so the approval skipped it and created the others.`,
            hint: refusalHint("PROJECT_EXISTS", entry.ref),
          },
        ]),
    ),
    busy: false,
    stop: null,
    lastBody: null,
    unanswered: 0,
    persisted: false,
  };
  openSessions().set(deviceCode, session);
  await persist(session, deviceCode);

  return runSlice(local, session, deviceCode, installationId || undefined, callStartedAt);
}
