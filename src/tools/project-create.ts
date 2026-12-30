// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { wwwImportPath } from "@extension.dev/urls/paths";

import { linksOf, madeSentence, recordedOutcome, WAIT_SECONDS_MAX } from "../lib/act-outcome";
import { createRequestDeadline, readBackOnce, RESUME_POLL_MS } from "../lib/call-budget";
import { API_BASE } from "../lib/common-schema";
import { CREATE_LOGIN_LIFETIME, createSignInWords, pollDeviceGrant, readPublicCopySource, type DeviceCodeStart, type DeviceCreatePlan, type DeviceLifetime } from "../lib/device-flow";
import { laneClosedByServer } from "../lib/credential-source";
import { envelope, isEnvelope, reframed, type ErrorCode } from "../lib/envelope";
import { kernelHook, optionalKernelHook } from "../lib/kernel-hooks";
import { fetchLoginConfig, resolveApiBase, safeApiBase } from "../lib/login-flow";
import {
  DEFAULT_CREATE_PROJECTS_PER_APPROVAL,
  MAX_BATCH_PROJECTS,
  PLATFORM_CREATES_PER_HOUR,
} from "../lib/project-batch";
import {
  CREATE_IN_PROGRESS_CODE,
  grantExpiresAt,
  heldUntilSentence,
  type HeldCreateGrant,
} from "../lib/held-create-grant-words";
import { createProjectBatch, keptBatchArgs, type BatchCreateArgs, type BatchCreateLocal } from "../lib/project-create-batch";
import { buildCreateBody, installDirectoryOf, installDirectoryWarning, installDirectoryWords, readRef, readRootDirectory, readWorkspaceRoot, REF_INVALID, REF_WITH_UPLOAD, rootDirectoryOf, ROOT_DIRECTORY_INVALID, ROOT_DIRECTORY_WITH_UPLOAD, workspaceRootOf, WORKSPACE_ROOT_INVALID, WORKSPACE_ROOT_WITH_UPLOAD, type CreateBodySource } from "../lib/project-create-body";
import {
  projectCreateUrl,
  SOURCE_UPLOAD_CONSUMED_CODE,
  LOGIN_NOT_ADMITTED_CODE,
  uploadProjectSource,
  type SourceUploadOutcome,
} from "../lib/project-source-upload";
import { formatBytes } from "../lib/format-bytes";
import { inlineSourceArchive, sourcePlanOf, uploadSummaryOf, type SourcePlan } from "../lib/inline-source";
import { PROJECT_LIMIT_CODE, projectLimitCounts, projectLimitRefusal, type ProjectRoom } from "../lib/project-room";
import { SOURCE_SKIPPED_EXTENSIONS, SOURCE_SKIPPED_FOLDERS } from "../lib/source-archive-words";
import { consoleBase, consoleProjectUrl } from "../lib/registry";
import { mcpOrigins } from "../lib/origins";
import { closedForOf, closedForThisAccount, laneClosedFacts, laneClosedHint, platformHoldEnvelope, refusedAtApproval, sawPlatformHold, type CreatePrefill } from "../lib/platform-hold";
import { firstBuildSpendNarration, isUnlimitedAllowance, type PlanAllowance } from "../lib/build-allowance";
import { answerIsUnknownOutcome, readCreatedProject, readPlatformNotes } from "../lib/create-answer";
import { CREATE_CEILING_SENTENCE, CREATE_STUCK_AFTER_SECONDS, creatingAgeAt, creatingForWords } from "../lib/create-ceiling-words";
import { isProjectRef, type StoredCredentials } from "../lib/credentials";
import { wantsCreateLogin, type CreateLogin, type CreateLoginRead } from "../lib/create-login";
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
  createDeniedHint,
  rememberCodeExpiry,
  resumeWaitSentence,
  waitRanOutSentence,
  waitValue,
  type DeviceWait,
} from "../lib/device-wait";
import {
  firstBuildSentence,
  firstBuildValue,
  readFirstBuild,
  reseedBuildSentence,
  withheldBecause,
} from "../lib/first-build";
import { PROJECT_CREATE_LOCAL } from "./project-create-local";
import { bearerFetch } from "../lib/platform-fetch";
import { approvalPageHandedHere } from "../lib/approval-wait";
import { evaluateApproval, platformRequiresApproval, requestApprovalAfterRefusal, type ApprovalGateInput } from "../lib/approval-gate";
import { projectHeader } from "../lib/request-fetch";
import { namedRefusalOf } from "../lib/named-refusal";
import { answerRefused, pairGrantsOf, pairIntentUnknown, pairLaneClosed, pairRefusal, pairStartInvalid, spendWorkspaceGrant, twoApprovalsAnswer, withWorkspaceMade, workspaceUnsureAnswer, type PairGrants } from "../lib/workspace-and-project";
import { ruleDuration } from "../lib/time-rule";
import { generatedManifestWords } from "../lib/project-manifest-resolver";
import { channelPhrase } from "../lib/publish-link";

import type { ProjectApi, ProjectApiOpen } from "../lib/project-api";
import type { SourceArchive } from "../lib/source-archive";
import type { GeneratedManifest } from "../lib/project-manifest-resolver";
import type { ProjectFoundByRead } from "../lib/created-project-read";

export type UploadSourceRead =
  | { kind: "not-folder" }
  | { kind: "no-manifest"; candidates?: string[]; rootDirectory?: string; notWorkspace?: boolean }
  | { kind: "archive"; archive: SourceArchive; rootDirectory: string; generated?: GeneratedManifest };

export interface ProjectCreateLocal extends BatchCreateLocal {
  cwd(): string;
  uploadRoot(projectPath: string): string;
  readUploadSource(root: string, rootDirectory?: string): UploadSourceRead;
  heldCreateGrant(apiBase: string, deviceCode: string, ref: string): Promise<HeldCreateGrant | null>;
  holdCreateGrant(apiBase: string, deviceCode: string, target: { workspace: string; ref: string }, held: HeldCreateGrant): Promise<boolean>;
  releaseCreateGrant(apiBase: string, deviceCode: string): Promise<void>;
  firstSeenCreating(apiBase: string, deviceCode: string, now: number, kept: boolean): Promise<number>;
  rememberCreatedProject(apiBase: string, project: string): boolean;
  persistTokenResponse(args: { apiBase: string; project: string; data: Record<string, unknown> }): StoredCredentials;
  findProjectByStoredLogin(args: { apiBase: string; project: string; command: string }): Promise<ProjectFoundByRead | null>;
  readWorkspaceBuildAllowance(args: { apiBase: string; workspace: string; command: string }): Promise<PlanAllowance | null>;
  readWorkspaceProjectRoom(args: { apiBase: string; workspace: string; command: string }): Promise<ProjectRoom | null>;
  readCreateLogin(args: { data: Record<string, unknown>; apiBase: string; project: string; login: boolean }): CreateLoginRead;
  openStoredLogin(args: { project: string; api?: string; command: string }): Promise<ProjectApiOpen>;
}

const COMMAND = "extension_project_create";

const FIRST_CALL_BUDGET_MS = 8_000;

const CREATE_STUCK_MINUTES = CREATE_STUCK_AFTER_SECONDS / 60;

export const schema = {
  name: "extension_project_create",
  description:
    "Create an extension.dev project from a folder (projectPath, uploaded, no push) or GitHub repo, BEFORE extension_auth_login. It answers a URL a signed-in workspace member approves; deviceCode and waitSeconds resume, storing the login. The first build is one of the workspace's monthly builds, command exactly as stored. extension_create, extension_templates_read and extension_feature_plan are local.",
  inputSchema: {
    type: "object" as const,
    properties: {
      project: {
        type: "string",
        description: "New '{workspace}/{project}'.",
      },
      template: {
        type: "string",
        description: "A slug extension_templates_read lists, e.g. 'javascript'; not a GitHub repo.",
      },
      projectPath: {
        type: "string",
        description: `Folder holding manifest.json, uploaded as is (default: the cwd when it holds manifest.json or extension.config.*). ${SOURCE_SKIPPED_FOLDERS.join(", ")}, ${SOURCE_SKIPPED_EXTENSIONS.join(", ")}, .env*, key files and .gitignore entries stay out; 4 MB zipped at most. On an uploaded project with a login, re-seeds and rebuilds after an approval; extension_builds_act rebuild skips the upload.`,
      },
      repo: {
        type: "string",
        description: "GitHub '{owner}/{repo}' the platform reads from, never writes to; instead of projectPath.",
      },
      rootDirectory: {
        type: "string",
        description: "Folder inside repo or projectPath to build, e.g. 'packages/extension'.",
      },
      workspaceRoot: {
        type: "string",
        description: "With repo: where dependencies install ('.' repo root); default rootDirectory.",
      },
      ref: {
        type: "string",
        description: "With repo: branch, tag or full sha; default the default branch.",
      },
      installationId: {
        type: "string",
        description: "Omit; the platform finds it or answers a connect link.",
      },
      displayName: {
        type: "string",
        description: "Only if the person named it; else the manifest name. Rename later with extension_workspace_configure configure-project.",
      },
      description: {
        type: "string",
        description: "Short description.",
      },
      installCommand: {
        type: "string",
        description: "Omitted, read from the project.",
      },
      buildCommand: {
        type: "string",
        description: "Run as it is per browser (does not add --browser); `<browser>` substituted. Left out, the platform reads it from the project.",
      },
      outputDirectory: {
        type: "string",
        default: "dist/<browser>",
        description: "Build output; `<browser>` substituted.",
      },
      browsers: {
        type: "array",
        items: { type: "string", enum: ["chrome", "edge", "firefox"] },
        description: "Omit unless the person narrowed it.",
      },
      outputDirectories: {
        type: "object",
        description: "Per-browser output overrides.",
      },
      shareLink: {
        type: "boolean",
        description: "Only when the person asks to share it: also plans a preview link anyone can open.",
      },
      files: {
        type: "array",
        items: { type: "object" },
        description: "Instead of a source: [{path, content, encoding}].",
      },
      projects: {
        type: "array",
        items: { type: "object" },
        description: `Instead of project and its source: 1 to ${DEFAULT_CREATE_PROJECTS_PER_APPROVAL} (max ${MAX_BATCH_PROJECTS}) { project, repo (and rootDirectory, workspaceRoot, ref) or projectPath } of one workspace, up to ${DEFAULT_CREATE_PROJECTS_PER_APPROVAL} per approval, at most ${PLATFORM_CREATES_PER_HOUR} per hour, never split silently.`,
      },
      deviceCode: {
        type: "string",
        description: "Resume token; re-reads the outcome.",
      },
      waitSeconds: {
        type: "number",
        minimum: 0,
        maximum: DEVICE_WAIT_MAX_SECONDS,
        description: deviceWaitDescription(),
      },
      login: {
        type: "boolean",
        default: true,
        description: "Store the login.",
      },
      approvalId: {
        type: "string",
        description: "Re-seed approval.",
      },
      newWorkspace: {
        type: "boolean",
        description: "project's workspace is new: one approval creates it, owned by the approver.",
      },
      workspaceName: {
        type: "string",
        description: "With newWorkspace: its name on the approval page.",
      },
      api: API_BASE,
    },
    required: [] as string[],
  },
};

function fail(
  name: string,
  message: string,
  status: string,
  code: ErrorCode,
  hint?: string,
): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status,
    error: { code, name, message },
    ...(hint ? { hint } : {}),
  });
}

function closedLane(name: string, message: string, api: string, prefill: CreatePrefill, closedFor?: unknown, atApproval = false): string {
  const workspace = prefill.project.split("/")[0] ?? "";
  const facts = laneClosedFacts({ api, message, closedFor, prefill, subject: "project" });

  return envelope({
    ok: false,
    command: COMMAND,
    status: "lane-closed",
    error: { code: "E_PLATFORM", name, message, retry: "no" },
    value: { workspace, ...facts },
    hint: laneClosedHint({ api, message, closedFor, subject: "project", prefill, atApproval }),
  });
}

function reseedClosed(message: string, api: string, project: string): string {
  const workspace = project.split("/")[0] ?? "";

  return envelope({
    ok: false,
    command: COMMAND,
    status: "lane-closed",
    error: { code: "E_PLATFORM", name: "ReseedClosed", message, retry: "no" },
    value: { workspace, project, reseed: true, ...laneClosedFacts({ api, message, closedFor: "account" }) },
    hint: `The platform at ${api} refused replacing the source of ${project}, a project the login stored on this machine already holds: its terminal create gate covers this upload too, and this account is not open to it. Nothing was uploaded and ${project} keeps the source it has; nothing on this machine changes that.`,
  });
}

type CreateSource =
  | { kind: "template"; template: string }
  | { kind: "github"; repo: string }
  | { kind: "upload"; root: string; rootDirectory: string; defaulted: boolean; zip: Buffer; bytes: number; files: number; leftOut: { secrets: string[] }; generated?: GeneratedManifest; inline?: boolean; plan?: SourcePlan; contents?: Array<{ path: string; data: Buffer }> };

const TEMPLATE_SLUG = /^[a-z0-9][a-z0-9._-]{0,99}$/;

const UNMADE_LINK_HOURS = 24;
const CREATE_LINK_CHANNELS = new Set(["preview", "stable"]);

function createLinkChannel(channel: unknown): string {
  return typeof channel === "string" && CREATE_LINK_CHANNELS.has(channel) ? channel : "preview";
}

function unmadeLinkHours(stated: unknown): number {
  const hours = Math.floor(Math.min(Number(stated) > 0 ? Number(stated) : UNMADE_LINK_HOURS, UNMADE_LINK_HOURS));

  return Number.isInteger(hours) && hours >= 1 ? hours : UNMADE_LINK_HOURS;
}

const SHARE_NEEDS_ITS_OWN_APPROVAL =
  "No preview link rode this approval: one approval covers a link only for a project whose files are the extension itself, with no build code or package files, and this one is not. Once the first build succeeds, ask for the link with its own approval: extension_publish with channel 'preview' (the Testers channel) answers the approval page to open.";

/* @invariant A LINK THE CREATE PAGE APPROVED IS MADE BY ITS OWN CALL, ONCE
 * THE FIRST BUILD SUCCEEDS. The answer carries the approval id the platform
 * recorded and the one call that spends it, with the lifetime the page
 * printed; a link the platform refused is said as refused, never retried.
 */
function sharedOnCreate(data: Record<string, unknown>, ref: string, unplanned = false): { value: Record<string, unknown>; step: string | null; sentence: string } {
  const share = data.share && typeof data.share === "object" ? (data.share as Record<string, unknown>) : null;

  if (!share && unplanned) return { value: { share: { planned: false, code: "SHARE_NEEDS_ITS_OWN_APPROVAL", message: SHARE_NEEDS_ITS_OWN_APPROVAL } }, step: null, sentence: ` ${SHARE_NEEDS_ITS_OWN_APPROVAL}` };

  if (!share) return { value: {}, step: null, sentence: "" };

  if (share.made !== true || typeof share.approvalId !== "string") {
    const hours = unmadeLinkHours(share.ttlHours);
    const channel = createLinkChannel(share.channel);
    const ask = `extension_publish (project: '${ref}', channel: '${channel}', ttlHours: ${hours})`;
    const why = String(share.message || share.code || "the platform recorded no approval for it").trim();

    return { value: { share }, step: null, sentence: ` The preview link the approval named was not made: ${why}${/[.!?]$/.test(why) ? "" : "."} If the person still wants it, once the first build succeeds ask for it with its own approval and the same ${hours} hours: ${ask}.` };
  }

  const step = `extension_publish (project: '${ref}', channel: '${createLinkChannel(share.channel)}', ttlHours: ${Number(share.ttlHours)}, approvalId: '${share.approvalId}') once the first build succeeds`;

  return {
    value: { share },
    step,
    sentence: ` The same approval covered this: ${typeof share.sentence === "string" ? share.sentence : `A preview link to ${channelPhrase(createLinkChannel(share.channel))} of this project, open for ${Math.max(1, Math.floor(Number(share.ttlHours)) || UNMADE_LINK_HOURS)} hours.`} To make it: ${step}.`,
  };
}

/* @invariant ONE APPROVAL PAGE NAMES EVERY ACT OF THE ASK (ledger 1993). The
 * files a create sends inline and the preview link it asks for ride the
 * device start, so the page prints them beside the create and the grant
 * signs them: the create door then takes only those files, and the link is
 * approved once, for the project this create makes.
 */
function createPlanOf(source: CreateSource | null, shareLink: boolean): { plan?: DeviceCreatePlan } {
  if (source?.kind !== "upload" || !source.plan) return {};

  return { plan: { source: { ...source.plan }, ...(shareLink ? { then: { share: {} } } : {}) } };
}

function buildSettingsAsked(args: { installCommand?: string; buildCommand?: string; outputDirectory?: string; outputDirectories?: Record<string, unknown> }): boolean {
  const outputDirectory = String(args.outputDirectory || "").trim();

  return Boolean(String(args.installCommand || "").trim() || String(args.buildCommand || "").trim() || (outputDirectory && outputDirectory !== "dist/<browser>") || Object.keys(args.outputDirectories ?? {}).length);
}

function linkUnplanned(source: CreateSource, shareLink: boolean): boolean {
  return shareLink && !(source.kind === "upload" && source.plan);
}

function sourceRequired(apiBase: string, local: ProjectCreateLocal): string {
  const cwd = local.cwd();
  const createUrl = `${consoleBase(apiBase)}/new`;
  const importUrl = `${mcpOrigins(apiBase).www}${wwwImportPath()}`;

  return envelope({
    ok: false,
    command: COMMAND,
    status: "bad-request",
    error: {
      code: "E_BAD_REQUEST",
      name: "BadRequest",
      message: `Name the source: projectPath, the folder holding the extension's manifest.json (uploaded as it is, no push needed), or repo '<owner>/<repo>', a GitHub repository the platform reads the source from. Neither was given and the server's cwd (${cwd}) holds no manifest.json or extension.config.*.`,
    },
    value: { needs: "source", createUrl, importUrl },
    hint: `Call extension_project_create again with projectPath, the folder extension_create answered as projectPath (absolute, or relative to ${cwd}); the platform builds the upload on its own lane and nothing has to be pushed. A GitHub repository the approving account can read works too, with repo '<owner>/<repo>'. In a browser, the console's new project page at ${createUrl} makes a project from a template or a blank one with no repository, and the import page at ${importUrl} takes a repository.`,
  });
}

function resumeSourceRequired(deviceCode: string): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status: "bad-request",
    error: {
      code: "E_BAD_REQUEST",
      name: "SourceNotKept",
      message: "This call resumes a create by its deviceCode alone, and this server keeps no source between calls, so there is nothing to create from yet.",
    },
    value: { needs: "source", deviceCode },
    hint: `Call extension_project_create again with deviceCode "${deviceCode}" and the same project and source as the first call: projectPath, repo or template.`,
  });
}

function unstoredRootDirectory(sent: string, stored: unknown): string | null {
  if (!sent) return null;

  const row = stored && typeof stored === "object" ? (stored as { rootDirectory?: unknown; deployment?: { rootDirectory?: unknown } }) : {};
  const answered = row.rootDirectory ?? row.deployment?.rootDirectory;
  const read = typeof answered === "string" ? rootDirectoryOf(answered) : "";

  return read === sent ? null : read;
}

function noManifestMessage(root: string, read: Extract<UploadSourceRead, { kind: "no-manifest" }>): string {
  const candidates = read.candidates ?? [];
  const among = candidates.length > 1 ? ` The members that hold one are ${candidates.join(", ")}.` : "";

  if (read.rootDirectory) {
    const folder = path.join(root, read.rootDirectory);

    return `rootDirectory '${read.rootDirectory}' holds no manifest.json (neither ${path.join(folder, "src", "manifest.json")} nor ${path.join(folder, "manifest.json")} exists), so nothing was uploaded. Pass rootDirectory as the folder inside projectPath that holds the extension's manifest.${among}`;
  }

  if (candidates.length > 1) {
    if (read.notWorkspace) return `${root} has no manifest.json of its own, and ${candidates.length} folders below it hold one (${candidates.join(", ")}), so which extension to build is not clear and nothing was uploaded. Call again with rootDirectory set to one of them, such as rootDirectory: '${candidates[0]}'.`;

    return `${root} is a workspace root with no manifest.json of its own, and ${candidates.length} of its members hold one (${candidates.join(", ")}), so which extension to build is not clear and nothing was uploaded. Call again with rootDirectory set to one of them, such as rootDirectory: '${candidates[0]}', to upload the whole workspace and build that member. Passing the member's folder as projectPath instead uploads that folder alone, which builds only when it imports nothing from its sibling packages.`;
  }

  if (candidates[0]) {
    return `${root} holds no manifest.json of its own; the one below it is in ${candidates[0]}, so nothing was uploaded. Call again with rootDirectory: '${candidates[0]}' to upload the whole folder and build the extension there.`;
  }

  return `${root} holds no manifest.json (neither ${path.join(root, "manifest.json")} nor ${path.join(root, "src", "manifest.json")} exists), so it is not an extension's source folder and nothing was uploaded. Pass projectPath as the folder extension_create made, or repo '<owner>/<repo>'.`;
}

function prepareUpload(root: string, defaulted: boolean, local: ProjectCreateLocal, rootDirectory = ""): { ok: true; source: Extract<CreateSource, { kind: "upload" }> } | { ok: false; answer: string } {
  const read = rootDirectory ? local.readUploadSource(root, rootDirectory) : local.readUploadSource(root);

  if (read.kind === "not-folder") {
    return {
      ok: false,
      answer: fail(
        "BadRequest",
        `projectPath ${root} is not a folder on this machine, so there is nothing to upload. Pass the folder extension_create made (absolute, or relative to the server's cwd ${local.cwd()}), or repo '<owner>/<repo>'.`,
        "bad-request",
        "E_BAD_REQUEST",
      ),
    };
  }

  if (read.kind === "no-manifest") {
    return {
      ok: false,
      answer: fail(
        read.rootDirectory ? "RootDirectoryNoManifest" : "BadRequest",
        noManifestMessage(root, read),
        "bad-request",
        "E_BAD_REQUEST",
      ),
    };
  }

  const archive = read.archive;

  if (!archive.ok) {
    if (archive.reason === "unreadable") {
      return {
        ok: false,
        answer: fail("SourceReadError", `The folder ${root} could not be read for upload (${archive.message}), so nothing was sent.`, "bad-request", "E_BAD_REQUEST"),
      };
    }

    const named = archive.biggest.map((entry) => `${entry.path} (${formatBytes(entry.bytes)})`).join(", ");

    return {
      ok: false,
      answer: envelope({
        ok: false,
        command: COMMAND,
        status: "source-too-large",
        error: {
          code: "E_BAD_REQUEST",
          name: "SourceTooLarge",
          message: `The source at ${root} zips to ${archive.atLeast ? "more than " : ""}${formatBytes(archive.bytes)}, over the ${formatBytes(archive.maxBytes)} the platform takes in one upload, so nothing was sent. The biggest entries are ${named}.`,
        },
        value: { projectPath: root, bytes: archive.bytes, maxBytes: archive.maxBytes, files: archive.files, biggest: archive.biggest },
        hint: `Leave those out (add them to .gitignore or move them out of the folder; ${SOURCE_SKIPPED_FOLDERS.join(", ")} and ${SOURCE_SKIPPED_EXTENSIONS.join(", ")} files are already left out), then call extension_project_create again. Or push the folder to a GitHub repository and pass repo '<owner>/<repo>' instead.`,
      }),
    };
  }

  return { ok: true, source: { kind: "upload", root, rootDirectory: read.rootDirectory, defaulted, zip: archive.zip, bytes: archive.bytes, files: archive.files, leftOut: archive.leftOut, ...(read.generated ? { generated: read.generated } : {}), ...(archive.contents ? { contents: archive.contents } : {}) } };
}

/* @invariant THE CODE'S DEADLINE IS PART OF THE ASK. The device code lives
 * fifteen minutes from the first call and the grant it carries dies with it,
 * so an approval given in the last minute reads as expired on the next
 * resume. On 2026-10-21 the person approved sixteen minutes in and the create
 * answered E_AUTH_EXPIRED with no project; nothing had told either side when
 * the code would die. Every pending answer names the deadline and says to
 * resume right after approving.
 */
function deadlineSentence(expiresAt: string): string {
  return codeDeadlineSentence("extension_project_create", expiresAt, " and the same arguments");
}

const REFUSABLE_PAGE = " If the page says project creation is off for the signed-in account, that account cannot approve this code; pressing Cancel this request there ends the wait at once with the platform's reason.";

const INVITED_ONLY = "Creating a project from a terminal is open to invited accounts only on this platform, so tell the person before they open the page: an account that is not invited cannot approve this code. ";

function publicCopyWords(copy: { repo: string; commit: string }): string {
  return `This creates a read-only copy of ${copy.repo} at commit ${copy.commit.slice(0, 7)}, kept on extension.dev; later pushes to ${copy.repo} do not reach it, and approving it needs no GitHub account.`;
}

async function pendingEnvelope(start: {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
  lifetime?: DeviceLifetime;
  createOpenTo?: string;
  source?: DeviceCodeStart["source"];
}, pendingFor: { apiBase: string; project: string; newWorkspace?: boolean; ref?: string; repo?: string; install?: { rootDirectory: string; workspaceRoot: string }; renewed?: boolean }, waitSeconds: unknown): Promise<string> {
  const complete = String(start.verificationUriComplete || "").trim();
  const hasCompleteLink =
    complete.length > 0 && complete !== start.verificationUri;
  const expiresAt = codeExpiryFromStart(start.expiresIn);
  rememberCodeExpiry(start.deviceCode, expiresAt);
  await kernelHook("approvalState")().rememberPendingCreate(pendingFor.apiBase, pendingFor.project, {
    userCode: start.userCode,
    verificationUri: start.verificationUri,
    ...(hasCompleteLink ? { verificationUriComplete: complete } : {}),
    expiresAt,
  });

  const copy = pendingFor.repo ? start.source : undefined;
  const built = copy ? ` ${publicCopyWords(copy)}` : pendingFor.ref ? ` It builds ${pendingFor.ref} of the repo, so tell the owner which ref before they approve.` : "";
  const fromGithub = pendingFor.repo && !copy ? ` It reads ${pendingFor.repo} from GitHub, so it is approved by a member with a GitHub account connected, and only once the extension.dev GitHub App covers ${pendingFor.repo}; a member with no GitHub connected cannot approve it.` : "";
  const [workspace = "", name = ""] = pendingFor.project.split("/");
  const what = pendingFor.newWorkspace ? `creating the workspace ${workspace} and the project ${name} in it, one page and one press` : "creating the project";
  const owner = pendingFor.newWorkspace ? ` The account that approves becomes the owner of ${workspace}.` : "";
  const message = hasCompleteLink
    ? `Open ${complete} and approve ${what} (code ${start.userCode} is pre-filled). If the page asks for a code, enter ${start.userCode} at ${start.verificationUri}.${owner} ${deadlineSentence(expiresAt)}`
    : `Open ${start.verificationUri}, enter code ${start.userCode} and approve ${what}.${owner} ${deadlineSentence(expiresAt)}`;
  const lapsed = pendingFor.renewed ? " The code this call was sent had lapsed, so this new one replaces it; nothing was made with the old one." : "";
  const installWarning = pendingFor.install ? installDirectoryWarning(pendingFor.install) : null;
  const installs = pendingFor.install?.rootDirectory ? ` Its dependencies will install in ${installDirectoryWords(installDirectoryOf(pendingFor.install))}.` : "";
  const signsIn = ` Approving also signs this machine in to the project for ${createSignInWords(start)}.`;
  const invitedOnly = start.createOpenTo === "invited" ? INVITED_ONLY : "";
  const said = `${invitedOnly}${message}${lapsed}${built}${fromGithub}${installs}${signsIn}${REFUSABLE_PAGE}`;
  const asked = deviceWait({ waitSeconds, fallbackMs: 0 });
  const warnings = [...(asked.waiting ? [firstCallWaitWarning("extension_project_create", asked.bound)] : []), ...(installWarning ? [installWarning] : [])];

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
      ...(pendingFor.renewed ? { replacedExpiredCode: true } : {}),
      ...(start.createOpenTo ? { createOpenTo: start.createOpenTo } : {}),
      ...(pendingFor.ref ? { ref: pendingFor.ref } : {}),
      ...(copy ? { publicCopy: { repo: copy.repo, commit: copy.commit } } : {}),
      ...(pendingFor.install ? { installDirectory: installDirectoryOf(pendingFor.install) } : {}),
    },
    hint: said,
    ...(warnings.length ? { warnings } : {}),
  });
}

export type ProjectCreateArgs = {
  project?: string;
  template?: string;
  repo?: string;
  rootDirectory?: string;
  workspaceRoot?: string;
  ref?: string;
  projectPath?: string;
  files?: unknown;
  shareLink?: unknown;
  projects?: unknown;
  installationId?: string;
  displayName?: string;
  description?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDirectory?: string;
  browsers?: string[];
  outputDirectories?: Record<string, unknown>;
  deviceCode?: string;
  waitSeconds?: unknown;
  login?: unknown;
  approvalId?: string;
  newWorkspace?: unknown;
  workspaceName?: string;
  api?: string;
};

async function resumedBatch(args: ProjectCreateArgs): Promise<BatchCreateArgs | string | null> {
  const deviceCode = String(args.deviceCode || "").trim();
  if (!deviceCode || String(args.project || "").trim()) return null;

  return (
    (await keptBatchArgs(args)) ??
    fail(
      "BadRequest",
      "This server keeps no list for this deviceCode: it restarted before the approval, or the code was started elsewhere. Call again with this deviceCode and the arguments of the first call (projects, or project and its source).",
      "bad-request",
      "E_BAD_REQUEST",
    )
  );
}

export async function handler(args: ProjectCreateArgs): Promise<string> {
  return createProject(args, PROJECT_CREATE_LOCAL);
}

/* @invariant A FOLDER LINKED TO A PROJECT NAMES THAT PROJECT TO ITS OWN
 * CREATE. Ledger 1737: extension_project_create {projectPath} alone refused
 * "project must be in the form '<workspace>/<project>'" for a folder every
 * other tool answered for as cezaraugusto/word-count, because the call
 * binding skips a create and the create never read the folder. A call that
 * names only projectPath takes the project the folder's stored login is for
 * (path-project.ts, the same read every bound tool makes), says so as
 * answeredFor, and runs the re-seed under the same approval as a named one.
 * A folder no stored login is for, a repo, a template or a deviceCode resume
 * still has to name the project, since a new project's name is the caller's
 * to give.
 */
function folderProject(args: ProjectCreateArgs): { project: string; via: string } | null {
  const projectPath = String(args.projectPath || "").trim();
  if (!projectPath || [args.project, args.repo, args.template, args.deviceCode].some((named) => String(named || "").trim())) return null;

  const found = optionalKernelHook("loginForPath")?.(projectPath, String(args.api || "").trim() || undefined);

  return found?.state === "match" ? { project: found.project, via: found.via } : null;
}

function answeredForFolder(answer: string, linked: { project: string; via: string }): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(answer);
  } catch {
    return answer;
  }

  if (!isEnvelope(parsed)) return answer;

  const frame = parsed as typeof parsed & { hint?: string };
  const value = frame.value && typeof frame.value === "object" && !Array.isArray(frame.value) ? (frame.value as Record<string, unknown>) : {};
  const said = `Answered for ${linked.project}, the project the folder at projectPath is linked to (its ${linked.via}).`;

  return reframed({
    ok: frame.ok,
    command: frame.command,
    status: frame.status,
    value: { answeredFor: linked.project, ...value },
    error: frame.error ?? undefined,
    warnings: frame.warnings,
    ...(frame.truncated !== undefined ? { truncated: frame.truncated } : {}),
    hint: [said, frame.hint ?? ""].filter(Boolean).join(" "),
  });
}

export async function createProject(args: ProjectCreateArgs, local: ProjectCreateLocal): Promise<string> {
  const linked = args.projects === undefined || args.projects === null ? folderProject(args) : null;
  if (linked) return answeredForFolder(await createProject({ ...args, project: linked.project }, local), linked);

  const batchArgs = args.projects !== undefined && args.projects !== null ? args : await resumedBatch(args);
  if (typeof batchArgs === "string") return batchArgs;

  if (batchArgs) {
    return createProjectBatch(batchArgs, local, (projectPath) => {
      const prepared = prepareUpload(local.uploadRoot(projectPath), false, local);

      if (prepared.ok && prepared.source.rootDirectory) {
        return {
          ok: false,
          answer: fail("BadRequest", `${prepared.source.root} is a workspace whose extension is the member '${prepared.source.rootDirectory}', and a batch create cannot name a member to build, so nothing was uploaded. Create it alone with extension_project_create (projectPath: '${prepared.source.root}').`, "bad-request", "E_BAD_REQUEST"),
        };
      }

      return prepared.ok ? { ok: true, upload: prepared.source } : prepared;
    });
  }

  const callStartedAt = Date.now();
  const project = String(args.project || "").trim();

  if (!isProjectRef(project)) {
    return fail(
      "BadRequest",
      "project must be in the form '<workspace>/<project>'.",
      "bad-request",
      "E_BAD_REQUEST",
    );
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

  const apiCheck = safeApiBase(resolveApiBase(args.api), args.api);

  if (!apiCheck.ok) {
    return fail("ConfigError", apiCheck.message, "bad-request", "E_BAD_REQUEST");
  }

  const apiBase = apiCheck.base;
  const repo = String(args.repo || "").trim();
  const projectPathArg = String(args.projectPath || "").trim();
  const template = String(args.template || "").trim().toLowerCase();

  if (template && (repo || projectPathArg)) {
    return fail(
      "BadRequest",
      "Pass one source: template copies a catalog template into a project kept on extension.dev, repo names a GitHub repository, projectPath uploads a folder.",
      "bad-request",
      "E_BAD_REQUEST",
    );
  }

  const inline = args.files === undefined || args.files === null ? null : inlineSourceArchive(args.files);

  if (inline && (template || repo || projectPathArg || String(args.rootDirectory || "").trim())) {
    return fail("BadRequest", "Pass one source: files is the whole source, so leave out template, repo, projectPath and rootDirectory.", "bad-request", "E_BAD_REQUEST");
  }

  if (inline && !inline.ok) return fail("BadRequest", `${inline.message} Nothing was sent.`, "bad-request", "E_BAD_REQUEST");

  /* @invariant FILES WITH A PLAN BUILD AS THEY ARE (ledger 1993, B1). The
   * page printed the files, so a create that carries a plan sends no install,
   * build or output setting, and one asked for here is refused before
   * anything is sent rather than dropped.
   */
  if (inline?.ok && inline.plan && buildSettingsAsked(args)) {
    return fail("BadRequest", "These files build as they are on the one approval that names them, so installCommand, buildCommand, outputDirectory and outputDirectories are left out. Nothing was sent.", "bad-request", "E_BAD_REQUEST");
  }

  if (args.shareLink === true && args.newWorkspace === true) {
    return fail("BadRequest", "shareLink rides a create in a workspace that exists; create the workspace first, or leave shareLink out and share once the project builds. Nothing was sent.", "bad-request", "E_BAD_REQUEST");
  }

  if (template && !TEMPLATE_SLUG.test(template)) {
    return fail(
      "BadRequest",
      "template must be a slug extension_templates_read lists, such as 'javascript' or 'typescript'.",
      "bad-request",
      "E_BAD_REQUEST",
    );
  }

  if (repo && projectPathArg) {
    return fail(
      "BadRequest",
      "Pass repo or projectPath, not both: projectPath uploads the folder as it is, repo names a GitHub repository the platform reads instead.",
      "bad-request",
      "E_BAD_REQUEST",
    );
  }

  if (repo && !isProjectRef(repo)) {
    return fail(
      "BadRequest",
      "repo must be in the form '<owner>/<repo>', a GitHub repository the platform reads the extension's source from; or pass projectPath to upload the folder instead.",
      "bad-request",
      "E_BAD_REQUEST",
    );
  }

  const root = readRootDirectory(args.rootDirectory);

  if (!root.ok) return fail("RootDirectoryInvalid", `${ROOT_DIRECTORY_INVALID}: no leading slash or drive and no '..' segment, such as 'examples/action'.`, "bad-request", "E_BAD_REQUEST");
  if (root.rootDirectory && template) return fail("RootDirectoryWithUpload", `${ROOT_DIRECTORY_WITH_UPLOAD}.`, "bad-request", "E_BAD_REQUEST");

  const rootDirectoryArg = root.rootDirectory;

  const workspaceRoot = readWorkspaceRoot(args.workspaceRoot, root.rootDirectory);

  if (!workspaceRoot.ok) return fail("WorkspaceRootInvalid", `${WORKSPACE_ROOT_INVALID}${root.rootDirectory ? ` ('${root.rootDirectory}')` : ""}.`, "bad-request", "E_BAD_REQUEST");
  if (workspaceRoot.workspaceRoot && !repo) return fail("WorkspaceRootWithUpload", `${WORKSPACE_ROOT_WITH_UPLOAD}.`, "bad-request", "E_BAD_REQUEST");

  const ref = readRef(args.ref);

  if (!ref.ok) return fail("RefInvalid", `${REF_INVALID}, such as 'main', 'v1.2.0' or a 40-character sha.`, "bad-request", "E_BAD_REQUEST");
  if (ref.ref && !repo) return fail("RefWithUpload", `${REF_WITH_UPLOAD}.`, "bad-request", "E_BAD_REQUEST");

  let source: CreateSource | null = inline?.ok
    ? { kind: "upload", root: "", rootDirectory: "", defaulted: false, zip: inline.zip, bytes: inline.bytes, files: inline.files, leftOut: { secrets: [] }, inline: true, contents: inline.contents, ...(inline.plan ? { plan: inline.plan } : {}) }
    : template ? { kind: "template", template } : repo ? { kind: "github", repo } : null;

  if (!source) {
    const root = local.uploadRoot(projectPathArg);

    if (root) {
      const upload = prepareUpload(root, !projectPathArg, local, repo ? "" : rootDirectoryArg);
      if (!upload.ok) return upload.answer;

      source = upload.source;
    }
  }

  const resumeDeviceCode = String(args.deviceCode || "").trim();
  const refusal = source ? null : resumeDeviceCode ? resumeSourceRequired(resumeDeviceCode) : sourceRequired(apiBase, local);
  const newWorkspace = args.newWorkspace === true;
  const workspaceName = String(args.workspaceName || "").trim();

  if (source?.kind === "upload" && !source.inline && !resumeDeviceCode && !newWorkspace) {
    const replaced = await replaceWithStoredLogin({ apiBase, project, args, source, callStartedAt }, local);
    if (replaced !== null) return replaced;
  }

  /* @invariant A FOLDER UPLOAD NAMES ITS FILES AT THE START WHEN THE PAGE
   * CAN PRINT THEM (MCP ledger 2033). A folder of an extension's own files,
   * built from its root as it is, goes to the start as the same files plan
   * an inline create sends, so the grant signs their digest; a folder the
   * page cannot print (a workspace member, a generated manifest, a framework
   * project, or one with build settings) names its source as an upload.
   */
  if (source?.kind === "upload" && !source.inline && source.contents && !source.rootDirectory && !source.generated && !newWorkspace && !buildSettingsAsked(args)) {
    const plan = sourcePlanOf(source.contents);

    if (plan) source = { ...source, plan };
  }

  const held = await local.heldCreateGrant(apiBase, resumeDeviceCode, project);

  if (held) {
    if (refusal || !source) return refusal ?? sourceRequired(apiBase, local);

    return createWithGrant({
      apiBase,
      project,
      args,
      source,
      deviceCode: resumeDeviceCode,
      callStartedAt,
      held,
      resumed: true,
      retainOnRefusal: newWorkspace,
      callBlocks: deviceWait({ waitSeconds: args.waitSeconds, fallbackMs: RESUME_POLL_MS }).waiting,
    }, local);
  }

  if (source?.kind === "upload" && !resumeDeviceCode && !newWorkspace) {
    const room = await local.readWorkspaceProjectRoom({ apiBase, workspace: project.split("/")[0] ?? "", command: COMMAND });

    if (room?.full && !(await local.findProjectByStoredLogin({ apiBase, project, command: COMMAND }))) {
      return projectLimitRefusal({ project, api: apiBase, stage: "preflight", room });
    }
  }

  let config: Awaited<ReturnType<typeof fetchLoginConfig>>;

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

  const deviceCode = String(args.deviceCode || "").trim();
  const expiresAt = deviceCode
    ? ((await kernelHook("approvalState")().pendingCreate(apiBase, project))?.expiresAt ?? codeExpiresAt(deviceCode))
    : null;
  const wait = deviceWait({ waitSeconds: args.waitSeconds, expiresAt, fallbackMs: RESUME_POLL_MS });

  const startFlow = async (renewed: boolean): Promise<string> => {
    let start: DeviceCodeStart;

    try {
      start = await local.requestDeviceCode({
        apiBase,
        path: config.deviceCodeUrl,
        project,
        ...(newWorkspace ? { workspace: project.split("/")[0], ...(workspaceName ? { workspaceName } : {}) } : {}),
        intent: newWorkspace ? "create-workspace-and-project" : "create",
        lifetime: CREATE_LOGIN_LIFETIME,
        ...(repo ? (installationId ? { boundRepo: repo } : { repo, ...(ref.ref ? { ref: ref.ref } : {}) }) : {}),
        ...(source?.kind === "template" ? { template: source.template } : {}),
        ...(source?.kind === "upload" && (newWorkspace || !source.plan) && source.contents ? { upload: uploadSummaryOf(source.contents, source.rootDirectory) } : {}),
        ...(newWorkspace ? {} : createPlanOf(source, args.shareLink === true)),
      });
    } catch (err: any) {
      const message = err?.message || "Could not start the device flow.";
      const serverSaid = typeof err?.serverMessage === "string" ? err.serverMessage.trim() : "";

      if (newWorkspace && laneClosedByServer(err, "CLI_WORKSPACE_CREATE_DISABLED")) {
        return pairLaneClosed({ api: apiBase, project, message: serverSaid || `Headless workspace creation is not open on ${apiBase} yet. (${message})`, closedFor: err?.serverClosedFor });
      }

      if (newWorkspace && err?.serverCode === "WORKSPACE_AND_PROJECT_INVALID") {
        return pairStartInvalid({ project, message: serverSaid || String(message) });
      }

      if (newWorkspace && pairIntentUnknown(err)) {
        return twoApprovalsAnswer({ api: apiBase, project, message: String(message) });
      }

      const laneClosed = laneClosedByServer(err, "CLI_PROJECT_CREATE_DISABLED");
      const serverMessage =
        typeof err?.serverMessage === "string" ? err.serverMessage.trim() : "";

      if (laneClosed) {
        return closedLane(
          "CreateStartError",
          serverMessage || `Headless project creation is not open on ${apiBase} yet. (${message})`,
          apiBase,
          { project, repo: args.repo },
          err?.serverClosedFor,
        );
      }

      return fail("CreateStartError", String(message), "create-failed", "E_PLATFORM");
    }

    if (refusal || !source) return refusal ?? sourceRequired(apiBase, local);

    const early = await pollDeviceGrant({
      apiBase,
      path: config.deviceTokenUrl,
      project,
      deviceCode: start.deviceCode,
      interval: start.interval,
      budgetMs: FIRST_CALL_BUDGET_MS,
    });

    if (!early.ok && early.reason === "pending") {
      return pendingEnvelope(start, { apiBase, project, newWorkspace, ref: ref.ref, ...(repo ? { repo, install: { rootDirectory: root.rootDirectory, workspaceRoot: workspaceRoot.workspaceRoot } } : {}), renewed }, args.waitSeconds);
    }

    return finishFromPoll(early, {
      apiBase,
      project,
      args,
      source,
      verificationUri: config.verificationUri,
      deviceCode: start.deviceCode,
      callStartedAt,
      wait: deviceWait({ waitSeconds: undefined, fallbackMs: FIRST_CALL_BUDGET_MS }),
      expiresAt: codeExpiryFromStart(start.expiresIn),
    }, local);
  };

  if (!deviceCode) return startFlow(false);

  if (refusal || !source) return refusal ?? sourceRequired(apiBase, local);

  const poll = await pollDeviceGrant({
    apiBase,
    path: config.deviceTokenUrl,
    project,
    deviceCode,
    interval: 5,
    budgetMs: wait.budgetMs,
  });

  if (!poll.ok && poll.reason === "expired") {
    await kernelHook("approvalState")().forgetPendingCreate(apiBase, project);
    forgetCodeExpiry(deviceCode);
    const found = await local.findProjectByStoredLogin({ apiBase, project, command: COMMAND });

    if (found) return createdByRead(found, source, apiBase, local, "the code this call was sent was already spent by its approval");

    return startFlow(true);
  }

  return finishFromPoll(poll, {
    apiBase,
    project,
    args,
    source,
    verificationUri: config.verificationUri,
    deviceCode,
    callStartedAt,
    wait,
    expiresAt,
  }, local);
}

async function finishFromPoll(
  poll: Awaited<ReturnType<typeof pollDeviceGrant>>,
  ctx: {
    apiBase: string;
    project: string;
    args: {
      template?: string;
      repo?: string;
      rootDirectory?: string;
      workspaceRoot?: string;
      ref?: string;
      installationId?: string;
      displayName?: string;
      description?: string;
      installCommand?: string;
      buildCommand?: string;
      outputDirectory?: string;
      browsers?: string[];
      outputDirectories?: Record<string, unknown>;
      login?: unknown;
      newWorkspace?: unknown;
      workspaceName?: string;
    };
    source: CreateSource;
    verificationUri: string;
    deviceCode: string;
    callStartedAt: number;
    wait: DeviceWait;
    expiresAt: string | null;
  },
  local: ProjectCreateLocal,
): Promise<string> {
  if (poll.ok || poll.reason !== "pending") {
    await kernelHook("approvalState")().forgetPendingCreate(ctx.apiBase, ctx.project);
    forgetCodeExpiry(ctx.deviceCode);
  }

  if (!poll.ok) {
    if (poll.reason === "pending") {
      const ranOut = waitRanOutSentence({ tool: "extension_project_create", wait: ctx.wait, expiresAt: ctx.expiresAt, extra: " and the same arguments" });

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
          ? `${ranOut} The approval page is still ${ctx.verificationUri}.${REFUSABLE_PAGE}`
          : `Still waiting for approval at ${ctx.verificationUri}; the code lives 15m from the first call and the approval dies with it. ${resumeWaitSentence("extension_project_create", ctx.expiresAt, " and the same arguments")}`,
      });
    }

    const pairRefused = ctx.args.newWorkspace === true ? pairRefusal(poll, { api: ctx.apiBase, project: ctx.project }) : null;

    if (pairRefused) return pairRefused;

    if (poll.reason === "denied") {
      if (poll.code === "CLI_PROJECT_CREATE_DISABLED") {
        return closedLane("CreateClosed", poll.message || `Headless project creation is not open on ${ctx.apiBase}.`, ctx.apiBase, { project: ctx.project, repo: ctx.args.repo }, closedForOf(poll.body), refusedAtApproval(poll.body));
      }

      if (poll.code === PROJECT_LIMIT_CODE) {
        return projectLimitRefusal({ project: ctx.project, api: ctx.apiBase, stage: refusedAtApproval(poll.body) ? "approval-page" : "create", counts: projectLimitCounts(poll.body), planUrl: (poll.body as { planUrl?: unknown } | null | undefined)?.planUrl });
      }

      return fail(
        "CreateDenied",
        `Creating the project was denied at extension.dev/device${poll.code ? ` (${poll.code})` : ""}${poll.message ? `: ${poll.message}` : "."}`,
        "create-denied",
        "E_AUTH_DENIED",
        createDeniedHint(ctx.project),
      );
    }

    if (poll.reason === "expired") {
      return fail(
        "CreateExpired",
        expiredSentence(
          "extension_project_create",
          `${poll.message || "The device code has expired or is unknown."} The code lives 15m from the first call and an approval given after that is dropped, so no project was created.`,
          " (without the old deviceCode) and the same arguments",
        ),
        "create-expired",
        "E_AUTH_EXPIRED",
        expiredHint("extension_project_create", " and the same arguments"),
      );
    }

    return fail(
      "CreateAuthError",
      poll.message || "Device authorization failed.",
      "create-failed",
      "E_AUTH_FAILED",
      poll.status === 429
        ? `The device code is still pending: call extension_project_create again with deviceCode '${ctx.deviceCode}' and the same arguments after the wait the platform asked for.`
        : `This call created no project${poll.body?.authorizationValid === false ? " and its device code is closed" : ""}. Call extension_project_create again with the same arguments and no deviceCode for a new approval URL; a sign-in does not create ${ctx.project}. If the platform refuses this name the same way again, choose another project name.`,
    );
  }

  const grant = poll.data;
  const token = String(grant.token || "").trim();
  const workspaceSlug = String(grant.workspaceSlug || "").trim();
  const projectSlug = String(grant.projectSlug || "").trim();
  const [wantWorkspace = "", wantProject = ""] = ctx.project.split("/");

  if (
    workspaceSlug.toLowerCase() !== wantWorkspace.toLowerCase() ||
    projectSlug.toLowerCase() !== wantProject.toLowerCase()
  ) {
    return fail(
      "CreateScopeError",
      `The approval was scoped to ${workspaceSlug}/${projectSlug}, not the requested ${ctx.project}. Nothing was created. Run extension_project_create again with the intended project.`,
      "create-failed",
      "E_AUTH_FAILED",
    );
  }

  const pair = pairGrantsOf(grant as Record<string, unknown>);

  if (pair) {
    return createPair({
      apiBase: ctx.apiBase,
      project: ctx.project,
      args: ctx.args,
      source: ctx.source,
      deviceCode: ctx.deviceCode,
      callStartedAt: ctx.callStartedAt,
      callBlocks: ctx.wait.waiting,
      grants: pair,
    }, local);
  }

  if (String(grant.tokenKind || "") !== "provisioning") {
    let stored: { workspaceSlug: string; projectSlug: string; expiresAt?: number } | null = null;
    let storeFailure: string | null = null;

    if (token) {
      try {
        const creds = local.persistTokenResponse({ apiBase: ctx.apiBase, project: ctx.project, data: grant as Record<string, unknown> });
        stored = { workspaceSlug: creds.workspaceSlug, projectSlug: creds.projectSlug, ...(creds.expiresAt ? { expiresAt: creds.expiresAt } : {}) };
      } catch (err) {
        storeFailure = err instanceof Error ? err.message : String(err);
      }
    }

    if (stored && ctx.source.kind === "upload" && !ctx.source.inline) {
      const replaced = await replaceWithStoredLogin({ apiBase: ctx.apiBase, project: ctx.project, args: ctx.args, source: ctx.source, callStartedAt: ctx.callStartedAt }, local);
      if (replaced !== null) return replaced;
    }

    return envelope({
      command: COMMAND,
      status: stored ? "project-exists-logged-in" : "project-exists",
      ...(stored
        ? {
            ok: true as const,
            value: {
              ...stored,
              ...(stored.expiresAt ? { expiresAtIso: new Date(stored.expiresAt * 1000).toISOString() } : {}),
              stored: true,
            },
          }
        : {
            ok: false as const,
            error: {
              code: "E_PLATFORM",
              message: `Project ${ctx.project} already exists on this host, so there is nothing to create${storeFailure ? `, and the login the platform minted for it could not be stored (${storeFailure})` : ", and the platform minted no login for it"}.`,
            },
          }),
      hint: stored
        ? `Project ${ctx.project} already exists, so nothing was created; the approval minted a login for it instead, which is now stored on this machine (no second approval is needed). Token-scoped tools can use it; extension_auth_read (action: status) shows it.`
        : `Run extension_auth_login (action: login) with project '${ctx.project}' to mint its token.`,
    });
  }

  return createWithGrant({
    apiBase: ctx.apiBase,
    project: ctx.project,
    args: ctx.args,
    source: ctx.source,
    deviceCode: ctx.deviceCode,
    callStartedAt: ctx.callStartedAt,
    held: { grant: token, grantExpiresAt: grantExpiresAt(grant as Record<string, unknown>) },
    resumed: false,
    callBlocks: ctx.wait.waiting,
  }, local);
}

/* @invariant A SECOND ARCHIVE FOR A PROJECT THIS MACHINE IS SIGNED IN TO
 * GOES UNDER THAT LOGIN, NEVER A NEW PROVISIONING GRANT. The platform mints
 * a grant only for a project that does not exist, so a re-seed asked through
 * the device flow ended in a login and no upload. When a stored login opens
 * the project, the folder is uploaded with it, the approval the platform
 * named for that tree is requested (or verified, when the call carries its
 * id), and the create door replaces the source under it. A platform that
 * does not admit a login at the upload door, or a project whose source is a
 * GitHub repository, answers the same refusal a login always got there, and
 * the call falls back to the device flow as before.
 */
const LOGIN_NOT_ADMITTED = new WeakSet<object>();

async function replaceWithStoredLogin(
  ctx: { apiBase: string; project: string; args: CreateArgs; source: CreateSource; callStartedAt: number },
  local: ProjectCreateLocal,
): Promise<string | null> {
  if (LOGIN_NOT_ADMITTED.has(ctx.args)) return null;

  const opened = await local.openStoredLogin({ command: COMMAND, project: ctx.project, api: ctx.args.api });
  if (!opened.ok) return null;

  const answer = await sendCreate(
    {
      ...ctx,
      deviceCode: "",
      held: { grant: opened.api.token, grantExpiresAt: 0 },
      resumed: false,
      callBlocks: false,
      login: opened.api,
    },
    false,
    () => undefined,
    local,
  );

  if (answer === null) LOGIN_NOT_ADMITTED.add(ctx.args);

  return answer;
}

function replaceGate(ctx: { project: string; args: CreateArgs; source: CreateSource }, api: ProjectApi, request: { action: string; scope: Record<string, string> }): ApprovalGateInput {
  const root = ctx.source.kind === "upload" ? ctx.source.root : "";

  return {
    command: COMMAND,
    action: request.action,
    scope: request.scope,
    description: `Replace the source of ${ctx.project} with the folder ${root} and build it.`,
    nextCall: { tool: COMMAND, args: { project: ctx.project, projectPath: root } },
    token: api.token,
    ref: api.ref,
    api: ctx.args.api,
    reason: "It replaces the files the project builds from, so a workspace member approves it first.",
    enabled: true,
  };
}

interface ReplaceApproval {
  approvalId: string;
  approvedBy?: string;
  given: "page-this-call-opened" | "approvalId-in-this-call" | "earlier-request";
}

/* @invariant A RE-SEED SAYS WHO APPROVED IT AND HOW, AS FAR AS THIS SERVER
 * KNOWS. The name is the approver on the platform's approval record and is
 * left out when the record names none. The page counts as opened by this call
 * only when the client was handed it inside the call (approval-elicit.ts); an
 * approvalId the caller sent, or an earlier request's approval found still
 * unspent, is said to be that (ledger 1594).
 */
function replaceApprovalSentence(approval: ReplaceApproval): string {
  const approved = approval.approvedBy ? `approved by ${approval.approvedBy}` : "approved";
  const how = {
    "page-this-call-opened": `${approved} on the approval page this call opened`,
    "approvalId-in-this-call": `${approved}; this call opened no approval page and used the approvalId it was given`,
    "earlier-request": `${approved} for an earlier request of this same change; this call opened no approval page`,
  }[approval.given];

  return ` and approval ${approval.approvalId}, which is spent (${how})`;
}

type CreateArgs = {
  shareLink?: unknown;
  template?: string;
  repo?: string;
  rootDirectory?: string;
  workspaceRoot?: string;
  ref?: string;
  installationId?: string;
  displayName?: string;
  description?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDirectory?: string;
  browsers?: string[];
  outputDirectories?: Record<string, unknown>;
  login?: unknown;
  approvalId?: string;
  newWorkspace?: unknown;
  workspaceName?: string;
  api?: string;
};

async function createWithGrant(ctx: {
  apiBase: string;
  project: string;
  args: CreateArgs;
  source: CreateSource;
  deviceCode: string;
  callStartedAt: number;
  held: HeldCreateGrant;
  resumed: boolean;
  callBlocks: boolean;
  kept?: boolean;
  retainOnRefusal?: boolean;
}, local: ProjectCreateLocal): Promise<string> {
  const [wantWorkspace = ""] = ctx.project.split("/");
  const kept =
    ctx.kept ??
    (ctx.resumed ||
      (await local.holdCreateGrant(ctx.apiBase, ctx.deviceCode, { workspace: wantWorkspace, ref: ctx.project }, ctx.held)));
  let keepGrant = false;
  const sent = await sendCreate(ctx, kept, () => {
    keepGrant = kept;
  }, local);
  const answer = sent ?? fail("CreateError", `The platform did not take the create request for ${ctx.project}.`, "create-failed", "E_PLATFORM");
  const retained = kept && ctx.retainOnRefusal === true && answerRefused(answer);

  if (!keepGrant && !retained) await local.releaseCreateGrant(ctx.apiBase, ctx.deviceCode);

  return answer;
}

/* @invariant ONE APPROVAL SPENDS ITS TWO GRANTS IN ORDER, WORKSPACE THEN
 * PROJECT, AND A PROJECT THAT FAILS LEAVES THE WORKSPACE AND A WAY BACK. The
 * project grant is held before the workspace door is asked, so a call that
 * loses the workspace answer resumes on the same deviceCode; a workspace
 * refusal releases it and sends nothing more; a project refusal after the
 * workspace exists keeps it for its fifteen minutes, so the retry needs no
 * new approval. The workspace door gets the display name the approver read,
 * or none.
 */
async function createPair(ctx: {
  apiBase: string;
  project: string;
  args: CreateArgs;
  source: CreateSource;
  deviceCode: string;
  callStartedAt: number;
  callBlocks: boolean;
  grants: PairGrants;
}, local: ProjectCreateLocal): Promise<string> {
  const [workspace = ""] = ctx.project.split("/");
  const held = ctx.grants.project;
  const kept = await local.holdCreateGrant(ctx.apiBase, ctx.deviceCode, { workspace, ref: ctx.project }, held);
  const made = await spendWorkspaceGrant({
    api: ctx.apiBase,
    project: ctx.project,
    grant: ctx.grants.workspace.grant,
    displayName: ctx.grants.workspaceName,
    owner: ctx.grants.owner,
    identity: local.identityHeaders(COMMAND),
    callStartedAt: ctx.callStartedAt,
    callBlocks: ctx.callBlocks,
  });

  if (made.kind === "refused") {
    await local.releaseCreateGrant(ctx.apiBase, ctx.deviceCode);

    return made.answer;
  }

  if (made.kind === "unsure") {
    return workspaceUnsureAnswer({ api: ctx.apiBase, project: ctx.project, why: made.why, deviceCode: ctx.deviceCode, kept, held });
  }

  const answer = await createWithGrant({
    apiBase: ctx.apiBase,
    project: ctx.project,
    args: ctx.args,
    source: ctx.source,
    deviceCode: ctx.deviceCode,
    callStartedAt: ctx.callStartedAt,
    held,
    resumed: false,
    callBlocks: ctx.callBlocks,
    kept,
    retainOnRefusal: true,
  }, local);

  return withWorkspaceMade(answer, made, { api: ctx.apiBase, project: ctx.project, deviceCode: ctx.deviceCode, retained: kept && answerRefused(answer), held });
}

async function sendCreate(
  ctx: {
    apiBase: string;
    project: string;
    args: CreateArgs;
    source: CreateSource;
    deviceCode: string;
    callStartedAt: number;
    held: HeldCreateGrant;
    resumed: boolean;
    callBlocks: boolean;
    login?: ProjectApi;
  },
  kept: boolean,
  keepGrant: () => void,
  local: ProjectCreateLocal,
): Promise<string | null> {
  const token = ctx.held.grant;
  const named = ctx.login ? projectHeader({ workspace: ctx.project.split("/")[0], project: ctx.project.split("/")[1] }) : {};
  let replaceApproval: ReplaceApproval | null = null;
  const [wantWorkspace = "", wantProject = ""] = ctx.project.split("/");
  const url = projectCreateUrl(ctx.apiBase);

  const unconfirmed = (what: string, code: ErrorCode): string => {
    keepGrant();

    return envelope({
      ok: false,
      command: COMMAND,
      status: "create-unconfirmed",
      error: {
        code,
        name: "CreateUnconfirmed",
        message: `${what}, so whether ${ctx.project} now exists is unknown.`,
      },
      value: {
        project: ctx.project,
        consoleUrl: consoleBase(ctx.apiBase),
        ...(kept ? { deviceCode: ctx.deviceCode } : {}),
      },
      hint: ctx.login
        ? `The platform may still be replacing the source of ${ctx.project}. Read extension_builds_read (action: list, project: '${ctx.project}') before sending the folder again: a build of the new tree there means it landed.`
        : kept
        ? `The platform may still be finishing ${ctx.project}. Call extension_project_create again with this same deviceCode and the same arguments to learn the outcome; that call resumes without a second approval, and a new call would need one. The grant is held on this machine, readable only by this user, until ${heldUntilSentence(ctx.held)}, and with it the platform answers with this create's outcome (created, still creating, or refused) and never creates ${ctx.project} twice. ${CREATE_CEILING_SENTENCE}`
        : `Do not create it again blind: the grant could not be kept on this machine, and a second create racing the first is two builds claiming one name. Look for ${ctx.project} in the console at ${consoleBase(ctx.apiBase)}. If it is there, sign in with extension_auth_login (action: login, project: '${ctx.project}'); only if it is not, call extension_project_create again.`,
    });
  };

  const allowanceBefore = await local.readWorkspaceBuildAllowance({ apiBase: ctx.apiBase, workspace: wantWorkspace, command: COMMAND });
  let bodySource: CreateBodySource;
  let uploaded: { bytes: number; files: number } | null = null;

  if (ctx.source.kind === "template") {
    bodySource = { kind: "template", template: ctx.source.template };
  } else if (ctx.source.kind === "github") {
    const [owner = "", repoName = ""] = ctx.source.repo.split("/");
    bodySource = { kind: "github", owner, repoName, installationId: ctx.args.installationId };
  } else {
    const upload = await uploadProjectSource({ apiBase: ctx.apiBase, token, zip: ctx.source.zip, identity: { ...local.identityHeaders(COMMAND), ...named } });

    if (ctx.login && !upload.ok && upload.kind === "refused" && (upload.status === 401 || upload.code === LOGIN_NOT_ADMITTED_CODE)) return null;

    if (!upload.ok) {
      return uploadFailed(upload, { ...ctx, wantWorkspace, wantProject, kept, keepGrant, viaLogin: Boolean(ctx.login), source: ctx.source });
    }

    if (ctx.login) {
      if (!upload.receipt.replace) return null;

      const carried = String(ctx.args.approvalId || "").trim();
      const gate = await evaluateApproval({ ...replaceGate(ctx, ctx.login, upload.receipt.replace), approvalId: carried || undefined });
      if (gate.blocked) return gate.envelope;

      const approvalId = gate.approvalId || carried;

      if (approvalId) {
        replaceApproval = {
          approvalId,
          ...(gate.approver ? { approvedBy: gate.approver } : {}),
          given: approvalPageHandedHere() ? "page-this-call-opened" : carried ? "approvalId-in-this-call" : "earlier-request",
        };
      }
    }

    uploaded = { bytes: upload.receipt.bytes || ctx.source.bytes, files: upload.receipt.files || ctx.source.files };
    bodySource = { kind: "upload", uploadId: upload.receipt.uploadId };
  }

  const body = buildCreateBody({
    workspace: wantWorkspace,
    projectSlug: wantProject,
    source: bodySource,
    rootDirectory: ctx.source.kind === "upload" ? ctx.source.rootDirectory : rootDirectoryOf(ctx.args.rootDirectory),
    workspaceRoot: workspaceRootOf(ctx.args.workspaceRoot, rootDirectoryOf(ctx.args.rootDirectory)),
    ref: ctx.args.ref,
    displayName: ctx.args.displayName,
    description: ctx.args.description,
    installCommand: ctx.args.installCommand,
    buildCommand: ctx.args.buildCommand,
    outputDirectory: ctx.args.outputDirectory,
    browsers: ctx.args.browsers,
    outputDirectories: ctx.args.outputDirectories,
    ...(ctx.source.kind === "upload" && ctx.source.plan ? { asFiles: true } : {}),
  });
  const given = { ...body, ...(String(ctx.args.displayName || "").trim() ? { displayNameGiven: true } : {}) };
  const sent = ctx.login ? { ...given, project: ctx.project, ...(replaceApproval ? { approvalId: replaceApproval.approvalId } : {}) } : given;
  let res: Response;
  const deadline = createRequestDeadline(ctx.callStartedAt, ctx.callBlocks);
  const send = (signal: AbortSignal) =>
    bearerFetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...local.identityHeaders(COMMAND), ...named },
      body: JSON.stringify(sent),
      signal,
    });

  try {
    res = await send(deadline.signal);
  } catch (err: any) {
    deadline.release();
    const readBack = ctx.callBlocks ? await readBackOnce(send) : null;

    if (!readBack) {
      return unconfirmed(
        `The create request for ${ctx.project} left this machine and no answer came back (${err?.message || err})`,
        "E_NETWORK",
      );
    }

    res = readBack;
  }

  let text: string;

  try {
    text = await res.text();
  } catch (err: any) {
    return unconfirmed(
      `The platform answered ${res.status} for ${ctx.project} and the answer could not be read (${err?.message || err})`,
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

  if (String(data.code || "") === SOURCE_UPLOAD_CONSUMED_CODE) {
    const found = await local.findProjectByStoredLogin({ apiBase: ctx.apiBase, project: ctx.project, command: COMMAND });

    if (found) return createdByRead(found, ctx.source, ctx.apiBase, local);

    return unconfirmed(
      `The platform answered that the uploaded source was already consumed by an earlier create request with this grant (${String(data.message || SOURCE_UPLOAD_CONSUMED_CODE)}), so that create landed or is still running`,
      "E_PLATFORM",
    );
  }

  if (String(data.code || "") === CREATE_IN_PROGRESS_CODE) {
    const found = await local.findProjectByStoredLogin({ apiBase: ctx.apiBase, project: ctx.project, command: COMMAND });

    if (found) return createdByRead(found, ctx.source, ctx.apiBase, local);

    keepGrant();
    const waitSeconds = Number(data.retryAfterSeconds) > 0 ? Number(data.retryAfterSeconds) : 10;
    const now = Date.now();
    const age = creatingAgeAt(data, now, await local.firstSeenCreating(ctx.apiBase, ctx.deviceCode, now, kept));

    if (age.stuck) {
      const projectUrl = consoleProjectUrl({ workspace: wantWorkspace, project: wantProject }, "", ctx.apiBase);

      return envelope({
        ok: false,
        command: COMMAND,
        status: "create-stuck",
        error: {
          code: "E_CREATE_STUCK",
          name: "CreateStuck",
          message: `The platform has reported ${ctx.project} as still creating for ${creatingForWords(age.seconds)} (since ${age.startedAtIso}), past the ${CREATE_STUCK_MINUTES}-minute ceiling, so this create looks stuck. ${ctx.project} may already exist: the platform took the request and only its outcome is missing.`,
        },
        value: {
          project: ctx.project,
          retryAfterSeconds: waitSeconds,
          creatingForSeconds: age.seconds,
          startedAt: age.startedAtIso,
          consoleUrl: projectUrl,
          ...(kept ? { deviceCode: ctx.deviceCode } : {}),
          nextSteps: [`extension_auth_login (action: login, project: '${ctx.project}')`, projectUrl],
        },
        hint: `Run extension_auth_login (action: login, project: '${ctx.project}'): it succeeds when the project exists, and then the project is ready. Or open ${projectUrl} to see whether it is there. To keep waiting instead, call extension_project_create again with this same deviceCode in ${ruleDuration(waitSeconds * 1000, { sentence: true })}${kept ? `; the grant stays held until ${heldUntilSentence(ctx.held)}` : ""}.`,
      });
    }

    return envelope({
      ok: true,
      command: COMMAND,
      status: "creating",
      value: {
        project: ctx.project,
        retryAfterSeconds: waitSeconds,
        creatingForSeconds: age.seconds,
        startedAt: age.startedAtIso,
        ...(kept ? { deviceCode: ctx.deviceCode } : {}),
      },
      hint: kept
        ? `The platform has been creating ${ctx.project} for ${creatingForWords(age.seconds)} (since ${age.startedAtIso}) from the earlier request with this grant, and started nothing new. Call extension_project_create again with this same deviceCode and the same arguments in ${ruleDuration(waitSeconds * 1000, { sentence: true })} to read the outcome; no new approval is needed while the grant lasts (until ${heldUntilSentence(ctx.held)}).`
        : `The platform is still creating ${ctx.project} from an earlier request with this grant, and started nothing new. The grant could not be kept on this machine, so look for ${ctx.project} in the console at ${consoleBase(ctx.apiBase)} in a minute.`,
    });
  }

  if (ctx.login && ctx.source.kind === "upload" && platformRequiresApproval(res, data)) {
    const asked = (data as { approvalRequest?: { action?: unknown; scope?: unknown } }).approvalRequest;

    return requestApprovalAfterRefusal(
      replaceGate(ctx, ctx.login, {
        action: String(asked?.action || "extension_project.source"),
        scope: (asked?.scope && typeof asked.scope === "object" ? asked.scope : {}) as Record<string, string>,
      }),
    );
  }

  if (!res.ok) {
    const code = String(data.code || "");

    if (sawPlatformHold(res, data)) {
      return platformHoldEnvelope({
        command: COMMAND,
        name: "CreateHeld",
        body: data,
        api: ctx.apiBase,
        value: { workspace: wantWorkspace, project: wantProject },
      });
    }

    if (code === "CLI_PROJECT_CREATE_DISABLED" && ctx.login && closedForThisAccount(data.message, closedForOf(data))) {
      return reseedClosed(String(data.message || `Headless project creation is not open on ${ctx.apiBase} yet.`), ctx.apiBase, ctx.project);
    }

    if (code === "CLI_PROJECT_CREATE_DISABLED") {
      return closedLane(
        "CreateClosed",
        String(data.message || `Headless project creation is not open on ${ctx.apiBase} yet.`),
        ctx.apiBase,
        { project: ctx.project, repo: ctx.args.repo },
        closedForOf(data),
      );
    }

    const connectUrl = String(data.connectUrl || "").trim();

    if (
      code === "INSTALLATION_ABSENT" ||
      code === "INSTALLATION_ORG_UNSUPPORTED" ||
      code === "INSTALLATION_AMBIGUOUS"
    ) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: "installation-required",
        error: {
          code: "E_PLATFORM",
          name: "InstallationRequired",
          message: String(
            data.message ||
              "The extension.dev GitHub App is not connected to that account.",
          ),
        },
        ...(connectUrl ? { value: { connectUrl } } : {}),
        hint:
          code === "INSTALLATION_AMBIGUOUS"
            ? "The approving account holds more than one installation of the extension.dev GitHub App, so this lane cannot pick one; create the project in the console this once. Nothing was created."
            : `${connectUrl ? `Open ${connectUrl} to connect the extension.dev GitHub App` : "Connect the extension.dev GitHub App to the approving account"}, then start a new extension_project_create call (this device code is spent). Nothing was created.${code === "INSTALLATION_ABSENT" ? " Only someone who can install GitHub Apps on the repository's owner can add it. A public repository is copied at the start instead, read-only at one commit and with no GitHub App, so if this one is public, a new extension_project_create call with the same repo binds that copy. For a private repository you do not own, fork it into an account the App covers and create from the fork, or clone it and pass the folder as projectPath, which uploads it with no GitHub App." : ""}`,
      });
    }

    if (code === "PROJECT_EXISTS") {
      local.rememberCreatedProject(ctx.apiBase, ctx.project);

      return envelope({
        ok: false,
        command: COMMAND,
        status: "project-exists",
        error: {
          code: "E_PLATFORM",
          message: String(data.message || `Project ${ctx.project} already exists.`),
        },
        hint:
          ctx.source.kind === "upload"
            ? `Project ${ctx.project} exists and was not re-seeded from this upload: the platform re-seeds from a new archive only a project whose source was uploaded. Run extension_auth_login (action: login) with project '${ctx.project}'; extension_builds_act (action: rebuild, project: '${ctx.project}') builds it again from the source it holds.`
            : `Run extension_auth_login (action: login) with project '${ctx.project}'. extension_builds_act (action: rebuild, project: '${ctx.project}') builds its head again without a push.`,
      });
    }

    if (answerIsUnknownOutcome(res.status, data)) {
      return unconfirmed(
        `The create request for ${ctx.project} got a ${res.status} with no platform code, which is an answer from in front of the platform while the create may still be running`,
        "E_PLATFORM",
      );
    }

    if (code === PROJECT_LIMIT_CODE) {
      return projectLimitRefusal({ project: ctx.project, api: ctx.apiBase, stage: ctx.login ? "stored-login" : "create", counts: projectLimitCounts(data), planUrl: data.planUrl });
    }

    const refused = namedRefusalOf(code);

    if (refused) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: refused.status,
        value: { project: ctx.project, sayToPerson: refused.say, nextStep: refused.nextStep },
        error: {
          code: "E_PLATFORM",
          name: refused.name,
          platformCode: code,
          message: String(data.message || refused.say).slice(0, 500),
        },
        hint: refused.hint,
      });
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

  const createdAnswer = readCreatedProject(data);

  if (!createdAnswer.ok) {
    return unconfirmed(
      `The platform answered ${res.status} for ${ctx.project} but ${createdAnswer.why}`,
      "E_PLATFORM",
    );
  }

  const finalWorkspace = createdAnswer.workspaceSlug;
  const finalProject = createdAnswer.projectSlug;
  const renamed =
    finalWorkspace.toLowerCase() !== wantWorkspace.toLowerCase() ||
    finalProject.toLowerCase() !== wantProject.toLowerCase();
  const consoleUrl = consoleProjectUrl(
    { workspace: finalWorkspace, project: finalProject },
    "",
    ctx.apiBase,
  );
  const firstBuild = readFirstBuild(data);
  const reseeded = data.reseeded === true;
  const fileCounts = data.files && typeof data.files === "object" && !Array.isArray(data.files) ? (data.files as Record<string, unknown>) : {};
  const removedPaths = Array.isArray(fileCounts.removedPaths) ? fileCounts.removedPaths.filter((entry): entry is string => typeof entry === "string") : [];
  const removedPathsOmitted = Number(fileCounts.removedPathsOmitted) || 0;
  const reseedFiles = {
    written: Number(fileCounts.written) || 0,
    removed: Number(fileCounts.removed) || 0,
    ...(removedPaths.length ? { removedPaths } : {}),
    ...(removedPathsOmitted ? { removedPathsOmitted } : {}),
  };
  const shownRemoved = removedPaths.slice(0, 5);
  const unshownRemoved = removedPaths.length - shownRemoved.length + removedPathsOmitted;
  const removedNames = shownRemoved.length ? ` (${shownRemoved.join(", ")}${unshownRemoved ? `, and ${unshownRemoved} more in value.files.removedPaths` : ""})` : "";
  const buildWord = reseeded ? "build" : "first build";
  local.rememberCreatedProject(ctx.apiBase, `${finalWorkspace}/${finalProject}`);

  const unstoredRoot = !reseeded && ctx.source.kind === "upload" ? unstoredRootDirectory(ctx.source.rootDirectory, data.stored) : null;

  if (unstoredRoot !== null && ctx.source.kind === "upload") {
    const settingsUrl = consoleProjectUrl({ workspace: finalWorkspace, project: finalProject }, "settings/deployment", ctx.apiBase);

    return envelope({
      ok: false,
      command: COMMAND,
      status: "created-cannot-build",
      error: {
        code: "E_CONFIG",
        name: "RootDirectoryNotStored",
        message: `Project ${finalWorkspace}/${finalProject} exists, created from the upload of ${ctx.source.root}, but it cannot build: its manifest is in the workspace member '${ctx.source.rootDirectory}', and the platform stored ${unstoredRoot ? `'${unstoredRoot}'` : "no root directory"} for it, so every build looks for the manifest in the wrong folder.`,
      },
      value: { workspaceSlug: finalWorkspace, projectSlug: finalProject, consoleUrl, settingsUrl, rootDirectory: ctx.source.rootDirectory, storedRootDirectory: unstoredRoot },
      hint: `Set Root directory to '${ctx.source.rootDirectory}' in the project's Settings, Deployment, at ${settingsUrl}, then start a build.`,
    });
  }

  const buildsPageUrl = consoleProjectUrl(
    { workspace: finalWorkspace, project: finalProject },
    "builds",
    ctx.apiBase,
  );
  const links = linksOf([
    { kind: "project", url: consoleUrl, made: !reseeded },
    ...(firstBuild.state === "dispatched" ? [{ kind: "build" as const, url: firstBuild.buildUrl || buildsPageUrl, made: reseeded }] : []),
  ]);
  const login = local.readCreateLogin({
    data,
    apiBase: ctx.apiBase,
    project: `${finalWorkspace}/${finalProject}`,
    login: wantsCreateLogin(ctx.args.login),
  });
  const ref = `${finalWorkspace}/${finalProject}`;
  const shared = sharedOnCreate(data, ref, linkUnplanned(ctx.source, ctx.args.shareLink === true));
  const signedIn = login.login.stored || login.login.held === true;
  const planAfter = !allowanceBefore && login.login.stored
    ? await local.readWorkspaceBuildAllowance({ apiBase: ctx.apiBase, workspace: finalWorkspace, command: COMMAND })
    : null;
  const copy = ctx.source.kind === "github" ? readPublicCopySource(data.source) : null;
  const builtSha = data.ref && typeof data.ref === "object" ? String((data.ref as { sha?: unknown }).sha ?? "").trim() : "";
  const buildStep =
    firstBuild.state === "dispatched"
      ? builtSha
        ? `extension_builds_read (action: get, buildId: '${builtSha}', project: '${ref}', waitSeconds: ${WAIT_SECONDS_MAX}), which blocks until the build finishes`
        : `extension_builds_read (action: list, project: '${ref}', waitSeconds: ${WAIT_SECONDS_MAX}), which blocks until its newest build finishes`
      : ctx.source.kind !== "github"
        ? `extension_builds_read (action: list, project: '${ref}') until a build is listed`
        : `extension_release_read (include: ['releases'], project: '${ref}') until a build is listed`;
  const uploadWords =
    ctx.source.kind === "upload"
      ? `the upload of ${ctx.source.inline ? "the files sent" : ctx.source.root} (${uploaded?.files ?? ctx.source.files} files, ${formatBytes(uploaded?.bytes ?? ctx.source.bytes)} zipped), nothing was pushed${ctx.source.generated ? `; ${ctx.source.generated.framework} (${ctx.source.generated.evidence}) was recognized, and its build generates the manifest.json` : ""}`
      : ctx.source.kind === "template"
        ? `the ${ctx.source.template} template, kept on extension.dev with no GitHub repository`
        : copy
          ? `a read-only copy of ${copy.repo} at commit ${copy.commit.slice(0, 7)}, kept on extension.dev with no GitHub link, so pushes to ${copy.repo} do not rebuild it; to change its code use extension_source_write or the console`
          : "";
  const opening = reseeded
    ? `Project ${ref} was re-seeded from ${uploadWords}: the platform wrote ${reseedFiles.written} files and removed ${reseedFiles.removed} the new archive no longer holds${removedNames}, and created nothing, since the project already existed.${reseedFiles.removed > 0 && !shownRemoved.length ? " The platform's answer counts the removed files without naming them." : ""}`
    : `Project ${ref} exists${uploadWords ? `, created from ${uploadWords}` : ""}.${data.replayed === true ? " The platform read this back from its record of the earlier create request with this grant; nothing was created twice." : ""}`;
  const act = reseeded ? "This re-seed" : "This project creation";
  const allowance = firstBuildSpendNarration({
    what:
      firstBuild.state === "dispatched"
        ? `${act}, including its ${buildWord},`
        : firstBuild.state === "withheld"
          ? `${act}, with no ${buildWord} dispatched,`
          : `${act}, and its ${buildWord} if the platform dispatched one,`,
    body: data,
    api: ctx.apiBase,
    dispatched: firstBuild.state === "dispatched",
    before: isUnlimitedAllowance(planAfter) ? planAfter : allowanceBefore,
  });
  const install = { rootDirectory: rootDirectoryOf(ctx.args.rootDirectory), workspaceRoot: workspaceRootOf(ctx.args.workspaceRoot, rootDirectoryOf(ctx.args.rootDirectory)) };
  const installDirectory = ctx.source.kind === "github" ? installDirectoryOf({ ...install, answered: data.installDirectory }) : "";
  const installWarning = ctx.source.kind === "github" && installDirectory === install.rootDirectory ? installDirectoryWarning(install) : null;

  return envelope({
    ok: true,
    command: COMMAND,
    status: reseeded ? "reseeded" : "created",
    value: {
      workspaceSlug: finalWorkspace,
      projectSlug: finalProject,
      projectId: createdAnswer.projectId,
      consoleUrl,
      source: copy ? "public-copy" : ctx.source.kind,
      ...(copy ? { publicCopy: { repo: copy.repo, commit: copy.commit } } : {}),
      ...(ctx.source.kind === "github"
        ? { sourceRepo: ctx.source.repo, ...(data.ref && typeof data.ref === "object" ? { ref: data.ref } : {}), installDirectory }
        : ctx.source.kind === "template"
          ? { template: ctx.source.template }
          : { ...(ctx.source.inline ? {} : { projectPath: ctx.source.root }), uploaded: uploaded ?? { bytes: ctx.source.bytes, files: ctx.source.files }, leftOut: ctx.source.leftOut }),
      ...(reseeded ? { reseeded: true, files: reseedFiles, ...(replaceApproval ? { approval: replaceApproval } : {}) } : {}),
      outcome: recordedOutcome(reseeded ? "reseeded" : data.replayed === true ? "created-earlier" : "created"),
      ...(data.stored && typeof data.stored === "object" ? { stored: data.stored } : {}),
      links,
      login: login.login,
      firstBuild: { ...firstBuildValue(firstBuild), ...(firstBuild.state === "dispatched" ? { spent: 1 } : {}) },
      ...(allowance ? { allowance } : {}),
      ...shared.value,
      nextSteps: [
        ...(signedIn ? [] : [`extension_auth_login (action: login, project: '${ref}')`]),
        buildStep,
        ...(shared.step ? [shared.step] : []),
      ],
    },
    hint: `${opening}${installDirectory ? ` Its builds install dependencies in ${installDirectoryWords(installDirectory)}.` : ""} ${reseeded ? reseedBuildSentence(firstBuild, ref, buildsPageUrl) : firstBuildSentence(firstBuild, buildsPageUrl)} ${login.sentence} ${ctx.login ? `It ran under the stored login for ${ref}${replaceApproval ? replaceApprovalSentence(replaceApproval) : ""}; no provisioning grant was asked for, and the files` : "The provisioning grant is spent and not kept on this machine; the other files"} this tool leaves are its install id (install.json) and a note that ${ref} exists on this server (created-projects.json), so extension_auth_login does not doubt it. Next: ${
      signedIn ? "" : `extension_auth_login (action: login, project: '${ref}') to mint the project token, then `
    }${buildStep}. ${madeSentence(links)}${shared.sentence}`,
    warnings: [
      ...readPlatformNotes(data),
      ...(installWarning ? [installWarning] : []),
      ...(ctx.source.kind === "upload" && ctx.source.defaulted
        ? [`projectPath was not given, so the server's cwd ${ctx.source.root} was uploaded because it holds the extension's manifest.`]
        : []),
      ...(renamed
        ? [
            `The platform registered this project as ${finalWorkspace}/${finalProject}, not the ${ctx.project} that was asked for. Use the name it has.`,
          ]
        : []),
      ...(firstBuild.state === "dispatched" || (reseeded && firstBuild.state === "withheld" && firstBuild.reason === "already_dispatched")
        ? []
        : [
            firstBuild.state === "withheld"
              ? `No ${buildWord} was dispatched for ${finalWorkspace}/${finalProject}: ${withheldBecause(firstBuild.reason)}.`
              : `The platform did not say whether a ${buildWord} was dispatched for ${finalWorkspace}/${finalProject}.`,
          ]),
    ],
  });
}

function uploadFailed(
  upload: Exclude<SourceUploadOutcome, { ok: true }>,
  ctx: {
    apiBase: string;
    project: string;
    deviceCode: string;
    held: HeldCreateGrant;
    wantWorkspace: string;
    wantProject: string;
    kept: boolean;
    keepGrant: () => void;
    viaLogin?: boolean;
    source?: Extract<CreateSource, { kind: "upload" }>;
  },
): string {
  if (upload.kind === "refused") {
    if (sawPlatformHold(upload.res, upload.body)) {
      return platformHoldEnvelope({
        command: COMMAND,
        name: "CreateHeld",
        body: upload.body,
        api: ctx.apiBase,
        value: { workspace: ctx.wantWorkspace, project: ctx.wantProject },
      });
    }

    if (upload.code === "CLI_PROJECT_CREATE_DISABLED" && ctx.viaLogin && closedForThisAccount(upload.message, closedForOf(upload.body))) {
      return reseedClosed(upload.message, ctx.apiBase, ctx.project);
    }

    if (upload.code === "CLI_PROJECT_CREATE_DISABLED") {
      return closedLane("CreateClosed", upload.message, ctx.apiBase, { project: ctx.project }, closedForOf(upload.body));
    }
  }

  ctx.keepGrant();
  const resume = ctx.viaLogin
    ? "then call extension_project_create again with the same arguments; it runs under the stored login"
    : ctx.kept
    ? `then call extension_project_create again with this same deviceCode and the same arguments; the grant stays held on this machine until ${heldUntilSentence(ctx.held)}, so no second approval is needed`
    : "then call extension_project_create again; the grant could not be kept on this machine, so that call asks for a new approval";

  if (upload.kind === "refused" && upload.code === "SOURCE_MANIFEST_MISSING" && ctx.source?.generated) {
    const generated = ctx.source.generated;
    const built = path.join(ctx.source.root, generated.output);
    const next = `extension_project_create (project: '${ctx.project}', projectPath: '${built}'${ctx.kept && !ctx.viaLogin ? `, deviceCode: '${ctx.deviceCode}'` : ""})`;

    return envelope({
      ok: false,
      command: COMMAND,
      status: "source-refused",
      error: { code: "E_BAD_REQUEST", name: "SourceRefused", message: `The platform refused the source upload for ${ctx.project} (${upload.status} SOURCE_MANIFEST_MISSING): ${upload.message} Nothing was created. ${generatedManifestWords(ctx.source.root, generated)}.` },
      value: { project: ctx.project, status: upload.status, code: "SOURCE_MANIFEST_MISSING", framework: generated.framework, nextSteps: [next], ...(ctx.kept ? { deviceCode: ctx.deviceCode } : {}) },
      hint: `Run the project's build script on this machine, then call ${next} to upload the built folder (pass the folder its config writes to if it moves the output).${ctx.kept || ctx.viaLogin ? "" : " The grant could not be kept on this machine, so that call asks for a new approval."}`,
    });
  }

  if (upload.kind === "refused") {
    const fixable = upload.status === 400 || upload.status === 413;

    return envelope({
      ok: false,
      command: COMMAND,
      status: fixable ? "source-refused" : "create-failed",
      error: {
        code: fixable ? "E_BAD_REQUEST" : "E_PLATFORM",
        name: fixable ? "SourceRefused" : "SourceUploadError",
        message: `The platform refused the source upload for ${ctx.project} (${upload.status}${upload.code ? ` ${upload.code}` : ""}): ${upload.message} Nothing was created.`,
      },
      value: { project: ctx.project, status: upload.status, ...(upload.code ? { code: upload.code } : {}), ...(ctx.kept ? { deviceCode: ctx.deviceCode } : {}) },
      hint: fixable
        ? `Fix the folder the message names (leave the entry out, or add it to .gitignore), ${resume}.`
        : `Nothing left this machine but the upload, and the platform kept no project. Try once more, ${resume}.`,
    });
  }

  return envelope({
    ok: false,
    command: COMMAND,
    status: "upload-failed",
    error: {
      code: upload.kind === "network" ? "E_NETWORK" : "E_PLATFORM",
      name: "SourceUploadError",
      message: `The source upload for ${ctx.project} ${upload.kind === "network" ? `did not complete (${upload.message})` : `answered ${upload.status} but could not be read (${upload.message})`}, so no create was sent and nothing was created.`,
    },
    value: { project: ctx.project, ...(ctx.kept ? { deviceCode: ctx.deviceCode } : {}) },
    hint: `Nothing was created, so a retry is safe: ${resume}.`,
  });
}

function createdByRead(found: ProjectFoundByRead, source: CreateSource, apiBase: string, local: ProjectCreateLocal, said = "the platform still answers this grant's request as creating"): string {
  const ref = `${found.workspaceSlug}/${found.projectSlug}`;
  local.rememberCreatedProject(apiBase, ref);
  const consoleUrl = consoleProjectUrl({ workspace: found.workspaceSlug, project: found.projectSlug }, "", apiBase);
  const links = linksOf([{ kind: "project", url: consoleUrl, made: true }]);
  const login: CreateLogin = { stored: false, project: ref, reason: "confirmed-by-read" };

  return envelope({
    ok: true,
    command: COMMAND,
    status: "created",
    value: {
      workspaceSlug: found.workspaceSlug,
      projectSlug: found.projectSlug,
      projectId: found.projectId,
      consoleUrl,
      source: source.kind,
      ...(source.kind === "github" ? { sourceRepo: source.repo } : source.kind === "template" ? { template: source.template } : source.inline ? {} : { projectPath: source.root }),
      confirmedBy: "project-read",
      outcome: recordedOutcome("created"),
      links,
      login,
      firstBuild: firstBuildValue({ state: "unsaid" }),
      nextSteps: [
        `extension_auth_login (action: login, project: '${ref}')`,
        `extension_release_read (include: ['releases'], project: '${ref}') until a build is listed, then extension_publish`,
      ],
    },
    hint: `Project ${ref} exists: ${said}, but a read with the stored login for ${found.readWith} finds the project, so the create landed and nothing was sent again. No token came with that read, so one more approval is needed: extension_auth_login (action: login, project: '${ref}') to mint the project token. The provisioning grant is no longer kept on this machine. ${madeSentence(links)}`,
    warnings: [`The platform did not say whether a first build was dispatched for ${ref}; its Builds page in the console shows it.`],
  });
}
