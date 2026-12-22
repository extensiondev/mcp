import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import { describe, it, expect, afterEach, vi } from "vitest";

import { actFailure, actVerbAnswer } from "./fixtures/engine-answers";

import type { RdpTab } from "../lib/rdp";
import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";
import type * as RdpModule from "../lib/rdp";
import type * as LogsFilterModule from "../tools/logs-filter";

const calls: string[][] = [];
let respond: () => string = () => JSON.stringify({ ok: true });

vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      calls.push(cli);

      return respond();
    },
  };
});

let rdpPort: number | null = 9222;
vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return {
    ...actual,
    resolveRdpPort: async () =>
      rdpPort === null ? null : { port: rdpPort, source: "contract" as const },
  };
});

const rdpCalls: Array<{ expression: string; picked: RdpTab | null | undefined }> = [];
let openTabs: RdpTab[] = [];
let rdpFails = false;

vi.mock("../lib/rdp", async (importOriginal) => {
  const actual = await importOriginal<typeof RdpModule>();

  return {
    ...actual,
    rdpListTabs: async () => openTabs,
    rdpEvaluateInTab: async (
      _port: number,
      options: { select: (tabs: RdpTab[]) => RdpTab | null | undefined; expression: string },
    ) => {
      const picked = options.select(openTabs);
      rdpCalls.push({ expression: options.expression, picked });
      if (rdpFails) throw new Error("RDP connect timed out after 10000ms");
      if (!picked) return { ok: false, name: "TargetNotFound", message: "no open tab matches" };
      if (!options.expression.includes("summary:")) return { ok: true, value: { elements: [], elementCount: 0, elementsTruncated: false }, tab: { url: String(picked.url), title: "panel" } };

      return {
        ok: true,
        value: { context: "page", url: picked.url, title: "panel", summary: { htmlLength: 199 } },
        tab: { url: String(picked.url), title: "panel" },
      };
    },
  };
});

let logLines: Array<Record<string, unknown>> = [];
vi.mock("../tools/logs-filter", async (importOriginal) => {
  const actual = await importOriginal<typeof LogsFilterModule>();

  return { ...actual, readLogEvents: () => logLines };
});

const domSnapshot = await import("../tools/dom-snapshot");

const PANEL = "moz-extension://1e5c8097-57a9-4052-bd54-d5d37a7086de/pages/panel.html";

const missingHostPermission = () =>
  actVerbAnswer(
    actFailure(
      "inspect",
      {
        code: "E_TARGET_NOT_FOUND",
        name: "TargetNotFound",
        message: "Missing host permission for the tab",
        engine: "firefox",
      },
      "not-found",
    ),
    "extension_dom_snapshot",
  );

afterEach(() => {
  calls.length = 0;
  rdpCalls.length = 0;
  openTabs = [];
  rdpPort = 9222;
  rdpFails = false;
  logLines = [];
  respond = () => JSON.stringify({ ok: true });
});

describe("dom_snapshot of a page inside the extension on Gecko", () => {
  it("reads the page over the debugger protocol when the bridge cannot inject into it", async () => {
    respond = missingHostPermission;
    openTabs = [
      { actor: "tab1", url: "https://example.com/", title: "Example" },
      { actor: "tab2", url: PANEL, title: "panel" },
    ];

    const result = JSON.parse(
      await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.url).toBe(PANEL);
    expect(result.value.summary.htmlLength).toBe(199);
    expect(rdpCalls[0].picked?.actor).toBe("tab2");
    expect(result.warnings.join(" ")).toContain("debugger protocol");
  });

  it("asks for the html only when the caller did", async () => {
    respond = missingHostPermission;
    openTabs = [{ actor: "tab2", url: PANEL, title: "panel" }];

    await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL });
    await domSnapshot.handler({
      projectPath: "/p",
      browser: "firefox",
      url: PANEL,
      include: ["summary", "html"],
      maxBytes: 4096,
    });

    expect(rdpCalls[0].expression).toContain("if (false)");
    expect(rdpCalls[1].expression).toContain("if (true)");
    expect(rdpCalls[1].expression).toContain("var cap = 4096;");
  });

  it("keeps the engine's refusal when no tab shows the page, the port is absent, or the protocol fails", async () => {
    respond = missingHostPermission;

    const noTab = JSON.parse(
      await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL }),
    );
    rdpPort = null;
    const noPort = JSON.parse(
      await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL }),
    );
    rdpPort = 9222;
    rdpFails = true;
    openTabs = [{ actor: "tab2", url: PANEL, title: "panel" }];
    const failed = JSON.parse(
      await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL }),
    );

    for (const result of [noTab, noPort, failed]) {
      expect(result.ok).toBe(false);
      expect(result.error.message).toBe("Missing host permission for the tab");
    }
  });

  it("leaves a web page and a snapshot the bridge answered alone", async () => {
    respond = missingHostPermission;
    await domSnapshot.handler({
      projectPath: "/p",
      browser: "firefox",
      url: "https://example.com/",
    });

    respond = () => JSON.stringify({ ok: true, value: { url: PANEL } });
    await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL });

    expect(rdpCalls).toHaveLength(0);
  });

  it("reads a web page of an MV2 build over the debugger protocol when the engine has no scripting API to inject with (ledger 1857)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-snapshot-mv2-"));
    fs.mkdirSync(path.join(dir, "dist", "firefox"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "firefox", "manifest.json"), JSON.stringify({ manifest_version: 2, name: "F" }));
    const noScripting = (message: string) => () =>
      actVerbAnswer(actFailure("inspect", { code: "E_NOT_IMPLEMENTED", name: "Unsupported", message, engine: "firefox" }), "extension_dom_snapshot");
    respond = noScripting('chrome.scripting is not available on this engine (MV2 has no scripting API); use context: "background"');
    openTabs = [
      { actor: "tab3", url: "https://example.com/", title: "Example Domain", selected: true },
      { actor: "tab17", url: "https://example.org/", title: "Example Domain" },
    ];

    try {
      const byUrl = JSON.parse(await domSnapshot.handler({ projectPath: dir, browser: "firefox", url: "example.org" }));
      const live = JSON.parse(await domSnapshot.handler({ projectPath: dir, browser: "firefox" }));
      respond = noScripting('cannot inject into tab 3: chrome.scripting is not available on this engine; use context: "background"');
      const other = JSON.parse(await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: "example.org" }));

      expect([byUrl.ok, live.ok, other.ok]).toEqual([true, true, false]);
      expect(rdpCalls.map((c) => c.picked?.actor)).toEqual(["tab17", "tab3"]);
      expect(byUrl.value.url).toBe("https://example.org/");
      expect(byUrl.warnings).toContain("Because this firefox build is MV2, which has no scripting API, example.org was read over the debugger protocol, in the page's own world (not the content-script world).");
      expect(live.warnings.join(" ")).toContain("the active tab was read over the debugger protocol");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads include elements over the debugger protocol on Firefox and keeps it null only where no debug port exists (ledger 2104)", async () => {
    respond = () => JSON.stringify({ ok: true, value: { context: "page", url: PANEL, summary: { htmlLength: 10 } } });
    openTabs = [
      { actor: "tab1", url: "https://example.com/", title: "Example" },
      { actor: "tab2", url: PANEL, title: "panel" },
    ];

    const firefox = JSON.parse(
      await domSnapshot.handler({ projectPath: "/p", browser: "firefox", context: "page", url: "pages/panel.html", include: ["elements"] }),
    );
    const safari = JSON.parse(
      await domSnapshot.handler({ projectPath: "/p", browser: "safari", context: "page", url: "pages/panel.html", include: ["elements"] }),
    );

    expect(firefox.ok).toBe(true);
    expect(firefox.value).toMatchObject({ elements: [], elementCount: 0, elementsTruncated: false, summary: { htmlLength: 10 } });
    expect(rdpCalls.map((c) => c.picked?.actor)).toEqual(["tab2"]);
    expect(firefox.warnings.join(" ")).not.toMatch(/Chromium only|value\.elements is null/);
    expect(safari.value.elements).toBeNull();
    expect(safari.warnings.join(" ")).toContain("extension_eval");
    expect(safari.warnings.join(" ")).not.toMatch(/once it is reachable|no open tab shows/);
  });

  it("names the element reads when Firefox html is cut, and only the smaller reads on Safari", async () => {
    respond = () => JSON.stringify({ ok: true, value: { context: "page", url: "https://example.com/", summary: { htmlLength: 4_000 }, html: "x".repeat(4_000) } });

    const firefox = JSON.parse(await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: "https://example.com/", context: "page", include: ["html"], maxBytes: 1_000 }));
    const safari = JSON.parse(await domSnapshot.handler({ projectPath: "/p", browser: "safari", url: "https://example.com/", context: "page", include: ["html"], maxBytes: 1_000 }));

    expect(firefox.value.htmlTruncated).toBe(true);
    expect(firefox.hint).toContain('include: ["elements"]');
    expect(firefox.hint).toContain("extension_element_read");
    expect(safari.hint).toContain('To read less, pass a smaller maxBytes, or include: ["summary"] alone for the counts.');
    expect(safari.hint).not.toMatch(/extension_element_read|"elements"/);
  });

  it("does not take the protocol on Chromium", async () => {
    respond = missingHostPermission;
    await domSnapshot.handler({
      projectPath: "/p",
      browser: "chrome",
      url: "chrome-extension://abc/pages/panel.html",
    });

    expect(rdpCalls).toHaveLength(0);
  });
});

describe("the snapshot built over the protocol", () => {
  const html = '<html><head><title>panel</title></head><body><div id="extension-root"></div></body></html>';
  const fakeDocument = {
    title: "panel",
    documentElement: { outerHTML: html },
    body: { children: [1] },
    querySelectorAll: (selector: string) =>
      selector === "*" ? [] : selector.startsWith("#extension-root") ? [1] : [],
  };

  it("carries the fields the engine's own snapshot carries", () => {
    const snap = vm.runInNewContext(domSnapshot.protocolSnapshotExpression(false, 262144), {
      document: fakeDocument,
      location: { href: "moz-extension://uuid/pages/panel.html" },
    });

    expect(Object.keys(snap)).toEqual(["context", "url", "title", "summary"]);
    expect(Object.keys(snap.summary)).toEqual([
      "htmlLength",
      "scriptCount",
      "styleCount",
      "extensionRootCount",
      "openShadowRoots",
      "bodyChildCount",
    ]);

    expect(snap.summary.htmlLength).toBe(html.length);
    expect(snap.summary.extensionRootCount).toBe(1);
  });

  it("caps the html and says so", () => {
    const snap = vm.runInNewContext(domSnapshot.protocolSnapshotExpression(true, 20), {
      document: fakeDocument,
      location: { href: "moz-extension://uuid/pages/panel.html" },
    });

    expect(snap.html).toBe(html.slice(0, 20));
    expect(snap.htmlTruncated).toBe(true);
  });
});

describe("the element list rides every protocol read of extension_dom_snapshot", () => {
  const fakeDocument = {
    title: "panel",
    documentElement: { outerHTML: "<html></html>" },
    body: { children: [] },
    querySelectorAll: () => [],
  };

  it("offers include: elements and asks the page for the list only when the caller did", async () => {
    expect(domSnapshot.schema.inputSchema.properties.include.items.enum).toEqual(["summary", "html", "elements", "outline"]);

    respond = missingHostPermission;
    openTabs = [{ actor: "tab2", url: PANEL, title: "panel" }];
    await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL });
    await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL, include: ["elements"] });

    expect(rdpCalls[0].expression).not.toContain("snap.elements");
    expect(rdpCalls[1].expression).toContain("snap.elements");
  });

  it("adds elements, elementCount and elementsTruncated beside the summary when asked", () => {
    const snap = vm.runInNewContext(domSnapshot.protocolSnapshotExpression(false, 262144, true), {
      document: fakeDocument,
      location: { href: "moz-extension://uuid/pages/panel.html" },
    });

    expect(Object.keys(snap)).toEqual(["context", "url", "title", "summary", "elements", "elementCount", "elementsTruncated"]);
    expect(snap.elements).toEqual([]);
    expect(snap.elementCount).toBe(0);
    expect(snap.elementsTruncated).toBe(false);
  });
});

describe("1575: withConsole by targetId answers the page's lines from the session log", () => {
  it("collects the lines of the session's own extension page and names the logs_read call on a web page", async () => {
    openTabs = [
      { actor: "tab1", browserId: 7, url: "https://example.com/", title: "Example" },
      { actor: "tab2", browserId: 8, url: PANEL, title: "panel" },
    ];

    logLines = [
      { seq: 1, level: "log", context: "popup", url: PANEL, message: "first" },
      { seq: 2, level: "log", context: "background", url: "moz-extension://1e5c8097-57a9-4052-bd54-d5d37a7086de/sw.js", message: "worker" },
      { seq: 3, level: "error", context: "popup", url: `${PANEL}#x`, message: "second" },
    ];

    const own = JSON.parse(await domSnapshot.handler({ projectPath: "/p", targetId: "8", withConsole: true, browser: "firefox" }));

    expect(own.value.console).toEqual([
      { seq: 1, level: "log", context: "popup", message: "first" },
      { seq: 3, level: "error", context: "popup", message: "second" },
    ]);

    expect(JSON.stringify(own.warnings ?? [])).not.toContain("not collected");

    const web = JSON.parse(await domSnapshot.handler({ projectPath: "/p", targetId: "7", withConsole: 5, browser: "firefox" }));

    expect(web.value.console).toBeUndefined();
    expect(web.warnings.join(" ")).toContain('extension_logs_read {"url": "https://example.com/", "limit": 5}');
  });
});

describe("the engine's page outline", () => {
  const outline = '@e3 [main]\n  @e4 [textbox] "Email"\n… 2 lines omitted (2 interactive): @e1 [navigation] 2. Read one container with --root @e1, or raise --max-chars.';
  const named = '@e3 [main]\n  @e4 [textbox] "Email"\n… 2 lines omitted (2 interactive): @e1 [navigation] 2. Read one container with within: @e1, or raise maxBytes.';

  it("asks the engine for the outline with its cap and root, and keeps what the engine answers", async () => {
    respond = () => JSON.stringify({ ok: true, value: { context: "page", url: "https://example.com/", outline, outlineLines: 4, outlineOmitted: 2, outlineTruncated: true }, warnings: ["outline cut to 2 of 4 lines by --max-chars. Its last line names what was left out"] });

    const result = JSON.parse(await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: "https://example.com/", context: "page", include: ["outline"], maxBytes: 700, within: "@e3" }));
    const cli = calls[calls.length - 1]!;

    expect(cli.slice(cli.indexOf("--include"), cli.indexOf("--browser"))).toEqual(["--include", "outline", "--max-bytes", "700", "--max-chars", "700", "--root", "@e3"]);
    expect(result.value.outline).toBe(named);
    expect(result.warnings).toEqual(["outline cut to 2 of 4 lines by maxBytes. Its last line names what was left out"]);
  });

  it("never sends a selector or an element-list ref as the outline root", async () => {
    await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: "https://example.com/", context: "page", include: ["outline"], within: "#main" });
    await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: "https://example.com/", context: "page", include: ["outline", "elements"], within: "@e3" });

    expect(calls.flat()).not.toContain("--root");
  });

  it("says an answer read over the protocol holds no outline, and how to get one", async () => {
    respond = missingHostPermission;
    openTabs = [{ actor: "tab2", url: PANEL, title: "panel" }];

    const result = JSON.parse(await domSnapshot.handler({ projectPath: "/p", browser: "firefox", url: PANEL, include: ["outline"] }));

    expect(result.ok).toBe(true);
    expect(result.value.outline).toBeUndefined();
    expect(result.warnings).toContainEqual(expect.stringContaining("could not read this page, so this answer came over the debug port and holds no outline"));
  });
});
