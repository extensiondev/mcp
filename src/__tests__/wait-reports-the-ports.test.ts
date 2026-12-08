import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { handler as wait, schema } from "../tools/wait";
import { CDPClient } from "../lib/cdp";
import { readyContractPath } from "../lib/session-paths";
import { attachedDevContract, readyContract } from "./fixtures/engine-answers";

const dirs: string[] = [];

function project(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-wait-ports-"));
  dirs.push(dir);

  return dir;
}

function contract(dir: string, browser: string, body: Record<string, unknown>): void {
  const file = readyContractPath(dir, browser);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...body, pid: process.pid, distPath: path.join(dir, "dist", browser) }));
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("extension_wait names every port the session bound, so 'tell me the ports' is answered by the tool", () => {
  it("carries the dev server port, the control port and the browser's CDP port out of the contract", async () => {
    const targets = vi.spyOn(CDPClient, "discoverTargets").mockRejectedValue(new TypeError("fetch failed"));
    const dir = project();
    contract(dir, "chrome", attachedDevContract("chrome", { port: 8080, controlPort: 52246, cdpPort: 9333 }));

    const out = JSON.parse(await wait({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }));

    expect(out.status).toBe("ready");
    expect(out.value).toMatchObject({ port: 8080, controlPort: 52246, cdpPort: 9333 });
    expect(out.value.debugPortNote).toBeUndefined();

    targets.mockRestore();
  }, 10_000);

  it("1725: answers a Chromium dev session with no cdpPort as not ready, naming the engine's CDP fault and the relaunch", async () => {
    const dir = project();
    contract(dir, "chrome", attachedDevContract("chrome", {
      cdpPort: undefined,
      cdpFaultCode: "W_CDP_TIMEOUT",
      cdpFaultMessage: "CDP command timed out (12000ms): Target.setDiscoverTargets",
      executorAttachedAt: new Date().toISOString(),
    }));

    const started = Date.now();
    const out = JSON.parse(await wait({ projectPath: dir, browser: "chrome", timeoutMs: 20_000 }));

    expect(Date.now() - started).toBeLessThan(4_500);
    expect(out.ok).toBe(false);
    expect(out.status).toBe("no-debug-port");
    expect(out.error).toMatchObject({ code: "E_CDP", retry: "no" });
    expect(out.error.message).toMatch(/W_CDP_TIMEOUT: CDP command timed out \(12000ms\): Target\.setDiscoverTargets/);
    expect(out.value).toMatchObject({ browserAttached: true, cdpPort: null, cdpFaultCode: "W_CDP_TIMEOUT" });
    expect(out.value.debugPortNote).toMatch(/opened no browser debug port: the engine's debugger connection/);
    expect(out.value.nextStep).toEqual({ tool: "extension_dev", args: { projectPath: dir, browser: "chrome", replace: true } });
    expect(out.hint).toMatch(/replace: true/);
    expect(out.hint).not.toMatch(/give it a moment|no extension_wait is needed/);
  }, 30_000);

  it("1725: gives a Chromium dev session that names no cdpPort and no fault a short grace, then answers not ready", async () => {
    const dir = project();
    contract(dir, "chrome", attachedDevContract("chrome", { cdpPort: undefined }));

    const out = JSON.parse(await wait({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }));

    expect(out.status).toBe("no-debug-port");
    expect(out.error.message).toMatch(/names no cdpPort because the engine stamped none and named no reason/);
    expect(out.value.debugPortNote).toMatch(/no browser debug port/i);
  }, 10_000);

  it("978: carries no Chromium or Gecko debug port note and no CDP target note on a ready Safari session", async () => {
    const dir = project();
    contract(dir, "safari", attachedDevContract("safari", { cdpPort: undefined, webdriverPort: 4444, webdriverSessionId: "S-1" }));

    const out = JSON.parse(await wait({ projectPath: dir, browser: "safari", timeoutMs: 1500 }));

    expect(out.status).toBe("ready");
    expect(out.value.debugPortNote).toBeUndefined();
    expect(out.value.guestLoadNote).toBeUndefined();
    expect(out.value).not.toHaveProperty("guestLoaded");
    expect(JSON.stringify(out)).not.toMatch(/\bCDP\b|\bRDP\b|Chromium|[Gg]ecko|Firefox/);
  }, 10_000);

  it("reports a gecko session's RDP port as its debug port", async () => {
    const dir = project();
    contract(dir, "firefox", attachedDevContract("firefox", { cdpPort: undefined, rdpPort: 6000 }));

    const out = JSON.parse(await wait({ projectPath: dir, browser: "firefox", timeoutMs: 1500 }));

    expect(out.status).toBe("ready");
    expect(out.value).toMatchObject({ cdpPort: null, rdpPort: 6000, guestLoaded: null });
    expect(out.value.guestLoadNote).toEqual(expect.any(String));
    expect(out.value.debugPortNote).toBeUndefined();
  }, 10_000);

  it("names the engine's rdpPortError when Firefox never opened its debug port", async () => {
    const dir = project();
    contract(dir, "firefox", attachedDevContract("firefox", { cdpPort: undefined, rdpPortError: "Firefox did not open its remote debugging port 6000 within 30000ms" }));

    const out = JSON.parse(await wait({ projectPath: dir, browser: "firefox", timeoutMs: 1500 }));

    expect(out.status).toBe("ready");
    expect(out.value.rdpPort).toBeUndefined();
    expect(out.value.debugPortNote).toMatch(/the engine says Firefox did not open its remote debugging port 6000 within 30000ms\./);
    expect(out.value.debugPortNote).not.toMatch(/extension_wait reads it again/);
  }, 10_000);

  it("answers a gecko contract with neither rdpPort nor rdpPortError at once, naming the older engine and the 4.1.39 floor", async () => {
    const dir = project();
    contract(dir, "firefox", attachedDevContract("firefox", { cdpPort: undefined }));

    const started = Date.now();
    const out = JSON.parse(await wait({ projectPath: dir, browser: "firefox", timeoutMs: 1500 }));

    expect(Date.now() - started).toBeLessThan(2_000);
    expect(out.status).toBe("ready");
    expect(out.value.debugPortNote).toMatch(/Remote Debugging Protocol/);
    expect(out.value.debugPortNote).toMatch(/older engine \(Extension\.js 4\.1\.32\)/);
    expect(out.value.debugPortNote).toMatch(/4\.1\.39 or later/);
    expect(out.value.debugPortNote).not.toMatch(/opened no browser debug port/i);
  }, 10_000);

  it("says a production start session on an engine older than 4.1.34 opened no debug port, naming the floor", async () => {
    const dir = project();
    contract(dir, "chrome", readyContract("start", "chrome", { toolchainVersion: "4.1.33", compiledAt: new Date().toISOString() }));

    const out = JSON.parse(await wait({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }));

    expect(out.status).toBe("build-ready");
    expect(out.value.cdpPort).toBeNull();
    expect(out.value.debugPortNote).toBe("This start session opened no browser debug port: Extension.js 4.1.33 runs a production launch without CDP or RDP (4.1.34 is the first that opens one), so there is no port to connect a debugger or a target list to.");
  }, 10_000);

  it("says a production start session on 4.1.34 or later names no debug port yet, not that it opened none", async () => {
    const dir = project();
    contract(dir, "chrome", readyContract("start", "chrome", { toolchainVersion: "4.1.36", compiledAt: new Date().toISOString() }));

    const out = JSON.parse(await wait({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }));

    expect(out.status).toBe("build-ready");
    expect(out.value.cdpPort).toBeNull();
    expect(out.value.debugPortNote).toMatch(/names no browser debug port yet/i);
    expect(out.value.debugPortNote).not.toMatch(/opened no browser debug port/i);
  }, 10_000);

  it("tells the agent in the description which ports the answer carries", () => {
    expect(schema.description).toMatch(/cdpPort/);
    expect(schema.description).toMatch(/controlPort/);
  });
});
