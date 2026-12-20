// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  requestDeviceCode,
  pollDeviceGrant,
  pollDeviceToken,
  type DeviceGrantPollResult,
  type DevicePollResult,
} from "../lib/device-flow";
import {
  fetchLoginConfig,
  persistBatchTokenResponse,
  persistWorkspaceTokenResponse,
  resolveApiBase,
  safeApiBase,
} from "../lib/login-flow";
import { envelope, type ErrorCode } from "../lib/envelope";
import {
  codeExpiresAt,
  codeExpiryFromStart,
  deviceWait,
  expiredSentence,
  firstCallWaitWarning,
  forgetCodeExpiry,
  localMoment,
  rememberCodeExpiry,
  resumeWaitSentence,
  waitRanOutSentence,
  waitValue,
  type DeviceWait,
} from "../lib/device-wait";
import {
  BATCH_UNSUPPORTED_MESSAGE,
  WILDCARD_UNSUPPORTED_MESSAGE,
  WORKSPACE_WILDCARD,
  parseProjectBatch,
  parseWorkspaceSlug,
} from "../lib/project-batch";
import { givenValue } from "../lib/given-value";
import { consoleBase } from "../lib/registry";
import {
  isMemberLogin,
  isProjectRef,
  liveAt,
  memberLabel,
  memberProjects,
  readCredentials,
  workspaceOfBareProject,
  type StoredCredentials,
} from "../lib/credentials";
import { followProjectMove, followSentence, readProjectMove } from "../lib/project-move";
import { DEFAULT_LOGIN_LIFETIME, deviceLifetimeFor, type LoginLifetime } from "../lib/login-lifetime";
import { forgetPendingLogin, pendingLogin, rememberPendingLogin } from "../lib/pending-logins";
import { redeemedLogins, rememberRedeemedCode } from "../lib/redeemed-codes";
import { projectPresence, sameSlugElsewhere } from "./auth-local";

import type { ProjectPresence } from "../lib/project-on-server";

const FIRST_CALL_BUDGET_MS = 8_000;
const RESUME_BUDGET_MS = 22_000;

const DEAD_CODE_HINT =
  'This is the device code, not a stored login. extension_auth_read (action: "status") lists the logins this machine holds; start a new login only for a project it does not list.';

const LIFETIME_WORDS: Record<LoginLifetime, string> = { hour: "1 hour", day: "1 day", week: "7 days" };

function pendingTtlNote(lifetime?: LoginLifetime): string {
  return lifetime
    ? `This login was asked to last ${LIFETIME_WORDS[lifetime]} and the approval page states it; the answer that completes the login names the moment it ends in value.expiresAt. lifetime takes "hour" for one task, "day" or "week".`
    : "Once authorized, the login lasts what the approval page states, 7 days at most; the answer that completes it names the moment it ends.";
}

function endsSentence(expiresAt: string | null | undefined): string {
  return expiresAt ? `ends ${localMoment(expiresAt)}` : "ends within 7 days";
}

function fail(
  name: string,
  message: string,
  status: string,
  code: ErrorCode,
  extra?: { hint?: string; value?: Record<string, unknown>; warnings?: string[] },
): string {
  return envelope({
    ok: false,
    command: "extension_auth",
    status,
    error: { code, name, message },
    ...(extra?.value ? { value: extra.value } : {}),
    ...(extra?.hint ? { hint: extra.hint } : {}),
    ...(extra?.warnings?.length ? { warnings: extra.warnings } : {}),
  });
}

function success(creds: {
  workspaceSlug: string;
  projectSlug: string;
  expiresAt: number;
  api?: string;
}): string {
  const expiresAt = creds.expiresAt
    ? new Date(creds.expiresAt * 1000).toISOString()
    : null;

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "logged-in",
    value: {
      workspaceSlug: creds.workspaceSlug,
      projectSlug: creds.projectSlug,
      expiresAt,
    },
    hint: `Logged in to ${creds.workspaceSlug}/${creds.projectSlug}. ${
      givenValue(process.env.EXTENSION_DEV_TOKEN)
        ? `EXTENSION_DEV_TOKEN is set, so an unnamed extension_publish still sends it; pass project: "${creds.workspaceSlug}/${creds.projectSlug}" to use this stored login.`
        : "extension_publish can now use the stored token."
    } The login ${endsSentence(expiresAt)} and stops working by itself then.`,
  });
}

function loginRef(creds: StoredCredentials): string {
  return isMemberLogin(creds) ? memberLabel(creds) : `${creds.workspaceSlug}/${creds.projectSlug}`.toLowerCase();
}

function isoOf(seconds: number | undefined): string | null {
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

function replayedLogin(
  replay: { at: string; logins: StoredCredentials[] },
  value: Record<string, unknown>,
): string {
  const logins = replay.logins.map((creds) => ({
    project: loginRef(creds),
    workspaceSlug: creds.workspaceSlug,
    ...(isMemberLogin(creds)
      ? { kind: "member", projects: memberProjects(creds).map((project) => `${creds.workspaceSlug}/${project}`) }
      : { projectSlug: creds.projectSlug }),
    expiresAt: isoOf(creds.expiresAt),
  }));

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "logged-in",
    value: { ...value, logins, codeAlreadyUsed: true },
    hint: `This deviceCode already completed its login ${localMoment(replay.at)}, and the login it stored is still on this machine: ${logins.map((login) => login.project).join(", ")}. Nothing needs approving and no new login is needed; carry on with the task. The login ${endsSentence(logins[0]?.expiresAt)}.`,
  });
}

/* @invariant A LOGIN ASKED FOR A PROJECT A LIVE STORED LOGIN ALREADY
 * COVERS MINTS NO DEVICE CODE (ledger 1793). The live login, its own or the
 * member login of its workspace, is named with its expiry, and the person
 * is not asked to approve anything. Replacing it is a logout of that login
 * first; a call that carries a deviceCode still resumes as before.
 */
function coveringLogin(project: string, apiBase: string): StoredCredentials | null {
  const creds = readCredentials({ project, api: apiBase });
  const ref = project.toLowerCase();

  if (!creds?.token || !liveAt(creds) || creds.movedTo) return null;

  return `${creds.workspaceSlug}/${creds.projectSlug}`.toLowerCase() === ref ? creds : null;
}

function alreadyLoggedIn(project: string, creds: StoredCredentials): string {
  const ref = loginRef(creds);
  const expiresAt = isoOf(creds.expiresAt);
  const via = isMemberLogin(creds) ? `the member login ${ref}, which reads every project it lists` : `its own login ${ref}`;

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "already-logged-in",
    value: { workspaceSlug: creds.workspaceSlug, projectSlug: creds.projectSlug, login: ref, ...(isMemberLogin(creds) ? { kind: "member" } : {}), expiresAt },
    hint: `${project} is already covered by ${via}, live on this machine; it ${endsSentence(expiresAt)}. No code was minted and nothing needs approving; carry on with the task. To replace it, run extension_auth_login {action: "logout", project: "${ref}"} first, then log in again.`,
  });
}

function redeemedSuccess(
  apiBase: string,
  deviceCode: string,
  scope: string,
  creds: { workspaceSlug: string; projectSlug: string; expiresAt: number },
): string {
  rememberRedeemedCode(apiBase, deviceCode, { scope, refs: [`${creds.workspaceSlug}/${creds.projectSlug}`] });

  return success(creds);
}

function pending(
  start: {
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    verificationUriComplete?: string;
    expiresAt: string;
    waitSeconds: unknown;
    lifetime?: LoginLifetime;
  },
  presence: { warning: string | null; value: Record<string, unknown> | null } = { warning: null, value: null },
  resumed?: DeviceWait,
): string {
  const complete = String(start.verificationUriComplete || "").trim();
  const hasCompleteLink =
    complete.length > 0 && complete !== start.verificationUri;
  const resume = resumeWaitSentence("extension_auth_login (action: login)", start.expiresAt, " and the same project");
  const open = hasCompleteLink
    ? "Open value.verificationUriComplete and approve (value.userCode is pre-filled; a page that asks for it is value.verificationUri)."
    : "Open value.verificationUri and enter value.userCode.";
  const same = "This is the code this machine already asked for, so a link already shown stays the one to approve.";
  const message = !resumed
    ? `${open} ${resume}`
    : resumed.waiting
      ? `${same} ${waitRanOutSentence({ tool: "extension_auth_login (action: login)", wait: resumed, expiresAt: start.expiresAt, extra: " and the same project" })}`
      : `${same} The owner has not approved it yet. ${open} ${resume}`;
  const asked = resumed ?? deviceWait({ waitSeconds: start.waitSeconds, fallbackMs: 0 });

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "authorization-pending",
    value: {
      userCode: start.userCode,
      verificationUri: start.verificationUri,
      ...(hasCompleteLink ? { verificationUriComplete: complete } : {}),
      deviceCode: start.deviceCode,
      ...waitValue(asked, start.expiresAt),
      legacyStatus: "authorization_pending",
      ...(presence.value ? { projectCheck: presence.value } : {}),
    },
    hint: message,
    warnings: [
      ...(presence.warning ? [presence.warning] : []),
      ...(asked.waiting && !resumed ? [firstCallWaitWarning("extension_auth_login (action: login)", asked.bound)] : []),
      pendingTtlNote(start.lifetime),
    ],
  });
}

function resumePending(deviceCode: string, verificationUri: string, wait: DeviceWait, expiresAt: string | null): string {
  const message = wait.waiting
    ? `${waitRanOutSentence({ tool: "extension_auth_login (action: login)", wait, expiresAt, extra: " and the same project" })} The link and code from the first answer are still the ones to approve at value.verificationUri.`
    : `Still waiting for authorization. The one-click link and code from the previous response are still valid: open that link (or enter the code at value.verificationUri). ${resumeWaitSentence("extension_auth_login (action: login)", expiresAt, " and the same project")}`;

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "authorization-pending",
    value: {
      verificationUri,
      deviceCode,
      ...waitValue(wait, expiresAt),
      legacyStatus: "authorization_pending",
    },
    hint: message,
    warnings: [pendingTtlNote()],
  });
}

const MISSING_PROJECT_CODES = new Set(["PROJECT_NOT_FOUND", "WORKSPACE_NOT_FOUND"]);

function movedProjectRefusal(
  poll: Extract<DevicePollResult, { ok: false }>,
  ctx: { apiBase: string; project: string },
): string | null {
  if (String(poll.code || "") !== "PROJECT_MOVED") return null;

  const body = poll.body ?? {};
  const workspace = String(body.workspaceSlug ?? "").trim().toLowerCase();
  const project = String(body.projectSlug ?? "").trim().toLowerCase();
  if (!workspace || !project) return null;

  const now = `${workspace}/${project}`;
  const move = readProjectMove(body, ctx.project);
  const followed = move ? followProjectMove({ apiBase: ctx.apiBase, move }) : [];

  return fail(
    "LoginProjectMoved",
    poll.message || `The project ${ctx.project} is now ${now}, so this device authorization was closed.`,
    "project-moved",
    "E_AUTH_FAILED",
    {
      value: {
        project: ctx.project,
        api: ctx.apiBase,
        platformCode: "PROJECT_MOVED",
        projectId: String(body.projectId ?? "") || null,
        movedTo: now,
      },
      hint: `The project ${ctx.project} is now ${now}; every login already minted for it keeps working. Run extension_auth_login (action: "login", project: "${now}") and pass project: '${now}' from now on.`,
      ...(followed.length && move ? { warnings: [followSentence(move)] } : {}),
    },
  );
}

function elsewhereSentence(project: string, servers: string[]): string {
  return servers.length
    ? ` This machine holds a login for ${project} on ${servers.join(", ")}; if the project lives only there, call again with api: '${servers[0]}'.`
    : "";
}

function missingProjectRefusal(
  poll: Extract<DevicePollResult, { ok: false }>,
  ctx: { apiBase: string; project: string },
): string | null {
  const code = String(poll.code || "");
  if (!MISSING_PROJECT_CODES.has(code)) return null;

  const atApproval = poll.reason === "denied" || poll.body?.refusedAt === "approval";
  const elsewhere = sameSlugElsewhere(ctx.apiBase, ctx.project);
  const message =
    poll.message || `${ctx.project} does not exist on ${ctx.apiBase}, so this device authorization was closed.`;

  return fail(
    atApproval ? "LoginApprovalRefused" : "LoginProjectNotFound",
    message,
    atApproval ? "approval-refused" : "project-not-found",
    atApproval ? "E_AUTH_DENIED" : "E_AUTH_FAILED",
    {
      value: {
        project: ctx.project,
        api: ctx.apiBase,
        platformCode: code,
        reason: "project-not-found",
        loginsForThisSlugElsewhere: elsewhere,
      },
      hint: `${ctx.project} does not exist on ${ctx.apiBase}, the server this call targets, so no login can be approved for it there.${elsewhereSentence(ctx.project, elsewhere)} To create it on ${ctx.apiBase}, run extension_project_create with project: '${ctx.project}' and api: '${ctx.apiBase}', then log in again.`,
    },
  );
}

function pollRefusal(
  poll: Extract<DevicePollResult, { ok: false }>,
  ctx: { apiBase: string; project: string },
): string | null {
  const moved = movedProjectRefusal(poll, ctx);
  if (moved) return moved;

  const missing = missingProjectRefusal(poll, ctx);
  if (missing) return missing;

  if (poll.reason === "expired") {
    return fail(
      "LoginExpired",
      expiredSentence("extension_auth_login (action: login)", "The device code expired, and an approval given after that is dropped.", " and the same project"),
      "login-expired",
      "E_AUTH_EXPIRED",
      { hint: DEAD_CODE_HINT },
    );
  }

  if (poll.reason === "denied") {
    return fail(
      "LoginDenied",
      poll.message
        ? `Authorization was refused at ${ctx.apiBase}/device: ${poll.message}`
        : "Authorization was denied at extension.dev/device.",
      "login-denied",
      "E_AUTH_DENIED",
      poll.code ? { value: { platformCode: poll.code } } : undefined,
    );
  }

  if (poll.reason === "error") {
    return fail(
      "LoginError",
      poll.message || "Device login failed.",
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  return null;
}

function presenceWarning(presence: ProjectPresence, ctx: { apiBase: string; project: string }): {
  warning: string | null;
  value: Record<string, unknown> | null;
} {
  if (presence !== "not-public") return { warning: null, value: null };

  const elsewhere = sameSlugElsewhere(ctx.apiBase, ctx.project);

  return {
    value: { api: ctx.apiBase, publicProject: false, loginsForThisSlugElsewhere: elsewhere },
    warning: `${ctx.project} is not a public project on ${ctx.apiBase}, and the platform does not say whether a private project exists before someone approves (ruling 2026-08-02), so this code may be for a project that is not there.${elsewhereSentence(ctx.project, elsewhere)} If the approval page says the project does not exist, press "Cancel this request" there and call again with this deviceCode: the answer will name the refusal. To create the project on ${ctx.apiBase}, run extension_project_create with api: '${ctx.apiBase}'.`,
  };
}

export async function loginToProject(args: {
  project: string;
  deviceCode?: string;
  waitSeconds?: unknown;
  lifetime?: LoginLifetime;
  api?: string;
}): Promise<string> {
  const project = String(args.project || "").trim();

  if (!isProjectRef(project)) {
    const bare = project && !project.includes("/") ? workspaceOfBareProject(project, args.api) : null;
    const picks = bare?.candidates.length ? ` This machine has logins in ${bare.candidates.join(", ")}: pass project as "${bare.candidates[0]}/${project}" or the workspace you mean.` : "";

    return fail(
      "BadRequest",
      `project must be in the form '<workspace>/<project>'.${picks} The slug pair is the console address bar: an existing project's page is console.extension.dev/<workspace>/<project>. If the project does not exist yet, create it at www.extension.dev/new, then log in with the slugs the console shows.`,
      "bad-request",
      "E_BAD_REQUEST",
    );
  }

  const apiCheck = safeApiBase(resolveApiBase(args.api), args.api);

  if (!apiCheck.ok) {
    return fail(
      "LoginConfigError",
      apiCheck.message,
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  const apiBase = apiCheck.base;
  const scope = `project:${project.toLowerCase()}`;
  const replay = args.deviceCode ? redeemedLogins(apiBase, args.deviceCode, scope) : null;

  if (replay?.logins[0]) {
    const [creds] = replay.logins;

    return replayedLogin(replay, { workspaceSlug: creds.workspaceSlug, projectSlug: creds.projectSlug, expiresAt: isoOf(creds.expiresAt) });
  }

  const covering = args.deviceCode ? null : coveringLogin(project, apiBase);

  if (covering) return alreadyLoggedIn(project, covering);

  let config;

  try {
    config = await fetchLoginConfig(apiBase);
  } catch (err: any) {
    return fail(
      "LoginConfigError",
      err?.message || "Could not load login config.",
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  if (args.deviceCode) {
    const deviceCode = String(args.deviceCode);
    const expiresAt = codeExpiresAt(deviceCode);
    const wait = deviceWait({ waitSeconds: args.waitSeconds, expiresAt, fallbackMs: RESUME_BUDGET_MS });
    const poll = await pollDeviceToken({
      apiBase,
      path: config.deviceTokenUrl,
      project,
      deviceCode,
      interval: 5,
      budgetMs: wait.budgetMs,
    });

    if (poll.ok || poll.reason !== "pending") {
      forgetCodeExpiry(deviceCode);
      forgetPendingLogin(apiBase, project, deviceCode);
    }

    if (poll.ok) return redeemedSuccess(apiBase, deviceCode, scope, poll.creds);

    const refused = pollRefusal(poll, { apiBase, project });
    if (refused) return refused;

    return resumePending(deviceCode, config.verificationUri, wait, expiresAt);
  }

  const lifetime = args.lifetime ?? DEFAULT_LOGIN_LIFETIME;
  const held = pendingLogin(apiBase, project, lifetime);

  if (held) {
    const wait = deviceWait({ waitSeconds: args.waitSeconds, expiresAt: held.expiresAt, fallbackMs: FIRST_CALL_BUDGET_MS });
    const poll = await pollDeviceToken({
      apiBase,
      path: config.deviceTokenUrl,
      project,
      deviceCode: held.deviceCode,
      interval: held.interval,
      budgetMs: wait.budgetMs,
    });

    if (poll.ok || poll.reason !== "pending") {
      forgetCodeExpiry(held.deviceCode);
      forgetPendingLogin(apiBase, project, held.deviceCode);
    }

    if (poll.ok) return redeemedSuccess(apiBase, held.deviceCode, scope, poll.creds);

    if (poll.reason === "pending") {
      return pending({ ...held, waitSeconds: args.waitSeconds }, undefined, wait);
    }

    const closed = movedProjectRefusal(poll, { apiBase, project }) ?? missingProjectRefusal(poll, { apiBase, project });
    if (closed) return closed;

    const refused = poll.reason === "expired" || poll.reason === "denied" ? null : pollRefusal(poll, { apiBase, project });
    if (refused) return refused;
  }

  const presence = await projectPresence(apiBase, project);
  let start;

  try {
    start = await requestDeviceCode({
      apiBase,
      path: config.deviceCodeUrl,
      project,
      lifetime: deviceLifetimeFor(args.lifetime),
    });
  } catch (err: any) {
    return fail(
      "LoginStartError",
      err?.message || "Could not start the device flow.",
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  const expiresAt = codeExpiryFromStart(start.expiresIn);
  rememberCodeExpiry(start.deviceCode, expiresAt);
  const poll = await pollDeviceToken({
    apiBase,
    path: config.deviceTokenUrl,
    project,
    deviceCode: start.deviceCode,
    interval: start.interval,
    budgetMs: FIRST_CALL_BUDGET_MS,
  });

  if (poll.ok || poll.reason !== "pending") forgetCodeExpiry(start.deviceCode);
  if (poll.ok) return redeemedSuccess(apiBase, start.deviceCode, scope, poll.creds);

  const refused = pollRefusal(poll, { apiBase, project });
  if (refused) return refused;

  const minted = {
    deviceCode: start.deviceCode,
    userCode: start.userCode,
    verificationUri: start.verificationUri,
    ...(start.verificationUriComplete ? { verificationUriComplete: start.verificationUriComplete } : {}),
    expiresAt,
    interval: start.interval,
    lifetime,
  };
  rememberPendingLogin(apiBase, project, minted);

  return pending({ ...minted, waitSeconds: args.waitSeconds }, presenceWarning(presence, { apiBase, project }));
}

const BATCH_FINAL_POLL_NOTE =
  "The platform records one token per project before it answers, so the call that completes a batch login can take up to a minute. Let it finish: the device code is spent the moment minting starts, and a call abandoned midway cannot be resumed.";

function batchPending(args: {
  deviceCode: string;
  projects: string[];
  verificationUri: string;
  userCode?: string;
  verificationUriComplete?: string;
  wait: DeviceWait;
  expiresAt: string | null;
  lifetime?: LoginLifetime;
}): string {
  const complete = String(args.verificationUriComplete || "").trim();
  const hasCompleteLink =
    complete.length > 0 && complete !== args.verificationUri;
  const again =
    "then call extension_auth_login (action: login) again with this deviceCode and the same projects";
  const hint = !args.userCode
    ? args.wait.waiting
      ? `${waitRanOutSentence({ tool: "extension_auth_login (action: login)", wait: args.wait, expiresAt: args.expiresAt, extra: " and the same projects" })} The link and code from the first answer are still the ones to approve at value.verificationUri.`
      : `Still waiting for authorization. The link and code from the previous response are still valid: approve at value.verificationUri, ${again}.`
    : hasCompleteLink
      ? `Open value.verificationUriComplete and approve (value.userCode is pre-filled; a page that asks for it is value.verificationUri). The page lists all ${args.projects.length} projects this one approval signs in to; ${again}.`
      : `Open value.verificationUri and enter value.userCode. The page lists all ${args.projects.length} projects this one approval signs in to; ${again}.`;

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "authorization-pending",
    value: {
      ...(args.userCode ? { userCode: args.userCode } : {}),
      verificationUri: args.verificationUri,
      ...(args.userCode && hasCompleteLink
        ? { verificationUriComplete: complete }
        : {}),
      deviceCode: args.deviceCode,
      projects: args.projects,
      ...waitValue(args.wait, args.expiresAt),
      legacyStatus: "authorization_pending",
    },
    hint,
    warnings: [pendingTtlNote(args.lifetime), BATCH_FINAL_POLL_NOTE],
  });
}

function batchRefusal(
  poll: Extract<DeviceGrantPollResult, { ok: false }>,
  projects: string[] | typeof WORKSPACE_WILDCARD,
  apiBase: string,
): string {
  if (poll.reason === "expired") {
    return fail(
      "LoginExpired",
      "The device code expired or was already spent. Run extension_auth_login (action: login) again with the same projects to restart.",
      "login-expired",
      "E_AUTH_EXPIRED",
      { hint: DEAD_CODE_HINT },
    );
  }

  const code = String(poll.code || "");

  if (code === "PROJECT_NOT_FOUND") {
    const missing = Array.isArray(poll.body?.missingProjects)
      ? (poll.body?.missingProjects as unknown[]).map(String)
      : [];

    return fail(
      "LoginProjectNotFound",
      poll.message ||
        "At least one listed project does not exist, so no token was minted for any of them.",
      "login-failed",
      "E_AUTH_FAILED",
      {
        value: { code, missingProjects: missing, projects },
        hint: `A batch login is all or nothing and covers only projects that already exist. ${
          missing.length && projects !== WORKSPACE_WILDCARD
            ? `Drop or fix ${missing.join(", ")} and run extension_auth_login (action: login) again with the rest`
            : "Check each name against the console and run extension_auth_login (action: login) again"
        }; create missing projects with extension_project_create (same api) or at ${consoleBase(apiBase)}.`,
      },
    );
  }

  if (code === "MEMBERSHIP_REVOKED") {
    return fail(
      "LoginMembershipRevoked",
      poll.message ||
        "The member who approved this login is no longer in the workspace, so no token was minted.",
      "login-failed",
      "E_AUTH_FAILED",
      { value: { code, projects } },
    );
  }

  if (poll.reason === "denied") {
    return fail(
      "LoginDenied",
      "Authorization was denied at extension.dev/device.",
      "login-denied",
      "E_AUTH_DENIED",
    );
  }

  return fail(
    "LoginError",
    poll.message || "Device login failed.",
    "login-failed",
    "E_AUTH_FAILED",
    {
      value: { ...(code ? { code } : {}), projects },
      hint: "No token from this batch was stored. Run extension_auth_login (action: login) again with the same projects; a batch that was refused or failed midway is closed on the platform and needs a fresh approval.",
    },
  );
}

export async function loginToProjects(args: {
  projects: unknown;
  deviceCode?: string;
  waitSeconds?: unknown;
  lifetime?: LoginLifetime;
  api?: string;
}): Promise<string> {
  const parsed = parseProjectBatch(args.projects);

  if (!parsed.ok) {
    return fail("BadRequest", parsed.message, "bad-request", "E_BAD_REQUEST");
  }

  const projects = parsed.batch.refs;

  const apiCheck = safeApiBase(resolveApiBase(args.api), args.api);

  if (!apiCheck.ok) {
    return fail(
      "LoginConfigError",
      apiCheck.message,
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  const apiBase = apiCheck.base;
  const scope = `projects:${[...projects].map((ref) => ref.toLowerCase()).sort().join(",")}`;
  const replay = args.deviceCode ? redeemedLogins(apiBase, args.deviceCode, scope) : null;

  if (replay) return replayedLogin(replay, { workspaceSlug: parsed.batch.workspace });

  let config;

  try {
    config = await fetchLoginConfig(apiBase);
  } catch (err: any) {
    return fail(
      "LoginConfigError",
      err?.message || "Could not load login config.",
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  if (!config.batch) {
    return fail(
      "LoginBatchUnsupported",
      BATCH_UNSUPPORTED_MESSAGE,
      "batch-unsupported",
      "E_PLATFORM",
      {
        value: { projects },
        hint: "Sign in to each project with its own extension_auth_login (action: login, project) call.",
      },
    );
  }

  if (projects.length > config.batch.loginProjectsPerApproval) {
    return fail(
      "BadRequest",
      `projects names ${projects.length} projects, and one approval signs in to at most ${config.batch.loginProjectsPerApproval} on this platform.`,
      "bad-request",
      "E_BAD_REQUEST",
      {
        hint: `Split the list into calls of ${config.batch.loginProjectsPerApproval} or fewer; each call is its own approval. No device code was spent.`,
      },
    );
  }

  let deviceCode = String(args.deviceCode || "").trim();
  let interval = 5;
  let expiresAt = deviceCode ? codeExpiresAt(deviceCode) : null;
  let wait = deviceWait({ waitSeconds: args.waitSeconds, expiresAt, fallbackMs: RESUME_BUDGET_MS });
  let budgetMs = wait.budgetMs;
  let start: Awaited<ReturnType<typeof requestDeviceCode>> | null = null;

  if (!deviceCode) {
    try {
      start = await requestDeviceCode({
        apiBase,
        path: config.deviceCodeUrl,
        projects,
        lifetime: deviceLifetimeFor(args.lifetime),
      });
    } catch (err: any) {
      return fail(
        "LoginStartError",
        err?.message || "Could not start the device flow.",
        "login-failed",
        "E_AUTH_FAILED",
        {
          hint: "No device code was issued. Sign in to each project with its own extension_auth_login (action: login, project) call, or fix what the platform refused and try the list again.",
        },
      );
    }

    deviceCode = start.deviceCode;
    interval = start.interval;
    expiresAt = codeExpiryFromStart(start.expiresIn);
    rememberCodeExpiry(deviceCode, expiresAt);
    wait = deviceWait({ waitSeconds: undefined, fallbackMs: FIRST_CALL_BUDGET_MS });
    budgetMs = wait.budgetMs;
  }

  const poll = await pollDeviceGrant({
    apiBase,
    path: config.deviceTokenUrl,
    projects,
    deviceCode,
    interval,
    budgetMs,
  });

  if (poll.ok || poll.reason !== "pending") forgetCodeExpiry(deviceCode);

  if (!poll.ok) {
    if (poll.reason === "pending") {
      return batchPending({
        deviceCode,
        projects,
        verificationUri: start?.verificationUri ?? config.verificationUri,
        userCode: start?.userCode,
        verificationUriComplete: start?.verificationUriComplete,
        wait,
        expiresAt,
        ...(start ? { lifetime: args.lifetime ?? DEFAULT_LOGIN_LIFETIME } : {}),
      });
    }

    return batchRefusal(poll, projects, apiBase);
  }

  let stored;

  try {
    stored = persistBatchTokenResponse({ apiBase, projects, data: poll.data });
  } catch (err: any) {
    return fail(
      "LoginError",
      err?.message ? String(err.message) : String(err),
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  const logins = stored.map((creds) => ({
    project: `${creds.workspaceSlug}/${creds.projectSlug}`,
    workspaceSlug: creds.workspaceSlug,
    projectSlug: creds.projectSlug,
    expiresAt: creds.expiresAt
      ? new Date(creds.expiresAt * 1000).toISOString()
      : null,
  }));
  rememberRedeemedCode(apiBase, deviceCode, { scope, refs: logins.map((login) => login.project) });

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "logged-in",
    value: { workspaceSlug: parsed.batch.workspace, logins },
    hint: `Logged in to ${logins.length} project${logins.length === 1 ? "" : "s"} in ${parsed.batch.workspace}: ${logins.map((login) => login.projectSlug).join(", ")}. Each has its own stored token; token-scoped tools take \`project\` to pick one, and extension_auth_read (action: status) lists them. The default login was left as it was unless none existed. Every token ${endsSentence(logins[0]?.expiresAt)}, so one batch login renews them together.`,
  });
}

function workspacePending(args: {
  deviceCode: string;
  workspace: string;
  verificationUri: string;
  userCode?: string;
  verificationUriComplete?: string;
  wait: DeviceWait;
  expiresAt: string | null;
  lifetime?: LoginLifetime;
}): string {
  const complete = String(args.verificationUriComplete || "").trim();
  const hasCompleteLink =
    complete.length > 0 && complete !== args.verificationUri;
  const again = `then call extension_auth_login (action: "login", workspace: "${args.workspace}", projects: "*") again with this deviceCode`;
  const shown = `The page lists every project ${args.workspace} has right now, and approving signs in to each of them (at most 20)`;
  const hint = !args.userCode
    ? args.wait.waiting
      ? `${waitRanOutSentence({ tool: "extension_auth_login (action: login)", wait: args.wait, expiresAt: args.expiresAt, extra: `, workspace: "${args.workspace}" and projects: "*"` })} The link and code from the first answer are still the ones to approve at value.verificationUri.`
      : `Still waiting for authorization. The link and code from the previous response are still valid: approve at value.verificationUri, ${again}.`
    : hasCompleteLink
      ? `Open value.verificationUriComplete and approve (value.userCode is pre-filled; a page that asks for it is value.verificationUri). ${shown}; ${again}.`
      : `Open value.verificationUri and enter value.userCode. ${shown}; ${again}.`;

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "authorization-pending",
    value: {
      ...(args.userCode ? { userCode: args.userCode } : {}),
      verificationUri: args.verificationUri,
      ...(args.userCode && hasCompleteLink
        ? { verificationUriComplete: complete }
        : {}),
      deviceCode: args.deviceCode,
      workspace: args.workspace,
      projects: WORKSPACE_WILDCARD,
      ...waitValue(args.wait, args.expiresAt),
      legacyStatus: "authorization_pending",
    },
    hint,
    warnings: [pendingTtlNote(args.lifetime), BATCH_FINAL_POLL_NOTE],
  });
}

export async function loginToWorkspace(args: {
  workspace: unknown;
  deviceCode?: string;
  waitSeconds?: unknown;
  lifetime?: LoginLifetime;
  api?: string;
}): Promise<string> {
  const parsed = parseWorkspaceSlug(args.workspace);

  if (!parsed.ok) {
    return fail("BadRequest", parsed.message, "bad-request", "E_BAD_REQUEST");
  }

  const workspace = parsed.workspace;
  const apiCheck = safeApiBase(resolveApiBase(args.api), args.api);

  if (!apiCheck.ok) {
    return fail("LoginConfigError", apiCheck.message, "login-failed", "E_AUTH_FAILED");
  }

  const apiBase = apiCheck.base;
  const scope = `workspace:${workspace}`;
  const replay = args.deviceCode ? redeemedLogins(apiBase, args.deviceCode, scope) : null;

  if (replay) return replayedLogin(replay, { workspaceSlug: workspace, projects: WORKSPACE_WILDCARD });

  let config;

  try {
    config = await fetchLoginConfig(apiBase);
  } catch (err: any) {
    return fail(
      "LoginConfigError",
      err?.message || "Could not load login config.",
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  if (!config.batch?.workspaceWildcard) {
    return fail(
      "LoginWildcardUnsupported",
      WILDCARD_UNSUPPORTED_MESSAGE,
      "batch-unsupported",
      "E_PLATFORM",
      {
        value: { workspace, projects: WORKSPACE_WILDCARD },
        hint: config.batch
          ? `Name the projects instead: extension_auth_login (action: "login", projects: ["${workspace}/<project>", ...]), up to ${config.batch.loginProjectsPerApproval} per approval.`
          : "Sign in to each project with its own extension_auth_login (action: login, project) call.",
      },
    );
  }

  let deviceCode = String(args.deviceCode || "").trim();
  let interval = 5;
  let expiresAt = deviceCode ? codeExpiresAt(deviceCode) : null;
  let wait = deviceWait({ waitSeconds: args.waitSeconds, expiresAt, fallbackMs: RESUME_BUDGET_MS });
  let budgetMs = wait.budgetMs;
  let start: Awaited<ReturnType<typeof requestDeviceCode>> | null = null;

  if (!deviceCode) {
    try {
      start = await requestDeviceCode({
        apiBase,
        path: config.deviceCodeUrl,
        projects: WORKSPACE_WILDCARD,
        workspace,
        lifetime: deviceLifetimeFor(args.lifetime),
      });
    } catch (err: any) {
      return fail(
        "LoginStartError",
        err?.message || "Could not start the device flow.",
        "login-failed",
        "E_AUTH_FAILED",
        { hint: "No device code was issued. Fix what the platform refused and try again, or name the projects in a list." },
      );
    }

    deviceCode = start.deviceCode;
    interval = start.interval;
    expiresAt = codeExpiryFromStart(start.expiresIn);
    rememberCodeExpiry(deviceCode, expiresAt);
    wait = deviceWait({ waitSeconds: undefined, fallbackMs: FIRST_CALL_BUDGET_MS });
    budgetMs = wait.budgetMs;
  }

  const poll = await pollDeviceGrant({
    apiBase,
    path: config.deviceTokenUrl,
    projects: WORKSPACE_WILDCARD,
    workspace,
    deviceCode,
    interval,
    budgetMs,
  });

  if (poll.ok || poll.reason !== "pending") forgetCodeExpiry(deviceCode);

  if (!poll.ok) {
    if (poll.reason === "pending") {
      return workspacePending({
        deviceCode,
        workspace,
        verificationUri: start?.verificationUri ?? config.verificationUri,
        userCode: start?.userCode,
        verificationUriComplete: start?.verificationUriComplete,
        wait,
        expiresAt,
        ...(start ? { lifetime: args.lifetime ?? DEFAULT_LOGIN_LIFETIME } : {}),
      });
    }

    return batchRefusal(poll, WORKSPACE_WILDCARD, apiBase);
  }

  let stored;

  try {
    stored = persistWorkspaceTokenResponse({ apiBase, workspace, data: poll.data });
  } catch (err: any) {
    return fail(
      "LoginError",
      err?.message ? String(err.message) : String(err),
      "login-failed",
      "E_AUTH_FAILED",
    );
  }

  const member = stored.find((creds) => isMemberLogin(creds));

  if (member) {
    rememberRedeemedCode(apiBase, deviceCode, { scope, refs: [memberLabel(member)] });
    const projects = memberProjects(member);
    const expiresAt = member.expiresAt ? new Date(member.expiresAt * 1000).toISOString() : null;

    return envelope({
      ok: true,
      command: "extension_auth",
      status: "logged-in",
      value: {
        workspaceSlug: workspace,
        projects: WORKSPACE_WILDCARD,
        login: { kind: "member", project: memberLabel(member), projects: projects.map((project) => `${workspace}/${project}`), expiresAt },
        logins: [{ project: memberLabel(member), kind: "member", workspaceSlug: workspace, projects: projects.map((project) => `${workspace}/${project}`), expiresAt }],
      },
      hint: `Logged in to ${workspace} as a member: one stored login reads its ${projects.length} project${projects.length === 1 ? "" : "s"} (${projects.join(", ")}), each call naming the project it is for with \`project\` (or projectPath), and extension_workspace_read reads the workspace with it. A project created later is not covered: run this login again to add it. The login ${endsSentence(expiresAt)}.`,
      });
  }

  const logins = stored.map((creds) => ({
    project: `${creds.workspaceSlug}/${creds.projectSlug}`,
    workspaceSlug: creds.workspaceSlug,
    projectSlug: creds.projectSlug,
    expiresAt: creds.expiresAt
      ? new Date(creds.expiresAt * 1000).toISOString()
      : null,
  }));
  rememberRedeemedCode(apiBase, deviceCode, { scope, refs: logins.map((login) => login.project) });

  return envelope({
    ok: true,
    command: "extension_auth",
    status: "logged-in",
    value: { workspaceSlug: workspace, projects: WORKSPACE_WILDCARD, logins },
    hint: `Logged in to all ${logins.length} project${logins.length === 1 ? "" : "s"} of ${workspace} the approver saw: ${logins.map((login) => login.projectSlug).join(", ")}. Each has its own stored token; token-scoped tools take \`project\` to pick one, and extension_workspace_read reads the workspace with any of them. A project created later is not covered: run this login again to add it. Every token ${endsSentence(logins[0]?.expiresAt)}.`,
  });
}
