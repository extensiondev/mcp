import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { readyContract } from "./fixtures/engine-answers";
import { unpackedExtensionId } from "../lib/extension-identity";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

const gestureRefusal = () =>
  JSON.stringify({
    schema: 1,
    ok: false,
    command: "extension_open",
    status: "failed",
    value: null,
    error: {
      name: "Unsupported",
      message:
        "sidePanel.open: `sidePanel.open()` may only be called in response to a user gesture.",
      engine: "chromium",
      code: "E_USER_GESTURE_REQUIRED",
    },
    warnings: [],
  });

const idleActionRefusal = () =>
  JSON.stringify({
    schema: 1,
    ok: false,
    command: "extension_open",
    status: "failed",
    value: null,
    error: { name: "Unsupported", message: "action has no popup and no action.onClicked listener registered", engine: "chromium", code: "E_NOT_IMPLEMENTED" },
    warnings: [],
  });

const engineUnknownSurface = (surface: string) =>
  envelope({
    ok: false,
    command: "open",
    status: "usage",
    error: { code: "E_ARGS", name: "CliError", message: `unknown surface: ${surface} (use popup, options, sidebar, action, or command)` },
  });

let actResult = gestureRefusal();
let actionResult: string | null = null;
let panelBehavior: Record<string, unknown> | null = null;
const cliCalls: string[][] = [];
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      cliCalls.push(cli);

      if (!["popup", "options", "sidebar", "action", "command"].includes(cli[1])) return engineUnknownSurface(cli[1]);

      return cli[1] === "action" && actionResult ? actionResult : actResult;
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }) };
});

type Target = { id: string; type: string; url: string; title?: string };
let cdpTargets: Target[] = [];
let panelRejects: string | null = null;
let hostStaysListedAfterClose = false;
let panelAppears = true;
const commands: Array<{
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}> = [];
let armed = false;
let phase: string | null = null;
let phaseMessage: string | undefined;
let hostUrl = "";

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
    async enableDomains() {}
    async navigate(_session: string, url: string) {
      cdpTargets = [
        ...cdpTargets,
        { id: "navigated", type: "page", url, title: "Landed" },
      ];
    }
    async evaluate() {
      return null;
    }
    async sendCommand(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ) {
      commands.push({ method, params, sessionId });

      if (method === "Target.createTarget") {
        const url = String(params.url ?? "");
        const id = params.background === true ? "fallback-tab" : "host";
        if (id === "host") hostUrl = url;

        cdpTargets = [...cdpTargets, { id, type: "page", url }];

        return { targetId: id };
      }

      if (method === "Runtime.evaluate") {
        const expression = String(params.expression ?? "");

        if (expression.includes("getPanelBehavior")) {
          return { result: { type: "object", value: panelBehavior } };
        }

        if (expression.includes("chrome.sidePanel.open")) {
          armed = true;
          phase = "armed";

          return { result: { type: "number", value: 7 } };
        }

        if (expression.includes("typeof chrome.sidePanel")) {
          return { result: { type: "boolean", value: true } };
        }

        if (expression.includes("__extensionDevSidePanel")) {
          return {
            result: {
              type: "object",
              value: armed ? { phase, message: phaseMessage } : null,
            },
          };
        }

        return { result: { type: "undefined" } };
      }

      if (method === "Input.dispatchMouseEvent") {
        if (params.type === "mouseReleased" && armed) {
          if (panelRejects) {
            phase = "failed";
            phaseMessage = panelRejects;
          } else {
            phase = "opened";

            if (panelAppears) {
              cdpTargets = [
                ...cdpTargets,
                { id: "panel", type: "page", url: hostUrl, title: "Panel" },
              ];
            }
          }
        }

        return {};
      }

      if (method === "Target.closeTarget") {
        if (!hostStaysListedAfterClose) {
          cdpTargets = cdpTargets.filter((t) => t.id !== params.targetId);
        }

        return {};
      }

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const open = await import("../tools/open");

const tmpDirs: string[] = [];

function project(): { dir: string; id: string; url: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-open-gesture-"));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(
    path.join(dir, "src", "manifest.json"),
    JSON.stringify({
      manifest_version: 3,
      name: "F",
      permissions: ["sidePanel"],
      side_panel: { default_path: "sidebar/index.html" },
    }),
  );

  const distPath = path.join(dir, "dist", "chrome");
  const readyDir = path.join(dir, "dist", "extension-js", "chrome");
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(
    path.join(readyDir, "ready.json"),
    JSON.stringify(readyContract("dev", "chrome", { distPath })),
  );

  const id = unpackedExtensionId(distPath);

  return { dir, id, url: `chrome-extension://${id}/sidebar/index.html` };
}

const savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  vi.stubEnv("EXTENSION_MCP_CLI_VERSION", "4.4.3");

  for (const key of ["EXTENSION_HEADLESS", "EXTENSION_BROWSER_FLAGS"]) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  vi.unstubAllEnvs();

  for (const key of ["EXTENSION_HEADLESS", "EXTENSION_BROWSER_FLAGS"]) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }

  actResult = gestureRefusal();
  actionResult = null;
  panelBehavior = null;
  cliCalls.length = 0;
  commands.length = 0;
  cdpTargets = [];
  panelRejects = null;
  hostStaysListedAfterClose = false;
  panelAppears = true;
  open.renderedTabTargets.clear();
  armed = false;
  phase = null;
  phaseMessage = undefined;
  hostUrl = "";

  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const clicks = () =>
  commands.filter((c) => c.method === "Input.dispatchMouseEvent");

describe("extension_open sidebar on Chromium when Chrome demands a user gesture", () => {
  it("names the missing surface when the manifest declares no side panel", async () => {
    const p = project();
    fs.writeFileSync(
      path.join(p.dir, "src", "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "F", action: { default_popup: "action/index.html" } }),
    );

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "side-panel" }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("no-surface");
    expect(result.error.code).toBe("E_NO_SURFACE_DOCUMENT");
    expect(clicks()).toHaveLength(0);
    expect(JSON.stringify(result)).not.toMatch(/CDP port could not be resolved/);
  });

  it("opens the real panel through a synthetic click on the extension's own page and says what it did", async () => {
    const p = project();

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "side-panel" }),
    );

    expect(cliCalls).toHaveLength(1);
    expect(cliCalls[0].slice(0, 2)).toEqual(["open", "sidebar"]);
    expect(result.ok).toBe(true);
    expect(result.status).toBe("opened");
    expect(result.value).toEqual({
      surface: "side-panel",
      gesture: "synthetic-click",
      surfaceTarget: { targetId: "panel", url: p.url },
    });

    expect(result.warnings[0]).toContain("synthetic");
    expect(result.warnings[0]).toContain("toolbar wiring");
    expect(result.warnings[0]).toContain("not exercised");
    expect(result.hint).toContain("context: 'side-panel'");
  });

  it("hosts the gesture in a tab at the sidebar document, clicks it over CDP, then closes that tab", async () => {
    const p = project();

    await open.handler({ projectPath: p.dir, surface: "side-panel" });

    const created = commands.find((c) => c.method === "Target.createTarget");
    expect(created?.params.url).toBe(p.url);
    expect(created?.params.background).toBeUndefined();
    const pressed = clicks().map((c) => c.params.type);
    expect(pressed).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
    for (const click of clicks()) expect(click.sessionId).toBe("session-host");
    const armedAt = commands.findIndex(
      (c) =>
        c.method === "Runtime.evaluate" &&
        String(c.params.expression).includes("chrome.sidePanel.open"),
    );
    const clickedAt = commands.findIndex(
      (c) => c.method === "Input.dispatchMouseEvent",
    );
    expect(armedAt).toBeGreaterThan(-1);
    expect(armedAt).toBeLessThan(clickedAt);
    const closed = commands.find((c) => c.method === "Target.closeTarget");
    expect(closed?.params.targetId).toBe("host");
    expect(cdpTargets.find((t) => t.id === "host")).toBeUndefined();
  });

  it("never mistakes a tab this server rendered earlier for the panel", async () => {
    const p = project();
    const rendered = JSON.parse(await open.handler({ projectPath: p.dir, surface: "side-panel", asTab: true }));
    expect(rendered.ok).toBe(true);
    const renderedId = rendered.value.target.targetId;
    expect(open.renderedTabTargets.has(renderedId)).toBe(true);
    panelAppears = false;

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "side-panel" }));

    expect(result.value?.gesture).toBeUndefined();
    expect(result.value?.surfaceTarget?.targetId).not.toBe(renderedId);
    expect(JSON.stringify(result)).toMatch(/no page target for .* appeared|rendered/);
  }, 20_000);

  it("never mistakes the host tab for the panel when the browser still lists it after close", async () => {
    const p = project();
    hostStaysListedAfterClose = true;

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "side-panel" }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.surfaceTarget.targetId).toBe("panel");
  });

  it("renders the sidebar document as a tab and names the reason when the panel refuses even the synthetic click", async () => {
    const p = project();
    panelRejects = "No active side panel for windowId: 7";

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "side-panel" }),
    );

    expect(result.ok).toBe(true);
    expect(result.status).toBe("navigated");
    expect(result.value.renderedAsTab).toMatchObject({
      surface: "side-panel",
      extensionId: p.id,
    });

    const warning = result.warnings.find((w: string) =>
      w.includes("synthetic click did not open it"),
    );
    expect(warning).toContain("No active side panel for windowId: 7");
    expect(warning).toContain("toolbar wiring stay unverified");
    expect(commands.find((c) => c.method === "Target.closeTarget")?.params.targetId).toBe(
      "host",
    );
  }, 15_000);

  it("leaves a headless session on its tab fallback without dispatching any click", async () => {
    const p = project();
    process.env.EXTENSION_HEADLESS = "1";

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "side-panel" }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.renderedAsTab.surface).toBe("side-panel");
    expect(clicks()).toEqual([]);
    expect(result.warnings.join("\n")).toContain("headless");
  });

  it("names the surfaces in the tool's own enum when the engine refuses one as unknown (ledger 1290)", async () => {
    const p = project();
    actResult = engineUnknownSurface("sidebar");

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "side-panel" }));

    expect(result.error.message).toContain("unknown surface: side-panel (use popup, options, side-panel, devtools, newtab, history, bookmarks, action or command)");
    expect(result.error.message).not.toMatch(/\bsidebar\b/);
  });

  it("passes any other engine failure through untouched", async () => {
    const p = project();
    actResult = envelope({
      ok: false,
      command: "extension_open",
      status: "failed",
      error: { code: "E_SESSION_NOT_FOUND", name: "CliError", message: "No active control channel found for chrome. Looked at /p/dist/extension-js/chrome/ready.json. Run `extension dev --browser=chrome --allow-control` first." },
    });

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "side-panel" }),
    );

    expect(result.error.code).toBe("E_SESSION_NOT_FOUND");
    expect(result.value?.renderedAsTab).toBeUndefined();
    expect(clicks()).toEqual([]);
    expect(commands.find((c) => c.method === "Target.createTarget")).toBeUndefined();
  });

  it("does not attempt the gesture on a Gecko session, where the refusal cannot occur and CDP is absent", async () => {
    const p = project();

    const result = JSON.parse(
      await open.handler({
        projectPath: p.dir,
        surface: "side-panel",
        browser: "firefox",
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_USER_GESTURE_REQUIRED");
    expect(clicks()).toEqual([]);
  });
});

describe("extension_open action on Chromium when the click has no popup and no listener to replay (ledger 1072)", () => {
  const worker = (id: string): Target => ({ id: "sw", type: "service_worker", url: `chrome-extension://${id}/background/service_worker.js` });
  const behaviorReads = () => commands.filter((c) => c.method === "Runtime.evaluate" && String(c.params.expression).includes("getPanelBehavior"));

  it.each([
    ["the service worker reads openPanelOnActionClick: true", true, true, "reads openPanelOnActionClick: true"],
    ["no service worker answers, so the manifest's side panel is all there is to go on", false, "unread", "could not be read (no extension background is running in the browser)"],
  ] as const)("opens the side panel as the click would when %s", async (_name, workerRuns, read, said) => {
    const p = project();
    actionResult = idleActionRefusal();
    panelBehavior = { outcome: "read", openPanelOnActionClick: true };
    if (workerRuns) cdpTargets = [worker(p.id)];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "action" }));

    expect(cliCalls.map((cli) => cli[1])).toEqual(["action", "sidebar"]);
    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({ surface: "side-panel", gesture: "synthetic-click", triggered: "sidePanel", openPanelOnActionClick: read, surfaceTarget: { targetId: "panel" } });
    expect(result.warnings.join("\n")).toContain(said);
    expect(result.warnings.join("\n")).toContain("toolbar click cannot be replayed");
  });

  it("refuses with the side panel call as the one next step when the panel behavior reads false", async () => {
    const p = project();
    actionResult = idleActionRefusal();
    panelBehavior = { outcome: "read", openPanelOnActionClick: false };
    cdpTargets = [worker(p.id)];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "action" }));

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_NOT_IMPLEMENTED");
    expect(result.error.hint).toContain("openPanelOnActionClick: false");
    expect(result.error.hint).toMatch(/extension_open surface: "side-panel"\.$/);
    expect(cliCalls.map((cli) => cli[1])).toEqual(["action"]);
    expect(clicks()).toEqual([]);
  });

  it("says the click does nothing, without reading a panel behavior, when the manifest declares no side panel", async () => {
    const p = project();
    fs.writeFileSync(path.join(p.dir, "src", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "F", action: { default_title: "F" } }));
    actionResult = idleActionRefusal();
    cdpTargets = [worker(p.id)];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "action" }));

    expect(result.ok).toBe(false);
    expect(result.error.hint).toContain("does nothing as the extension is built");
    expect(result.error.hint).not.toContain("route error.message names");
    expect(behaviorReads()).toEqual([]);
    expect(cliCalls.map((cli) => cli[1])).toEqual(["action"]);
  });
});
