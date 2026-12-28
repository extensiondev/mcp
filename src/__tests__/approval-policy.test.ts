import { describe, expect, it } from "vitest";

import { evaluateApproval } from "../lib/approval-gate";
import { APPROVAL_POLICY, PUBLIC_SUBMISSION_MODES, approvalVerdict, isPolicyAct, publicSubmissionMode, publicSubmissionModeConsequence, verdictOfAction } from "../lib/approval-policy";

const RULED_TABLE: Array<[keyof typeof APPROVAL_POLICY, "plain" | "approval" | "console"]> = [
  ["extension_settings.build", "plain"],
  ["extension_settings.store", "plain"],
  ["extension_store.listing", "plain"],
  ["extension_builds.rebuild", "plain"],
  ["extension_builds.recheck", "plain"],
  ["extension_builds.create-channel", "plain"],
  ["extension_builds.configure-channel", "plain"],
  ["extension_project.visibility", "plain"],
  ["extension_settings.project", "plain"],
  ["extension_settings.environment", "approval"],
  ["extension_shares.create", "plain"],
  ["extension_submit", "approval"],
  ["extension_submit.version", "approval"],
  ["extension_store.publish", "approval"],
  ["extension_store.cancel", "approval"],
  ["extension_store.rollout", "approval"],
  ["extension_store.listing_visibility", "approval"],
  ["extension_store.release", "approval"],
  ["extension_project.source", "approval"],
  ["extension_project.slug", "approval"],
  ["extension_release_promote", "approval"],
  ["extension_release.cut", "approval"],
  ["extension_release.notes", "approval"],
  ["extension_release.destinations", "approval"],
  ["extension_release.rollback", "approval"],
  ["extension_shares.revoke", "approval"],
  ["extension_shares.extend", "approval"],
  ["extension_shares.public", "approval"],
  ["extension_builds.channel-audience", "approval"],
  ["extension_settings.store-public-mode", "approval"],
  ["extension_project.visibility-public", "approval"],
  ["extension_store.listing-derived", "approval"],
  ["extension_browsers.captures", "approval"],
  ["extension_store.mint", "approval"],
  ["extension_store.reason_read", "approval"],
  ["extension_browser.start", "approval"],
  ["extension_store.disconnect", "console"],
  ["extension_builds.delete-channel", "console"],
  ["extension_project.delete", "approval"],
  ["extension_store.credentials", "console"],
  ["extension_settings.environment-secret", "console"],
];

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe("the approval policy table holds Cezar's ruling of 2026-10-23 (ledger 143, closing 137 and 139)", () => {
  it("names every act with its ruled verdict, and no other act", () => {
    expect(RULED_TABLE.map(([act, verdict]) => [act, APPROVAL_POLICY[act], verdict])).toEqual(RULED_TABLE.map(([act, verdict]) => [act, verdict, verdict]));
    expect(Object.keys(APPROVAL_POLICY).sort()).toEqual(RULED_TABLE.map(([act]) => act).sort());
  });

  it("keeps a write that takes a store out of its dry run on the approve page, whatever real mode it lands on, while the way in and a move among drafts stay plain (ledger 888)", () => {
    const move = (name: string, submissionModeBefore: string, submissionMode: string) => approvalVerdict("extension_settings.store", { store: name, submissionModeBefore, submissionMode });

    expect(move("firefox", "dry-run", "unlisted")).toBe("approval");
    expect(move("chrome", "dry-run", "draft")).toBe("approval");
    expect(move("chrome", "Dry-Run", "draft-until-public")).toBe("approval");
    expect(move("edge", "dry-run", "draft")).toBe("approval");
    expect(move("safari", "dry-run", "draft")).toBe("approval");
    expect(move("firefox", "dry-run", "dry-run")).toBe("plain");
    expect(move("firefox", "unlisted", "dry-run")).toBe("plain");
    expect(move("firefox", "listed", "dry-run")).toBe("plain");
    expect(move("chrome", "draft", "draft-until-public")).toBe("plain");
    expect(move("firefox", "listed", "unlisted")).toBe("plain");
  });

  it("keeps every submission mode that sends the next upload to a review that publishes it on the approve page, per store, while the other modes are plain (ledger 328)", () => {
    const store = (name: string, submissionMode?: string) => approvalVerdict("extension_settings.store", { store: name, submissionMode });

    expect(PUBLIC_SUBMISSION_MODES).toEqual({ chrome: ["public", "staged"], edge: ["review"], firefox: ["listed"], safari: ["review"] });

    for (const name of ["chrome", "edge", "firefox", "safari"]) {
      expect(store(name), name).toBe("plain");
      expect(store(name, "dry-run"), name).toBe("plain");
      expect(store(name, "draft"), name).toBe("plain");
    }

    expect(store("chrome", "draft-until-public")).toBe("plain");
    expect(store("chrome", "public")).toBe("approval");
    expect(store("chrome", "staged")).toBe("approval");
    expect(store("edge", "review")).toBe("approval");
    expect(store("edge", "public")).toBe("plain");
    expect(store("firefox", "unlisted")).toBe("plain");
    expect(store("firefox", "listed")).toBe("approval");
    expect(approvalVerdict("extension_settings.store", { store: "firefox", releaseChannel: "unlisted" })).toBe("plain");
    expect(approvalVerdict("extension_settings.store", { store: "firefox", releaseChannel: "listed" })).toBe("approval");
    expect(approvalVerdict("extension_settings.store", { submissionMode: "listed" })).toBe("approval");
    expect(approvalVerdict("extension_settings.store", { submissionMode: "public" })).toBe("approval");
    expect(publicSubmissionMode({ submissionMode: "Public" })).toBe(true);
    expect(publicSubmissionMode({ submissionMode: "Review" })).toBe(true);
    expect(publicSubmissionMode({})).toBe(false);
    expect(publicSubmissionMode({ store: "safari", submissionMode: "review" })).toBe(true);
    expect(publicSubmissionMode({ store: "safari", submissionMode: "draft" })).toBe(false);
    expect(approvalVerdict("extension_settings.store", { store: "safari", submissionMode: "review" })).toBe("approval");
  });

  it("names what each kept mode does to the next upload, and nothing for a plain mode", () => {
    expect(publicSubmissionModeConsequence({ store: "edge", submissionMode: "review" })).toBe("Edge review sends the next upload to certification, which publishes the extension to everyone when it passes.");
    expect(publicSubmissionModeConsequence({ store: "firefox", releaseChannel: "listed" })).toContain("Mozilla's listed review");

    for (const [name, mode] of [["chrome", "public"], ["firefox", "listed"]]) {
      expect(publicSubmissionModeConsequence({ store: name, submissionMode: mode }), `${name} ${mode}`).toMatch(/sends the next upload to .* which publishes/);
    }

    expect(publicSubmissionModeConsequence({ store: "chrome", submissionMode: "staged" })).toContain("the update is held until the owner publishes it");

    expect(publicSubmissionModeConsequence({ store: "edge", submissionMode: "draft" })).toBe("");
    expect(publicSubmissionModeConsequence({ store: "safari", submissionMode: "draft" })).toBe("");
    expect(publicSubmissionModeConsequence({ store: "safari", submissionMode: "review" })).toBe(
      "Safari review sends the next upload to App Store Connect as a TestFlight build and lets the version approval of that submit also cover the publish act that sends it to Apple's App Review.",
    );

    expect(publicSubmissionModeConsequence({ store: "safari", submissionMode: "review" })).not.toMatch(/on sale|Release:/);
  });

  it("keeps a public channel audience on the approve page while a private channel is plain, at creation and on an existing channel", () => {
    expect(approvalVerdict("extension_builds.create-channel")).toBe("plain");
    expect(approvalVerdict("extension_builds.create-channel", { audience: "private" })).toBe("plain");
    expect(approvalVerdict("extension_builds.create-channel", { audience: "public" })).toBe("approval");
    expect(approvalVerdict("extension_builds.configure-channel")).toBe("plain");
    expect(approvalVerdict("extension_builds.configure-channel", { audience: "private" })).toBe("plain");
    expect(approvalVerdict("extension_builds.configure-channel", { audience: "Public" })).toBe("approval");
    expect(approvalVerdict("extension_builds.delete-channel")).toBe("console");
  });

  it("keeps a public project visibility on the approve page while a private one is plain", () => {
    expect(approvalVerdict("extension_project.visibility")).toBe("plain");
    expect(approvalVerdict("extension_project.visibility", { visibility: "private" })).toBe("plain");
    expect(approvalVerdict("extension_project.visibility", { visibility: "public" })).toBe("approval");
    expect(approvalVerdict("extension_project.visibility", { visibility: "Public" })).toBe("approval");
  });

  it("keeps a live channel whose recorded audience is public on the approve page through the channel-audience row, while every other project setting is plain", () => {
    expect(approvalVerdict("extension_settings.project")).toBe("plain");
    expect(approvalVerdict("extension_settings.project", { audience: "private" })).toBe("plain");
    expect(approvalVerdict("extension_settings.project", { audience: "public" })).toBe("approval");
    expect(approvalVerdict("extension_settings.environment")).toBe("approval");
    expect(approvalVerdict("extension_settings.environment-secret")).toBe("console");
  });

  it("keeps a listing sync whose changes carry a value the platform derived, and a patch-listing (ledger 2021), on the approve page, while a verbatim copy is plain", () => {
    expect(approvalVerdict("extension_store.listing")).toBe("plain");
    expect(approvalVerdict("extension_store.listing", { derived: false })).toBe("plain");
    expect(approvalVerdict("extension_store.listing", { derived: true })).toBe("approval");
    expect(verdictOfAction("extension_store.listing", { derived: true })).toBe("approval");
    expect(approvalVerdict("extension_store.listing", { patch: true })).toBe("approval");
    expect(verdictOfAction("extension_store.listing", { patch: true })).toBe("approval");
    expect(approvalVerdict("extension_settings.store", { derived: true })).toBe("plain");
  });

  it("treats an act the table does not name as one that needs an approval", () => {
    expect(isPolicyAct("extension_settings.build")).toBe(true);
    expect(isPolicyAct("extension_unknown")).toBe(false);
    expect(verdictOfAction("extension_unknown")).toBe("approval");
  });

  it("never mints an approval for a plain act on its own, and mints when the platform asked", async () => {
    const posts: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      posts.push(`${String(init?.method ?? "GET")} ${new URL(String(url)).pathname}`);

      return jsonResponse({ approvalId: "apr_p", approvalUrl: "https://www.extension.dev/device/approve/apr_p" }, 201);
    }) as unknown as typeof fetch;
    const input = {
      command: "extension_builds",
      action: "extension_settings.build",
      scope: { settingsDigest: "0".repeat(64) },
      description: "Change the build settings of acme/widget.",
      token: "tok",
      api: "http://localhost:3100",
      enabled: true,
      fetchImpl,
    };

    const plain = await evaluateApproval(input);

    expect(plain).toEqual({ blocked: false });
    expect(posts).toEqual([]);

    const asked = await evaluateApproval({ ...input, platformAsked: true });

    expect(asked.blocked).toBe(true);
    expect(posts).toEqual(["POST /api/cli/approvals"]);
  });

  it("never mints an approval for a console act, and says so without reaching the platform", async () => {
    const posts: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      posts.push(`${String(init?.method ?? "GET")} ${new URL(String(url)).pathname}`);

      return jsonResponse({});
    }) as unknown as typeof fetch;

    const gate = await evaluateApproval({
      command: "extension_submit",
      action: "extension_store.credentials",
      scope: { store: "firefox" },
      description: "Save the Firefox store credentials of acme/widget.",
      token: "tok",
      api: "http://localhost:3100",
      enabled: true,
      fetchImpl,
    });

    expect(gate.blocked).toBe(true);
    const out = JSON.parse(gate.blocked ? gate.envelope : "{}");

    expect(out.status).toBe("console-only");
    expect(out.error.name).toBe("ConsoleOnly");
    expect(out.error.message).toContain("never runs from here");
    expect(posts).toEqual([]);
  });
});
