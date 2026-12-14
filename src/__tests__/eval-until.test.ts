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

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actVerbAnswer, evalFrame, evalRefusal } from "./fixtures/engine-answers";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

const engine = vi.hoisted(() => ({
  answers: [] as string[],
  calls: [] as string[][],
  timeouts: [] as Array<number | undefined>,
  hangsUntilTimeout: false,
}));

vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[], _projectPath: string, timeoutMs?: number) => {
      engine.calls.push(cli);
      engine.timeouts.push(timeoutMs);

      if (engine.hangsUntilTimeout) {
        await new Promise((resolve) => setTimeout(resolve, timeoutMs ?? 30_000));
      }

      return engine.answers.length > 1 ? (engine.answers.shift() as string) : engine.answers[0];
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => null };
});

const { handler } = await import("../tools/eval");
const { registerSession, removeSession, removeSessionMarker } = await import("../lib/process-manager");
const { createServer } = await import("../index");
const { withSessionContext } = await import("../lib/act");

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-eval-until-"));
  engine.answers = [];
  engine.calls = [];
  engine.timeouts = [];
  engine.hangsUntilTimeout = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("eval-until tests never reach the network");
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

function project(browser: string, manifest: Record<string, unknown>): void {
  const dist = path.join(dir, "dist", browser);
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(manifest));
}

const answer = (value: unknown) => actVerbAnswer(evalFrame(value), "extension_eval");

describe("extension_eval until", () => {
  it("repeats the eval until it is truthy and answers that value", async () => {
    project("firefox", { manifest_version: 3, name: "F", background: { scripts: ["bg.js"] } });
    engine.answers = [answer(false), answer(0), answer({ masks: 3 })];

    const result = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "firefox",
        context: "background",
        expression: "globalThis.masks && { masks: 3 }",
        until: { timeoutMs: 5000, intervalMs: 100 },
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.command).toBe("extension_eval");
    expect(result.status).toBe("condition-met");
    expect(result.value.result).toEqual({ masks: 3 });
    expect(result.value.polls).toBe(3);
    expect(engine.calls).toHaveLength(3);
    expect(engine.calls[0]).toEqual(expect.arrayContaining(["eval", "--context", "background", "globalThis.masks && { masks: 3 }"]));
  });

  it("answers the last value when the budget runs out", async () => {
    project("firefox", { manifest_version: 3, name: "F", background: { scripts: ["bg.js"] } });
    engine.answers = [answer(null)];

    const result = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "firefox",
        context: "background",
        expression: "globalThis.ready",
        until: { timeoutMs: 1200, intervalMs: 200 },
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("timeout");
    expect(result.error.code).toBe("E_WAIT_TIMEOUT");
    expect(result.value.lastResult).toBeNull();
    expect(result.value.polls).toBeGreaterThan(1);
  });

  it("keeps the whole wait inside timeoutMs when every poll blocks in the engine until its own timeout", async () => {
    project("firefox", { manifest_version: 3, name: "F", background: { scripts: ["bg.js"] } });
    engine.answers = [answer(null)];
    engine.hangsUntilTimeout = true;
    const started = Date.now();

    const result = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "firefox",
        context: "background",
        expression: "new Promise(() => {})",
        until: { timeoutMs: 1000, intervalMs: 100 },
      }),
    );
    const elapsed = Date.now() - started;

    expect(result.ok).toBe(false);
    expect(result.status).toBe("timeout");
    expect(elapsed).toBeLessThan(2500);
    expect(engine.timeouts.every((timeout) => typeof timeout === "number" && timeout <= 1000)).toBe(true);
  }, 10_000);

  it("keeps a caller's smaller timeout for each poll", async () => {
    project("firefox", { manifest_version: 3, name: "F", background: { scripts: ["bg.js"] } });
    engine.answers = [answer(null), answer(true)];

    const result = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "firefox",
        context: "background",
        expression: "globalThis.ready",
        timeout: 400,
        until: { timeoutMs: 5000, intervalMs: 100 },
      }),
    );

    expect(result.status).toBe("condition-met");
    expect(engine.timeouts).toEqual([400, 400]);
  });

  it("stops at a refusal that polling cannot change", async () => {
    project("chrome", { manifest_version: 3, name: "C", background: { service_worker: "sw.js" } });

    const result = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "chrome",
        context: "background",
        expression: "1",
        until: { timeoutMs: 3000, intervalMs: 100 },
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("no-session");
    expect(result.error.code).toBe("E_NO_SESSION");
    expect(result.value.polls).toBe(1);
    expect(result.hint).toMatch(/polling cannot change/);

    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "start", allowEval: false });

    try {
      const disabled = JSON.parse(
        await handler({
          projectPath: dir,
          browser: "chrome",
          context: "background",
          expression: "1",
          until: { timeoutMs: 3000, intervalMs: 100 },
        }),
      );

      expect(disabled.status).toBe("eval-disabled");
      expect(disabled.value.polls).toBe(1);
    } finally {
      removeSession(dir, "chrome", process.pid);
      removeSessionMarker(dir, "chrome", process.pid);
    }
  });
});

describe("extension_eval until with no session", () => {
  const noSession = (): string =>
    actVerbAnswer(
      evalRefusal({
        code: "E_SESSION_NOT_FOUND",
        name: "CliError",
        engine: "firefox",
        message: "No active control channel found for firefox. Run `extension dev --allow-eval` first.",
      }),
      "extension_eval",
    );

  it("answers the no-session refusal on the first poll instead of polling the budget out", async () => {
    project("firefox", { manifest_version: 3, name: "F", background: { scripts: ["bg.js"] } });
    engine.answers = [noSession()];
    const started = Date.now();

    const result = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "firefox",
        context: "background",
        expression: "globalThis.ready",
        until: { timeoutMs: 3000, intervalMs: 100 },
      }),
    );

    expect(Date.now() - started).toBeLessThan(1500);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("not-found");
    expect(result.error.code).toBe("E_SESSION_NOT_FOUND");
    expect(result.value.polls).toBe(1);
    expect(engine.calls).toHaveLength(1);
    expect(result.hint).toMatch(/polling cannot change/);
  });

  it("keeps polling while a session this server started has not opened its control channel yet", async () => {
    project("firefox", { manifest_version: 3, name: "F", background: { scripts: ["bg.js"] } });
    registerSession({ pid: process.pid, browser: "firefox", projectPath: dir, command: "dev", allowControl: true });
    engine.answers = [noSession(), noSession(), answer(true)];

    try {
      const result = JSON.parse(
        await handler({
          projectPath: dir,
          browser: "firefox",
          context: "background",
          expression: "globalThis.ready",
          until: { timeoutMs: 5000, intervalMs: 100 },
        }),
      );

      expect(result.status).toBe("condition-met");
      expect(result.value.polls).toBe(3);
    } finally {
      removeSession(dir, "firefox", process.pid);
      removeSessionMarker(dir, "firefox", process.pid);
    }
  });
});

describe("1984: extension_eval until on a refusal no retry changes", () => {
  const executorAbsent = (message: string): string => {
    const said = withSessionContext(message, dir, "extension_eval", "E_CONTROL_UNAVAILABLE", "firefox");
    const frame = evalRefusal({ code: "E_CONTROL_UNAVAILABLE", name: "Unavailable", engine: "firefox", message: said.message });

    return actVerbAnswer(said.hint ? { ...frame, hint: said.hint } : frame, "extension_eval");
  };

  const noBackground = () =>
    executorAbsent(
      "no executor connected: the build this session loaded has no background this browser runs, so nothing in it dials the control channel and no retry changes that. Declare background.service_worker (Chromium) or background.scripts (Firefox) in the manifest, build again and restart extension start",
    );
  const neverConnected = () =>
    executorAbsent("no executor connected: no extension background page has connected since this dev session started; retry in a few seconds");
  const popupAndContentScript = { manifest_version: 3, name: "F", action: { default_popup: "popup.html" }, content_scripts: [{ matches: ["<all_urls>"], js: ["content.js"] }] };

  it("answers the no-background refusal on the first poll and names what works on a Firefox start session", async () => {
    project("firefox", popupAndContentScript);
    engine.answers = [noBackground()];

    const result = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "firefox",
        context: "page",
        url: "https://www.youtube.com/",
        expression: "1",
        until: { timeoutMs: 3000, intervalMs: 100 },
      }),
    );

    expect(engine.calls).toHaveLength(1);
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_CONTROL_UNAVAILABLE");
    expect(result.error.retry).toBe("no");
    expect(result.value.polls).toBe(1);
    expect(result.hint).toMatch(/^The wait ended on poll 1: this refusal says no retry changes it/);
    expect(result.hint).toContain("extension_assert and extension_screenshot work over the debug port");
    expect(result.hint).toContain('extension_dev with browser: "firefox" and replace: true');
  });

  it("keeps polling an executor that has not connected yet", async () => {
    project("firefox", { manifest_version: 3, name: "F", background: { scripts: ["bg.js"] } });
    engine.answers = [neverConnected(), answer(true)];

    const result = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "firefox",
        context: "background",
        expression: "globalThis.ready",
        until: { timeoutMs: 5000, intervalMs: 100 },
      }),
    );

    expect(result.status).toBe("condition-met");
    expect(result.value.polls).toBe(2);
  });
});

describe("extension_wait stays read-only now that the condition wait lives in extension_eval", () => {
  it("lists extension_wait read-only and without until, and extension_eval with until", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createServer({ features: ["local", "extras"], noShip: false }).connect(serverTransport);
    const client = new Client({ name: "eval-until-probe", version: "0.0.0" });
    await client.connect(clientTransport);

    const listed = (await client.listTools()).tools;
    const wait = listed.find((t) => t.name === "extension_wait");
    const evalTool = listed.find((t) => t.name === "extension_eval");

    expect(wait?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expect(Object.keys(wait?.inputSchema.properties ?? {})).not.toContain("until");
    expect(Object.keys(evalTool?.inputSchema.properties ?? {})).toContain("until");
  });
});
