import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { schema } from "../tools/project-create";
import {
  credentialsPath,
  listCredentials,
  readCredentials,
  writeCredentials,
} from "../lib/credentials";
import { PLATFORM_HOLD_STATUS } from "../lib/platform-hold";
import { parseBatchCreateArgs } from "../lib/project-create-batch";
import { heldBatchesPath } from "../lib/held-batches";

const API = "https://api.test";
const GRANT = "batch-grant-secret-value";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(
    typeof body === "string" ? body : JSON.stringify(body),
    { status },
  );
}

type Route = { status: number; body: unknown; headers?: Record<string, string> };
type CreateRoute = Route | "network-error" | "no-answer";

let clock = 0;

function harness(options: {
  batchOnboarding?: unknown;
  code?: Route;
  token?: Route[];
  create?: (project: string, slug: string, call: number) => CreateRoute;
  createTakesMs?: number;
  tokenTakesMs?: number;
  upload?: (call: number) => Route;
}) {
  const calls: Array<{ url: string; body: any; headers: Record<string, string>; at: number }> = [];
  let tokenCalls = 0;
  let createCalls = 0;
  let uploadCalls = 0;
  const fn = vi.fn(async (url: any, init?: RequestInit) => {
    const href = String(url);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({
      url: href,
      body,
      headers: (init?.headers ?? {}) as Record<string, string>,
      at: clock,
    });

    if (href.endsWith("/api/cli/login/config")) {
      return jsonResponse({
        deviceCodeUrl: "/api/cli/device/code",
        deviceTokenUrl: "/api/cli/device/token",
        verificationUri: "https://extension.dev/device",
        ...("batchOnboarding" in options
          ? options.batchOnboarding === undefined
            ? {}
            : { batchOnboarding: options.batchOnboarding }
          : {
              batchOnboarding: {
                createProjectsPerApproval: 10,
                loginProjectsPerApproval: 20,
              },
            }),
      });
    }

    if (href.endsWith("/api/cli/device/code")) {
      const route = options.code ?? {
        status: 200,
        body: {
          device_code: "dev-code",
          user_code: "ABCD-1234",
          verification_uri: "https://extension.dev/device",
          verification_uri_complete:
            "https://extension.dev/device?code=ABCD-1234",
          interval: 30,
          expires_in: 900,
        },
      };

      return jsonResponse(route.body, route.status);
    }

    if (href.endsWith("/api/cli/device/token")) {
      const list = options.token ?? [];
      const next = list[Math.min(tokenCalls, list.length - 1)] ?? {
        status: 400,
        body: { error: "authorization_pending" },
      };
      tokenCalls += 1;
      clock += options.tokenTakesMs ?? 0;

      return jsonResponse(next.body, next.status);
    }

    if (href.endsWith("/api/cli/projects/source")) {
      uploadCalls += 1;
      const route = options.upload?.(uploadCalls) ?? { status: 200, body: { uploadId: `upl_${uploadCalls}`, bytes: 120, files: 2, manifest: { name: "Folder", version: "1.0.0" }, expiresAt: "2027-01-01T00:00:00.000Z" } };

      return jsonResponse(route.body, route.status);
    }

    if (href.endsWith("/api/cli/projects/create")) {
      createCalls += 1;
      clock += options.createTakesMs ?? 1_000;
      const ref = String(body?.project || "");
      const slug = ref.split("/")[1] ?? "";
      const route = options.create
        ? options.create(ref, slug, createCalls)
        : created(slug);
      if (route === "network-error") throw new Error("socket hang up");

      if (route === "no-answer") {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        });
      }

      return new Response(JSON.stringify(route.body), {
        status: route.status,
        headers: route.headers,
      });
    }

    throw new Error(`Unexpected fetch: ${href}`);
  });
  vi.stubGlobal("fetch", fn);

  return {
    fn,
    calls,
    to: (suffix: string) => calls.filter((call) => call.url.endsWith(suffix)),
  };
}

function created(slug: string, extra: Record<string, unknown> = {}): Route {
  return {
    status: 200,
    body: {
      success: true,
      projectId: `prj_${slug}`,
      projectSlug: slug,
      workspaceSlug: "acme",
      idempotencyKey: `idem-${slug}`,
      initialBuild: { dispatched: true },
      tokenIssued: true,
      token: `seven-day-token-for-${slug}`,
      expiresAt: 1_900_000_000,
      ttlSeconds: 604800,
      ...extra,
    },
  };
}

function refused(status: number, code: string, extra: Record<string, unknown> = {}): Route {
  return { status, body: { message: `refused: ${code}`, code, ...extra } };
}

function grant(slugs: string[], extra: Record<string, unknown> = {}): Route {
  return {
    status: 200,
    body: {
      token: GRANT,
      expiresAt: Math.floor(clock / 1000) + 900,
      ttlSeconds: 900,
      workspaceSlug: "acme",
      projectSlugs: slugs,
      tokenKind: "provisioning",
      ...extra,
    },
  };
}

const THREE = [
  { project: "acme/alpha", repo: "octo/alpha-src" },
  { project: "acme/beta", repo: "octo/beta-src" },
  { project: "acme/gamma", repo: "octo/gamma-src" },
];
const SLUGS = ["alpha", "beta", "gamma"];

(await import("../lib/local-kernel-hooks")).installLocalKernelHooks();
let projectCreate = await import("../tools/project-create");

async function run(args: Record<string, unknown>) {
  return JSON.parse(await projectCreate.handler(args as never));
}

let tmp: string;
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  const { scratchShelf } = await import("../lib/call-memory");
  for (const shelf of ["create-sessions", "create-lists"]) scratchShelf(shelf).clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("batch create tests never reach the network");
    }),
  );

  for (const key of ["XDG_CONFIG_HOME", "EXTENSION_DEV_API_URL", "EXTENSION_DEV_TOKEN", "EXTENSION_DEV_PROJECT"]) {
    saved[key] = process.env[key];
  }

  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-batchcreate-"));
  process.env.XDG_CONFIG_HOME = tmp;
  process.env.EXTENSION_DEV_API_URL = API;
  delete process.env.EXTENSION_DEV_TOKEN;
  delete process.env.EXTENSION_DEV_PROJECT;
  clock = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("extension_project_create with projects: refusals before a device code is spent", () => {
  it.each([
    ["two workspaces", [THREE[0], { project: "globex/tool", repo: "octo/tool" }], "one workspace"],
    ["a name twice", [THREE[0], { project: "ACME/Alpha", repo: "octo/again" }], "named twice"],
    ["a name the platform would rename", [{ project: "acme/my.app", repo: "octo/app" }], "exact slug"],
    ["a slug over 48 characters", [{ project: `acme/${"p".repeat(49)}`, repo: "octo/app" }], "exact slug"],
    ["an empty list", [], "between 1 and 20"],
    ["a bare name where an entry belongs", ["acme/alpha"], "must be an object"],
    ["an entry with no source", [{ project: "acme/alpha" }], "needs projectPath"],
    ["an entry with both sources", [{ project: "acme/alpha", repo: "octo/a", projectPath: "/tmp/alpha" }], "names both repo and projectPath"],
    ["a root directory outside the repository", [{ project: "acme/alpha", repo: "octo/a", rootDirectory: "../up" }], "rootDirectory must be a relative path inside the repository"],
    ["a root directory beside a folder upload", [{ project: "acme/alpha", projectPath: "/tmp/alpha", rootDirectory: "examples/a" }], "point projectPath at that folder instead"],
    ["a workspace root that does not hold the root directory", [{ project: "acme/alpha", repo: "octo/a", rootDirectory: "apps/a", workspaceRoot: "packages" }], "workspaceRoot must be '.' for the repository root"],
    ["a workspace root beside a folder upload", [{ project: "acme/alpha", projectPath: "/tmp/alpha", workspaceRoot: "." }], "workspaceRoot applies to a repo source only"],
    ["an entry with an unknown key", [{ project: "acme/alpha", repo: "octo/a", branch: "main" }], "Unknown key 'branch'"],
    ["an entry with an unsupported browser", [{ project: "acme/alpha", repo: "octo/a", browsers: ["safari"] }], "browsers must be"],
    ["an entry whose build command is not a string", [{ project: "acme/alpha", repo: "octo/a", buildCommand: 3 }], "buildCommand must be a string"],
    ["something that is not a list", "acme/alpha", "must be an array"],
  ])("refuses %s with the reason and no network call", async (_label, projects, fragment) => {
    const { fn } = harness({});
    const out = await run({ projects });
    expect(out.ok).toBe(false);
    expect(out.status).toBe("bad-request");
    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(out.error.message).toContain(fragment);
    expect(fn).not.toHaveBeenCalled();
  });

  const entries = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      project: `acme/app-${i + 1}`,
      repo: `octo/app-${i + 1}`,
    }));

  it("refuses eleven projects against the platform's cap of ten, without chunking and without a device code", async () => {
    const h = harness({});
    const out = await run({ projects: entries(11) });

    expect(out.ok).toBe(false);
    expect(out.status).toBe("bad-request");
    expect(out.error.message).toContain("creates at most 10");
    expect(out.value).toEqual({ maxProjects: 10, listed: 11 });
    expect(out.hint).toContain("Send the first 10; the next 10 can start in a new call");
    expect(out.hint).toContain("once the hourly creation limit allows");
    expect(out.hint).toContain("limits create requests to 10 per hour");
    expect(out.hint).toContain("no device code was spent");
    expect(h.to("/api/cli/device/code")).toHaveLength(0);
    expect(h.calls.map((call) => call.url)).toEqual([`${API}/api/cli/login/config`]);
  });

  it("accepts exactly ten", async () => {
    const h = harness({});
    const out = await run({ projects: entries(10) });

    expect(parseBatchCreateArgs({ projects: entries(10) }).ok).toBe(true);
    expect(out.status).toBe("authorization-pending");
    expect(h.to("/api/cli/device/code")[0]?.body.projects).toHaveLength(10);
  });

  it("2037: names every listed project's source at the start, one entry per project", async () => {
    const h = harness({});
    const listed = entries(3);

    await run({ projects: listed });

    const sources = h.to("/api/cli/device/code")[0]?.body.sources as Record<string, { repo?: string }>;

    expect(Object.keys(sources)).toHaveLength(3);
    expect(Object.values(sources).every((source) => typeof source.repo === "string" && source.repo.includes("/"))).toBe(true);
  });

  it("takes the create cap from the platform, lower or higher than ten", async () => {
    const low = harness({ batchOnboarding: { createProjectsPerApproval: 3, loginProjectsPerApproval: 20 } });
    const refused = await run({ projects: entries(4) });
    expect(refused.status).toBe("bad-request");
    expect(refused.value.maxProjects).toBe(3);
    expect(refused.hint).toContain("Send the first 3");
    expect(low.to("/api/cli/device/code")).toHaveLength(0);

    const high = harness({ batchOnboarding: { createProjectsPerApproval: 20, loginProjectsPerApproval: 20 } });
    const taken = await run({ projects: entries(11) });
    expect(taken.status).toBe("authorization-pending");
    expect(high.to("/api/cli/device/code")[0]?.body.projects).toHaveLength(11);
  });

  it.each([
    ["a missing number", {}],
    ["zero", { createProjectsPerApproval: 0 }],
    ["a negative number", { createProjectsPerApproval: -5 }],
    ["a string that is not a number", { createProjectsPerApproval: "many" }],
    ["a fraction", { createProjectsPerApproval: 10.5 }],
    ["null", { createProjectsPerApproval: null }],
  ])("falls back to ten when the platform advertises the capability with %s", async (_label, batchOnboarding) => {
    harness({ batchOnboarding });
    const refused = await run({ projects: entries(11) });
    expect(refused.value.maxProjects).toBe(10);

    harness({ batchOnboarding });
    const taken = await run({ projects: entries(10) });
    expect(taken.status).toBe("authorization-pending");
  });

  it("never reads a cap above twenty as more than twenty", async () => {
    harness({ batchOnboarding: { createProjectsPerApproval: 500 } });
    const out = await run({ projects: entries(21) });

    expect(out.status).toBe("bad-request");
    expect(out.error.message).toContain("between 1 and 20");
  });

  it.each([
    ["no flag at all", undefined],
    ["a flag that is false", false],
    ["a flag that is true but carries nothing", true],
    ["a flag that is a list", [10, 20]],
    ["a flag that is null", null],
  ])("refuses a list before spending a device code when the platform answers with %s", async (_label, batchOnboarding) => {
    const h = harness({ batchOnboarding });
    const out = await run({ projects: THREE });

    expect(out.ok).toBe(false);
    expect(out.status).toBe("batch-unsupported");
    expect(out.error.code).toBe("E_PLATFORM");
    expect(out.error.message).toContain("does not advertise batch onboarding");
    expect(out.value.projects).toEqual(["acme/alpha", "acme/beta", "acme/gamma"]);
    expect(out.hint).toContain("one extension_project_create call each");
    expect(h.to("/api/cli/device/code")).toHaveLength(0);
    expect(h.to("/api/cli/device/token")).toHaveLength(0);
  });

  it("still creates one project on a platform that advertises no batch", async () => {
    const h = harness({
      batchOnboarding: undefined,
      token: [{ status: 400, body: { error: "authorization_pending" } }],
    });
    const out = await run({ project: "acme/alpha", repo: "octo/alpha-src" });

    expect(out.status).toBe("authorization-pending");
    expect(h.to("/api/cli/device/code")[0]?.body).toEqual({
      project: "acme/alpha",
      clientName: "extension-mcp",
      intent: "create",
      lifetime: "day",
      repo: "octo/alpha-src",
    });
  });

  it.each([
    ["project", { project: "acme/alpha" }],
    ["repo", { repo: "octo/alpha-src" }],
    ["displayName", { displayName: "Alpha" }],
    ["description", { description: "An extension" }],
  ])("refuses a top-level %s beside the list", async (key, extra) => {
    const { fn } = harness({});
    const out = await run({ projects: THREE, ...extra });
    expect(out.status).toBe("bad-request");
    expect(out.error.message).toContain(`${key} belongs inside each entry`);
    expect(fn).not.toHaveBeenCalled();
  });

  it("refuses to send a batch to a hostile api argument", async () => {
    const { fn } = harness({});
    const out = await run({ projects: THREE, api: "https://evil.example" });
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain("Refusing to send the access token");
    expect(fn).not.toHaveBeenCalled();
  });

  it("names the limit in the projects input", () => {
    expect(schema.inputSchema.properties.projects.description).toContain("up to 10 per approval");
    expect(schema.inputSchema.properties.projects.description).toContain("at most 10 per hour");
    expect(schema.inputSchema.properties.projects.description).toContain("never split silently");
    expect(schema.inputSchema.properties.projects.description).toContain("1 to 10 (max 20)");
  });
});

describe("extension_project_create with projects: one approval", () => {
  it("asks for ONE device code naming every project and returns the pending shape", async () => {
    const h = harness({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
    const out = await run({ projects: THREE });

    expect(out.ok).toBe(true);
    expect(out.status).toBe("authorization-pending");
    expect(out.value).toEqual({
      userCode: "ABCD-1234",
      verificationUri: "https://extension.dev/device",
      verificationUriComplete: "https://extension.dev/device?code=ABCD-1234",
      deviceCode: "dev-code",
      projects: ["acme/alpha", "acme/beta", "acme/gamma"],
      expiresAt: new Date(clock + 900_000).toISOString(),
      expiresInSeconds: 900,
    });

    expect(out.hint).toContain("lists all 3 projects");
    expect(out.hint).toContain("the other arguments can be left out");
    expect(out.hint).toContain("says this device is also signed in to each for 1 day;");
    expect(out.hint).not.toContain("7 days");

    const codes = h.to("/api/cli/device/code");
    expect(codes).toHaveLength(1);
    expect(codes[0]?.body).toEqual({
      projects: ["acme/alpha", "acme/beta", "acme/gamma"],
      clientName: "extension-mcp",
      intent: "create",
      lifetime: "day",
      sources: { alpha: { repo: "octo/alpha-src" }, beta: { repo: "octo/beta-src" }, gamma: { repo: "octo/gamma-src" } },
    });

    expect(h.to("/api/cli/device/token")[0]?.body).toEqual({
      device_code: "dev-code",
      projects: ["acme/alpha", "acme/beta", "acme/gamma"],
    });

    expect(h.to("/api/cli/projects/create")).toHaveLength(0);
  });

  it("creates each project with its own request, the grant as bearer and the name in the body", async () => {
    const h = harness({ token: [grant(SLUGS)] });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.ok).toBe(true);
    expect(out.status).toBe("created");
    const creates = h.to("/api/cli/projects/create");
    expect(creates.map((call) => call.body.project)).toEqual([
      "acme/alpha",
      "acme/beta",
      "acme/gamma",
    ]);

    for (const [index, call] of creates.entries()) {
      expect(call.headers.authorization).toBe(`Bearer ${GRANT}`);
      expect(call.body.workspaceSlug).toBe("acme");
      expect(call.body.info.name).toBe(SLUGS[index]);
      expect(call.body.github).toMatchObject({
        owner: "octo",
        repo: `${SLUGS[index]}-src`,
      });
    }

    expect(h.to("/api/cli/device/code")).toHaveLength(0);
    expect(h.to("/api/cli/device/token")).toHaveLength(1);
  });

  it("stores each returned token as that project's login and reports a row per project", async () => {
    harness({ token: [grant(SLUGS)] });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.value.results).toEqual(
      SLUGS.map((slug) => ({
        project: `acme/${slug}`,
        status: "created",
        loggedIn: true,
        projectId: `prj_${slug}`,
        consoleUrl: expect.stringContaining(`/acme/${slug}`),
        firstBuild: { dispatched: true },
        installDirectory: ".",
        expiresAt: new Date(1_900_000_000 * 1000).toISOString(),
      })),
    );

    expect(out.value.counts).toEqual({
      listed: 3,
      created: 3,
      loggedIn: 3,
      refused: 0,
      unconfirmed: 0,
      notAttempted: 0,
    });

    for (const slug of SLUGS) {
      expect(readCredentials({ project: `acme/${slug}` })).toMatchObject({
        token: `seven-day-token-for-${slug}`,
        workspaceSlug: "acme",
        projectSlug: slug,
        expiresAt: 1_900_000_000,
        api: API,
      });
    }

    expect(listCredentials()).toHaveLength(3);
  });

  it("never puts the grant or a project token in the envelope, and never writes the grant into the login store", async () => {
    harness({ token: [grant(SLUGS)] });
    const text = await projectCreate.handler({ projects: THREE, deviceCode: "dev-code" } as never);

    expect(text).not.toContain(GRANT);
    expect(text).not.toContain("seven-day-token-for-");
    expect(fs.readFileSync(credentialsPath(), "utf8")).not.toContain(GRANT);
  });

  it("keeps the grant out of every envelope a list can answer with on the way", async () => {
    harness({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
    const pending = await projectCreate.handler({ projects: THREE } as never);

    harness({ token: [grant(SLUGS)], createTakesMs: 21_000 });
    const creating = await projectCreate.handler({ projects: THREE, deviceCode: "dev-code" } as never);
    const creatingAgain = await projectCreate.handler({ projects: THREE, deviceCode: "dev-code" } as never);
    const mismatch = await projectCreate.handler({ projects: [THREE[0]], deviceCode: "dev-code" } as never);
    const done = await projectCreate.handler({ projects: THREE, deviceCode: "dev-code" } as never);

    expect(JSON.parse(creating).status).toBe("creating");
    expect(JSON.parse(creatingAgain).status).toBe("creating");
    expect(JSON.parse(mismatch).status).toBe("bad-request");
    expect(JSON.parse(done).status).toBe("created");

    for (const text of [pending, creating, creatingAgain, mismatch, done]) {
      expect(text).not.toContain(GRANT);
      expect(text).not.toContain("seven-day-token-for-");
    }

    expect(fs.readFileSync(credentialsPath(), "utf8")).not.toContain(GRANT);
  });

  it("leaves the default login where it was", async () => {
    writeCredentials({
      version: 1,
      token: "earlier-token",
      workspaceSlug: "acme",
      projectSlug: "earlier",
      expiresAt: 1_900_000_000,
      api: API,
    });

    harness({ token: [grant(SLUGS)] });
    await run({ projects: THREE, deviceCode: "dev-code" });

    expect(readCredentials()?.projectSlug).toBe("earlier");
    expect(listCredentials()).toHaveLength(4);
  });

  it("makes the first created project the default only when no login existed", async () => {
    harness({ token: [grant(SLUGS)] });
    await run({ projects: THREE, deviceCode: "dev-code" });

    expect(readCredentials()?.projectSlug).toBe("alpha");
  });

  it("sends per-entry build settings over the shared defaults", async () => {
    const h = harness({ token: [grant(["alpha", "beta"])] });
    await run({
      projects: [
        { project: "acme/alpha", repo: "octo/a" },
        {
          project: "acme/beta",
          repo: "octo/b",
          buildCommand: "pnpm build:beta",
          browsers: ["firefox"],
          displayName: "Beta Tool",
        },
      ],
      installCommand: "pnpm install",
      buildCommand: "pnpm build",
      browsers: ["chrome", "edge"],
      deviceCode: "dev-code",
    });

    const [alpha, beta] = h.to("/api/cli/projects/create").map((call) => call.body);
    expect(alpha.build.chrome).toMatchObject({
      enabled: true,
      installCommand: "pnpm install",
      buildCommand: "pnpm build",
    });

    expect(alpha.build.edge.enabled).toBe(true);
    expect(alpha.build.firefox.enabled).toBe(false);
    expect(alpha.info).not.toHaveProperty("displayName");
    expect(alpha).not.toHaveProperty("displayNameGiven");
    expect(beta.build.firefox).toMatchObject({
      enabled: true,
      installCommand: "pnpm install",
      buildCommand: "pnpm build:beta",
    });

    expect(beta.build.chrome.enabled).toBe(false);
    expect(beta.info.displayName).toBe("Beta Tool");
    expect(beta.displayNameGiven).toBe(true);
  });
});

describe("958: extension_project_create with projects builds a repo entry at its ref", () => {
  it("sends each entry's ref as deployment.branch, names the refs in the pending answer, and refuses one beside a folder", async () => {
    const LISTED = [{ ...THREE[0], ref: "v2" }, THREE[1], { ...THREE[2], ref: "release/next" }];
    harness({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
    const asked = await run({ projects: LISTED });

    expect(asked.value.refs).toEqual({ "acme/alpha": "v2", "acme/gamma": "release/next" });
    expect(asked.hint).toContain("acme/alpha at v2, acme/gamma at release/next");

    const h = harness({ token: [grant(SLUGS)] });
    await run({ projects: LISTED, deviceCode: "dev-code" });

    expect(h.to("/api/cli/projects/create").map((call) => call.body.deployment.branch)).toEqual(["v2", "", "release/next"]);

    const beside = await run({ projects: [{ project: "acme/alpha", projectPath: "/tmp/x", ref: "main" }] });

    expect(beside.error.message).toContain("ref applies to a repo source only");
  });

  it("964: names a ref the whole list shares once, short, and leaves the full shas to value.refs", async () => {
    const SHA = "255e7b57c6be400bde4ed8744257bc64e27e4012";
    harness({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
    const shared = await run({ projects: THREE.map((entry) => ({ ...entry, ref: SHA })) });

    expect(Object.values(shared.value.refs)).toEqual([SHA, SHA, SHA]);
    expect(shared.hint).toContain("It builds all 3 at 255e7b5, so tell the owner");
    expect(shared.hint).not.toContain(SHA);

    const split = await run({ projects: [{ ...THREE[0], ref: SHA }, { ...THREE[1], ref: SHA }, { ...THREE[2], ref: "v2" }] });

    expect(split.hint).toContain("It builds acme/alpha, acme/beta at 255e7b5, acme/gamma at v2, so tell the owner");
  });
});

describe("952: extension_project_create with projects takes folders under one approval", () => {
  const folder = (name: string, manifest = true): string => {
    const dir = path.join(tmp, "src", name);
    fs.mkdirSync(dir, { recursive: true });

    if (manifest) fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ manifest_version: 3, name, version: "1.0.0" }));

    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", private: true }));

    fs.writeFileSync(path.join(dir, "background.js"), "self.x = 1;");

    return dir;
  };

  it("uploads each folder entry with the batch grant and creates it from its uploadId, beside a repo entry", async () => {
    const h = harness({ token: [grant(["alpha", "beta"])] });
    const out = await run({ projects: [{ project: "acme/alpha", projectPath: folder("alpha") }, { project: "acme/beta", repo: "octo/beta-src", rootDirectory: "examples/beta", workspaceRoot: "." }], deviceCode: "dev-code" });

    expect(out.ok).toBe(true);
    expect(out.status).toBe("created");
    expect(h.to("/api/cli/device/token")).toHaveLength(1);

    const uploads = h.to("/api/cli/projects/source");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.headers.authorization).toBe(`Bearer ${GRANT}`);

    const [alpha, beta] = h.to("/api/cli/projects/create");
    expect(alpha?.body.source).toEqual({ uploadId: "upl_1" });
    expect(alpha?.body.github).toBeUndefined();
    expect(alpha?.body.deployment.rootDirectory).toBeUndefined();
    expect(beta?.body.github).toMatchObject({ owner: "octo", repo: "beta-src" });
    expect(beta?.body.deployment.rootDirectory).toBe("examples/beta");
    expect(alpha?.body.deployment.workspaceRoot).toBeUndefined();
    expect(beta?.body.deployment.workspaceRoot).toBe(".");
    expect(out.value.results.map((row: { installDirectory?: string }) => row.installDirectory)).toEqual([undefined, "."]);
  });

  it("1890: relays each row's platform notes as that row's warnings, from a folder and a repo, and nothing for a malformed or missing list", async () => {
    const bun = "This project installs with bun, which builds do not support yet. A pnpm or npm lockfile works, with no packageManager field naming bun.";
    const yarn = bun.replaceAll("bun", "yarn");
    harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) => created(slug, slug === "alpha" ? { notes: [bun], stored: { notes: [bun] } } : slug === "beta" ? { notes: [yarn, 3, null] } : { notes: "bun" }),
    });

    const out = await run({ projects: [{ project: "acme/alpha", projectPath: folder("alpha") }, THREE[1], THREE[2]], deviceCode: "dev-code" });

    expect(out.status).toBe("created");
    expect(out.value.results.map((row: { warnings?: string[] }) => row.warnings)).toEqual([[bun], [yarn], undefined]);
    expect("warnings" in out.value.results[2]).toBe(false);
    expect(out.warnings ?? []).toEqual([]);
  });

  it("asks one device code for a list of folders, and refuses a folder with no manifest before spending one", async () => {
    const pending = harness({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
    const asked = await run({ projects: [{ project: "acme/alpha", projectPath: folder("alpha") }, { project: "acme/beta", projectPath: folder("beta") }] });

    expect(asked.status).toBe("authorization-pending");
    expect(pending.to("/api/cli/device/code")).toHaveLength(1);
    expect(pending.to("/api/cli/projects/source")).toHaveLength(0);

    const { fn } = harness({});
    const refusedOut = await run({ projects: [{ project: "acme/alpha", projectPath: folder("alpha") }, { project: "acme/beta", projectPath: folder("bare", false) }] });

    expect(refusedOut.status).toBe("bad-request");
    expect(refusedOut.error.message).toContain("holds no manifest.json");
    expect(fn).not.toHaveBeenCalled();
  });

  it("keeps a refused upload as that project's row, sends no create for it and goes on", async () => {
    const h = harness({ token: [grant(["alpha", "beta"])], upload: (call) => (call === 1 ? { status: 400, body: { code: "SOURCE_REFUSED", message: "a symlink points outside the folder" } } : { status: 200, body: { uploadId: "upl_2", bytes: 1, files: 1, manifest: {}, expiresAt: "" } }) });
    const out = await run({ projects: [{ project: "acme/alpha", projectPath: folder("alpha") }, { project: "acme/beta", projectPath: folder("beta") }], deviceCode: "dev-code" });

    expect(out.status).toBe("batch-incomplete");
    expect(out.value.results[0]).toMatchObject({ project: "acme/alpha", status: "refused", httpStatus: 400, code: "SOURCE_REFUSED" });
    expect(out.value.results[1]).toMatchObject({ project: "acme/beta", status: "created" });
    expect(h.to("/api/cli/projects/create").map((call) => call.body.project)).toEqual(["acme/beta"]);
  });

  it("1883: names the folder a framework's build writes on a refused manifest-less upload", async () => {
    const dir = folder("wxt", false);
    fs.writeFileSync(path.join(dir, "wxt.config.ts"), "export default {}");
    harness({ token: [grant(["alpha"])], upload: () => ({ status: 400, body: { code: "SOURCE_MANIFEST_MISSING", message: "The archive must hold a manifest.json at its root or under src/." } }) });
    const out = await run({ projects: [{ project: "acme/alpha", projectPath: dir }], deviceCode: "dev-code" });

    expect(out.value.results[0].code).toBe("SOURCE_MANIFEST_MISSING");
    expect(out.value.results[0].message).toContain(`${dir} is a WXT project (wxt.config.ts) whose build writes its manifest.json, by default into ${path.join(dir, ".output/chrome-mv3")}; build it and list that folder as projectPath.`);
  });

  it("says the platform reads a repo and never writes to it", () => {
    expect(schema.inputSchema.properties.repo.description).toContain("never writes to");
    expect(schema.inputSchema.properties.projects.description).toContain("projectPath");
  });
});

describe("extension_project_create with projects: every project keeps its own answer", () => {
  it("reports created with no token and points at a batch login", async () => {
    harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) =>
        slug === "beta"
          ? {
              status: 200,
              body: {
                success: true,
                projectId: "prj_beta",
                projectSlug: "beta",
                workspaceSlug: "acme",
                tokenIssued: false,
                tokenCode: "PROJECT_TOKEN_NOT_ISSUED",
              },
            }
          : created(slug),
    });

    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.ok).toBe(true);
    expect(out.status).toBe("created");
    expect(out.value.results[1]).toMatchObject({
      project: "acme/beta",
      status: "created",
      loggedIn: false,
      tokenCode: "PROJECT_TOKEN_NOT_ISSUED",
    });

    expect(out.value.nextSteps[0]).toBe(
      "extension_auth_login (action: login, projects: ['acme/beta'])",
    );

    expect(out.warnings[0]).toContain("acme/beta");
    expect(readCredentials({ project: "acme/beta" })).toBeNull();
    expect(readCredentials({ project: "acme/alpha" })?.token).toBe(
      "seven-day-token-for-alpha",
    );
  });

  it("keeps going past a refusal that is about one project, and shows every row", async () => {
    const h = harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) =>
        slug === "alpha" ? refused(409, "PROJECT_EXISTS") : created(slug),
    });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.ok).toBe(false);
    expect(out.status).toBe("batch-incomplete");
    expect(h.to("/api/cli/projects/create")).toHaveLength(3);
    expect(out.value.results.map((row: any) => [row.project, row.status])).toEqual([
      ["acme/alpha", "refused"],
      ["acme/beta", "created"],
      ["acme/gamma", "created"],
    ]);

    expect(out.value.results[0]).toMatchObject({
      httpStatus: 409,
      code: "PROJECT_EXISTS",
      message: "refused: PROJECT_EXISTS",
    });

    expect(out.value.nextSteps[0]).toBe(
      "extension_auth_login (action: login, projects: ['acme/alpha'])",
    );

    expect(out.error.message).toContain("2 of 3 projects were created");
    expect(listCredentials().map((entry) => entry.projectSlug).sort()).toEqual([
      "beta",
      "gamma",
    ]);
  });

  it("stops at the hourly limit, names it, and marks the rest not attempted", async () => {
    const h = harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) =>
        slug === "beta"
          ? refused(429, "RATE_LIMITED", { retryAfterSeconds: 1800 })
          : created(slug),
    });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(h.to("/api/cli/projects/create")).toHaveLength(2);
    expect(out.status).toBe("batch-incomplete");
    expect(out.value.results).toMatchObject([
      { project: "acme/alpha", status: "created", loggedIn: true },
      {
        project: "acme/beta",
        status: "refused",
        code: "RATE_LIMITED",
        retryAfterSeconds: 1800,
      },
      { project: "acme/gamma", status: "not-attempted", code: "RATE_LIMITED" },
    ]);

    expect(out.value.results[1].hint).toContain("limits create requests to 10 per hour");
    expect(out.value.results[1].hint).toContain("30m");
    expect(out.hint).toContain("limits create requests to 10 per hour");
    expect(out.value.nextSteps.join(" ")).toContain("['acme/beta', 'acme/gamma']");
  });

  it("reads the wait from the Retry-After header when the body does not carry it", async () => {
    harness({
      token: [grant(SLUGS)],
      create: () => ({
        status: 429,
        body: { message: "Too many project creations.", code: "RATE_LIMITED" },
        headers: { "retry-after": "2400" },
      }),
    });

    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.value.results[0]).toMatchObject({
      status: "refused",
      code: "RATE_LIMITED",
      retryAfterSeconds: 2400,
    });

    expect(out.value.results[0].hint).toContain("40m");
  });

  it.each([
    "TOKEN_EXPIRED",
    "MEMBERSHIP_REVOKED",
    "PROJECT_LIMIT_EXCEEDED",
    "INSTALLATION_ABSENT",
    "NOT_A_PROVISIONING_GRANT",
  ])("stops the list at %s, which is about the approval and not the project", async (code) => {
    const h = harness({
      token: [grant(SLUGS)],
      create: () => refused(403, code, { connectUrl: "https://www.extension.dev/connect/github" }),
    });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(h.to("/api/cli/projects/create")).toHaveLength(1);
    expect(out.value.results.map((row: any) => row.status)).toEqual([
      "refused",
      "not-attempted",
      "not-attempted",
    ]);

    expect(out.value.results[0].code).toBe(code);
    expect(out.value.results[0].connectUrl).toBe(
      "https://www.extension.dev/connect/github",
    );

    expect(out.value.results[2].code).toBe(code);
  });

  it.each(["RESERVED_PROJECT_SLUG", "PROJECT_CREATE_ROLLED_BACK", "SOMETHING_NEW"])(
    "keeps going past %s",
    async (code) => {
      const h = harness({
        token: [grant(SLUGS)],
        create: (_ref, slug) => (slug === "alpha" ? refused(409, code) : created(slug)),
      });
      const out = await run({ projects: THREE, deviceCode: "dev-code" });

      expect(h.to("/api/cli/projects/create")).toHaveLength(3);
      expect(out.value.counts).toMatchObject({ created: 2, refused: 1, notAttempted: 0 });
    },
  );

  it.each([
    [
      "the platform's own reason once, in the message and not again as a hint",
      { error: 'A project cannot be named "settings" because every workspace\'s settings page lives at /<workspace>/settings. Pick another name.' },
      'A project cannot be named "settings" because every workspace\'s settings page lives at /<workspace>/settings. Pick another name.',
      undefined,
    ],
    [
      "a neutral hint when the platform gives no reason",
      {},
      expect.any(String),
      "extension.dev keeps that name for one of its own pages. Pick another name for this project.",
    ],
  ])("answers a reserved project name with %s", async (_name, body, message, hint) => {
    harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) =>
        slug === "alpha" ? { status: 409, body: { code: "RESERVED_PROJECT_SLUG", ...body } } : created(slug),
    });

    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.value.results[0]).toMatchObject({ status: "refused", code: "RESERVED_PROJECT_SLUG", message });
    expect(out.value.results[0].hint).toBe(hint);
  });

  it("answers the hold envelope when the hold refuses the first project", async () => {
    harness({
      token: [grant(SLUGS)],
      create: () => refused(403, "PLATFORM_NOT_OPEN"),
    });

    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.ok).toBe(false);
    expect(out.status).toBe(PLATFORM_HOLD_STATUS);
    expect(out.value.projects).toEqual(["acme/alpha", "acme/beta", "acme/gamma"]);
    expect(out.value.results).toHaveLength(3);
  });

  it("answers lane-closed with the console route when the lane closed after approval", async () => {
    harness({
      token: [grant(SLUGS)],
      create: () => refused(403, "CLI_PROJECT_CREATE_DISABLED"),
    });

    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.status).toBe("lane-closed");
    expect(out.error.retry).toBe("no");
    expect(out.hint).toContain("console");
    expect(out.value.results).toHaveLength(3);

    harness({
      token: [grant(SLUGS)],
      create: () => refused(403, "CLI_PROJECT_CREATE_DISABLED", { closedFor: "account" }),
    });

    const account = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(account.hint).toMatch(/Create them in the console at \S+ \(workspace page, New project\)/);
    expect(account.hint).not.toMatch(/invited member/);
    expect(account.value).toHaveProperty("consoleUrl");
  });

  it("stores no login when the platform registered a different name", async () => {
    harness({
      token: [grant(["alpha"])],
      create: () => created("alpha-2"),
    });

    const out = await run({ projects: [THREE[0]], deviceCode: "dev-code" });

    expect(out.value.results[0]).toMatchObject({
      project: "acme/alpha",
      status: "created",
      loggedIn: false,
      tokenCode: "PROJECT_NAME_MISMATCH",
    });

    expect(listCredentials()).toHaveLength(0);
  });

  it("stores no token the platform did not mark as issued, even when one is in the body", async () => {
    harness({
      token: [grant(["alpha"])],
      create: () => created("alpha", { tokenIssued: false, tokenCode: "PROJECT_TOKEN_NOT_ISSUED" }),
    });

    const out = await run({ projects: [THREE[0]], deviceCode: "dev-code" });

    expect(out.value.results[0]).toMatchObject({
      status: "created",
      loggedIn: false,
      tokenCode: "PROJECT_TOKEN_NOT_ISSUED",
    });

    expect(listCredentials()).toHaveLength(0);
  });

  it("stores no login when the platform answered in another workspace", async () => {
    harness({
      token: [grant(["alpha"])],
      create: () => created("alpha", { workspaceSlug: "globex" }),
    });

    const out = await run({ projects: [THREE[0]], deviceCode: "dev-code" });

    expect(out.value.results[0].loggedIn).toBe(false);
    expect(listCredentials()).toHaveLength(0);
  });

  it("marks a request with no answer unconfirmed and does not send it again", async () => {
    const h = harness({
      token: [grant(SLUGS)],
      create: (_ref, slug, call) => (slug === "alpha" && call === 1 ? "network-error" : created(slug)),
    });
    const first = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(first.status).toBe("creating");
    expect(first.value.results[0]).toMatchObject({
      project: "acme/alpha",
      status: "unconfirmed",
    });

    expect(first.value.remaining).toEqual(["acme/beta", "acme/gamma"]);

    const second = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(h.to("/api/cli/projects/create").map((call) => call.body.project)).toEqual([
      "acme/alpha",
      "acme/beta",
      "acme/gamma",
    ]);

    expect(second.status).toBe("batch-incomplete");
    expect(second.value.counts).toMatchObject({ created: 2, unconfirmed: 1 });
    expect(second.value.nextSteps.join(" ")).toContain("check ['acme/alpha'] in the console");
  });

  it("stops after two requests in a row with no answer, marking the rest never sent", async () => {
    const h = harness({ token: [grant(SLUGS)], create: () => "network-error" });
    const first = await run({ projects: THREE, deviceCode: "dev-code" });
    expect(first.status).toBe("creating");
    const second = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(h.to("/api/cli/projects/create")).toHaveLength(2);
    expect(second.value.results.map((row: any) => row.status)).toEqual([
      "unconfirmed",
      "unconfirmed",
      "not-attempted",
    ]);

    expect(second.value.results[2].code).toBe("PLATFORM_UNREACHABLE");
  });
});

describe("extension_project_create with projects: the grant and the list", () => {
  it.each([
    ["a longer list", grant([...SLUGS, "delta"])],
    ["a shorter list", grant(["alpha", "beta"])],
    ["a different name", grant(["alpha", "beta", "omega"])],
    ["another workspace", grant(SLUGS, { workspaceSlug: "globex" })],
    ["a single-project grant", { status: 200, body: { token: GRANT, expiresAt: 1, workspaceSlug: "acme", projectSlug: "alpha", tokenKind: "provisioning" } }],
    ["a login token instead of a grant", { status: 200, body: { token: "login-token", expiresAt: 1, workspaceSlug: "acme", projectSlugs: SLUGS } }],
  ] as Array<[string, Route]>)("discards a grant for %s and creates nothing", async (_label, route) => {
    const h = harness({ token: [route] });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.ok).toBe(false);
    expect(out.error.name).toBe("CreateScopeError");
    expect(h.to("/api/cli/projects/create")).toHaveLength(0);
    expect(listCredentials()).toHaveLength(0);
  });

  it.each([
    ["a skipped name the grant also holds", grant(SLUGS, { skippedExisting: ["beta"] })],
    ["a skipped name nobody asked for", grant(["alpha", "gamma"], { skippedExisting: ["omega"] })],
    ["a skipped list that is not a list", grant(["alpha", "gamma"], { skippedExisting: "beta" })],
  ] as Array<[string, Route]>)("discards a grant with %s and creates nothing", async (_label, route) => {
    const h = harness({ token: [route] });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.error.name).toBe("CreateScopeError");
    expect(h.to("/api/cli/projects/create")).toHaveLength(0);
  });

  it("creates the names a grant holds and answers each name it skipped as an existing project", async () => {
    const h = harness({ token: [grant(["alpha", "gamma"], { skippedExisting: ["beta"] })] });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(h.to("/api/cli/projects/create").map((call) => call.body.project)).toEqual(["acme/alpha", "acme/gamma"]);
    expect(out.value.results.map((row: any) => [row.project, row.status, row.code])).toEqual([
      ["acme/alpha", "created", undefined],
      ["acme/beta", "refused", "PROJECT_EXISTS"],
      ["acme/gamma", "created", undefined],
    ]);

    expect(out.value.results[1].hint).toContain("extension_auth_login (action: login)");
  });

  it("continues across calls from memory, with no second approval and no second poll", async () => {
    const h = harness({ token: [grant(SLUGS)], createTakesMs: 21_000 });
    const first = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(first.ok).toBe(true);
    expect(first.status).toBe("creating");
    expect(first.value.deviceCode).toBe("dev-code");
    expect(first.value.remaining).toEqual(["acme/beta", "acme/gamma"]);
    expect(first.value.results.map((row: any) => row.status)).toEqual([
      "created",
      "pending",
      "pending",
    ]);

    expect(first.hint).toContain("same deviceCode");
    expect(readCredentials({ project: "acme/alpha" })?.token).toBe(
      "seven-day-token-for-alpha",
    );

    const second = await run({ projects: THREE, deviceCode: "dev-code" });
    expect(second.status).toBe("creating");
    const third = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(third.status).toBe("created");
    expect(third.value.counts).toMatchObject({ created: 3, loggedIn: 3 });
    expect(h.to("/api/cli/device/token")).toHaveLength(1);
    expect(h.to("/api/cli/device/code")).toHaveLength(0);
    expect(h.to("/api/cli/login/config")).toHaveLength(1);
    expect(h.to("/api/cli/projects/create")).toHaveLength(3);
  });

  it("fits several fast creates into one call", async () => {
    const h = harness({ token: [grant(SLUGS)], createTakesMs: 4_000 });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.status).toBe("created");
    expect(h.to("/api/cli/projects/create")).toHaveLength(3);
  });

  it("refuses to continue an approval with a different list", async () => {
    const h = harness({ token: [grant(SLUGS)], createTakesMs: 21_000 });
    await run({ projects: THREE, deviceCode: "dev-code" });
    const out = await run({
      projects: [...THREE.slice(0, 2), { project: "acme/omega", repo: "octo/omega" }],
      deviceCode: "dev-code",
    });

    expect(out.status).toBe("bad-request");
    expect(out.error.message).toContain("belongs to an approval for");
    expect(h.to("/api/cli/projects/create")).toHaveLength(1);
  });

  it("stops creating when the grant has run out, without asking the platform", async () => {
    const h = harness({ token: [grant(SLUGS)], createTakesMs: 21_000 });
    await run({ projects: THREE, deviceCode: "dev-code" });
    clock += 15 * 60 * 1000;
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(h.to("/api/cli/projects/create")).toHaveLength(1);
    expect(out.status).toBe("batch-incomplete");
    expect(out.value.results).toMatchObject([
      { project: "acme/alpha", status: "created", loggedIn: true },
      { project: "acme/beta", status: "not-attempted", code: "TOKEN_EXPIRED" },
      { project: "acme/gamma", status: "not-attempted", code: "TOKEN_EXPIRED" },
    ]);
  });

  it("says what a restarted server lost when the held grant is gone from disk too", async () => {
    const h = harness({
      token: [grant(SLUGS), { status: 400, body: { error: "expired_token" } }],
      createTakesMs: 21_000,
    });
    await run({ projects: THREE, deviceCode: "dev-code" });
    fs.rmSync(heldBatchesPath(), { force: true });
    vi.resetModules();
    (await import("../lib/local-kernel-hooks")).installLocalKernelHooks();
    projectCreate = await import("../tools/project-create");
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.ok).toBe(false);
    expect(out.status).toBe("create-expired");
    expect(out.error.message).toContain("the projects it created still exist");
    expect(out.hint).toContain("extension_auth_login (action: login, projects)");
    expect(h.to("/api/cli/projects/create")).toHaveLength(1);
  });

  it("maps a denied approval, and a lane closed at the poll, by the platform's code", async () => {
    harness({ token: [{ status: 400, body: { error: "access_denied", message: "The authorization was denied." } }] });
    const denied = await run({ projects: THREE, deviceCode: "dev-code" });
    expect(denied.status).toBe("create-denied");

    harness({
      token: [{ status: 403, body: { error: "access_denied", message: "closed", code: "CLI_PROJECT_CREATE_DISABLED" } }],
    });

    const closed = await run({ projects: THREE, deviceCode: "dev-code" });
    expect(closed.status).toBe("lane-closed");
    expect(closed.error.retry).toBe("no");

    harness({
      token: [{ status: 403, body: { error: "access_denied", message: "reworded", code: "CLI_PROJECT_CREATE_DISABLED", closedFor: "account" } }],
    });

    const account = await run({ projects: THREE, deviceCode: "dev-code" });
    expect(account.status).toBe("lane-closed");
    expect(account.hint).toMatch(/does not let this account create projects from a terminal/);
    expect(account.value).toHaveProperty("consoleUrl");

    harness({
      token: [{ status: 403, body: { error: "access_denied", message: "reworded", code: "CLI_PROJECT_CREATE_DISABLED", closedFor: "account", refusedAt: "approval" } }],
    });

    const atApproval = await run({ projects: THREE, deviceCode: "dev-code" });
    expect(atApproval.hint).toMatch(/^The account that signed in at extension\.dev\/device may not create projects from a terminal, so the page refused this code and closed it;/);
    expect(atApproval.hint).not.toMatch(/invited member/);
  });

  it("answers lane-closed when the device code is refused for a closed lane", async () => {
    harness({
      code: { status: 403, body: { error: "access_denied", message: "not open", code: "CLI_PROJECT_CREATE_DISABLED" } },
    });

    const out = await run({ projects: THREE });

    expect(out.status).toBe("lane-closed");
    expect(out.error.message).toBe("not open");
    expect(out.error.retry).toBe("no");

    harness({
      code: { status: 403, body: { error: "access_denied", message: "reworded", code: "CLI_PROJECT_CREATE_DISABLED", closedFor: "account" } },
    });

    const account = await run({ projects: THREE });
    expect(account.hint).toMatch(/does not let this account create projects from a terminal/);
    expect(account.value).toHaveProperty("consoleUrl");
  });

  it("says a platform that refuses the list form may predate it", async () => {
    harness({
      code: { status: 400, body: { message: "Field 'project' must be in the form '<workspace>/<project>'." } },
    });

    const out = await run({ projects: THREE });

    expect(out.status).toBe("create-failed");
    expect(out.hint).toContain("one extension_project_create call each");
  });

  it("carries the platform's own refusal of a list over its cap, should the two ever disagree", async () => {
    harness({
      batchOnboarding: { createProjectsPerApproval: 20, loginProjectsPerApproval: 20 },
      code: {
        status: 400,
        body: {
          message: "A create list names at most 10 projects per approval.",
          code: "CREATE_BATCH_TOO_LONG",
          maxProjects: 10,
        },
      },
    });

    const out = await run({
      projects: Array.from({ length: 11 }, (_, i) => ({
        project: `acme/app-${i + 1}`,
        repo: `octo/app-${i + 1}`,
      })),
    });

    expect(out.ok).toBe(false);
    expect(out.status).toBe("create-failed");
    expect(out.error.message).toContain("at most 10 projects per approval");
  });

  it("leaves the single-project call exactly as it was", async () => {
    const h = harness({
      token: [
        {
          status: 200,
          body: {
            token: "single-grant",
            expiresAt: 1,
            ttlSeconds: 900,
            workspaceSlug: "acme",
            projectSlug: "ghost-app",
            tokenKind: "provisioning",
          },
        },
      ],
      create: () => ({
        status: 200,
        body: { success: true, projectId: "prj_1", projectSlug: "ghost-app", workspaceSlug: "acme" },
      }),
    });
    const out = await run({
      project: "acme/ghost-app",
      repo: "octo/ghost-src",
      deviceCode: "dev-code",
    });

    expect(out.status).toBe("created");
    expect(h.to("/api/cli/device/token")[0]?.body).toEqual({
      device_code: "dev-code",
      project: "acme/ghost-app",
    });

    expect("project" in h.to("/api/cli/projects/create")[0]!.body).toBe(false);
    expect(listCredentials()).toHaveLength(0);
    expect(out.value.nextSteps[0]).toContain("extension_auth_login (action: login");
  });
});

describe("extension_project_create with projects: a first build is counted, never assumed", () => {
  it("says each first build was dispatched when every answer says so", async () => {
    harness({ token: [grant(SLUGS)] });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.status).toBe("created");
    expect(out.hint).toContain("each first build was dispatched");
    expect(out.value.allowance.spent).toContain("including each first build");
    expect(out.warnings ?? []).toEqual([]);
  });

  it("names the project the platform created without a build, with its reason", async () => {
    harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) =>
        slug === "beta"
          ? created(slug, {
              initialBuild: { dispatched: false, reason: "allowance_exhausted" },
            })
          : created(slug),
    });

    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.ok).toBe(true);
    expect(out.status).toBe("created");
    expect(out.value.results[1].firstBuild).toEqual({
      dispatched: false,
      reason: "allowance_exhausted",
    });

    expect(out.hint).not.toContain("each first build was dispatched");
    expect(out.hint).toContain("2 of 3 first builds were dispatched");
    expect(out.value.allowance.spent).toContain("the 2 first builds");
    expect(out.warnings.join(" ")).toContain("acme/beta");
    expect(out.warnings.join(" ")).toContain("used its build allowance");
  });

  it("does not round an answer that says nothing about the build up to dispatched", async () => {
    harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) =>
        slug === "gamma" ? created(slug, { initialBuild: undefined }) : created(slug),
    });

    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.value.results[2].firstBuild).toEqual({ dispatched: null });
    expect(out.hint).toContain("2 of 3 first builds were dispatched");
    expect(out.warnings.join(" ")).toContain("acme/gamma (the platform did not say)");
  });

  it("963: points the next step at reading the dispatched builds, never at extension_publish", async () => {
    const SHA = "255e7b57c6be400bde4ed8744257bc64e27e4012";
    harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) =>
        slug === "gamma"
          ? created(slug, { initialBuild: { dispatched: false, reason: "allowance_exhausted" } })
          : created(slug, { ref: { requested: SHA, branch: "main", sha: SHA } }),
    });

    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.value.nextSteps).toEqual([
      `extension_builds_read (action: get, buildId: '${SHA}', waitSeconds: 600) for each of ['acme/alpha', 'acme/beta'], which blocks until the build finishes`,
    ]);

    expect(JSON.stringify(out.value.nextSteps)).not.toContain("extension_publish");

    harness({ token: [grant(SLUGS)] });
    const plain = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(plain.value.nextSteps).toEqual([
      "extension_builds_read (action: list, waitSeconds: 600) for each of ['acme/alpha', 'acme/beta', 'acme/gamma'], which blocks until its newest build finishes",
    ]);

    expect(plain.status).toBe("created");
    expect(plain.hint.split("Next: ")[1]).toBe(`${plain.value.nextSteps[0]}.`);
  });
});

describe("extension_project_create with projects: an answer that proves nothing creates nothing", () => {
  it.each([
    ["an empty object", { status: 200, body: {} }],
    ["success with no id", { status: 200, body: { success: true, projectSlug: "beta", workspaceSlug: "acme" } }],
    ["a gateway timeout", { status: 504, body: { message: "upstream timed out" } }],
  ] as Array<[string, Route]>)("marks %s unconfirmed and does not go on in that call", async (_label, route) => {
    const h = harness({
      token: [grant(SLUGS)],
      create: (_ref, slug) => (slug === "beta" ? route : created(slug)),
    });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    const beta = out.value.results[1];
    expect(beta.status).toBe("unconfirmed");
    expect(beta.hint).toContain("is unknown");
    expect(out.value.results[0].status).toBe("created");
    expect(h.to("/api/cli/projects/create")).toHaveLength(2);
    expect(readCredentials({ project: "acme/beta" })).toBeNull();
  });

  it("never files a token under a name the answer did not give", async () => {
    harness({
      token: [grant(["alpha"])],
      create: () => ({
        status: 200,
        body: { success: true, tokenIssued: true, token: "orphan-token", expiresAt: 1_900_000_000 },
      }),
    });

    const out = await run({
      projects: [THREE[0]],
      deviceCode: "dev-code",
    });

    expect(out.value.results[0].status).toBe("unconfirmed");
    expect(listCredentials()).toHaveLength(0);
  });
});

describe("extension_project_create with projects: a created project keeps its row whatever fails after", () => {
  it("records every project as created when the login store cannot be written", async () => {
    const file = credentialsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{ not json");
    const h = harness({ token: [grant(SLUGS)] });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.error?.code).not.toBe("E_INTERNAL");
    expect(out.status).toBe("created");
    expect(out.value.counts).toMatchObject({ created: 3, loggedIn: 0, refused: 0 });

    for (const row of out.value.results) {
      expect(row.status).toBe("created");
      expect(row.loggedIn).toBe(false);
      expect(row.tokenCode).toBe("TOKEN_NOT_STORED");
      expect(row.hint).toContain("could not be stored");
      expect(row.hint).toContain("is not valid JSON");
    }

    expect(h.to("/api/cli/projects/create")).toHaveLength(3);
    expect(out.hint).toContain("no token was stored for acme/alpha, acme/beta, acme/gamma");
    expect(fs.readFileSync(file, "utf8")).toBe("{ not json");
    expect(JSON.stringify(out)).not.toContain("seven-day-token-for-");
  });

  it("does not ask to create a project again after its token could not be filed", async () => {
    const file = path.join(tmp, "extension-dev", "auth.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{ not json");
    const h = harness({ token: [grant(SLUGS)], createTakesMs: 21_000 });
    let out = await run({ projects: THREE, deviceCode: "dev-code" });

    for (let call = 0; out.status === "creating" && call < 5; call += 1) {
      out = await run({ projects: THREE, deviceCode: "dev-code" });
    }

    expect(out.status).toBe("created");
    expect(h.to("/api/cli/projects/create")).toHaveLength(3);
  });
});

describe("extension_project_create with projects: every call answers before the client times out", () => {
  async function callTimed(args: Record<string, unknown>) {
    const startedAt = clock;
    const out = await run(args);

    return { out, startedAt, elapsedMs: clock - startedAt };
  }

  it("starts no create 20 s or more into a call, so an approval that lands late in the poll still answers in time", async () => {
    const h = harness({ token: [grant(SLUGS)], tokenTakesMs: 14_000, createTakesMs: 18_000 });
    const answers: Array<Awaited<ReturnType<typeof callTimed>>> = [];

    for (let i = 0; i < 5; i += 1) {
      const sentBefore = h.to("/api/cli/projects/create").length;
      const answer = await callTimed({ projects: THREE, deviceCode: "dev-code" });
      answers.push(answer);

      for (const create of h.to("/api/cli/projects/create").slice(sentBefore)) {
        expect(create.at - answer.startedAt).toBeLessThan(20_000);
      }

      expect(answer.elapsedMs).toBeLessThan(45_000);
      if (answer.out.status !== "creating") break;
    }

    expect(answers[0]?.out.status).toBe("creating");
    expect(answers[0]?.out.hint).toContain("answered early so the client does not time out");
    expect(answers[answers.length - 1]?.out.status).toBe("created");
    expect(h.to("/api/cli/projects/create")).toHaveLength(3);
    expect(h.to("/api/cli/device/token")).toHaveLength(1);
  });

  it("polls a resumed approval for at most 15 s before answering pending", async () => {
    harness({ token: [{ status: 400, body: { error: "authorization_pending" } }], tokenTakesMs: 16_000 });
    const answer = await callTimed({ projects: THREE, deviceCode: "dev-code" });

    expect(answer.out.status).toBe("authorization-pending");
    expect(answer.elapsedMs).toBeLessThan(20_000);
  });

  it("abandons a create with no answer 45 s into the call, marks it unconfirmed and answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      const h = harness({
        token: [grant(SLUGS)],
        create: (_ref, _slug, call) => (call === 1 ? "no-answer" : created(SLUGS[call - 1] as string)),
      });
      const pending = run({ projects: THREE, deviceCode: "dev-code" });
      await vi.advanceTimersByTimeAsync(45_000);
      const out = await pending;

      expect(out.status).toBe("creating");
      expect(out.value.results[0]).toMatchObject({ project: "acme/alpha", status: "unconfirmed" });
      expect(out.value.results[0].message).toContain("1m request timeout");
      expect(h.to("/api/cli/projects/create")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("extension_project_create with projects: the grant survives a server restart", () => {
  async function restart() {
    vi.resetModules();
    (await import("../lib/local-kernel-hooks")).installLocalKernelHooks();
    projectCreate = await import("../tools/project-create");
  }

  it("resumes the list after a restart with the same deviceCode, with no second approval", async () => {
    const h = harness({
      token: [grant(SLUGS), { status: 400, body: { error: "expired_token" } }],
      createTakesMs: 21_000,
    });
    const first = await run({ projects: THREE, deviceCode: "dev-code" });
    expect(first.status).toBe("creating");
    expect(first.hint).toContain("a restarted server resumes it");

    await restart();
    const second = await run({ projects: THREE, deviceCode: "dev-code" });
    await restart();
    const third = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(second.status).toBe("creating");
    expect(third.status).toBe("created");
    expect(third.value.counts).toMatchObject({ created: 3, loggedIn: 3 });
    expect(h.to("/api/cli/device/token")).toHaveLength(1);
    expect(h.to("/api/cli/projects/create").map((call) => call.body.project)).toEqual([
      "acme/alpha",
      "acme/beta",
      "acme/gamma",
    ]);

    expect(h.to("/api/cli/projects/create").every((call) => call.headers.authorization === `Bearer ${GRANT}`)).toBe(true);

    for (const out of [first, second, third]) expect(JSON.stringify(out)).not.toContain(GRANT);
  });

  it("960: resumes with the deviceCode alone, from this process and after a restart, and refuses one it keeps no list for", async () => {
    const h = harness({ token: [{ status: 400, body: { error: "authorization_pending" } }, grant(SLUGS)], createTakesMs: 21_000 });
    const asked = await run({ projects: THREE, buildCommand: "pnpm build" });
    const first = await run({ deviceCode: asked.value.deviceCode });

    await restart();
    const second = await run({ deviceCode: "dev-code" });
    await restart();
    const third = await run({ deviceCode: "dev-code" });

    expect([asked.status, first.status, second.status, third.status]).toEqual(["authorization-pending", "creating", "creating", "created"]);
    expect(h.to("/api/cli/projects/create").map((call) => [call.body.project, call.body.build.chrome.buildCommand])).toEqual([
      ["acme/alpha", "pnpm build"],
      ["acme/beta", "pnpm build"],
      ["acme/gamma", "pnpm build"],
    ]);

    await restart();
    const unknown = await run({ deviceCode: "never-started-here" });

    expect(unknown).toMatchObject({ ok: false, status: "bad-request", error: { code: "E_BAD_REQUEST" } });
    expect(unknown.error.message).toContain("keeps no list for this deviceCode");
  });

  it("holds the grant 0600 beside the login store, keyed so the device code is not written, and deletes it when the list is done", async () => {
    harness({ token: [grant(SLUGS)], createTakesMs: 21_000 });
    await run({ projects: THREE, deviceCode: "dev-code" });

    const file = heldBatchesPath();
    expect(path.dirname(file)).toBe(path.dirname(credentialsPath()));
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    const text = fs.readFileSync(file, "utf8");
    expect(text).toContain(GRANT);
    expect(text).not.toContain("dev-code");
    expect(fs.readFileSync(credentialsPath(), "utf8")).not.toContain(GRANT);

    await run({ projects: THREE, deviceCode: "dev-code" });
    const done = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(done.status).toBe("created");
    expect(fs.existsSync(file)).toBe(false);
  });

  it("does not resume a held grant for another server", async () => {
    const h = harness({
      token: [grant(SLUGS), { status: 400, body: { error: "expired_token" } }],
      createTakesMs: 21_000,
    });
    await run({ projects: THREE, deviceCode: "dev-code" });
    await restart();
    process.env.EXTENSION_DEV_API_URL = "https://other.test";
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.status).toBe("create-expired");
    expect(h.to("/api/cli/projects/create")).toHaveLength(1);
  });

  it("drops a held grant once it has expired instead of sending it", async () => {
    const h = harness({
      token: [grant(SLUGS), { status: 400, body: { error: "expired_token" } }],
      createTakesMs: 21_000,
    });
    await run({ projects: THREE, deviceCode: "dev-code" });
    await restart();
    clock += 15 * 60 * 1000;
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(out.status).toBe("create-expired");
    expect(h.to("/api/cli/projects/create")).toHaveLength(1);
    expect(fs.existsSync(heldBatchesPath())).toBe(false);
  });

  it("does not send again a create whose call ended before its answer was read", async () => {
    let heldDuringFirstCreate = "";
    const h = harness({
      token: [grant(SLUGS)],
      createTakesMs: 21_000,
      create: (_ref, slug, call) => {
        if (call === 1) heldDuringFirstCreate = fs.readFileSync(heldBatchesPath(), "utf8");

        return created(slug);
      },
    });
    await run({ projects: THREE, deviceCode: "dev-code" });
    fs.writeFileSync(heldBatchesPath(), heldDuringFirstCreate);
    await restart();
    await run({ projects: THREE, deviceCode: "dev-code" });
    const out = await run({ projects: THREE, deviceCode: "dev-code" });

    expect(h.to("/api/cli/projects/create").map((call) => call.body.project)).toEqual([
      "acme/alpha",
      "acme/beta",
      "acme/gamma",
    ]);

    expect(out.status).toBe("batch-incomplete");
    expect(out.value.results[0]).toMatchObject({ project: "acme/alpha", status: "unconfirmed" });
    expect(out.value.counts).toMatchObject({ created: 2, unconfirmed: 1 });
  });
});
