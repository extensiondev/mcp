import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withRequestCredential, type RequestCredential } from "../lib/credential-scope";
import { writeCredentials, type StoredCredentials } from "../lib/credentials";
import { fetchRegistryJson } from "../lib/registry";
import { RegistryAccessTokens } from "../lib/registry-access";

const STORED: StoredCredentials = {
  version: 1,
  token: "stored-long-lived-token",
  workspaceSlug: "acme",
  projectSlug: "widget",
  expiresAt: 0,
  api: "https://www.extension.dev",
};

function setStored(creds: StoredCredentials | null): void {
  fs.rmSync(path.join(configDir, "extension-dev"), { recursive: true, force: true });
  if (creds) writeCredentials(creds);
}

let configDir = "";
const prevXdg = process.env.XDG_CONFIG_HOME;
const prevAppData = process.env.APPDATA;

afterEach(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
  if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = prevXdg;
  if (prevAppData === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = prevAppData;
});

const REF = { workspace: "acme", project: "widget" };
const URL_UNDER_TEST =
  "https://registry.extension.land/acme/widget/_extension-dev/channels.json";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function bearerOf(init?: any): string {
  return String(init?.headers?.authorization ?? "").replace("Bearer ", "");
}

beforeEach(() => {
  delete process.env.EXTENSION_DEV_TOKEN;
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-registry-access-"));
  process.env.XDG_CONFIG_HOME = configDir;
  process.env.APPDATA = configDir;
  setStored(STORED);
});

describe("public projects", () => {
  it("reads in one request and never calls the platform", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: any) => {
      calls.push(String(url));

      return jsonResponse({ "chrome-stable": { sha: "abc1234" } });
    });

    const res = await fetchRegistryJson(URL_UNDER_TEST, fetchImpl as any, {
      ref: REF,
      tokens: new RegistryAccessTokens({ fetchImpl: fetchImpl as any }),
    });

    expect(res.ok).toBe(true);
    expect(calls).toEqual([URL_UNDER_TEST]);
    expect(calls.some((u) => u.includes("access-grant"))).toBe(false);
    expect(calls.some((u) => u.includes("?t="))).toBe(false);
  });

  it("passes a non-auth failure straight through without minting", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 404));
    const res = await fetchRegistryJson(URL_UNDER_TEST, fetchImpl as any, {
      ref: REF,
      tokens: new RegistryAccessTokens({ fetchImpl: fetchImpl as any }),
    });
    expect(res.ok).toBe(false);
    expect((res as { status?: number }).status).toBe(404);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

function claimsToken(u: string, p: string): string {
  return `${Buffer.from(JSON.stringify({ u, p, exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url")}.sig`;
}

class Probe extends RegistryAccessTokens {
  mintFor(ref: { workspace: string; project: string }) {
    return this.get(ref);
  }
}

describe("the grant is asked with the named project's stored login first", () => {
  it("sends the stored login, not EXTENSION_DEV_TOKEN, when both exist", async () => {
    process.env.EXTENSION_DEV_TOKEN = claimsToken("other", "thing");

    try {
      const bearers: string[] = [];
      const fetchImpl = vi.fn(async (_url: any, init?: any) => {
        bearers.push(String(init?.headers?.authorization ?? ""));

        return jsonResponse({ token: "short", expiresAt: Math.floor(Date.now() / 1000) + 600 });
      });
      const grant = await new Probe({ fetchImpl: fetchImpl as any }).mintFor(REF);
      expect(grant).toMatchObject({ status: "ok", token: "short" });
      expect(bearers).toEqual(["Bearer stored-long-lived-token"]);
    } finally {
      delete process.env.EXTENSION_DEV_TOKEN;
    }
  });

  it("does not send an env token whose claims name another project", async () => {
    process.env.EXTENSION_DEV_TOKEN = claimsToken("other", "thing");
    setStored(null);

    try {
      const fetchImpl = vi.fn(async () => jsonResponse({ token: "short", expiresAt: 1 }));
      const grant = await new Probe({ fetchImpl: fetchImpl as any }).mintFor(REF);
      expect(grant).toEqual({ status: "no-credential" });
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      delete process.env.EXTENSION_DEV_TOKEN;
    }
  });

  it("sends an env token whose claims name this project when nothing is stored", async () => {
    process.env.EXTENSION_DEV_TOKEN = claimsToken("acme", "widget");
    setStored(null);

    try {
      const bearers: string[] = [];
      const fetchImpl = vi.fn(async (_url: any, init?: any) => {
        bearers.push(String(init?.headers?.authorization ?? ""));

        return jsonResponse({ token: "short", expiresAt: Math.floor(Date.now() / 1000) + 600 });
      });
      const grant = await new Probe({ fetchImpl: fetchImpl as any }).mintFor(REF);
      expect(grant).toMatchObject({ status: "ok" });
      expect(bearers[0]).toBe(`Bearer ${process.env.EXTENSION_DEV_TOKEN}`);
    } finally {
      delete process.env.EXTENSION_DEV_TOKEN;
    }
  });

  it("reads public off the 400 body's visibility and nothing else", async () => {
    const publicFetch = vi.fn(async () => jsonResponse({ message: "Project is public; no access token is required.", visibility: "public" }, 400));
    expect(await new Probe({ fetchImpl: publicFetch as any }).mintFor(REF)).toEqual({ status: "public" });
    const bareFetch = vi.fn(async () => jsonResponse({ message: "workspaceSlug and projectSlug are required." }, 400));
    expect(await new Probe({ fetchImpl: bareFetch as any }).mintFor(REF)).toMatchObject({ status: "denied", httpStatus: 400 });
  });
});

describe("private projects", () => {
  it("sends the minted token in the Authorization header on the retry and on the next read, and never in a URL", async () => {
    const calls: Array<{ href: string; bearer: string }> = [];
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      const href = String(url);
      calls.push({ href, bearer: bearerOf(init) });

      if (href.includes("/api/access-grant")) {
        return jsonResponse({ token: "short-lived-token", expiresAt: Math.floor(Date.now() / 1000) + 600 });
      }

      return bearerOf(init) === "short-lived-token" ? jsonResponse({ "chrome-stable": { sha: "abc1234" } }) : jsonResponse({ message: "unauthorized" }, 401);
    });
    const tokens = new RegistryAccessTokens({ fetchImpl: fetchImpl as any });
    const read = () => fetchRegistryJson(URL_UNDER_TEST, fetchImpl as any, { ref: REF, tokens });

    expect((await read()).ok).toBe(true);
    expect((await read()).ok).toBe(true);

    expect(calls).toEqual([
      { href: URL_UNDER_TEST, bearer: "" },
      { href: "https://www.extension.dev/api/access-grant", bearer: "stored-long-lived-token" },
      { href: URL_UNDER_TEST, bearer: "short-lived-token" },
      { href: URL_UNDER_TEST, bearer: "short-lived-token" },
    ]);
  });

  it("a member login minted through workspace acme reads private acme/other with the project header, and the acme/widget project token is not sent for it", async () => {
    writeCredentials({
      version: 1,
      token: "member-login-token",
      workspaceSlug: "acme",
      projectSlug: "*",
      kind: "member",
      projectSlugs: ["widget", "other"],
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      api: "https://www.extension.dev",
    });

    const grants: Array<{ authorization: string; project: string; body: unknown }> = [];
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      const href = String(url);

      if (href.includes("/api/access-grant")) {
        grants.push({
          authorization: String(init?.headers?.authorization ?? ""),
          project: String(init?.headers?.["x-extensiondev-project"] ?? ""),
          body: JSON.parse(String(init?.body)),
        });

        return jsonResponse({ token: "short-lived-token", expiresAt: Math.floor(Date.now() / 1000) + 600 });
      }

      if (bearerOf(init) === "short-lived-token") return jsonResponse({ "chrome-stable": { sha: "abc1234" } });

      return jsonResponse({ error: "unauthorized", reason: "missing-token" }, 401);
    });

    const res = await fetchRegistryJson("https://registry.extension.land/acme/other/_extension-dev/channels.json", fetchImpl as any, {
      ref: { workspace: "acme", project: "other" },
      tokens: new RegistryAccessTokens({ fetchImpl: fetchImpl as any }),
    });

    expect(res.ok).toBe(true);
    expect(grants).toEqual([
      { authorization: "Bearer member-login-token", project: "acme/other", body: { workspaceSlug: "acme", projectSlug: "other" } },
    ]);

    expect(JSON.stringify(fetchImpl.mock.calls)).not.toContain("stored-long-lived-token");
  });

  it("asks one file bare, then shares one mint and sends every other file of a concurrent fan-out once, with the grant, and asks bare again after the grant expires only for a public project", async () => {
    let mints = 0;
    let now = Math.floor(Date.now() / 1000);
    let isPrivate = true;
    const reads: string[] = [];
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      const href = String(url);

      if (href.includes("/api/access-grant")) {
        mints += 1;

        return isPrivate ? jsonResponse({ token: `short-lived-${mints}`, expiresAt: now + 600 }) : jsonResponse({ visibility: "public" }, 400);
      }

      reads.push(`${href.split("/_extension-dev/")[1]} ${bearerOf(init)}`);

      if (!isPrivate || bearerOf(init).startsWith("short-lived-")) return jsonResponse({ ok: 1 });

      return jsonResponse({}, 401);
    });

    const tokens = new RegistryAccessTokens({ fetchImpl: fetchImpl as any, nowSeconds: () => now });
    const FILES = ["channels.json", "meta.json", "builds/index.json", "stores/health.json", "stores/status.json", "stores/submissions.json"];
    const fanOut = () => Promise.all(FILES.map((file) => fetchRegistryJson(`https://registry.extension.land/acme/widget/_extension-dev/${file}`, fetchImpl as any, { ref: REF, tokens })));

    expect((await fanOut()).every((r) => r.ok)).toBe(true);
    expect(mints).toBe(1);
    expect(reads.filter((read) => read.endsWith(" "))).toEqual(["channels.json "]);
    expect(reads.filter((read) => read.endsWith(" short-lived-1")).sort()).toEqual(FILES.map((file) => `${file} short-lived-1`).sort());

    now += 3600;
    reads.length = 0;

    expect((await fanOut()).every((r) => r.ok)).toBe(true);
    expect(mints).toBe(2);
    expect(reads.sort()).toEqual(FILES.map((file) => `${file} short-lived-2`).sort());

    now += 3600;
    isPrivate = false;
    reads.length = 0;

    expect((await fanOut()).every((r) => r.ok)).toBe(true);
    expect(mints).toBe(3);
    expect(reads.sort()).toEqual(FILES.map((file) => `${file} `).sort());
  });

  it.each([
    { label: "a caller whose token covers another project", second: { token: "stranger-token", projects: [{ workspace: "evil", project: "x" }] }, grants: 1 },
    { label: "a second caller covering the same project", second: { token: "colleague-token", projects: [REF] }, grants: 2 },
  ])("a cached registry token is served only to the credential that minted it, never to $label", async ({ second, grants }) => {
    const owner: RequestCredential = { token: "owner-token", api: "https://www.extension.dev", projects: [REF], expiresAt: null };
    const other: RequestCredential = { ...owner, ...second };
    const asked: string[] = [];
    const reads: string[] = [];
    const fetchImpl = vi.fn(async (url: any, init?: any) => {
      const href = String(url);

      if (href.includes("/api/access-grant")) {
        const bearer = bearerOf(init);
        asked.push(bearer);

        return jsonResponse({ token: `short-for-${bearer}`, expiresAt: Math.floor(Date.now() / 1000) + 600 });
      }

      reads.push(bearerOf(init));

      return bearerOf(init).startsWith("short-for-") ? jsonResponse({ "chrome-stable": { sha: "abc1234" } }) : jsonResponse({}, 401);
    });
    const tokens = new RegistryAccessTokens({ fetchImpl: fetchImpl as any });
    const read = () => fetchRegistryJson(URL_UNDER_TEST, fetchImpl as any, { ref: REF, tokens });

    expect((await withRequestCredential(owner, read)).ok).toBe(true);
    reads.length = 0;

    const res = await withRequestCredential(other, read);

    expect(reads).not.toContain("short-for-owner-token");
    expect(asked).toHaveLength(grants);
    expect(res.ok).toBe(grants === 2);
    if (grants === 2) expect(reads[reads.length - 1]).toBe(`short-for-${second.token}`);
  });

  it("never posts an expired stored token; it asks for a fresh login instead", async () => {
    setStored({
      ...STORED,
      expiresAt: Math.floor(Date.now() / 1000) - 60,
    });

    const fetchImpl = vi.fn(async () => jsonResponse({}, 401));
    const res = await fetchRegistryJson(URL_UNDER_TEST, fetchImpl as any, {
      ref: REF,
      tokens: new RegistryAccessTokens({ fetchImpl: fetchImpl as any }),
    });
    expect(res.ok).toBe(false);
    expect((res as { message: string }).message).toContain("extension_auth");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      ref: { workspace: "acme", project: "other" },
      detail:
        'No stored login covers acme/other: a project login reads only its own project, and the login stored for acme (acme/widget) does not read it, so run extension_auth_login {action: "login", project: "acme/other"}, or extension_auth_login {action: "login", workspace: "acme", projects: "*"} to cover every project of the workspace in one approval.',
    },
    {
      ref: { workspace: "someone", project: "else" },
      detail:
        'No stored login covers someone/else: a project login reads only its own project, so run extension_auth_login {action: "login", project: "someone/else"}, or extension_auth_login {action: "login", workspace: "someone", projects: "*"} to cover every project of the workspace in one approval.',
    },
  ])("a read of $ref.workspace/$ref.project with no login for it names the exact login call in one sentence", async ({ ref, detail }) => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "unauthorized", reason: "missing-token" }, 401));
    const url = `https://registry.extension.land/${ref.workspace}/${ref.project}/_extension-dev/channels.json`;
    const res = await fetchRegistryJson(url, fetchImpl as any, {
      ref,
      tokens: new RegistryAccessTokens({ fetchImpl: fetchImpl as any }),
    });
    expect(res.ok).toBe(false);
    const message = (res as { message: string }).message;
    expect(message.startsWith(`${url} returned 401`)).toBe(true);
    expect(message.endsWith(` ${detail}`)).toBe(true);
    expect((res as { loginNeeded?: string }).loginNeeded).toBe(detail);
    expect((res as { message: string }).message).not.toContain("set EXTENSION_DEV_TOKEN");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("1781: counts several logins stored for the workspace instead of naming each", async () => {
    writeCredentials({ ...STORED, projectSlug: "gadget", projectId: "prj_gadget", token: "gadget-token" });
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "unauthorized", reason: "missing-token" }, 401));
    const res = await fetchRegistryJson("https://registry.extension.land/acme/other/_extension-dev/channels.json", fetchImpl as any, {
      ref: { workspace: "acme", project: "other" },
      tokens: new RegistryAccessTokens({ fetchImpl: fetchImpl as any }),
    });
    const detail = (res as { loginNeeded?: string }).loginNeeded ?? "";

    expect(detail).toContain("and the 2 logins stored for acme do not read it, so run");
    expect(detail).not.toMatch(/acme\/(widget|gadget)/);
  });

  it("leaves the old behavior untouched when no ref is given", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 401));
    const res = await fetchRegistryJson(URL_UNDER_TEST, fetchImpl as any);
    expect(res.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("a read that carries the grant never sends it off the registry", () => {
  const OTHER_BASE = "https://files.example.org/reg";
  const MOVED = "https://registry.extension.land/acme/widget/_extension-dev/moved.json";
  const ELSEWHERE = "https://cdn.example.net/acme/widget/channels.json";

  afterEach(() => void delete process.env.EXTENSION_DEV_REGISTRY_URL);

  async function readThrough(from: string, to: string, registry?: string) {
    if (registry) process.env.EXTENSION_DEV_REGISTRY_URL = registry;

    const calls: Array<{ href: string; bearer: string }> = [];

    const answer = async (href: string, init: any, followed: number): Promise<Response> => {
      calls.push({ href, bearer: bearerOf(init) });

      if (href.includes("/api/access-grant")) return jsonResponse({ token: "short-lived-token", expiresAt: Math.floor(Date.now() / 1000) + 600 });
      if (href === ELSEWHERE) return jsonResponse({ "chrome-stable": { sha: "abc1234" } });
      if (!bearerOf(init)) return jsonResponse({ message: "unauthorized" }, 401);
      if (href !== from) return jsonResponse({ "chrome-stable": { sha: "abc1234" } });
      if (init.redirect === "manual") return new Response(null, { status: 302, headers: { location: to } });
      if (followed >= 20) throw new TypeError("fetch failed: redirect count exceeded");

      return answer(to, init, followed + 1);
    };

    const fetchImpl = ((url: any, init?: any) => answer(String(url), init, 0)) as typeof fetch;
    const tokens = new RegistryAccessTokens({ fetchImpl });
    const read = () => fetchRegistryJson(from, fetchImpl, { ref: REF, tokens });

    return { results: [await read(), await read()], sent: (href: string) => calls.filter((call) => call.href === href).map((call) => call.bearer) };
  }

  it.each([
    { hop: "to another origin is asked with no Authorization header", from: URL_UNDER_TEST, to: ELSEWHERE, ok: true, bearers: ["", ""] },
    { hop: "that stays under the registry's address keeps the grant", from: URL_UNDER_TEST, to: MOVED, ok: true, bearers: ["short-lived-token", "short-lived-token"] },
    { hop: "to the registry's origin outside its base path is asked with no Authorization header", from: `${OTHER_BASE}/acme/widget/_extension-dev/channels.json`, to: "https://files.example.org/other/channels.json", registry: OTHER_BASE, ok: false, bearers: ["", "", ""] },
  ])("a redirect $hop", async ({ from, to, registry, ok, bearers }) => {
    const { results, sent } = await readThrough(from, to, registry);
    expect(sent(to)).toEqual(bearers);
    expect(results.map((result) => result.ok)).toEqual([ok, ok]);
  });

  it("a redirect loop is followed three hops and then reported as a refused read", async () => {
    const { results, sent } = await readThrough(URL_UNDER_TEST, URL_UNDER_TEST);
    expect(results[0]).toMatchObject({ ok: false, status: 302, message: `${URL_UNDER_TEST} returned 302 even with an access token` });
    expect(sent(URL_UNDER_TEST)).toEqual(["", ...Array(4).fill("short-lived-token"), ...Array(4).fill("short-lived-token")]);
  });
});
