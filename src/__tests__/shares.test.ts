import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handler, schema } from "../tools/shares";
import * as sharesTool from "../tools/shares";
import { forwardable } from "../lib/hosted-forwarder";
import { parseArtifactRef } from "../lib/artifacts-api";
import { uploadPreview } from "../lib/preview-upload";
import { shareExpirySentence } from "../lib/share-expiry";
import { recordSharedPreview, sharedPreviewsPath } from "../lib/share-record";
import { writeShareSignIn } from "../lib/share-sign-in";

import type { ToolModule } from "../lib/tool-dispatch";

const LOCAL_ID = "gen_00000000000000000000000000000001";
const REMOTE_ID = "gen_00000000000000000000000000000002";
const GONE_ID = "gen_00000000000000000000000000000003";
const FULL_ID = `gen_${"0123456789abcdef".repeat(4)}`;

function tmpProject(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "shares-tool-"));
}

function seedRecord(dir: string, artifactId: string, expiresAt?: string) {
  recordSharedPreview(dir, {
    sharedAt: "2026-07-20T10:00:00.000Z",
    previewUrl: `https://preview.extension.dev/?preview=${artifactId}`,
    artifactId,
    revokeUrl: `https://www.extension.dev/api/artifacts/${artifactId}`,
    browser: "chrome",
    distDir: path.join(dir, "dist", "chrome"),
    ...(expiresAt ? { expiresAt } : {}),
  });
}

function listingFetch(body: unknown, status = 200): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  })) as unknown as typeof fetch;
}

describe("extension_shares", () => {
  const origFetch = global.fetch;
  const origToken = process.env.EXTENSION_DEV_TOKEN;
  const origGate = process.env.EXTENSION_DEV_APPROVAL_GATE;
  const origXdg = process.env.XDG_CONFIG_HOME;
  const origAppData = process.env.APPDATA;
  let emptyConfig = "";

  beforeEach(() => {
    process.env.EXTENSION_DEV_TOKEN = "test-token";
    emptyConfig = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-shares-config-"));
    process.env.XDG_CONFIG_HOME = emptyConfig;
    process.env.APPDATA = emptyConfig;
    process.env.EXTENSION_DEV_APPROVAL_GATE = "0";
    global.fetch = (async () => {
      throw new Error("no test may reach the real platform");
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = origFetch;
    if (origToken === undefined) delete process.env.EXTENSION_DEV_TOKEN;
    else process.env.EXTENSION_DEV_TOKEN = origToken;
    if (origGate === undefined) delete process.env.EXTENSION_DEV_APPROVAL_GATE;
    else process.env.EXTENSION_DEV_APPROVAL_GATE = origGate;

    fs.rmSync(emptyConfig, { recursive: true, force: true });
    if (origXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origXdg;
    if (origAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = origAppData;
  });

  it("1727: lists and revokes with the share sign-in when no project login is held, sending no project header", async () => {
    const MINE = `gen_${"a".repeat(32)}`;
    delete process.env.EXTENSION_DEV_TOKEN;
    writeShareSignIn("https://www.extension.dev", { token: "share.sig", expiresAt: Math.floor(Date.now() / 1000) + 3600, tokenKind: "share", login: "stranger" });
    const sent: Array<{ url: string; method: string; headers: Headers }> = [];
    global.fetch = (async (input: string, init?: RequestInit) => {
      sent.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers) });

      return init?.method === "DELETE"
        ? new Response(JSON.stringify({ artifactId: MINE, revoked: true }), { status: 200 })
        : new Response(JSON.stringify({ artifacts: [{ artifactId: MINE, live: true, previewUrl: `https://preview.extension.dev/?preview=${MINE}` }], count: 1 }), { status: 200 });
    }) as unknown as typeof fetch;

    const listed = JSON.parse(await handler({ action: "list" }));
    const revoked = JSON.parse(await handler({ action: "revoke", url: `https://preview.extension.dev/?preview=${MINE}` }));

    expect(listed.ok).toBe(true);
    expect(listed.value.signIn).toBe("share");
    expect(listed.value.shares).toEqual([{ ending: MINE.slice(-6), live: true }]);
    expect(revoked.status).toBe("revoked");
    expect(sent.map((req) => `${req.method} ${new URL(req.url).pathname}`)).toEqual(["GET /api/artifacts", `DELETE /api/artifacts/${MINE}`]);
    expect(sent.every((req) => req.headers.get("authorization") === "Bearer share.sig" && !req.headers.has("x-extensiondev-project"))).toBe(true);
    expect(JSON.stringify([listed, revoked])).not.toContain("share.sig");
    expect(JSON.stringify([listed, revoked])).not.toContain(MINE);
  });

  it("extends and revokes a share sign-in's link named by its ending, among the person's own live links only, and refuses a bad, missing or shared ending before any change", async () => {
    const MINE = `gen_${"a".repeat(26)}Qx7-k2`;
    const TWIN_A = `gen_${"c".repeat(26)}zz99zz`;
    const TWIN_B = `gen_${"d".repeat(26)}zz99zz`;
    delete process.env.EXTENSION_DEV_TOKEN;
    writeShareSignIn("https://www.extension.dev", { token: "share.sig", expiresAt: Math.floor(Date.now() / 1000) + 3600, tokenKind: "share", login: "stranger" });
    const sent: string[] = [];
    global.fetch = (async (input: string, init?: RequestInit) => {
      const url = new URL(String(input));
      sent.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);

      if (!init?.method || init.method === "GET") return new Response(JSON.stringify({ artifacts: [MINE, TWIN_A, TWIN_B].map((artifactId) => ({ artifactId, live: true })), count: 3 }), { status: 200 });

      const id = url.pathname.split("/").pop();

      return init.method === "DELETE"
        ? new Response(JSON.stringify({ artifactId: id, revoked: true }), { status: 200 })
        : new Response(JSON.stringify({ artifactId: id, live: true, expiresAt: "2099-12-24T09:00:00.000Z", maxExpiresInDays: 25 }), { status: 200 });
    }) as unknown as typeof fetch;

    const extended = JSON.parse(await handler({ action: "extend", ending: "Qx7-k2", expiresInDays: 3 }));
    const revoked = JSON.parse(await handler({ action: "revoke", ending: "Qx7-k2" }));
    const several = JSON.parse(await handler({ action: "revoke", links: ["Qx7-k2"] }));

    expect(extended).toMatchObject({ ok: true, status: "extended", value: { ending: "Qx7-k2" } });
    expect(extended.hint).toMatch(/^The share link ending Qx7-k2 is extended\./);
    expect(revoked).toMatchObject({ ok: true, status: "revoked", value: { ending: "Qx7-k2" } });
    expect(several).toMatchObject({ ok: true, value: { links: [{ ending: "Qx7-k2", revoked: true }] } });
    expect(sent.filter((line) => !line.startsWith("GET"))).toEqual([`PATCH /api/artifacts/${MINE}`, `DELETE /api/artifacts/${MINE}`, `DELETE /api/artifacts/${MINE}`]);
    expect(sent.filter((line) => line.startsWith("GET")).every((line) => line.includes("live"))).toBe(true);
    expect(JSON.stringify([extended, revoked, several])).not.toContain(MINE);

    sent.length = 0;
    const twin = JSON.parse(await handler({ action: "revoke", ending: "zz99zz" }));
    const none = JSON.parse(await handler({ action: "extend", ending: "nope00", expiresInDays: 3 }));
    const bad = JSON.parse(await handler({ action: "revoke", ending: "Qx7" }));
    const pasted = JSON.parse(await handler({ action: "revoke", links: ["https://acme.extension.dev/alpha?share=Qm9vazEyMzQ"] }));

    expect([twin.error.code, none.error.code, bad.error.code, pasted.status]).toEqual(["LINK_ENDING_AMBIGUOUS", "LINK_ENDING_NOT_FOUND", "LINK_ENDING_INVALID", "bad-request"]);
    expect(none.hint).toContain("Share links page");
    expect(sent.every((line) => line.startsWith("GET"))).toBe(true);
    expect(JSON.stringify([twin, none, bad, pasted])).not.toMatch(new RegExp(`${TWIN_A}|${TWIN_B}|Qm9vazEyMzQ`));

    sent.length = 0;
    global.fetch = (async (input: string, init?: RequestInit) => {
      sent.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);

      return new Response(JSON.stringify({ artifacts: [{ artifactId: MINE, live: true, slug: "pii-shield", owner: { url: `https://preview.extension.dev/?preview=${MINE}` }, sharedBy: { tokenId: "tok_9" }, shareCode: "Qm9vazEyMzQ" }], count: 1, truncated: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const beyond = JSON.parse(await handler({ action: "revoke", ending: "Qx7-k2" }));
    const beyondSeveral = JSON.parse(await handler({ action: "revoke", links: ["Qx7-k2"] }));
    const rows = JSON.parse(await handler({ action: "list" }));

    expect([beyond.error.code, beyondSeveral.error.code]).toEqual(["LINK_ENDING_UNREADABLE", "LINK_ENDING_UNREADABLE"]);
    expect(beyond.hint).toContain("Share links page");
    expect(sent.every((line) => line.startsWith("GET"))).toBe(true);
    expect(rows.value.shares).toEqual([{ ending: "Qx7-k2", slug: "pii-shield", live: true }]);
  });

  it("revokes several of a share sign-in's own shares in one call, one DELETE each, and refuses a list with a non-share before sending", async () => {
    const first = `gen_${"a".repeat(64)}`;
    const second = `gen_${"b".repeat(64)}`;
    delete process.env.EXTENSION_DEV_TOKEN;
    writeShareSignIn("https://www.extension.dev", { token: "share.sig", expiresAt: Math.floor(Date.now() / 1000) + 3600, tokenKind: "share", login: "stranger" });
    const sent: string[] = [];
    global.fetch = (async (input: string, init?: RequestInit) => {
      const id = new URL(String(input)).pathname.split("/").pop();
      sent.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);

      return new Response(JSON.stringify({ artifactId: id, revoked: true, revokedAt: "2026-12-12T23:00:00.000Z", files: "deleted" }), { status: 200 });
    }) as unknown as typeof fetch;

    const refused = JSON.parse(await handler({ action: "revoke", links: [first, "https://acme.extension.dev/alpha?share=Qm9vazEyMzQ"] }));

    expect(refused).toMatchObject({ ok: false, status: "bad-request" });
    expect(sent).toEqual([]);

    const out = JSON.parse(await handler({ action: "revoke", links: [first, `https://preview.extension.dev/?preview=${second}`, first] }));

    expect(out).toMatchObject({ ok: true, status: "revoked", value: { signIn: "share", revoked: 2, failed: 0 } });
    expect(sent).toEqual([`DELETE /api/artifacts/${first}`, `DELETE /api/artifacts/${second}`]);
  });

  it("extends with the share sign-in by PATCH, with no approval, and says the expiry and the room left (ruling 2026-12-10)", async () => {
    const MINE = `gen_${"b".repeat(32)}`;
    delete process.env.EXTENSION_DEV_TOKEN;
    writeShareSignIn("https://www.extension.dev", { token: "share.sig", expiresAt: Math.floor(Date.now() / 1000) + 3600, tokenKind: "share", login: "stranger" });
    const sent: Array<{ method: string; path: string; body: string }> = [];
    global.fetch = (async (input: string, init?: RequestInit) => {
      sent.push({ method: init?.method ?? "GET", path: new URL(String(input)).pathname, body: String(init?.body ?? "") });

      return JSON.parse(String(init?.body)).expiresInDays > 25
        ? new Response(JSON.stringify({ code: "SHARE_EXPIRY_PAST_MAX", message: "At most 25 days.", maxExpiresInDays: 25 }), { status: 409 })
        : new Response(JSON.stringify({ artifactId: MINE, kind: "dist", live: true, expiresAt: "2099-12-24T09:00:00.000Z", maxExpiresInDays: 25 }), { status: 200 });
    }) as unknown as typeof fetch;

    const extended = JSON.parse(await handler({ action: "extend", artifactId: MINE, expiresInDays: 14 }));
    const refused = JSON.parse(await handler({ action: "extend", artifactId: MINE, expiresInDays: 30 }));
    const malformed = JSON.parse(await handler({ action: "extend", artifactId: MINE, expiresInDays: 1.5 }));

    expect(extended).toMatchObject({ ok: true, status: "extended", value: { expiresAt: "2099-12-24T09:00:00.000Z", maxExpiresInDays: 25 } });
    expect(extended.hint).toMatch(/It expires in \d+ days;/);
    expect(extended.hint).not.toContain("UTC");

    for (const [at, room, said] of [
      ["2026-12-31T09:00:00.000Z", undefined, "It expires in 24 hours."],
      ["2026-12-30T09:30:00.000Z", undefined, "It expires in under an hour."],
      ["2027-01-01T20:00:00.000Z", undefined, "It expires in 3 days."],
      ["2026-12-31T08:24:00.000Z", undefined, "It expires in 24 hours."],
      ["2027-01-06T09:00:00.000Z", 0, "It expires in 7 days and cannot be extended further on this plan."],
      ["2027-01-01T09:00:00.000Z", 1, "It expires in 2 days; extension_shares_manage {action: \"extend\", expiresInDays} can move that to at most 1 day from now."],
      ["2026-12-29T09:00:00.000Z", 25, "It has already expired."],
      ["not a date", 25, ""],
    ] as const) {
      expect(shareExpirySentence(at, room, Date.parse("2026-12-30T09:00:00.000Z"))).toBe(said);
    }

    expect(extended.hint).toContain("at most 25 days from now");
    expect(refused).toMatchObject({ ok: false, status: "extend-failed", value: { maxExpiresInDays: 25 } });
    expect(malformed.status).toBe("bad-request");
    expect(sent).toEqual([
      { method: "PATCH", path: `/api/artifacts/${MINE}`, body: '{"expiresInDays":14}' },
      { method: "PATCH", path: `/api/artifacts/${MINE}`, body: '{"expiresInDays":30}' },
    ]);
  });

  it("sends a create's expiresInDays in the upload and reads back the room the platform answers", async () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), "shares-upload-"));
    fs.writeFileSync(path.join(dist, "manifest.json"), '{"manifest_version":3,"name":"P"}');
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));

      return new Response(JSON.stringify({ artifactId: FULL_ID, previewUrl: `https://preview.extension.dev/?preview=${FULL_ID}`, expiresAt: "2099-12-24T09:00:00.000Z", maxExpiresInDays: 30 }), { status: 201 });
    }) as unknown as typeof fetch;

    try {
      const out = await uploadPreview({ distDir: dist, manifest: { name: "P" }, browser: "chrome", token: "t", fetchImpl, expiresInDays: 14 });

      expect(body.expiresInDays).toBe(14);
      expect(out.ok && out.data.maxExpiresInDays).toBe(30);
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });

  it("names the tool and defaults to listing", () => {
    expect(schema.name).toBe("extension_shares");
    expect(schema.inputSchema.required).toEqual([]);
    expect(
      (schema.inputSchema.properties as any).action.default,
    ).toBe("list");
  });

  it("reads an artifact id out of every url the platform hands back", () => {
    expect(parseArtifactRef(LOCAL_ID)).toBe(LOCAL_ID);
    expect(
      parseArtifactRef(`https://preview.extension.dev/?preview=${LOCAL_ID}`),
    ).toBe(LOCAL_ID);

    expect(
      parseArtifactRef(`https://www.extension.dev/api/artifacts/${LOCAL_ID}`),
    ).toBe(LOCAL_ID);

    expect(
      parseArtifactRef(
        `https://www.extension.dev/api/artifacts/${LOCAL_ID}/source.zip`,
      ),
    ).toBe(LOCAL_ID);

    expect(parseArtifactRef(`https://templates.extension.dev/a/${LOCAL_ID}`)).toBe(
      LOCAL_ID,
    );

    expect(parseArtifactRef("not-a-share")).toBeNull();
    expect(parseArtifactRef("")).toBeNull();
  });

  it("round-trips a full 64-hex id unmangled, bare and inside every url", () => {
    expect(FULL_ID).toHaveLength(68);
    expect(parseArtifactRef(FULL_ID)).toBe(FULL_ID);
    expect(
      parseArtifactRef(`https://preview.extension.dev/?preview=${FULL_ID}`),
    ).toBe(FULL_ID);

    expect(
      parseArtifactRef(`https://www.extension.dev/api/artifacts/${FULL_ID}`),
    ).toBe(FULL_ID);

    expect(
      parseArtifactRef(
        `https://www.extension.dev/api/artifacts/${FULL_ID}/source.zip`,
      ),
    ).toBe(FULL_ID);

    expect(parseArtifactRef(`revoke ${FULL_ID} please`)).toBe(FULL_ID);
  });

  it("refuses a width the mint never issued instead of taking a substring", () => {
    const hex63 = FULL_ID.slice(0, -1);
    const hex65 = `${FULL_ID}0`;
    const hex40 = `gen_${"a".repeat(40)}`;
    expect(parseArtifactRef(hex63)).toBeNull();
    expect(parseArtifactRef(hex65)).toBeNull();
    expect(parseArtifactRef(hex40)).toBeNull();
    expect(
      parseArtifactRef(`https://preview.extension.dev/?preview=${hex65}`),
    ).toBeNull();
  });

  it("776: a signed-out list for a project folder answers the folder's own share record beside the login hint, and nothing is sent", async () => {
    delete process.env.EXTENSION_DEV_TOKEN;
    const dir = tmpProject();
    const reshared = "2026-08-03T10:00:00.000Z";

    seedRecord(dir, LOCAL_ID);
    const written = JSON.parse(fs.readFileSync(sharedPreviewsPath(dir), "utf8"));
    written.shares.push({ sharedAt: reshared, previewUrl: `https://preview.extension.dev/?preview=${LOCAL_ID}`, artifactId: LOCAL_ID, revokeUrl: `https://extension.dev/api/artifacts/${LOCAL_ID}` });
    fs.writeFileSync(sharedPreviewsPath(dir), JSON.stringify(written));
    seedRecord(dir, GONE_ID);

    const forwarded = forwardable(sharesTool as unknown as ToolModule).handler as (args: Record<string, unknown>) => Promise<string>;
    const out = JSON.parse(await forwarded({ projectPath: dir }));

    expect(out).toMatchObject({ ok: true, command: "extension_shares", status: "listed-local-only" });
    expect(out.value.platform).toMatchObject({ listed: false, errorName: "SharesAuthError" });
    expect(out.value.platform.loginHint).toContain("extension_auth");
    expect(out.value.server).toBeUndefined();
    expect(out.value.shares).toEqual([]);
    expect(out.value.localOnly.map((row: { ending: string; sharedAt: string }) => [row.ending, row.sharedAt])).toEqual([
      [LOCAL_ID.slice(-6), reshared],
      [GONE_ID.slice(-6), "2026-07-20T10:00:00.000Z"],
    ]);

    expect(JSON.stringify(out)).not.toMatch(new RegExp(`${LOCAL_ID}|${GONE_ID}`));

    expect(out.value.localRecord).toMatchObject({ path: sharedPreviewsPath(dir), exists: true, entries: 3, shares: 2 });
    expect(out.warnings.join(" ")).toContain("The platform was not asked");

    const bare = JSON.parse(await forwarded({ action: "list" }));
    const revoke = JSON.parse(await forwarded({ action: "revoke", artifactId: LOCAL_ID, projectPath: dir }));

    expect([bare.status, revoke.status]).toEqual(["auth-required", "auth-required"]);
  });
});
