// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { describe, expect, it } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

import { createServer } from "../index";
import { approvalsRequestRefused } from "../lib/approvals-request";
import { schema as submitSchema } from "../tools/submit";
import { usePlatformWorld, WORLD_API } from "./fixtures/platform-world";

const world = usePlatformWorld("extdev-submit-check-");
const api = { api: WORLD_API };
const STORE_SEND = "POST /api/cli/stores/submit";
const sent = () => world.calls.map((call) => `${call.method} ${call.path}`);
const platformReads = () => sent().filter((call) => call !== "GET /api/cli/whoami");

async function listed(): Promise<Map<string, Record<string, unknown>>> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer({ features: ["local", "platform"], noShip: false }).connect(serverTransport);
  const client = new Client({ name: "check-probe", version: "0.0.0" });
  await client.connect(clientTransport);

  return new Map((await client.listTools()).tools.map((tool) => [tool.name, tool.annotations as Record<string, unknown>]));
}

describe("extension_approvals_request takes the asks the check tool took, and extension_send_to_store's dry run the preflight; an ask records an approval request, so its hint is not read-only (ledgers 365, 1108 and 1193)", () => {
  it("1193: lists extension_approvals_request non-destructive, no check tool, and extension_send_to_store with its destructive hint", async () => {
    const annotations = await listed();

    expect(annotations.get("extension_approvals_request")).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    expect(annotations.has("extension_submit_check")).toBe(false);
    expect(annotations.get("extension_send_to_store")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it("1193: refuses a request that names no requestable act, carries an approvalId or names a plain action, before anything leaves the machine", async () => {
    world.login();
    const args = { browsers: ["chrome"], buildSha: "603fc8a", dryRun: false, ...api };

    for (const request of [
      { act: "extension_send_to_store", args: { ...args, approvalId: "apr_world" } },
      { act: "extension_shares_manage", args: { action: "create" } },
      { act: "extension_storage", args: {} },
      { act: "extension_send_to_store", args: { action: "first-submission", store: "chrome", ...api } },
    ]) {
      expect((await world.call("extension_approvals_request", request)).status, JSON.stringify(request)).toBe("request-refused");
    }

    expect(sent()).toEqual([]);
    expect(approvalsRequestRefused({ act: "extension_send_to_store", args: { action: "first-submission", store: "edge", project: "acme/widget" } })).toBeNull();
  });

  it("answers a dry run of extension_send_to_store as the store preflight, reading the same routes", async () => {
    world.login();
    const dry = await world.call("extension_send_to_store", { dryRun: true, browsers: ["chrome"], ...api });
    const dryCalls = platformReads();
    world.calls.length = 0;
    const named = await world.call("extension_send_to_store", { action: "preflight", browsers: ["chrome"], ...api });

    expect(dry.status).toBe(named.status);
    expect(dryCalls.length).toBeGreaterThan(0);
    expect(dryCalls).toEqual(platformReads());
    expect(sent()).not.toContain(STORE_SEND);
  });

  it("795: refuses an ask that carries an approval before anything leaves the machine, and takes an ask whatever EXTENSION_DEV_APPROVAL_GATE says", async () => {
    world.login();
    const refusedCalls = [
      { action: "publish", browsers: ["chrome"], approvalId: "apr_world", ...api },
      { action: "sync-listing", browsers: ["safari"], projectPath: "/tmp/x", approvalId: "apr_world", ...api },
      { browsers: ["chrome"], buildSha: "603fc8a", approvalId: "apr_world", ...api },
    ];

    for (const args of refusedCalls) {
      const out = await world.call("extension_approvals_request", { act: "extension_send_to_store", args });

      expect(out.status, JSON.stringify(args)).toBe("request-refused");
    }

    expect(sent()).toEqual([]);

    process.env.EXTENSION_DEV_APPROVAL_GATE = "0";

    try {
      const asked = await world.call("extension_approvals_request", { act: "extension_send_to_store", args: { browsers: ["chrome"], buildSha: "603fc8a", ...api } });

      expect(asked.status).not.toBe("request-refused");
      expect(JSON.stringify(asked)).not.toContain("EXTENSION_DEV_APPROVAL_GATE");
      expect(sent()).not.toContain(STORE_SEND);
    } finally {
      delete process.env.EXTENSION_DEV_APPROVAL_GATE;
    }
  });
});
