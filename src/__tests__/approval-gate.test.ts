import path from "node:path";
import os from "node:os";
import fs from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { actionFingerprint, evaluateApproval, requestApprovalAfterRefusal } from "../lib/approval-gate";
import { runAsAct, runWithInlineAsk, withRunWhenApproved } from "../lib/approvals-request";
import { runAskingOnly } from "../lib/ask-only";
import { handler as promoteHandler, schema as promoteSchema } from "../tools/release-promote";
import { handler as sharesHandler } from "../tools/shares";
import { approvalRecord, channelServedRefusal, promoteAnswer, submitAnswer } from "./fixtures/platform-answers";

type Call = { key: string; url: string; method: string; body: unknown };

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function router(
  calls: Call[],
  routes: Record<string, (call: Call) => Response>,
): typeof fetch {
  return (async (input: unknown, init?: { method?: string; body?: unknown }) => {
    const url = String(input);
    const method = String(init?.method || "GET").toUpperCase();
    const pathname = new URL(url).pathname;
    let body: unknown;

    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }

    const call: Call = { key: `${method} ${pathname}`, url, method, body };
    calls.push(call);

    for (const [prefix, respond] of Object.entries(routes)) {
      const [rmethod, rpath] = prefix.split(" ");
      if (method === rmethod && pathname.startsWith(rpath)) return respond(call);
    }

    throw new Error(`unrouted ${call.key}`);
  }) as unknown as typeof fetch;
}

const GEN_ID = `gen_${"a".repeat(64)}`;

const WRONG_ENV =
  "This is a test build, but the stable channel takes release builds. Rebuild this commit as a release build (Builds, Rebuild), then release it. The rebuild spends 1 build from the monthly allowance.";

describe("the approval gate guards irreversible outward actions and cannot self-approve", () => {
  let prevToken: string | undefined;
  let prevGate: string | undefined;
  let prevApi: string | undefined;
  let prevFetch: typeof fetch;
  let calls: Call[];

  beforeEach(() => {
    prevToken = process.env.EXTENSION_DEV_TOKEN;
    prevGate = process.env.EXTENSION_DEV_APPROVAL_GATE;
    prevApi = process.env.EXTENSION_DEV_API_URL;
    prevFetch = global.fetch;
    process.env.EXTENSION_DEV_TOKEN = "tok_test";
    process.env.EXTENSION_DEV_API_URL = "https://www.extension.dev";
    calls = [];
  });

  afterEach(() => {
    if (prevToken === undefined) delete process.env.EXTENSION_DEV_TOKEN;
    else process.env.EXTENSION_DEV_TOKEN = prevToken;
    if (prevGate === undefined) delete process.env.EXTENSION_DEV_APPROVAL_GATE;
    else process.env.EXTENSION_DEV_APPROVAL_GATE = prevGate;
    if (prevApi === undefined) delete process.env.EXTENSION_DEV_API_URL;
    else process.env.EXTENSION_DEV_API_URL = prevApi;

    global.fetch = prevFetch;
  });

  const hit = (key: string): boolean => calls.some((c) => c.key === key);

  describe("fingerprint binding", () => {
    it("is deterministic and independent of argument order", () => {
      const a = actionFingerprint("extension_submit", {
        browsers: ["edge", "chrome"],
        buildSha: "abc123",
        channel: "stable",
      });
      const b = actionFingerprint("extension_submit", {
        channel: "stable",
        buildSha: "abc123",
        browsers: ["chrome", "edge"],
      });
      expect(a).toBe(b);
    });

    it("changes with the action, so a submit grant and a promote grant never share a fingerprint", () => {
      const submit = actionFingerprint("extension_submit", {
        buildSha: "abc123",
        channel: "stable",
      });
      const promote = actionFingerprint("extension_release_promote", {
        buildId: "abc123",
        channel: "stable",
      });
      expect(submit).not.toBe(promote);
    });

    it("changes with the arguments, so one build's grant cannot cover another", () => {
      const one = actionFingerprint("extension_submit", { buildSha: "aaa" });
      const two = actionFingerprint("extension_submit", { buildSha: "bbb" });
      expect(one).not.toBe(two);
    });
  });

  describe("the local gate cannot mint its own approval", () => {
    it("returns not-required only when the operator flag is off", async () => {
      const offResult = await evaluateApproval({
        command: "extension_submit",
        action: "extension_submit",
        scope: { buildSha: "abc" },
        description: "x",
        token: "tok",
        enabled: false,
      });
      expect(offResult.blocked).toBe(false);
    });

    it("with no approval id it must reach the server and never approves locally", async () => {
      global.fetch = router(calls, {
        "POST /api/cli/approvals": () =>
          jsonResponse({ approvalId: "apr_x", approvalUrl: "https://www.extension.dev/a" }),
      });

      const result = await evaluateApproval({
        command: "extension_submit",
        action: "extension_submit",
        scope: { buildSha: "abc" },
        description: "x",
        token: "tok",
        enabled: true,
      });
      expect(result.blocked).toBe(true);
      expect(hit("POST /api/cli/approvals")).toBe(true);
    });

    it("1333: a first act call opens the approval itself and answers the link and the call to run; the request asks too, and refuses an act that needs no page", async () => {
      global.fetch = router(calls, {
        "POST /api/cli/approvals": () => jsonResponse({ approvalId: "apr_x", approvalUrl: "https://www.extension.dev/a" }),
      });

      const input = { command: "extension_release_promote", action: "extension_release_promote", scope: { buildId: "abc" }, description: "x", token: "tok", enabled: true };
      const act = { act: "extension_release_promote", args: { buildId: "abc", channel: "stable" } };

      const direct = await runAsAct({ ...act, requested: false }, () => evaluateApproval(input));
      const body = JSON.parse(direct.blocked ? direct.envelope : "{}");

      expect(body).toMatchObject({ status: "approval-required", value: { approvalId: "apr_x", approvalUrl: "https://www.extension.dev/a", runWhenApproved: { tool: "extension_release_promote", arguments: { ...act.args, approvalId: "apr_x" } } } });
      expect(hit("POST /api/cli/approvals")).toBe(true);
      calls.length = 0;
      expect((await runWithInlineAsk(() => evaluateApproval(input))).blocked).toBe(true);
      expect(hit("POST /api/cli/approvals")).toBe(true);
      calls.length = 0;

      const asked = await runAsAct({ ...act, requested: true }, () => runAskingOnly(() => evaluateApproval(input)));

      expect(asked.blocked).toBe(true);
      expect(hit("POST /api/cli/approvals")).toBe(true);

      const answer = JSON.parse(withRunWhenApproved(JSON.stringify({ schema: 1, ok: false, command: "extension_approvals_request", status: "approval-required", value: { approvalId: "apr_x" } }), act.act, act.args));

      expect(answer.value.runWhenApproved).toEqual({ tool: "extension_release_promote", arguments: { ...act.args, approvalId: "apr_x" } });

      const plain = await runAsAct({ act: "extension_workspace_configure", args: {}, requested: true }, () =>
        runAskingOnly(() => evaluateApproval({ ...input, command: "extension_workspace", action: "extension_settings.build", scope: { buildCommand: "pnpm build" } })),
      );

      expect(plain.blocked && JSON.parse(plain.envelope).status).toBe("request-refused");

      calls.length = 0;
      const platformAsked = await runAsAct({ act: "extension_workspace_configure", args: {}, requested: false }, () =>
        evaluateApproval({ ...input, command: "extension_workspace", action: "extension_settings.build", scope: { buildCommand: "pnpm build" }, platformAsked: true }),
      );

      expect(platformAsked.blocked && JSON.parse(platformAsked.envelope).status).toBe("approval-required");
      expect(hit("POST /api/cli/approvals")).toBe(true);
    });
  });
});

describe("the approval gate believes only a complete record", () => {
  const scope = { buildId: "abc1234", channel: "stable" };
  const action = "extension_release_promote";
  const future = new Date(Date.now() + 60_000).toISOString();

  async function verify(record: Record<string, unknown>) {
    return evaluateApproval({
      command: "extension_release_promote",
      action,
      scope,
      description: "Promote.",
      approvalId: "apr_1",
      token: "tok",
      enabled: true,
      fetchImpl: (async () => jsonResponse(record)) as unknown as typeof fetch,
    });
  }

  it("refuses an approved record with no fingerprint", async () => {
    const gate = await verify({ status: "approved", expiresAt: future, used: false });
    expect(gate.blocked).toBe(true);
    expect(JSON.parse((gate as { envelope: string }).envelope).error.name).toBe("ApprovalUnverifiable");
  });

  it("refuses an approved record with no readable expiry or no used flag", async () => {
    const fingerprint = actionFingerprint(action, scope);
    const noExpiry = await verify({ status: "approved", fingerprint, used: false });
    expect(noExpiry.blocked).toBe(true);
    const noUsed = await verify({ status: "approved", fingerprint, expiresAt: future });
    expect(noUsed.blocked).toBe(true);
  });

  it("accepts a complete record, with a numeric expiry too", async () => {
    const fingerprint = actionFingerprint(action, scope);
    const iso = await verify({ status: "approved", fingerprint, expiresAt: future, used: false });
    expect(iso.blocked).toBe(false);
    const ms = await verify({ status: "approved", fingerprint, expiresAt: Date.now() + 60_000, used: false });
    expect(ms.blocked).toBe(false);
  });

  it("804: refuses an approval the platform says was asked for another act, lets a version approval stand for the acts its lines cover, and reads a record with no action as before", async () => {
    const lines = [{ id: "chrome:upload", store: "chrome", act: "upload", state: "pending" }];
    const version = { status: "approved", fingerprint: actionFingerprint("extension_submit.version", { acts: ["chrome:upload", "firefox:upload"], buildSha: "abc1234", version: "" }), expiresAt: future, used: false, lines };
    const presented = (gateAction: string, record: Record<string, unknown>) =>
      evaluateApproval({
        command: gateAction,
        action: gateAction,
        scope: gateAction === action ? scope : { browsers: ["chrome"], buildSha: "abc1234" },
        description: "Act.",
        approvalId: "apr_1",
        token: "tok",
        enabled: true,
        fetchImpl: (async () => jsonResponse(record)) as unknown as typeof fetch,
      });

    const foreign = await presented(action, { ...version, action: "extension_submit.version" });

    expect(foreign.blocked).toBe(true);
    expect(JSON.parse((foreign as { envelope: string }).envelope).error.name).toBe("ApprovalScopeMismatch");
    expect((await presented("extension_submit", { ...version, action: "extension_submit.version" })).blocked).toBe(false);
    expect((await presented("extension_store.publish", { ...version, action: "extension_submit.version" })).blocked).toBe(false);
    expect((await presented(action, version)).blocked).toBe(false);
    expect((await verify({ status: "approved", action, fingerprint: actionFingerprint(action, scope), expiresAt: future, used: false })).blocked).toBe(false);
    expect((await verify({ status: "approved", action: "extension_shares.revoke", fingerprint: actionFingerprint(action, scope), expiresAt: future, used: false })).blocked).toBe(true);
  });

  it("reads a grant asked for a link by its ending by that ending and the exact act, and an expired one as expired", async () => {
    const named = { kind: "share", ending: "Qx7-k2" };
    const grant = { status: "approved", action: "extension_shares.revoke", fingerprint: "bound-to-the-resolved-id", linkEnding: named, expiresAt: future, used: false };
    const ask = (askedAction: string, askedScope: Record<string, string>, record: Record<string, unknown>, status = 200) =>
      evaluateApproval({ command: "extension_shares", action: askedAction, scope: askedScope, description: "Act.", approvalId: "apr_1", token: "tok", enabled: true, fetchImpl: (async () => jsonResponse(record, status)) as unknown as typeof fetch });
    const said = (gate: { blocked: boolean; envelope?: string }) => (gate.blocked ? JSON.parse(String(gate.envelope)).error.name : "ran");

    expect(said(await ask("extension_shares.revoke", named, grant))).toBe("ran");
    expect(said(await ask("extension_shares.extend", { ...named, expiresInDays: "3" }, { ...grant, action: "extension_shares.extend" }))).toBe("ran");

    for (const [askedAction, askedScope, record] of [
      ["extension_shares.revoke", { ...named, ending: "Qx7-k3" }, grant],
      ["extension_shares.revoke", { ...named, kind: "build" }, grant],
      ["extension_shares.extend", { ...named, expiresInDays: "3" }, grant],
      ["extension_shares.revoke", named, { ...grant, linkEnding: undefined }],
      ["extension_shares.revoke", { ...named, artifactId: "gen_x" }, grant],
      [action, scope, { ...grant, action }],
    ] as const) {
      expect(said(await ask(askedAction, askedScope, record))).toBe("ApprovalScopeMismatch");
    }

    const lapsed = { code: "APPROVAL_EXPIRED", expiresAt: "2026-12-31T10:00:00.000Z", kind: "extension_shares.revoke", fingerprint: "bound-to-the-resolved-id" };

    expect(said(await ask("extension_shares.revoke", named, lapsed, 410))).toBe("ApprovalExpired");
    expect(said(await ask("extension_shares.extend", { ...named, expiresInDays: "3" }, lapsed, 410))).toBe("ApprovalScopeMismatch");
  });

  it("says a spent approval may already have run the action, and to read its state first", async () => {
    const fingerprint = actionFingerprint(action, scope);
    const gate = await verify({ status: "approved", fingerprint, expiresAt: future, used: true });
    expect(gate.blocked).toBe(true);
    const envelope = JSON.parse((gate as { envelope: string }).envelope);
    expect(envelope.error.name).toBe("ApprovalConsumed");
    expect(envelope.error.message).not.toMatch(/so nothing was executed/);
    expect(envelope.error.message).toMatch(/This call executed nothing/);
    expect(envelope.error.message).toMatch(/may already have run/);
  });

  it("does not tell the agent to wait for an approval the platform never created", async () => {
    const gate = await evaluateApproval({
      command: "extension_release_promote",
      action,
      scope,
      description: "Promote.",
      token: "tok",
      enabled: true,
      fetchImpl: (async () => jsonResponse({})) as unknown as typeof fetch,
    });
    expect(gate.blocked).toBe(true);
    const envelope = JSON.parse((gate as { envelope: string }).envelope);
    expect(envelope.error.name).toBe("ApprovalRequestUnconfirmed");
    expect(envelope.error.message).not.toContain("<from the response>");
  });

  it("answers a promote the channel already serves as served, in the platform's words, and never as a refusal to fix", async () => {
    const served = channelServedRefusal();
    const gate = await evaluateApproval({
      command: "extension_release_promote",
      action,
      scope,
      description: "Promote.",
      token: "tok",
      enabled: true,
      refusedStatus: "promote-failed",
      fetchImpl: (async () => jsonResponse(served, 409)) as unknown as typeof fetch,
    });
    const answer = JSON.parse((gate as { envelope: string }).envelope);

    expect(gate.blocked).toBe(true);
    expect(answer.ok).toBe(true);
    expect(answer.status).toBe("already-served");
    expect(answer.error).toBeNull();
    expect(answer.value).toMatchObject({ platformCode: "CHANNEL_ALREADY_SERVES_BUILD", alreadyServed: true });
    expect(answer.hint).toBe(served.message);
    expect(JSON.stringify(answer)).not.toContain("fix the cause");
  });
});

describe("478: a standing approval of the same act is reused before a fresh one is minted", () => {
  const API_BASE = "https://www.extension.dev";
  const token = `${Buffer.from(JSON.stringify({ u: "acme", p: "widget" })).toString("base64url")}.sig`;
  const scope = { browsers: ["chrome"], buildSha: "93ea0f1" };
  const fingerprint = actionFingerprint("extension_submit", scope);
  let isolated = "";
  let previousXdg: string | undefined;
  let previousFetch: typeof fetch;
  let calls: Call[];
  let minted: string[];
  let read: Record<string, unknown>;

  beforeEach(() => {
    isolated = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-standing-approval-"));
    previousXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = isolated;
    previousFetch = global.fetch;
    calls = [];
    minted = [];
    read = { status: "pending" };
    global.fetch = router(calls, {
      "POST /api/cli/approvals": () => {
        const approvalId = `apr_standing_${minted.length + 1}`;
        minted.push(approvalId);

        return jsonResponse({ approvalId, approvalUrl: `${API_BASE}/device/approve/${approvalId}`, expiresAt: new Date(Date.now() + 600_000).toISOString() });
      },
      "GET /api/cli/approvals/": () => jsonResponse({ fingerprint, used: false, expiresAt: new Date(Date.now() + 600_000).toISOString(), ...read }),
    });
  });

  afterEach(() => {
    global.fetch = previousFetch;
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousXdg;

    fs.rmSync(isolated, { recursive: true, force: true });
  });

  const ask = () =>
    evaluateApproval({
      command: "extension_submit",
      action: "extension_submit",
      scope,
      description: "Submit build 93ea0f1 to chrome for store review.",
      token,
      api: API_BASE,
      enabled: true,
      fetchImpl: global.fetch,
    });
  const mints = () => calls.filter((call) => call.key === "POST /api/cli/approvals").length;

  it("answers the approval it minted earlier while the owner has not decided, names the call with its id and mints nothing", async () => {
    const first = JSON.parse((await ask() as { envelope: string }).envelope);
    const again = JSON.parse((await ask() as { envelope: string }).envelope);

    expect(first.status).toBe("approval-required");
    expect(first.value.approvalId).toBe("apr_standing_1");
    expect(again.status).toBe("approval-pending");
    expect(again.value.approvalId).toBe("apr_standing_1");
    expect(again.hint).toContain("call again with the same arguments and approvalId apr_standing_1");
    expect(again.value.replaces).toBeUndefined();
    expect(mints()).toBe(1);
  });

  it("runs the act under the approval the owner already granted instead of replacing it", async () => {
    await ask();
    read = { status: "approved" };

    expect(await ask()).toEqual({ blocked: false, approvalId: "apr_standing_1" });
    expect(mints()).toBe(1);
  });

  it("names the granted approval, not a bare refusal, when the platform's own refusal re-asks for one", async () => {
    await ask();
    read = { status: "approved" };

    const out = JSON.parse(
      await requestApprovalAfterRefusal({
        command: "extension_submit",
        action: "extension_submit",
        scope,
        description: "Submit build 93ea0f1 to chrome for store review.",
        token,
        api: API_BASE,
        fetchImpl: global.fetch,
      }),
    );

    expect(out.status).toBe("approval-required");
    expect(out.error.name).toBe("ApprovalAlreadyGranted");
    expect(out.value.approvalId).toBe("apr_standing_1");
    expect(out.value.approvalUrl).toBe(`${API_BASE}/device/approve/apr_standing_1`);
    expect(out.hint).toContain("extension_submit with the same arguments and approvalId apr_standing_1 runs it");
    expect(mints()).toBe(1);
  });

  it("mints a fresh approval, marked as the replacement, once the standing one was declined", async () => {
    await ask();
    read = { status: "denied" };

    const out = JSON.parse((await ask() as { envelope: string }).envelope);

    expect(out.status).toBe("approval-required");
    expect(out.value.approvalId).toBe("apr_standing_2");
    expect(out.value.replaces).toEqual(["apr_standing_1"]);
    expect(mints()).toBe(2);
  });
});
