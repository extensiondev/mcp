// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createHash } from "node:crypto";

import { ASK_ONLY_CODE, askOnlyBlocks } from "./ask-only";
import { composedRefusal } from "./composed-refusal";
import { requestCredential } from "./credential-scope";
import { resolveCredential, type CredentialRef } from "./credential-source";
import { envelope, type ErrorCode } from "./envelope";
import { resolveApiBase, safeApiBase } from "./login-flow";
import { loginMoveSentence, loginStep, moveLogin, noStoredLoginHint, rememberLoginProjectId, type ExpiredLogin } from "./credentials";
import { deferWarning } from "./deferred-warnings";
import { expiredLoginDetail, expiredLoginPage, loginExpiredRefusal, startLoginRenewal, type DeviceRenewal } from "./login-expired";
import {
  platformHoldEnvelope,
  readPlatformCode,
  readPlatformMessage,
  sawPlatformHold,
} from "./platform-hold";
import { PROJECT_MOVED_STATUS, readProjectMove, type ProjectMove } from "./project-move";
import { platformFetch, platformHost } from "./platform-fetch";
import { bearerHeaders } from "./request-fetch";
import { kernelHook } from "./kernel-hooks";
import { tokenRefusal } from "./token-refusal";
import { dropTrailing } from "./linear-text";

export { tokenRefusal } from "./token-refusal";

export const OWNER_REQUIRED_CODE = "OWNER_REQUIRED";

export interface ProjectApi {
  base: string;
  token: string;
  projectId: string;
  ref: CredentialRef;
  command: string;
}

export interface ProjectApiRefusal {
  ok: false;
  status: number;
  code: string;
  message: string;
  held: boolean;
  body: unknown;
  retryAfterSeconds?: number;
}

export type ProjectApiRead<T> = { ok: true; json: T } | ProjectApiRefusal;

export type ProjectApiOpen =
  | { ok: true; api: ProjectApi }
  | {
      ok: false;
      reason: "no-login" | "login-expired" | "other-project" | "bad-api" | "refused" | "unreachable" | "held";
      message: string;
      project?: string;
      body?: unknown;
      expired?: ExpiredLogin;
      renewal?: DeviceRenewal | null;
    };

export function loginMissing(open: Extract<ProjectApiOpen, { ok: false }>): boolean {
  return open.reason === "no-login" || open.reason === "login-expired";
}

const projectIds = new Map<string, string>();
const PROJECT_ID_CACHE_LIMIT = 512;

function projectIdCacheKey(base: string, token: string, ref: CredentialRef | null): string {
  const named = ref ? `${ref.workspace}/${ref.project}`.toLowerCase() : "";

  return createHash("sha256").update(`${base}\n${token}\n${named}`).digest("hex");
}

function rememberProjectId(key: string, projectId: string): void {
  projectIds.delete(key);
  projectIds.set(key, projectId);

  for (const oldest of projectIds.keys()) {
    if (projectIds.size <= PROJECT_ID_CACHE_LIMIT) break;

    projectIds.delete(oldest);
  }
}

/* @invariant A WHOAMI ANSWER THE HOST ALREADY HOLDS IS NOT ASKED AGAIN.
 * A host that checked a token at whoami with no project header, and was told
 * the project that token speaks for by workspace, slug and prj_ id, hands
 * that id over for exactly that project: a read named for the same project
 * resolves to the same project, so its whoami cannot answer another id. Any
 * other project the token covers is not touched and is asked as before, and
 * an answer that does not name all three is never kept.
 */
export function rememberWhoamiProject(args: { api: string; token: string; answer: unknown }): boolean {
  const body = args.answer && typeof args.answer === "object" ? (args.answer as Record<string, unknown>) : {};
  const projectId = String(body.projectId ?? "").trim();
  const workspace = String(body.workspaceSlug ?? "").trim();
  const project = String(body.projectSlug ?? "").trim();
  const token = String(args.token ?? "").trim();
  const check = safeApiBase(resolveApiBase(args.api), args.api);

  if (!token || !workspace || !project || !projectId.startsWith("prj_") || !check.ok) return false;

  rememberProjectId(projectIdCacheKey(dropTrailing(check.base, "/"), token, { workspace, project }), projectId);

  return true;
}

function sameRef(a: CredentialRef, b: CredentialRef): boolean {
  return (
    a.workspace.toLowerCase() === b.workspace.toLowerCase() &&
    a.project.toLowerCase() === b.project.toLowerCase()
  );
}

async function getJson(
  url: string,
  token: string,
  command: string,
  send?: { method: string; body: unknown },
  ref?: CredentialRef | null,
): Promise<{ res: Response | null; body: unknown; error?: string }> {
  const sent = await platformFetch(
    url,
    {
      ...(send ? { method: send.method, body: JSON.stringify(send.body) } : {}),
      headers: {
        ...bearerHeaders(token, ref),
        accept: "application/json",
        ...(send ? { "content-type": "application/json" } : {}),
        ...kernelHook("identityHeaders")(command),
      },
    },
    { kind: send ? "dispatch" : "read" },
  );

  if (!sent.ok) return { res: null, body: null, error: sent.unreached.message };

  const res = sent.res;
  let body: unknown = null;

  try {
    body = JSON.parse(await res.text());
  } catch {
    body = null;
  }

  return { res, body };
}

type ProjectIdRead = { ok: true; projectId: string } | Extract<ProjectApiOpen, { ok: false }>;

const PROCESS_CALLER = {};
const projectIdReads = new WeakMap<object, Map<string, Promise<ProjectIdRead>>>();

/* @invariant ONE WHOAMI IS IN FLIGHT PER LOGIN PER CALLER. A tool that opens
 * the project API from several parallel reads asks whoami once and every
 * opener waits on that answer. The wait is kept under the request credential
 * that started it and keyed by server, token and project, so no caller ever
 * waits on another credential's answer, and it is dropped the moment it
 * settles, so only a project id is ever remembered and a failed read is asked
 * again by the next opener.
 */
function sharedProjectIdRead(key: string, read: () => Promise<ProjectIdRead>): Promise<ProjectIdRead> {
  const caller = requestCredential() ?? PROCESS_CALLER;
  const reads = projectIdReads.get(caller) ?? new Map<string, Promise<ProjectIdRead>>();
  projectIdReads.set(caller, reads);

  const running = reads.get(key);
  if (running) return running;

  const started = read().finally(() => reads.delete(key));
  reads.set(key, started);

  return started;
}

async function readProjectId(args: {
  base: string;
  cacheKey: string;
  command: string;
  credential: ReturnType<typeof resolveCredential>;
}): Promise<ProjectIdRead> {
  const { base, credential } = args;
  const url = `${base}/api/cli/whoami`;
  const { res, body, error } = await getJson(url, credential.token, args.command, undefined, credential.ref);

  if (!res) return { ok: false, reason: "unreachable", message: error ?? `could not reach ${platformHost(url)}` };

  if (sawPlatformHold(res, body)) {
    return { ok: false, reason: "held", message: readPlatformMessage(body), body };
  }

  if (res.status === 401) {
    return {
      ok: false,
      reason: "refused",
      message: `${base} refused this login: it is expired, revoked, or minted on another server. Run extension_auth_login (action: login) again.`,
    };
  }

  const projectId = String((body as { projectId?: unknown } | null)?.projectId ?? "").trim();

  if (!res.ok || !projectId.startsWith("prj_")) {
    return {
      ok: false,
      reason: "unreachable",
      message: `${platformHost(url)} answered ${res.status} without a project id, so the project's platform records cannot be addressed.`,
    };
  }

  rememberProjectId(args.cacheKey, projectId);

  if (credential.source === "stored" && credential.ref) {
    followRenamedProject({ ref: credential.ref, api: base, projectId, answer: body });
  }

  return { ok: true, projectId };
}

/* @invariant THE PROJECT ID COMES FROM THE SERVER THE TOKEN SPEAKS FOR. The
 * machine routes are keyed by prj_ id, which no stored login records, so it is
 * read from whoami on the same server with the same token: that is the one id
 * this token is already allowed to address, and an expected project that is not
 * the token's own is refused here instead of answering for the wrong project.
 */
export async function openProjectApi(args: {
  command: string;
  project?: string;
  api?: string;
  expect?: CredentialRef;
  renew?: boolean;
}): Promise<ProjectApiOpen> {
  const credential = resolveCredential({ project: args.project, api: args.api });

  if (!credential.token && credential.expired) {
    return {
      ok: false,
      reason: "login-expired",
      message: expiredLoginDetail(credential.expired),
      expired: credential.expired,
      renewal: args.renew ? await startLoginRenewal(credential.expired, args.api) : null,
    };
  }

  if (!credential.token) {
    return {
      ok: false,
      reason: "no-login",
      ...(args.project ? { project: args.project } : {}),
      message: args.project
        ? noStoredLoginHint(args.project)
        : credential.note ?? "No login for this server. Run extension_auth_login (action: login), or set EXTENSION_DEV_TOKEN.",
    };
  }

  if (args.expect && (!credential.ref || !sameRef(credential.ref, args.expect))) {
    return {
      ok: false,
      reason: "other-project",
      message: `The login this call would use belongs to ${
        credential.ref ? `${credential.ref.workspace}/${credential.ref.project}` : "an unknown project"
      }, not ${args.expect.workspace}/${args.expect.project}, so the platform was not asked.`,
    };
  }

  const apiCheck = safeApiBase(resolveApiBase(args.api), args.api);
  if (!apiCheck.ok) return { ok: false, reason: "bad-api", message: apiCheck.message };

  const base = dropTrailing(apiCheck.base, "/");
  const cacheKey = projectIdCacheKey(base, credential.token, credential.ref);
  let projectId = projectIds.get(cacheKey) ?? "";

  if (!projectId) {
    const read = await sharedProjectIdRead(cacheKey, () => readProjectId({ base, cacheKey, command: args.command, credential }));
    if (!read.ok) return read;

    projectId = read.projectId;
  }

  return {
    ok: true,
    api: {
      base,
      token: credential.token,
      projectId,
      ref: credential.ref ?? { workspace: "", project: "" },
      command: args.command,
    },
  };
}

/* @invariant WHOAMI IS WHERE A RENAME IS NOTICED. The platform resolves the
 * login by the project id the token was minted for and answers the project's
 * current slugs, so a stored login whose key names a slug the project left is
 * rewritten under the slug the platform answers, in the same workspace, and
 * the answer this call produces says so once. A login that only lacked its
 * project id gets it recorded.
 */
function followRenamedProject(args: {
  ref: CredentialRef;
  api?: string;
  projectId: string;
  answer: unknown;
}): void {
  const body = (args.answer ?? {}) as { workspaceSlug?: unknown; projectSlug?: unknown };
  const workspace = String(body.workspaceSlug ?? "").trim().toLowerCase();
  const project = String(body.projectSlug ?? "").trim().toLowerCase();

  if (!workspace || !project || workspace !== args.ref.workspace.toLowerCase()) return;

  try {
    if (project === args.ref.project.toLowerCase()) {
      rememberLoginProjectId({
        workspaceSlug: args.ref.workspace,
        projectSlug: args.ref.project,
        api: args.api,
        projectId: args.projectId,
      });

      return;
    }

    const moved = moveLogin({
      workspaceSlug: args.ref.workspace,
      fromProjectSlug: args.ref.project,
      toProjectSlug: project,
      api: args.api,
      projectId: args.projectId,
    });

    if (moved) deferWarning(loginMoveSentence(moved.from, moved.to));
  } catch (error) {
    void error;
  }
}

export const PROJECT_MOVED_CODE = "PROJECT_MOVED";

function projectMovedHint(
  read: ProjectApiRefusal,
  context: { workspace?: string; project?: string; api?: string } | undefined,
): { hint: string; move: ProjectMove | null } | null {
  const body = (read.body ?? {}) as { workspaceSlug?: unknown; projectSlug?: unknown };
  const workspace = String(body.workspaceSlug ?? "").trim().toLowerCase();
  const project = String(body.projectSlug ?? "").trim().toLowerCase();
  if (!workspace || !project) return null;

  const move = readProjectMove(read.body, context?.project);
  if (!move) return { hint: `The project is now ${workspace}/${project}; pass project: '${workspace}/${project}' from now on.`, move: null };

  const [fromWorkspace = "", fromProject = ""] = move.from.split("/");

  try {
    moveLogin({
      workspaceSlug: fromWorkspace,
      fromProjectSlug: fromProject,
      toProjectSlug: project,
      api: resolveApiBase(context?.api),
      projectId: move.projectId,
    });
  } catch {
    return { hint: loginMoveSentence(move.from, move.to), move };
  }

  return { hint: loginMoveSentence(move.from, move.to), move };
}

function projectNotFoundHint(context: { workspace?: string; project?: string } | undefined): string {
  const workspace = context?.workspace || String(context?.project ?? "").split("/")[0] || "<workspace>";

  return `A project that answers PROJECT_NOT_FOUND to its own login was most likely renamed in the console, which moved its slug; this platform cannot say where. List the workspace with extension_workspace_read (action: "projects", workspace: "${workspace}") through another login of that workspace to find the new slug, then log in to it with extension_auth_login (action: "login", project: "${workspace}/<new-slug>").`;
}

function retryAfterOf(res: Response, body: unknown): number | undefined {
  const said = Number((body as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds);
  if (Number.isFinite(said) && said > 0) return Math.ceil(said);

  const header = Number(String(res.headers?.get?.("retry-after") ?? "").trim());

  return Number.isFinite(header) && header > 0 ? Math.ceil(header) : undefined;
}

export async function platformApiGet<T = unknown>(
  api: Pick<ProjectApi, "base" | "token" | "command"> & { ref?: CredentialRef | null },
  path: string,
  query?: Record<string, string | number | undefined>,
  send?: { method: "POST" | "PUT" | "PATCH" | "DELETE"; body: unknown },
): Promise<ProjectApiRead<T>> {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }

  const qs = search.toString();
  const url = `${api.base}${path}${qs ? `?${qs}` : ""}`;

  if (send && askOnlyBlocks(send.method, send.body, path)) {
    return { ok: false, status: 0, code: ASK_ONLY_CODE, message: `A call that only asks for approvals never writes, so the ${send.method} to ${platformHost(url)} was not sent. Nothing was executed.`, held: false, body: null };
  }

  const { res, body, error } = await getJson(url, api.token, api.command, send, api.ref);

  if (!res) {
    return { ok: false, status: 0, code: "", message: error ?? `could not reach ${platformHost(url)}`, held: false, body: null };
  }

  if (res.ok && body !== null) return { ok: true, json: body as T };

  const held = sawPlatformHold(res, body);
  const message = readPlatformMessage(body);
  const retryAfterSeconds = retryAfterOf(res, body);

  return {
    ok: false,
    status: res.status,
    code: readPlatformCode(body),
    message: `${platformHost(url)} answered ${res.status}${message ? `: ${message}` : res.ok ? " without a JSON body" : ""}`,
    held,
    body,
    ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
  };
}

export async function projectApiGet<T = unknown>(
  api: ProjectApi,
  route: string,
  query?: Record<string, string | number | undefined>,
): Promise<ProjectApiRead<T>> {
  return platformApiGet<T>(api, `/api/projects/${encodeURIComponent(api.projectId)}/${route}`, query);
}

export async function projectApiSend<T = unknown>(
  api: ProjectApi,
  method: "POST" | "PUT" | "PATCH",
  route: string,
  body: unknown,
): Promise<ProjectApiRead<T>> {
  return platformApiGet<T>(api, `/api/projects/${encodeURIComponent(api.projectId)}/${route}`, undefined, { method, body });
}

export function projectApiOpenFailure(
  command: string,
  open: Extract<ProjectApiOpen, { ok: false }>,
  options: { api?: string; name: string; value?: Record<string, unknown> },
): string {
  if (open.reason === "held") {
    return platformHoldEnvelope({
      command,
      name: `${options.name}Held`,
      body: open.body,
      api: options.api,
      value: options.value,
    });
  }

  if (open.reason === "login-expired" && open.expired) {
    return loginExpiredRefusal({
      command,
      expired: open.expired,
      trackUrl: expiredLoginPage(open.expired, options.api),
      extra: options.value,
      device: open.renewal ?? null,
      pageWord: "project page",
      api: options.api,
    });
  }

  const auth = open.reason === "no-login" || open.reason === "refused" || open.reason === "other-project";
  const code: ErrorCode = auth ? "E_AUTH_REQUIRED" : open.reason === "bad-api" ? "E_BAD_HOST_URL" : "E_NETWORK";

  return (auth ? composedRefusal : envelope)({
    ok: false,
    command,
    status: auth ? "auth-required" : "unavailable",
    value: options.value ?? {},
    error: { code, name: `${options.name}AuthError`, message: open.message },
    ...(open.reason === "no-login" && open.project ? { hint: loginStep(open.project, options.api) } : {}),
  });
}

export function projectApiReadFailure(
  command: string,
  read: ProjectApiRefusal,
  options: {
    api?: string;
    name: string;
    value?: Record<string, unknown>;
    notFound?: string;
    context?: { workspace?: string; project?: string; storePage?: string };
  },
): string {
  if (read.held) {
    return platformHoldEnvelope({
      command,
      name: `${options.name}Held`,
      body: read.body,
      api: options.api,
      value: options.value,
    });
  }

  if (read.code === PROJECT_MOVED_CODE) {
    const moved = projectMovedHint(read, { ...options.context, api: options.api });

    if (moved) {
      return envelope({
        ok: false,
        command,
        status: PROJECT_MOVED_STATUS,
        value: { ...(options.value ?? {}), ...(moved.move ? { moved: moved.move } : {}) },
        error: {
          code: "E_PLATFORM",
          name: `${options.name}ProjectMoved`,
          platformCode: read.code,
          message: read.message,
        },
        hint: moved.hint,
      });
    }
  }

  const known = tokenRefusal(read.code, options.context);

  if (known) {
    return composedRefusal({
      ok: false,
      command,
      status: known.status,
      value: options.value ?? {},
      error: {
        code: known.code,
        name: known.name,
        platformCode: read.code,
        message: `The platform refused this login with ${read.code}${read.status ? ` (HTTP ${read.status})` : ""}.`,
      },
      hint: known.hint,
    });
  }

  const ownerOnly = read.code === OWNER_REQUIRED_CODE;
  const auth = read.status === 401 || (read.status === 403 && !ownerOnly);
  const notFound = read.status === 404;
  const code: ErrorCode = auth
    ? "E_AUTH_DENIED"
    : ownerOnly
      ? "E_AUTH_DENIED"
      : notFound
        ? options.notFound === "build"
          ? "E_BUILD_NOT_FOUND"
          : "E_PLATFORM"
        : read.status === 0
          ? "E_NETWORK"
          : "E_PLATFORM";

  return envelope({
    ok: false,
    command,
    status: ownerOnly ? "needs-owner" : auth ? "refused" : notFound ? "not-found" : "unavailable",
    value: options.value ?? {},
    error: {
      code,
      name: `${options.name}${ownerOnly ? "OwnerRequired" : notFound ? "NotFound" : "Error"}`,
      ...(read.code ? { platformCode: read.code } : {}),
      message: ownerOnly
        ? `${read.message}. This read needs a token minted by a workspace owner.`
        : read.message,
    },
    ...(notFound && read.code === "PROJECT_NOT_FOUND"
      ? { hint: projectNotFoundHint(options.context) }
      : {}),
  });
}
