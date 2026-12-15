import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { reviewBesideSubmission, reviewDayNumber, reviewSentence, reviewStatusOf, reviewWaitDay, storeReviewLine, type ReviewWaitGuidance } from "../lib/review-beside-submission";

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function fetchByFile(files: Record<string, unknown>): typeof fetch {
  return (async (url: string) => {
    for (const [suffix, body] of Object.entries(files)) {
      if (String(url).endsWith(suffix)) return jsonResponse(body);
    }

    return jsonResponse({ message: "not found" }, false, 404);
  }) as unknown as typeof fetch;
}

describe("Apple's version states in the platform's review words", () => {
  it("reads DEVELOPER_REJECTED as withdrawn, whoever removed the version from review, and only Apple's REJECTED as rejected", () => {
    expect(reviewStatusOf("DEVELOPER_REJECTED")).toBe("withdrawn");
    expect(reviewStatusOf("REJECTED")).toBe("rejected");
    expect(reviewStatusOf("METADATA_REJECTED")).toBe("rejected");
    expect(reviewStatusOf("WAITING_FOR_REVIEW")).toBe("pending");
    expect(
      reviewSentence({ status: "withdrawn", version: "0.2.0", buildId: "6d9e10c", storeState: "DEVELOPER_REJECTED", checkedAt: "2026-10-28T18:21:11.000Z", source: "poll" }),
    ).toMatch(/^review withdrawn \(DEVELOPER_REJECTED/);
  });
});

const HEALTH = {
  schemaVersion: 1,
  updatedAt: "2026-10-26T12:00:00.000Z",
  stores: { chrome: { ok: true, message: "Credentials verified.", checkedAt: "2026-10-26T12:00:00.000Z" } },
};

const CHROME_REVIEW = { buildId: "e4b8976", version: "0.1.0", status: "pending", checkedAt: "2026-10-26T12:00:31.000Z" };

const STATUS = {
  schemaVersion: 3,
  kind: "stores_status",
  updatedAt: "2026-10-26T12:00:31.000Z",
  lastPoll: { timestamp: "2026-10-26T12:00:31.000Z", perStore: {}, updates: [] },
  reviews: { chrome: CHROME_REVIEW },
};

const NEWER = {
  id: "22224c04",
  store: "chrome",
  channel: "stable",
  storeSubmissionId: "cws:x:6d9e10c:0.2.0",
  version: "0.2.0",
  status: "submitted",
  submittedAt: "2026-10-26T14:48:00.000Z",
  buildId: "6d9e10c",
};

describe("extension_release_read never shows the previous draft's review row beside a newer submission", () => {
  let tmp: string;
  let prevXdg: string | undefined;
  let prevFetch: typeof fetch;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-store-status-beside-"));
    prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = tmp;
    prevFetch = global.fetch;
  });

  afterEach(() => {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;

    global.fetch = prevFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("keeps a row for the same build and reads the store's words into the poller's", () => {
    const review = { buildId: "0c7471e", status: "pending", checkedAt: "2026-07-22T18:00:00.000Z" };

    expect(reviewBesideSubmission(review, { buildSha: "0c7471e9f" })).toBe(review);
    expect(reviewBesideSubmission(review, undefined)).toBe(review);
    expect(reviewBesideSubmission(undefined, { buildSha: "6d9e10c" })).toBeUndefined();
    expect(reviewBesideSubmission(review, { buildSha: "6d9e10c", storeReview: { state: "PUBLISHED" } })).toMatchObject({ status: "approved", storeState: "PUBLISHED" });
    expect(reviewBesideSubmission(review, { buildSha: "6d9e10c", storeReview: { state: "REJECTED" } })).toMatchObject({ status: "rejected" });
    expect(reviewBesideSubmission(review, { buildSha: "6d9e10c", storeReview: { state: "NO_ACTIVE_SUBMISSION", liveState: "PUBLISHED" } })).toMatchObject({ status: "draft", liveState: "PUBLISHED" });
    expect(reviewBesideSubmission(review, { buildSha: "6d9e10c", storeReview: { state: "INPROGRESS" } })).toMatchObject({ status: "pending", storeState: "INPROGRESS" });
    expect(reviewSentence(review)).toBe("review pending (checked 2026-07-22T18:00:00.000Z)");
  });

  it("lets the same build's own newer store answer win over the poller's row, and keeps the row when it is newer", () => {
    const row = { buildId: "6d9e10c", status: "pending", checkedAt: "2026-10-27T16:51:00.000Z" };
    const withdrawn = { state: "NO_ACTIVE_SUBMISSION", checkedAt: "2026-10-27T17:10:00.000Z", liveState: "PUBLISHED" };

    expect(reviewBesideSubmission(row, { buildSha: "6d9e10c", status: "submitted", storeReview: withdrawn })).toMatchObject({
      status: "draft",
      storeState: "NO_ACTIVE_SUBMISSION",
    });

    expect(reviewBesideSubmission(row, { buildSha: "6d9e10c", status: "submitted", storeReview: { ...withdrawn, checkedAt: "2026-10-27T16:00:00.000Z" } })).toBe(row);
    expect(reviewBesideSubmission(row, { buildSha: "6d9e10c", status: "rejected" })).toMatchObject({ status: "rejected", buildId: "6d9e10c" });
    expect(reviewBesideSubmission(row, { buildSha: "6d9e10c", status: "approved" })).toMatchObject({ status: "approved" });
  });
});

describe("a Firefox review line is keyed on the version AMO holds, never on the build", () => {
  const ROW = { status: "pending", version: "0.2.0", buildId: "069d4b8", checkedAt: "2026-10-29T12:00:00.000Z" };
  const SIGNED = {
    version: "0.2.0",
    storeVersion: { packaged: "0.2.0.8" },
    buildSha: "069d4b8",
    status: "submitted",
    storeReview: { state: "UNREVIEWED", checkedAt: "2026-10-29T11:00:00.000Z", source: "poll" },
  };

  it("answers the submission's own AMO state for its stamped version when the poll's row names the manifest version of the same build", () => {
    expect(reviewBesideSubmission(ROW, SIGNED, "firefox")).toEqual({
      status: "pending",
      version: "0.2.0.8",
      buildId: "069d4b8",
      checkedAt: "2026-10-29T11:00:00.000Z",
      storeState: "UNREVIEWED",
      source: "poll",
    });
  });

  it("marks the row stale with the version it names while AMO's state for the stamped version is unread", () => {
    const { storeReview: _unread, ...unread } = SIGNED;

    expect(reviewBesideSubmission(ROW, unread, "firefox")).toMatchObject({
      stale: true,
      staleReason: "this review line names version 0.2.0 of build 069d4b8; the state Firefox Add-ons holds for 0.2.0.8 has not been read yet",
    });
  });

  it("keeps the poll's row when it names the stamped version the submission sent", () => {
    const row = { ...ROW, version: "0.2.0.8", checkedAt: "2026-10-29T13:00:00.000Z" };

    expect(reviewBesideSubmission(row, SIGNED, "firefox")).toEqual(row);
  });
});

describe("an upload that entered no review never rewrites the store's review line", () => {
  const PUBLISHED = {
    buildSha: "e679664",
    version: "0.2.0",
    storeVersion: { packaged: "0.2.0.7" },
    status: "published",
    submittedAt: "2026-10-27T10:00:00.000Z",
    storeReview: { state: "PUBLISHED", checkedAt: "2026-10-29T18:00:00.000Z", source: "poll", liveState: "PUBLISHED" },
  };
  const DRAFT = { buildSha: "e679664", version: "0.2.0", status: "draft", submittedAt: "2026-10-29T19:27:00.000Z" };
  const OLDER_ROW = { status: "pending", version: "0.2.0", buildId: "6d9e10c", checkedAt: "2026-10-29T19:04:27.000Z" };

  it("keeps Chrome's line on the published version after a draft upload, never pending for an older build", () => {
    expect(storeReviewLine({ store: "chrome", row: OLDER_ROW, latest: DRAFT, earlier: [PUBLISHED] })).toEqual({
      status: "approved",
      version: "0.2.0.7",
      buildId: "e679664",
      checkedAt: "2026-10-29T18:00:00.000Z",
      storeState: "PUBLISHED",
      liveState: "PUBLISHED",
      source: "poll",
    });
  });

  it("keeps Safari's line on the withdrawal Apple answered after a TestFlight upload", () => {
    const withdrawn = {
      buildSha: "6d9e10c",
      version: "0.2.0",
      status: "draft",
      storeReview: { state: "DEVELOPER_REJECTED", checkedAt: "2026-10-28T22:03:00.000Z", source: "poll" },
    };
    const stale = { status: "pending", version: "0.2.0", buildId: "e679664", checkedAt: "2026-10-28T11:27:27.000Z" };

    expect(storeReviewLine({ store: "safari", row: stale, latest: { ...DRAFT, status: "draft" }, earlier: [withdrawn] })).toMatchObject({
      status: "withdrawn",
      storeState: "DEVELOPER_REJECTED",
      source: "poll",
      checkedAt: "2026-10-28T22:03:00.000Z",
    });
  });

  it("answers the line of the version the store still serves, never a retired version the poll checked later", () => {
    const retired = {
      buildSha: "e4b8976",
      version: "0.2.0",
      storeVersion: { packaged: "0.2.0.6" },
      status: "superseded",
      submittedAt: "2026-10-27T08:00:00.000Z",
      storeReview: { state: "PUBLISHED", checkedAt: "2026-10-30T16:00:00.000Z", source: "poll" },
    };

    expect(storeReviewLine({ store: "edge", row: OLDER_ROW, latest: DRAFT, earlier: [retired, PUBLISHED] })).toMatchObject({
      status: "approved",
      version: "0.2.0.7",
      buildId: "e679664",
      checkedAt: "2026-10-29T18:00:00.000Z",
    });
  });

  it("answers no line, never pending, when nothing the store answered is on record", () => {
    expect(storeReviewLine({ store: "safari", row: OLDER_ROW, latest: DRAFT, earlier: [] })).toBeUndefined();
    expect(storeReviewLine({ store: "chrome", row: OLDER_ROW, latest: undefined, earlier: [] })).toBeUndefined();
  });
});

describe("reviewWaitDay says the console's day line, word for word", () => {
  const edge: ReviewWaitGuidance = { store: "edge", published: { maxDays: 7, sourceUrl: "https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension", readOn: "2026-12-14", dayUnit: "business" }, measured: { shown: false, sampleSize: 0 } };
  const chrome: ReviewWaitGuidance = { store: "chrome", published: { maxDays: null, sourceUrl: "https://developer.chrome.com/docs/webstore/review-process", readOn: "2026-12-14", dayUnit: "calendar" }, measured: { shown: false, sampleSize: 3 } };
  const at = (iso: string) => new Date(iso);

  it("counts Edge in business days across a weekend and Chrome in calendar days with no typical time", () => {
    expect(reviewWaitDay(edge, at("2026-12-10T09:00:00Z"), at("2026-12-14T12:00:00Z"))).toEqual({ day: 3, typicalDays: 7, dayUnit: "business", basis: "published", overdue: false, text: "Day 3 of a typical 7 business days (learn.microsoft.com, read 2026-12-14)" });
    expect(reviewWaitDay(edge, at("2026-12-07T09:00:00Z"), at("2026-12-15T12:00:00Z")).text).toBe("Day 7 of a typical 7 business days (learn.microsoft.com, read 2026-12-14)");
    expect(reviewWaitDay(chrome, at("2026-12-12T22:00:00Z"), at("2026-12-14T01:00:00Z")).text).toBe("Day 3. Chrome Web Store publishes no typical review time (developer.chrome.com, read 2026-12-14)");
    expect(reviewDayNumber(at("2026-12-12T10:00:00Z"), at("2026-12-13T10:00:00Z"), "business")).toBe(1);
  });
});
