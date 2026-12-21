import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { writeEvalToken } from "./fixtures/ready-contract";
import { actVerbAnswer, evalRefusal } from "./fixtures/engine-answers";
import { unpackedExtensionId } from "../lib/extension-identity";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

const cliCalls: string[][] = [];
let relayReply: () => string = () =>
  envelope({ ok: true, command: "extension_eval", status: "ok", value: "relay" });
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      cliCalls.push(cli);

      return relayReply();
    },
  };
});

let cdpPort: { port: number; source: "contract" } | null = { port: 9222, source: "contract" };
vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => cdpPort };
});

type Target = { id: string; type: string; url: string; title: string };
let cdpTargets: Target[] = [];
const evaluations: Array<{ params: Record<string, unknown>; sessionId?: string }> = [];
let lastEvaluateTimeout: number | null = null;
let evaluateRejects: string | null = null;
const awaited: Array<Record<string, unknown>> = [];
const otherCommands: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }> = [];
let evaluateResponse: (params: Record<string, unknown>) => Record<string, unknown> = () => ({
  result: { type: "number", value: 7 },
});
vi.mock("../lib/cdp", () => {
  class CDPClient {
    static async discoverTargets() {
      return cdpTargets;
    }
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:9222/devtools/browser/x";
    }
    async connect() {}
    async attachToTarget(targetId: string) {
      return `session-${targetId}`;
    }
    async sendCommand(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs?: number) {
      if (method === "Runtime.evaluate") lastEvaluateTimeout = timeoutMs ?? null;
      if (method === "Runtime.evaluate" && evaluateRejects) throw new Error(evaluateRejects);

      if (method === "Runtime.evaluate") {
        evaluations.push({ params, sessionId });

        return evaluateResponse(params);
      }

      if (method === "Runtime.awaitPromise") {
        awaited.push(params);

        return { result: { type: "number", value: 42 } };
      }

      otherCommands.push({ method, params, sessionId });

      if (method === "ServiceWorker.startWorker") {
        const scope = String(params.scopeURL ?? "");
        cdpTargets = [...cdpTargets, { id: "sw-woken", type: "service_worker", url: `${scope}background.js`, title: "" }];
      }

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const evalTool = await import("../tools/eval");

const dirs: string[] = [];

function project(manifest: Record<string, unknown>): { dir: string; id: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-eval-bg-web-"));
  dirs.push(dir);
  const distPath = path.join(dir, "dist", "chrome");
  fs.mkdirSync(distPath, { recursive: true });
  fs.writeFileSync(path.join(distPath, "manifest.json"), JSON.stringify(manifest));
  const readyDir = path.join(dir, "dist", "extension-js", "chrome");
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(path.join(readyDir, "ready.json"), JSON.stringify({ status: "ready", distPath }));
  writeEvalToken(dir, "chrome");

  return { dir, id: unpackedExtensionId(distPath) };
}

const MV3 = {
  manifest_version: 3,
  name: "F",
  background: { service_worker: "background.js" },
  content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
};

afterEach(() => {
  cliCalls.length = 0;
  evaluations.length = 0;
  awaited.length = 0;
  otherCommands.length = 0;
  cdpTargets = [];
  cdpPort = { port: 9222, source: "contract" };
  relayReply = () => envelope({ ok: true, command: "extension_eval", status: "ok", value: "relay" });
  evaluateResponse = () => ({ result: { type: "number", value: 7 } });
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("extension_eval reaches the Chromium background over CDP, where the extension's CSP does not apply", () => {
  it("evaluates on the service worker target and never asks the relay", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js`, title: "" },
      { id: "web", type: "page", url: "https://example.com/", title: "Example" },
    ];

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        browser: "chrome",
        context: "background",
        expression: "chrome.runtime.id",
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.value).toBe(7);
    expect(cliCalls).toEqual([]);
    expect(evaluations[0].sessionId).toBe("session-sw");
    expect(result.hint).toContain("service_worker");
    expect(result.hint).toContain("CSP does not govern");
  });

  it("evaluates a worker without replMode so a returned promise is awaited, not serialized as {}", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js`, title: "" },
    ];

    evaluateResponse = (params) =>
      params.replMode === true
        ? { result: { type: "object", value: {} } }
        : { result: { type: "number", value: 42 } };

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        browser: "chrome",
        context: "background",
        expression: "Promise.resolve(42)",
      }),
    );

    expect(result.value).toBe(42);
    expect(evaluations).toHaveLength(1);
    expect(evaluations[0].params.replMode).toBeUndefined();
    expect(evaluations[0].params.awaitPromise).toBe(true);
    expect(evaluations[0].params.returnByValue).toBe(true);
  });

  it("settles a worker expression that needs top-level await through Runtime.awaitPromise", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js`, title: "" },
    ];

    evaluateResponse = (params) =>
      params.replMode === true
        ? { result: { type: "object", subtype: "promise", objectId: "promise-1" } }
        : { exceptionDetails: { text: "Uncaught", exception: { description: "SyntaxError: await is only valid in async functions and the top level bodies of modules" } } };

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        browser: "chrome",
        context: "background",
        expression: "const tabs = await chrome.tabs.query({}); tabs.length",
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.value).toBe(42);
    expect(evaluations).toHaveLength(2);
    expect(evaluations[1].params.replMode).toBe(true);
    expect(evaluations[1].params.returnByValue).toBe(false);
    expect(awaited).toEqual([{ promiseObjectId: "promise-1", returnByValue: true }]);
  });

  it("awaits a bare promise on a page target too, and retries a top-level await there the same way", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "web", type: "page", url: "https://example.com/", title: "Example" },
    ];

    evaluateResponse = (params) =>
      params.replMode === true
        ? { result: { type: "object", subtype: "promise", objectId: "promise-2" } }
        : String(params.expression).startsWith("await ")
          ? { exceptionDetails: { text: "Uncaught", exception: { description: "SyntaxError: await is only valid in async functions and the top level bodies of modules" } } }
          : { result: { type: "number", value: 42 } };

    const bare = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        browser: "chrome",
        context: "page",
        url: "https://example.com/",
        expression: "Promise.resolve(42)",
      }),
    );
    expect(bare.value).toBe(42);
    expect(evaluations[0].params.replMode).toBeUndefined();
    expect(evaluations[0].params.awaitPromise).toBe(true);

    const awaitedResult = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        browser: "chrome",
        context: "page",
        url: "https://example.com/",
        expression: "await fetch('/').then(r => r.status)",
      }),
    );
    expect(awaitedResult.value).toBe(42);
    expect(evaluations[2].params.replMode).toBe(true);
    expect(awaited[awaited.length - 1]).toEqual({ promiseObjectId: "promise-2", returnByValue: true });
  });

  it("uses the MV2 background page target too", async () => {
    const p = project({ manifest_version: 2, name: "F", background: { scripts: ["bg.js"] } });
    cdpTargets = [
      { id: "bgp", type: "background_page", url: `chrome-extension://${p.id}/_generated_background_page.html`, title: "" },
    ];

    const result = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, browser: "chrome", context: "background", expression: "1" }),
    );

    expect(result.ok).toBe(true);
    expect(evaluations[0].sessionId).toBe("session-bgp");
    expect(cliCalls).toEqual([]);
  });

  it("never takes a dedicated worker for the background; it wakes the service worker instead", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "nt", type: "page", url: `chrome-extension://${p.id}/newtab.html`, title: "NT" },
      { id: "dw", type: "worker", url: `chrome-extension://${p.id}/worker.js`, title: "" },
    ];

    const result = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, context: "background", expression: "1" }),
    );

    expect(result.ok).toBe(true);
    expect(otherCommands.map((c) => c.method)).toContain("ServiceWorker.startWorker");
    expect(evaluations[0].sessionId).toBe("session-sw-woken");
  });

  it("wakes an idle worker through ServiceWorker.startWorker from a page session and evaluates in it", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "web", type: "page", url: "https://example.com/", title: "Example" },
      { id: "nt", type: "page", url: `chrome-extension://${p.id}/newtab.html`, title: "NT" },
    ];

    const result = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, browser: "chrome", context: "background", expression: "1" }),
    );

    expect(result.ok).toBe(true);
    expect(result.value).toBe(7);
    const methods = otherCommands.map((c) => c.method);
    expect(methods).toContain("ServiceWorker.enable");
    expect(methods).toContain("ServiceWorker.startWorker");
    const start = otherCommands.find((c) => c.method === "ServiceWorker.startWorker");
    expect(start?.params.scopeURL).toBe(`chrome-extension://${p.id}/`);
    expect(start?.sessionId).toBe("session-nt");
    expect(evaluations[0].sessionId).toBe("session-sw-woken");
    expect(result.warnings.join(" ")).toContain("ServiceWorker.startWorker");
    expect(result.warnings.join(" ")).toContain("does not say it idled");
  });

  it("says the worker is idle and how to wake it when no background target is listed", async () => {
    const p = project(MV3);
    cdpTargets = [];

    const result = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, browser: "chrome", context: "background", expression: "1" }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_NO_TARGET");
    expect(result.error.message).toContain("idle MV3 service worker");
    expect(result.error.message).toContain("no page target");
    expect(result.hint).toContain("extension_reload");
    expect(evaluations).toEqual([]);
  });

  it("keeps the relay for the background when no debug port resolves", async () => {
    const p = project(MV3);
    cdpPort = null;

    const result = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, browser: "chrome", context: "background", expression: "1" }),
    );

    expect(cliCalls).toHaveLength(1);
    expect(cliCalls[0][cliCalls[0].indexOf("--context") + 1]).toBe("background");
    expect(result.value).toBe("relay");
  });
});

describe("extension_eval evaluates a web tab named by url over CDP, so Trusted Types never see the string", () => {
  it("matches the tab by url and evaluates on its target", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "yt", type: "page", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "Never" },
      { id: "other", type: "page", url: "https://example.com/", title: "Example" },
    ];

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        browser: "chrome",
        context: "page",
        url: "youtube.com/watch",
        expression: "document.querySelectorAll('.playerButton').length",
      }),
    );

    expect(result.ok).toBe(true);
    expect(result.value).toBe(7);
    expect(evaluations[0].sessionId).toBe("session-yt");
    expect(cliCalls).toEqual([]);
    expect(result.hint).toContain("Trusted Types");
    expect(result.status).toBe("evaluated");
  });

  it("refuses a tab that shows the browser's error page", async () => {
    const p = project(MV3);
    writeEvalToken(p.dir, "edge");
    cdpTargets = [
      { id: "err", type: "page", url: "chrome-error://chromewebdata/", title: "This page has been blocked by Microsoft Edge" },
    ];

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        browser: "edge",
        context: "page",
        url: "chrome-error",
        expression: "1",
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_NO_TARGET");
    expect(result.error.message).toContain("blocked by Microsoft Edge");
    expect(evaluations).toEqual([]);
  });

  it("hands a url no tab matches back to the relay, which knows match patterns, and answers the same status (1828)", async () => {
    const p = project(MV3);
    cdpTargets = [{ id: "other", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        browser: "chrome",
        context: "page",
        url: "https://news.example/*",
        expression: "1",
      }),
    );

    expect(cliCalls).toHaveLength(1);
    expect(cliCalls[0]).toContain("--url");
    expect(evaluations).toEqual([]);
    expect(result.value).toBe("relay");
    expect(result.status).toBe("evaluated");
  });

  it("names Trusted Types and the url route when the relay is refused on the active tab", async () => {
    const p = project(MV3);
    relayReply = () =>
      actVerbAnswer(
        evalRefusal({
          code: "E_EVAL",
          name: "EvalError",
          message:
            "Evaluating a string as JavaScript violates this document's Trusted Type assignment requirements.",
        }),
        "extension_eval",
      );

    const result = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, browser: "chrome", context: "page", expression: "1" }),
    );

    expect(result.ok).toBe(false);
    expect(result.hint).toContain("Trusted Types");
    expect(result.hint).toContain("Pass url");
    expect(evaluations).toEqual([]);
  });
});

describe("a page whose own policy refuses an evaluated string is read over the debug port", () => {
  it.each([
    ["Trusted Types policy", "Evaluating a string as JavaScript violates this document's Trusted Type assignment requirements."],
    ["Content-Security-Policy", "Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source of script"],
  ])("answers past the page's %s with no url, and says which route read it", async (policy, message) => {
    const p = project(MV3);
    relayReply = () => actVerbAnswer(evalRefusal({ code: "E_EVAL", name: "EvalError", message, engine: "chromium" }), "extension_eval");
    cdpTargets = [{ id: "web", type: "page", url: "https://www.youtube.com/shorts", title: "" }];
    evaluateResponse = (params) => ({ result: { type: "string", value: String(params.expression).includes("visibilityState") ? "visible" : "Shorts" } });
    const read = JSON.parse(await evalTool.handler({ projectPath: p.dir, browser: "chrome", context: "page", expression: "document.title" }));

    expect([read.ok, read.value]).toEqual([true, "Shorts"]);
    expect(read.warnings.join(" ")).toContain(policy);
    expect(read.warnings.join(" ")).toContain("over the debug port (CDP)");
  });
});

describe("the debug-port routes honor the session's eval gate", () => {
  it.each([
    ["the background", { context: "background" }],
    ["a web tab named by url", { context: "page", url: "https://example.com" }],
    ["an MV3 surface", { context: "popup" }],
  ])("refuses %s on a session started without allowEval and calls no target", async (_label, extra) => {
    const p = project(MV3);
    fs.rmSync(path.join(p.dir, ".extension-js"), { recursive: true, force: true });
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/sw.js`, title: "" },
      { id: "tab", type: "page", url: "https://example.com/", title: "Example" },
      { id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html`, title: "Popup" },
    ];

    const result = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, expression: "1", ...extra }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("eval-disabled");
    expect(result.error.code).toBe("E_EVAL_DISABLED");
    expect(result.hint).toContain("allowEval: true");
    expect(evaluations).toEqual([]);
  });

  it("promises the gate on every route in its description", () => {
    expect(evalTool.schema.description).toContain("the debug port included");
  });
});

describe("the debug-port eval honors the caller's timeout and says when it ran out", () => {
  it("hands the caller's timeout to the evaluate instead of a fixed 15 s", async () => {
    const p = project(MV3);
    cdpTargets = [{ id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/sw.js`, title: "" }];
    lastEvaluateTimeout = null;

    await evalTool.handler({ projectPath: p.dir, context: "background", expression: "1", timeout: 60000 });

    expect(lastEvaluateTimeout).toBe(60000);
  });

  it("answers eval-timeout, and says the expression may still be running, when the evaluate times out", async () => {
    const p = project(MV3);
    cdpTargets = [{ id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/sw.js`, title: "" }];
    evaluateRejects = "CDP command timed out (15000ms): Runtime.evaluate";

    try {
      const result = JSON.parse(
        await evalTool.handler({ projectPath: p.dir, context: "background", expression: "1" }),
      );
      expect(result.ok).toBe(false);
      expect(result.status).toBe("eval-timeout");
      expect(result.error.message).toContain("may still be running");
    } finally {
      evaluateRejects = null;
    }
  });
});

describe("a page eval with no url on a build with no scripting permission", () => {
  it("evaluates in the one visible web tab over the debug port, and asks for a url when none is visible", async () => {
    const p = project(MV3);
    relayReply = () => actVerbAnswer(evalRefusal({ code: "E_NOT_IMPLEMENTED", name: "Unsupported", message: 'cannot inject into tab 7: this MV3 build\'s manifest has no "scripting" permission, so chrome.scripting is missing. Add "scripting" to permissions', engine: "chromium" }), "extension_eval");
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "" }];
    let visibility = "hidden";
    evaluateResponse = (params) => ({ result: { type: "string", value: String(params.expression).includes("visibilityState") ? visibility : "Example Domain" } });
    const read = async () => JSON.parse(await evalTool.handler({ projectPath: p.dir, browser: "chrome", context: "page", expression: "document.title" }));
    const hidden = await read();
    visibility = "visible";
    const shown = await read();

    expect([hidden.error.code, /Pass the page's url as url/.test(hidden.hint)]).toEqual(["E_PAGE_NOT_SCRIPTABLE", true]);
    expect([shown.ok, shown.value, /manifest needs no change/.test(shown.warnings.join(" "))]).toEqual([true, "Example Domain", true]);
  });
});

it("snapshots a surface open in a tab on a Chromium start session, where the engine calls it not open", async () => {
  const p = project({ ...MV3, action: { default_popup: "action/index.html" } });
  const contract = path.join(p.dir, "dist", "extension-js", "chrome", "ready.json");
  fs.writeFileSync(contract, JSON.stringify({ ...JSON.parse(fs.readFileSync(contract, "utf8")), command: "start", pid: process.pid }));
  relayReply = () => JSON.stringify({ ok: false, error: { code: "E_NOT_FOUND", message: "surface 'popup' is not open" } });
  cdpTargets = [{ id: "POP", type: "page", url: `chrome-extension://${p.id}/action/index.html`, title: "Lens" }];
  evaluateResponse = () => ({ result: { type: "object", value: { summary: { bodyChildCount: 1 } } } });

  const { handler } = await import("../tools/dom-snapshot");
  const result = JSON.parse(await handler({ projectPath: p.dir, context: "popup", browser: "chrome" }));

  expect([result.ok, evaluations.some((read) => read.sessionId === "session-POP")]).toEqual([true, true]);
});

describe("extension_eval says what a gesture-gated failure needs", () => {
  const openPopupRefused = () => ({ exceptionDetails: { text: "Uncaught", exception: { description: "Error: Could not find an active browser window." } } });

  it("names the focused window openPopup needs and the click an activeTab extension waits for", async () => {
    const p = project({ ...MV3, permissions: ["activeTab", "scripting"] });
    cdpTargets = [{ id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js`, title: "" }];
    evaluateResponse = openPopupRefused;

    const result = JSON.parse(await evalTool.handler({ projectPath: p.dir, browser: "chrome", context: "background", expression: "chrome.action.openPopup()" }));
    const warnings = result.warnings.join(" ");

    expect(result.ok).toBe(false);
    expect(warnings).toContain("chrome.action.openPopup opens only in a focused browser window");
    expect(warnings).toContain("This extension declares activeTab, which the browser grants only when the person clicks the extension's toolbar button");
    expect(warnings).toMatch(/ask the person to click the (extension's )?toolbar button/);
  });

  it("names the missing grant when a host-gated call the expression returned failed, and says nothing of activeTab when it is not declared", async () => {
    const declared = project({ ...MV3, permissions: ["activeTab", "scripting"] });
    cdpTargets = [{ id: "sw", type: "service_worker", url: `chrome-extension://${declared.id}/background.js`, title: "" }];
    evaluateResponse = () => ({ result: { type: "object", value: { error: "Cannot access contents of url \"https://en.wikipedia.org/\". Extension manifest must request permission to access this host." } } });

    const granted = JSON.parse(await evalTool.handler({ projectPath: declared.dir, browser: "chrome", context: "background", expression: "run()" }));

    expect(granted.ok).toBe(true);
    expect(granted.warnings.join(" ")).toContain("This extension declares activeTab");
    expect(granted.warnings.join(" ")).not.toContain("openPopup");

    const plain = project(MV3);
    cdpTargets = [{ id: "sw", type: "service_worker", url: `chrome-extension://${plain.id}/background.js`, title: "" }];

    const bare = JSON.parse(await evalTool.handler({ projectPath: plain.dir, browser: "chrome", context: "background", expression: "run()" }));

    expect(bare.warnings.join(" ")).not.toContain("activeTab");
  });
});
