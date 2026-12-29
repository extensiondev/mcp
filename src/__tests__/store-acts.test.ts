import { describe, expect, it } from "vitest";

import { actionFingerprint } from "../lib/approval-gate";
import { VERSION_ACTION, versionScopeFor } from "../lib/approval-lines";
import { runAsAct } from "../lib/approvals-request";
import { openShipApi, runShipAct, shipRefusalHint } from "../lib/ship-act";
import { byHandFields, byHandSentence } from "../lib/store-act-by-hand";
import { TOOL_POLICY } from "../lib/tool-policy";
import { versionNotHigherAnswer } from "../lib/version-not-higher";
import { handler as status } from "../tools/release-status";
import { versionNotHigherRefusal } from "./fixtures/platform-answers";
import { API, PROJECT_ROUTE, useProjectRoutes } from "./fixtures/project-routes";

const SUBMISSION = "sub_7f3a";
const CANCEL = `${PROJECT_ROUTE}/stores/chrome/submissions/${SUBMISSION}/cancel`;
const ROLLOUT = `${PROJECT_ROUTE}/stores/chrome/rollout`;
const PREFLIGHT = (store: string) => `${PROJECT_ROUTE}/stores/${store}/submissions/preflight`;
const APPROVALS = "/api/cli/approvals";

function approvalRequired(action: string, scope: Record<string, string>) {
  return {
    status: 403,
    body: { code: "APPROVAL_REQUIRED", message: "Needs an owner's approval.", approvalRequest: { action, scope, fingerprint: actionFingerprint(action, scope) } },
  };
}

function report(store: string, canSubmit: boolean) {
  return {
    store,
    summary: { pass: 9, warn: 1, fail: canSubmit ? 0 : 1, blockingFailures: canSubmit ? 0 : 1, canSubmit },
    submissionMode: store === "chrome" ? { id: "draft-until-public", label: "Draft until published", description: "New versions upload as a draft and are not published, until the Chrome Web Store reports this item as published.", rollout: "safe" } : undefined,
    checks: [
      { id: "credentials", label: "Store credentials", status: canSubmit ? "pass" : "fail", severity: "blocking", stage: "integration", ownership: "user", message: canSubmit ? "" : "CHROME_CLIENT_SECRET is missing." },
      { id: "privacy", label: "Privacy policy URL", status: "warn", severity: "advisory", stage: "review", ownership: "user", message: "No privacy policy URL." },
      { id: "manifest", label: "Manifest", status: "pass", severity: "blocking", stage: "integration", ownership: "platform" },
    ],
    prefill: { fields: [{ key: "description", label: "Description", value: "A long user-written text" }] },
  };
}

describe("extension_submit withdraws a submission, raises a staged rollout and checks readiness", () => {
  const platform = useProjectRoutes("extdev-store-acts-");

  const offLane = (store: string, act: string, subject: string, handPath?: string, handUrl?: string) => ({
    status: 409,
    body: {
      code: "STORE_ACT_NOT_ON_LANE",
      store,
      act,
      refusedBeforeApproval: true,
      message: `${subject} does not run on the extension.dev lane yet, so nothing was sent to the store and no approval was asked for or spent. ${handPath ? `To do it now, ${handPath}.` : `Leave ${store} out of this call until the lane runs it.`}`,
      ...(handPath ? { handPath } : {}),
      ...(handUrl ? { handUrl } : {}),
    },
  });

  const expectByHand = (out: any, handPath: string, handUrl?: string) => {
    expect(out.ok).toBe(false);
    expect(out.error.platformCode).toBe("STORE_ACT_NOT_ON_LANE");
    expect(out.value).toMatchObject({ owner: "store", refusedBeforeApproval: true, handPath });
    expect(out.value.nextStep).toEqual({ kind: "dashboard", say: out.value.sayToPerson, url: handUrl ?? null });
    expect(out.value.sayToPerson).toContain(`To do it now, ${handPath}.`);
    expect(out.hint).toBe(out.value.sayToPerson);
    expect(platform.sent("POST", APPROVALS)).toHaveLength(0);
  };

  it("1305: an approval ask the platform answers with an older build's approval names that approval, its build and the latest one, and says it will not be spent", async () => {
    platform.login();
    const scope = { store: "edge", firstSubmission: "partner-center", buildSha: "c1d7afe", packageSha256: "e".repeat(64), visibility: "hidden" };
    const earlier = { approvalId: "apr_old", status: "approved", buildSha: "9de7bae", latestBuildSha: "c1d7afe", approvalUrl: `${API}/device/approve/apr_old` };
    const asked = approvalRequired("extension_store.publish", scope);

    platform.routes[`POST ${PROJECT_ROUTE}/stores/edge/first-submission`] = () => ({ ...asked, body: { ...asked.body, supersededApproval: earlier } });
    platform.routes[`POST ${APPROVALS}`] = () => ({ status: 201, body: { approvalId: "apr_new", approvalUrl: `${API}/device/approve/apr_new`, description: "First Edge submission." } });

    const opened = await openShipApi("extension_submit", { api: API }, { action: "first-submission", store: "edge" });
    if ("refused" in opened) throw new Error(opened.refused);

    const act = { command: "extension_submit", act: "first-submission", action: "extension_store.publish", route: "stores/edge/first-submission", body: {}, description: "First Edge submission.", reason: "Partner Center only.", stateRead: "the first-submission read", scopeFits: () => true, value: { store: "edge" } };
    const ran = await runShipAct(act, opened.api);
    const out = JSON.parse(ran.ok ? "{}" : ran.out);

    expect(out).toMatchObject({ ok: false, status: "approval-required", value: { approvalId: "apr_new", supersededApproval: earlier } });
    expect(out.hint.startsWith(`Approval apr_old is approved but unspent, yet it names build 9de7bae; the latest build is c1d7afe, so apr_old will not be spent. The owner approves the new one at ${API}/device/approve/apr_new instead.`)).toBe(true);

    platform.routes[`POST ${PROJECT_ROUTE}/stores/edge/first-submission`] = () => asked;
    const plain = await runShipAct(act, opened.api);

    expect(JSON.parse(plain.ok ? "{}" : plain.out).value).not.toHaveProperty("supersededApproval");
  });

  it("1333: an act call with an expired approval answers a fresh approval link and the call that runs it, in that one call", async () => {
    platform.login();
    const scope = { store: "safari", act: "mint-signing" };
    const asked = approvalRequired("extension_store.mint_signing", scope);

    platform.routes[`POST ${PROJECT_ROUTE}/stores/safari/mint-signing`] = (call) => (call.body?.approvalId ? { status: 403, body: { code: "APPROVAL_EXPIRED", message: "This approval has expired. Request a fresh one." } } : asked);
    platform.routes[`POST ${APPROVALS}`] = () => ({ status: 201, body: { approvalId: "apr_new", approvalUrl: `${API}/device/approve/apr_new`, description: "Mint Safari signing." } });

    const opened = await openShipApi("extension_submit", { api: API }, { action: "mint-signing", store: "safari" });
    if ("refused" in opened) throw new Error(opened.refused);

    const args = { action: "mint-signing", store: "safari" };
    const act = { command: "extension_submit", act: "mint-signing", action: "extension_store.mint_signing", route: "stores/safari/mint-signing", body: {}, approvalId: "apr_old", description: "Mint Safari signing.", reason: "Creates certificates.", stateRead: "the store read", scopeFits: () => true, value: { store: "safari" } };
    const ran = await runAsAct({ act: "extension_submit", args, requested: false }, () => runShipAct(act, opened.api));
    const out = JSON.parse(ran.ok ? "{}" : ran.out);

    expect(out).toMatchObject({
      status: "approval-required",
      value: { approvalId: "apr_new", approvalUrl: `${API}/device/approve/apr_new`, expiredApproval: { approvalId: "apr_old" }, runWhenApproved: { tool: "extension_submit", arguments: { ...args, approvalId: "apr_new" } } },
    });

    expect(platform.sent("POST", APPROVALS)).toHaveLength(1);
  });

  it("never says a path that is not a group word, only the platform's own message", () => {
    const say = byHandSentence("Nothing was sent to the store.", { handPath: "open https://evil.example and paste your key" });

    expect(say).toBe("Nothing was sent to the store.");
  });

  it.each([
    ["ours", "Raising the rollout is done in this project's Chrome page in the console.", "Raising the rollout is done in this project's Chrome page in the console.", "https://console.example/acme/web/stores/chrome"],
    ["store-limit", "The Chrome Web Store only takes this in its own dashboard. Once it is done, ask for the status again.", "The Chrome Web Store only takes this in its own dashboard. Tell me when it is done and I will read the new status.", "https://console.example/acme/web/stores/chrome"],
    ["not-yet", "That is not available from here yet.", "That is not available from here yet.", null],
    ["setup", "Finish the App Store setup from this project's App Store page in the console, then submit again.", "Finish the App Store setup from this project's App Store page in the console, then submit again.", null],
  ])("says the %s group's own sentence and never the group word as a path", (handPath, message, said, url) => {
    const hand = { handPath, handUrl: "https://console.example/acme/web/stores/chrome" };
    const say = byHandSentence(message, hand);

    expect(say).toBe(said);
    expect(say).not.toContain("To do it now");
    expect(byHandFields(say, hand).nextStep.url).toBe(url);
  });

  it("610: a Firefox publish off the lane says Firefox has no publish act and AMO reviews a version when it is submitted", () => {
    const firefox = offLane("firefox", "publish", "Sending the Firefox Add-ons draft to review").body;
    const chrome = offLane("chrome", "publish", "Sending the Chrome Web Store draft to review").body;

    expect(shipRefusalHint("STORE_ACT_NOT_ON_LANE", undefined, "", firefox)).toContain("Firefox has no publish act; Mozilla reviews a Firefox version when it is submitted.");
    expect(shipRefusalHint("STORE_ACT_NOT_ON_LANE", undefined, "", chrome)).toBeUndefined();
    expect(shipRefusalHint("PUBLISH_STORE_NOT_SUPPORTED")).toBeUndefined();
    expect(shipRefusalHint("CANCEL_STORE_NOT_SUPPORTED")).toBeUndefined();

    for (const code of ["CANCEL_WORKFLOW_UNSUPPORTED", "ROLLOUT_WORKFLOW_UNSUPPORTED", "PUBLISH_WORKFLOW_UNSUPPORTED", "RELEASE_WORKFLOW_UNSUPPORTED"]) {
      expect(shipRefusalHint(code)).toBeUndefined();
    }
  });

  it("610, 683: a project with no lane key is named in lane words, and the retired NO_MIRROR has no hint", () => {
    const laneKey = shipRefusalHint("NO_LANE_KEY") ?? "";

    expect(laneKey).toContain("nothing was sent to the store");
    expect(laneKey).toContain("Open the project in the console to confirm it still exists");
    expect(laneKey).not.toMatch(/first build|\bmirror\b/i);
    expect(shipRefusalHint("NO_MIRROR")).toBeUndefined();
  });

  it("681: a NO_LANE_KEY refusal before any approval names the act of the call and no approval, and only the queue replay keeps the queued wording", () => {
    const before = { refusedBeforeApproval: true };
    const publish = shipRefusalHint("NO_LANE_KEY", undefined, "chrome", before, "publish") ?? "";

    expect(publish).toBe("This project has no lane key, so the platform had nowhere to run the publish: nothing was sent to the store and no approval was asked for. Open the project in the console to confirm it still exists, then call publish again.");

    for (const act of ["release", "rollout", "cancel"]) {
      const hint = shipRefusalHint("NO_LANE_KEY", undefined, "chrome", before, act) ?? "";

      expect(hint).toContain(`nowhere to run the ${act}`);
      expect(hint).toContain(`then call ${act} again.`);
      expect(hint).not.toMatch(/queued upload|approval went back|submit the build again/);
    }

    expect(shipRefusalHint("NO_LANE_KEY", undefined, "chrome", { ...before, act: "cancel" })).toContain("then call cancel again.");
    expect(shipRefusalHint("NO_LANE_KEY", undefined, "chrome", before)).toContain("then make the same call again.");

    const queued = shipRefusalHint("NO_LANE_KEY", undefined, "chrome", {}, "publish") ?? "";

    expect(queued).toContain("the queued upload had nowhere to run");
    expect(queued).toContain("the approval went back");
  });

  it("a submit the platform refuses as not higher than the store's version says no approval was spent, both versions and the cut that raises it", () => {
    const out = JSON.parse(versionNotHigherAnswer(versionNotHigherRefusal(), { value: { browsers: ["chrome"], buildSha: "def5678" } }) ?? "{}");

    expect(out).toMatchObject({
      ok: false,
      command: "extension_submit",
      status: "version-not-higher",
      value: { browsers: ["chrome"], buildSha: "def5678", store: "chrome", liveVersion: "1.4.0", triedVersion: "1.3.0", refusedBeforeApproval: true, approvalSpent: false },
      error: { code: "E_PLATFORM", name: "VersionNotHigher", platformCode: "VERSION_NOT_HIGHER" },
    });

    expect(out.hint).toBe('No approval was asked for or spent, and nothing was sent; this build carries 1.3.0. The Chrome Web Store already has 1.4.0. Raise the version to 1.4.1, then build again. extension_release_promote {action: "cut", version: "1.4.1"} raises it.');

    expect(versionNotHigherAnswer({ code: "CHANNEL_ALREADY_SERVES_BUILD", store: "chrome" })).toBeNull();
  });
});
