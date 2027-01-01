// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { describe, expect, it, vi } from "vitest";

import { evaluateApproval, type ApprovalGateInput } from "../lib/approval-gate";
import { pendingApproval } from "../lib/approval-outcome";
import { envelope } from "../lib/envelope";
import { readFailure } from "../lib/stored-source";
import { withApproveStep } from "../lib/store-connection";
import { answeredAs } from "../lib/submit-action-safety";
import { installPlatformKernelHooks } from "../lib/platform-kernel-hooks";
import { createToolDispatcher } from "../lib/tool-dispatch";
import { API, PROJECT_ROUTE, useProjectRoutes } from "./fixtures/project-routes";

import type { ProjectApi } from "../lib/project-api";

installPlatformKernelHooks();

const PREFLIGHT = `${PROJECT_ROUTE}/stores/chrome/submissions/preflight`;
const APPROVALS = "/api/cli/approvals";
const APPROVAL_ID = "apr_jjs0000000000000000000000000000x";
const DESCRIPTION = "Send build c2b67f5 (version 0.3.0) to chrome, edge, firefox under one approval. Upload sends build c2b67f5 as version 0.3.0.10 to AMO's listed channel for review.";

function answering(status: number, body: unknown): typeof fetch {
  return (async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      text: async () => JSON.stringify(body),
    }) as unknown as Response) as unknown as typeof fetch;
}

function input(over: Partial<ApprovalGateInput>): ApprovalGateInput {
  return {
    command: "extension_submit",
    action: "extension_submit.version",
    scope: { acts: ["chrome:upload", "edge:upload", "firefox:upload"], buildSha: "c2b67f5", version: "0.3.0" },
    description: DESCRIPTION,
    token: "tok_test",
    api: API,
    enabled: true,
    platformAsked: true,
    fetchImpl: answering(201, { approvalId: APPROVAL_ID, approvalUrl: `${API}/device/approve/${APPROVAL_ID}`, description: DESCRIPTION, approverRole: "owner" }),
    ...over,
  };
}

function report() {
  return {
    store: "chrome",
    summary: { pass: 1, warn: 0, fail: 0, blockingFailures: 0, canSubmit: true },
    checks: [{ id: "credentials", label: "Store credentials", status: "pass", severity: "blocking", stage: "integration", message: "" }],
    connection: { kind: "oauth", connectedAs: "owner@example.com", healthy: true, itemId: "abcdefghijklmnopabcdefghijklmnop", itemLinked: true },
  };
}

describe("410: an approval names the call that spends it with its tool, and says to call it once the person approves", () => {
  it("renders the next call with the caller's arguments and approvalId, sends no status poll and names the waitSeconds wait", async () => {
    const gate = await evaluateApproval(
      input({ nextCall: { tool: "extension_submit", args: { action: "submit", dryRun: false, browsers: ["chrome", "edge", "firefox"], buildSha: "c2b67f5" }, waits: true } }),
    );
    const out = JSON.parse((gate as { envelope: string }).envelope);
    const call = `extension_submit {action: "submit", dryRun: false, browsers: ["chrome","edge","firefox"], buildSha: "c2b67f5", approvalId: "${APPROVAL_ID}"}`;
    const read = "Ask a workspace owner to approve it and call again once they say it is done; a call before then answers approval-pending and runs nothing, and that extension_submit call with waitSeconds waits for the approval before it runs.";

    expect(out.error.message).toContain(`then call ${call}. ${read} Nothing was executed.`);
    expect(out.hint).toBe(`Approve at ${API}/device/approve/${APPROVAL_ID}; then ${call} runs it. ${read}`);
    expect(out.error.message).not.toContain("call this tool again");
    expect(`${out.error.message} ${out.hint}`).not.toContain("extension_approvals_read");
    expect(out.hint).not.toContain("re-run with the same arguments");
    expect(out.value.description).toBe(DESCRIPTION);
    expect(out.error.message).toContain(DESCRIPTION);
  });

  it("names an owner or admin when the platform says an admin may approve, as a build variable save does", async () => {
    const gate = await evaluateApproval(
      input({ action: "extension_settings.environment", scope: { section: "environment", settingsDigest: "d".repeat(64) }, fetchImpl: answering(201, { approvalId: APPROVAL_ID, approvalUrl: `${API}/device/approve/${APPROVAL_ID}`, description: DESCRIPTION, approverRole: "admin" }) }),
    );
    const out = JSON.parse((gate as { envelope: string }).envelope);

    expect(out.hint).toContain("Ask a workspace owner or admin to approve it");
  });

  it("names the tool whose handler ran when the caller gave no arguments to render", async () => {
    const gate = await evaluateApproval(input({ command: "extension_builds", action: "extension_settings.build", scope: { settingsDigest: "a".repeat(64) } }));
    const out = JSON.parse((gate as { envelope: string }).envelope);

    expect(out.error.message).toContain(`then call extension_builds with the same arguments and approvalId ${APPROVAL_ID}. Ask a workspace owner to approve it and call again once they say it is done; a call before then answers approval-pending and runs nothing. Nothing was executed.`);
    expect(out.error.message).not.toContain("waitSeconds");
  });

  it("names a workspace member for an act the platform says a member approves, and no role when the platform names none", async () => {
    const answered = async (body: Record<string, unknown>) => {
      const gate = await evaluateApproval(
        input({
          command: "extension_shares",
          action: "extension_shares.revoke",
          scope: { artifactId: "art_1" },
          fetchImpl: answering(201, { approvalId: APPROVAL_ID, approvalUrl: `${API}/device/approve/${APPROVAL_ID}`, description: DESCRIPTION, ...body }),
        }),
      );

      return JSON.parse((gate as { envelope: string }).envelope) as { error: { message: string }; hint: string };
    };

    const read = "Ask";
    const member = await answered({ approverRole: "member" });
    const unnamed = await answered({});

    expect(member.error.message).toContain(`${read} a workspace member to approve it`);
    expect(member.hint).toContain(`${read} a workspace member to approve it`);
    expect(`${member.error.message} ${member.hint}`).not.toContain("workspace owner");
    expect(unnamed.error.message).toContain(`${read} the person who approves to approve it`);
    expect(`${unnamed.error.message} ${unnamed.hint}`).not.toMatch(/workspace (owner|member)/);
  });

  it("rewrites the command of an answer the acted-as tool made, and leaves any other answer alone", () => {
    const made = envelope({ ok: false, command: "extension_submit", status: "approval-required", error: { code: "E_APPROVAL_REQUIRED", message: "x" } });

    expect(JSON.parse(answeredAs(made, "extension_submit_check", "extension_submit")).command).toBe("extension_submit_check");
    expect(answeredAs(made, "extension_submit_check", "extension_builds")).toBe(made);
    expect(answeredAs("not json", "extension_submit_check", "extension_submit")).toBe("not json");
  });
});

describe("478: the approve step names the call that spends the approval, with its id", () => {
  const platform = useProjectRoutes("extdev-approve-step-");
  const FOLLOW_UP = `Once approved, call extension_submit again with the same arguments plus approvalId "${APPROVAL_ID}"; never request a fresh approval while this one stands.`;

  it("gives an approval still waiting for the owner the same approve step, naming the id that waits", () => {
    const pending = pendingApproval({ command: "extension_submit", approvalId: APPROVAL_ID, message: "Approval has not been granted yet.", undone: "Nothing was executed.", api: API });
    const out = JSON.parse(withApproveStep(pending, ""));

    expect(out.status).toBe("approval-pending");
    expect(out.value.nextStep.kind).toBe("approve");
    expect(out.value.nextStep.say).toBe(`Approval ${APPROVAL_ID} is still waiting for a workspace owner at ${API}/device/approve/${APPROVAL_ID}. ${FOLLOW_UP}`);
    expect(out.value.sayToPerson).toBe(out.value.nextStep.say);
  });

  it("tells the agent to end the turn on a waiting approval and call again once the person says it is approved, never to poll", () => {
    const out = JSON.parse(pendingApproval({ command: "extension_submit", approvalId: APPROVAL_ID, message: "Approval has not been granted yet.", undone: "Nothing was executed.", api: API }));

    expect(out.hint).toContain(`Give the person that link and end the turn; once they say it is approved, call again with the same arguments and approvalId ${APPROVAL_ID}.`);
    expect(out.hint).not.toMatch(/check back/);
  });

  it.each([
    ["no expiry", undefined],
    ["an empty expiry", ""],
    ["an unreadable expiry", "not-a-date"],
  ])("shows a readable platform expiry in value.expiresAt with the hint unchanged, and leaves the key out given %s", (_label, expiresAt) => {
    const base = { command: "extension_submit", approvalId: APPROVAL_ID, message: "Approval has not been granted yet.", undone: "Nothing was executed.", api: API };
    const readable = JSON.parse(pendingApproval({ ...base, expiresAt: "2026-12-30T09:00:00.000Z" }));
    const left = JSON.parse(pendingApproval({ ...base, expiresAt }));

    expect(readable.value.expiresAt).toBe("2026-12-30T09:00:00.000Z");
    expect(JSON.parse(pendingApproval({ ...base, expiresAt: " Wed, 30 Dec 2026 09:00:00 GMT " })).value.expiresAt).toBe("2026-12-30T09:00:00.000Z");
    expect(left.value).not.toHaveProperty("expiresAt");
    expect(readable.hint).toBe(left.hint);
  });

  it.each([
    ["a readable expiresAt", { expiresAt: "2026-12-30T01:00:00.000Z" }, "2026-12-30T01:00:00.000Z"],
    ["no expiresAt", {}, undefined],
    ["a junk expiresAt", { expiresAt: "soon" }, undefined],
  ])("carries a source write's platform APPROVAL_PENDING refusal with %s into value.expiresAt only when readable", (_label, extra, expiresAt) => {
    const api = { ref: { workspace: "acme", project: "widget" } } as ProjectApi;
    const body = { code: "APPROVAL_PENDING", message: "This approval has not been granted yet.", ...extra };
    const out = JSON.parse(readFailure(api, "extension_source_write", { ok: false, status: 403, code: body.code, message: body.message, held: false, body }, { project: "acme/widget" }, API, APPROVAL_ID));

    expect(out).toMatchObject({ ok: true, status: "approval-pending", value: { approvalId: APPROVAL_ID, platformCode: "APPROVAL_PENDING" } });
    if (expiresAt) expect(out.value.expiresAt).toBe(expiresAt);
    else expect(out.value).not.toHaveProperty("expiresAt");
  });

  it("1359: says the approval's deadline in the machine's local time with its offset and keeps the ISO value for code", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/Sao_Paulo";
    vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00.000Z"), toFake: ["Date"] });

    try {
      const required = envelope({
        ok: false,
        command: "extension_submit",
        status: "approval-required",
        error: { code: "E_APPROVAL_REQUIRED", message: "An owner approves this submission." },
        value: { approvalId: APPROVAL_ID, approvalUrl: `${API}/device/approve/${APPROVAL_ID}`, expiresAt: "2026-12-01T11:36:09.000Z" },
      });
      const out = JSON.parse(withApproveStep(required, ""));

      expect(out.value.expiresAt).toBe("2026-12-01T11:36:09.000Z");
      expect(out.value.sayToPerson).toMatch(/before (Dec 1, )?8:36 AM GMT-3\./);
      expect(out.value.sayToPerson).not.toContain("T11:36");
    } finally {
      vi.useRealTimers();
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
