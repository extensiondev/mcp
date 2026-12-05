// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeCredentials } from "../lib/credentials";
import { handUploadHow, handUploadOf, handUploadSentence, withHandUploadRows } from "../lib/hand-upload";
import { namesRegistryOrToken } from "../lib/package-address";
import { itemLinkUrls, linkItemSentences } from "../lib/store-connection";

type Row = Record<string, unknown>;

const PROD = "https://www.extension.dev";
const PROJECT_ID = "prj_307";
const SHA = "82c26be";
const REF = { workspace: "acme", project: "widget" };
const JWT = `eyJ${"a".repeat(220)}.sig`;
const REGISTRY = (browser: string) => `https://registry.extension.land/acme/widget/builds/${SHA}/${browser}.zip?t=${JWT}`;
const ADDRESS = (browser: string) => `https://acme.extension.dev/widget/builds/${SHA}/${browser}.zip`;
const SENTENCE = (browser: string) =>
  `Download ${browser}.zip of build ${SHA} at ${ADDRESS(browser)}, or let me save it with extension_builds_download (action: "download", buildId: "${SHA}", browser: "${browser}"); upload it once as the item's first package.`;
const VERSION_NOTE = "Every later platform upload carries the store version <manifest version>.<n>, numbered by the platform";

function requirement(id: string, how: string): Row {
  return { id, label: id, required: true, format: "the store's own record", status: "missing", satisfiedBy: "console-only", how };
}

function report(store: string, rows: Row[], extra: Row = {}): Row {
  return {
    store,
    summary: { pass: 9, warn: 0, fail: 0, canSubmit: true },
    checks: [{ id: `${store}.package`, label: "Package", status: "pass", severity: "blocking", message: `The ${store} package of build ${SHA} is in order.` }],
    connection: { kind: "api-key", connectedAs: "cezar@example.com", healthy: true, itemId: "x", itemLinked: true },
    requirements: { store, missingRequired: rows.length, missingOptional: 0, items: rows },
    ...extra,
  };
}

describe("the hand-upload sentence is one helper for every store that takes a first package by hand", () => {
  it("names the browser package, the build and the subdomain address, then the download call, for chrome and edge alike", () => {
    const scope = { ref: REF, sha: SHA, api: PROD };

    expect(handUploadSentence(handUploadOf({ ...scope, browser: "chrome" }))).toBe(SENTENCE("chrome"));
    expect(handUploadSentence(handUploadOf({ ...scope, browser: "edge" }, REGISTRY("edge")))).toBe(SENTENCE("edge"));
    expect(handUploadSentence(handUploadOf({ ref: REF, api: PROD, browser: "edge" }))).toBe(
      'Download edge.zip of a completed build from its extension.dev build page, or let me save it with extension_builds_download (action: "download", buildId, browser: "edge"); upload it once as the item\'s first package.',
    );
  });

  it("keeps what each store needs beyond the sentence and names the platform's later versions in both", () => {
    const chrome = handUploadHow("chrome.item", handUploadOf({ ref: REF, sha: SHA, api: PROD, browser: "chrome" }));
    const edge = handUploadHow("edge.product", handUploadOf({ ref: REF, sha: SHA, api: PROD, browser: "edge" }), "0.1.0.1");

    expect(chrome).toContain(SENTENCE("chrome"));
    expect(chrome).toContain(`${VERSION_NOTE}.`);
    expect(chrome).toContain("paste the item's dashboard address");
    expect(edge).toContain(SENTENCE("edge"));
    expect(edge).toContain(`${VERSION_NOTE}; the next one is 0.1.0.1.`);
    expect(edge).toContain("Product ID");
    expect(handUploadHow("firefox.add_on_id", handUploadOf({ ref: REF, sha: SHA, api: PROD, browser: "firefox" }))).toBe("");
  });
});

describe("a first package is never a build older than the checked out source (ledger 1549)", () => {
  const HEAD = "b765693";
  const STALE = "a7fe956";
  const scope = { ref: REF, sha: STALE, api: PROD, head: `${HEAD}0123456789abcdef0123456789abcdef`.slice(0, 40) };
  const lead = `Build your current source first: build ${STALE} is older than your source, and HEAD ${HEAD} has no platform build yet; build it with extension_builds_act (action: "rebuild")`;

  it("leads the chrome and edge rows with building HEAD and names HEAD's build as the first package", () => {
    const rows = withHandUploadRows([requirement("chrome.item", "x"), requirement("edge.product", "x")] as never, scope);

    for (const row of rows) {
      const browser = row.id === "chrome.item" ? "chrome" : "edge";
      expect(row.how.startsWith(lead)).toBe(true);
      expect(row.how).toContain("extension_project_create with this projectPath");
      expect(row.how).toContain(`Then download ${browser}.zip of build ${HEAD} from its extension.dev build page once it completes`);
      expect(row.how).toContain(`buildId: "${HEAD}"`);
      expect(row.how).not.toContain(`of build ${STALE}`);
      expect(row.how).not.toContain(ADDRESS(browser).replace(SHA, STALE));
    }
  });

  it("leads the link-item sentence the preflight says to the owner with the same step", () => {
    const say = linkItemSentences(itemLinkUrls([], `${PROD}/settings`, { ...scope, browser: "chrome", headRoute: "re-seed it with extension_project_create (projectPath)" }));

    expect(say.startsWith(`Build your current source first: build ${STALE} is older than your source, and HEAD ${HEAD} has no platform build yet; re-seed it with extension_project_create (projectPath). Then one step is yours, once: create the item`)).toBe(true);
    expect(say).toContain(`download chrome.zip of build ${HEAD}`);
    expect(say).not.toContain(`chrome.zip of build ${STALE}`);
  });

  it("keeps today's words when HEAD is the build the checks read", () => {
    const same = { ref: REF, sha: SHA, api: PROD, head: SHA, browser: "chrome" };

    expect(handUploadHow("chrome.item", handUploadOf(same))).toContain(SENTENCE("chrome"));
    expect(linkItemSentences(itemLinkUrls([], `${PROD}/settings`, same)).startsWith("One step is yours, once: create the item")).toBe(true);
  });
});
