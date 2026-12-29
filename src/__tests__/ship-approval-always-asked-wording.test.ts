import { describe, expect, it } from "vitest";

import { TOOL_DOCS } from "../lib/docs-meta";
import { schema as promote } from "../tools/release-promote";
import { schema as shares } from "../tools/shares";
import { schema as submit } from "../tools/submit";

const approvalIdOf = (tool: { inputSchema: { properties: Record<string, unknown> } }) =>
  String((tool.inputSchema.properties.approvalId as { description: string }).description);

describe("a token promote and a real submission always ask a human", () => {
  it("never says the approval depends on a gate being on", () => {
    for (const said of [promote.description, approvalIdOf(promote), submit.description, approvalIdOf(submit)]) {
      expect(said).not.toMatch(/gate is on/);
    }
  });

  it("says a release needs an owner's token and an owner's approval every time", () => {
    expect(promote.description).toContain("Each act needs an owner's approval every time; a call without approvalId, or extension_approvals_request, asks it.");
    expect(approvalIdOf(promote)).toContain("every release needs a workspace owner's approval");
  });

  it("never says a member may approve a promote", () => {
    for (const said of [promote.description, approvalIdOf(promote)]) {
      expect(said).not.toMatch(/any member/i);
    }
  });

  it("says a real submission needs an owner's approval every time", () => {
    expect(submit.description).toContain("A call without approvalId, or extension_approvals_request, asks an owner to approve that exact act; the call carrying it runs it, every time");
    expect(approvalIdOf(submit)).toContain("needs a workspace owner's approval every time");
  });

  it("says an undo is a new higher version and a Chrome take-down is outside extension.dev, naming no address", () => {
    const takeDown = submit.description.split(/(?<=\.)\s+/).find((sentence) => sentence.includes("off the Chrome Web Store")) ?? "";

    expect(submit.description).toContain("Asked to undo a store update, offer to rebuild the earlier source as a higher version with the usual approvals; it is a new version, not an undo.");
    expect(takeDown).toContain("done in Chrome's own developer dashboard; extension.dev cannot do it, so give no link and no steps.");
    expect(takeDown).not.toMatch(/https?:|www\.|google\.com|\//);
    expect(promote.description).toContain("Its rollback moves a channel, never a store version.");
  });

  it("785: says a link this login or connection made turns off with no approval and any other needs a member's, never an owner's", () => {
    expect(shares.description).toContain("A revoke is permanent; a link this login or connection made turns off with no approval, any other needs a workspace member's approval.");
    expect(`${shares.description} ${TOOL_DOCS.extension_shares.gate}`).not.toMatch(/owner/i);
    expect(TOOL_DOCS.extension_shares.gate).toContain("a link this login made turns off with no approval, and any other revoke waits for a workspace member's approval");
  });

  it("798: the gate line of every act names the role the platform's approval catalog asks", () => {
    const gates = Object.fromEntries(Object.entries(TOOL_DOCS).map(([tool, docs]) => [tool, docs.gate]));

    expect(gates.extension_release_promote).toContain("every release, cut and rollback needs a workspace owner's approval");
    expect(gates.extension_publish).toContain("sync-captures needs a workspace owner's approval, and a link to a private project a workspace member's");
    expect(gates.extension_submit).toContain("need a workspace owner's approval");
    expect(gates.extension_builds_act).toContain("a public channel audience needs a workspace owner's approval");
    expect(gates.extension_workspace).toContain("a public visibility needs a workspace owner's approval");
    expect(gates.extension_shares).toContain("any other revoke waits for a workspace member's approval");
  });

  it("the submission read's gate names its own approval, the reason read's, and none of the submit's acts", () => {
    const gate = TOOL_DOCS.extension_submission_read.gate;

    expect(gate).toContain('action: "reason" needs a workspace owner\'s approval every time');
    expect(gate).not.toMatch(/dryRun|cancel|rollout|sync-listing|configure-store/);
  });
});
