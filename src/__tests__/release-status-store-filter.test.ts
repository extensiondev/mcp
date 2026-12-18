// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeCredentials } from "../lib/credentials";
import { envelope } from "../lib/envelope";
import { forgetForwardCredentials } from "../lib/forward-credential";
import { forgetCarriedMemory } from "../lib/forward-lane-answer";
import { forwardable } from "../lib/hosted-forwarder";
import { installPlatformKernelHooks } from "../lib/platform-kernel-hooks";
import { createToolDispatcher, type ToolModule } from "../lib/tool-dispatch";
import { readAudience } from "../lib/release-audience";
import * as audienceRead from "../tools/audience-read";
import * as releaseStatus from "../tools/release-status";
import { AUDIENCE_NEWEST, audienceAnswer, autoUpdatesAnswer, releaseHistoryAnswer } from "./fixtures/platform-answers";

installPlatformKernelHooks();

const READ_AT = "2026-11-06T12:40:00.000Z";

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

function serve(): typeof fetch {
  return (async (url: string) => {
    const at = String(url);

    if (at.endsWith("stores/health.json")) {
      const healthy = { ok: true, message: "ok", checkedAt: READ_AT };

      return jsonResponse({ updatedAt: READ_AT, stores: { chrome: healthy, firefox: healthy, edge: healthy, safari: healthy } });
    }

    return jsonResponse({ message: "not found" }, false, 404);
  }) as unknown as typeof fetch;
}

async function call(args: Record<string, unknown>) {
  const dispatch = createToolDispatcher({
    tools: [releaseStatus] as unknown as ToolModule[],
    options: { features: ["local", "platform"], noShip: false },
  });
  const frame = await dispatch({ name: "extension_release_read", internal: true, arguments: args });

  return JSON.parse(frame.content[0]?.text ?? "{}");
}

describe("extension_release_read include stores answers only the store named (ledger 443, seen again)", () => {
  let tmp: string;
  let prevXdg: string | undefined;
  let prevFetch: typeof fetch;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-release-status-store-"));
    prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = tmp;
    prevFetch = global.fetch;
    global.fetch = serve();
    writeCredentials({
      version: 1,
      token: "claims.sig",
      workspaceSlug: "cezaraugusto",
      projectSlug: "rebeccat",
      projectId: "prj_1",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      api: "https://www.extension.dev",
    });
  });

  afterEach(() => {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;

    global.fetch = prevFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("refuses a store it does not know before reading anything", async () => {
    const out = await call({ include: ["stores"], project: "cezaraugusto/rebeccat", store: "opera" });

    expect(out.status).toBe("invalid-arguments");
    expect(out.error.message).toContain("store: must be one of: chrome, firefox, edge, safari");
  });
});

describe("extension_release_read waitSeconds waits for the store's verdict in one call (ledger 1738)", () => {
  const LANE = "https://mcp.extension.dev/mcp/forward";
  const ID = "407d0950-5c1e-4d7a-9a51-0f2c3e4b5a6d";
  const ASK = { include: ["stores"], store: "firefox", submissionId: "407d0950", project: "acme/web", waitSeconds: 600 };

  const read = (status: string, state: string) => {
    const submission = { id: ID, status, version: "1.0.3", storeReview: { state, visibility: "unlisted" } };

    return JSON.parse(
      envelope({
        ok: true,
        command: "extension_release_read",
        status: "read",
        value: { stores: { workspace: "acme", project: "web", stores: [{ store: "firefox", lastSubmission: submission }], submission: { found: true, store: "firefox", submission } } },
        hint: `Submission ${ID.slice(0, 8)} reads ${status}.`,
      }),
    );
  };

  const AWAITING = read("submitted", "UNREVIEWED");
  const SIGNED = read("signed", "PUBLIC");
  const RATE_LIMITED = { ok: false, status: "rate-limited", error: { code: "E_PLATFORM", message: "Too many platform calls from this login. Try again in 40 s." }, value: { retryAfterSeconds: 40 } };

  let lane: Array<Record<string, unknown>>;

  function stubLane(answers: unknown[]): void {
    lane = [];
    vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith("/api/cli/forward/exchange")) return new Response(JSON.stringify({ access_token: "forward-1", expires_in: 600 }), { status: 200 });
      if (String(input) !== LANE) return new Response("{}", { status: 404 });

      lane.push(JSON.parse(String(init?.body)).args);

      return new Response(JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]), { status: 200 });
    });
  }

  const ask = async (args: Record<string, unknown>) => {
    const tool = forwardable(releaseStatus as unknown as ToolModule, { env: {}, version: "12.2.0", resolveLogin: () => ({ token: "device-login", ref: { workspace: "acme", project: "web" } }) });

    return JSON.parse(await tool.handler(args));
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    forgetForwardCredentials();
    forgetCarriedMemory();
  });

  it("answers the new state in the same call once Firefox signs the unlisted version", async () => {
    stubLane([AWAITING, AWAITING, SIGNED]);

    const out = await ask(ASK);

    expect(out).toMatchObject({ ok: true, status: "read" });
    expect(out.value.stores.submission.submission.status).toBe("signed");
    expect(out.value.storeWait).toEqual({ waitedSeconds: 60, changed: true, waitingOn: "firefox submission 407d0950 (submitted, the store says UNREVIEWED)" });
    expect(out.hint).toMatch(/^This call waited 1m for the store's review or signing state to change, and it changed: firefox submission 407d0950 \(signed, the store says PUBLIC\)\./);
    expect(lane.map((args) => args.waitSeconds)).toEqual([600, undefined, undefined]);
  });

  it("answers the unchanged state at the bound with the seconds waited, what it waits on and the one call that keeps waiting", async () => {
    stubLane([AWAITING]);

    const out = await ask(ASK);
    const next = `extension_release_read {"include":["stores"],"store":"firefox","submissionId":"407d0950","project":"acme/web","waitSeconds":600}`;

    expect(out).toMatchObject({ ok: true, status: "read" });
    expect(out.value.storeWait).toEqual({ waitedSeconds: 600, changed: false, waitingOn: "firefox submission 407d0950 (submitted, the store says UNREVIEWED)", nextCall: next, pollSeconds: 30 });
    expect(out.hint).toContain(`This call waited 10m for the store's review or signing state to change, reading every 30s, and it has not: firefox submission 407d0950 (submitted, the store says UNREVIEWED). To keep waiting, call ${next}.`);
    expect(lane).toHaveLength(21);
  });

  it("backs off for the seconds a rate-limited read names and keeps waiting instead of failing the call", async () => {
    stubLane([AWAITING, RATE_LIMITED, AWAITING, SIGNED]);

    const out = await ask(ASK);

    expect(out).toMatchObject({ ok: true, status: "read" });
    expect(out.value.storeWait).toMatchObject({ changed: true, waitedSeconds: 30 + 40 + 60 });
    expect(lane).toHaveLength(4);
  });
});

describe("extension_audience_read answers the platform's reconciled rows in one read, with whether each updates automatically", () => {
  let tmp: string;
  let prevXdg: string | undefined;
  let asked: string[];

  function serveAudience(answer: () => Response, updates: () => Response = () => new Response(JSON.stringify(autoUpdatesAnswer()), { status: 200 })): void {
    asked = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
      const at = String(input);
      asked.push(at);

      if (at.endsWith("/api/cli/whoami")) return new Response(JSON.stringify({ projectId: "prj_1", workspaceSlug: "cezaraugusto", projectSlug: "rebeccat" }), { status: 200 });
      if (at.endsWith("/api/projects/prj_1/audience")) return answer();
      if (at.endsWith("/api/projects/prj_1/auto-updates")) return updates();

      return new Response("{}", { status: 404 });
    });
  }

  const read = async () => JSON.parse(await readAudience({ project: "cezaraugusto/rebeccat" }));

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-release-audience-"));
    prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = tmp;
    writeCredentials({ version: 1, token: "claims.sig", workspaceSlug: "cezaraugusto", projectSlug: "rebeccat", projectId: "prj_1", expiresAt: Math.floor(Date.now() / 1000) + 3600, api: "https://www.extension.dev" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("passes every destination on as it came and names one next step per row that needs one", async () => {
    serveAudience(() => new Response(JSON.stringify(audienceAnswer()), { status: 200 }));

    const out = await read();

    const updating = new Set(["channel:preview", "store:chrome"]);

    expect(out).toMatchObject({ ok: true, status: "read", value: { workspace: "cezaraugusto", project: "rebeccat", newest: AUDIENCE_NEWEST, destinations: (audienceAnswer().destinations as Array<{ kind: string; id: string }>).map((row) => ({ ...row, autoUpdate: updating.has(`${row.kind}:${row.id}`) })) } });
    expect(asked.filter((at) => at.includes("/api/projects/"))).toEqual(["https://www.extension.dev/api/projects/prj_1/audience", "https://www.extension.dev/api/projects/prj_1/auto-updates"]);
    expect(out.hint).toContain('To move the Everyone channel (stable) from release build 1.3.0 (#41, def5678) to release build 1.4.0 (#42, abc1234), call extension_release {buildId: "abc1234", channel: "stable"}.');
    expect(out.hint).toContain('To reach Firefox Add-ons, connect it first: extension_send_to_store {action: "connect", store: "firefox"}.');
    expect(out.hint).toContain("Edge Add-ons is reviewing 1.3.0 (in-review); read it again later with extension_audience_read.");
    expect(out.hint).not.toMatch(/extension_release_read|extension_release_promote|extension_submission_read/);
    expect(out.hint).not.toMatch(/Testers channel|Chrome Web Store/);
  });

  it("sends a store the build it can take, not the newest, when the newest failed its lane", async () => {
    serveAudience(() => new Response(JSON.stringify(audienceAnswer()), { status: 200 }));

    const out = await read();

    expect(out.hint).toContain('To send release build 1.3.0 (#41, def5678) to the App Store (live: 1.2.0), call extension_send_to_store {buildSha: "def5678", browsers: ["safari"]}; the newer release build 1.4.0 (#42, abc1234) did not build for it.');
    expect(out.hint).not.toContain('buildSha: "abc1234", browsers: ["safari"]');
  });

  it("names the version to raise to and the cut that raises it when a store's live version is above the newest release build", async () => {
    const above = (live: string) => ({ kind: "store", id: "chrome", connected: true, live: { version: live }, inReview: null, candidate: AUDIENCE_NEWEST, nextStep: "raise-version" });

    serveAudience(() => new Response(JSON.stringify(audienceAnswer({ destinations: [above("1.5.2")] })), { status: 200 }));

    expect((await read()).hint).toBe('Newest release build: 1.4.0 (#42, abc1234). The Chrome Web Store already has 1.5.2. Raise the version to 1.5.3, then build again. extension_release {raiseVersion: "1.5.3"} raises it.');

    serveAudience(() => new Response(JSON.stringify(audienceAnswer({ destinations: [above("1.5.2-beta")] })), { status: 200 }));

    expect((await read()).hint).toBe('Newest release build: 1.4.0 (#42, abc1234). The Chrome Web Store already has 1.5.2-beta. Raise the version above 1.5.2-beta, then build again. extension_release {raiseVersion: "<a version above 1.5.2-beta>"} raises it.');
  });

  it("asks for a release build first when only test builds exist, since newest counts release builds alone", async () => {
    const testOnly = audienceAnswer({
      newest: null,
      destinations: [
        { kind: "channel", id: "stable", has: null, audience: "public", nextStep: "none" },
        { kind: "channel", id: "preview", has: { buildNumber: 1, sha: "aaa1111" }, audience: "private", nextStep: "none" },
      ],
    });

    serveAudience(() => new Response(JSON.stringify(testOnly), { status: 200 }));

    const out = await read();

    expect(out.hint).toBe('This project has no passing release build yet, only test builds. Make a release build first: extension_builds_act {action: "rebuild", buildEnv: "production"} builds the source the platform holds now; a test build serves the Testers channel and never a store or the Everyone channel.');
  });

  it("names the newest test build to rebuild as a release build when the platform answers it", async () => {
    const testOnly = audienceAnswer({
      newest: null,
      newestTest: { version: "0.1.0", buildNumber: 1, sha: "aaa1111" },
      destinations: [
        { kind: "channel", id: "stable", has: null, audience: "public", nextStep: "release-build-needed" },
        { kind: "channel", id: "preview", has: { buildNumber: 1, sha: "aaa1111" }, audience: "private", nextStep: "none" },
      ],
    });

    serveAudience(() => new Response(JSON.stringify(testOnly), { status: 200 }));

    const out = await read();

    expect(out.value.newestTest).toEqual({ version: "0.1.0", buildNumber: 1, sha: "aaa1111" });
    expect(out.hint).toBe('This project has no passing release build yet, only test builds. Rebuild test build 0.1.0 (#1, aaa1111) as a release build to send it to Everyone and the stores: extension_builds_act {action: "rebuild", buildId: "aaa1111", buildEnv: "production"}; if the source changed since that build, the same call without buildId builds the current source.');
  });

  it("answers an unreadable index as not ok with the Retry-After the platform named", async () => {
    serveAudience(() => new Response(JSON.stringify({ message: "Build index unreadable", code: "AUDIENCE_UNREADABLE" }), { status: 503, headers: { "retry-after": "30" } }));

    const out = await read();

    expect(out).toMatchObject({ ok: false, status: "unavailable", value: { retryAfterSeconds: 30 }, error: { code: "E_STATUS_UNAVAILABLE", platformCode: "AUDIENCE_UNREADABLE" } });
    expect(out.hint).toContain("(Retry-After: 30). Call extension_audience_read again in 30s");
  });

  it("says the platform does not serve the read yet when the route is not deployed", async () => {
    serveAudience(() => new Response("<html>404</html>", { status: 404 }));

    const out = await read();

    expect(out).toMatchObject({ ok: false, status: "not-served", error: { code: "E_NOT_IMPLEMENTED" } });
    expect(out.hint).toMatch(/^This platform does not serve the audience read yet,/);
  });

  it("answers the rows without autoUpdate, and says so, when the automatic update settings cannot be read", async () => {
    serveAudience(() => new Response(JSON.stringify(audienceAnswer()), { status: 200 }), () => new Response(JSON.stringify({ message: "down" }), { status: 503 }));

    const out = await read();

    expect(out.ok).toBe(true);
    expect(out.value.destinations).toEqual(audienceAnswer().destinations);
    expect(out.warnings).toContain("Whether each destination updates automatically could not be read just now, so no row carries autoUpdate; read again to see it.");
  });
});

describe("extension_audience_read with history: true answers the release history as one list, newest first", () => {
  const LANE = "https://mcp.extension.dev/mcp/forward";
  const OWNER_ONLY = "Whether a build is ready to promote was not read: that read needs a token minted by a workspace owner, and this login's minter is not one.";

  let lane: Array<Record<string, unknown>>;

  function stubLane(history: Record<string, unknown>): void {
    lane = [];
    vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith("/api/cli/forward/exchange")) return new Response(JSON.stringify({ access_token: "forward-1", expires_in: 600 }), { status: 200 });
      if (String(input) !== LANE) return new Response("{}", { status: 404 });

      lane.push(JSON.parse(String(init?.body)).args);

      return new Response(envelope({ ok: true, command: "extension_release_read", status: "read", value: { history }, hint: "Live in one store: chrome 0.1.0.4 live.", warnings: [OWNER_ONLY] }), { status: 200 });
    });
  }

  const ask = async (args: Record<string, unknown>) => {
    const engine = forwardable(releaseStatus as unknown as ToolModule, { env: {}, version: "13.0.0", resolveLogin: () => ({ token: "device-login", ref: { workspace: "cezaraugusto", project: "rebeccat" } }) });
    const dispatch = createToolDispatcher({ tools: [audienceRead, engine] as unknown as ToolModule[], options: { features: ["local", "platform"], noShip: false } });
    const frame = await dispatch({ name: "extension_audience_read", arguments: args });

    return JSON.parse(frame.content[0]?.text ?? "{}");
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    forgetForwardCredentials();
    forgetCarriedMemory();
  });

  it("reads the history the old extension_release_read include history read, one row per change with build, channel or store, who and when", async () => {
    stubLane(releaseHistoryAnswer());

    const out = await ask({ project: "cezaraugusto/rebeccat", history: true });

    expect(lane.map((args) => args.include)).toEqual([["history"]]);
    expect(out).toMatchObject({ ok: true, command: "extension_audience_read", status: "read", value: { workspace: "cezaraugusto", project: "rebeccat", releasesPageUrl: "https://console.extension.dev/cezaraugusto/rebeccat/releases" } });
    expect(out.value.history).toEqual([
      { at: "2026-10-12T09:00:00Z", build: { number: 4, sha: "603fc8a" }, store: "chrome", version: "0.1.0.4", event: "live", by: null },
      { at: "2026-10-12T08:00:00Z", build: { number: null, sha: "5d1e2f0" }, channel: { slug: "preview", name: "the Testers channel (preview)" }, browser: "chrome", version: "0.1.1", event: "pending", by: null },
      { at: "2026-10-11T18:04:00Z", build: { number: 4, sha: "603fc8a" }, channel: { slug: "stable", name: "the Everyone channel (stable)" }, browser: "firefox", version: "0.1.0", event: "Promoted firefox to stable, completed", by: "cezaraugusto" },
      { at: "2026-10-11T18:03:00Z", build: { number: 4, sha: "603fc8a" }, channel: { slug: "stable", name: "the Everyone channel (stable)" }, browser: "chrome", version: "0.1.0", event: "Promoted chrome to stable, completed", by: "cezaraugusto" },
    ]);

    expect(out.hint).toMatch(/^The first row is the newest change: the Chrome Web Store on build #4 \(603fc8a\), live at .+; each row after it is older\./);
    expect(out.warnings ?? []).not.toContain(OWNER_ONLY);
  });

  it("says the history is empty when no release is recorded, and reads the audience when history is left out", async () => {
    stubLane(releaseHistoryAnswer({ releases: [], storeReleases: [] }));

    const out = await ask({ project: "cezaraugusto/rebeccat", history: true });

    expect(out.value.history).toEqual([]);
    expect(out.hint).toMatch(/^No release is recorded for this project yet, so the history is empty; extension_release releases a release build to a channel\./);

    await ask({ project: "cezaraugusto/rebeccat" });

    expect(lane.map((args) => args.include)).toEqual([["history"], ["audience"]]);
  });
});
