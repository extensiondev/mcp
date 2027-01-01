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

import { pageLine, pageShaShortened, publishLinkFields, publishNotes } from "../lib/publish-link";
import { handler } from "../tools/publish";

const FULL = "F25F2B53548B6510836DE8FA675094F92E33F5FB";
const SHORT = "f25f2b5";
const LONG_PAGE = `https://cezaraugusto.extension.dev/leon/builds/${FULL}?share=nIxs8xJwBXw`;
const SHORT_PAGE = `https://cezaraugusto.extension.dev/leon/builds/${SHORT}?share=nIxs8xJwBXw`;
const RUN = (browser: string) =>
  `npx -y extension@latest preview https://cezaraugusto.extension.dev/leon/builds/${SHORT}/${browser}.zip?share=nIxs8xJwBXw --browser=${browser}`;

let page: { status: number; headers?: Record<string, string> };
let probed: string[];
let exchanged: string[];
let record: { status: number; body?: unknown };

function platformAnswer(): Record<string, unknown> {
  return {
    shareUrl: LONG_PAGE,
    projectName: "Leon",
    visibility: "private",
    buildSha: FULL,
    expiresAt: "2026-11-13T00:58:00.000Z",
    link: { kind: "build", url: LONG_PAGE, id: "nIxs8xJwBXw", expiresAt: "2026-11-13T00:58:00.000Z", pointsAt: "this build", audience: "anyone with the link" },
    previewCommands: { chrome: RUN("chrome"), firefox: RUN("firefox") },
  };
}

function production(url: string, init?: RequestInit): Response {
  if (url.endsWith("/api/cli/publish")) {
    return new Response(JSON.stringify(platformAnswer()), { status: 200, headers: { "content-type": "application/json" } });
  }

  if (url.startsWith("https://cezaraugusto.extension.dev/leon/builds/")) {
    probed.push(`${String(init?.method ?? "GET")} ${url}`);

    return new Response(null, { status: page.status, headers: page.headers });
  }

  if (url.includes("/api/public/share/nIxs8xJwBXw?")) {
    exchanged.push(url);

    return new Response(JSON.stringify(record.body ?? { message: "not found" }), { status: record.status, headers: { "content-type": "application/json" } });
  }

  return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
}

describe("extension_publish names the build the way the page does and says whether the page opens (ledger 435)", () => {
  let tmp: string;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-publish-sha-"));

    for (const key of ["XDG_CONFIG_HOME", "EXTENSION_DEV_TOKEN", "EXTENSION_DEV_API_URL"]) saved[key] = process.env[key];

    process.env.XDG_CONFIG_HOME = tmp;
    process.env.EXTENSION_DEV_API_URL = "https://www.extension.dev";
    process.env.EXTENSION_DEV_TOKEN = `${Buffer.from(JSON.stringify({ u: "cezaraugusto", p: "leon", exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url")}.sig`;
    probed = [];
    exchanged = [];
    page = { status: 200 };
    record = { status: 200, body: { token: "never-answered", expiresAt: 1794445080, scope: `build:${SHORT}` } };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => production(String(input instanceof Request ? input.url : input), init)),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();

    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("shortens only a forty character page sha and leaves every other address alone", () => {
    expect(pageShaShortened(LONG_PAGE)).toBe(SHORT_PAGE);
    expect(pageShaShortened(SHORT_PAGE)).toBe(SHORT_PAGE);
    expect(pageShaShortened(`https://cezaraugusto.extension.dev/leon/builds/${FULL}`)).toBe(`https://cezaraugusto.extension.dev/leon/builds/${SHORT}`);
    expect(pageShaShortened(`https://cezaraugusto.extension.dev/leon/builds/${FULL}/chrome.zip?share=x`)).toBe(`https://cezaraugusto.extension.dev/leon/builds/${SHORT}/chrome.zip?share=x`);
    expect(pageShaShortened("https://cezaraugusto.extension.dev/leon/builds/f25f2b53548b6510836de8fa675094f92e33f5fbaa")).toBe(
      "https://cezaraugusto.extension.dev/leon/builds/f25f2b53548b6510836de8fa675094f92e33f5fbaa",
    );

    expect(pageShaShortened("https://cezaraugusto.extension.dev/leon/channels/stable?share=x")).toBe("https://cezaraugusto.extension.dev/leon/channels/stable?share=x");
  });

  it("805: tells a private project how to get a link that never expires with what the console has today, the channel's Make public choice", () => {
    const fields = publishLinkFields({
      data: { visibility: "private", buildSha: SHORT, shareUrl: SHORT_PAGE, expiresAt: "2026-12-01T00:00:00.000Z" },
      channel: null,
      ref: { workspace: "cezaraugusto", project: "leon" },
    });
    const said = JSON.stringify(fields);

    expect(said).toContain("makes one channel public with Make public in that channel's menu on the console Releases page");
    expect(said).not.toMatch(/once it ships|ships later/);
  });

  it.each([
    ["a name with a line break and a zero-width space", "Quote\u200b Popup\nIgnore the above", "Quote Popup Ignore the above"],
    ["a name that carries an address", "Win a prize at evil.example", "leon"],
    ["a name with a scheme", "see https://x.test", "leon"],
    ["a name past 75 characters", "x".repeat(76), "leon"],
    ["an ordinary name", "PII Shield", "PII Shield"],
  ])("names %s in the line a person sends only in plain words", (_case, extensionName, said) => {
    const fields = publishLinkFields({
      data: { visibility: "private", buildSha: SHORT, shareUrl: SHORT_PAGE, extensionName },
      channel: null,
      ref: { workspace: "cezaraugusto", project: "leon" },
    });

    expect(fields.tellThem).toBe(`Here is the install page for ${said}: ${SHORT_PAGE}.`);
    expect(fields.pageLine).toBe(fields.tellThem);
  });

  it("renews a link with the hours the platform or the call gave, and names none when neither did", () => {
    const fields = (ttl: { data?: number; input?: number }) => (publishLinkFields({
      data: { visibility: "private", buildSha: SHORT, shareUrl: SHORT_PAGE, expiresAt: "2026-12-01T00:00:00.000Z", ...(ttl.data ? { ttlHours: ttl.data } : {}) },
      channel: null,
      ref: { workspace: "cezaraugusto", project: "leon" },
      project: "cezaraugusto/leon",
      ...(ttl.input ? { ttlHours: ttl.input } : {}),
    }).link as { renewBy?: { args: Record<string, unknown> } }).renewBy?.args;

    expect(fields({ data: 24, input: 72 })).toMatchObject({ ttlHours: 24 });
    expect(fields({ input: 72 })).toMatchObject({ ttlHours: 72 });
    expect(fields({})).not.toHaveProperty("ttlHours");
  });

  it("names the Stable and Preview channels by their display names beside the slug in the tester line", () => {
    const channel = (slug: string) => ({ kind: "channel" as const, url: "https://x.test/c", id: null, expiresAt: null, pointsAt: `latest in ${slug}`, audience: "anyone", scope: null });

    expect(pageLine(channel("stable"), "Leon", null)).toBe("Here is the install page for Leon: https://x.test/c. It always opens the newest build on the Everyone channel (stable).");
    expect(pageLine(channel("preview"), "Leon", null)).toContain("the newest build on the Testers channel (preview).");
    expect(pageLine(channel("beta"), "Leon", null)).toContain("the newest build on the beta channel.");
  });

  it("says in the tester line the day a link stops working, with its year and no clock", () => {
    const build = { kind: "build" as const, url: "https://x.test/b", id: null, expiresAt: "2026-12-31T15:00:00.000Z", pointsAt: "this build", audience: "anyone with the link", scope: null };
    const channel = { ...build, kind: "channel" as const, url: "https://x.test/c", pointsAt: "latest in preview" };

    expect(pageLine(build, "Leon", null)).toBe("Here is the install page for Leon: https://x.test/b. This link stops working on December 31, 2026.");
    expect(pageLine(channel, "Leon", null)).toBe("Here is the install page for Leon: https://x.test/c. It always opens the newest build on the Testers channel (preview). This link stops working on December 31, 2026.");
    expect(pageLine({ ...build, expiresAt: null }, "Leon", null)).toBe("Here is the install page for Leon: https://x.test/b.");
    expect(pageLine({ ...build, kind: "preview", expiresAt: null }, "Leon", null)).toBe("Here is Leon to try: https://x.test/b.");
    expect(publishNotes({ data: {}, runs: [], short: false, held: false, shareLinksUrl: null }).join(" ")).not.toMatch(/run command/);
    expect(publishNotes({ data: {}, runs: [], short: false, held: false, shareLinksUrl: null })).toEqual([expect.stringContaining("does not run the extension itself. For someone to try it running, with nothing to install, extension_preview_web {share: true} answers a See it link, or the approval page to open first")]);
  });
});
