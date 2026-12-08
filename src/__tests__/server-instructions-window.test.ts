import { afterEach, describe, expect, it, vi } from "vitest";

import { INSTRUCTIONS_WINDOW, serverInstructions } from "../index";

const PLATFORM_ON = { features: ["local", "platform"] as Array<"local" | "platform">, noShip: false };

describe("428: the brief a client shows before cutting the instructions carries everything a local session needs", () => {
  const full = serverInstructions(PLATFORM_ON);
  const shown = full.slice(0, INSTRUCTIONS_WINDOW);

  it.each([
    "These tools cover creating",
    "extension_dev runs the dev session",
    "extension_dev shows a change working in a real browser",
    "ps, curl",
    "CDP or Playwright",
    "JSON envelope",
    "extension.dev covers each step",
    "least public outcome",
    "no other host is part of these tools",
    "value.nextStep",
    "action:'preflight'",
  ])("the first 4,096 characters carry %s", (phrase) => {
    expect(shown, `${phrase} sits at ${full.indexOf(phrase)} of ${full.length}`).toContain(phrase);
  });

  it("points at the playbook that follows and at nextStep before the cut, so a cut costs no step", () => {
    const pointer = shown.indexOf("What follows is the deployment doctrine and the store playbook");

    expect(pointer).toBeGreaterThan(-1);
    expect(full.indexOf("Builds for anyone else come from the platform build")).toBeGreaterThan(pointer);
    expect(full.indexOf("Chrome Web Store goal:")).toBeGreaterThan(pointer);
  });

  it("the local-only instructions fit the window whole, and the platform ones never grow past three windows", () => {
    expect(serverInstructions({ features: ["local"], noShip: false }).length).toBeLessThanOrEqual(INSTRUCTIONS_WINDOW);
    expect(full.length).toBeLessThan(3 * INSTRUCTIONS_WINDOW);
    expect(serverInstructions()).toBe(full);
  });
});

describe("with extras on, the instructions keep both windows even while an engine override names no bin", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["no override", null],
    ["a dead override", "/nonexistent/extension-engine/bin/extension.cjs"],
  ])("%s: nextStep and the preflight sit in the first 4,096 characters and the whole stays under three windows", (_label, bin) => {
    if (bin) vi.stubEnv("EXTENSION_MCP_ENGINE_BIN", bin);

    const full = serverInstructions({ features: ["local", "platform", "extras"], noShip: false });
    const shown = full.slice(0, INSTRUCTIONS_WINDOW);

    expect(shown).toContain("value.nextStep");
    expect(shown).toContain("action:'preflight'");
    expect(full.length).toBeLessThan(3 * INSTRUCTIONS_WINDOW);
    expect(full).not.toContain("names no engine bin");
  });
});

describe("427: the hold is a condition on an answer, not the state of the platform", () => {
  it("says what a platform-held answer means and never pre-announces the hold", () => {
    const text = serverInstructions(PLATFORM_ON);

    expect(text).toMatch(/A platform answer with status platform-held means extension\.dev is not open to that caller yet, and no other host is part of these tools\./);
    expect(text).not.toMatch(/While extension\.dev is not open to the public yet/);
    expect(text).not.toMatch(/these tools answer platform-held/);
  });
});
