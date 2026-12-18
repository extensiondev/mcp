
type Body = Record<string, unknown>;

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

export const PLATFORM_WRITERS = {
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
} as const;

export const AUDIENCE_NEWEST = { version: "1.4.0", buildNumber: 42, sha: "abc1234" };
export const AUDIENCE_SAFARI_CANDIDATE = { version: "1.3.0", buildNumber: 41, sha: "def5678" };

/* GET /api/projects/{id}/auto-updates, the shape www's
 * services/projects/auto-updates.ts readAutoUpdates answers: a channel is
 * listed only while it updates automatically, every store is listed. */
export function autoUpdatesAnswer(overrides: Body = {}): Body {
  return {
    channels: [{ id: "preview", autoUpdate: true, by: "usr_owner", at: "2026-12-16T12:00:00.000Z" }],
    stores: [
      { id: "chrome", autoUpdate: true, by: "usr_owner", at: "2026-12-16T12:00:00.000Z", mode: "draft" },
      { id: "firefox", autoUpdate: false },
      { id: "edge", autoUpdate: false },
      { id: "safari", autoUpdate: false },
    ],
    ...overrides,
  };
}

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

/* value.history of the hosted lane's extension_release_read {include:
 * ["history"]}, readReleaseHistory of mcp.extension.dev's
 * server/platform/tools/release-history.ts: www's GET releases, one item per
 * browser and channel with up to five events of GET releases/{id}/events,
 * and the store releases as storeReleaseView passes them on. */
export function releaseHistoryAnswer(overrides: Body = {}): Body {
  const promoted = (n: number, browser: string) => ({ timestamp: `2026-10-11T18:0${n}:00Z`, event: `Promoted ${browser} to stable`, type: "promotion", status: "completed", actor: "cezaraugusto" });

  return {
    workspace: "cezaraugusto",
    project: "rebeccat",
    summary: { activeReleases: 1, liveChannels: 2, channels: 2 },
    storeReleases: [
      {
        id: "chrome:0.1.0.4",
        store: "chrome",
        browser: "chrome",
        version: "0.1.0.4",
        buildSha: "603fc8a",
        state: "live",
        storeWord: "PUBLISHED",
        readAt: "2026-10-12T09:00:00Z",
        source: "poll",
        submissionId: "sub_2",
        submittedAt: "2026-10-10T10:00:00Z",
        updatedAt: "2026-10-12T09:00:00Z",
        visibility: "unlisted",
        storeVersion: { packaged: "0.1.0.4", displayed: "0.1.0", source: "platform", buildNumber: 4 },
      },
    ],
    releases: [
      { id: "chrome-stable", browser: "chrome", channel: "stable", build: "603fc8a", version: "0.1.0", status: "live", rollout: "100%", createdAt: "2026-10-11T16:45:37Z", consoleUrl: "https://console.extension.dev/cezaraugusto/rebeccat/releases/chrome-stable", events: [promoted(3, "chrome")] },
      { id: "firefox-stable", browser: "firefox", channel: "stable", build: "603fc8a", version: "0.1.0", status: "live", rollout: "100%", createdAt: "2026-10-11T16:45:37Z", consoleUrl: "https://console.extension.dev/cezaraugusto/rebeccat/releases/firefox-stable", events: [promoted(4, "firefox")] },
      { id: "chrome-preview", browser: "chrome", channel: "preview", build: "5d1e2f0", version: "0.1.1", status: "pending", rollout: "0%", createdAt: "2026-10-12T08:00:00Z", consoleUrl: "https://console.extension.dev/cezaraugusto/rebeccat/releases/chrome-preview", events: [] },
    ],
    promoteReady: { read: false, needsOwner: true },
    releasesPageUrl: "https://console.extension.dev/cezaraugusto/rebeccat/releases",
    ...overrides,
  };
}
