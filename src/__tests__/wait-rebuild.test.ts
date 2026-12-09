// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { handler } from "../tools/wait";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";
import { readyContractPath } from "../lib/session-paths";
import { attachedDevContract, errorContract } from "./fixtures/engine-answers";

import type { AddressInfo } from "node:net";

const EARLIER = "2026-10-05T12:00:00.000Z";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-wait-modes-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function stamp(browser: string, contract: Record<string, unknown>): void {
  const file = readyContractPath(dir, browser);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(contract));
}

function later(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

function millisecondAfter(iso: string): string {
  return new Date(Date.parse(iso) + 1).toISOString();
}

async function debugPortListing(urls: string[]): Promise<{ cdpPort: number; close: () => void }> {
  const server = http.createServer((_req, res) => res.end(JSON.stringify(urls.map((url, id) => ({ id: String(id), type: "page", url, title: url })))));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fs.mkdirSync(path.join(dir, "dist", "chrome"), { recursive: true });
  fs.writeFileSync(path.join(dir, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, side_panel: { default_path: "sidebar/index.html" } }));

  return { cdpPort: (server.address() as AddressInfo).port, close: () => server.close() };
}

describe("1058: a ready contract that cannot be parsed is named by place, never quoted", () => {
  it("times out saying where the contract stops being JSON", async () => {
    const file = readyContractPath(dir, "chrome");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "SECRET_TOKEN=hunter2-first-line\n");

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 300 }));

    expect(result).toMatchObject({ ok: false, status: "timeout", error: { code: "E_WAIT_TIMEOUT" } });
    expect(result.error.message).toContain(`${file} exists but could not be read: not valid JSON at line 1, column 1.`);
    expect(JSON.stringify(result)).not.toMatch(/SECRET|hunter2/);
  });
});

describe("extension_wait for: rebuild", () => {
  it.each(["chrome", "firefox", "safari"])(
    "answers the new compile stamp and the background reconnecting on %s",
    async (browser) => {
      stamp(browser, attachedDevContract(browser, { compiledAt: EARLIER, ts: EARLIER }));
      const waiting = handler({ projectPath: dir, browser, for: "rebuild", timeoutMs: 4000 });

      await new Promise((resolve) => setTimeout(resolve, 300));
      const compiledAt = later(0);
      stamp(browser, attachedDevContract(browser, { compiledAt, ts: compiledAt, runtime: "detached", executorDetachedAt: compiledAt }));
      await new Promise((resolve) => setTimeout(resolve, 300));
      stamp(browser, attachedDevContract(browser, { compiledAt, ts: later(50) }));

      const result = JSON.parse(await waiting);

      expect(result.ok).toBe(true);
      expect(result.status).toBe("rebuilt");
      expect(result.value.compiledAt).toBe(compiledAt);
      expect(result.value.previousCompiledAt).toBe(EARLIER);
      expect(result.value.errors).toEqual([]);
      expect(result.value.reload.outcome).toBe("reattached");
    },
  );

  const reached = /, after this compile, so the change reached the browser\.$/;
  const sidebar = "sidebar page (src/sidebar/SidebarApp.ts)";

  it.each([
    { browser: "chrome", kind: "content", label: "content script content/scripts.js", note: reached },
    { browser: "firefox", kind: "page", label: "options page", note: /, so the build is live for that page: an open copy was refreshed, and a closed one shows the edit on its next open\.$/ },
    { browser: "safari", kind: "safari-resync", label: "Safari app re-sync", note: reached },
    { browser: "chrome", kind: "background", label: "background", note: reached },
    { browser: "chrome", kind: "page", label: sidebar, open: ["https://example.com/"], note: /, but no sidebar page is open, so it shows the edit on its next open \(extension_open with surface: "side-panel"\)\.$/ },
    { browser: "chrome", kind: "page", label: sidebar, open: ["https://example.com/", "chrome-extension://abcdefghijklmnop/sidebar/index.html"], note: reached },
  ])("waits past the compile for the $kind reload the engine stamps on $browser ($label)", async ({ browser, kind, label, note, open }) => {
    const listing = open ? await debugPortListing(open) : null;
    const before = { reloadedAt: EARLIER, reloadKind: "full", reloadLabel: "earlier", ...(listing ? { cdpPort: listing.cdpPort } : {}) };
    stamp(browser, attachedDevContract(browser, { compiledAt: EARLIER, ts: EARLIER, ...before }));
    const waiting = handler({ projectPath: dir, browser, for: "rebuild", timeoutMs: 6000 });

    await new Promise((resolve) => setTimeout(resolve, 300));
    const compiledAt = later(0);
    stamp(browser, attachedDevContract(browser, { compiledAt, ts: compiledAt, ...before }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    const reloadedAt = later(0);
    stamp(browser, attachedDevContract(browser, { ...before, compiledAt, ts: reloadedAt, reloadedAt, reloadKind: kind, reloadLabel: label }));

    const result = JSON.parse(await waiting);
    listing?.close();

    expect(result.status).toBe("rebuilt");
    expect(result.value.compiledAt).toBe(compiledAt);
    expect(result.value.reload).toMatchObject({ outcome: "reloaded", reloadedAt, reloadKind: kind, reloadLabel: label });
    expect(result.value.reload.note).toMatch(note);
    expect(result.hint).not.toMatch(/leaves no stamp/);
  });

  it("never takes a Safari re-sync stamped before this compile for its reload, even past since", async () => {
    const previousCompiledAt = later(-120_000);
    const staleReloadedAt = later(-115_000);
    const stale = { reloadedAt: staleReloadedAt, reloadKind: "safari-resync", reloadLabel: "Safari app re-sync" };
    stamp("safari", attachedDevContract("safari", { compiledAt: previousCompiledAt, ts: staleReloadedAt, ...stale }));
    const waiting = handler({ projectPath: dir, browser: "safari", for: "rebuild", since: previousCompiledAt, timeoutMs: 6000 });

    await new Promise((resolve) => setTimeout(resolve, 300));
    const compiledAt = later(0);
    stamp("safari", attachedDevContract("safari", { compiledAt, ts: compiledAt, ...stale }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    const reloadedAt = later(0);
    stamp("safari", attachedDevContract("safari", { compiledAt, ts: reloadedAt, ...stale, reloadedAt }));

    const result = JSON.parse(await waiting);

    expect(result.status).toBe("rebuilt");
    expect(result.value.compiledAt).toBe(compiledAt);
    expect(result.value.reload).toMatchObject({ outcome: "reloaded", reloadedAt, reloadKind: "safari-resync" });
    expect(result.value.reload.reloadedAt).not.toBe(staleReloadedAt);
    expect(Date.parse(result.value.reload.reloadedAt)).toBeGreaterThan(Date.parse(compiledAt));
    expect(result.value.reload.waitedMs).toBeGreaterThan(0);
  });

  it("keeps waiting on Chromium when the stamp at call time is newer than since but older than the compile", async () => {
    const previousCompiledAt = later(-120_000);
    const staleReloadedAt = later(-115_000);
    const stale = { reloadedAt: staleReloadedAt, reloadKind: "background", reloadLabel: "background" };
    stamp("chrome", attachedDevContract("chrome", { compiledAt: previousCompiledAt, ts: staleReloadedAt, ...stale }));
    const waiting = handler({ projectPath: dir, browser: "chrome", for: "rebuild", since: previousCompiledAt, timeoutMs: 1500 });

    await new Promise((resolve) => setTimeout(resolve, 300));
    const compiledAt = later(0);
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: compiledAt, ...stale }));

    const result = JSON.parse(await waiting);

    expect(result.status).toBe("rebuilt");
    expect(result.value.reload.outcome).toBe("not-stamped");
    expect(result.value.reload.reloadedAt).toBeUndefined();
    expect(result.value.previousCompiledAt).toBe(previousCompiledAt);
    expect(result.value.reload.note).toMatch(/^ready\.json stamped no reload within [^.]+ of this compile\. A popup, options or side panel page shows the edit on its next open; a background or content-script edit is live only once a reload is stamped/);
    expect(result.value.reload.note).not.toMatch(/has not applied/);
  });

  it("does not take the compile write for the background reconnecting when its ts lands a millisecond after compiledAt", async () => {
    stamp("chrome", attachedDevContract("chrome", { compiledAt: EARLIER, ts: EARLIER }));
    const waiting = handler({ projectPath: dir, browser: "chrome", for: "rebuild", timeoutMs: 8000 });

    await new Promise((resolve) => setTimeout(resolve, 300));
    const compiledAt = later(0);
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: millisecondAfter(compiledAt) }));

    const result = JSON.parse(await waiting);

    expect(result.status).toBe("rebuilt");
    expect(result.value.compiledAt).toBe(compiledAt);
    expect(result.value.reload.outcome).toBe("not-stamped");
    expect(result.value.reload.waitedMs).toBeGreaterThanOrEqual(4000);
    expect(result.value.reload.note).toMatch(/a content-script or page reload leaves no stamp, so confirm the change itself with extension_eval and until\.$/);
  }, 15_000);

  it("waits for reloadedAt on a stamping engine even when the compile write's ts passes compiledAt", async () => {
    const before = { reloadedAt: EARLIER, reloadKind: "full", reloadLabel: "earlier" };
    stamp("chrome", attachedDevContract("chrome", { compiledAt: EARLIER, ts: EARLIER, ...before }));
    const waiting = handler({ projectPath: dir, browser: "chrome", for: "rebuild", timeoutMs: 6000 });

    await new Promise((resolve) => setTimeout(resolve, 300));
    const compiledAt = later(0);
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: millisecondAfter(compiledAt), ...before }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    const reloadedAt = later(0);
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: reloadedAt, reloadedAt, reloadKind: "content", reloadLabel: "content script content/scripts.js" }));

    const result = JSON.parse(await waiting);

    expect(result.status).toBe("rebuilt");
    expect(result.value.reload).toMatchObject({ outcome: "reloaded", reloadedAt, reloadKind: "content" });
    expect(result.value.reload.waitedMs).toBeGreaterThanOrEqual(400);
  });

  it("waits for reloadedAt on a stamping engine past the background reconnecting", async () => {
    const before = { reloadedAt: EARLIER, reloadKind: "full", reloadLabel: "earlier" };
    stamp("chrome", attachedDevContract("chrome", { compiledAt: EARLIER, ts: EARLIER, ...before }));
    const waiting = handler({ projectPath: dir, browser: "chrome", for: "rebuild", timeoutMs: 6000 });

    await new Promise((resolve) => setTimeout(resolve, 300));
    const compiledAt = later(0);
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: compiledAt, runtime: "detached", executorDetachedAt: compiledAt, ...before }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: later(0), ...before }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    const reloadedAt = later(0);
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: reloadedAt, reloadedAt, reloadKind: "background", reloadLabel: "background" }));

    const result = JSON.parse(await waiting);

    expect(result.status).toBe("rebuilt");
    expect(result.value.reload).toMatchObject({ outcome: "reloaded", reloadedAt, reloadKind: "background" });
  });

  it("keeps the not-stamped answer for an engine that writes no reloadedAt, naming extension_eval only on a session that can evaluate (ledger 1853)", async () => {
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev", allowEval: false });
    stamp("chrome", attachedDevContract("chrome", { compiledAt: EARLIER, ts: EARLIER }));
    const waiting = handler({ projectPath: dir, browser: "chrome", for: "rebuild", timeoutMs: 6000 });

    await new Promise((resolve) => setTimeout(resolve, 300));
    const compiledAt = later(0);
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: compiledAt }));

    const result = JSON.parse(await waiting);
    removeSession(dir, "chrome", process.pid);
    removeSessionMarker(dir, "chrome", process.pid);

    expect(result.status).toBe("rebuilt");
    expect(result.value.reload.outcome).toBe("not-stamped");
    expect(result.value.reload.note).not.toContain("extension_eval");
    expect(result.value.reload.note).toMatch(/leaves no stamp, so confirm the change itself with a read such as extension_dom_snapshot or extension_logs_read\.$/);
  }, 15_000);

  it("names the browser of a rebuild wait with no session, with no article that depends on the name", async () => {
    const result = JSON.parse(await handler({ projectPath: dir, browser: "edge", for: "rebuild", timeoutMs: 500 }));

    expect(result.error).toMatchObject({ code: "E_NO_SESSION", message: `No ready.json for a session on edge at ${dir}, so there is no compile stamp to wait past.` });
  });

  it("counts a compile that landed before the call when since predates it", async () => {
    const compiledAt = later(-2000);
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: later(-1000) }));

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", for: "rebuild", since: EARLIER, timeoutMs: 2000 }),
    );

    expect(result.status).toBe("rebuilt");
    expect(result.value.compiledAt).toBe(compiledAt);
  });

  it("with no since, answers at once with a compile that landed after the newest source edit but before the call", async () => {
    const source = path.join(dir, "src", "action", "scripts.js");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "export {};\n");
    const editedAt = new Date(Date.now() - 3000);
    fs.utimesSync(source, editedAt, editedAt);
    const compiledAt = later(-2000);
    stamp("firefox", attachedDevContract("firefox", { compiledAt, ts: compiledAt, reloadedAt: EARLIER, reloadKind: "full" }));

    const result = JSON.parse(await handler({ projectPath: dir, browser: "firefox", for: "rebuild", timeoutMs: 8000 }));

    expect(result.status).toBe("rebuilt");
    expect(result.value.compiledAt).toBe(compiledAt);
    expect(result.value).not.toHaveProperty("previousCompiledAt");
    expect(result.value.reload.note).toMatch(/^ready\.json stamped no reload within 5s of this compile\. A popup, options or side panel page shows the edit on its next open;/);
    expect(result.hint).toContain("It landed before this call and after the newest source edit");
    expect(result.value.sourceEditedAt).toBe(editedAt.toISOString());
    expect(result.value.elapsedMs).toBeLessThan(4000);
  });

  it.each([
    { since: true, offset: 3, outcome: "reloaded" },
    { since: false, offset: 3, outcome: "reloaded" },
    { since: true, offset: 0, outcome: "reloaded" },
    { since: false, offset: 0, outcome: "reloaded" },
    { since: true, offset: -1, outcome: "not-stamped" },
    { since: false, offset: -1, outcome: "not-stamped" },
  ])("reads a reload stamped $offset ms from a compile that landed before the call the same with since: $since (ledger 1911)", async ({ since, offset, outcome }) => {
    const source = path.join(dir, "src", "sidebar", "SidebarApp.ts");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "export {};\n");
    fs.utimesSync(source, new Date(Date.now() - 6000), new Date(Date.now() - 6000));
    const listing = await debugPortListing(["chrome-extension://abcdefghijklmnop/sidebar/index.html"]);
    const compiledAt = later(-4800);
    const reloadedAt = new Date(Date.parse(compiledAt) + offset).toISOString();
    stamp("chrome", attachedDevContract("chrome", { compiledAt, ts: reloadedAt, reloadedAt, reloadKind: "page", reloadLabel: sidebar, cdpPort: listing.cdpPort }));

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", for: "rebuild", ...(since ? { since: later(-9000) } : {}), timeoutMs: 6000 }));
    listing.close();

    expect(result.status).toBe("rebuilt");
    expect(result.value.compiledAt).toBe(compiledAt);
    expect(result.value.reload.outcome).toBe(outcome);
    expect(result.value.reload.reloadedAt).toBe(outcome === "reloaded" ? reloadedAt : undefined);
    expect(result.value.reload.waitedMs).toBeLessThan(500);
    if (outcome === "reloaded") expect(result.value.reload.note).toMatch(reached);
  });

  it("with no since, keeps waiting when the newest source edit follows the last compile", async () => {
    const source = path.join(dir, "src", "action", "scripts.js");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "export {};\n");
    stamp("chrome", attachedDevContract("chrome", { compiledAt: later(-5000), ts: later(-5000) }));

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", for: "rebuild", timeoutMs: 1000 }));

    expect(result.status).toBe("timeout");
    expect(Date.parse(result.value.since)).toBeGreaterThan(Date.now() - 5000);
  });

  it("answers the compile errors of a rebuild that failed", async () => {
    stamp("chrome", attachedDevContract("chrome", { compiledAt: EARLIER, ts: EARLIER }));
    const waiting = handler({ projectPath: dir, browser: "chrome", for: "rebuild", timeoutMs: 4000 });

    await new Promise((resolve) => setTimeout(resolve, 300));
    stamp("chrome", errorContract("chrome", "compile_error", { ts: later(0) }));

    const result = JSON.parse(await waiting);

    expect(result.ok).toBe(false);
    expect(result.status).toBe("compile-error");
    expect(result.error.code).toBe("E_COMPILE");
    expect(result.value.errors).toEqual(["Module not found: ./missing"]);
  });

  it("times out naming the stamp it waited past, so the next call can pass it as since", async () => {
    stamp("chrome", attachedDevContract("chrome", { compiledAt: EARLIER, ts: EARLIER }));

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", for: "rebuild", timeoutMs: 1200 }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("timeout");
    expect(result.error.code).toBe("E_WAIT_TIMEOUT");
    expect(result.value.since).toBe(EARLIER);
    expect(result.hint).toContain(`since: "${EARLIER}"`);
  });
});

describe("extension_wait only reads", () => {
  it("refuses until and names extension_eval, so a condition never runs code here", async () => {
    stamp("chrome", attachedDevContract("chrome"));

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", until: { expression: "1" }, timeoutMs: 1000 }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_BAD_REQUEST");
    expect(result.hint).toContain("extension_eval");
  });
});
