// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createRequestDeadline, FIRST_CALL_POLL_MS, RESUME_POLL_MS } from "../lib/call-budget";
import { API_BASE } from "../lib/common-schema";
import { pollDeviceGrant, type DeviceCodeStart, type DeviceIntent } from "../lib/device-flow";
import { laneClosedByServer } from "../lib/credential-source";
import {
  CREATE_IN_PROGRESS_CODE,
  grantExpiresAt,
  heldUntilSentence,
  type HeldCreateGrant,
} from "../lib/held-create-grant";
import { envelope, type ErrorCode } from "../lib/envelope";
import {
  fetchLoginConfig,
  resolveApiBase,
  safeApiBase,
} from "../lib/login-flow";
import { consoleBase } from "../lib/registry";
import { CREATE_CEILING_SENTENCE, CREATE_STUCK_AFTER_SECONDS, creatingForWords, type CreatingAge } from "../lib/create-ceiling";
import { closedForOf, laneClosedFacts, laneClosedHint, platformHoldEnvelope, refusedAtApproval, sawPlatformHold } from "../lib/platform-hold";
import { WORKSPACE_CREATE_LOCAL } from "./workspace-create-local";
import { answerIsUnknownOutcome, readCreatedWorkspace } from "../lib/create-answer";
import { bearerFetch } from "../lib/platform-fetch";
import { rememberCreatedWorkspace } from "../lib/created-workspaces";
import {
  codeExpiresAt,
  codeExpiryFromStart,
  deviceWait,
  deviceWaitDescription,
  DEVICE_WAIT_MAX_SECONDS,
  expiredHint,
  expiredSentence,
  firstCallWaitWarning,
  forgetCodeExpiry,
  codeDeadlineSentence,
  rememberCodeExpiry,
  resumeWaitSentence,
  waitRanOutSentence,
  waitValue,
  type DeviceWait,
} from "../lib/device-wait";
import { ruleDuration } from "../lib/time-rule";

const COMMAND = "extension_workspace_create";

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/i;

export interface WorkspaceCreateLocal {
  requestDeviceCode(args: { apiBase: string; path: string; workspace: string; intent: DeviceIntent }): Promise<DeviceCodeStart>;
  heldCreateGrant(apiBase: string, deviceCode: string, ref: string): Promise<HeldCreateGrant | null>;
  holdCreateGrant(apiBase: string, deviceCode: string, target: { workspace: string; ref: string }, held: HeldCreateGrant): Promise<boolean>;
  releaseCreateGrant(apiBase: string, deviceCode: string): Promise<void>;
  creatingAge(args: { apiBase: string; deviceCode: string; kept: boolean; data: Record<string, unknown> }): Promise<CreatingAge>;
  identityHeaders(tool: string): Record<string, string>;
}

export const schema = {
  name: COMMAND,
  description:
    "Create a missing extension.dev workspace, before extension_project_create; the personal workspace always exists. The first call answers a code and URL, and whoever approves becomes its owner; resume with deviceCode and waitSeconds.",
  inputSchema: {
    type: "object" as const,
    properties: {
      workspace: {
        type: "string",
        description:
          "New slug (lowercase, digits, hyphens); your personal one exists.",
      },
      displayName: {
        type: "string",
        description: "Human name (default the slug).",
      },
      description: {
        type: "string",
        description: "Short description.",
      },
      developerUrl: {
        type: "string",
        description: "Public URL.",
      },
      deviceCode: {
        type: "string",
        description:
          "Resume token.",
      },
      waitSeconds: {
        type: "number",
        minimum: 0,
        maximum: DEVICE_WAIT_MAX_SECONDS,
        description: deviceWaitDescription(),
      },
      api: API_BASE,
    },
    required: ["workspace"],
  },
};

function fail(name: string, message: string, status: string, code: ErrorCode, hint?: string): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status,
    error: { code, name, message },
    ...(hint ? { hint } : {}),
  });
}

function closedLane(name: string, message: string, api: string, workspace: string, closedFor?: unknown, atApproval = false): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status: "lane-closed",
    error: { code: "E_PLATFORM", name, message, retry: "no" },
    value: { workspace, ...laneClosedFacts({ api, message, closedFor }) },
    hint: laneClosedHint({ api, message, closedFor, subject: "workspace", atApproval }),
  });
}

const SAME_ARGUMENTS = " and the same arguments";

function pendingEnvelope(start: {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
}, waitSeconds: unknown): string {
  const complete = String(start.verificationUriComplete || "").trim();
  const hasCompleteLink = complete.length > 0 && complete !== start.verificationUri;
  const expiresAt = codeExpiryFromStart(start.expiresIn);
  rememberCodeExpiry(start.deviceCode, expiresAt);
  const deadline = codeDeadlineSentence(COMMAND, expiresAt, SAME_ARGUMENTS);
  const message = hasCompleteLink
    ? `Open ${complete} and approve creating the workspace (code ${start.userCode} is pre-filled). If the page asks for a code, enter ${start.userCode} at ${start.verificationUri}. The account that approves becomes the workspace owner. ${deadline}`
    : `Open ${start.verificationUri}, enter code ${start.userCode} and approve creating the workspace. The account that approves becomes the workspace owner. ${deadline}`;
  const asked = deviceWait({ waitSeconds, fallbackMs: 0 });

  return envelope({
    ok: true,
    command: COMMAND,
    status: "authorization-pending",
    value: {
      userCode: start.userCode,
      verificationUri: start.verificationUri,
      ...(hasCompleteLink ? { verificationUriComplete: complete } : {}),
      deviceCode: start.deviceCode,
      expiresAt,
      expiresInSeconds: start.expiresIn,
    },
    hint: message,
    ...(asked.waiting ? { warnings: [firstCallWaitWarning(COMMAND, asked.bound)] } : {}),
  });
}

type HandlerArgs = {
  workspace: string;
  displayName?: string;
  description?: string;
  developerUrl?: string;
  deviceCode?: string;
  waitSeconds?: unknown;
  api?: string;
};

export async function handler(args: HandlerArgs): Promise<string> {
  return handleWorkspaceCreate(args, WORKSPACE_CREATE_LOCAL);
}

export async function handleWorkspaceCreate(args: HandlerArgs, local: WorkspaceCreateLocal): Promise<string> {
  const callStartedAt = Date.now();
  const workspace = String(args.workspace || "").trim().toLowerCase();

  if (!SLUG_PATTERN.test(workspace)) {
    return fail(
      "BadRequest",
      "workspace must be a single slug: lowercase letters, digits and hyphens, no slash, at most 64 characters.",
      "bad-request",
      "E_BAD_REQUEST",
    );
  }

  const apiCheck = safeApiBase(resolveApiBase(args.api), args.api);

  if (!apiCheck.ok) {
    return fail("ConfigError", apiCheck.message, "bad-request", "E_BAD_REQUEST");
  }

  const apiBase = apiCheck.base;
  const resumeDeviceCode = String(args.deviceCode || "").trim();
  const held = await local.heldCreateGrant(apiBase, resumeDeviceCode, workspace);

  if (held) {
    return createWithGrant({
      local,
      apiBase,
      workspace,
      args,
      deviceCode: resumeDeviceCode,
      callStartedAt,
      held,
      resumed: true,
      ownerFallback: "",
      callBlocks: deviceWait({ waitSeconds: args.waitSeconds, fallbackMs: RESUME_POLL_MS }).waiting,
    });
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

  let deviceCode = String(args.deviceCode || "").trim();
  let interval = 5;
  const expiresAt = deviceCode ? codeExpiresAt(deviceCode) : null;
  const wait = deviceWait({ waitSeconds: args.waitSeconds, expiresAt, fallbackMs: RESUME_POLL_MS });
  let budgetMs = wait.budgetMs;

  if (!deviceCode) {
    let start;

    try {
      start = await local.requestDeviceCode({
        apiBase,
        path: config.deviceCodeUrl,
        workspace,
        intent: "create-workspace",
      });
    } catch (err: any) {
      const message = err?.message || "Could not start the device flow.";
      const laneClosed = laneClosedByServer(err, "CLI_WORKSPACE_CREATE_DISABLED");
      const serverMessage =
        typeof err?.serverMessage === "string" ? err.serverMessage.trim() : "";

      if (laneClosed) {
        return closedLane(
          "CreateStartError",
          serverMessage || `Headless workspace creation is not open on ${apiBase} yet. (${message})`,
          apiBase,
          workspace,
          err?.serverClosedFor,
        );
      }

      return fail("CreateStartError", String(message), "create-failed", "E_PLATFORM");
    }

    deviceCode = start.deviceCode;
    interval = start.interval;
    budgetMs = FIRST_CALL_POLL_MS;
    const early = await pollDeviceGrant({
      apiBase,
      path: config.deviceTokenUrl,
      workspace,
      deviceCode,
      interval,
      budgetMs,
    });

    if (!early.ok && early.reason === "pending") {
      return pendingEnvelope(start, args.waitSeconds);
    }

    return finishFromPoll(early, {
      local,
      apiBase,
      workspace,
      args,
      verificationUri: config.verificationUri,
      deviceCode,
      callStartedAt,
      wait: deviceWait({ waitSeconds: undefined, fallbackMs: FIRST_CALL_POLL_MS }),
      expiresAt: codeExpiryFromStart(start.expiresIn),
    });
  }

  const poll = await pollDeviceGrant({
    apiBase,
    path: config.deviceTokenUrl,
    workspace,
    deviceCode,
    interval,
    budgetMs,
  });

  return finishFromPoll(poll, {
    local,
    apiBase,
    workspace,
    args,
    verificationUri: config.verificationUri,
    deviceCode,
    callStartedAt,
    wait,
    expiresAt,
  });
}

async function finishFromPoll(
  poll: Awaited<ReturnType<typeof pollDeviceGrant>>,
  ctx: {
    local: WorkspaceCreateLocal;
    apiBase: string;
    workspace: string;
    args: { displayName?: string; description?: string; developerUrl?: string };
    verificationUri: string;
    deviceCode: string;
    callStartedAt: number;
    wait: DeviceWait;
    expiresAt: string | null;
  },
): Promise<string> {
  if (poll.ok || poll.reason !== "pending") forgetCodeExpiry(ctx.deviceCode);

  if (!poll.ok) {
    if (poll.reason === "pending") {
      return envelope({
        ok: true,
        command: COMMAND,
        status: "authorization-pending",
        value: {
          verificationUri: ctx.verificationUri,
          deviceCode: ctx.deviceCode,
          ...waitValue(ctx.wait, ctx.expiresAt),
        },
        hint: ctx.wait.waiting
          ? `${waitRanOutSentence({ tool: COMMAND, wait: ctx.wait, expiresAt: ctx.expiresAt, extra: SAME_ARGUMENTS })} The approval page is still ${ctx.verificationUri}.`
          : `Still waiting for approval at ${ctx.verificationUri}; the code lives 15m from the first call and the approval dies with it. ${resumeWaitSentence(COMMAND, ctx.expiresAt, SAME_ARGUMENTS)}`,
      });
    }

    if (poll.reason === "denied") {
      if (poll.code === "CLI_WORKSPACE_CREATE_DISABLED") {
        return closedLane(
          "CreateClosed",
          poll.message || `Headless workspace creation is not open on ${ctx.apiBase}.`,
          ctx.apiBase,
          ctx.workspace,
          closedForOf(poll.body),
          refusedAtApproval(poll.body),
        );
      }

      if (poll.code === "WORKSPACE_EXISTS") {
        return envelope({
          ok: false,
          command: COMMAND,
          status: "workspace-exists",
          error: { code: "E_PLATFORM", message: poll.message || `Workspace '${ctx.workspace}' already exists on this host (the platform answered WORKSPACE_EXISTS).` },
          hint: `Run extension_project_create with project '${ctx.workspace}/<project>' instead.`,
        });
      }

      return fail(
        "CreateDenied",
        `Creating the workspace was denied at extension.dev/device${poll.code ? ` (${poll.code})` : ""}${poll.message ? `: ${poll.message}` : "."}`,
        "create-denied",
        "E_AUTH_DENIED",
      );
    }

    if (poll.reason === "expired") {
      return fail(
        "CreateExpired",
        expiredSentence(COMMAND, poll.message || "The device code has expired or is unknown."),
        "create-expired",
        "E_AUTH_EXPIRED",
        expiredHint(COMMAND, SAME_ARGUMENTS),
      );
    }

    return fail(
      "CreateAuthError",
      poll.message || "Device authorization failed.",
      "create-failed",
      "E_AUTH_FAILED",
    );
  }

  const grant = poll.data;
  const token = String(grant.token || "").trim();
  const workspaceSlug = String(grant.workspaceSlug || "")
    .trim()
    .toLowerCase();

  if (workspaceSlug !== ctx.workspace) {
    return fail(
      "CreateScopeError",
      `The approval was scoped to workspace '${workspaceSlug}', not the requested '${ctx.workspace}'. Nothing was created. Run ${COMMAND} again with the intended workspace.`,
      "create-failed",
      "E_AUTH_FAILED",
    );
  }

  if (String(grant.tokenKind || "") !== "workspace-provisioning") {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "workspace-exists",
      error: {
        code: "E_PLATFORM",
        message: `Workspace '${ctx.workspace}' appears to exist already: the approval minted a plain login rather than a workspace-provisioning grant (inferred from the grant's kind, not from a platform code), so there is nothing to create.`,
      },
      hint: `Run extension_project_create with project '${ctx.workspace}/<project>' instead.`,
    });
  }

  return createWithGrant({
    local: ctx.local,
    apiBase: ctx.apiBase,
    workspace: ctx.workspace,
    args: ctx.args,
    deviceCode: ctx.deviceCode,
    callStartedAt: ctx.callStartedAt,
    held: { grant: token, grantExpiresAt: grantExpiresAt(grant as Record<string, unknown>) },
    resumed: false,
    ownerFallback: String(grant.ownerGithubLogin || ""),
    callBlocks: ctx.wait.waiting,
  });
}

type CreateContext = {
  local: WorkspaceCreateLocal;
  apiBase: string;
  workspace: string;
  args: { displayName?: string; description?: string; developerUrl?: string };
  deviceCode: string;
  callStartedAt: number;
  held: HeldCreateGrant;
  resumed: boolean;
  ownerFallback: string;
  callBlocks: boolean;
};

async function createWithGrant(ctx: CreateContext): Promise<string> {
  const kept =
    ctx.resumed ||
    (await ctx.local.holdCreateGrant(ctx.apiBase, ctx.deviceCode, { workspace: ctx.workspace, ref: ctx.workspace }, ctx.held));
  let keepGrant = false;
  const answer = await sendCreate(ctx, kept, () => {
    keepGrant = kept;
  });

  if (!keepGrant) await ctx.local.releaseCreateGrant(ctx.apiBase, ctx.deviceCode);

  return answer;
}

async function sendCreate(ctx: CreateContext, kept: boolean, keepGrant: () => void): Promise<string> {
  const token = ctx.held.grant;
  const url = `${ctx.apiBase}/api/cli/workspaces/create`;

  const unconfirmed = (what: string, code: ErrorCode): string => {
    keepGrant();

    return envelope({
      ok: false,
      command: COMMAND,
      status: "create-unconfirmed",
      error: {
        code,
        name: "CreateUnconfirmed",
        message: `${what}, so whether workspace ${ctx.workspace} now exists is unknown.`,
      },
      value: {
        workspace: ctx.workspace,
        consoleUrl: consoleBase(ctx.apiBase),
        ...(kept ? { deviceCode: ctx.deviceCode } : {}),
      },
      hint: kept
        ? `The platform may still be finishing workspace ${ctx.workspace}. Call ${COMMAND} again with this same deviceCode and the same arguments to learn the outcome; that call resumes without a second approval, and a new call would need one. The grant is held on this machine, readable only by this user, until ${heldUntilSentence(ctx.held)}, and with it the platform answers with this create's outcome (created, still creating, or refused) and never creates workspace ${ctx.workspace} twice. ${CREATE_CEILING_SENTENCE}`
        : `Do not create it again blind: the grant could not be kept on this machine, and the first request may have landed. Look for ${ctx.workspace} in the console at ${consoleBase(ctx.apiBase)}. If it is there, go on to extension_project_create with project '${ctx.workspace}/<project>'; only if it is not, call ${COMMAND} again.`,
    });
  };

  let res: Response;
  const deadline = createRequestDeadline(ctx.callStartedAt, ctx.callBlocks);

  try {
    res = await bearerFetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...ctx.local.identityHeaders(COMMAND),
      },
      body: JSON.stringify({
        displayName: String(ctx.args.displayName || ctx.workspace).trim(),
        description: String(ctx.args.description || "").trim(),
        developerUrl: String(ctx.args.developerUrl || "").trim(),
      }),
      signal: deadline.signal,
    });
  } catch (err: any) {
    deadline.release();

    return unconfirmed(
      `The create request for workspace ${ctx.workspace} left this machine and no answer came back (${err?.message || err})`,
      "E_NETWORK",
    );
  }

  let text: string;

  try {
    text = await res.text();
  } catch (err: any) {
    return unconfirmed(
      `The platform answered ${res.status} for workspace ${ctx.workspace} and the answer could not be read (${err?.message || err})`,
      "E_NETWORK",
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

  if (String(data.code || "") === CREATE_IN_PROGRESS_CODE) {
    keepGrant();
    const waitSeconds = Number(data.retryAfterSeconds) > 0 ? Number(data.retryAfterSeconds) : 10;
    const age = await ctx.local.creatingAge({ apiBase: ctx.apiBase, deviceCode: ctx.deviceCode, kept, data });

    if (age.stuck) {
      const workspaceUrl = `${consoleBase(ctx.apiBase)}/${encodeURIComponent(ctx.workspace)}`;

      return envelope({
        ok: false,
        command: COMMAND,
        status: "create-stuck",
        error: {
          code: "E_CREATE_STUCK",
          name: "CreateStuck",
          message: `The platform has reported workspace ${ctx.workspace} as still creating for ${creatingForWords(age.seconds)} (since ${age.startedAtIso}), past the ${CREATE_STUCK_AFTER_SECONDS / 60}-minute ceiling, so this create looks stuck. Workspace ${ctx.workspace} may already exist: the platform took the request and only its outcome is missing.`,
        },
        value: {
          workspace: ctx.workspace,
          retryAfterSeconds: waitSeconds,
          creatingForSeconds: age.seconds,
          startedAt: age.startedAtIso,
          consoleUrl: workspaceUrl,
          ...(kept ? { deviceCode: ctx.deviceCode } : {}),
          nextSteps: [workspaceUrl, `extension_project_create (project: '${ctx.workspace}/<project>', projectPath: '<folder>')`, `extension_project_create (project: '${ctx.workspace}/<project>', repo: '<owner>/<repo>')`],
        },
        hint: `Open ${workspaceUrl} to see whether the workspace is there; if it is, go on to extension_project_create with project '${ctx.workspace}/<project>'. To keep waiting instead, call ${COMMAND} again with this same deviceCode in ${ruleDuration(waitSeconds * 1000, { sentence: true })}${kept ? `; the grant stays held until ${heldUntilSentence(ctx.held)}` : ""}.`,
      });
    }

    return envelope({
      ok: true,
      command: COMMAND,
      status: "creating",
      value: {
        workspace: ctx.workspace,
        retryAfterSeconds: waitSeconds,
        creatingForSeconds: age.seconds,
        startedAt: age.startedAtIso,
        ...(kept ? { deviceCode: ctx.deviceCode } : {}),
      },
      hint: kept
        ? `The platform has been creating workspace ${ctx.workspace} for ${creatingForWords(age.seconds)} (since ${age.startedAtIso}) from the earlier request with this grant, and started nothing new. Call ${COMMAND} again with this same deviceCode and the same arguments in ${ruleDuration(waitSeconds * 1000, { sentence: true })} to read the outcome; no new approval is needed while the grant lasts (until ${heldUntilSentence(ctx.held)}).`
        : `The platform is still creating workspace ${ctx.workspace} from an earlier request with this grant, and started nothing new. The grant could not be kept on this machine, so look for ${ctx.workspace} in the console at ${consoleBase(ctx.apiBase)} in a minute.`,
    });
  }

  if (!res.ok) {
    const code = String(data.code || "");

    if (sawPlatformHold(res, data)) {
      return platformHoldEnvelope({
        command: COMMAND,
        name: "CreateHeld",
        body: data,
        api: ctx.apiBase,
        value: { workspace: ctx.workspace },
      });
    }

    if (code === "CLI_WORKSPACE_CREATE_DISABLED") {
      return closedLane(
        "CreateClosed",
        String(data.message || `Headless workspace creation is not open on ${ctx.apiBase} yet.`),
        ctx.apiBase,
        ctx.workspace,
        closedForOf(data),
      );
    }

    if (code === "WORKSPACE_EXISTS" || code === "WORKSPACE_SLUG_RESERVED") {
      return envelope({
        ok: false,
        command: COMMAND,
        status: "workspace-exists",
        error: {
          code: "E_PLATFORM",
          message: String(data.message || `Workspace '${ctx.workspace}' cannot be created.`),
        },
        hint:
          code === "WORKSPACE_EXISTS"
            ? `Run extension_project_create with project '${ctx.workspace}/<project>' instead.`
            : "Pick a different slug and run the tool again.",
      });
    }

    if (answerIsUnknownOutcome(res.status, data)) {
      return unconfirmed(
        `The create request for workspace ${ctx.workspace} got a ${res.status} with no platform code, which is an answer from in front of the platform while the create may still be running`,
        "E_PLATFORM",
      );
    }

    return fail(
      "CreateError",
      `create failed (${res.status}): ${String(
        data.message || (data as { error?: unknown }).error || text || "unknown error",
      ).slice(0, 500)}`,
      "create-failed",
      "E_PLATFORM",
    );
  }

  const createdAnswer = readCreatedWorkspace(data);

  if (!createdAnswer.ok) {
    return unconfirmed(
      `The platform answered ${res.status} for workspace ${ctx.workspace} but ${createdAnswer.why}`,
      "E_PLATFORM",
    );
  }

  const finalSlug = createdAnswer.slug;
  const owner = String(data.ownerGithubLogin || ctx.ownerFallback || "");

  rememberCreatedWorkspace(finalSlug, owner || null, ctx.apiBase);

  return envelope({
    ok: true,
    command: COMMAND,
    status: "created",
    value: {
      workspaceSlug: finalSlug,
      workspaceId: createdAnswer.id,
      displayName: data.displayName ?? finalSlug,
      ownerUsername: owner || null,
      ownerGithubLogin: owner || null,
      consoleUrl: `${consoleBase(ctx.apiBase)}/${encodeURIComponent(finalSlug)}`,
      nextSteps: [
        `extension_project_create (project: '${finalSlug}/<project>', projectPath: '<folder>')`,
        `extension_project_create (project: '${finalSlug}/<project>', repo: '<owner>/<repo>')`,
      ],
    },
    hint: `Workspace ${finalSlug} exists${owner ? `, owned by ${owner}` : ""}.${data.replayed === true ? " The platform read this back from its record of the earlier create request with this grant; nothing was created twice." : ""} The provisioning grant stays valid until it expires and is no longer kept on this machine; the only other file this tool leaves is its install id (install.json). If ${owner || "the approver"} is not who you meant to own it, stop here: ownership follows the account that approved the code. The workspace's address ${finalSlug} is fixed and cannot be changed later. Next: extension_project_create with project '${finalSlug}/<project>'.`,
  });
}
