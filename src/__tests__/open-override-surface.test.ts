import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { readyContract } from "./fixtures/engine-answers";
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

      return JSON.stringify({
        schema: 1,
        ok: false,
        command: "extension_open",
        status: "usage",
        value: null,
        error: {
          code: "E_ARGS",
          name: "CliError",
          message: `unknown surface: ${cli[1]} (use popup, options, sidebar, action, or command)`,
        },
        warnings: [],
      });
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }) };
});

const navigations: string[] = [];
const raised: string[] = [];
let raiseRefused = false;
let attachedId = "";
let cdpTargets: Array<{ id: string; type: string; url: string; title?: string }> =
  [];
let documentOf: (url: string) => string | null = () => null;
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
      attachedId = id;

      return "session-1";
    }
    async enableDomains() {}
    async navigate(_session: string, url: string) {
      navigations.push(url);
      cdpTargets = cdpTargets.map((t) =>
        t.id === attachedId ? { ...t, url, title: "Landed" } : t,
      );
    }
    async evaluate() {
      return null;
    }
    async sendCommand(method: string, params?: Record<string, unknown>) {
      if (method === "Target.activateTarget" || method === "Page.bringToFront") {
        if (raiseRefused) throw new Error("not allowed");
        if (method === "Target.activateTarget") raised.push(String(params?.targetId));
      }

      if (method === "Target.createTarget") {
        const url = String(params?.url ?? "");
        navigations.push(url);
        cdpTargets = [...cdpTargets, { id: "created", type: "page", url }];

        return { targetId: "created" };
      }

      if (method === "Runtime.evaluate") {
        const shown = documentOf(cdpTargets.find((t) => t.id === attachedId)?.url ?? "");

        return shown === null ? {} : { result: { type: "string", value: shown } };
      }

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const open = await import("../tools/open");

const tmpDirs: string[] = [];

function project(manifest: Record<string, unknown>): { dir: string; id: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-open-override-"));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(
    path.join(dir, "src", "manifest.json"),
    JSON.stringify(manifest),
  );

  const distPath = path.join(dir, "dist", "chrome");
  const readyDir = path.join(dir, "dist", "extension-js", "chrome");
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(
    path.join(readyDir, "ready.json"),
    JSON.stringify(readyContract("dev", "chrome", { distPath })),
  );

  return { dir, id: unpackedExtensionId(distPath) };
}

afterEach(() => {
  cliCalls.length = 0;
  navigations.length = 0;
  raised.length = 0;
  raiseRefused = false;
  cdpTargets = [];
  documentOf = () => null;

  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("a surface opened in a tab honors foreground: true", () => {
  const F = { manifest_version: 3, name: "F", options_ui: { page: "options/index.html" }, chrome_url_overrides: { newtab: "chrome_url_overrides/newtab.html", history: "chrome_url_overrides/history.html" } };

  it.each([{ surface: "newtab" }, { surface: "history" }, { surface: "options", asTab: true }])("raises the tab of %o, and leaves it where it is unless asked", async (asked) => {
    const p = project(F);
    cdpTargets = [{ id: "start", type: "page", url: "https://example.com/" }];

    await open.handler({ projectPath: p.dir, ...asked, newTab: true });
    expect(raised).toEqual([]);

    const result = JSON.parse(await open.handler({ projectPath: p.dir, ...asked, foreground: true, newTab: true }));

    expect([result.ok, result.value.foreground.activated, raised]).toEqual([true, true, ["created"]]);
  });

  it("warns when the browser would not raise it", async () => {
    const p = project(F);
    cdpTargets = [{ id: "start", type: "page", url: "https://example.com/" }];
    raiseRefused = true;

    const result = JSON.parse(await open.handler({ projectPath: p.dir, surface: "newtab", foreground: true }));

    expect(result.value.foreground.activated).toBe(false);
    expect(result.warnings.join(" ")).toContain("not allowed");
  });
});

describe("extension_open resolves override pages itself: the engine's open verb does not know them", () => {
  it("opens surface newtab by url without asTab and never asks the engine", async () => {
    const p = project({
      manifest_version: 3,
      name: "F",
      chrome_url_overrides: { newtab: "chrome_url_overrides/newtab.html" },
    });
    cdpTargets = [{ id: "blank", type: "page", url: "about:blank" }];

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "newtab" }),
    );

    expect(cliCalls).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.status).toBe("navigated");
    expect(navigations).toEqual([
      `chrome-extension://${p.id}/chrome_url_overrides/newtab.html`,
    ]);

    expect(result.value.renderedAsTab).toMatchObject({
      surface: "newtab",
      document: "chrome_url_overrides/newtab.html",
      extensionId: p.id,
    });

    expect(result.hint).toMatch(/override document by url in a tab/);
    expect(result.hint).toMatch(/was not read/);
    expect(result.hint).not.toMatch(/the only place the browser ever renders/);
    expect(result.hint).not.toContain("NOT hosted in a popup window");
    expect(result.hint).toContain("extension_eval with context: 'newtab'");
  });

  it("1702: opens chrome://history and chrome://bookmarks themselves and answers whether the override is served there", async () => {
    const p = project({
      manifest_version: 3,
      name: "F",
      chrome_url_overrides: { history: "history.html", bookmarks: "marks.html" },
    });
    cdpTargets = [{ id: "blank", type: "page", url: "about:blank" }];
    documentOf = (url) => (url === "chrome://history/" ? `chrome-extension://${p.id}/history.html` : url);

    const history = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "history" }),
    );
    const bookmarks = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "bookmarks", newTab: true }),
    );

    expect(cliCalls).toEqual([]);
    expect(navigations).toEqual(["chrome://history/", "chrome://bookmarks/"]);
    expect(history.ok).toBe(true);
    expect(history.value.override).toEqual({ surface: "history", page: "chrome://history/", served: true, document: `chrome-extension://${p.id}/history.html`, expected: `chrome-extension://${p.id}/history.html` });
    expect(history.hint).toContain("Chrome serves this extension's history override there");
    expect(history.hint).not.toMatch(/was not read/);
    expect(bookmarks.ok).toBe(true);
    expect(bookmarks.value.override.served).toBe(false);
    expect(bookmarks.hint).toContain("does NOT serve this extension's bookmarks override");
  });

  it("says the manifest declares no such override instead of forwarding the surface", async () => {
    const p = project({
      manifest_version: 3,
      name: "F",
      action: { default_popup: "popup.html" },
    });

    const result = JSON.parse(
      await open.handler({ projectPath: p.dir, surface: "newtab" }),
    );

    expect(cliCalls).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_NO_SURFACE_DOCUMENT");
    expect(result.error.message).toContain("chrome_url_overrides.newtab");
    expect(result.value.declaredSurfaces).toEqual(["popup"]);
  });
});
