import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";

import { describe, it, expect, afterEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";
import type * as RdpModule from "../lib/rdp";

const calls: string[][] = [];
let deepDomApi: boolean | null = null;
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      calls.push(cli);

      if (cli[0] === "inspect") {
        return envelope({
          ok: true,
          command: "extension_inspect",
          status: "ok",
          value: { url: "https://example.org/", title: "Example", summary: { htmlLength: 90, bodyChildCount: 1 }, html: "<html></html>" },
        });
      }

      if (cli[0] === "eval" && deepDomApi !== null) {
        return envelope({
          ok: true,
          command: "extension_inspect",
          status: "ok",
          value: { frames: [{ api: deepDomApi, closed: [] }] },
        });
      }

      return envelope({
        ok: true,
        command: "extension_inspect",
        status: "ok",
        value: {
          meta: { url: "moz-extension://abc/chrome_url_overrides/newtab.html", title: "NT" },
          summary: { bodyChildCount: 3 },
        },
      });
    },
  };
});

const listed: Array<{ url: string; title: string; id: number }> = [];
const navigations: string[] = [];
vi.mock("../lib/bridge-tabs", () => ({
  listBridgeTabs: async () => ({ tabs: listed }),
  navigateToUrlViaBridge: async (_p: string, _b: string, url: string, _t?: number, _tool?: string, target: { newTab?: boolean; background?: boolean } = {}) => {
    navigations.push(target.newTab ? `${url} new background:${target.background}` : url);
    if (target.newTab) listed.push({ url, title: "New", id: 99 });

    return envelope({ ok: true, command: "extension_inspect", status: "navigated", value: {} });
  },
  resolveBridgeBaseUrl: async () => "moz-extension://abc/",
}));

let rdpPort: number | null = null;
vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => null, resolveRdpPort: async () => (rdpPort === null ? null : { port: rdpPort, source: "contract" as const }) };
});

const rdpTabs = [
  { actor: "tab3", url: "https://example.com/", title: "Example Domain", selected: true },
  { actor: "tab17", url: "https://example.org/", title: "Example Domain" },
];
const rdpReads: Array<{ actor: string | undefined; expression: string }> = [];
vi.mock("../lib/rdp", async (importOriginal) => {
  const actual = await importOriginal<typeof RdpModule>();

  return {
    ...actual,
    rdpCollectConsoleMessages: async () => [],
    rdpEvaluateInTab: async (_port: number, options: { select: (tabs: typeof rdpTabs) => (typeof rdpTabs)[number] | undefined; expression: string }) => {
      const tab = options.select(rdpTabs);
      rdpReads.push({ actor: tab?.actor, expression: options.expression });
      if (!tab) return { ok: false, name: "TargetNotFound", message: "no open tab matches" };

      return { ok: true, value: { meta: { url: tab.url, title: tab.title, readyState: "complete" }, summary: { styleCount: 1 }, ...(options.expression.includes("document.title") ? { probes: [] } : {}) }, tab };
    },
  };
});

const inspect = await import("../tools/inspect");
const gecko = await import("../tools/inspect-gecko");

const dirs: string[] = [];

function project(manifest: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-inspect-gecko-"));
  dirs.push(dir);
  const dist = path.join(dir, "dist", "firefox");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(manifest));

  return dir;
}

const MANIFEST = {
  manifest_version: 2,
  name: "F",
  chrome_url_overrides: { newtab: "chrome_url_overrides/newtab.html" },
  sidebar_action: { default_panel: "sidebar/index.html" },
};

afterEach(() => {
  calls.length = 0;
  deepDomApi = null;
  listed.length = 0;
  navigations.length = 0;
  rdpPort = null;
  rdpReads.length = 0;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("extension_inspect on Gecko reads a page inside the extension through its surface relay", () => {
  it("routes a declared override document to its surface context instead of a tab injection", async () => {
    const dir = project(MANIFEST);

    const result = JSON.parse(
      await inspect.handler({
        projectPath: dir,
        browser: "firefox",
        url: "chrome_url_overrides/newtab.html",
        include: ["summary"],
      }),
    );

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const idx = calls[0].indexOf("--context");
    expect(calls[0][idx + 1]).toBe("newtab");
    expect(calls[0]).not.toContain("--url");
    expect(navigations).toEqual([]);
    expect(result.value.surface).toBe("newtab");
    expect(result.value.transport).toBe("bridge");
  });

  it("accepts the full moz-extension url and a bare document name", () => {
    const dir = project(MANIFEST);

    expect(
      gecko.surfaceForExtensionUrl(
        dir,
        "firefox",
        "moz-extension://20bc13c2-7ff4-4103-b112-0c7c6e67d612/chrome_url_overrides/newtab.html?x=1",
      ),
    ).toEqual({ context: "newtab", document: "chrome_url_overrides/newtab.html" });

    expect(gecko.surfaceForExtensionUrl(dir, "firefox", "newtab.html")).toEqual({
      context: "newtab",
      document: "chrome_url_overrides/newtab.html",
    });

    expect(gecko.surfaceForExtensionUrl(dir, "firefox", "sidebar/index.html")).toEqual({
      context: "side-panel",
      document: "sidebar/index.html",
    });

    expect(gecko.surfaceForExtensionUrl(dir, "firefox", "https://example.com/")).toBeNull();
  });

  it("names the declared surfaces when an extension url matches none of them", async () => {
    const dir = project(MANIFEST);

    const result = JSON.parse(
      await inspect.handler({
        projectPath: dir,
        browser: "firefox",
        url: "moz-extension://abc/pages/welcome.html",
        include: ["summary"],
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_NO_SURFACE_DOCUMENT");
    expect(result.error.message).toContain("side-panel, newtab");
    expect(result.error.message).toContain("Script injection cannot reach");
    expect(calls).toEqual([]);
  });

  it("asks for probes in the same shape the Chromium path returns", async () => {
    const dir = project(MANIFEST);

    await inspect.handler({
      projectPath: dir,
      browser: "firefox",
      url: "chrome_url_overrides/newtab.html",
      include: ["summary"],
      probe: ["#ryd-bar-container", "dislike-button-view-model"],
    });

    const expression = calls[0][1];
    expect(expression).toContain("samples: els.slice(0, 3)");
    expect(expression).toContain("textSnippet");
    expect(expression).toContain('"#ryd-bar-container"');
    expect(expression).not.toContain("outerHTML || \"\").slice(0, 200)");
  });

  it("still inspects a web page by url through the page context", async () => {
    const dir = project(MANIFEST);
    listed.push({ url: "https://example.com/", title: "Example", id: 1 });

    await inspect.handler({
      projectPath: dir,
      browser: "firefox",
      url: "https://example.com/",
      include: ["summary"],
    });

    expect(calls).toHaveLength(1);
    const idx = calls[0].indexOf("--context");
    expect(calls[0][idx + 1]).toBe("page");
    expect(calls[0]).toContain("--url");
  });

  it("opens a web url no tab shows in a new background tab and refuses a bare string, navigating no open tab (ledger 1907)", async () => {
    const dir = project(MANIFEST);
    listed.push({ url: "https://example.com/", title: "Example", id: 1 });

    const opened = JSON.parse(await inspect.handler({ projectPath: dir, browser: "firefox", url: "https://new.test/", include: ["summary"] }));
    const bare = JSON.parse(await inspect.handler({ projectPath: dir, browser: "firefox", url: "nothing-like-this", include: ["summary"] }));

    expect(navigations).toEqual(["https://new.test/ new background:true"]);
    expect([opened.ok, opened.value.opened]).toEqual([true, true]);
    expect(opened.warnings.join("\n")).toMatch(/No open tab showed https:\/\/new\.test\/, so this call opened it in a new background tab the way/);
    expect([bare.ok, bare.error.code, bare.hint]).toEqual([false, "E_NO_MATCHING_TARGET", expect.stringMatching(/^Pass part of an open tab's url/)]);
    expect(calls).toHaveLength(1);
  });

describe("extension_inspect on Firefox without allowEval reads through the engine's inspect (ledger 1855)", () => {
  const withoutEval = async <T>(dir: string, read: () => Promise<T>): Promise<T> => {
    registerSession({ pid: process.pid, browser: "firefox", projectPath: dir, command: "dev", allowEval: false });

    try {
      return await read();
    } finally {
      removeSession(dir, "firefox", process.pid);
      removeSessionMarker(dir, "firefox", process.pid);
    }
  };

  it("reads a web page, a surface url and the live state of an MV3 build with the engine's inspect verb, never its eval", async () => {
    const dir = project({ ...MANIFEST, manifest_version: 3 });
    listed.push({ url: "https://example.org/", title: "Example", id: 1 });

    const page = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", url: "example.org", include: ["summary", "meta", "html"] })));
    const surface = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", url: "chrome_url_overrides/newtab.html" })));
    const live = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox" })));

    expect([page.ok, surface.ok, live.ok]).toEqual([true, true, true]);
    expect(calls.map((c) => c[0])).toEqual(["inspect", "inspect", "inspect"]);
    expect(calls[0].slice(calls[0].indexOf("--context"), calls[0].indexOf("--browser"))).toEqual(["--context", "page", "--url", "example.org", "--include", "summary,html", "--max-bytes", "32768"]);
    expect(calls[1].slice(calls[1].indexOf("--context"), calls[1].indexOf("--browser"))).toEqual(["--context", "newtab", "--include", "summary"]);
    expect(page.value.target).toEqual({ url: "https://example.org/", title: "Example" });
    expect(page.value.summary).toEqual({ htmlLength: 90, bodyChildCount: 1 });
    expect(page.value.html).toBe("<html></html>");
    expect(page.warnings.join(" ")).toContain("went through the engine's own inspect");
    expect(live.value.meta).toEqual({ url: "https://example.org/", title: "Example" });
  });

  it("reads a web page and the live state of an MV2 build over the debugger protocol, which needs no scripting API (ledger 1857)", async () => {
    const dir = project(MANIFEST);
    rdpPort = 6000;
    listed.push({ url: "https://example.com/", title: "Example Domain", id: 3 }, { url: "https://example.org/", title: "Example Domain", id: 17 });

    const page = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", url: "https://example.org", include: ["summary", "meta"] })));
    const live = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox" })));

    expect(calls).toEqual([]);
    expect([page.ok, live.ok]).toEqual([true, true]);
    expect(rdpReads.map((r) => r.actor)).toEqual(["tab17", "tab3"]);
    expect([page.value.transport, live.value.transport]).toEqual(["rdp", "rdp"]);
    expect(page.value.meta).toEqual({ url: "https://example.org/", title: "Example Domain", readyState: "complete" });
    expect(page.value.summary).toEqual({ styleCount: 1 });
    const styled = [{ tag: "link", rel: "stylesheet" }, { tag: "link", rel: "icon" }];
    const document = { documentElement: { outerHTML: "" }, querySelectorAll: (sel: string) => styled.filter((el) => sel.includes(`${el.tag}[rel="${el.rel}"]`)) };
    expect(runInNewContext(rdpReads[0].expression, { document, location: { href: "x" } }).summary).toEqual({ htmlLength: 0, scriptCount: 0, styleCount: 1, extensionRootCount: 0, bodyChildCount: 0 });
    expect(live.value.target).toEqual({ url: "https://example.com/", title: "Example Domain" });
    expect(page.warnings).toContain("Because this firefox build is MV2, which has no scripting API, https://example.org was read over the debugger protocol, in the page's own world (not the content-script world).");
    expect(JSON.stringify([page, live])).not.toContain("engine's own inspect");
  });

  it("refuses an MV2 page read with no debugger port without naming a context the tool does not take", async () => {
    const dir = project(MANIFEST);

    const refused = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", include: ["summary"] })));

    expect(refused.error.code).toBe("E_PAGE_NOT_SCRIPTABLE");
    expect(refused.error.message).toBe("the active tab was not read: this firefox build is MV2, which has no scripting API, and this session's contract records no debugger (RDP) port to read the tab over instead.");
    expect(JSON.stringify(refused)).not.toMatch(/context|background/);
  });

  it("probes a web page and the selected tab over the debugger protocol, and keeps the eval route with the grant (ledger 1859)", async () => {
    const dir = project({ ...MANIFEST, manifest_version: 3 });
    const mv2 = project(MANIFEST);
    rdpPort = 6000;
    listed.push({ url: "https://example.org/", title: "Example Domain", id: 17 });

    const page = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", url: "https://example.org", probe: ["#x"], include: ["meta"] })));
    const live = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", include: ["dom_snapshot", "extension_roots"] })));
    const old = JSON.parse(await withoutEval(mv2, () => inspect.handler({ projectPath: mv2, browser: "firefox", url: "https://example.org", probe: ["#x"] })));

    expect(calls).toEqual([]);
    expect(navigations).toEqual([]);
    expect([page.error?.code, live.error?.code, old.error?.code]).toEqual([undefined, undefined, undefined]);
    expect([page.ok, live.ok, old.ok, page.value.transport, live.value.transport]).toEqual([true, true, true, "rdp", "rdp"]);
    expect(rdpReads.map((r) => r.actor)).toEqual(["tab17", "tab3", "tab17"]);
    expect(rdpReads[0].expression).toContain('const selectors = ["#x"];');
    expect(page.value.meta).toEqual({ url: "https://example.org/", title: "Example Domain", readyState: "complete" });
    expect(page.warnings).toEqual(["Because this firefox session was started without allowEval: true, https://example.org was read over the debugger protocol, in the page's own world (not the content-script world)."]);
    expect(live.warnings).toEqual(["Because this firefox session was started without allowEval: true, the active tab was read over the debugger protocol, in the page's own world (not the content-script world)."]);
    expect(old.warnings).toEqual(["Because this firefox build is MV2, which has no scripting API, https://example.org was read over the debugger protocol, in the page's own world (not the content-script world)."]);

    const granted = JSON.parse(await inspect.handler({ projectPath: dir, browser: "firefox", url: "https://example.org", probe: ["#x"], include: ["meta"] }));
    expect([granted.value.transport, calls.map((c) => c[0]), rdpReads.length]).toEqual(["bridge", ["eval"], 3]);
  });

  it("says a JavaScript-looking probe needs allowEval instead of naming extension_eval (ledger 1853)", async () => {
    const dir = project({ ...MANIFEST, manifest_version: 3 });
    rdpPort = 6000;
    listed.push({ url: "https://example.org/", title: "Example Domain", id: 17 });

    const page = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", url: "https://example.org", probe: ["document.title"] })));

    expect(page.warnings).toContain('Probes are CSS selectors run through querySelectorAll against the live page, NOT JavaScript expressions. "document.title" parsed as selectors and will match nothing. Evaluating JS needs a session started with allowEval: true.');
    expect(page.warnings.join(" ")).not.toContain("extension_eval");
  });

  it("still refuses deepDom, and probes on an extension surface, with E_EVAL_DISABLED before asking the engine", async () => {
    const dir = project(MANIFEST);
    rdpPort = 6000;

    const deep = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", url: "example.org", probe: ["#x"], deepDom: true })));
    const surface = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", url: "chrome_url_overrides/newtab.html", probe: ["#x"], include: ["dom_snapshot"] })));
    const byTarget = JSON.parse(await withoutEval(dir, () => inspect.handler({ projectPath: dir, browser: "firefox", targetId: "server1.conn0.child2/tab1", deepDom: true })));

    expect([calls, rdpReads]).toEqual([[], []]);
    expect([deep.error.code, surface.error.code, byTarget.error.code]).toEqual(["E_EVAL_DISABLED", "E_EVAL_DISABLED", "E_EVAL_DISABLED"]);
    expect(deep.error.message).toBe("Nothing was inspected: deepDom is read on firefox by running code in the page, and this session was started without allowEval: true, so no session token exists.");
    expect(deep.hint).toContain("Call extension_dev again with allowEval: true and replace: true");
    expect(deep.hint).toContain("the same call without deepDom reads this page over the debugger protocol");
    expect(surface.error.message).toContain("probe and dom_snapshot are read on firefox by running code in the page");
    expect(surface.hint).toContain("extension_inspect still answers summary, meta, html and console here, and reads probe, dom_snapshot and extension_roots on a web page or a targetId over the debugger protocol");
    expect(byTarget.hint).toContain("the same call without deepDom reads this targetId over the debugger protocol");
  });
});

describe("deepDom on Gecko says whether closed roots could be seen at all", () => {
  it("notes a context that cannot see closed roots instead of listing none", async () => {
    const dir = project(MANIFEST);
    deepDomApi = false;
    listed.push({ url: "https://a.test/", title: "A", id: 1 });
    const out = JSON.parse(
      await inspect.handler({ projectPath: dir, browser: "firefox", url: "https://a.test/", deepDom: true, include: [] }),
    );
    expect(out.value.closedShadowRootsVisible).toBe(false);
    expect(out.warnings.join("\n")).toMatch(/could not be seen/);
  });

  it("reports visible closed roots plainly when the api is there", async () => {
    const dir = project(MANIFEST);
    deepDomApi = true;
    listed.push({ url: "https://a.test/", title: "A", id: 1 });
    const out = JSON.parse(
      await inspect.handler({ projectPath: dir, browser: "firefox", url: "https://a.test/", deepDom: true, include: [] }),
    );
    expect(out.value.closedShadowRootsVisible).toBe(true);
    expect(out.warnings.join("\n")).not.toMatch(/could not be seen/);
  });
});
});

describe("extension_inspect on Safari carries only notes that apply to Safari", () => {
  it("978: reads the page with no RDP console note, and says where the console is only when console was asked for", async () => {
    const dir = project(MANIFEST);

    const plain = JSON.parse(await inspect.handler({ projectPath: dir, browser: "safari" }));

    expect(plain.ok).toBe(true);
    expect(JSON.stringify(plain)).not.toMatch(/\bRDP\b|rdpPort|Firefox|Gecko/);

    const asked = JSON.parse(await inspect.handler({ projectPath: dir, browser: "safari", include: ["meta", "console"] }));

    expect(JSON.stringify(asked)).not.toMatch(/\bRDP\b|rdpPort|Firefox|Gecko/);
    expect(asked.warnings.join(" ")).toContain("extension_logs_read");
  });
});
