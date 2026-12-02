// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createRequestDeadline } from "./call-budget";
import { answerIsUnknownOutcome, readCreatedWorkspace } from "./create-answer";
import { bothGrants } from "./device-flow";
import { envelope, reframed, type ErrorCode } from "./envelope";
import { CREATE_IN_PROGRESS_CODE, grantExpiresAt, heldUntilSentence, type HeldCreateGrant } from "./held-create-grant-words";
import { bearerFetch } from "./platform-fetch";
import { closedForOf, laneClosedFacts, laneClosedHint, platformHoldEnvelope, refusedAtApproval, sawPlatformHold } from "./platform-hold";
import { consoleBase } from "./registry";

const COMMAND = "extension_project_create";

const WORKSPACE_CLOSED_CODE = "CLI_WORKSPACE_CREATE_DISABLED";

/* @invariant A NEW WORKSPACE AND ITS FIRST PROJECT ARE ONE APPROVAL WHERE
 * THE PLATFORM TAKES ONE, AND TWO WHERE IT DOES NOT. The platform answers
 * the start of an intent it does not know with a 400 that carries no code
 * (or a 404 from a door that predates it), and a body it refuses with
 * WORKSPACE_AND_PROJECT_INVALID. Only the first falls back to the workspace
 * approval and then the project approval, and it asks nobody anything on the
 * way.
 */
export function pairIntentUnknown(err: unknown): boolean {
  const failed = err && typeof err === "object" ? (err as { httpStatus?: unknown; serverCode?: unknown }) : {};

  return failed.httpStatus === 404 || (failed.httpStatus === 400 && !failed.serverCode);
}

export interface PairGrants {
  workspace: HeldCreateGrant;
  project: HeldCreateGrant;
  owner: string;
  workspaceName: string;
}

export function pairGrantsOf(data: Record<string, unknown>): PairGrants | null {
  if (!bothGrants(data)) return null;

  const grant = (value: unknown): HeldCreateGrant => {
    const record = value as Record<string, unknown>;

    return { grant: String(record.token).trim(), grantExpiresAt: grantExpiresAt(record) };
  };

  return {
    workspace: grant(data.workspaceGrant),
    project: grant(data.projectGrant),
    owner: String(data.ownerGithubLogin || "").trim(),
    workspaceName: String(data.workspaceName || "").trim(),
  };
}

function refused(status: string, name: string, code: ErrorCode, message: string, hint: string, value: Record<string, unknown>): string {
  return envelope({ ok: false, command: COMMAND, status, error: { code, name, message, retry: "no" }, value, hint });
}

const NEW_CODE = "call extension_project_create again with the same arguments and no deviceCode for a new code";

export function twoApprovalsAnswer(options: { api: string; project: string; message: string }): string {
  const [workspace = "", name = ""] = options.project.split("/");
  const first = `extension_workspace_create (workspace: '${workspace}')`;
  const second = `extension_project_create (project: '${options.project}', the same source, no newWorkspace)`;

  return refused(
    "two-approvals",
    "PairIntentUnknown",
    "E_PLATFORM",
    `The platform at ${options.api} does not take one approval for a new workspace and its first project (${options.message}), so no code was started and nobody was asked anything.`,
    `Create them in two approvals there: ${first}, then ${second}. The first makes workspace ${workspace} with the approver as its owner, the second makes ${name} in it.`,
    { workspace, project: options.project, nextSteps: [first, second] },
  );
}

export function pairStartInvalid(options: { project: string; message: string }): string {
  return refused(
    "bad-request",
    "WorkspaceAndProjectInvalid",
    "E_BAD_REQUEST",
    options.message,
    `Pass project as '<workspace>/<project>', where <workspace> is the single new workspace slug (lowercase letters, digits and hyphens), then call again. Nothing was started.`,
    { project: options.project },
  );
}

export function pairLaneClosed(options: { api: string; project: string; message: string; closedFor?: unknown; atApproval?: boolean }): string {
  const workspace = options.project.split("/")[0] ?? "";

  return envelope({
    ok: false,
    command: COMMAND,
    status: "lane-closed",
    error: { code: "E_PLATFORM", name: "CreateClosed", message: options.message, retry: "no" },
    value: { workspace, project: options.project, ...laneClosedFacts({ api: options.api, message: options.message, closedFor: options.closedFor }) },
    hint: laneClosedHint({ api: options.api, message: options.message, closedFor: options.closedFor, subject: "workspace", atApproval: options.atApproval }),
  });
}

/* @invariant EVERY REFUSAL OF THE ONE APPROVAL SAYS WHAT WAS NOT CREATED AND
 * THE ONE STEP THAT FOLLOWS. None of these mints a grant, so neither the
 * workspace nor the project exists after any of them, and each closes the
 * code except a refusal of the start, which never opened one.
 */
export function pairRefusal(
  poll: { code?: string; message?: string; body?: Record<string, unknown> },
  options: { api: string; project: string },
): string | null {
  const [workspace = "", name = ""] = options.project.split("/");
  const said = String(poll.message || "").trim();
  const value = { workspace, project: options.project };

  switch (poll.code) {
    case "WORKSPACE_EXISTS":
      return refused(
        "workspace-exists",
        "WorkspaceExists",
        "E_PLATFORM",
        said || `Workspace '${workspace}' already exists, so nothing was created.`,
        `Workspace ${workspace} already exists, so neither it nor ${name} was created and this code is closed. If the person is a member of ${workspace}, call extension_project_create with project '${options.project}' and the same source, without newWorkspace; otherwise pick another workspace slug and call again with newWorkspace: true.`,
        { ...value, nextSteps: [`extension_project_create (project: '${options.project}', no newWorkspace)`] },
      );
    case WORKSPACE_CLOSED_CODE:
      return pairLaneClosed({
        api: options.api,
        project: options.project,
        message: said || `Headless workspace creation is not open on ${options.api}.`,
        closedFor: closedForOf(poll.body),
        atApproval: refusedAtApproval(poll.body),
      });
    case "CREATE_NEEDS_GITHUB":
      return refused(
        "create-needs-github",
        "CreateNeedsGithub",
        "E_AUTH_DENIED",
        said || "Creating from the terminal needs a GitHub connection on the approving account.",
        `The account that approved has no GitHub connection, so neither ${workspace} nor ${name} was created and this code is closed. Once GitHub is connected to that account (the message names the page), ${NEW_CODE}.`,
        value,
      );
    case "PROVISION_APPROVER_UNRECORDED":
      return refused(
        "create-failed",
        "ApproverUnrecorded",
        "E_AUTH_FAILED",
        said || "The approval did not record the approver's GitHub identity.",
        `The approval recorded no approver identity, so no grant was minted, neither ${workspace} nor ${name} was created, and this code is closed; ${NEW_CODE}.`,
        value,
      );
    case "CONNECTED_APP_ENDED":
      return refused(
        "create-denied",
        "ConnectedAppEnded",
        "E_AUTH_DENIED",
        said || "The app that started this approval is no longer connected.",
        `The app that started this approval is no longer connected, so nothing was created and this code is closed. Connect it again, then ${NEW_CODE}.`,
        value,
      );
    case "CONNECTED_APP_OTHER_PERSON":
      return refused(
        "create-denied",
        "ConnectedAppOtherPerson",
        "E_AUTH_DENIED",
        said || "Only the account that connected this app can authorize a workspace it creates.",
        `A different account approved than the one that connected this app, and only that one may own a workspace the app creates, so nothing was created and this code is closed. ${NEW_CODE.charAt(0).toUpperCase()}${NEW_CODE.slice(1)}, and have the account that connected the app approve it.`,
        value,
      );
    case "WORKSPACE_AND_PROJECT_INVALID":
      return pairStartInvalid({ project: options.project, message: said || "The platform refused the workspace and project names." });
    default:
      return null;
  }
}

export type WorkspaceSpend =
  | { kind: "made"; slug: string; id: string; owner: string; replayed: boolean }
  | { kind: "unsure"; why: string }
  | { kind: "refused"; answer: string };

export async function spendWorkspaceGrant(options: {
  api: string;
  project: string;
  grant: string;
  displayName: string;
  owner: string;
  identity: Record<string, string>;
  callStartedAt: number;
  callBlocks: boolean;
}): Promise<WorkspaceSpend> {
  const [workspace = ""] = options.project.split("/");
  const deadline = createRequestDeadline(options.callStartedAt, options.callBlocks);
  let res: Response;
  let text: string;

  try {
    res = await bearerFetch(`${options.api}/api/cli/workspaces/create`, {
      method: "POST",
      headers: { authorization: `Bearer ${options.grant}`, "content-type": "application/json", ...options.identity },
      body: JSON.stringify({ ...(options.displayName ? { displayName: options.displayName } : {}), description: "", developerUrl: "" }),
      signal: deadline.signal,
    });

    text = await res.text();
  } catch (err: any) {
    return { kind: "unsure", why: `the create request for workspace ${workspace} got no answer (${err?.message || err})` };
  } finally {
    deadline.release();
  }

  let data: Record<string, unknown>;

  try {
    data = JSON.parse(text);
  } catch {
    data = { message: text };
  }

  const code = String(data.code || "");
  const said = String(data.message || "").trim();

  if (code === CREATE_IN_PROGRESS_CODE) return { kind: "unsure", why: `the platform is still creating workspace ${workspace}` };

  if (res.ok) {
    const made = readCreatedWorkspace(data);

    return made.ok
      ? { kind: "made", slug: made.slug, id: made.id, owner: String(data.ownerGithubLogin || options.owner || ""), replayed: data.replayed === true }
      : { kind: "unsure", why: `the platform answered ${res.status} for workspace ${workspace} but ${made.why}` };
  }

  if (sawPlatformHold(res, data)) {
    return { kind: "refused", answer: platformHoldEnvelope({ command: COMMAND, name: "CreateHeld", body: data, api: options.api, value: { workspace, project: options.project } }) };
  }

  if (code === WORKSPACE_CLOSED_CODE) {
    return { kind: "refused", answer: pairLaneClosed({ api: options.api, project: options.project, message: said || `Headless workspace creation is not open on ${options.api}.`, closedFor: closedForOf(data) }) };
  }

  if (code === "WORKSPACE_EXISTS") {
    return { kind: "refused", answer: pairRefusal({ code, message: said }, { api: options.api, project: options.project }) ?? "" };
  }

  if (code === "WORKSPACE_NAME_NOT_GRANTED") {
    return {
      kind: "refused",
      answer: refused(
        "workspace-name-not-granted",
        "WorkspaceNameNotGranted",
        "E_BAD_REQUEST",
        said || `The approval named another display name for workspace ${workspace}.`,
        `The approval was given for another display name of ${workspace}, so the platform wrote nothing: neither ${workspace} nor its project was created. Call extension_project_create again with workspaceName set to the name the person should approve, or left out, and no deviceCode for a new code.`,
        { workspace, project: options.project },
      ),
    };
  }

  if (answerIsUnknownOutcome(res.status, data)) {
    return { kind: "unsure", why: `the create request for workspace ${workspace} got a ${res.status} with no platform code` };
  }

  return {
    kind: "refused",
    answer: refused(
      code === "WORKSPACE_SLUG_RESERVED" ? "workspace-reserved" : "create-failed",
      "WorkspaceCreateRefused",
      "E_PLATFORM",
      `The platform refused workspace ${workspace} (${res.status}${code ? `, ${code}` : ""}): ${said.slice(0, 400) || "no reason given"}`,
      code === "WORKSPACE_SLUG_RESERVED"
        ? `The slug ${workspace} is reserved, so neither it nor its project was created. Pick another workspace slug and call extension_project_create again with newWorkspace: true.`
        : `Neither workspace ${workspace} nor its project was created. ${NEW_CODE.charAt(0).toUpperCase()}${NEW_CODE.slice(1)} once the cause above is fixed.`,
      { workspace, project: options.project },
    ),
  };
}

export function workspaceUnsureAnswer(options: { api: string; project: string; why: string; deviceCode: string; kept: boolean; held: HeldCreateGrant }): string {
  const [workspace = "", name = ""] = options.project.split("/");

  return envelope({
    ok: false,
    command: COMMAND,
    status: "create-unconfirmed",
    error: { code: "E_PLATFORM", name: "CreateUnconfirmed", message: `Whether workspace ${workspace} now exists is unknown: ${options.why}. ${name} was not sent yet.` },
    value: { workspace, project: options.project, consoleUrl: consoleBase(options.api), ...(options.kept ? { deviceCode: options.deviceCode } : {}) },
    hint: options.kept
      ? `Call extension_project_create again in about 10 s with this same deviceCode and the same arguments: the project grant is held on this machine until ${heldUntilSentence(options.held)}, and it creates ${name} once ${workspace} exists. If ${workspace} never landed, that call answers the platform's refusal and a call with no deviceCode starts a new approval.`
      : `Look for ${workspace} in the console at ${consoleBase(options.api)} in a minute. If it is there, call extension_project_create with project '${options.project}' and no newWorkspace; if not, call again with newWorkspace: true and no deviceCode.`,
  });
}

const STILL_RUNNING = new Set(["create-unconfirmed", "creating", "create-stuck"]);

export function answerRefused(answer: string): boolean {
  try {
    const parsed = JSON.parse(answer) as { ok?: unknown; status?: unknown };

    return parsed.ok === false && !STILL_RUNNING.has(String(parsed.status));
  } catch {
    return false;
  }
}

export function withWorkspaceMade(
  answer: string,
  made: Extract<WorkspaceSpend, { kind: "made" }>,
  options: { api: string; project: string; deviceCode: string; retained: boolean; held: HeldCreateGrant },
): string {
  let parsed: Parameters<typeof reframed>[0];

  try {
    parsed = JSON.parse(answer);
  } catch {
    return answer;
  }

  const name = options.project.split("/")[1] ?? "";
  const owned = made.owner ? `, owned by ${made.owner},` : "";
  const workspaceCreated = { workspaceSlug: made.slug, workspaceId: made.id, ownerGithubLogin: made.owner || null, consoleUrl: `${consoleBase(options.api)}/${encodeURIComponent(made.slug)}` };
  const value = { ...((parsed.value as Record<string, unknown> | undefined) ?? {}), workspaceCreated, ...(options.retained ? { deviceCode: options.deviceCode } : {}) };
  const hint = String(parsed.hint || "");
  const retry = options.retained
    ? `The project grant is held on this machine until ${heldUntilSentence(options.held)}: once the cause above is fixed, call extension_project_create again with deviceCode '${options.deviceCode}' and the same arguments to create ${name} in it without a new approval.`
    : `To create ${name} in it, call extension_project_create with project '${options.project}' and no newWorkspace; that takes a new project approval.`;
  const said = answerRefused(answer)
    ? `${hint} Workspace ${made.slug} was created${owned} and stays. ${retry}`
    : `Workspace ${made.slug} was created${owned} from the same approval. ${hint}`;

  return reframed({ ...parsed, value, hint: said.trim() });
}
