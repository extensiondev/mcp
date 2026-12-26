import { describe, expect, it } from "vitest";

import { shipRefusalHint } from "../lib/ship-act";
import { API, PROJECT_ROUTE, useProjectRoutes } from "./fixtures/project-routes";

const SAFARI_PUBLISH = `${PROJECT_ROUTE}/stores/safari/publish`;
const APPROVALS = "/api/cli/approvals";

describe("the draft refusal hints name the store of the call", () => {
  it("names Safari, Edge and Chrome with no article that depends on the name, never Chrome for every store", () => {
    expect(shipRefusalHint("SUBMISSION_NOT_DRAFT", undefined, "safari")).toMatch(/^For Safari, only a draft can be sent to review\./);
    expect(shipRefusalHint("SUBMISSION_NOT_DRAFT", undefined, "edge")).toMatch(/^For Edge, only a draft can be sent to review\./);
    expect(shipRefusalHint("SUBMISSION_NOT_DRAFT", undefined, "chrome")).toMatch(/^For Chrome, only a draft can be sent to review\./);
    expect(shipRefusalHint("SUBMISSION_NOT_DRAFT")).toMatch(/^For Chrome, only a draft/);
    expect(shipRefusalHint("NO_CHROME_DRAFT", undefined, "safari")).toContain('There is no Safari draft to send yet. Submit a build with extension_submit (browsers: ["safari"]');
  });

  it("1267: the rollout refusal never says Chrome publishes to everyone at once, since a draft mode holds the publish", () => {
    const hint = String(shipRefusalHint("ROLLOUT_NOT_STAGED", undefined, "chrome"));

    expect(hint).toMatch(/^This project has no Chrome staged rollout, so there is no rollout to raise\./);
    expect(hint).not.toContain("everyone at once");
  });
});

describe("extension_submit publish for Safari with the TestFlight build named", () => {
  const platform = useProjectRoutes("extdev-safari-publish-build-number-");

  it("routes a release mode change to the STORE.md Release line and sync-listing, never to App Store Connect", () => {
    const hint = String(shipRefusalHint("SAFARI_RELEASE_NOT_MANUAL", undefined, "safari"));

    expect(hint).toContain('The release mode is the `- Release:` line under `## Safari` in STORE.md; extension_submit {action: "sync-listing", browsers: ["safari"]} carries it');
    expect(hint).not.toContain("is changed in App Store Connect");
  });

  it("names the withdrawal that clears a version Apple holds in review", () => {
    expect(shipRefusalHint("SAFARI_VERSION_IN_REVIEW", undefined, "safari")).toContain('extension_approvals_request {act: "extension_submit", args: {action: "cancel", store: "safari", submissionId: value.heldSubmissionId}}');
  });
});
