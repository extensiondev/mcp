// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ruleCalendarDate, ruleClock, ruleDate, ruleDeadline, ruleDuration, ruleMoment, ruleRelative } from "../lib/time-rule";

/* @invariant
 * THE SAME TABLE AS THE MONOREPO'S RULE. Every row below is copied from
 * packages/ui/src/lib/time.spec.ts ("the one rule for time"), with its zone
 * and its now, so a change to either rule that the other does not take turns
 * one of the two suites red.
 */
const ZONE = "America/Sao_Paulo";
const NOW = new Date("2026-12-01T15:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("the time rule matches the platform's rule for the same input", () => {
  const zoneBefore = process.env.TZ;

  beforeAll(() => {
    process.env.TZ = ZONE;
  });

  afterAll(() => {
    if (zoneBefore === undefined) delete process.env.TZ;
    else process.env.TZ = zoneBefore;
  });

  it.each([
    [59 * SECOND, "Just now"],
    [MINUTE, "1m ago"],
    [59 * MINUTE + 59 * SECOND, "59m ago"],
    [HOUR, "1h ago"],
    [23 * HOUR + 59 * MINUTE, "23h ago"],
    [DAY, "Yesterday"],
    [2 * DAY, "2d ago"],
    [6 * DAY, "6d ago"],
    [7 * DAY, "Nov 24"],
    [400 * DAY, "Oct 27, 2025"],
  ])("writes a moment %i ms back as %s", (back, text) => {
    expect(ruleRelative(ago(back), NOW)).toBe(text);
  });

  it.each([
    [-5 * MINUTE, "in 5m"],
    [-5 * HOUR, "in 5h"],
    [-DAY, "Tomorrow"],
    [-3 * DAY, "in 3d"],
    [-40 * DAY, "Jan 10, 2027"],
  ])("writes a moment ahead (%i ms) as %s", (back, text) => {
    expect(ruleRelative(ago(back), NOW)).toBe(text);
  });

  it("counts days by the viewer's calendar and lowercases words inside a sentence", () => {
    expect(ruleRelative(new Date("2026-11-29T23:30:00-03:00"), NOW)).toBe("2d ago");
    expect(ruleRelative(ago(0), NOW, { sentence: true })).toBe("just now");
    expect(ruleRelative(ago(DAY), NOW, { sentence: true })).toBe("yesterday");
    expect(ruleRelative(ago(5 * HOUR), NOW, { sentence: true })).toBe("5h ago");
  });

  it("prints dates and deadlines in the reader's zone, with the offset for an agent", () => {
    const lateUtc = new Date("2026-12-01T01:30:00.000Z");

    expect(ruleDate(lateUtc, NOW)).toBe("Nov 30");
    expect(ruleDeadline(lateUtc, NOW)).toBe("Nov 30, 10:30 PM GMT-3");
    expect(ruleDate(new Date("2025-03-04T12:05:00.000Z"), NOW)).toBe("Mar 4, 2025");
    expect(ruleDeadline(new Date("2026-12-01T11:45:00.000Z"), NOW)).toBe("Dec 1, 8:45 AM GMT-3");
    expect(ruleMoment(new Date("2026-12-01T11:45:00.000Z"), NOW)).toBe("8:45 AM GMT-3");
    expect(ruleCalendarDate(new Date("2026-11-30T23:30:00.000Z"))).toBe("Nov 30, 2026");
  });

  it.each([
    [0, "Under 1s"],
    [999, "Under 1s"],
    [41_900, "41s"],
    [60_000, "1m"],
    [72_000, "1m 12s"],
    [3_600_000, "1h"],
    [3_875_000, "1h 4m"],
    [183_600_000, "2d 3h"],
    [-1, ""],
    [Number.NaN, ""],
  ])("writes a duration of %d ms as %s", (ms, text) => {
    expect(ruleDuration(ms)).toBe(text);
  });

  it("lowercases under 1s inside a sentence and follows a zone change at once", () => {
    expect(ruleDuration(400, { sentence: true })).toBe("under 1s");

    const at = new Date("2026-12-01T11:45:00.000Z");
    expect(ruleClock(at)).toBe("8:45 AM GMT-3");
    process.env.TZ = "UTC";

    try {
      expect(ruleClock(at)).toBe("11:45 AM UTC");
    } finally {
      process.env.TZ = ZONE;
    }
  });

  it("serves a hosted lane the same rule through the kernel, so its own sentences take time from here too", async () => {
    const kernel: Record<string, unknown> = await import("../kernel");
    const rule: Record<string, unknown> = await import("../lib/time-rule");

    expect(Object.keys(rule).filter((name) => kernel[name] !== rule[name])).toEqual([]);
    expect(Object.keys(rule).length).toBeGreaterThanOrEqual(8);
  });
});
