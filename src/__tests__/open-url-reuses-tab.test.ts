import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readyContract } from "./fixtures/engine-answers";
import { unpackedExtensionId } from "../lib/extension-identity";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";
import type * as PageKindModule from "../lib/extension-page-kind";
import type * as TimersModule from "node:timers/promises";

vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof TimersModule>()),
  setTimeout: <T>(ms?: number, value?: T) => new Promise<T | undefined>((resolve) => globalThis.setTimeout(() => resolve(value), ms)),
}));

const NOT_USED = JSON.stringify({ ok: false, error: { message: "not used" } });
let engineAnswer = NOT_USED;
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return { ...actual, runActVerb: async () => engineAnswer };
});

const popupWindows = new Set<string>();
let popupLoadedMs: number | null = null;
vi.mock("../lib/extension-page-kind", async (importOriginal) => {
  const actual = await importOriginal<typeof PageKindModule>();

  return {
    ...actual,
    extensionPageKind: async (_port: number, targetId: string) => (popupWindows.has(targetId) ? "popup-window" : "unknown"),
    pageLoadedAtMs: async () => popupLoadedMs,
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }) };
});

let cdpTargets: Array<{ id: string; type: string; url: string; title?: string }> = [];
const navigations: Array<{ id: string; url: string }> = [];
const created: string[] = [];
const closedTargets: unknown[] = [];

vi.mock("../lib/cdp", () => {
  class CDPClient {
    static async discoverTargets() {
      return cdpTargets;
    }
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:9222/devtools/browser/x";
    }
    async connect() {}
    async attachToTarget(id: string) {
      return `session-${id}`;
    }
    async enableDomains() {}
    async navigate(sessionId: string, url: string) {
      const id = sessionId.replace(/^session-/, "");
      navigations.push({ id, url });
      cdpTargets = cdpTargets.map((t) => (t.id === id ? { ...t, url, title: "Reloaded" } : t));
    }
    async evaluate() {
      return null;
    }
    async sendCommand(method: string, params?: Record<string, unknown>) {
      if (method === "Target.createTarget") {
        const id = `created-${created.length + 1}`;
        created.push(String(params?.url ?? ""));
        cdpTargets = [...cdpTargets, { id, type: "page", url: String(params?.url ?? "") }];

        return { targetId: id };
      }

      if (method === "Target.closeTarget") closedTargets.push(params?.targetId);

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const open = await import("../tools/open");

const dirs: string[] = [];

function project(permissions?: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-open-reuse-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "F" }));

  fs.mkdirSync(path.join(dir, "dist", "chrome"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "dist", "chrome", "manifest.json"),
    JSON.stringify({ manifest_version: 3, name: "F", action: { default_popup: "action/index.html" }, ...(permissions ? { permissions } : {}) }),
  );

  const readyDir = path.join(dir, "dist", "extension-js", "chrome");
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(path.join(readyDir, "ready.json"), JSON.stringify(readyContract("dev", "chrome", { distPath: path.join(dir, "dist", "chrome") })));

  return dir;
}

const SITE = "http://127.0.0.1:4322/";

afterEach(() => {
  engineAnswer = NOT_USED;
  popupWindows.clear();
  popupLoadedMs = null;
  cdpTargets = [];
  navigations.length = 0;
  created.length = 0;
  closedTargets.length = 0;
  open.openedTabTargets.clear();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("433: extension_open reloads a tab that already shows the url instead of opening another", () => {
  it("navigates the existing tab in place and answers reused: true with the same targetId", async () => {
    cdpTargets = [
      { id: "other", type: "page", url: "https://example.com/" },
      { id: "site", type: "page", url: SITE, title: "Site" },
    ];

    const result = JSON.parse(await open.handler({ projectPath: project(), url: SITE }));

    expect(result.ok).toBe(true);
    expect(result.value.reused).toBe(true);
    expect(result.value.openedNewTab).toBeUndefined();
    expect(result.value.target.targetId).toBe("site");
    expect(navigations).toEqual([{ id: "site", url: SITE }]);
    expect(created).toEqual([]);
    expect(cdpTargets.filter((t) => t.url === SITE)).toHaveLength(1);
  });

  it("treats a hash as the same document, and keeps the tab count at one across repeated calls", async () => {
    cdpTargets = [{ id: "site", type: "page", url: `${SITE}#top` }];
    const dir = project();

    const first = JSON.parse(await open.handler({ projectPath: dir, url: SITE }));
    const second = JSON.parse(await open.handler({ projectPath: dir, url: SITE }));

    expect(first.value.reused).toBe(true);
    expect(second.value.reused).toBe(true);
    expect(second.value.target.targetId).toBe("site");
    expect(cdpTargets).toHaveLength(1);
  });

  it("1720: reuses the tab showing chrome://version/ when the call names chrome://version without the slash", async () => {
    cdpTargets = [{ id: "ver", type: "page", url: "chrome://version/", title: "About Version" }];

    const result = JSON.parse(await open.handler({ projectPath: project(), url: "chrome://version", foreground: true }));

    expect(result.value.openedNewTab).toBeUndefined();
    expect(result.value).toMatchObject({ reused: true, target: { targetId: "ver" } });
    expect(created).toEqual([]);
  });

  it("opens a second tab only when newTab: true says so", async () => {
    cdpTargets = [{ id: "site", type: "page", url: SITE }];

    const result = JSON.parse(await open.handler({ projectPath: project(), url: SITE, newTab: true }));

    expect(result.value.openedNewTab).toBe(true);
    expect(result.value.reused).toBeUndefined();
    expect(result.value.target.targetId).toBe("created-1");
    expect(cdpTargets.filter((t) => t.url === SITE)).toHaveLength(2);
  });

  it("still opens a new tab for a url no tab shows, and never takes over a tab on another url", async () => {
    cdpTargets = [{ id: "other", type: "page", url: "https://example.com/" }];

    const result = JSON.parse(await open.handler({ projectPath: project(), url: SITE }));

    expect(result.value.openedNewTab).toBe(true);
    expect(cdpTargets.map((t) => t.url)).toEqual(["https://example.com/", SITE]);
  });

  it("says a reused tab lost any activeTab grant and that no answer can read the grant", async () => {
    cdpTargets = [{ id: "site", type: "page", url: SITE }];

    const result = JSON.parse(await open.handler({ projectPath: project(["activeTab", "scripting"]), url: SITE }));
    const warnings = result.warnings.join(" ");

    expect(result.value.reused).toBe(true);
    expect(result.value.reloaded).toBe(true);
    expect(warnings).toContain("navigated a tab that was already open (target site), which ends any activeTab grant that tab held");
    expect(warnings).toContain("this server cannot read whether a tab holds it");
  });

  it("1693: foreground raises the tab already showing the url without reloading it, reload: true still reloads, and a reload says the page started over", async () => {
    cdpTargets = [{ id: "site", type: "page", url: SITE, title: "Site" }];
    const dir = project();

    const raised = JSON.parse(await open.handler({ projectPath: dir, url: SITE, foreground: true }));

    expect(raised.ok).toBe(true);
    expect(raised.status).toBe("raised");
    expect(raised.value).toMatchObject({ reused: true, reloaded: false, target: { targetId: "site" } });
    expect(raised.value.foreground.requested).toBe(true);
    expect(raised.hint).toContain("not reloaded");
    expect(navigations).toEqual([]);

    const reloaded = JSON.parse(await open.handler({ projectPath: dir, url: SITE, foreground: true, reload: true }));

    expect(reloaded.value.reloaded).toBe(true);
    expect(navigations).toEqual([{ id: "site", url: SITE }]);
    expect(reloaded.warnings.join(" ")).toContain("the page started over");
  });

  it("names the reuse rule and the newTab switch in the schema", () => {
    expect((open.schema.inputSchema.properties as Record<string, { description: string }>).newTab.description).toContain("even if one shows the url");
  });
});

describe("1537: extension_open never takes the toolbar popup the person opened for a tab", () => {
  function popupProject(permissions?: string[]): { dir: string; popupUrl: string } {
    const dir = project(permissions);
    const popupUrl = `chrome-extension://${unpackedExtensionId(path.join(dir, "dist", "chrome"))}/action/index.html`;
    popupWindows.add("pop");
    cdpTargets = [{ id: "pop", type: "page", url: popupUrl, title: "Popup" }];

    return { dir, popupUrl };
  }

  it("opens a new tab for surface popup with newTab: true and leaves the person's popup window alone", async () => {
    const { dir, popupUrl } = popupProject();

    const result = JSON.parse(await open.handler({ projectPath: dir, surface: "popup", newTab: true }));

    expect(result.ok).toBe(true);
    expect(created).toEqual([popupUrl]);
    expect(navigations).toEqual([]);
    expect(result.value.target.targetId).toBe("created-1");
    expect(result.value.reused).toBeUndefined();
    expect(result.value.renderedAsTab.surface).toBe("popup");
  });

  it("answers the popup window after a refused open, unreloaded, never called a tab, and says the grant cannot be read", async () => {
    const { dir } = popupProject(["activeTab", "scripting"]);
    engineAnswer = JSON.stringify({ ok: false, error: { code: open.E_USER_GESTURE_REQUIRED, message: "Chromium opens the popup only in response to a user gesture." } });

    const result = JSON.parse(await open.handler({ projectPath: dir, surface: "popup" }));
    const words = `${result.hint} ${result.warnings.join(" ")}`;

    expect(result.status).toBe("popup-window-open");
    expect(result.value).toMatchObject({ pageKind: "popup-window", reused: true, reloaded: false, target: { targetId: "pop" } });
    expect(result.value.renderedAsTab).toBeUndefined();
    expect(navigations).toEqual([]);
    expect(created).toEqual([]);
    expect(words).not.toMatch(/was rendered (in|as) a tab/);
    expect(words).not.toContain("opened without that click");
    expect(words).toContain("this server cannot read whether a tab holds it, so no answer says it does");
  });

  it("says a popup window left as it is predates the last rebuild and names reload: true, and says nothing when it loaded after", async () => {
    const { dir, popupUrl } = popupProject();
    const compiledAt = Date.parse(String(readyContract("dev", "chrome").compiledAt));

    popupLoadedMs = compiledAt - 60_000;
    const stale = JSON.parse(await open.handler({ projectPath: dir, url: popupUrl }));
    popupLoadedMs = compiledAt + 1_000;
    const fresh = JSON.parse(await open.handler({ projectPath: dir, url: popupUrl }));

    expect(stale.status).toBe("popup-window-open");
    expect(stale.value.predatesRebuild).toBe(true);
    expect(stale.warnings.join(" ")).toContain(`before the last rebuild at ${String(readyContract("dev", "chrome").compiledAt)}, so it still runs the code from before that rebuild`);
    expect(stale.warnings.join(" ")).toContain("reload: true");
    expect(fresh.value.predatesRebuild).toBeUndefined();
    expect(JSON.stringify(fresh.warnings ?? [])).not.toContain("before the last rebuild");
    expect(navigations).toEqual([]);
  });

  it("reloads the popup window in place, by url, only when reload: true asks", async () => {
    const { dir, popupUrl } = popupProject();

    const left = JSON.parse(await open.handler({ projectPath: dir, url: popupUrl }));
    const reloaded = JSON.parse(await open.handler({ projectPath: dir, url: popupUrl, reload: true }));

    expect(left.value).toMatchObject({ pageKind: "popup-window", reloaded: false });
    expect(reloaded.value).toMatchObject({ pageKind: "popup-window", reused: true, reloaded: true, target: { targetId: "pop" } });
    expect(navigations).toEqual([{ id: "pop", url: popupUrl }]);
    expect(created).toEqual([]);
  });
});

describe("1839: a new tab page a url took over says so and closes as this server's tab", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function call(args: Parameters<typeof open.handler>[0]) {
    const answer = open.handler(args);
    await vi.advanceTimersByTimeAsync(1_000);

    return JSON.parse(await answer);
  }

  it("answers reused: true with the new tab page it replaced, adds no activeTab warning, and close takes that tab", async () => {
    cdpTargets = [
      { id: "ntp-1", type: "page", url: "chrome://newtab/" },
      { id: "ntp-2", type: "page", url: "chrome://newtab/" },
    ];

    const dir = project(["activeTab"]);
    const opened = await call({ projectPath: dir, url: "chrome://extensions" });
    const closed = await call({ projectPath: dir, close: true, targetId: opened.value.target.targetId });

    expect(opened).toMatchObject({ ok: true, status: "navigated", value: { reused: true, replaced: "chrome://newtab/", target: { targetId: "ntp-1" } } });
    expect(JSON.stringify(opened.warnings ?? [])).not.toContain("activeTab");
    expect(closed).toMatchObject({ ok: true, status: "closed", value: { closed: { targetId: "ntp-1" }, openedBy: "this-server" } });
    expect(closedTargets).toEqual(["ntp-1"]);
  });

  it("still refuses a tab that showed the person's page, even after a url reloaded it, and a new tab page it never navigated", async () => {
    cdpTargets = [
      { id: "site", type: "page", url: SITE },
      { id: "ntp", type: "page", url: "chrome://newtab/" },
    ];

    const dir = project();
    await call({ projectPath: dir, url: SITE });
    const site = await call({ projectPath: dir, close: true, targetId: "site" });
    const ntp = await call({ projectPath: dir, close: true, targetId: "ntp" });

    expect(site).toMatchObject({ ok: false, error: { code: "E_CLOSE_REFUSED", message: expect.stringContaining("was not opened by this server") } });
    expect(ntp).toMatchObject({ ok: false, error: { code: "E_CLOSE_REFUSED" } });
    expect(closedTargets).toEqual([]);
  });
});
