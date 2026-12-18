import crypto from "node:crypto";

import { describe, expect, it } from "vitest";

import { actionFingerprint } from "../lib/approval-gate";
import { AUDIENCE_ROUTES, RELEASE_DESTINATIONS_ACTION } from "../lib/audience-bodies";
import { AUDIENCE_VIEW_REFUSALS } from "../lib/audience-tools";
import { releaseWithDestinations } from "../lib/release-destinations";
import { parseChannels } from "../lib/registry";
import { TOOL_POLICY } from "../lib/tool-policy";
import { handler as promote, schema } from "../tools/release-promote";
import { API, PROJECT_ROUTE, useProjectRoutes } from "./fixtures/project-routes";

const CUT = `${PROJECT_ROUTE}/releases/cut`;
const ROLLBACK = `${PROJECT_ROUTE}/releases/stable/rollback`;
const APPROVALS = "/api/cli/approvals";
const NOTES = "Fixes the popup on narrow screens.";
const SERVER_CUT = "Open a release pull request in acme/widget-src that bumps the extension's manifest by one minor version. It is armed to release to the Beta channel when someone merges it.";

const digest = (notes: string) =>
  crypto.createHash("sha256").update(JSON.stringify({ notes, dashboardUrl: "" })).digest("hex");

function approvalRequired(action: string, scope: Record<string, string>) {
  return {
    status: 403,
    body: {
      code: "APPROVAL_REQUIRED",
      message: "This act with a token needs a workspace owner's approval.",
      approvalRequest: { action, scope, fingerprint: actionFingerprint(action, scope) },
    },
  };
}

describe("extension_release_promote cuts a release pull request and rolls a channel back, each with an owner's approval", () => {
  const platform = useProjectRoutes("extdev-release-acts-");

  it("offers cut, rollback and notes beside promote, and stays a shipping tool", () => {
    expect(schema.inputSchema.properties.action.enum).toEqual(["promote", "cut", "rollback", "notes"]);
    expect(schema.inputSchema.required).toEqual([]);
    expect(TOOL_POLICY.extension_release_promote.ships).toBe("always");
  });

  it("keeps each channel's notes on the channels read, which the notes-set hint names as the read back", () => {
    const channels = parseChannels({
      public: { sha: "", audience: "public" },
      "chrome-public": { sha: "eed26de", buildId: "eed26de", audience: "public", notes: NOTES },
      "firefox-public": { sha: "eed26de", buildId: "eed26de", audience: "public", notes: "" },
    });

    expect(channels.map((entry) => entry.notes)).toEqual([undefined, NOTES, undefined]);
  });
});

describe("extension_release sends one build to a channel and its stores under one approval, and extension_withdraw takes back one destination", () => {
  const platform = useProjectRoutes("extdev-release-destinations-");
  const RELEASE = `${PROJECT_ROUTE}/releases/with-destinations`;
  const BUILD = "c2b67f5a9e";
  const scope = { buildSha: "c2b67f5", channel: "stable", stores: ["chrome=draft", "firefox=listed"], audience: "unchanged" };
  const call = { project: "acme/widget", api: API, buildId: BUILD, channel: "stable", stores: ["firefox", "chrome"] };
  const answer = (out: string) => JSON.parse(out);

  it("asks one approval naming the build, the channel and every store, and sends nothing until it is granted", async () => {
    platform.login();
    platform.routes[`POST ${RELEASE}`] = () => approvalRequired(RELEASE_DESTINATIONS_ACTION, scope as unknown as Record<string, string>);
    platform.routes[`POST ${APPROVALS}`] = () => ({ status: 201, body: { approvalId: "apr_rel", approvalUrl: `${API}/device/approve/apr_rel`, description: "Release." } });

    const out = answer(await releaseWithDestinations(call));

    expect(out).toMatchObject({ ok: false, status: "approval-required", command: "extension_release", value: { approvalId: "apr_rel" } });
    expect(platform.sent("POST", RELEASE)[0]!.body).toEqual({ channel: "stable", buildId: BUILD, destinations: { stores: ["chrome", "firefox"] } });
    expect(platform.sent("POST", APPROVALS)).toHaveLength(1);
    expect(platform.sent("POST", APPROVALS)[0]!.body.scope).toEqual(scope);
  });

  it("asks no approval when the platform's scope names a store this call left out", async () => {
    platform.login();
    platform.routes[`POST ${RELEASE}`] = () => approvalRequired(RELEASE_DESTINATIONS_ACTION, { ...scope, stores: ["chrome=draft", "edge=draft", "firefox=listed"] } as unknown as Record<string, string>);

    const out = answer(await releaseWithDestinations(call));

    expect(out.error.name).toBe("ApprovalRequestMismatch");
    expect(platform.sent("POST", APPROVALS)).toHaveLength(0);
  });

  it("answers each destination's row with the approved call, and a store refusal leaves the channel release standing", async () => {
    platform.login();
    platform.routes[`POST ${RELEASE}`] = () => ({
      body: {
        release: { status: "dispatched", channel: "stable", buildId: BUILD },
        audience: null,
        stores: [
          { id: "chrome", status: "submitted", submissionId: "sub_1" },
          { id: "firefox", status: "refused", code: "STORE_NOT_CONNECTED", message: "Firefox is not connected." },
        ],
      },
    });

    const out = answer(await releaseWithDestinations({ ...call, approvalId: "apr_rel" }));

    expect(out).toMatchObject({ ok: true, status: "released-partly", value: { approvalId: "apr_rel", release: { status: "dispatched" } } });
    expect(out.value.destinations.map((row: { id: string; status: string }) => `${row.id}:${row.status}`)).toEqual(["chrome:submitted", "firefox:refused"]);
    expect(out.hint).toContain("Firefox is not connected.");
    expect(platform.sent("POST", RELEASE)[0]!.body.approvalId).toBe("apr_rel");
  });

  it("refuses a release with no build or an unknown store before anything is sent", async () => {
    platform.login();

    expect(answer(await releaseWithDestinations({ ...call, buildId: "latest" })).status).toBe("bad-request");
    expect(answer(await releaseWithDestinations({ ...call, stores: ["opera"] })).error.message).toContain("opera is not a store");
    expect(platform.calls.filter((sent) => sent.path === RELEASE)).toHaveLength(0);
  });

  it("withdraws from exactly one destination, routing a channel to rollback, a store to cancel and a link to revoke", () => {
    const refuse = AUDIENCE_VIEW_REFUSALS.extension_withdraw;

    expect(answer(refuse({ channel: "stable", store: "chrome" }) ?? "{}").error.message).toContain("this call named channel and store");
    expect(answer(refuse({}) ?? "{}").status).toBe("bad-request");
    expect(refuse({ link: "gen_abc" })).toBeNull();
    expect(AUDIENCE_ROUTES.extension_withdraw({ channel: "stable" })).toMatchObject({ tool: "extension_release_promote", args: { action: "rollback", channel: "stable" } });
    expect(AUDIENCE_ROUTES.extension_withdraw({ store: "Chrome", submissionId: "s1" })).toMatchObject({ tool: "extension_submit", args: { action: "cancel", store: "chrome", submissionId: "s1" } });
    expect(AUDIENCE_ROUTES.extension_withdraw({ link: "https://x.dev/s/1" })).toMatchObject({ tool: "extension_shares", args: { action: "revoke", url: "https://x.dev/s/1" } });
  });

  it("routes a release with raiseVersion to the cut, and a dry store send to the preflight", () => {
    expect(AUDIENCE_ROUTES.extension_release({ raiseVersion: "minor" })).toMatchObject({ tool: "extension_release_promote", args: { action: "cut", level: "minor" } });
    expect(AUDIENCE_ROUTES.extension_send_to_store({ dryRun: true, browsers: ["chrome"], buildSha: "abc1234" }).args).toEqual({ action: "preflight", browsers: ["chrome"] });
    expect(AUDIENCE_ROUTES.extension_send_to_store({ browsers: ["chrome"] }).args).toEqual({ action: "submit", browsers: ["chrome"], dryRun: false });
  });
});
