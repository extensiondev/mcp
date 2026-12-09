import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { listedTools } from "../lib/tool-dispatch";
import { DEFAULT_SERVER_OPTIONS } from "../lib/tool-policy";
import { tools as registeredTools } from "../lib/tool-registry";
import { validateToolInput } from "../lib/validate-input";
import { readyContract } from "./fixtures/engine-answers";
import { unpackedExtensionId } from "../lib/extension-identity";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

const actCalls: string[][] = [];
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      actCalls.push(cli);

      return envelope({ ok: true, command: "extension_open", status: "ok", value: {} });
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }) };
});

type Target = { id: string; type: string; url: string; title: string; parentId?: string };
let cdpTargets: Target[] = [];
let openDevToolsSupported = true;
let reloadRejects = false;
let panelRegisters: boolean | "after-reload" = true;
let registryThrows = false;
let showAddsFrame = true;
let reloaded = false;
const otherCommands: Array<{ method: string; sessionId?: string }> = [];
let extensionId = "";
const commands: string[] = [];
const evaluatedIn: string[] = [];
vi.mock("../lib/cdp", () => {
  class CDPClient {
    static async discoverTargets() {
      return cdpTargets;
    }
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:9222/devtools/browser/x";
    }
    static async discoverBrowserVersion() {
      return "Chrome/151.0.7922.71";
    }
    async connect() {}
    async attachToTarget(id: string) {
      return `session-${id}`;
    }
    async sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string) {
      commands.push(method);
      if (method === "Page.reload" && reloadRejects) throw new Error("Target closed");

      if (method === "Target.openDevTools") {
        if (!openDevToolsSupported) throw new Error("'Target.openDevTools' wasn't found");

        cdpTargets = [
          ...cdpTargets,
          { id: "dt", type: "page", url: "devtools://devtools/bundled/devtools_app.html?targetType=tab", title: "DevTools" },
          { id: "dtpage", type: "other", url: `chrome-extension://${extensionId}/devtools/index.html`, title: "" },
        ];

        return { targetId: "dt" };
      }

      if (method === "Runtime.evaluate") {
        const expression = String(params?.expression ?? "");
        evaluatedIn.push(String(sessionId));

        if (expression.includes("tabIds()")) {
          expect(sessionId).toBe("session-dt");

          if (registryThrows) {
            return { exceptionDetails: { text: "Uncaught", exception: { description: "TypeError: Failed to fetch dynamically imported module" } } };
          }

          const registered = panelRegisters === true || (panelRegisters === "after-reload" && reloaded);

          return {
            result: {
              value: registered
                ? ["elements", "console", `chrome-extension://${extensionId}Live`, `chrome-extension://${extensionId}Second`]
                : ["elements", "console"],
            },
          };
        }

        if (expression.includes("showPanel(")) {
          const shownId = /showPanel\("([^"]+)"\)/.exec(expression)?.[1] ?? "";
          const doc = shownId.endsWith("Second") ? "devtools/second.html" : "devtools/panel.html";

          if (showAddsFrame) {
            cdpTargets = [
              ...cdpTargets,
              { id: "panel", type: "iframe", url: `chrome-extension://${extensionId}/${doc}`, title: "", parentId: "dt" },
            ];
          }

          return { result: { value: "shown" } };
        }

        return { result: { value: 1 } };
      }

      otherCommands.push({ method, sessionId });
      if (method === "Page.reload") reloaded = true;

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const open = await import("../tools/open");
const cdpExtensionPage = await import("../lib/cdp-extension-page");
const evalTool = await import("../tools/eval");

const dirs: string[] = [];

function project(options: { devtools?: boolean; browser?: string } = {}): { dir: string; id: string } {
  const browser = options.browser ?? "chrome";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-open-devtools-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: "F",
    action: { default_popup: "action/index.html" },
  };
  if (options.devtools !== false) manifest.devtools_page = "devtools/index.html";

  fs.writeFileSync(path.join(dir, "src", "manifest.json"), JSON.stringify(manifest));
  const distPath = path.join(dir, "dist", browser);
  fs.mkdirSync(distPath, { recursive: true });
  fs.writeFileSync(path.join(distPath, "manifest.json"), JSON.stringify(manifest));
  const readyDir = path.join(dir, "dist", "extension-js", browser);
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(path.join(readyDir, "ready.json"), JSON.stringify(readyContract("dev", "chrome", { distPath })));
  extensionId = unpackedExtensionId(distPath);

  return { dir, id: extensionId };
}

afterEach(() => {
  vi.useRealTimers();
  actCalls.length = 0;
  commands.length = 0;
  evaluatedIn.length = 0;
  cdpTargets = [];
  openDevToolsSupported = true;
  reloadRejects = false;
  panelRegisters = true;
  registryThrows = false;
  showAddsFrame = true;
  reloaded = false;
  otherCommands.length = 0;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("extension_open surface devtools opens the real DevTools and shows the extension's panel", () => {
  it("opens DevTools on the web page over Target.openDevTools and hands back the panel document", async () => {
    const p = project();
    cdpTargets = [
      { id: "popup", type: "page", url: `chrome-extension://${p.id}/action/index.html`, title: "P" },
      { id: "web", type: "page", url: "https://example.com/", title: "Example" },
    ];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools" }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("opened");
    expect(result.value.inspected.targetId).toBe("web");
    expect(result.warnings).toContain(`DevTools opened on https://example.com/, not on the most recently active tab, chrome-extension://${p.id}/action/index.html (targetId popup); pass url to choose the tab.`);
    expect(result.value.panel.title).toBe("Live");
    expect(result.value.panel.url).toBe(`chrome-extension://${p.id}/devtools/panel.html`);
    expect(result.value.panel.targetId).toBe("panel");
    expect(result.hint).toContain(`panel shown (chrome-extension://${p.id}/devtools/panel.html). context: "devtools" reads and acts on this panel in extension_eval, extension_dom_snapshot, extension_screenshot`);
    expect(commands).toContain("Target.openDevTools");
    expect(actCalls).toEqual([]);
  });

  it("1790: every tool the hint sends context devtools to takes it in its own input schema", async () => {
    const p = project();
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools" }));
    const hint = String(result.hint);
    const contextTools = /context: "devtools" reads and acts on this panel in (.+?), as targetId/.exec(hint)![1]!.split(/, | and /);
    const targetIdTools = [/which (extension_\w+) takes too/.exec(hint)![1]!];
    const listed = new Map(listedTools(registeredTools, DEFAULT_SERVER_OPTIONS).map((tool) => [tool.name, tool.inputSchema as Record<string, unknown>]));
    const issues = (name: string, args: Record<string, unknown>) =>
      validateToolInput(listed.get(name)!, { projectPath: p.dir, ...args }).filter((issue) => Object.keys(args).some((key) => issue.path.startsWith(key)));

    expect(contextTools).toEqual(["extension_eval", "extension_dom_snapshot", "extension_screenshot", "extension_element_read", "extension_element_act"]);
    expect([...new Set(hint.match(/extension_\w+/g))].sort()).toEqual([...contextTools, ...targetIdTools, "extension_logs_read"].sort());
    for (const name of contextTools) expect(issues(name, { context: "devtools" }), name).toEqual([]);
    for (const name of targetIdTools) expect(issues(name, { targetId: "panel" }), name).toEqual([]);
    expect(issues("extension_logs_read", { context: ["devtools"] })).toEqual([]);
  }, 15_000);

  it("1791: labels the DevTools front end, the extension's devtools page and the panel by what Chrome lists", async () => {
    const p = project();
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools" }));

    expect(result.value).toMatchObject({ devtoolsTargetId: "dt", devtoolsPageTargetId: "dtpage", panel: { targetId: "panel" } });
    expect(result.value.inspected).toEqual({ targetId: "web", url: "https://example.com/", title: "Example" });
    expect(result.warnings).toEqual([]);
    expect(result.hint).toContain("devtoolsTargetId dt is the DevTools front end window (devtools://), not the extension's, and only extension_screenshot takes it; devtoolsPageTargetId dtpage is the extension's devtools page (devtools/index.html); panel.targetId panel is the panel.");
  }, 15_000);

  it("1834: closes the DevTools window it opened by devtoolsTargetId, never one open before the call", async () => {
    const p = project();
    open.openedTabTargets.clear();
    const front = { id: "dt", type: "page", url: "devtools://devtools/bundled/devtools_app.html?targetType=tab", title: "DevTools" };
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }, front];
    await open.handler({ projectPath: p.dir, surface: "devtools" });
    const theirs = JSON.parse(await open.handler({ projectPath: p.dir, close: true, targetId: "dt" }));
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];
    const opened = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools" }));
    const closed = JSON.parse(await open.handler({ projectPath: p.dir, close: true, targetId: opened.value.devtoolsTargetId }));

    expect(theirs).toMatchObject({ ok: false, error: { code: "E_CLOSE_REFUSED" } });
    expect(closed).toMatchObject({ ok: true, status: "closed", value: { closed: { targetId: "dt" }, openedBy: "this-server" } });
    expect(otherCommands.filter((c) => c.method === "Target.closeTarget")).toHaveLength(1);
  }, 15_000);

  it("picks the panel by title and the inspected tab by url", async () => {
    const p = project();
    cdpTargets = [
      { id: "a", type: "page", url: "https://example.com/", title: "Example" },
      { id: "b", type: "page", url: "https://news.example.org/", title: "News" },
    ];

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "devtools", panel: "Second", url: "news.example" }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.inspected.targetId).toBe("b");
    expect(result.value.panel.title).toBe("Second");
    expect(result.value.panel.url).toBe(`chrome-extension://${p.id}/devtools/second.html`);
  });

  it("answers surface-did-not-open with the registered titles when the asked panel never registers", async () => {
    const p = project();
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "devtools", panel: "Nope", timeout: 700 }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("surface-did-not-open");
    expect(result.error.code).toBe("E_SURFACE_DID_NOT_OPEN");
    expect(result.error.message).toContain("Live, Second");
    expect(result.hint).toContain('No panel is titled "Nope"');
    expect(result.value.devtoolsTargetId).toBe("dt");
  }, 15_000);

  it("says the devtools page registered nothing when no panel of the extension appears", async () => {
    const p = project();
    panelRegisters = false;
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "devtools", timeout: 700 }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("surface-did-not-open");
    expect(result.error.message).toContain("devtools/index.html loaded in it");
    expect(result.hint).toContain("extension_logs_read");
  }, 15_000);

  it("never hands back a frame that was already there when two of the extension's frames sit in DevTools", async () => {
    const p = project();
    showAddsFrame = false;
    cdpTargets = [
      { id: "web", type: "page", url: "https://example.com/", title: "Example" },
      { id: "old-a", type: "iframe", url: `chrome-extension://${p.id}/devtools/second.html`, title: "", parentId: "dt" },
      { id: "old-b", type: "iframe", url: `chrome-extension://${p.id}/injected.html`, title: "", parentId: "dt" },
    ];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools" }));

    expect(result.ok).toBe(true);
    expect(result.value.panel.targetId).toBeNull();
    expect(result.value.panel.url).toBeNull();
    expect(result.warnings.join("\n")).toMatch(/2 frames of this extension sit inside DevTools/);
  }, 15_000);

  it("says the panel registry could not be read instead of 'no panel registered'", async () => {
    const p = project();
    registryThrows = true;
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools", waitMs: 1200 }));

    expect(result.ok).toBe(false);
    expect(result.error.message).toMatch(/registry could not be read .*dynamically imported module/);
    expect(result.hint).toMatch(/did not answer the panel-registry read/);
    expect(result.hint).not.toMatch(/panels\.create/);
  }, 15_000);

  it("does not say the tab was reloaded when the reload failed", async () => {
    const p = project();
    panelRegisters = true;
    reloadRejects = true;
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "devtools", reload: true, waitMs: 3000 }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.reloadedInspected).toBe(false);
    expect(result.warnings.join(" ")).toContain("could not be reloaded");
  }, 20_000);

  it("reloads the inspected tab on request so a panel created on a page event registers", async () => {
    const p = project();
    panelRegisters = "after-reload";
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "devtools", reload: true, waitMs: 12000 }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.panel.title).toBe("Live");
    expect(result.value.reloadedInspected).toBe(true);
    expect(otherCommands).toContainEqual({ method: "Page.reload", sessionId: "session-web" });
  }, 20_000);

  it("waits waitMs for a late panel and, when none comes, points at reload and waitMs", async () => {
    const p = project();
    panelRegisters = false;
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const started = Date.now();
    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "devtools", waitMs: 900 }),
    );

    expect(Date.now() - started).toBeGreaterThanOrEqual(850);
    expect(result.status).toBe("surface-did-not-open");
    expect(result.hint).toContain("reload: true");
    expect(result.hint).toContain("waitMs");
    expect(otherCommands.map((c) => c.method)).not.toContain("Page.reload");
  }, 15_000);

  it("1829: refuses at once, without opening DevTools or waiting, on a page Chrome runs no devtools page for", async () => {
    const p = project();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
    cdpTargets = [{ id: "ext", type: "page", url: "chrome://extensions/", title: "Extensions" }];

    const alone = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools", panel: "Audit" }));
    cdpTargets = [...cdpTargets, { id: "web", type: "page", url: "https://example.com/", title: "Example" }];
    const asked = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools", panel: "Audit", url: "chrome://extensions" }));

    expect(alone).toMatchObject({ ok: false, status: "no-target", error: { code: "E_NO_TARGET", name: "NoInspectablePage" }, value: { inspected: { targetId: "ext" } } });
    expect(alone.error.message).toContain("DevTools on chrome://extensions/ would never load devtools/index.html: chrome runs an extension's devtools page only for DevTools on a page it may inspect, never on a chrome:// page.");
    const edge = project({ browser: "edge" });
    cdpTargets = [{ id: "ext", type: "page", url: "edge://extensions/", title: "Extensions" }];
    const onEdge = JSON.parse(await open.handler({ projectPath: edge.dir, surface: "devtools", browser: "edge" }));
    expect(onEdge.error.message).toContain("edge runs an extension's devtools page only for DevTools on a page it may inspect, never on an edge:// page.");
    cdpTargets = [{ id: "ext", type: "page", url: "chrome://extensions/", title: "Extensions" }];
    expect(alone.hint).toContain('extension_open {url: "https://example.com"}');
    expect(alone.hint).toContain("extension_dev {startingUrl}");
    expect(alone.hint).not.toContain("reload");
    expect(asked.hint).toBe('Call extension_open {surface: "devtools", url: "https://example.com/", panel: "Audit"} to open DevTools on the web page this session already shows.');
    expect(commands).not.toContain("Target.openDevTools");
  });

  it("refuses on Gecko without touching the protocol, naming what to do instead", async () => {
    const p = project({ browser: "firefox" });

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "devtools", browser: "firefox" }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("unsupported");
    expect(result.error.code).toBe("E_UNSUPPORTED_BROWSER");
    expect(result.error.message).toContain("Target.openDevTools is Chromium's");
    expect(result.hint).toContain("F12");
    expect(commands).toEqual([]);
  });

  it("names the missing devtools_page when the manifest declares none", async () => {
    const p = project({ devtools: false });
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools" }));

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_NO_SURFACE_DOCUMENT");
    expect(result.error.message).toContain("devtools_page");
    expect(commands).toEqual([]);
  });

  it("reports a browser whose protocol lacks Target.openDevTools as a CDP failure, not a missing surface", async () => {
    const p = project();
    openDevToolsSupported = false;
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools" }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("cdp-failed");
    expect(result.error.code).toBe("E_CDP");
    expect(result.error.message).toContain("Target.openDevTools");
  });
});

describe("1767: observe on a devtools open reads the panel, never the inspected page", () => {
  it("observes the panel's own frame target", async () => {
    const p = project();
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools", url: "example.com", observe: true }));

    expect(result.value.panel.targetId).toBe("panel");
    expect(evaluatedIn).toContain("session-panel");
    expect(evaluatedIn.filter((s) => s === "session-web")).toEqual([]);
  }, 15_000);

  it("answers a null observation, not the page, when the panel target is unknown", async () => {
    const p = project();
    showAddsFrame = false;
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/", title: "Example" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "devtools", url: "example.com", observe: true }));

    expect(result.value.panel.targetId).toBeNull();
    expect(result.value.observation).toBeNull();
    expect(result.warnings.join("\n")).toMatch(/inspected page is never read in the panel's place/);
    expect(evaluatedIn.filter((s) => s === "session-web")).toEqual([]);
  }, 15_000);
});

describe("a panel document is reachable as an extension page even though it is an iframe target", () => {
  it("matches iframe targets for an extension url and routes context devtools over CDP on MV3", async () => {
    const p = project();
    cdpTargets = [
      { id: "web", type: "page", url: "https://example.com/", title: "Example" },
      { id: "panel", type: "iframe", url: `chrome-extension://${p.id}/devtools/panel.html`, title: "", parentId: "dt" },
      { id: "dt", type: "page", url: "devtools://devtools/bundled/devtools_app.html", title: "DevTools" },
    ];

    const matches = await cdpExtensionPage.findExtensionPageTargets(
      9222,
      `chrome-extension://${p.id}/devtools/panel.html`,
    );

    expect(matches.map((t) => t.targetId)).toEqual(["panel"]);
    expect(evalTool.wantsExtensionPageOverCdp(p.dir, "chrome", "devtools", undefined)).toBe(true);
    expect(open.surfaceDocument(p.dir, "chrome", "devtools")).toBe("devtools/index.html");
  });
});
