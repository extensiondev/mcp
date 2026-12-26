// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ONE_STORE_ACTS, submitAsks, SUBMIT_WRITE_SAFETY, SUBMIT_CONNECT_ACTIONS, SUBMIT_READ_ACTIONS, SUBMIT_SETTING_ACTIONS, SUBMIT_SHIP_ACTIONS } from "../lib/submit-action-safety";
import { TOOL_POLICY } from "../lib/tool-policy";
import { TOOL_TWINS, twinSchema } from "../lib/tool-twins";
import { schema, SUBMIT_ACTIONS } from "../tools/submit";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("submit action safety tests never reach the network");
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extension_submit says per action which calls only read (ledger 360)", () => {
  const ships = TOOL_POLICY.extension_submit.ships as (args: Record<string, unknown>) => boolean;

  it("names every action once, as a read, a store act, a setting, the connect or the submit itself", () => {
    const named = [...SUBMIT_READ_ACTIONS, ...SUBMIT_SHIP_ACTIONS, ...SUBMIT_SETTING_ACTIONS, ...SUBMIT_CONNECT_ACTIONS, "submit"].sort();

    expect(named).toEqual([...SUBMIT_ACTIONS].sort());
  });

  it("ships exactly the store acts and the submit that is not a dry run", () => {
    for (const action of SUBMIT_READ_ACTIONS) expect(ships({ action }), action).toBe(false);
    for (const action of SUBMIT_SETTING_ACTIONS) expect(ships({ action }), action).toBe(false);
    for (const action of SUBMIT_SHIP_ACTIONS) expect(ships({ action, ...(action === "listing-visibility" ? { hidden: true } : {}) }), action).toBe(true);
    expect(ships({ action: "submit" })).toBe(false);
    expect(ships({ action: "submit", dryRun: true })).toBe(false);
    expect(ships({ dryRun: false })).toBe(true);
  });

  it("1139: the action input lists only acts, says the approval request executes nothing and names the tools that own the reads", () => {
    const described = schema.inputSchema.properties.action.description;

    expect(described.startsWith(SUBMIT_WRITE_SAFETY)).toBe(true);
    expect(schema.inputSchema.properties.action.enum).not.toContain("preflight");
    expect(schema.inputSchema.properties.action.enum).not.toContain("status");
    expect(described).not.toMatch(/\b(preflight|status):/);
    expect(described).toContain("extension_submission_read answers 'preflight', 'status'");
    expect(schema.inputSchema.properties.dryRun).not.toHaveProperty("default");
    expect(schema.inputSchema.properties.dryRun.description).toMatch(/^Omitted: submit dry runs, other actions run\. true sends nothing/);
    expect(described).toContain("An act with no approvalId runs only on an owner's approval of that exact act: it answers the approval link, or a client showing the link holds the call until approved");
    expect(TOOL_POLICY.extension_submit.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  });

  it("1900: lists listing-visibility as a Firefox store act with one boolean input, on the write tool only", () => {
    const properties: Record<string, { type?: unknown; description?: string }> = schema.inputSchema.properties;
    const read = twinSchema(TOOL_TWINS.find((twin) => twin.name === "extension_submission_read")!, schema);

    expect(schema.inputSchema.properties.action.enum).toContain("listing-visibility");
    expect(schema.inputSchema.properties.action.description).toMatch(/ listing-visibility: hidden\.$/);
    expect(properties.hidden).toEqual({ type: "boolean", description: "true hides Firefox's listing, false shows it, omitted reads." });
    expect(ships({ action: "listing-visibility", store: "firefox", hidden: false })).toBe(true);
    expect(ships({ action: "listing-visibility", store: "firefox" })).toBe(false);
    expect(submitAsks({ action: "listing-visibility", hidden: true })).toBe(true);
    expect(submitAsks({ action: "listing-visibility" })).toBe(false);
    expect(ONE_STORE_ACTS["listing-visibility"]).toMatchObject({ store: "firefox", does: "hides or shows a Firefox add-on's public listing" });
    expect(ONE_STORE_ACTS["listing-visibility"]?.elsewhere?.chrome).toBe('A Chrome item\'s visibility is the `- Visibility:` line in STORE.md\'s Chrome section, which extension_submit {action: "first-submission", store: "chrome"} sets on the first listing.');
    expect(Object.keys((read.inputSchema as { properties: object }).properties)).not.toContain("hidden");
    expect(JSON.stringify(read.inputSchema)).not.toContain("listing-visibility");
  });
});
