import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { readyContract } from "./fixtures/engine-answers";
import { unpackedExtensionId } from "../lib/extension-identity";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";

import type * as TimersModule from "node:timers/promises";
import type * as ActModule from "../lib/act";
import type * as BridgeTabsModule from "../lib/bridge-tabs";
import type * as CdpPortModule from "../lib/cdp-port";
import type * as CdpExtensionPageModule from "../lib/cdp-extension-page";
import type * as RdpModule from "../lib/rdp";

let quickSleeps = false;
const sleeps: number[] = [];
vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof TimersModule>();

  return {
    ...actual,
    setTimeout: <T>(ms: number, value?: T) => {
      sleeps.push(ms);

      return actual.setTimeout(quickSleeps ? Math.min(ms, 5) : ms, value);
    },
  };
});

const actCalls: string[][] = [];
let attachedId = "";
let engineReply: (cli: string[]) => string = (cli) =>
  envelope({ ok: true, command: "extension_open", status: "ok", value: { opened: cli[1] } });
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      actCalls.push(cli);

      return engineReply(cli);
    },
  };
});

const bridgeNavigations: string[] = [];
vi.mock("../lib/bridge-tabs", async (importOriginal) => {
  const actual = await importOriginal<typeof BridgeTabsModule>();

  return {
    ...actual,
    resolveBridgeBaseUrl: async () => "moz-extension://abc/",
    navigateToUrlViaBridge: async (_p: string, _b: string, url: string) => {
      bridgeNavigations.push(url);

      return envelope({ ok: true, command: "extension_open", status: "navigated", value: { url, created: true } });
    },
  };
});

let rdpTabs: RdpModule.RdpTab[] | null = null;
let addonViews: Array<{ viewType: string }> | null = null;
const parentSleeps: number[] = [];
const toolbarActions: Array<{ focused: boolean }> = [];
let toolbarActionShowsPopup = true;
vi.mock("../lib/rdp", async (importOriginal) => {
  const actual = await importOriginal<typeof RdpModule>();

  return {
    ...actual,
    rdpListTabs: async (port: number) => rdpTabs ?? actual.rdpListTabs(port),
    rdpEvaluateInParentProcess: async (_port: number, options: { expression: string }) => {
      if (addonViews === null) return { ok: false, name: "Unsupported", message: "this Firefox build exposes no parent-process descriptor over the debugger protocol" };

      const extension = { views: new Set(addonViews) };
      const frontWindow = {
        focused: false,
        focus() {
          this.focused = true;
        },
      };
      const toolbarAction = {
        triggerAction: (win: typeof frontWindow) => {
          toolbarActions.push({ focused: win.focused });
          if (toolbarActionShowsPopup && addonViews) addonViews = [...addonViews, { viewType: "popup" }];
        },
      };
      const context = vm.createContext({
        WebExtensionPolicy: { getByID: () => ({ extension }), getByHostname: () => ({ extension }) },
        Services: { wm: { getMostRecentWindow: () => frontWindow } },
        ChromeUtils: {
          importESModule: () => ({
            setTimeout: (resolve: () => void, ms: number) => {
              parentSleeps.push(ms);
              resolve();
            },
            ExtensionParent: { apiManager: { global: { browserActionFor: () => toolbarAction } } },
          }),
        },
      });

      return { ok: true, value: await (vm.runInContext(options.expression, context) as Promise<unknown>) };
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }) };
});

const backgroundEvals: string[] = [];
let backgroundAnswer: (expression: string, targetId?: string) => { ok: true; value: unknown } | { ok: false; message: string; thrown: boolean } = () => ({ ok: true, value: { windowId: 7 } });
vi.mock("../lib/cdp-extension-page", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpExtensionPageModule>();

  return {
    ...actual,
    evaluateOnExtensionPage: async (_port: number, targetId: string, expression: string) => {
      backgroundEvals.push(targetId);

      return backgroundAnswer(expression, targetId);
    },
  };
});

let frontmost: { app: string; pid: number | null } | { unavailable: string } = { app: "Google Chrome", pid: process.pid };
const appActivations: number[] = [];
vi.mock("../lib/frontmost-window", () => ({
  readFrontmostApp: () => frontmost,
  activateAppByPid: (pid: number) => {
    appActivations.push(pid);

    return { failed: "not in tests" };
  },
}));

let browserProduct = "Chrome/151.0.7922.71";
let browserUserAgent = "Mozilla/5.0 Chrome/151.0.0.0 Safari/537.36";
type Target = { id: string; type: string; url: string; title?: string };
let cdpTargets: Target[] = [];
let afterLanding: ((targets: Target[]) => Target[]) | null = null;
const createdTabs: string[] = [];
type TabTarget = { targetId: string; type: "tab"; url: string; embedderData?: { tabActive: boolean; tabStripIndex: number }; windowId: number };
let tabTargets: TabTarget[] = [];
const browserCalls: Array<[string, Record<string, unknown> | undefined]> = [];
let triggerRefusal: string | null = null;
vi.mock("../lib/cdp", () => {
  class CDPClient {
    static async discoverTargets() {
      return cdpTargets;
    }
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:9222/devtools/browser/x";
    }
    static async discoverBrowserVersion() {
      return browserProduct;
    }
    static async discoverUserAgent() {
      return browserUserAgent;
    }
    connect = async () => undefined;
    async attachToTarget(id: string) {
      attachedId = id;

      return "session-1";
    }
    enableDomains = async () => undefined;
    async navigate(_s: string, url: string) {
      cdpTargets = cdpTargets.map((t) => (t.id === attachedId ? { ...t, url } : t));
    }
    async evaluate() {
      return null;
    }
    async sendCommand(method: string, params?: Record<string, unknown>) {
      if (method === "Target.getTargets") return { targetInfos: tabTargets };
      if (method === "Browser.getWindowForTarget") return { windowId: tabTargets.find((t) => t.targetId === params?.targetId)?.windowId };

      if (method === "Target.closeTarget") {
        browserCalls.push([method, params]);
        cdpTargets = cdpTargets.filter((t) => t.id !== params?.targetId);

        return {};
      }

      if (method === "Target.activateTarget" || method === "Extensions.triggerAction" || method === "Page.bringToFront") {
        browserCalls.push([method, params]);
        if (method === "Extensions.triggerAction" && triggerRefusal) throw new Error(triggerRefusal);

        return {};
      }

      if (method === "Target.createTarget") {
        const url = String(params?.url ?? "");
        createdTabs.push(url);
        cdpTargets = [...cdpTargets, { id: "created", type: "page", url }];

        if (afterLanding) {
          const swap = afterLanding;
          setTimeout(() => {
            cdpTargets = swap(cdpTargets);
          }, 150);
        }

        return { targetId: "created" };
      }

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const shotCalls: Array<Record<string, unknown>> = [];
let shotReply: () => string = () => JSON.stringify({ ok: false, command: "extension_screenshot", status: "capture-failed", error: { code: "E_CAPTURE_FAILED", message: "the browser did not hand back an image" } });
const open = await import("../tools/open");
const { provideSurfaceCapture } = await import("../lib/surface-capture");

provideSurfaceCapture(async (args) => {
  shotCalls.push({ ...args });

  return shotReply();
});

const { targetNotFound } = await import("../lib/target-pick");
const { recordToolbarClick, reloadEndedGrantWarning } = await import("../lib/active-tab-grant");
const { readSurfaceTargets, rememberOpenedSurface } = await import("../lib/surface-targets");

const dirs: string[] = [];

function project(browser = "chrome", permissions?: string[], hosts?: string[]): { dir: string; id: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-open-headless-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  const manifest =
    browser === "firefox"
      ? {
          manifest_version: 2,
          name: "F",
          browser_action: { default_popup: "action/index.html" },
          options_ui: { page: "options.html" },
        }
      : {
          manifest_version: 3,
          name: "F",
          action: { default_popup: "action/index.html" },
          options_ui: { page: "options.html" },
          ...(permissions ? { permissions } : {}),
          ...(hosts ? { host_permissions: hosts } : {}),
        };
  fs.writeFileSync(path.join(dir, "src", "manifest.json"), JSON.stringify(manifest));
  const distPath = path.join(dir, "dist", browser);
  fs.mkdirSync(distPath, { recursive: true });
  fs.writeFileSync(path.join(distPath, "manifest.json"), JSON.stringify(manifest));
  const readyDir = path.join(dir, "dist", "extension-js", browser);
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(path.join(readyDir, "ready.json"), JSON.stringify(readyContract("dev", "chrome", { distPath })));

  return { dir, id: unpackedExtensionId(distPath) };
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
  for (const key of ["EXTENSION_HEADLESS", "EXTENSION_BROWSER_FLAGS"]) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }

  vi.unstubAllEnvs();
  actCalls.length = 0;
  sleeps.length = 0;
  backgroundEvals.length = 0;
  backgroundAnswer = () => ({ ok: true, value: { windowId: 7 } });
  createdTabs.length = 0;
  bridgeNavigations.length = 0;
  cdpTargets = [];
  tabTargets = [];
  shotCalls.length = 0;
  shotReply = () => JSON.stringify({ ok: false, command: "extension_screenshot", status: "capture-failed", error: { code: "E_CAPTURE_FAILED", message: "the browser did not hand back an image" } });
  browserCalls.length = 0;
  appActivations.length = 0;
  frontmost = { app: "Google Chrome", pid: process.pid };
  triggerRefusal = null;
  afterLanding = null;
  browserProduct = "Chrome/151.0.7922.71";
  browserUserAgent = "Mozilla/5.0 Chrome/151.0.0.0 Safari/537.36";
  engineReply = (cli) =>
    envelope({ ok: true, command: "extension_open", status: "ok", value: { opened: cli[1] } });

  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("extension_open reads headlessness off the browser, not the environment", () => {
  it("renders the popup as a tab in a browser this server did not launch, without asking the engine, and says why no click was sent", async () => {
    const p = project();
    browserProduct = "HeadlessChrome/151.0.7922.71";
    cdpTargets = [{ id: "watched", type: "page", url: "https://example.com/" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("navigated");
    expect(result.value.renderedAsTab.surface).toBe("popup");
    expect(createdTabs).toEqual([`chrome-extension://${p.id}/action/index.html`]);
    expect(actCalls).toEqual([]);
    expect(result.value.granted).toBe(false);
    expect(result.warnings.join(" ")).toContain("started outside this server");
  });

  it("says a popup opened without the click brings no grant of its own yet may use the tab's grant from an earlier click", async () => {
    const p = project("chrome", ["activeTab", "scripting"]);
    browserProduct = "HeadlessChrome/151.0.7922.71";
    cdpTargets = [{ id: "watched", type: "page", url: "https://example.com/" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" }));
    const warnings = result.warnings.join(" ");

    expect(result.ok).toBe(true);
    expect(warnings).toContain("This extension declares activeTab, which the browser grants only when the person clicks the extension's toolbar button");
    expect(warnings).toContain("host-gated calls on the page fail unless the tab still holds a grant from an earlier click by the person, which lasts until that tab navigates or closes.");
    expect(warnings).not.toContain("fail here too");
    expect(warnings).toContain('When one fails here (chrome.scripting.executeScript, tabs.captureVisibleTab), ask the person to click the extension\'s toolbar button');
    expect(warnings).not.toContain("nothing this server does can grant it");

    recordToolbarClick(p.dir, "chrome", new Date("2026-12-06T12:00:00.000Z"));
    const clicked = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" })).warnings.join(" ");

    expect(clicked).toContain("this session saw a toolbar click at 2026-12-06T12:00:00.000Z, and that grant holds on the tab clicked until it navigates or closes, so host-gated calls there work unless it has since.");
  });

  it.each([
    ["<all_urls>, page unknown", ["<all_urls>"], [], null],
    ["a pattern for the active page", ["https://example.com/*"], ["https://example.com/a"], null],
    ["a pattern for another site", ["https://other.example/*"], ["https://example.com/a"], "calls on the page fail unless the tab still holds a grant"],
    ["a narrow pattern, page unknown", ["https://other.example/*"], [], "fail unless the browser granted the manifest's host permission for that page (https://other.example/*) or the tab still holds a grant"],
  ])("1595: warns of a missing activeTab grant only where host permissions leave the page out: %s", async (_case, hosts, pages, said) => {
    const p = project("chrome", ["activeTab", "scripting"], hosts);
    browserProduct = "HeadlessChrome/151.0.7922.71";
    tabTargets = pages.map((url, i) => ({ targetId: `t${i}`, type: "tab" as const, url, embedderData: { tabActive: true, tabStripIndex: i }, windowId: 7 }));

    const warnings = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" })).warnings.join(" ");

    if (said) expect(warnings).toContain(said);
    else expect(warnings).not.toContain("activeTab");
  });

  it("does the same for options", async () => {
    const p = project();
    browserProduct = "HeadlessChrome/151.0.7922.71";

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "options" }));

    expect(result.ok).toBe(true);
    expect(result.value.renderedAsTab.surface).toBe("options");
    expect(actCalls).toEqual([]);
  });

  it("reads new headless off the User-Agent when the Browser field still says Chrome", async () => {
    const p = project();
    browserProduct = "Chrome/151.0.7922.71";
    browserUserAgent = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.0.0 Safari/537.36";
    cdpTargets = [{ id: "watched", type: "page", url: "https://example.com/" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "options" }));

    expect(result.ok).toBe(true);
    expect(result.value.renderedAsTab.surface).toBe("options");
    expect(actCalls).toEqual([]);
    expect(result.warnings.join(" ")).toContain("reports itself headless");
  });
});

describe("extension_open falls back to the tab route on any window refusal, however the session was launched", () => {
  it.each([
    ["a headed session started by extension_start", false, /ask the person to click the extension's toolbar icon in the browser window this session already shows/, /replace: true|headless: false/],
    ["a headless session started by extension_start", true, /call extension_start again with headless: false and replace: true[^.]* and click the toolbar icon\./, /extension_dev/],
  ])("names the real-window route that fits %s, never the other launcher or a relaunch it does not need", async (_label, headless, says, never) => {
    const p = project();
    cdpTargets = [{ id: "watched", type: "page", url: "https://example.com/" }];
    registerSession({ pid: process.pid, browser: "chrome", projectPath: p.dir, command: "start", headless });

    try {
      const warning = (JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" })) as { warnings: string[] }).warnings.join(" ");

      expect(warning).toMatch(says);
      expect(warning).not.toMatch(never);
    } finally {
      removeSession(p.dir, "chrome");
      removeSessionMarker(p.dir, "chrome");
    }
  });

  it("renders the options page as a tab when the engine says opened but no document ever appears", async () => {
    const p = project();
    cdpTargets = [{ id: "watched", type: "page", url: "https://example.com/" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "options" }));

    expect(result.ok).toBe(true);
    expect(result.value.renderedAsTab.surface).toBe("options");
    expect(createdTabs).toEqual([`chrome-extension://${p.id}/options.html`]);
    expect(result.warnings.join(" ")).toContain("no document for it appeared within 3s");
    expect(result.value.engineResult).toBeTruthy();
  }, 15_000);

  it("renders a Gecko popup as a tab with Gecko wording when the browser cannot open it programmatically", async () => {
    const p = project("firefox");
    engineReply = () =>
      envelope({
        ok: false,
        command: "extension_open",
        status: "failed",
        error: { code: "E_NOT_IMPLEMENTED", name: "Unsupported", message: "openPopup: Popup is disabled" },
      });

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, browser: "firefox", surface: "popup" }),
    );

    expect(result.ok).toBe(true);
    expect(bridgeNavigations).toEqual(["moz-extension://abc/action/index.html"]);
    expect(result.warnings.join(" ")).toContain("The engine refused to open the popup on firefox");
    expect(result.warnings.join(" ")).not.toMatch(/cannot open the popup programmatically/);
    expect(result.warnings.join(" ")).not.toContain("Chromium");
  });

  it("1840: names the person's click once on a Firefox popup copy and toolbarClick refusal when the popup can ask for a permission, and nothing without one", async () => {
    const limit = "On Firefox no tool clicks in the popup with user input, and a script click's permissions.request is refused (\"may only be called from a user input handler\"), so a person clicks it in the session's window.";
    const asks = project("firefox");
    const plain = project("firefox");
    const built = path.join(asks.dir, "dist", "firefox", "manifest.json");
    fs.writeFileSync(built, JSON.stringify({ ...JSON.parse(fs.readFileSync(built, "utf8")), optional_permissions: ["https://*/*"] }));
    engineReply = () => envelope({ ok: false, command: "extension_open", status: "failed", error: { code: "E_NOT_IMPLEMENTED", name: "Unsupported", message: "openPopup: Popup is disabled" } });

    const copy = JSON.parse(await open.handler({ projectPath: asks.dir, browser: "firefox", surface: "popup" }));
    const refused = JSON.parse(await open.handler({ projectPath: asks.dir, browser: "firefox", surface: "popup", toolbarClick: true }));

    expect(copy.value.renderedAsTab.surface).toBe("popup");
    expect(copy.warnings.filter((w: string) => w === limit)).toHaveLength(1);
    expect(refused.status).toBe("toolbar-click-refused");
    expect(refused.hint.endsWith(` ${limit}`)).toBe(true);

    for (const call of [{ surface: "popup" }, { surface: "popup", toolbarClick: true }]) {
      expect(JSON.stringify(JSON.parse(await open.handler({ projectPath: plain.dir, browser: "firefox", ...call }))), JSON.stringify(call)).not.toContain("user input handler");
    }

    const route = `${limit} To test the granted state without that click, call extension_open with grantPermissions, which runs no handler.`;

    const said = async (extra: { customProfile?: boolean }) => {
      registerSession({ pid: process.pid, browser: "firefox", projectPath: asks.dir, command: "dev", headless: false, ...extra });

      try {
        return (JSON.parse(await open.handler({ projectPath: asks.dir, browser: "firefox", surface: "popup" })).warnings as string[]).filter((w) => w.includes("user input handler"));
      } finally {
        removeSession(asks.dir, "firefox");
        removeSessionMarker(asks.dir, "firefox");
      }
    };

    expect(await said({})).toEqual([route]);
    expect(await said({ customProfile: true })).toEqual([limit]);
  });

  it("1844: names the person's click once on a Firefox popup the engine opened but could not confirm, and on an asTab copy", async () => {
    const asks = project("firefox");
    const plain = project("firefox");
    const built = path.join(asks.dir, "dist", "firefox", "manifest.json");
    fs.writeFileSync(built, JSON.stringify({ ...JSON.parse(fs.readFileSync(built, "utf8")), optional_permissions: ["https://*/*"] }));

    for (const dir of [asks.dir, plain.dir]) {
      const ready = path.join(dir, "dist", "extension-js", "firefox", "ready.json");
      fs.writeFileSync(ready, JSON.stringify({ ...JSON.parse(fs.readFileSync(ready, "utf8")), rdpPort: 6000 }));
    }

    const once = (warnings: string[]) => warnings.filter((w) => w.includes("user input handler")).length;
    rdpTabs = [{ actor: "tab1", url: "https://example.com/", title: "Example" }];

    try {
      const opened = JSON.parse(await open.handler({ projectPath: asks.dir, browser: "firefox", surface: "popup" }));
      const copy = JSON.parse(await open.handler({ projectPath: asks.dir, browser: "firefox", surface: "popup", asTab: true }));
      const none = JSON.parse(await open.handler({ projectPath: plain.dir, browser: "firefox", surface: "popup" }));

      expect(opened.value.confirmed).toBe(false);
      expect(opened.warnings.join(" ")).toContain("the debugger (RDP) tab list shows tabs, never a toolbar popup panel");
      expect(once(opened.warnings)).toBe(1);
      expect(copy.value.renderedAsTab.surface).toBe("popup");
      expect(once(copy.warnings)).toBe(1);
      expect(none.value.confirmed).toBe(false);
      expect(JSON.stringify(none)).not.toContain("user input handler");
    } finally {
      rdpTabs = null;
    }
  });

  it("1853: points an asTab copy on Firefox at extension_eval only when the session allows eval", async () => {
    const p = project("firefox");

    const hintWith = async (allowEval: boolean): Promise<string> => {
      registerSession({ pid: process.pid, browser: "firefox", projectPath: p.dir, command: "dev", allowEval });

      try {
        return JSON.parse(await open.handler({ projectPath: p.dir, browser: "firefox", surface: "popup", asTab: true })).hint;
      } finally {
        removeSession(p.dir, "firefox", process.pid);
        removeSessionMarker(p.dir, "firefox", process.pid);
      }
    };

    const refused = await hintWith(false);
    expect(refused).not.toContain("extension_eval");
    expect(refused).toContain("Running code in it needs a session started with allowEval: true.");
    expect(await hintWith(true)).toContain("To run code in it, call extension_eval with context: 'popup'");
  });

  it("1845: names the toolbar popup behind the engine's alreadyOpen on Firefox, never the tab copy", async () => {
    const p = project("firefox");
    const ready = path.join(p.dir, "dist", "extension-js", "firefox", "ready.json");
    const built = path.join(p.dir, "dist", "firefox", "manifest.json");
    fs.writeFileSync(ready, JSON.stringify({ ...JSON.parse(fs.readFileSync(ready, "utf8")), rdpPort: 6000 }));
    fs.writeFileSync(built, JSON.stringify({ ...JSON.parse(fs.readFileSync(built, "utf8")), optional_permissions: ["https://*/*"] }));
    rdpTabs = [{ actor: "tab3", url: "moz-extension://abc/action/index.html", title: "Copy" }];
    engineReply = (cli) =>
      envelope({ ok: true, command: "extension_open", status: "ok", value: cli[1] === "action" ? { triggered: "popup", manifestKey: "browser_action", alreadyOpen: true } : { opened: "popup", alreadyOpen: true } });

    vi.useFakeTimers();

    try {
      for (const surface of ["action", "popup"]) {
        const result = JSON.parse(await open.handler({ projectPath: p.dir, browser: "firefox", surface }));

        expect(result.value).toMatchObject({ alreadyOpen: true, confirmed: true });
        expect(result.value.surfaceTarget).toBeUndefined();
        expect(result.hint).toContain("alreadyOpen is the toolbar popup, not a tab copy of action/index.html");
        expect(result.hint).toContain("No click was sent and nothing was reopened");
        expect(result.hint).toContain("context: 'popup'");
        expect(result.warnings.filter((w: string) => w.includes("user input handler"))).toHaveLength(1);
      }
    } finally {
      vi.useRealTimers();
      rdpTabs = null;
    }
  });

  it("1847: confirms a fresh Firefox popup and action open by the add-on's popup view count, never by a tab copy", async () => {
    const p = project("firefox");
    const ready = path.join(p.dir, "dist", "extension-js", "firefox", "ready.json");
    const built = path.join(p.dir, "dist", "firefox", "manifest.json");
    fs.writeFileSync(ready, JSON.stringify({ ...JSON.parse(fs.readFileSync(ready, "utf8")), rdpPort: 6000 }));
    fs.writeFileSync(built, JSON.stringify({ ...JSON.parse(fs.readFileSync(built, "utf8")), optional_permissions: ["https://*/*"] }));
    rdpTabs = [{ actor: "tab3", url: "moz-extension://abc/action/index.html", title: "Copy" }];
    engineReply = (cli) =>
      envelope({ ok: true, command: "extension_open", status: "ok", value: cli[1] === "action" ? { triggered: "popup", manifestKey: "action" } : { opened: "popup" } });

    const openAs = async (surface: string) => JSON.parse(await open.handler({ projectPath: p.dir, browser: "firefox", surface }));
    const once = (result: { warnings?: string[] }) => (result.warnings ?? []).filter((w) => w.includes("user input handler")).length;

    vi.useFakeTimers();

    try {
      for (const surface of ["popup", "action"]) {
        addonViews = [{ viewType: "popup" }, { viewType: "tab" }];
        const shown = await openAs(surface);

        expect(shown.value).toMatchObject({ confirmed: true });
        expect(shown.value.surfaceTarget).toBeUndefined();
        expect(shown.value.confirmation).toContain("Firefox counts 1 popup view of this extension open");
        expect(JSON.stringify(shown)).not.toContain("could not confirm");
        expect(once(shown)).toBe(1);

        addonViews = [{ viewType: "tab" }];
        parentSleeps.length = 0;
        const closed = await openAs(surface);

        expect(closed.value).toMatchObject({ confirmed: false });
        expect(closed.value.confirmation).toContain("Firefox counted no popup view of this extension within 1s");
        expect(closed.value.surfaceTarget).toBeUndefined();
        expect(parentSleeps.reduce((sum, ms) => sum + ms, 0)).toBe(1_000);
        expect(once(closed)).toBe(1);

        addonViews = null;
        const unread = await openAs(surface);

        expect(unread.value).toMatchObject({ confirmed: false });
        expect(unread.value.surfaceTarget).toBeUndefined();
        expect(unread.warnings.join(" ")).toContain("the debugger (RDP) tab list shows tabs, never a toolbar popup panel");
        expect(unread.warnings.join(" ")).toContain("extension_dom_snapshot context: 'popup'");
        expect(once(unread)).toBe(1);
      }
    } finally {
      vi.useRealTimers();
      rdpTabs = null;
      addonViews = null;
    }
  });

  it("quotes the engine's refusal when a Gecko browser gets the Chromium gesture text, with no stale engine story", async () => {
    const p = project("firefox");
    engineReply = () =>
      envelope({
        ok: false,
        command: "extension_open",
        status: "refused",
        error: {
          code: open.E_USER_GESTURE_REQUIRED,
          name: "UserGestureRequired",
          message: "Chromium opens the popup only in response to a user gesture, so extension open popup can't open it from the command line.",
        },
      });

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, browser: "zen", surface: "popup" }),
    );

    expect(result.ok).toBe(true);
    expect(bridgeNavigations).toEqual(["moz-extension://abc/action/index.html"]);
    expect(result.warnings.join(" ")).toContain("The engine refused to open the popup on zen before asking the browser");
  });
});

describe("extension_open on a headed Firefox popup refused for an inactive window", () => {
  const refuseInactive = () =>
    envelope({
      ok: false,
      command: "extension_open",
      status: "failed",
      error: {
        code: "E_HEADED_WINDOW_REQUIRED",
        name: "Unsupported",
        message: "openPopup: Cannot show popup for an inactive window, only for the currently focused window.",
        engine: "firefox",
      },
      hint: "Run extension_doctor to check the browser window.",
    });

  function headedFirefox(p: { dir: string }): () => void {
    registerSession({ pid: process.pid, browser: "firefox", projectPath: p.dir, command: "dev", headless: false });

    return () => {
      removeSession(p.dir, "firefox");
      removeSessionMarker(p.dir, "firefox");
    };
  }

  it("focuses the window through a background windows.update and opens the real popup", async () => {
    const p = project("firefox");
    const done = headedFirefox(p);
    let opens = 0;
    engineReply = (cli) =>
      cli[0] === "eval"
        ? envelope({ ok: true, command: "extension_open", status: "ok", value: { windowId: 3 } })
        : ++opens === 1
          ? refuseInactive()
          : envelope({ ok: true, command: "extension_open", status: "ok", value: { opened: "popup" } });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, browser: "firefox", surface: "popup" }));

      expect(actCalls.map((cli) => cli[0])).toEqual(["open", "eval", "open"]);
      expect(actCalls[1].join(" ")).toContain("windows.update");
      expect(result.ok).toBe(true);
      expect(bridgeNavigations).toEqual([]);
      expect(result.warnings.join(" ")).toContain("Firefox refused the popup at first because no browser window had the focus");
      expect(result.warnings.join(" ")).toContain("(window 3)");
    } finally {
      done();
    }
  });

  it("renders the popup as a tab and names the person's click when the window cannot be focused", async () => {
    const p = project("firefox");
    const done = headedFirefox(p);
    engineReply = (cli) =>
      cli[0] === "eval"
        ? envelope({ ok: false, command: "extension_open", status: "eval-disabled", error: { code: "E_EVAL_DISABLED", name: "EvalDisabled", message: "eval is disabled for this session" } })
        : refuseInactive();

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, browser: "firefox", surface: "popup" }));
      const warnings = result.warnings.join(" ");

      expect(result.ok).toBe(true);
      expect(bridgeNavigations).toEqual(["moz-extension://abc/action/index.html"]);
      expect(warnings).toContain("could not focus the session's window to try again");
      expect(warnings).toContain("eval is disabled for this session");
      expect(warnings).toContain("ask the person to click the extension's toolbar button in the session's window");
    } finally {
      done();
    }
  });

  it("names an open panel as the cause when the retry after focus is refused, and asks only once more", async () => {
    const p = project("firefox");
    const done = headedFirefox(p);
    let opens = 0;
    engineReply = (cli) =>
      cli[0] === "eval"
        ? envelope({ ok: true, command: "extension_open", status: "ok", value: { windowId: 3 } })
        : ++opens === 1
          ? refuseInactive()
          : envelope({
              ok: false,
              command: "extension_open",
              status: "failed",
              error: { code: "E_OPEN_FAILED", name: "Error", message: "openPopup() cannot be called while another panel is open", engine: "firefox" },
            });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, browser: "firefox", surface: "popup" }));
      const warnings = result.warnings.join(" ");

      expect(actCalls.map((cli) => cli[0]).filter((verb) => verb !== "inspect")).toEqual(["open", "eval", "open"]);
      expect(result.ok).toBe(true);
      expect(bridgeNavigations).toEqual(["moz-extension://abc/action/index.html"]);
      expect(warnings).toContain("another popup or panel was already open in the session's window");
      expect(warnings).toContain("close the open popup or panel");
    } finally {
      done();
    }
  });
});

describe("extension_open refuses a page the browser swapped for its own error page", () => {
  it("reports navigate-blocked with the browser's title instead of navigated", async () => {
    const p = project();
    cdpTargets = [{ id: "watched", type: "page", url: "https://example.com/" }];
    afterLanding = (targets) =>
      targets.map((t) =>
        t.id === "created"
          ? { ...t, url: "chrome-error://chromewebdata/", title: "This page has been blocked by Microsoft Edge" }
          : t,
      );

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "popup", asTab: true }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("navigate-blocked");
    expect(result.error.name).toBe("PageBlocked");
    expect(result.error.message).toContain("blocked by Microsoft Edge");
    expect(result.value.target.url).toBe("chrome-error://chromewebdata/");
  }, 15_000);

  it("still answers navigated when the page stays", async () => {
    const p = project();
    cdpTargets = [{ id: "watched", type: "page", url: "https://example.com/" }];

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", asTab: true }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("navigated");
  });
});

describe("a session tool answer after a source edit reloaded an activeTab extension", () => {
  const reloaded = (dir: string, reloadedAt: string, reloadKind = "full", reloadLabel = "extension"): void =>
    fs.writeFileSync(
      path.join(dir, "dist", "extension-js", "chrome", "ready.json"),
      JSON.stringify(readyContract("dev", "chrome", { distPath: path.join(dir, "dist", "chrome"), runId: `run-${path.basename(dir)}`, reloadedAt, reloadKind, reloadLabel })),
    );

  it("keeps quiet on a popup page reload, says ended only for a runtime restart, and says may for content or an unknown kind", () => {
    const p = project("chrome", ["activeTab", "scripting"]);
    const ask = (): string | undefined => reloadEndedGrantWarning("extension_open", { projectPath: p.dir, browser: "chrome" });

    reloaded(p.dir, "2026-10-05T12:00:05.000Z", "page", "popup page (src/action/index.html)");
    expect(ask()).toBeUndefined();

    reloaded(p.dir, "2026-10-05T12:00:06.000Z", "background", "service_worker");
    expect(ask()).toContain("(a background reload: service_worker), so any activeTab grant a toolbar click gave before then has ended.");

    reloaded(p.dir, "2026-10-05T12:00:07.000Z", "content", "content_script");
    const content = ask();
    expect(content).toContain("(a content reload: content_script), which may have restarted it and ended any activeTab grant");
    expect(content).not.toContain("has ended");

    reloaded(p.dir, "2026-10-05T12:00:08.000Z", "module-swap");
    const unknown = ask();
    expect(unknown).toContain("(a module-swap reload: extension), which may have restarted it");
    expect(unknown).not.toContain("has ended");
  });

  it("says once that the reload ended the person's grant, and nothing for a reload from before this run or without activeTab", () => {
    const p = project("chrome", ["activeTab", "scripting"]);
    reloaded(p.dir, "2026-10-05T12:00:05.000Z");

    const said = reloadEndedGrantWarning("extension_eval", { projectPath: p.dir, browser: "chrome" });

    expect(said).toContain("The extension reloaded at 2026-10-05T12:00:05.000Z after a source edit (a full reload: extension), so any activeTab grant a toolbar click gave before then has ended.");
    expect(said).toContain("ask the person to click the extension's toolbar button on that tab again");
    expect(reloadEndedGrantWarning("extension_open", { projectPath: p.dir, browser: "chrome" })).toBeUndefined();

    reloaded(p.dir, "2026-10-05T12:00:09.000Z");
    expect(reloadEndedGrantWarning("extension_screenshot", { projectPath: p.dir, browser: "chrome" })).toContain("reloaded at 2026-10-05T12:00:09.000Z");

    const before = project("chrome", ["activeTab"]);
    reloaded(before.dir, "2026-10-05T11:59:00.000Z");
    expect(reloadEndedGrantWarning("extension_open", { projectPath: before.dir, browser: "chrome" })).toBeUndefined();

    const covered = project("chrome", ["activeTab"], ["<all_urls>"]);
    reloaded(covered.dir, "2026-10-05T12:00:05.000Z");
    expect(reloadEndedGrantWarning("extension_open", { projectPath: covered.dir, browser: "chrome" })).toBeUndefined();

    const hostOnly = project("chrome", ["scripting"]);
    reloaded(hostOnly.dir, "2026-10-05T12:00:05.000Z");
    expect(reloadEndedGrantWarning("extension_inspect", { projectPath: hostOnly.dir, browser: "chrome" })).toBeUndefined();
  });
});

describe("extension_open toolbarClick simulates the toolbar click on Chromium", () => {
  const web = (targetId: string, url: string, tabActive: boolean, tabStripIndex: number, windowId = 7): TabTarget => ({
    targetId,
    type: "tab",
    url,
    embedderData: { tabActive, tabStripIndex },
    windowId,
  });

  function launched(p: { dir: string }, browser = "chrome", extra: { customProfile?: boolean; headless?: boolean; allowEval?: boolean } = {}): () => void {
    registerSession({ pid: process.pid, browser, projectPath: p.dir, command: "dev", headless: true, ...extra });

    return () => {
      removeSession(p.dir, browser);
      removeSessionMarker(p.dir, browser);
    };
  }

  it("fires Chrome's toolbar action on the active web tab and answers the popup window, labeled as simulated", async () => {
    const p = project("chrome", ["activeTab", "scripting"]);
    const done = launched(p);
    tabTargets = [web("welcome", `chrome-extension://${p.id}/welcome.html`, false, 0), web("page", "https://example.com/", true, 1)];
    cdpTargets = [
      { id: "page-doc", type: "page", url: "https://example.com/" },
      { id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html`, title: "Popup" },
    ];

    backgroundAnswer = () => ({ ok: true, value: "popup-window" });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true }));
      const warnings = result.warnings.join(" ");

      expect(browserCalls).toEqual([["Extensions.triggerAction", { id: p.id, targetId: "page" }]]);
      expect(appActivations).toEqual([]);
      expect(result.value.foreground).toBeUndefined();

      expect(actCalls).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.value).toMatchObject({ gesture: "simulated-toolbar-click", tab: { targetId: "page-doc" }, pageKind: "popup-window", target: { targetId: "pop" } });
      expect(result.hint).toBe(
        'The real popup closes when Chrome loses focus or the extension reloads, so its target.targetId may be gone by the next call. To read it, call extension_open with surface: "popup", toolbarClick: true and observe: true: that answer carries its text and a screenshot taken while it is open.',
      );

      expect(shotCalls).toEqual([]);
      expect(warnings).toContain("Simulated toolbar click");
      expect(warnings).toContain("a store user still clicks the button themselves");
      expect(warnings).not.toContain("This extension declares activeTab");
    } finally {
      done();
    }
  });

  it("raises the session's window before the click only when toolbarClick asks with foreground: true, and says so", async () => {
    const p = project("chrome", ["activeTab", "scripting"]);
    const done = launched(p, "chrome", { headless: false });
    tabTargets = [web("page", "https://example.com/", false, 1)];
    cdpTargets = [
      { id: "page-doc", type: "page", url: "https://example.com/" },
      { id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html`, title: "Popup" },
    ];

    backgroundAnswer = () => ({ ok: true, value: "popup-window" });

    try {
      const plain = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true }));

      expect(browserCalls.map(([method]) => method)).toEqual(["Target.activateTarget", "Extensions.triggerAction"]);
      expect(plain.value.foreground).toBeUndefined();
      expect(plain.warnings.join(" ")).not.toContain("other apps");

      browserCalls.length = 0;
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, foreground: true }));

      expect(browserCalls).toEqual([
        ["Target.activateTarget", { targetId: "page" }],
        ["Target.activateTarget", { targetId: "page-doc" }],
        ["Page.bringToFront", {}],
        ["Extensions.triggerAction", { id: p.id, targetId: "page" }],
      ]);

      expect(result.value.foreground).toEqual({ requested: true, activated: true, windowRaised: true });
      expect(result.warnings[0]).toBe(
        "As foreground: true asked, the session's browser window was raised in front of the person's other apps before the click (Target.activateTarget and Page.bringToFront).",
      );

      browserCalls.length = 0;
      removeSession(p.dir, "chrome");
      registerSession({ pid: process.pid, browser: "chrome", projectPath: p.dir, command: "dev", headless: true });
      const hidden = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, foreground: true }));

      expect(hidden.value.foreground).toMatchObject({ activated: true, windowRaised: false });
      expect(hidden.warnings[0]).toBe(
        "foreground: true asked to raise the session's browser window in front of the person's other apps, but it could not be raised (the session is headless, so there is no window to raise); the click was sent anyway.",
      );

      expect(appActivations).toEqual([]);
    } finally {
      done();
    }
  });

  it("1604: clicks the controlled copy an extension_start session runs, not the dist copy the profile also loaded", async () => {
    const p = project("chrome", ["activeTab"]);
    const copyId = "ahfnlcgcepomkbjegepcaiikekghihnp";
    const ready = path.join(p.dir, "dist", "extension-js", "chrome", "ready.json");
    fs.writeFileSync(ready, JSON.stringify({ ...JSON.parse(fs.readFileSync(ready, "utf8")), command: "preview", extensionId: copyId, extensionIdSource: "browser" }));
    const done = launched(p);
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [
      { id: "old", type: "service_worker", url: `chrome-extension://${p.id}/background.js` },
      { id: "pop", type: "page", url: `chrome-extension://${copyId}/action/index.html` },
    ];

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true }));

      expect(browserCalls[browserCalls.length - 1]).toEqual(["Extensions.triggerAction", { id: copyId, targetId: "page" }]);
      expect(result.value.target.targetId).toBe("pop");
    } finally {
      done();
    }
  });

  it("activates the chrome.tabs id it is given and clicks on that tab's target in its window", async () => {
    const p = project("chrome", ["activeTab"]);
    const done = launched(p);
    tabTargets = [web("other-window", "https://a.example/", true, 1, 9), web("asked", "https://b.example/", false, 1, 7), web("active", "https://c.example/", true, 0, 7)];
    cdpTargets = [
      { id: "asked-doc", type: "page", url: "https://b.example/" },
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js` },
      { id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html` },
    ];

    backgroundAnswer = () => ({ ok: true, value: { windowId: 7, index: 1 } });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, tab: 42 }));

      expect(result.ok).toBe(true);
      expect(browserCalls.map(([, params]) => params?.targetId)).toEqual(["asked", "asked"]);
      expect(result.value.tab).toEqual({ targetId: "asked-doc", url: "https://b.example/" });
    } finally {
      done();
    }
  });

  it.each([
    ["a browser this server did not launch", "chrome", null, "started outside this server"],
    ["a profile the caller named", "chrome", { customProfile: true }, "launched with a profile the caller named"],
    ["a Firefox this server did not launch", "firefox", null, "started outside this server"],
  ])("refuses in %s without clicking", async (_case, browser, session, says) => {
    const p = project(browser, ["activeTab"]);
    const done = session ? launched(p, browser, session) : () => undefined;
    tabTargets = [web("page", "https://example.com/", true, 0)];

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, browser }));

      expect(result.ok).toBe(false);
      expect(result.status).toBe("toolbar-click-refused");
      expect(result.error.message).toContain(says);
      expect(browserCalls).toEqual([]);
    } finally {
      done();
    }
  });

  it("2089: on Firefox clicks the toolbar button through the browser's own toolbar action and counts the popup it opened, never a tab copy", async () => {
    const p = project("firefox");
    const ready = path.join(p.dir, "dist", "extension-js", "firefox", "ready.json");
    fs.writeFileSync(ready, JSON.stringify({ ...JSON.parse(fs.readFileSync(ready, "utf8")), rdpPort: 6000 }));
    const done = launched(p, "firefox", { headless: false });
    const click = async (extra: Record<string, unknown>) => JSON.parse(await open.handler({ projectPath: p.dir, browser: "firefox", surface: "popup", toolbarClick: true, ...extra }));
    toolbarActions.length = 0;

    try {
      addonViews = [];
      const shown = await click({ foreground: true });

      expect(shown).toMatchObject({ ok: true, status: "triggered", value: { gesture: "simulated-toolbar-click", via: "browser-toolbar-action", pageKind: "toolbar-popup", confirmed: true } });
      expect(shown.value.confirmation).toContain("Firefox counts 1 popup view of this extension open");
      expect(toolbarActions).toEqual([{ focused: true }]);
      expect(JSON.stringify(shown)).not.toContain("asTab");
      expect(actCalls).toEqual([]);
      expect(bridgeNavigations).toEqual([]);

      toolbarActionShowsPopup = false;
      addonViews = [];
      const missed = await click({});

      expect(missed).toMatchObject({ ok: false, status: "popup-did-not-open", error: { code: "E_SURFACE_DID_NOT_OPEN" } });
      expect(toolbarActions).toEqual([{ focused: true }, { focused: false }]);
      expect(missed.hint).toContain("plus foreground: true");
      expect(missed.hint).toContain("is not the toolbar popup, so never show it as one");
      expect(actCalls).toEqual([]);
    } finally {
      toolbarActionShowsPopup = true;
      addonViews = null;
      done();
    }
  });

  it("answers the browser's exact refusal and claims no grant", async () => {
    const p = project("chrome", ["activeTab"]);
    const done = launched(p);
    tabTargets = [web("page", "https://example.com/", true, 0)];
    triggerRefusal = "'Extensions.triggerAction' wasn't found";

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true }));

      expect(result.ok).toBe(false);
      expect(result.error.message).toContain("(Extensions.triggerAction: 'Extensions.triggerAction' wasn't found)");
      expect(result.value.granted).toBe(false);
      expect(result.hint).toContain("Ask the person to click the extension's toolbar button");
    } finally {
      done();
    }
  });

  it.each([
    [true, () => ({ ok: true as const, value: { access: true, popup: "", panel: false } }), "It granted activeTab on that tab"],
    [false, () => ({ ok: true as const, value: { access: false, popup: "", panel: false } }), "activeTab was not granted there"],
    ["unread", () => ({ ok: false as const, message: "closed", thrown: false }), "could not be read"],
  ])("clicks by default on any engine and claims the grant only when the extension reached the page: %s", async (granted, answer, says) => {
    vi.stubEnv("EXTENSION_MCP_CLI_VERSION", "4.4.4");
    const p = project("chrome", ["activeTab", "scripting", "tabs"]);
    const done = launched(p);
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [{ id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html` }];
    backgroundAnswer = (expression) => (expression.includes("getPopup") ? answer() : { ok: true, value: "unknown" });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" }));

      expect(browserCalls).toEqual([["Extensions.triggerAction", { id: p.id, targetId: "page" }]]);
      expect(actCalls).toEqual([]);
      expect(result.value).toMatchObject({ gesture: "simulated-toolbar-click", granted, tab: { url: "https://example.com/" }, target: { targetId: "pop" } });
      expect(result.warnings.join(" ")).toContain(says);
    } finally {
      done();
    }
  });

  it.each([
    ["chrome://extensions/", false],
    ["https://chromewebstore.google.com/detail/x", false],
    ["chrome://version/", true],
  ])("clicks on an active page extensions cannot read, claims no grant and names the tab input: %s, toolbarClick %s", async (url, toolbarClick) => {
    const p = project("chrome", ["activeTab", "scripting"]);
    const done = launched(p);
    tabTargets = [web("page", url, true, 0), web("other", "chrome://newtab/", false, 1)];
    cdpTargets = [{ id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html` }];
    backgroundAnswer = (expression) => ({ ok: true, value: expression.includes("getPopup") ? { access: true, popup: "", panel: false } : "unknown" });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", ...(toolbarClick ? { toolbarClick } : {}) }));

      expect(result).toMatchObject({ ok: true, value: { granted: false, tab: { url } } });
      expect(result.warnings.join(" ")).toMatch(/Extensions cannot read that page.*pass tab/);
    } finally {
      done();
    }
  });

  it.each([[true], [false]])("1719: clicks on the active chrome:// tab, not on the one web page behind it, toolbarClick %s", async (toolbarClick) => {
    const p = project("chrome", ["activeTab", "scripting"]);
    const done = launched(p);
    tabTargets = [web("ver", "chrome://version/", true, 0), web("wiki", "https://en.wikipedia.org/wiki/Web_browser", false, 1)];
    cdpTargets = [{ id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html` }];
    backgroundAnswer = (expression) => ({ ok: true, value: expression.includes("getPopup") ? { access: false, popup: "", panel: false } : "unknown" });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", ...(toolbarClick ? { toolbarClick } : {}) }));

      expect(browserCalls).toEqual([["Extensions.triggerAction", { id: p.id, targetId: "ver" }]]);
      expect(result).toMatchObject({ ok: true, value: { granted: false, tab: { url: "chrome://version/" } } });
      expect(result.warnings.join(" ")).toContain("Extensions cannot read that page");
      expect(result.warnings.join(" ")).not.toContain("the click went to");
    } finally {
      done();
    }
  });

  it.each([
    ["a profile the caller named", { customProfile: true }, null, "launched with a profile the caller named"],
    ["a Chromium without the click", {}, "'Extensions.triggerAction' wasn't found", "'Extensions.triggerAction' wasn't found"],
    ["an early Chromium 146 build", {}, "Method not allowed", "(Extensions.triggerAction: Method not allowed)"],
  ])("falls back to the copy with the reason and granted: false, and never asks the engine, on %s", async (_name, extra, refusal, says) => {
    vi.stubEnv("EXTENSION_MCP_CLI_VERSION", "4.4.4");
    const p = project("chrome", ["activeTab"]);
    const done = launched(p, "chrome", extra);
    tabTargets = [web("page", "https://example.com/", true, 0)];
    triggerRefusal = refusal;

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" }));

      expect(result).toMatchObject({ ok: true, value: { granted: false, renderedAsTab: { surface: "popup" } } });
      expect(result.warnings.join(" ")).toContain("The toolbar click was not sent: ");
      expect(result.warnings.join(" ")).toContain(says);
      expect(actCalls).toEqual([]);
      expect(browserCalls.map(([method]) => method)).not.toContain("Target.activateTarget");
    } finally {
      done();
    }
  });

  it.each([
    ["opens", false, { target: { targetId: "panel" } }, "The click opened the side panel: pass target.targetId as targetId to extension_dom_snapshot or extension_screenshot to read it.", false],
    ["opens (allowEval, ledger 1853)", false, { target: { targetId: "panel" } }, "The click opened the side panel: pass target.targetId as targetId to extension_eval, extension_dom_snapshot or extension_screenshot to read it.", true],
    ["closes", true, { closed: true }, "the click closed it", false],
  ])("reports a toolbar click that %s the side panel as the side panel, never as a failed popup", async (_case, wasOpen, value, says, allowEval) => {
    vi.stubEnv("EXTENSION_MCP_CLI_VERSION", "4.4.4");
    const p = project("chrome", ["activeTab", "sidePanel"]);

    for (const file of [path.join(p.dir, "src", "manifest.json"), path.join(p.dir, "dist", "chrome", "manifest.json")]) {
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), side_panel: { default_path: "sidebar/index.html" } }));
    }

    const done = launched(p, "chrome", { allowEval });
    const panel = { id: "panel", type: "page", url: `chrome-extension://${p.id}/sidebar/index.html`, title: "Panel" };
    const worker = { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js` };

    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = wasOpen ? [worker, panel] : [worker];

    backgroundAnswer = (expression) => {
      if (!expression.includes("getPopup")) return { ok: true, value: "unknown" };

      cdpTargets = wasOpen ? [worker] : [worker, panel];

      return { ok: true, value: { access: true, popup: "action/index.html", panel: true } };
    };

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" }));
      const warnings = result.warnings.join(" ");

      expect(result.ok).toBe(true);
      expect(result.value).toMatchObject({ gesture: "simulated-toolbar-click", triggered: "sidePanel", ...value });
      expect(result.value.renderedAsTab).toBeUndefined();
      expect(result.hint).toContain(says);
      expect(warnings).not.toContain("No popup was open");
      expect(warnings).not.toContain("The toolbar click was not sent");
      expect(actCalls).toEqual([]);
    } finally {
      done();
    }
  });

  it("says a clicked popup that is gone has closed and names asTab, for observe and for a later targetId", async () => {
    const p = project("chrome");
    const done = launched(p);
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [{ id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html` }];

    backgroundAnswer = (expression) => {
      if (expression.includes("getPopup")) cdpTargets = [];

      return { ok: true, value: "unknown" };
    };

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", observe: true }));

      expect(result.value.observation).toBeNull();
      expect(result.warnings.join(" ")).toMatch(/The popup closed before it could be observed\..*asTab: true/);

      const later = JSON.parse(targetNotFound("extension_eval", "pop", []));

      expect(later.error.message).toContain("the real popup a toolbar click opened, and it has closed");
      expect(later.hint).toContain('call extension_open with surface: "popup", toolbarClick: true and observe: true');
      expect(later.hint).toContain("asTab: true");
      expect(shotCalls).toEqual([]);
    } finally {
      done();
    }
  });

  it("1649: refuses a toolbarClick that opens no popup with what it found on the tab, and keeps the default call ok with no null target in its hint", async () => {
    vi.stubEnv("EXTENSION_MCP_CLI_VERSION", "4.4.4");
    quickSleeps = true;
    const p = project("chrome", ["activeTab"]);
    const done = launched(p);
    tabTargets = [web("page", "https://slow.example/", true, 0)];
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js` },
      { id: "page-doc", type: "page", url: "https://slow.example/" },
      { id: "copy", type: "page", url: `chrome-extension://${p.id}/action/index.html` },
    ];

    backgroundAnswer = (expression) => {
      if (expression.includes("getPopup")) return { ok: true, value: { access: null, popup: "action/index.html", panel: false } };
      if (expression.includes("chrome.windows.get")) return { ok: true, value: { tabId: 42, active: true, status: "loading", windowFocused: false } };
      if (expression === "location.href") return { ok: true, value: "chrome-error://chromewebdata/" };

      return { ok: true, value: "tab" };
    };

    try {
      const strict = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, observe: true }));

      expect(strict).toMatchObject({ ok: false, status: "popup-did-not-open", error: { code: "E_SURFACE_DID_NOT_OPEN" }, value: { target: null, clickedTab: { tabId: 42, status: "loading", errorPage: true, windowFocused: false } } });
      expect(strict.error.message).toBe(
        "The toolbar click was sent to https://slow.example/ (tab 42), and no popup opened within 3s. On that tab, its window did not have the focus, and Chrome may not show a toolbar popup over a window without it, as when the person works in another app; its page was still loading; it showed the browser's error page. A copy of the popup is open in a tab (targetId copy); it is not the real popup, and no read of this click comes from it.",
      );

      expect(strict.hint).toMatch(
        /^To read the real popup, call extension_open with surface: "popup", toolbarClick: true, foreground: true and observe: true: foreground: true raises the session's browser window in front of the person's other apps before the click\./,
      );

      expect(strict.hint).not.toContain("ask the person");

      const raised = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, foreground: true, observe: true }));

      expect(raised).toMatchObject({ ok: false, error: { code: "E_SURFACE_DID_NOT_OPEN" }, value: { foreground: { activated: true } } });
      expect(raised.hint).toMatch(/^To read the real popup, ask the person to bring the session's browser window to the front, then call extension_open with surface: "popup", toolbarClick: true and observe: true again\./);

      const relaxed = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup" }));

      expect(relaxed).toMatchObject({ ok: true, status: "triggered-no-popup", value: { target: null } });
      expect(relaxed.warnings.join(" ")).toContain("no popup opened within 3s. On that tab");
      expect(relaxed.hint).not.toContain("target.targetId");
    } finally {
      quickSleeps = false;
      done();
    }
  });

  it("refuses a headed Edge toolbarClick whose popup loaded but was never drawn, and takes no picture of it", async () => {
    quickSleeps = true;
    const p = project("edge", ["scripting"]);
    const done = launched(p, "edge", { headless: false });
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [
      { id: "page-doc", type: "page", url: "https://example.com/" },
      { id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html`, title: "Popup" },
    ];

    let visibility = "hidden";

    backgroundAnswer = (expression) => {
      if (expression === "document.visibilityState") return { ok: true, value: visibility };
      if (expression.includes("getPopup")) return { ok: true, value: { access: null, popup: "action/index.html", panel: false } };
      if (expression.includes("chrome.windows.get")) return { ok: true, value: { tabId: 42, active: true, status: "complete", windowFocused: true } };

      return { ok: true, value: "popup-window" };
    };

    try {
      const hidden = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, foreground: true, observe: true }));

      expect(hidden).toMatchObject({
        ok: false,
        status: "popup-not-drawn",
        error: { code: "E_SURFACE_DID_NOT_OPEN", name: "PopupNotDrawn" },
        value: { gesture: "simulated-toolbar-click", granted: false, pageKind: "popup-window", drawn: false, target: { targetId: "pop" } },
      });

      expect(hidden.error.message).toBe(
        'The toolbar click was sent to https://example.com/ and the browser loaded the popup document, but did not draw it over the window: its document.visibilityState read "hidden" for 1s, so a screenshot shows no popup.',
      );

      expect(hidden.hint).toContain('call extension_open with surface: "popup" and asTab: true, then extension_screenshot on that tab');
      expect(shotCalls).toEqual([]);

      visibility = "visible";
      const drawn = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, foreground: true }));

      expect(drawn).toMatchObject({ ok: true, status: "triggered", value: { pageKind: "popup-window", target: { targetId: "pop" } } });
      expect(drawn.value.drawn).toBeUndefined();
    } finally {
      quickSleeps = false;
      done();
    }
  });

  it("reads the popup a headed Edge click drew, never a tab copy an earlier read left open", async () => {
    quickSleeps = true;
    const p = project("edge", ["scripting"]);
    const done = launched(p, "edge", { headless: false });
    const popupUrl = `chrome-extension://${p.id}/action/index.html`;
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [
      { id: "page-doc", type: "page", url: "https://example.com/" },
      { id: "copy", type: "page", url: popupUrl, title: "Popup" },
      { id: "pop", type: "page", url: popupUrl, title: "Popup" },
    ];

    rememberOpenedSurface(p.dir, "edge", "popup", "copy");

    backgroundAnswer = (expression) => {
      const copy = backgroundEvals[backgroundEvals.length - 1] === "copy";

      if (expression === "document.visibilityState") return { ok: true, value: copy ? "hidden" : "visible" };
      if (expression.includes("getPopup")) return { ok: true, value: { access: null, popup: "action/index.html", panel: false } };
      if (expression.includes("chrome.windows.get")) return { ok: true, value: { tabId: 42, active: true, status: "complete", windowFocused: true } };

      return { ok: true, value: copy ? "tab" : "popup-window" };
    };

    try {
      const clicked = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, foreground: true }));

      expect(clicked).toMatchObject({ ok: true, status: "triggered", value: { pageKind: "popup-window", target: { targetId: "pop" } } });

      const read = await readSurfaceTargets(9222, { projectPath: p.dir, browser: "edge", surface: "popup" }, popupUrl);

      expect("targets" in read && read.targets.map((t) => t.targetId)).toEqual(["pop", "copy"]);
    } finally {
      quickSleeps = false;
      done();
    }
  });

  it("reads a popup the person opened before any tab copy, and orders copies by the one opened last", async () => {
    const p = project("edge", ["scripting"]);
    const popupUrl = `chrome-extension://${p.id}/action/index.html`;
    cdpTargets = [
      { id: "copy-a", type: "page", url: popupUrl, title: "Popup" },
      { id: "copy-b", type: "page", url: popupUrl, title: "Popup" },
      { id: "pop", type: "page", url: popupUrl, title: "Popup" },
    ];

    rememberOpenedSurface(p.dir, "edge", "popup", "copy-b");
    backgroundAnswer = (_expression, targetId) => ({ ok: true, value: targetId === "pop" ? "popup-window" : "tab" });

    const read = await readSurfaceTargets(9222, { projectPath: p.dir, browser: "edge", surface: "popup" }, popupUrl);

    expect("targets" in read && read.targets.map((t) => t.targetId)).toEqual(["pop", "copy-b", "copy-a"]);
    expect("note" in read && read.note).toContain("this used targetId pop, the open toolbar popup, read before any copy of it in a tab");
  });

  it("1761: refuses a headed toolbarClick on an unfocused window before the click and any wait, naming foreground: true", async () => {
    const p = project("chrome", ["activeTab"]);
    const done = launched(p, "chrome", { headless: false });
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js` },
      { id: "page-doc", type: "page", url: "https://example.com/" },
    ];

    let focused: boolean | undefined = false;

    backgroundAnswer = (expression) => {
      if (expression.includes("chrome.windows.get")) return { ok: true, value: { tabId: 42, active: true, status: "complete", ...(focused === undefined ? {} : { windowFocused: focused }) } };
      if (expression.includes("getPopup")) return { ok: true, value: { access: null, popup: "action/index.html", panel: false } };

      return { ok: true, value: "tab" };
    };

    try {
      const early = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, observe: true }));

      expect(browserCalls).toEqual([]);
      expect(sleeps).toEqual([]);
      expect(early).toMatchObject({
        ok: false,
        status: "popup-did-not-open",
        error: { code: "E_SURFACE_DID_NOT_OPEN" },
        value: { granted: false, target: null, tab: { targetId: "page-doc", url: "https://example.com/" }, clickedTab: { tabId: 42, windowFocused: false } },
      });

      expect(early.error.message).toBe(
        "No toolbar click was sent to https://example.com/ (tab 42): its window did not have the focus, and Chrome may not show a toolbar popup over a window without it, as when the person works in another app.",
      );

      expect(early.hint).toMatch(/^To read the real popup, call extension_open again with the same arguments plus foreground: true, .*takes the person's focus\./);
      expect(appActivations).toEqual([]);

      quickSleeps = true;
      const raised = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, foreground: true, observe: true }));

      expect(browserCalls.map(([method]) => method)).toContain("Extensions.triggerAction");
      expect(raised).toMatchObject({ ok: false, error: { code: "E_SURFACE_DID_NOT_OPEN" }, value: { foreground: { requested: true } } });
      expect(raised.error.message).toMatch(/^The toolbar click was sent to/);

      browserCalls.length = 0;
      focused = undefined;
      const unread = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, observe: true }));

      expect(browserCalls).toEqual([["Extensions.triggerAction", { id: p.id, targetId: "page" }]]);
      expect(unread.error.message).toMatch(/^The toolbar click was sent to/);
    } finally {
      quickSleeps = false;
      done();
    }
  });

  it("1772: surface action without toolbarClick refuses a headed unfocused click before sending it and honors foreground: true", async () => {
    vi.stubEnv("EXTENSION_MCP_CLI_VERSION", "4.4.4");
    const p = project("chrome", ["activeTab"]);
    const done = launched(p, "chrome", { headless: false });
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js` },
      { id: "page-doc", type: "page", url: "https://example.com/" },
    ];

    backgroundAnswer = (expression) => {
      if (expression.includes("chrome.windows.get")) return { ok: true, value: { tabId: 42, active: true, status: "complete", windowFocused: false } };
      if (expression.includes("getPopup")) return { ok: true, value: { access: null, popup: "action/index.html", panel: false } };

      return { ok: true, value: "tab" };
    };

    try {
      const early = JSON.parse(await open.handler({ projectPath: p.dir, surface: "action" }));

      expect(browserCalls).toEqual([]);
      expect(early).toMatchObject({ ok: false, status: "popup-did-not-open", value: { clicked: false, waitedForPopup: false, target: null, clickedTab: { windowFocused: false } } });
      expect(early.hint).toMatch(/^To read the real popup, call extension_open again with the same arguments plus foreground: true/);
      expect(appActivations).toEqual([]);

      quickSleeps = true;
      const raised = JSON.parse(await open.handler({ projectPath: p.dir, surface: "action", foreground: true }));

      expect(browserCalls.map(([method]) => method)).toContain("Extensions.triggerAction");
      expect(raised).toMatchObject({ ok: true, status: "triggered-no-popup", value: { target: null, foreground: { requested: true } } });
    } finally {
      quickSleeps = false;
      done();
    }
  });

  it("1795: surface action refuses before the click with a side panel declared, and never waits for a popup on an unfocused window", async () => {
    vi.stubEnv("EXTENSION_MCP_CLI_VERSION", "4.4.4");
    const p = project("chrome", ["activeTab", "sidePanel"]);

    const rewrite = (action: Record<string, unknown>) => {
      for (const file of [path.join(p.dir, "src", "manifest.json"), path.join(p.dir, "dist", "chrome", "manifest.json")]) {
        fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), action, side_panel: { default_path: "sidepanel.html" } }));
      }
    };

    rewrite({ default_popup: "action/index.html" });
    const done = launched(p, "chrome", { headless: false });
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js` },
      { id: "page-doc", type: "page", url: "https://example.com/" },
    ];

    let focusReads: Array<boolean | undefined> = [false];
    let livePopup = "action/index.html";
    let opensPanel = false;

    backgroundAnswer = (expression) => {
      if (expression.includes("chrome.windows.get")) {
        const focused = focusReads.length > 1 ? focusReads.shift() : focusReads[0];

        return { ok: true, value: { tabId: 42, active: true, status: "complete", ...(focused === undefined ? {} : { windowFocused: focused }) } };
      }

      if (expression.includes("getPopup")) return { ok: true, value: { access: null, popup: livePopup, panel: opensPanel } };
      if (expression.includes("hasListeners")) return { ok: true, value: true };

      return { ok: true, value: "tab" };
    };

    const popupWaits = () => sleeps.filter((ms) => ms === 250).length;

    try {
      const early = JSON.parse(await open.handler({ projectPath: p.dir, surface: "action" }));

      expect(browserCalls).toEqual([]);
      expect(sleeps).toEqual([]);
      expect(early).toMatchObject({ ok: false, status: "popup-did-not-open", value: { target: null, clickedTab: { windowFocused: false } } });
      expect(early.hint).toMatch(/^To read the real popup, call extension_open again with the same arguments plus foreground: true/);

      quickSleeps = true;
      focusReads = [undefined, false];
      const late = JSON.parse(await open.handler({ projectPath: p.dir, surface: "action" }));

      expect(browserCalls.map(([method]) => method)).toContain("Extensions.triggerAction");
      expect(popupWaits()).toBe(0);
      expect(late).toMatchObject({ ok: true, status: "triggered-no-popup", value: { target: null, clickedTab: { windowFocused: false } } });
      expect(late.warnings.join(" ")).toContain("no popup had opened, so none was waited for");

      browserCalls.length = 0;
      sleeps.length = 0;
      rewrite({});
      livePopup = "";
      focusReads = [false];
      const bare = JSON.parse(await open.handler({ projectPath: p.dir, surface: "action" }));

      expect(browserCalls.map(([method]) => method)).toContain("Extensions.triggerAction");
      expect(popupWaits()).toBe(0);
      expect(bare).toMatchObject({ ok: true, status: "triggered", value: { triggered: "onClicked" } });
      expect(bare.hint).toMatch(/^The button has no popup/);

      browserCalls.length = 0;
      rewrite({ default_popup: "action/index.html" });
      livePopup = "action/index.html";
      opensPanel = true;
      await open.handler({ projectPath: p.dir, surface: "action" });

      expect(browserCalls.map(([method]) => method)).toContain("Extensions.triggerAction");
    } finally {
      quickSleeps = false;
      done();
    }
  });

  it("1650: observes nothing, not the popup copy in a tab, when the click opened no real popup", async () => {
    vi.stubEnv("EXTENSION_MCP_CLI_VERSION", "4.4.4");
    quickSleeps = true;
    const p = project("chrome", ["activeTab"]);
    const done = launched(p);
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [
      { id: "sw", type: "service_worker", url: `chrome-extension://${p.id}/background.js` },
      { id: "copy", type: "page", url: `chrome-extension://${p.id}/action/index.html` },
    ];

    backgroundAnswer = (expression) => {
      if (expression.includes("getPopup")) return { ok: true, value: { access: null, popup: "action/index.html", panel: false } };
      if (expression.includes("waitMs")) return { ok: true, value: { elements: [], elementCount: 0, settled: true, url: "", title: "Popup", text: "Words on this page 1,744" } };

      return { ok: true, value: "tab" };
    };

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", observe: true }));

      expect(result).toMatchObject({ ok: true, value: { target: null, observation: null } });
      expect(result.warnings.join(" ")).toContain("observation is null: the click opened no real popup");
      expect(shotCalls).toEqual([]);
    } finally {
      quickSleeps = false;
      done();
    }
  });

  const observed = { elements: [{ role: "button", name: "Count", selector: "#count" }], elementCount: 1, settled: true, url: "", title: "Popup", text: "412 words" };

  it("1648: takes the clicked popup's screenshot in the same call with observe and says it is already in the answer", async () => {
    const p = project("chrome");
    const done = launched(p);
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [{ id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html` }];
    backgroundAnswer = (expression) => ({ ok: true, value: expression.includes("waitMs") ? observed : expression.includes("getViews") ? "popup-window" : "unknown" });
    shotReply = () =>
      JSON.stringify({
        ok: true,
        command: "extension_screenshot",
        status: "captured",
        value: { browser: "chrome", context: "popup", url: "x", targetId: "pop", path: "/shots/popup-1.png", width: 320, height: 200, bytes: 900, inline: true, transport: "cdp" },
        warnings: ["The picture is cut: the page is 600 CSS px tall and its window shows 200. extension_dom_snapshot reads the rest."],
      });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, observe: true }));

      expect(shotCalls).toEqual([{ projectPath: p.dir, browser: "chrome", targetId: "pop", context: "popup", timeout: undefined }]);
      expect(result.ok).toBe(true);
      expect(result.value.observation.text).toBe("412 words");
      expect(result.value.screenshot).toEqual({ path: "/shots/popup-1.png", width: 320, height: 200, bytes: 900, inline: true });
      expect(result.warnings.join(" ")).toContain("The picture is cut");
      expect(result.hint).toBe(
        'The popup\'s text (value.observation) and a screenshot (value.screenshot, saved at /shots/popup-1.png and attached as an image) are already in this answer. The real popup closes when Chrome loses focus or the extension reloads, so its target.targetId may be gone by the next call. To read it again, call extension_open with surface: "popup", toolbarClick: true and observe: true.',
      );
    } finally {
      done();
    }
  });

  it("1648: answers the open with a warning and no screenshot when the capture fails", async () => {
    const p = project("chrome");
    const done = launched(p);
    tabTargets = [web("page", "https://example.com/", true, 0)];
    cdpTargets = [{ id: "pop", type: "page", url: `chrome-extension://${p.id}/action/index.html` }];
    backgroundAnswer = (expression) => ({ ok: true, value: expression.includes("waitMs") ? observed : expression.includes("getViews") ? "popup-window" : "unknown" });

    try {
      const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "popup", toolbarClick: true, observe: true }));

      expect(result.ok).toBe(true);
      expect(result.value.screenshot).toBeUndefined();
      expect(result.value.observation.text).toBe("412 words");
      expect(result.warnings.join(" ")).toContain("The screenshot of the popup could not be taken, so this answer has none: the browser did not hand back an image");
      expect(result.hint).toContain("To read it, call extension_open with surface: \"popup\", toolbarClick: true and observe: true");
    } finally {
      done();
    }
  });
});

describe("1653: extension_open close: true closes a tab this server opened or a surface copy, and refuses the rest", () => {
  const tab = (targetId: string): TabTarget => ({ targetId, type: "tab", url: "x", windowId: 7 });

  it.each([
    ["a popup copy in a tab", "copy", ["t1", "t2"], { ok: true, status: "closed", value: { closed: { targetId: "copy" }, openedBy: "surface-copy" } }],
    ["a page the person opened", "web", ["t1", "t2"], { ok: false, error: { code: "E_CLOSE_REFUSED", message: expect.stringContaining("was not opened by this server") } }],
    ["the browser's last tab", "copy", ["t1"], { ok: false, error: { code: "E_CLOSE_REFUSED", name: "CloseRefused", message: expect.stringContaining("is the browser's last tab") } }],
  ])("%s", async (_case, targetId, tabs, answer) => {
    const p = project("chrome");
    tabTargets = tabs.map(tab);
    cdpTargets = [
      { id: "web", type: "page", url: "https://example.com/" },
      { id: "copy", type: "page", url: `chrome-extension://${p.id}/action/index.html` },
    ];

    backgroundAnswer = () => ({ ok: true, value: "tab" });

    const result = JSON.parse(await open.handler({ projectPath: p.dir, close: true, targetId }));

    expect(result).toMatchObject(answer);
    expect(browserCalls).toEqual(result.ok ? [["Target.closeTarget", { targetId }]] : []);
  });

  it("closes a tab it opened by url, and refuses a call that names no tab", async () => {
    const p = project("chrome");
    tabTargets = [tab("t1"), tab("t2")];
    cdpTargets = [{ id: "web", type: "page", url: "https://example.com/" }];

    const opened = JSON.parse(await open.handler({ projectPath: p.dir, url: "https://example.org/", newTab: true }));
    const closed = JSON.parse(await open.handler({ projectPath: p.dir, close: true, targetId: opened.value.target.targetId }));
    const neither = JSON.parse(await open.handler({ projectPath: p.dir, close: true }));

    expect(closed).toMatchObject({ ok: true, value: { closed: { targetId: "created", url: "https://example.org/" }, openedBy: "this-server" } });
    expect(neither).toMatchObject({ ok: false, error: { code: "E_BAD_REQUEST" } });
  });
});

