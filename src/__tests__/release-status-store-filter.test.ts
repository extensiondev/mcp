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
import * as releaseStatus from "../tools/release-status";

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
  const frame = await dispatch({ name: "extension_release_read", arguments: args });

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
    expect(out.hint).toMatch(/^This call waited 60 s for the store's review or signing state to change, and it changed: firefox submission 407d0950 \(signed, the store says PUBLIC\)\./);
    expect(lane.map((args) => args.waitSeconds)).toEqual([600, undefined, undefined]);
  });

  it("answers the unchanged state at the bound with the seconds waited, what it waits on and the one call that keeps waiting", async () => {
    stubLane([AWAITING]);

    const out = await ask(ASK);
    const next = `extension_release_read {"include":["stores"],"store":"firefox","submissionId":"407d0950","project":"acme/web","waitSeconds":600}`;

    expect(out).toMatchObject({ ok: true, status: "read" });
    expect(out.value.storeWait).toEqual({ waitedSeconds: 600, changed: false, waitingOn: "firefox submission 407d0950 (submitted, the store says UNREVIEWED)", nextCall: next, pollSeconds: 30 });
    expect(out.hint).toContain(`This call waited 600 s for the store's review or signing state to change, reading every 30 s, and it has not: firefox submission 407d0950 (submitted, the store says UNREVIEWED). To keep waiting, call ${next}.`);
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
