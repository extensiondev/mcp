
import { createHash } from "node:crypto";

type Body = Record<string, unknown>;

type FixtureFile = { path: string; content: string; encoding?: "utf8" | "base64" };

const READ_LIMITS = { maxFiles: 500, maxWriteBytes: 8388608, maxReadBytes: 4194304, maxBatchFiles: 100, maxListFiles: 5000 };

const PAGED_READ_SENTENCE = "Read it in pages: GET ?list=1 answers every path with its size, encodedSize, encoding and sha256 and no content, then GET ?paths=a,b answers those files, up to 100 files and 4 MB encoded per call.";

function bytesOfFixture(file: FixtureFile): Buffer {
  return Buffer.from(file.content, file.encoding === "base64" ? "base64" : "utf8");
}

export function promoteAnswer(overrides: Body = {}): Body {
  return {
    ok: true,
    status: "ok",
    mirrorSync: { ok: true, pending: [] },
    buildId: "abc1234",
    sourceChannel: "",
    targetChannel: "beta",
    queuedBrowsers: ["chrome"],
    failedBrowsers: [],
    dispatchedAt: "2026-10-05T12:00:00.000Z",
    promotions: [
      { browser: "chrome", dispatchId: "d-1", correlation: "run-name" },
    ],
    ...overrides,
  };
}


export function submitAnswer(
  stores: string[] = ["chrome"],
  overrides: Body = {},
): Body {
  return {
    ok: true,
    projectId: "prj_1",
    buildId: "abc1234",
    channel: "stable",
    submissions: stores.map((store, index) => ({
      id: `sub-${index + 1}`,
      store,
      channel: "stable",
      buildId: "abc1234",
      version: "abc1234",
      status: "pending",
      submittedAt: "2026-10-05T12:00:00.000Z",
      workflowRunId: 1000 + index,
      workflowRunUrl: `https://github.com/extensiondev/mirror/actions/runs/${1000 + index}`,
      runCorrelation: "run-name",
      origin: "mcp",
    })),
    origin: "mcp",
    ...overrides,
  };
}

export const PUBLISH_EXPIRES_AT_EPOCH = 1791288000;

export function publishAnswer(overrides: Body = {}): Body {
  return {
    shareUrl: "https://acme.extension.dev/widget/builds/abc1234?share=tok_share",
    visibility: "private",
    buildSha: "abc1234",
    version: "1.2.0",
    builtAt: "2026-10-05T11:00:00.000Z",
    previewCommands: {
      chrome: "npx -y extension@latest preview https://registry.extension.land/acme/widget/_extension-dev/builds/abc1234/chrome.zip?t=tok_share",
    },
    token: "tok_share",
    expiresAt: PUBLISH_EXPIRES_AT_EPOCH,
    ttlHours: 168,
    ...overrides,
  };
}

export function publishAnswerWithLink(overrides: Body = {}): Body {
  const base = publishAnswer(overrides);
  const isPublic = base.visibility === "public";

  return {
    ...base,
    link: isPublic
      ? { kind: "build", url: base.shareUrl, expiresAt: null, pointsAt: "this build", audience: "public", scope: null }
      : {
          kind: "build",
          url: base.shareUrl,
          expiresAt: new Date(Number(base.expiresAt) * 1000).toISOString(),
          pointsAt: "this build",
          audience: "anyone with the link",
          scope: `build:${String(base.buildSha)}`,
        },
    projectVisibility: { value: base.visibility, source: "extension.dev project settings" },
  };
}

export function publishChannelAnswer(overrides: Body = {}): Body {
  const expiresAt = PUBLISH_EXPIRES_AT_EPOCH;
  const url = "https://acme.extension.dev/widget/preview?share=chn_share01";

  return {
    shareUrl: url,
    visibility: "private",
    buildSha: "b2b2b2b2c0ffee00000000000000000000000002",
    version: "1.2.0",
    builtAt: "2026-11-04T10:00:00.000Z",
    previewCommands: {
      chrome: "npx -y extension@latest preview https://acme.extension.dev/widget/builds/b2b2b2b2c0ffee00000000000000000000000002/chrome.zip?share=chn_share01",
    },
    token: "tok_channel",
    expiresAt,
    ttlHours: 720,
    link: {
      kind: "channel",
      url,
      id: "chn_share01",
      expiresAt: new Date(expiresAt * 1000).toISOString(),
      pointsAt: "latest in preview",
      audience: "anyone with the link",
      scope: "channel:preview",
      serves: {
        channel: "preview",
        newest: "b2b2b2b2c0ffee00000000000000000000000002",
        builds: ["b2b2b2b2c0ffee00000000000000000000000002", "a1a1a1a1c0ffee00000000000000000000000001"],
        follows: true,
      },
    },
    projectVisibility: { value: "private", source: "extension.dev project settings" },
    ...overrides,
  };
}

export const PROMOTE_ACT_LINE = "Move the Stable channel to build abc1234 in widget";
export const PROMOTE_FACTS = "Everyone on the Stable channel gets this build.";

export function approvalMintAnswer(overrides: Body = {}): Body {
  return {
    approvalId: "apr_1",
    approvalUrl: "https://www.extension.dev/device/approve/apr_1",
    status: "pending",
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    description: PROMOTE_FACTS,
    actLine: PROMOTE_ACT_LINE,
    ...overrides,
  };
}

export function approvalRecord(fingerprint: string, overrides: Body = {}): Body {
  return {
    approvalId: "apr_1",
    status: "approved",
    actLine: PROMOTE_ACT_LINE,
    fingerprint,
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    used: false,
    ...overrides,
  };
}

export function workspacePlanAnswer(overrides: Body = {}): Body {
  return {
    plan: "free",
    unlimited: false,
    month: "2026-12",
    countersReadable: true,
    billingOpen: true,
    aiTopUpOpen: true,
    ai: { generationsLeft: 20, generationsIncluded: 20 },
    limits: { projects: 2, buildsPerMonth: 25, buildBurstPerWindow: 5, buildBurstWindowMinutes: 10, unattendedBuildsPerMonth: 0, shareTtlDays: 7, safariSubmissions: 0, safariSubmissionsPeriod: "month" },
    used: { projects: 2, buildsThisMonth: 1, unattendedBuildsThisMonth: 0, sharesThisMonth: 0, safariSubmissions: 0 },
    refusals: { total: 0, byReason: {}, lastReason: null },
    ...overrides,
  };
}

export function projectLimitAnswer(overrides: Body = {}): Body {
  const message = "This workspace is on a plan that includes 2 projects, and it already has 2. Your existing projects keep working. Upgrade the workspace to add another one.";

  return { error: message, message, code: "PROJECT_LIMIT_EXCEEDED", details: { current: 2, limit: 2 }, ...overrides };
}

export function workspaceFullAtApprovalAnswer(overrides: Body = {}): Body {
  return {
    error: "access_denied",
    code: "PROJECT_LIMIT_EXCEEDED",
    message: "This workspace is on a plan that includes 2 projects, and it already has 2. Your existing projects keep working. Upgrade the workspace to add another one. Or create the project in another workspace: start again with a workspace that has room, or create a new workspace first.",
    details: { current: 2, limit: 2 },
    planUrl: "https://console.extension.dev/acme/settings/plan",
    authorizationValid: false,
    refusedAt: "approval",
    ...overrides,
  };
}

export function channelServedRefusal(overrides: Body = {}): Body {
  return {
    message: "The stable channel already serves build abc1234 on chrome, so nothing was dispatched and no approval was asked. Promote a different build, or send release notes or a new version label to change this release.",
    code: "CHANNEL_ALREADY_SERVES_BUILD",
    refusedBeforeApproval: true,
    ...overrides,
  };
}

export function versionNotHigherRefusal(overrides: Body = {}): Body {
  return {
    ok: false,
    code: "VERSION_NOT_HIGHER",
    store: "chrome",
    liveVersion: "1.4.0",
    triedVersion: "1.3.0",
    message: "The Chrome Web Store already has 1.4.0, so nothing was sent. Raise the version to 1.4.1, then build again.",
    refusedBeforeApproval: true,
    ...overrides,
  };
}

export function versionNotHigherRecord(overrides: Body = {}): Body {
  return {
    id: "sub_9c1e",
    store: "chrome",
    status: "failed",
    version: "1.3.0",
    buildId: "def5678",
    submittedAt: "2026-12-17T18:00:00.000Z",
    failureReason: "PKG_INVALID_VERSION_NUMBER: The package must have a larger version in file manifest.json than the published package 1.4.0.",
    refusal: { code: "VERSION_NOT_HIGHER", store: "chrome", liveVersion: "1.4.0", triedVersion: "1.3.0" },
    storeUrl: null,
    ...overrides,
  };
}

export function storedSourceAnswer(files: Array<{ path: string; content: string; encoding?: "utf8" | "base64" }>, overrides: Body = {}): Body {
  return {
    projectId: "prj_hosted1",
    rootDirectory: "",
    treeSha: "5e1f0c0ffee0000000000000000000000000a11c",
    totalFiles: files.length,
    limits: READ_LIMITS,
    files: files.map((file) => ({ path: file.path, size: Buffer.from(file.content, file.encoding === "base64" ? "base64" : "utf8").length, content: file.content, encoding: file.encoding ?? "utf8" })),
    ...overrides,
  };
}

export function storedSourceListing(files: FixtureFile[], overrides: Body = {}): Body {
  const listed = files.map((file) => {
    const bytes = bytesOfFixture(file);
    const encoding = file.encoding ?? "utf8";

    return { path: file.path, size: bytes.length, encodedSize: encoding === "base64" ? Math.ceil(bytes.length / 3) * 4 : bytes.length, encoding, sha256: createHash("sha256").update(bytes).digest("hex") };
  });

  return {
    projectId: "prj_hosted1",
    rootDirectory: "",
    treeSha: "5e1f0c0ffee0000000000000000000000000a11c",
    totalFiles: listed.length,
    totalEncodedBytes: listed.reduce((sum, file) => sum + file.encodedSize, 0),
    limits: READ_LIMITS,
    files: listed,
    ...overrides,
  };
}

export function storedSourcePage(files: FixtureFile[], overrides: Body = {}): Body {
  return {
    projectId: "prj_hosted1",
    treeSha: "5e1f0c0ffee0000000000000000000000000a11c",
    totalFiles: files.length,
    limits: READ_LIMITS,
    files: files.map((file) => ({ path: file.path, size: bytesOfFixture(file).length, encoding: file.encoding ?? "utf8", content: file.content })),
    ...overrides,
  };
}

export function sourceTooLargeForHosted(reason: "files" | "bytes", count = 501): Body {
  return {
    code: "SOURCE_TOO_LARGE_FOR_HOSTED",
    message: `${reason === "files" ? `This project holds ${count} files, more than the 500 one read answers.` : "This project's source is larger than the 4 MB one read answers."} ${PAGED_READ_SENTENCE}`,
    paged: { list: "?list=1", paths: "?paths=" },
  };
}

export function sourcePathsUnknown(paths: string[], treeSha: string): Body {
  return {
    code: "SOURCE_PATHS_UNKNOWN",
    message: `Not in the project's stored source: ${paths.join(", ")}. GET ?list=1 answers every path it holds under this treeSha.`,
    paths,
    treeSha,
  };
}

export function sourceApprovalRequired(sourceSha: string, overrides: Body = {}): Body {
  const scope = { build: "none", person: "acme", sourceSha };

  return {
    message: "Replace a project's uploaded source with a token needs a human approval of this exact act. Request one by posting the approvalRequest below as is to POST /api/cli/approvals, have a workspace member approve it at extension.dev, then repeat this request with its approvalId.",
    code: "APPROVAL_REQUIRED",
    approvalRequest: { action: "extension_project.source", scope, fingerprint: "fp_source" },
    uploadId: "upl_held1",
    treeSha: sourceSha,
    ...overrides,
  };
}

export function sourceWrittenAnswer(changes: { added: string[]; changed: string[]; removed: string[] }, overrides: Body = {}): Body {
  return {
    projectId: "prj_hosted1",
    uploadId: "upl_held1",
    treeSha: "a9e2c0ffee000000000000000000000000000b0b",
    written: changes.added.length + changes.changed.length,
    removed: changes.removed,
    changes: { ...changes, changedDetail: [] },
    ...overrides,
  };
}

export function shareAnswer(
  share: { artifactId: string; api: string; previewOrigin: string; expiresAt: string },
  overrides: Body = {},
): Body {
  return {
    artifactId: share.artifactId,
    kind: "dist",
    origin: "mcp",
    expiresAt: share.expiresAt,
    maxExpiresInDays: 30,
    owner: { kind: "project", workspace: "acme", project: "widget" },
    sharedBy: { via: "mcp", login: null, workspace: "acme", project: "widget", tokenId: null },
    previewUrl: `${share.previewOrigin}/?preview=${share.artifactId}`,
    zipUrl: `${share.api}/api/artifacts/${share.artifactId}/source.zip`,
    revokeUrl: `${share.api}/api/artifacts/${share.artifactId}`,
    leftOut: { secrets: [], ignored: [], count: 0 },
    liveShares: { used: 3, limit: 50 },
    ...overrides,
  };
}

export function liveSharesFullAnswer(reason: "count" | "bytes"): Body {
  return {
    message: "You already have 50 live artifacts, which is the limit of 50. Delete one you no longer need with DELETE /api/artifacts/<id>.",
    code: "QUOTA_EXCEEDED",
    quota: { reason, liveArtifacts: 50, liveBytes: 400 * 1024 * 1024, maxLiveArtifacts: 50, maxLiveBytes: 500 * 1024 * 1024 },
  };
}

export function connectSessionAnswer(overrides: Body = {}, session: Body = {}): Body {
  return {
    ok: true,
    session: {
      id: "cs_9f2c1d8e0b7a4c55",
      store: "edge",
      projectId: "prj_1",
      status: "pending",
      userCode: "WXYZ-KMNP",
      actor: "usr_owner",
      expiresAt: "2026-12-26T21:00:00.000Z",
      intervalSeconds: 5,
      values: ["credentials"],
      done: [],
      askedThrough: { verified: false },
      ...session,
    },
    ...overrides,
  };
}

export const PLATFORM_WRITERS = {
  connectSessionAnswer: "www src/app/api/projects/[projectId]/stores/[store]/connect-session/connect-session-route.handlers.ts, console slice 1: the 201 a POST answers with the session view; consoleUrl is present only for a connected app, so a CLI token reads none",
  liveSharesFullAnswer: "www src/app/api/artifacts/route.ts handlePost, the 507 a share answers when checkArtifactQuota refuses the owner's count or bytes",
  shareAnswer: "www src/app/api/artifacts/route.ts handlePost since 9c2dbe83f5, the 201 a dist share answers; liveShares counts the new share and is left out when the owner's usage could not be read",
  workspaceFullAtApprovalAnswer: "www src/app/api/cli/device/token/route.ts with workspaceFullRefusal of src/app/api/clone/core/project-cap.ts since 3dc41f216, the 403 a poll reads after the device page refused a full workspace",
  workspacePlanAnswer: "www src/app/api/workspaces/[workspaceSlug]/plan/plan-report.ts, the WorkspacePlanReport a project token of the workspace reads; the counts here are a full Free workspace",
  projectLimitAnswer: "www src/app/api/clone/core/create-project-from-upload.ts, the 429 an upload create answers at the cap; the repository create answers the same code with no details",
  promoteAnswer: "www src/app/api/projects/[projectId]/releases/releases-route.create.ts via /api/cli/release/promote",
  submitAnswer: "www src/app/api/cli/stores/submit/route.ts, one row per store, dispatched one at a time",
  publishAnswer: "www src/app/api/cli/publish/route.ts before link and projectVisibility, private project 200 with expiresAt in epoch seconds; a public project answers no token, expiresAt or ttlHours",
  publishAnswerWithLink: "www src/app/api/cli/publish/route.ts since 90907689d, the same keys plus link and projectVisibility",
  publishChannelAnswer: "www src/app/api/cli/publish/route.ts with body channel on a private project: a channel:<name> share, link.kind channel, link.serves the channel's builds from exposure.json",
  approvalMintAnswer: "www src/app/api/cli/approvals/route.ts POST since e6ef89507c, 201 mint or 200 standing: description holds only the facts the heading does not state, actLine the heading",
  channelServedRefusal: "www src/app/api/projects/[projectId]/releases/releases-route.preconditions.ts since ac04f338fd, the 409 the approvals mint answers with refusedBeforeApproval when the channel and every promoted browser already hold the build; /api/cli/release/promote answers the same body without refusedBeforeApproval",
  versionNotHigherRefusal: "www src/app/api/cli/stores/submit/route.ts since 90e55c2c6d, the 409 versionNotHigherRefusal of src/services/stores/version-not-higher.ts answers before any approval is asked for or spent, when a store holds the version or a higher one",
  versionNotHigherRecord: "www src/app/api/projects/[projectId]/stores/[store]/submissions/helpers.ts mergeStoreSubmissionSources since 90e55c2c6d, a failed record whose store answer versionNotHigherOfAnswer reads as not higher carries refusal; /api/cli/stores/submissions carries the same refusal",
  approvalRecord: "www src/app/api/cli/approvals/[approvalId]/route.ts, the record a verify reads, actLine since 8ced27ba6e and no description",
  storedSourceAnswer: "www src/app/api/projects/[projectId]/source-files/source-files-route.handlers.ts readSource, the 200 a GET answers with every file's content, utf8 or base64",
  storedSourceListing: "www source-files-route.handlers.ts listSource since 17c92a06af, the 200 GET ?list=1 answers: every path with size, encodedSize, encoding and sha256, no content",
  storedSourcePage: "www source-files-route.handlers.ts readSourcePaths since 17c92a06af, the 200 GET ?paths=a,b (or ?path=) answers with only those files and the treeSha",
  sourceTooLargeForHosted: "www source-files-route.handlers.ts readSource since 17c92a06af, the 413 a plain GET answers over 500 files or 4 MB encoded, naming ?list=1 and ?paths=",
  sourcePathsUnknown: "www source-files-route.handlers.ts readSourcePaths since 17c92a06af, the 400 ?paths= answers for a path the tree does not hold, with the tree's treeSha",
  sourceApprovalRequired: "www source-files-route.handlers.ts writeSource with gateRefusalBody of src/services/registry/approval-policy.ts: the 403 requireCliApproval answers a PUT with no approvalId, uploadId and treeSha of the held tree beside it",
  sourceWrittenAnswer: "www source-files-route.handlers.ts writeSource, the 200 a PUT answers once its approval is spent, changes from sourceFileChanges of src/services/registry/source-replace-approval.ts",
} as const;

export const AUDIENCE_NEWEST = { version: "1.4.0", buildNumber: 42, sha: "abc1234" };
export const AUDIENCE_SAFARI_CANDIDATE = { version: "1.3.0", buildNumber: 41, sha: "def5678" };

export function audienceAnswer(overrides: Body = {}): Body {
  return {
    newest: AUDIENCE_NEWEST,
    destinations: [
      { kind: "channel", id: "stable", has: AUDIENCE_SAFARI_CANDIDATE, audience: "public", nextStep: "update" },
      { kind: "channel", id: "preview", has: AUDIENCE_NEWEST, audience: "private", nextStep: "none" },
      { kind: "store", id: "chrome", connected: true, live: { version: "1.4.0" }, inReview: null, candidate: AUDIENCE_NEWEST, nextStep: "none" },
      { kind: "store", id: "firefox", connected: false, live: null, inReview: null, candidate: AUDIENCE_NEWEST, nextStep: "connect" },
      { kind: "store", id: "edge", connected: true, live: { version: "1.2.0" }, inReview: { version: "1.3.0", phase: "in-review" }, candidate: AUDIENCE_NEWEST, nextStep: "wait-for-review" },
      { kind: "store", id: "safari", connected: true, live: { version: "1.2.0" }, inReview: null, candidate: AUDIENCE_SAFARI_CANDIDATE, nextStep: "update" },
    ],
    ...overrides,
  };
}
