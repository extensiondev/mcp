// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";

import { Client, InMemoryTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createServer, tools } from "../index";
import { evaluateApproval } from "../lib/approval-gate";
import { forgetOpenedApprovals, setApprovalOpener } from "../lib/approval-open";
import { envelope } from "../lib/envelope";
import { EXCHANGE_PATH, FORWARD_PATH, forgetForwardCredentials } from "../lib/forward-credential";
import { forgetApprovalHolders } from "../lib/hosted-forwarder";
import { outcomeClock } from "../lib/outcome-clock";
import { createToolDispatcher } from "../lib/tool-dispatch";
import { PROMOTE_ACT_LINE, PROMOTE_FACTS, approvalMintAnswer, approvalRecord } from "./fixtures/platform-answers";
import { FULL_SHA, WORLD_API, usePlatformWorld } from "./fixtures/platform-world";

import type { ServerOptions } from "../lib/tool-policy";

type Era = "2025-11-25" | "2026-07-28";
type Reply = "accept" | "decline" | "cancel" | "silent";

const ERAS: Era[] = ["2025-11-25", "2026-07-28"];
const APPROVAL_URL = `${WORLD_API}/device/approve/apr_world`;
const EXPIRES_AT = "2999-01-01T00:00:00.000Z";
const OPTIONS: ServerOptions = { features: ["local", "platform"], noShip: false };
const PROMOTE = { name: "extension_release_promote", arguments: { buildId: FULL_SHA, channel: "beta", api: WORLD_API } };
const SCREEN_ENV = ["CI", "EXTENSION_HEADLESS", "EXTENSION_BROWSER_FLAGS", "EXTENSION_DEV_NO_AUTO_OPEN", "SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT", "DISPLAY"];

const world = usePlatformWorld("extdev-approval-elicit-");
const savedEnv: Record<string, string | undefined> = {};
let opened: string[];
let asked: Array<Record<string, unknown>>;
let decisions: string[];
let mintedUrl: string;
let decidedBy: string | undefined;
let restoreOpener: () => void;

function ownerDecides(...states: string[]): void {
  decisions = states;
  mintedUrl = APPROVAL_URL;
  decidedBy = undefined;
  let fingerprint = "";

  world.routes.push(
    [
      /^POST \/api\/cli\/approvals$/,
      (call) => {
        fingerprint = String(call.body?.fingerprint ?? "");

        return { body: approvalMintAnswer({ approvalId: "apr_world", approvalUrl: mintedUrl, expiresAt: EXPIRES_AT }) };
      },
    ],
    [/^GET \/api\/cli\/approvals\/apr_world$/, () => ({ body: approvalRecord(fingerprint, { approvalId: "apr_world", approver: decidedBy, expiresAt: EXPIRES_AT, status: decisions.length > 1 ? decisions.shift() : decisions[0] }) })],
  );
}

async function laneAnswer(www: typeof fetch, tool: string, args: Record<string, string | undefined>): Promise<string> {
  const { buildId, channel, approvalId } = args;
  const gate = await evaluateApproval({ command: tool, action: "release.promote", scope: { buildId: String(buildId), channel: String(channel) }, description: PROMOTE_FACTS, approvalId, token: "forward-1", api: WORLD_API, enabled: true, fetchImpl: www });
  if (gate.blocked) return gate.envelope;

  await www(`${WORLD_API}/api/cli/release/promote`, { method: "POST", body: JSON.stringify({ buildId, channel, approvalId }) });

  return envelope({ ok: true, command: tool, status: "promoted", value: { channel } });
}

function laneAsksThroughTheGate(): void {
  const www = global.fetch;
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

  global.fetch = (async (input: unknown, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    const sent = path === FORWARD_PATH ? JSON.parse(String(init?.body)) : null;

    if (path === EXCHANGE_PATH) return json({ access_token: "forward-1", expires_in: 600 });
    if (sent) return json(JSON.parse(await laneAnswer(www, sent.tool, sent.args)));

    return www(input as Parameters<typeof fetch>[0], init);
  }) as typeof fetch;
}

async function connected(era: Era, reply: Reply | null): Promise<Client> {
  const server = () => createServer(OPTIONS, { openApprovals: true });
  const client = new Client(
    { name: "approval-probe", version: "0.0.0" },
    { capabilities: reply ? { elicitation: { url: {} } } : {}, ...(era === "2026-07-28" ? { versionNegotiation: { mode: { pin: era } } } : {}) },
  );

  if (reply) {
    client.setRequestHandler("elicitation/create", async (request) => {
      asked.push(request.params as Record<string, unknown>);

      return reply === "silent" ? new Promise<never>(() => undefined) : { action: reply };
    });
  }

  if (era === "2026-07-28") {
    const handler = createMcpHandler(server);
    await client.connect(new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), { fetch: (input, init) => handler.fetch(new Request(input, init)) }));

    return client;
  }

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server().connect(serverTransport);
  await client.connect(clientTransport);

  return client;
}

const textOf = (result: unknown): string => (result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
const unfenced = (text: string): string => text.replaceAll(String(JSON.parse(text).untrusted?.boundary), "boundary");

async function promote(era: Era, reply: Reply | null): Promise<any> {
  const client = await connected(era, reply);

  return JSON.parse(textOf(await client.callTool(PROMOTE)));
}

const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

const promotes = () => world.calls.filter((call) => call.method === "POST" && call.path === "/api/cli/release/promote");

beforeEach(() => {
  for (const key of SCREEN_ENV) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }

  process.env.DISPLAY = ":0";
  opened = [];
  asked = [];
  forgetOpenedApprovals();
  forgetForwardCredentials();
  forgetApprovalHolders();
  laneAsksThroughTheGate();
  restoreOpener = setApprovalOpener((url) => opened.push(url) > 0);
  world.login();
});

afterEach(() => {
  restoreOpener();
  vi.useRealTimers();
  vi.restoreAllMocks();

  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe.each(ERAS)("a gated act on a %s client that shows a link", (era) => {
  it("hands the client the envelope's approval page and runs the act in the same call once the owner approved", async () => {
    ownerDecides("approved");

    const out = await promote(era, "accept");

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ mode: "url", url: APPROVAL_URL, message: `${PROMOTE_ACT_LINE}. ${PROMOTE_FACTS} It runs only after it is approved on this page.` });
    expect(opened).toEqual([]);
    expect(out.ok).toBe(true);
    expect(promotes().map((call) => call.body.approvalId)).toEqual(["apr_world"]);
  });

  it("1712: an act that ran on the page the client showed says which approval it spent, that this call handed the page over and how long the client held it", async () => {
    ownerDecides("approved");

    const out = await promote(era, "accept");

    expect(out.status).toBe("promoted");
    expect(out.value).toMatchObject({ channel: "beta", approval: { approvalId: "apr_world", given: "page-this-call-opened", clientHeldSeconds: 0 } });
    expect(out.hint).toContain('This call handed the client the approval page for apr_world, the client held it for under 1s, and the act ran once that approval read approved. extension_approvals_read {action: "status", approvalId: "apr_world"} reads it.');
  });

  it.each([
    { approver: "octocat", said: "(approved by octocat on the approval page this call opened)" },
    { approver: undefined, said: "(approved on the approval page this call opened)" },
  ])("1594: a re-seed says it was approved on the page this call opened, by $approver", async ({ approver, said }) => {
    ownerDecides("approved");
    decidedBy = approver;
    world.routes.push(
      [/^POST \/api\/cli\/projects\/source$/, () => ({ body: { uploadId: "upl_1", bytes: 10, files: 1, approvalRequest: { action: "extension_project.source", scope: { person: "octocat", sourceSha: "c".repeat(40) } } } })],
      [/^POST \/api\/cli\/projects\/create$/, () => ({ body: { success: true, projectId: "prj_world", projectSlug: "widget", workspaceSlug: "acme", reseeded: true, files: { written: 1, removed: 0 }, initialBuild: { dispatched: true } } })],
    );

    const projectPath = fs.mkdtempSync(join(os.tmpdir(), "extdev-reseed-"));
    fs.writeFileSync(join(projectPath, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Widget", version: "1.0.0" }));
    const client = await connected(era, "accept");

    const out = JSON.parse(textOf(await client.callTool({ name: "extension_project_create", arguments: { project: "acme/widget", projectPath, api: WORLD_API } })));
    fs.rmSync(projectPath, { recursive: true, force: true });

    expect(asked).toHaveLength(1);
    expect(out.status).toBe("reseeded");
    expect(out.value.approval).toEqual({ approvalId: "apr_world", given: "page-this-call-opened", ...(approver ? { approvedBy: approver } : {}), clientHeldSeconds: 0 });
    expect(out.hint).not.toContain("This call handed the client");
    expect(out.hint).toContain(`approval apr_world, which is spent ${said}`);
  });

  it("waits for an approval that arrives during the call, on the poll and the bound an approvalId call has", async () => {
    ownerDecides("pending", "pending", "approved");

    const out = await promote(era, "accept");

    expect(out.ok).toBe(true);
    expect(out.value.approvalWaitedSeconds).toBe(20);
    expect(out.hint).toContain("waited 20s for the approval, then went on once it was decided");
    expect(promotes()).toHaveLength(1);
    expect(promotes()[0]?.body.waitSeconds).toBeUndefined();
  });

  it("answers the owner's refusal when the approval was declined", async () => {
    ownerDecides("pending", "denied");

    const out = await promote(era, "accept");

    expect(out).toMatchObject({ ok: false, status: "approval-declined", value: { approvalId: "apr_world" } });
    expect(promotes()).toEqual([]);
  });

  it.each([
    { waits: "40 s by default", args: {}, progress: false, waited: 40 },
    { waits: "the same 40 s when the call asked for progress, which resets no default client's 60 s", args: {}, progress: true, waited: 40 },
    { waits: "the waitSeconds the call names", args: { waitSeconds: 90 }, progress: false, waited: 90 },
  ])("answers approval-pending with the approvalId when nobody decides, after $waits", async ({ args, progress, waited }) => {
    ownerDecides("pending");
    const heard: unknown[] = [];
    const client = await connected(era, "accept");

    const out = JSON.parse(textOf(await client.callTool({ ...PROMOTE, arguments: { ...PROMOTE.arguments, ...args } }, progress ? { onprogress: (notice) => heard.push(notice) } : {})));

    expect(out).toMatchObject({ ok: true, status: "approval-pending", value: { approvalId: "apr_world", approvalUrl: APPROVAL_URL, approvalWaitedSeconds: waited } });
    expect(heard.length > 0).toBe(progress);
    expect(promotes()).toEqual([]);
  });

  it("stops waiting and never runs the act for a client that canceled the call, even once the owner approves", async () => {
    ownerDecides("pending");
    let release = (): void => undefined;
    const waiting = new Promise<void>((resolve) => {
      vi.spyOn(outcomeClock, "sleep").mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>((resolve) => (release = resolve));
      });
    });
    const client = await connected(era, "accept");
    const gaveUp = new AbortController();
    const call = client.callTool(PROMOTE, { signal: gaveUp.signal }).then(() => "answered", () => "failed");

    await waiting;
    gaveUp.abort();
    expect(await call).toBe("failed");
    await settled();
    decisions = ["approved"];
    release();
    await settled();

    expect(promotes()).toEqual([]);
  });

  it.each(["decline", "cancel"] as const)("answers the approval-required envelope, and opens nothing, when the person answers %s", async (reply) => {
    ownerDecides("approved");

    const out = await promote(era, reply);

    expect(out).toMatchObject({ ok: false, status: "approval-required", value: { approvalId: "apr_world", approvalUrl: APPROVAL_URL, runWhenApproved: { tool: PROMOTE.name, arguments: { approvalId: "apr_world" } } } });
    expect(out.value.approvalOpened).toBeUndefined();
    expect(opened).toEqual([]);
    expect(promotes()).toEqual([]);
  });

  it("answers a client that declares no URL elicitation byte for byte as the dispatcher does, with the page opened here", async () => {
    ownerDecides("approved");

    const direct = await createToolDispatcher({ tools, options: OPTIONS, openApprovals: true })(PROMOTE);
    forgetOpenedApprovals();
    const client = await connected(era, null);
    const answered = await client.callTool(PROMOTE);

    expect(asked).toEqual([]);
    expect(unfenced(textOf(answered))).toBe(unfenced(direct.content[0]?.text ?? ""));
    expect(JSON.parse(textOf(answered)).value.approvalOpened).toBe(true);
    expect(opened).toEqual([APPROVAL_URL, APPROVAL_URL]);
    expect(promotes()).toEqual([]);
  });
});

describe("a 2025-11-25 client that never answers the question", () => {
  it("is answered the approval-required envelope when the wait bound passes", async () => {
    ownerDecides("approved");
    const client = await connected("2025-11-25", "silent");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const answered = client.callTool(PROMOTE, { timeout: 3_600_000 });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(40_000);
    const out = JSON.parse(textOf(await answered));

    expect(out).toMatchObject({ ok: false, status: "approval-required", value: { approvalId: "apr_world", approvalUrl: APPROVAL_URL } });
    expect(promotes()).toEqual([]);
  });
});

describe.each(ERAS)("an approval address that carries a query, on a %s client that shows a link", (era) => {
  it("is never handed to the client: the envelope is the answer", async () => {
    ownerDecides("approved");
    mintedUrl = `${APPROVAL_URL}?grant=abc`;

    const out = await promote(era, "accept");

    expect(asked).toEqual([]);
    expect(out).toMatchObject({ ok: false, status: "approval-required", value: { approvalId: "apr_world", approvalUrl: mintedUrl } });
    expect(promotes()).toEqual([]);
  });
});

async function sentRaw(capabilities: Record<string, unknown>, params: Record<string, unknown>, clientInfo = { name: "raw", version: "0" }): Promise<any> {
  const handler = createMcpHandler(() => createServer(OPTIONS, { openApprovals: true }));
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": clientInfo, "io.modelcontextprotocol/clientCapabilities": capabilities };
  const response = await handler.fetch(
    new Request("http://mcp.test/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": String(params.name) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { ...params, _meta: meta } }),
    }),
  );

  return JSON.parse((await response.text()).replace(/^[^{]*/, "")).result;
}

describe("what a 2026-07-28 client echoes back", () => {
  it("finishes nothing when the handle is not one this server gave for the same call", async () => {
    ownerDecides("pending");
    const send = (params: Record<string, unknown>) => sentRaw({ elicitation: { url: {} } }, params);

    const first = await send(PROMOTE);

    expect(first).toMatchObject({ resultType: "input_required", inputRequests: { approval: { method: "elicitation/create", params: { mode: "url", url: APPROVAL_URL } } } });

    const accept = { inputResponses: { approval: { action: "accept" } } };
    const forged = await send({ ...PROMOTE, ...accept, requestState: "not-a-handle" });
    const moved = await send({ name: PROMOTE.name, arguments: { ...PROMOTE.arguments, channel: "stable" }, ...accept, requestState: first.requestState });

    expect([forged.resultType, JSON.parse(textOf(forged)).status]).toEqual(["complete", "approval-required"]);
    expect([moved.resultType, JSON.parse(textOf(moved)).status]).toEqual(["complete", "approval-required"]);
    expect(promotes()).toEqual([]);
  });
});

describe("1737: the handshake of a 2026-07-28 client decides how an approval is handed over", () => {
  it.each([
    { shape: "an empty elicitation object, which the revision reads as form mode only", capabilities: { elicitation: {} } },
    { shape: "form mode only", capabilities: { elicitation: { form: {} } } },
  ])("answers a client that declares $shape the approval-required envelope with the page, the approvalId and the call to make", async ({ capabilities }) => {
    ownerDecides("approved");

    const out = await sentRaw(capabilities, PROMOTE);
    const answer = JSON.parse(textOf(out));

    expect(out.resultType).toBe("complete");
    expect(out.inputRequests).toBeUndefined();
    expect(answer).toMatchObject({ ok: false, status: "approval-required", value: { approvalId: "apr_world", approvalUrl: APPROVAL_URL, runWhenApproved: { tool: PROMOTE.name, arguments: { approvalId: "apr_world" } } } });
    expect(promotes()).toEqual([]);
  });

  it("hands Codex 0.174.0, which declares form and URL mode, a URL question its rmcp parses, an elicitationId included", async () => {
    ownerDecides("approved");

    const out = await sentRaw({ elicitation: { form: {}, url: {} } }, PROMOTE, { name: "codex-mcp-client", version: "0.174.0" });
    const params = out.inputRequests?.approval?.params;

    expect(out.resultType).toBe("input_required");
    expect(params).toMatchObject({ mode: "url", url: APPROVAL_URL, message: expect.any(String) });
    expect(typeof params.elicitationId).toBe("string");
    expect(params.elicitationId.length > 0).toBe(true);
    expect(promotes()).toEqual([]);
  });
});
