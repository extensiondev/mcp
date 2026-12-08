import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearCredentials, readCredentials } from "../lib/credentials";
import { codeDeadlineSentence, localizedStamps, resumeWaitSentence, waitRanOutSentence } from "../lib/device-wait";
import { registerKernelHooks } from "../lib/kernel-hooks";
import { rememberPendingCreate } from "../lib/pending-creates";
import { schema as authSchema } from "../tools/auth";
import { loginToProject } from "../tools/login";
import { handler as createProject, schema as createSchema } from "../tools/project-create";

const API = "https://api.test";
const PROJECT = "acme/ghost-app";
const FUTURE = Math.floor(Date.now() / 1000) + 900;

type Route = { status: number; body: unknown };

const PENDING: Route = { status: 400, body: { error: "authorization_pending" } };
const SLOW_DOWN: Route = { status: 400, body: { error: "slow_down" } };
const EXPIRED: Route = { status: 400, body: { error: "expired_token", message: "The device code has expired." } };

const GRANT: Route = {
  status: 200,
  body: { token: "provision-token", expiresAt: FUTURE, workspaceSlug: "acme", projectSlug: "ghost-app", tokenKind: "provisioning" },
};

const LOGIN_TOKEN: Route = {
  status: 200,
  body: { token: "project-token", expiresAt: FUTURE, workspaceSlug: "acme", projectSlug: "ghost-app" },
};

const CREATED = {
  success: true,
  projectId: "prj_new",
  projectSlug: "ghost-app",
  workspaceSlug: "acme",
  initialBuild: { dispatched: true },
};

function platform(routes: { token: Route[]; create?: Route; interval?: number }) {
  let tokenCalls = 0;
  let codeCalls = 0;
  const tokenPolledAt: number[] = [];
  const fn = vi.fn(async (url: unknown) => {
    const href = String(url);
    const reply = (route: Route) => new Response(JSON.stringify(route.body), { status: route.status });

    if (href.endsWith("/api/cli/login/config")) {
      return reply({
        status: 200,
        body: { deviceCodeUrl: "/api/cli/device/code", deviceTokenUrl: "/api/cli/device/token", verificationUri: "https://extension.dev/device" },
      });
    }

    if (href.includes("/api/projects/resolve?")) return reply({ status: 404, body: { code: "NO_PUBLIC_PROJECT" } });

    if (href.endsWith("/api/cli/device/code")) {
      codeCalls += 1;

      return reply({
        status: 200,
        body: {
          device_code: "dev-code",
          user_code: "ABCD-1234",
          verification_uri: "https://extension.dev/device",
          verification_uri_complete: "https://extension.dev/device?code=ABCD-1234",
          interval: routes.interval ?? 30,
          expires_in: 900,
        },
      });
    }

    if (href.endsWith("/api/cli/device/token")) {
      tokenPolledAt.push(Date.now());
      const next = routes.token[Math.min(tokenCalls, routes.token.length - 1)] ?? PENDING;
      tokenCalls += 1;

      return reply(next);
    }

    if (href.endsWith("/api/cli/projects/create")) return reply(routes.create ?? { status: 200, body: CREATED });

    throw new Error(`Unexpected fetch: ${href}`);
  });

  vi.stubGlobal("fetch", fn);

  return { tokenPolls: () => tokenCalls, codeRequests: () => codeCalls, tokenPolledAt };
}

const ENV_KEYS = ["XDG_CONFIG_HOME", "EXTENSION_DEV_API_URL", "EXTENSION_DEV_TOKEN", "EXTENSION_DEV_PROJECT"];
const saved: Record<string, string | undefined> = {};
let tmp: string;

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-device-wait-"));
  process.env.XDG_CONFIG_HOME = tmp;
  process.env.EXTENSION_DEV_API_URL = API;
  delete process.env.EXTENSION_DEV_TOKEN;
  delete process.env.EXTENSION_DEV_PROJECT;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();

  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }

  fs.rmSync(tmp, { recursive: true, force: true });
});

function fakeClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

async function settle<T>(run: Promise<T>, seconds: number): Promise<T> {
  await vi.advanceTimersByTimeAsync(seconds * 1000);

  return run;
}

const create = (args: Record<string, unknown>) =>
  createProject({ project: PROJECT, repo: "acme/ghost-app-src", ...args } as never).then((out) => JSON.parse(out));

const login = (args: Record<string, unknown>) =>
  loginToProject({ project: PROJECT, ...args } as never).then((out) => JSON.parse(out));

describe("extension_project_create waits inside the call (ledger 292)", () => {
  it("answers created in the same call once the owner approves during the wait", async () => {
    const h = platform({ token: [PENDING, PENDING, GRANT] });
    fakeClock();
    const out = await settle(create({ deviceCode: "dev-code", waitSeconds: 120 }), 15);

    expect(out.status).toBe("created");
    expect(h.tokenPolls()).toBe(3);
    expect(out.value.login).toBeDefined();
  });

  it("answers authorization-pending with waitedSeconds and the seconds left when the bound passes first", async () => {
    platform({ token: [PENDING] });
    await create({});
    fakeClock();
    const out = await settle(create({ deviceCode: "dev-code", waitSeconds: 60 }), 60);

    expect(out.status).toBe("authorization-pending");
    expect(out.value.waitedSeconds).toBeGreaterThanOrEqual(50);
    expect(out.value.waitedSeconds).toBeLessThanOrEqual(60);
    expect(out.value.expiresInSeconds).toBeGreaterThan(800);
    expect(out.value.expiresInSeconds).toBeLessThanOrEqual(900);
    expect(out.value.expiresAt).toMatch(/^\d{4}-/);
    expect(out.hint).toMatch(/^Waited (under 1s|\d+s|\d+m( \d+s)?) and the owner has not approved yet/);
    expect(out.hint).toContain("call extension_project_create again with this deviceCode and the same arguments and waitSeconds");
  });

  it("clamps the wait to the code's remaining life", async () => {
    platform({ token: [PENDING] });
    rememberPendingCreate(API, PROJECT, {
      userCode: "ABCD-1234",
      verificationUri: "https://extension.dev/device",
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });

    fakeClock();
    const out = await settle(create({ deviceCode: "dev-code", waitSeconds: 900 }), 60);

    expect(out.status).toBe("authorization-pending");
    expect(out.value.waitedSeconds).toBeLessThanOrEqual(30);
    expect(out.value.expiresInSeconds).toBeLessThanOrEqual(5);
  });

  it("answers create-expired naming a new code without the old deviceCode when the code dies mid-wait", async () => {
    platform({ token: [PENDING, EXPIRED] });
    fakeClock();
    const out = await settle(create({ deviceCode: "dev-code", waitSeconds: 120 }), 10);

    expect(out.status).toBe("create-expired");
    expect(out.error.code).toBe("E_AUTH_EXPIRED");
    expect(out.error.message).toContain("a new code is needed");
    expect(out.error.message).toContain("without the old deviceCode");
  });

  it("never holds the first call, which carries the link, and says where waitSeconds applies", async () => {
    const h = platform({ token: [PENDING] });
    const out = await create({ waitSeconds: 600 });

    expect(out.status).toBe("authorization-pending");
    expect(h.tokenPolls()).toBe(1);
    expect(out.warnings[0]).toContain("waitSeconds applies to the call that carries deviceCode");
    expect(out.hint).toContain("waitSeconds: 60");
  });

  it("respects slow_down from the platform while it waits", async () => {
    const h = platform({ token: [SLOW_DOWN, PENDING, GRANT] });
    fakeClock();
    const run = create({ deviceCode: "dev-code", waitSeconds: 120 });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(h.tokenPolls()).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.tokenPolls()).toBe(2);
    const out = await settle(run, 10);

    expect(out.status).toBe("created");
    expect(h.tokenPolls()).toBe(3);
  });

  it("declares waitSeconds 0 to 900, says the call blocks, and suggests a short wait repeated under the client's tool limit", () => {
    const wait = createSchema.inputSchema.properties.waitSeconds;

    expect(wait.minimum).toBe(0);
    expect(wait.maximum).toBe(900);
    expect(wait.description).toContain("blocks");
    expect(wait.description).toContain("pass 60 to 90 and call again with the same deviceCode");
  });
});

describe("extension_auth login waits inside the call (ledger 292)", () => {
  it("answers logged-in in the same call once the owner approves during the wait", async () => {
    const h = platform({ token: [PENDING, PENDING, LOGIN_TOKEN] });
    fakeClock();
    const out = await settle(login({ deviceCode: "dev-code", waitSeconds: 120 }), 15);

    expect(out.status).toBe("logged-in");
    expect(h.tokenPolls()).toBe(3);
    expect(readCredentials({ project: PROJECT, api: API })?.token).toBe("project-token");
  });

  it("remembers the code's clock from the first call, so a resume that runs out answers the seconds left", async () => {
    platform({ token: [PENDING] });
    const first = await login({});

    expect(first.status).toBe("authorization-pending");
    expect(first.value.expiresInSeconds).toBe(900);
    expect(first.hint).toContain("waitSeconds: 60");

    fakeClock();
    const out = await settle(login({ deviceCode: "dev-code", waitSeconds: 60 }), 60);

    expect(out.status).toBe("authorization-pending");
    expect(out.value.waitedSeconds).toBeGreaterThanOrEqual(50);
    expect(out.value.expiresInSeconds).toBeGreaterThan(800);
    expect(out.value.expiresInSeconds).toBeLessThan(900);
    expect(out.hint).toMatch(/^Waited (under 1s|\d+s|\d+m( \d+s)?) and the owner has not approved yet/);
  });

  it.each([
    ["finishes the sign-in the owner approved", [PENDING, LOGIN_TOKEN], "logged-in", 1],
    ["shows the same code again while it is still pending", [PENDING, PENDING], "authorization-pending", 1],
    ["mints a new code once the held one expired", [PENDING, EXPIRED, PENDING], "authorization-pending", 2],
  ] as const)("1350: a login without deviceCode resumes this machine's pending code for the project and %s", async (_case, token, status, codes) => {
    const h = platform({ token: [...token] });
    const first = await login({});
    const again = await login({});

    expect(again.status).toBe(status);
    expect(h.codeRequests()).toBe(codes);
    if (status === "authorization-pending") expect(again.value).toMatchObject({ userCode: first.value.userCode, verificationUriComplete: first.value.verificationUriComplete });
    if (status === "logged-in") expect(readCredentials({ project: PROJECT, api: API })?.token).toBe("project-token");
  });

  it("1350: a resumed pending code honors waitSeconds and answers logged-in once the owner approves", async () => {
    const h = platform({ token: [PENDING, PENDING, PENDING, LOGIN_TOKEN], interval: 5 });
    fakeClock();
    await settle(login({}), 8);
    const out = await settle(login({ waitSeconds: 120 }), 15);

    expect(out.status).toBe("logged-in");
    expect(h.codeRequests()).toBe(1);
  });

  it("answers login-expired naming a new code without deviceCode when the code dies mid-wait", async () => {
    platform({ token: [PENDING, EXPIRED] });
    fakeClock();
    const out = await settle(login({ deviceCode: "dev-code", waitSeconds: 120 }), 10);

    expect(out.status).toBe("login-expired");
    expect(out.error.message).toContain("a new code is needed");
    expect(out.error.message).toContain("without deviceCode");
  });

  it("1788: a deviceCode polled again after it logged in answers the same login, never expired, and never a token", async () => {
    const h = platform({ token: [LOGIN_TOKEN, EXPIRED] });
    const first = await login({ deviceCode: "dev-code" });
    const stored = readCredentials({ project: PROJECT, api: API });
    const text = await loginToProject({ project: PROJECT, deviceCode: "dev-code" } as never);
    const again = JSON.parse(text);

    expect(first.status).toBe("logged-in");
    expect(again.status).toBe("logged-in");
    expect(again.value).toMatchObject({ workspaceSlug: "acme", projectSlug: "ghost-app", codeAlreadyUsed: true, expiresAt: first.value.expiresAt });
    expect(again.hint).toContain("already completed its login");
    expect(again.hint).toContain("Nothing needs approving");
    expect(text).not.toContain("project-token");
    expect(h.tokenPolls()).toBe(1);
    expect(readCredentials({ project: PROJECT, api: API })).toEqual(stored);

    clearCredentials({ project: PROJECT, api: API });
    const gone = await login({ deviceCode: "dev-code" });

    expect(gone.status).toBe("login-expired");
    expect(gone.hint).toContain("extension_auth_read");
    expect(gone.hint).not.toContain("The stored login expired");
  });

  it("1359: names the code's expiry in the machine's local time with its offset, never UTC", async () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/Sao_Paulo";

    try {
      platform({ token: [PENDING] });
      vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-11-30T12:04:00Z") });
      const out = await login({});

      expect(out.hint).toContain("the code lives until 9:19 AM GMT-3, in 15m");
      expect(out.hint).not.toContain("UTC");
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("states a code's life relative to now, with no clock, when the lane cannot know its reader's clock, and keeps the local clock otherwise", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/Sao_Paulo";
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-11-30T12:04:00Z") });
    const expiresAt = "2026-11-30T12:19:00.000Z";
    const wait = { waiting: true, bound: 30, budgetMs: 30_000, startedAt: Date.now() };
    const sentences = () => [
      codeDeadlineSentence("extension_workspace_create", expiresAt, " and the same arguments"),
      resumeWaitSentence("extension_project_create", expiresAt),
      waitRanOutSentence({ tool: "extension_project_create", wait, expiresAt }),
      waitRanOutSentence({ tool: "extension_project_create", wait, expiresAt: "2026-11-30T12:00:00.000Z" }),
    ];

    try {
      const local = sentences();

      registerKernelHooks({ readerClock: () => "relative" });
      const relative = sentences();

      expect(local.join(" ")).toContain("The code expires at 9:19 AM GMT-3");
      expect(local.join(" ")).toContain("the code lives until 9:19 AM GMT-3, in 15m");
      expect(relative[0]).toContain("The code expires in 15m and the approval dies with it.");
      expect(relative[0]).toContain("waitSeconds: 60");
      expect(relative[1]).toContain("(the code lives 15m more)");
      expect(relative[2]).toContain("The code is still live for 15m;");
      expect(relative[3]).toContain("the code's life is over");
      expect(relative.join(" ")).not.toMatch(/\d{2}:\d{2}|UTC|[+-]\d{2}\b/);
    } finally {
      registerKernelHooks({ readerClock: () => "local" });
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("1359: rewrites the lane's UTC moments in sentences to local time and leaves the fields code reads", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/Sao_Paulo";

    try {
      const now = new Date("2026-12-01T10:43:00Z");
      const lane = {
        hint: "Approve at https://x/device/approve/apr_1 before 2026-12-01T11:36:09.000Z.",
        error: { message: "The login for acme/widget expired at 2026-11-30T02:12:40.000Z (8 h 31 min ago)." },
        warnings: ["The code expires at 11:50 UTC and the approval dies with it.", "The login ends 2026-12-03 09:00 +00.", "The code lives until 11:52 AM UTC, in 9m.", "The login ends Dec 3, 9:00 AM UTC.", "The share works until Jan 2, 2027, 12:05 AM UTC."],
        value: { expiresAt: "2026-12-01T11:36:09.000Z", logs: "2026-12-01T10:00:00Z built ok", nextStep: { kind: "approve", say: "Approve before 2026-12-01T11:36:09.000Z." } },
      };
      const out = localizedStamps(lane, now);

      expect(out.hint).toBe("Approve at https://x/device/approve/apr_1 before 8:36 AM GMT-3.");
      expect(out.error.message).toBe("The login for acme/widget expired at Nov 29, 11:12 PM GMT-3 (8 h 31 min ago).");
      expect(out.warnings).toEqual(["The code expires at 8:50 AM GMT-3 and the approval dies with it.", "The login ends Dec 3, 6:00 AM GMT-3.", "The code lives until 8:52 AM GMT-3, in 9m.", "The login ends Dec 3, 6:00 AM GMT-3.", "The share works until Jan 1, 2027, 9:05 PM GMT-3."]);
      expect(out.value).toMatchObject({ expiresAt: "2026-12-01T11:36:09.000Z", logs: "2026-12-01T10:00:00Z built ok", nextStep: { say: "Approve before 8:36 AM GMT-3." } });
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("never holds the first call and says where waitSeconds applies", async () => {
    const h = platform({ token: [PENDING] });
    const out = await login({ waitSeconds: 600 });

    expect(out.status).toBe("authorization-pending");
    expect(h.tokenPolls()).toBe(1);
    expect(out.warnings.join(" ")).toContain("waitSeconds applies to the call that carries deviceCode");
  });

  it("declares waitSeconds 0 to 900 on extension_auth and says the call blocks", () => {
    const wait = (authSchema.inputSchema.properties as Record<string, { minimum?: number; maximum?: number; description?: string }>).waitSeconds!;

    expect(wait.minimum).toBe(0);
    expect(wait.maximum).toBe(900);
    expect(wait.description).toContain("blocks");
  });
});

describe("extension_project_create stores the login the create minted (ledger 293)", () => {
  const issued = { ...CREATED, tokenIssued: true, token: "project-token", expiresAt: FUTURE };

  it("stores the token as the project's login and drops the extension_auth step", async () => {
    platform({ token: [GRANT], create: { status: 200, body: issued } });
    const out = await create({ deviceCode: "dev-code" });

    expect(out.status).toBe("created");
    expect(out.value.login).toMatchObject({ stored: true, project: PROJECT });
    expect(out.value.login.expiresAt).toMatch(/^\d{4}-/);
    expect(readCredentials({ project: PROJECT, api: API })?.token).toBe("project-token");
    expect(out.value.nextSteps).toEqual([`extension_builds_read (action: list, project: '${PROJECT}', waitSeconds: 600), which blocks until its newest build finishes`]);
    expect(out.value.nextSteps.join(" ")).not.toContain("extension_auth");
    expect(out.hint).toContain("no extension_auth_login call is needed");
    expect(out.hint).not.toContain("to mint the project token");
  });

  it("says one more approval is needed when the platform answers no token on the grant", async () => {
    platform({
      token: [GRANT],
      create: { status: 200, body: { ...CREATED, tokenIssued: false, tokenCode: "PROJECT_TOKEN_NOT_ISSUED", tokenMessage: "No token on this grant." } },
    });

    const out = await create({ deviceCode: "dev-code" });

    expect(out.status).toBe("created");
    expect(out.value.login).toEqual({ stored: false, project: PROJECT, reason: "PROJECT_TOKEN_NOT_ISSUED", message: "No token on this grant." });
    expect(readCredentials({ project: PROJECT, api: API })).toBeNull();
    expect(out.value.nextSteps[0]).toContain("extension_auth_login (action: login, project: 'acme/ghost-app')");
    expect(out.hint).toContain("The platform answered no project token on this grant (PROJECT_TOKEN_NOT_ISSUED), so one more approval is needed: extension_auth_login (action: login, project: 'acme/ghost-app')");
  });

  it("answers NO_TOKEN_IN_RESPONSE for a platform that says nothing about a token", async () => {
    platform({ token: [GRANT] });
    const out = await create({ deviceCode: "dev-code" });

    expect(out.value.login).toEqual({ stored: false, project: PROJECT, reason: "NO_TOKEN_IN_RESPONSE" });
    expect(out.value.nextSteps[0]).toContain("extension_auth");
  });

  it("discards the token when login is false", async () => {
    platform({ token: [GRANT], create: { status: 200, body: issued } });
    const out = await create({ deviceCode: "dev-code", login: false });

    expect(out.value.login).toEqual({ stored: false, project: PROJECT, reason: "not-asked" });
    expect(readCredentials({ project: PROJECT, api: API })).toBeNull();
    expect(out.hint).toContain("the token the platform answered was discarded");
    expect(out.value.nextSteps[0]).toContain("extension_auth");
  });

  it("stores nothing from a replayed create, which carries no token", async () => {
    platform({ token: [GRANT], create: { status: 200, body: { ...CREATED, replayed: true } } });
    const out = await create({ deviceCode: "dev-code" });

    expect(out.value.login).toEqual({ stored: false, project: PROJECT, reason: "replayed" });
    expect(out.hint).toContain("a replay carries no token");
  });

  it("declares login as a boolean that defaults to true", () => {
    expect(createSchema.inputSchema.properties.login.type).toBe("boolean");
    expect(createSchema.inputSchema.properties.login.default).toBe(true);
    expect(createSchema.description).toContain("deviceCode and waitSeconds resume, storing the login");
  });
});
