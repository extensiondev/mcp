import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { writeEvalToken } from "./fixtures/ready-contract";
import { unpackedExtensionId } from "../lib/extension-identity";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

const cliCalls: string[][] = [];
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      cliCalls.push(cli);

      return envelope({
        ok: true,
        command: "extension_eval",
        status: "ok",
        value: "relay",
      });
    },
  };
});

const opens: unknown[] = [];
vi.mock("../tools/open", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  return {
    ...actual,
    handler: async (args: unknown) => {
      opens.push(args);

      return JSON.stringify({
        ok: false,
        command: "extension_open",
        status: "surface-did-not-open",
        error: { code: "E_SURFACE_DID_NOT_OPEN", name: "SurfaceDidNotOpen", message: "no document for the newtab appeared within 3s" },
        hint: 'Retry with asTab: true to render the surface document in a tab instead.',
      });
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
const evaluations: Array<{
  params: Record<string, unknown>;
  sessionId?: string;
}> = [];
let evaluateResponse: () => Record<string, unknown> = () => ({
  result: { type: "number", value: 5 },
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
    async sendCommand(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ) {
      if (method === "Runtime.evaluate") {
        evaluations.push({ params, sessionId });

        return evaluateResponse();
      }

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const evalTool = await import("../tools/eval");

const tmpDirs: string[] = [];

function project(
  manifest: Record<string, unknown>,
  browser = "chrome",
): { dir: string; id: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-eval-cdp-"));
  tmpDirs.push(dir);
  const distPath = path.join(dir, "dist", browser);
  fs.mkdirSync(distPath, { recursive: true });
  fs.writeFileSync(path.join(distPath, "manifest.json"), JSON.stringify(manifest));
  const readyDir = path.join(dir, "dist", "extension-js", browser);
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(
    path.join(readyDir, "ready.json"),
    JSON.stringify({ status: "ready", distPath }),
  );

  writeEvalToken(dir, browser);

  return { dir, id: unpackedExtensionId(distPath) };
}

const MV3 = {
  manifest_version: 3,
  name: "F",
  action: { default_popup: "popup.html" },
  chrome_url_overrides: { newtab: "chrome_url_overrides/newtab.html" },
};

function newtabOpen(id: string, targetId = "nt"): Target {
  return {
    id: targetId,
    type: "page",
    url: `chrome-extension://${id}/chrome_url_overrides/newtab.html`,
    title: "New Tab",
  };
}

afterEach(() => {
  cliCalls.length = 0;
  evaluations.length = 0;
  cdpTargets = [];
  cdpPort = { port: 9222, source: "contract" };
  evaluateResponse = () => ({ result: { type: "number", value: 5 } });

  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("extension_eval reaches an MV3 extension page over CDP, which the page CSP does not govern", () => {
  it("evaluates context newtab on the override page's own target and never shells out", async () => {
    const p = project(MV3);
    cdpTargets = [newtabOpen(p.id)];

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "1 + 4",
        context: "newtab",
        browser: "chrome",
      }),
    );

    expect(cliCalls).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.status).toBe("evaluated");
    expect(result.value).toBe(5);
    expect(result.hint).toContain("over CDP");
    expect(evaluations).toHaveLength(1);
    expect(evaluations[0].sessionId).toBe("session-nt");
    expect(evaluations[0].params).toMatchObject({
      expression: "1 + 4",
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });

    expect(evaluations[0].params.replMode).toBeUndefined();
  });

  it("routes context page with a chrome-extension:// url over CDP instead of a host-permission refusal", async () => {
    const p = project(MV3);
    cdpTargets = [newtabOpen(p.id)];

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "document.title",
        context: "page",
        url: `chrome-extension://${p.id}/chrome_url_overrides/newtab.html`,
        browser: "chrome",
      }),
    );

    expect(cliCalls).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(5);
    expect(JSON.stringify(result)).not.toMatch(/permission to access this host/);
  });

  it("takes the CDP path when the context defaulted to page and the url is an extension page", async () => {
    const p = project(MV3);
    cdpTargets = [newtabOpen(p.id)];

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "document.title",
        url: `chrome-extension://${p.id}/chrome_url_overrides/newtab.html`,
        browser: "chrome",
      }),
    );

    expect(cliCalls).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("518: opens a closed page the way extension_open does, and names the open's own reason when that fails, instead of a misleading error", async () => {
    const p = project(MV3);
    cdpTargets = [
      { id: "web", type: "page", url: "https://example.com/", title: "Example" },
    ];

    opens.length = 0;

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "1",
        context: "newtab",
        browser: "chrome",
      }),
    );

    expect(cliCalls).toEqual([]);
    expect(opens).toEqual([{ projectPath: p.dir, browser: "chrome", surface: "newtab", newTab: true, timeout: undefined }]);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("surface-did-not-open");
    expect(result.error.code).toBe("E_SURFACE_DID_NOT_OPEN");
    expect(result.error.message).toContain(
      `chrome-extension://${p.id}/chrome_url_overrides/newtab.html`,
    );

    expect(result.error.message).toContain('opening it the way extension_open surface: "newtab" does did not land it: no document for the newtab appeared within 3s');
    expect(result.value).toMatchObject({ surface: "newtab", opened: false });
    expect(result.hint).toBe("Retry with asTab: true to render the surface document in a tab instead.");
    expect(evaluations).toEqual([]);
  });

  it("reports a thrown expression as E_EVAL with the exception text", async () => {
    const p = project(MV3);
    cdpTargets = [newtabOpen(p.id)];
    evaluateResponse = () => ({
      result: { type: "object", subtype: "error", description: "ReferenceError: nope is not defined\n    at <anonymous>:1:1" },
      exceptionDetails: {
        text: "Uncaught",
        exception: {
          type: "object",
          subtype: "error",
          description: "ReferenceError: nope is not defined\n    at <anonymous>:1:1",
        },
      },
    });

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "nope",
        context: "newtab",
        browser: "chrome",
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_EVAL");
    expect(result.error.message).toBe("ReferenceError: nope is not defined");
  });

  it("returns null for undefined and the description for a value CDP cannot serialize", async () => {
    const p = project(MV3);
    cdpTargets = [newtabOpen(p.id)];
    evaluateResponse = () => ({ result: { type: "undefined" } });
    const undef = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "void 0",
        context: "newtab",
        browser: "chrome",
      }),
    );
    expect(undef.ok).toBe(true);
    expect(undef.value).toEqual({ result: null });

    evaluateResponse = () => ({
      result: { type: "object", subtype: "node", description: "div#root" },
    });

    const node = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "document.body.firstChild",
        context: "newtab",
        browser: "chrome",
      }),
    );
    expect(node.value).toBe("div#root");
  });

  it("names the other copies when several targets show the same page", async () => {
    const p = project(MV3);
    cdpTargets = [newtabOpen(p.id, "first"), newtabOpen(p.id, "second")];

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "1",
        context: "newtab",
        browser: "chrome",
      }),
    );

    expect(result.ok).toBe(true);
    expect(evaluations[0].sessionId).toBe("session-first");
    expect(result.warnings[0]).toContain("2 open tabs show");
    expect(result.warnings[0]).toContain("second");
  });

  it("names a surface the manifest does not declare", async () => {
    const p = project({ manifest_version: 3, name: "F" });

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "1",
        context: "side-panel",
        browser: "chrome",
      }),
    );

    expect(cliCalls).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_NO_SURFACE_DOCUMENT");
    expect(result.error.message).toContain("side_panel.default_path");
  });

  it("falls back to the in-bundle relay when no CDP port resolves", async () => {
    const p = project(MV3);
    cdpPort = null;

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "1",
        context: "popup",
        browser: "chrome",
      }),
    );

    expect(cliCalls).toHaveLength(1);
    expect(cliCalls[0][cliCalls[0].indexOf("--context") + 1]).toBe("popup");
    expect(evaluations).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("keeps the in-bundle relay for an MV2 Chromium surface, where eval is allowed", async () => {
    const p = project({
      manifest_version: 2,
      name: "F",
      browser_action: { default_popup: "popup.html" },
    });

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: p.dir,
        expression: "1",
        context: "popup",
        browser: "chrome",
      }),
    );

    expect(cliCalls).toHaveLength(1);
    expect(evaluations).toEqual([]);
    expect(result.value).toBe("relay");
  });

  it("keeps the relay on Firefox, which has no CDP", async () => {
    const p = project(
      { manifest_version: 3, name: "F", sidebar_action: { default_panel: "panel.html" } },
      "firefox",
    );

    await evalTool.handler({
      projectPath: p.dir,
      expression: "1",
      context: "side-panel",
      browser: "firefox",
    });

    expect(cliCalls).toHaveLength(1);
    expect(evaluations).toEqual([]);
  });

  it("keeps the relay for a regular web page in context page", async () => {
    const p = project(MV3);

    await evalTool.handler({
      projectPath: p.dir,
      expression: "1",
      context: "page",
      url: "https://example.com/*",
      browser: "chrome",
    });

    expect(cliCalls).toHaveLength(1);
    expect(evaluations).toEqual([]);
  });
});

describe("extension_eval observe", () => {
  const observation = {
    elements: [{ role: "link", name: "Docs", selector: "#docs" }],
    elementCount: 1,
    elementsTruncated: false,
    settled: true,
    url: "chrome-extension://x/chrome_url_overrides/newtab.html",
    title: "New Tab",
    scope: "interactive",
    text: "Docs",
  };

  it("appends the surface's settled element list after the expression ran in it, moving a scalar result under result", async () => {
    const p = project(MV3);
    cdpTargets = [newtabOpen(p.id)];
    evaluateResponse = () => (evaluations.length === 1 ? { result: { type: "number", value: 5 } } : { result: { type: "object", value: observation } });

    const result = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, expression: "1 + 4", context: "newtab", browser: "chrome", observe: true }),
    );

    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ result: 5, observation });
    expect(evaluations).toHaveLength(2);
    expect(evaluations[1].sessionId).toBe("session-nt");
    expect(String(evaluations[1].params.expression)).toContain("getAnimations");
    expect(evaluations[0].params.expression).toBe("1 + 4");
  });

  it("leaves the answer alone without observe, and refuses a name that is no surface in a warning", async () => {
    const p = project(MV3);
    cdpTargets = [newtabOpen(p.id)];

    const plain = JSON.parse(await evalTool.handler({ projectPath: p.dir, expression: "1 + 4", context: "newtab", browser: "chrome" }));
    expect(plain.value).toBe(5);
    expect(evaluations).toHaveLength(1);

    const refused = JSON.parse(
      await evalTool.handler({ projectPath: p.dir, expression: "1 + 4", context: "newtab", browser: "chrome", observe: "background" }),
    );
    expect(refused.value).toEqual({ result: 5, observation: null });
    expect(refused.warnings.join(" ")).toContain('"background" is not a surface this server reads');
    expect(evaluations).toHaveLength(2);
  });
});
