import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  allowanceRefusal,
  PLATFORM_HOLD_CODE,
  PLATFORM_HOLD_RELAYS_THE_PLATFORM_DATE,
  platformHoldMessage,
} from "../lib/platform-hold";
import { fetchRegistryJson } from "../lib/registry";
import { handler as publishHandler } from "../tools/publish";
import { handler as promoteHandler } from "../tools/release-promote";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELD_HOSTS = [
  "console.extension.dev",
  "www.extension.dev",
  "code.extension.dev",
  "docs.extension.dev",
  "inspect.extension.dev",
  "preview.extension.dev",
  "themes.extension.dev",
  "userland.extension.dev",
  "extension.dev/new",
];

const HELD_BODY = {
  message:
    "extension.dev is not open to the public yet. This action is not available yet.",
  code: PLATFORM_HOLD_CODE,
};

const heldResponse = (body: unknown = HELD_BODY) =>
  new Response(JSON.stringify(body), {
    status: 403,
    headers: { "content-type": "application/json" },
  });

describe("the published client had no hold awareness at all, so this file is the whole contract", () => {
  let tmp: string;
  let prevXdg: string | undefined;
  let prevToken: string | undefined;
  let prevApi: string | undefined;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-hold-"));
    prevXdg = process.env.XDG_CONFIG_HOME;
    prevToken = process.env.EXTENSION_DEV_TOKEN;
    prevApi = process.env.EXTENSION_DEV_API_URL;
    process.env.XDG_CONFIG_HOME = tmp;
    process.env.EXTENSION_DEV_TOKEN = "tok_hold_test";
    delete process.env.EXTENSION_DEV_API_URL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    if (prevToken === undefined) delete process.env.EXTENSION_DEV_TOKEN;
    else process.env.EXTENSION_DEV_TOKEN = prevToken;
    if (prevApi === undefined) delete process.env.EXTENSION_DEV_API_URL;
    else process.env.EXTENSION_DEV_API_URL = prevApi;

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("carries the refusal body across the registry hop instead of collapsing it to a status", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: "the sentence we wrote" }), {
          status: 403,
        }),
    ) as unknown as typeof fetch;

    const result = await fetchRegistryJson(
      "https://registry.extension.dev/ws/proj/_extension-dev/channels.json",
      fetchImpl,
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");

    expect(result.message).toContain("the sentence we wrote");
    expect(result.status).toBe(403);
  });

  it("marks a held registry read and never buys an access grant for it", async () => {
    const fetchImpl = vi.fn(async () => heldResponse()) as unknown as typeof fetch;
    const tokens = {
      peek: () => "",
      get: vi.fn(async () => ({ status: "ok" as const, token: "grant" })),
      forget: () => {},
      visibilityOf: () => ({ known: null }),
      noteVisibility: () => {},
    };

    const result = await fetchRegistryJson(
      "https://registry.extension.dev/ws/proj/_extension-dev/channels.json",
      fetchImpl,
      { ref: { workspace: "ws", project: "proj" }, tokens: tokens as never },
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");

    expect(result.held).toBe(true);
    expect(result.code).toBe(PLATFORM_HOLD_CODE);
    expect(tokens.get).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("names no date, and the source tree holds none to name", () => {
    const message = platformHoldMessage(HELD_BODY);
    expect(message).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
    expect(message).not.toMatch(/September|Sept\b/i);

    const walk = (dir: string): string[] => {
      const out: string[] = [];

      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.name === "__tests__") continue;
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.name.endsWith(".ts")) out.push(full);
      }

      return out;
    };

    for (const file of walk(srcDir)) {
      const text = fs.readFileSync(file, "utf8");
      expect(text, `${file} ships a launch date`).not.toContain("2026-09-06");
      expect(text, `${file} ships a launch date`).not.toContain(
        "September 6, 2026",
      );
    }
  });

  it("keeps the date relay off, so a date the platform sends today is dropped", () => {
    expect(PLATFORM_HOLD_RELAYS_THE_PLATFORM_DATE).toBe(false);
    const message = platformHoldMessage({
      ...HELD_BODY,
      opensAt: "a day the platform named",
    });
    expect(message).not.toContain("a day the platform named");
  });
});

describe("the held answer names the launch, not another host", () => {
  it("says extension.dev does the held work once it opens and that a share's zip link still downloads", () => {
    const message = platformHoldMessage(HELD_BODY);

    expect(message).toContain("extension.dev is not open to the public yet");
    expect(message).toMatch(/extension\.dev does those from one project once it opens/);
    expect(message).toMatch(/zip link[^.]*still downloads/);
    expect(message).not.toMatch(/GitHub Release|email|self-host|Load unpacked/i);
  });
});

describe("a spent credit month", () => {
  it("is answered with its reset and the billing page, never the platform's prices", () => {
    const priced = "This workspace has used its $1 of free usage for this month, so this did not start. It resets on January 1. Pro includes $8 of usage a month.";
    const billing = "https://console.extension.dev/acme/settings/billing";
    const refusal = allowanceRefusal({ code: "CREDIT_EXHAUSTED", message: priced, resetsAt: "2027-01-01T00:00:00.000Z", billingUrl: billing, upgradeUrl: "https://www.extension.dev/pricing" });

    expect(refusal).toEqual({
      message: `This workspace does not have enough credit left for this, so it was refused and nothing ran. The credit resets at 2027-01-01T00:00:00.000Z. Manage the plan at ${billing}.`,
      limitReached: "monthly credit",
      resetsAt: "2027-01-01T00:00:00.000Z",
      billingUrl: billing,
    });

    expect(allowanceRefusal({ code: "CREDIT_EXHAUSTED", message: priced })?.message).toBe("This workspace does not have enough credit left for this, so it was refused and nothing ran.");
    expect(allowanceRefusal({ code: "CREDIT_EXHAUSTED", message: priced, neutralMessage: "Out of credit. Pro includes $8 of usage a month." })?.message).toBe("This workspace does not have enough credit left for this, so it was refused and nothing ran.");

    for (const neutralMessage of ["Out of credit. Pro inclui 40 reais por mês.", "Out of credit. Pro includes BRL 40 a month.", "Out of credit. Pro includes 8 USD a month."]) {
      expect(allowanceRefusal({ code: "CREDIT_EXHAUSTED", neutralMessage })?.message).toBe("This workspace does not have enough credit left for this, so it was refused and nothing ran.");
    }

    expect(allowanceRefusal({ code: "CREDIT_EXHAUSTED", neutralMessage: "Out of credit until the 1st." })?.message).toBe("Out of credit until the 1st.");

    for (const foreign of ["https://evil.example/acme/settings/billing", "http://console.extension.dev/acme/settings/billing", "https://console.extension.dev.evil.example/x"]) {
      expect(allowanceRefusal({ code: "CREDIT_EXHAUSTED", billingUrl: foreign }, "https://console.extension.dev/acme/settings/plan")?.billingUrl).toBe("https://console.extension.dev/acme/settings/plan");
      expect(allowanceRefusal({ code: "monthly_cap", billingUrl: foreign })?.billingUrl).toBe("");
    }
  });
});
