import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeCredentials } from "../lib/credentials";
import { envelope } from "../lib/envelope";
import { FORWARD_PAIRS, LOCAL_FORWARD_URL, forgetForwardCredentials, forwardCredential, forwardUrlFor } from "../lib/forward-credential";
import {
  PLATFORM_DISPATCH_TIMEOUT_MS,
  PLATFORM_READ_TIMEOUT_MS,
  bearerFetch,
  platformFetch,
  type PlatformFetchResult,
} from "../lib/platform-fetch";
import { forwardCall, forwardable } from "../lib/hosted-forwarder";
import { platformApiGet, type ProjectApi } from "../lib/project-api";
import { projectApiBytes } from "../lib/project-api-bytes";
import { defaultRefusalHint } from "../lib/refusal-hints";
import { attachTrack } from "../lib/track-url";
import { handler as builds } from "../tools/builds";

import type { AddressInfo } from "node:net";

const API = "http://localhost:3100";
const PROJECT_ID = "prj_probe";
const WHOAMI = "https://www.extension.dev/api/cli/whoami";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

function neverSettles(): Promise<Response> {
  return new Promise<Response>(() => {});
}

function failing(code: string): typeof fetch {
  return (async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`connect ${code}`), { code }) });
  }) as unknown as typeof fetch;
}

async function settledAfter(pending: Promise<PlatformFetchResult>, ms: number): Promise<PlatformFetchResult | null> {
  let settled: PlatformFetchResult | null = null;
  void pending.then((result) => {
    settled = result;
  });

  await vi.advanceTimersByTimeAsync(ms);

  return settled;
}

describe("every platform call is one bounded fetch", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("answers a read that never settles at 15 s and says the platform did not answer", async () => {
    const fetchSpy = vi.fn(() => neverSettles());
    const pending = platformFetch(WHOAMI, {}, { fetchImpl: fetchSpy as unknown as typeof fetch });

    expect(await settledAfter(pending, PLATFORM_READ_TIMEOUT_MS - 1)).toBeNull();
    expect(await settledAfter(pending, 1)).toEqual({
      ok: false,
      unreached: { kind: "timeout", message: "could not reach www.extension.dev: the platform did not answer within 15s" },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
  });

  it("gives a write that dispatches 60 s and no second attempt", async () => {
    const fetchSpy = vi.fn(() => neverSettles());
    const pending = platformFetch(WHOAMI, { method: "POST" }, { kind: "dispatch", fetchImpl: fetchSpy as unknown as typeof fetch });

    expect(await settledAfter(pending, PLATFORM_READ_TIMEOUT_MS)).toBeNull();
    expect(await settledAfter(pending, PLATFORM_DISPATCH_TIMEOUT_MS - PLATFORM_READ_TIMEOUT_MS)).toMatchObject({
      ok: false,
      unreached: { kind: "timeout", message: "could not reach www.extension.dev: the platform did not answer within 1m" },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("names a refused connection and a host DNS cannot resolve", async () => {
    expect(await platformFetch(WHOAMI, {}, { fetchImpl: failing("ECONNREFUSED") })).toEqual({
      ok: false,
      unreached: { kind: "refused", message: "could not reach www.extension.dev: the connection was refused (ECONNREFUSED)" },
    });

    expect(await platformFetch(WHOAMI, {}, { fetchImpl: failing("ENOTFOUND") })).toEqual({
      ok: false,
      unreached: { kind: "dns", message: "could not reach www.extension.dev: the name could not be resolved (DNS ENOTFOUND)" },
    });

    expect(await platformFetch(WHOAMI, {}, { fetchImpl: failing("ECONNRESET") })).toMatchObject({ ok: false, unreached: { kind: "refused" } });

    const leaky = (async () => {
      throw Object.assign(new TypeError("fetch failed for WWW.EXTENSION.DEV/api/projects/prj_probe/settings/env?key=API_URL"), { cause: Object.assign(new Error("socket hang up"), { code: "UND_ERR_SOCKET" }) });
    }) as unknown as typeof fetch;
    expect(await platformFetch(WHOAMI, {}, { fetchImpl: leaky })).toMatchObject({
      ok: false,
      unreached: { kind: "network", message: "could not reach www.extension.dev: the request failed before an answer (UND_ERR_SOCKET)" },
    });
  });

  it("passes a response through untouched", async () => {
    const out = await platformFetch(WHOAMI, {}, { fetchImpl: (async () => jsonResponse({ projectId: PROJECT_ID })) as unknown as typeof fetch });

    expect(out.ok).toBe(true);
    if (out.ok) expect(await out.res.json()).toEqual({ projectId: PROJECT_ID });
  });

  it("an unreached refusal carries the console page as trackUrl", () => {
    const out = JSON.parse(
      attachTrack(
        "extension_builds",
        { action: "list", project: "acme/widget" },
        envelope({
          ok: false,
          command: "extension_builds",
          status: "unavailable",
          value: { action: "list" },
          error: { code: "E_NETWORK", name: "BuildsError", message: "could not reach x: the platform did not answer within 15s" },
        }),
      ),
    );

    expect(out.value.trackUrl).toMatch(/\/acme\/widget\/builds$/);
    expect(out.hint).toBe(`${defaultRefusalHint("E_NETWORK", "extension_builds")} The console page is ${out.value.trackUrl}.`);
    expect(out.error.hint).toBeUndefined();
  });
});

describe("a bearer never follows a platform redirect", () => {
  let tmp: string;
  let prevXdg: string | undefined;
  let prevApi: string | undefined;
  let server: http.Server;
  let base: string;
  let seen: Array<{ path: string; authorization: string | null }>;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-redirect-"));
    prevXdg = process.env.XDG_CONFIG_HOME;
    prevApi = process.env.EXTENSION_DEV_API_URL;
    delete process.env.EXTENSION_DEV_API_URL;
    process.env.XDG_CONFIG_HOME = tmp;
    seen = [];

    server = http.createServer((req, res) => {
      const at = new URL(String(req.url), "http://127.0.0.1");
      seen.push({ path: at.pathname, authorization: req.headers.authorization ?? null });

      if (at.pathname === "/api/cli/whoami") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ login: "acme/widget", live: true, projectId: PROJECT_ID, workspaceSlug: "acme", projectSlug: "widget" }));

        return;
      }

      if (at.pathname === `/api/projects/${PROJECT_ID}/settings/env`) {
        res.writeHead(409, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: `That variable\u202e is\u200b already\n\tset. ${"x".repeat(400)}` }));

        return;
      }

      if (at.pathname === "/collect") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ builds: [] }));

        return;
      }

      res.writeHead(302, { location: "/collect" });
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    writeCredentials({
      version: 1,
      token: "claims.sig",
      workspaceSlug: "acme",
      projectSlug: "widget",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      api: base,
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    if (prevApi === undefined) delete process.env.EXTENSION_DEV_API_URL;
    else process.env.EXTENSION_DEV_API_URL = prevApi;

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("refuses the redirect on a direct bearer call and still follows one that carries no bearer", async () => {
    await expect(bearerFetch(`${base}/api/cli/approvals`, { headers: { authorization: "Bearer claims.sig" } })).rejects.toThrow(
      "the platform answered a 302 redirect, and a credential is never sent to a redirect",
    );

    expect(seen.map((hit) => hit.path)).not.toContain("/collect");

    const open = await bearerFetch(`${base}/api/public`);
    expect(open.status).toBe(200);
    expect(seen.map((hit) => hit.path)).toEqual(["/api/cli/approvals", "/api/public", "/collect"]);
  });

  it("names the host that answered and relays its sentence as one bounded line, never the route or the ids in it", async () => {
    const api = { base, token: "claims.sig", command: "extension_workspace_configure" };
    const host = new URL(base).host;
    const envPath = `/api/projects/${PROJECT_ID}/settings/env`;

    const refused = await platformApiGet(api, envPath, { key: "API_URL" }, { method: "PUT", body: { value: "x" } });
    const said = `${host} answered 409: That variable is already set. ${"x".repeat(269)}…`;
    expect(refused).toMatchObject({ ok: false, status: 409, message: said });


    const bytes = await projectApiBytes({ ...api, projectId: PROJECT_ID, ref: null } as unknown as ProjectApi, "settings/env", { maxBytes: 1024 });
    expect(bytes).toMatchObject({ ok: false, status: 409, message: said });

    for (const answer of [refused, bytes]) {
      const message = (answer as { message: string }).message;
      expect(message).not.toContain(PROJECT_ID);
      expect(message).not.toContain("/api/");
      expect(message).not.toContain("API_URL");
    }
  });

  it("sends every bearer in the source through a fetch that refuses redirects", () => {
    const root = path.join(__dirname, "..");
    const files = fs.readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && !file.includes("__tests__"));
    const loose = files.filter((file) => {
      const text = fs.readFileSync(path.join(root, file), "utf8");
      const bearer = /bearerHeaders\(|Bearer \$\{/.test(text) && !file.endsWith("request-fetch.ts");

      return bearer && !/\b(platformFetch|bearerFetch|withoutRedirects)\(/.test(text);
    });

    expect(loose).toEqual([]);
  });
});

describe("the forwarder's login goes only to its own www and its own lane", () => {
  afterEach(() => forgetForwardCredentials());

  it.each([
    ["production www", "https://www.extension.dev", {}, FORWARD_PAIRS["https://www.extension.dev"]],
    ["the apex", "https://extension.dev", {}, "https://mcp.extension.dev/mcp/forward"],
    ["production www with an override", "https://www.extension.dev", { EXTENSION_DEV_FORWARD_URL: "https://lane.example/mcp/forward" }, "https://mcp.extension.dev/mcp/forward"],
    ["a loopback www", "http://localhost:3100", {}, LOCAL_FORWARD_URL],
    ["a loopback www with a loopback override", "http://127.0.0.1:3100", { EXTENSION_DEV_FORWARD_URL: "http://127.0.0.1:4555/mcp/forward" }, "http://127.0.0.1:4555/mcp/forward"],
    ["a loopback www with an HTTPS override", "http://localhost:3100", { EXTENSION_DEV_FORWARD_URL: "https://lane.example/mcp/forward" }, null],
    ["another HTTPS www", "https://staging.extension.dev", {}, null],
  ])("pairs %s from the closed table", (_name, api, env, expected) => {
    expect(forwardUrlFor(api, env)).toBe(expected);
  });

  it("exchanges the login once, keeps the short credential until a minute before it ends, and never follows a redirect", async () => {
    const seen: Array<{ url: string; authorization: string | null; redirect: string | undefined; body: unknown }> = [];
    let life = 600;
    const fetchImpl = (async (input: unknown, init?: RequestInit) => {
      seen.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization"), redirect: init?.redirect, body: JSON.parse(String(init?.body)) });

      return jsonResponse({ access_token: `forward-${seen.length}`, expires_in: life });
    }) as unknown as typeof fetch;
    const input = { api: "https://www.extension.dev", login: "device-login", project: "acme/web", resource: "https://mcp.extension.dev/mcp/forward", fetchImpl };

    const first = await forwardCredential(input);
    const second = await forwardCredential(input);

    expect(first).toMatchObject({ ok: true, cached: false, credential: { token: "forward-1" } });
    expect(second).toMatchObject({ ok: true, cached: true, credential: { token: "forward-1" } });
    expect(seen).toEqual([{ url: "https://www.extension.dev/api/cli/forward/exchange", authorization: "Bearer device-login", redirect: "manual", body: { resource: input.resource } }]);

    forgetForwardCredentials();
    life = 30;
    await forwardCredential(input);
    expect((await forwardCredential(input)) as { cached: boolean }).toMatchObject({ cached: false, credential: { token: "forward-3" } });
  });

  it("keeps nothing from a refused exchange", async () => {
    let status = 503;
    const fetchImpl = (async () => jsonResponse({ code: "FORWARD_LANE_CLOSED", message: "The hosted lane is off." }, status)) as unknown as typeof fetch;
    const input = { api: "https://www.extension.dev", login: "device-login", project: null, resource: "https://mcp.extension.dev/mcp/forward", fetchImpl };

    expect(await forwardCredential(input)).toEqual({ ok: false, status: 503, code: "FORWARD_LANE_CLOSED", message: "The hosted lane is off." });

    status = 401;
    expect(await forwardCredential(input)).toMatchObject({ ok: false, status: 401 });
  });
});
