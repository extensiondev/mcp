import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { startFakeChrome } from "./fixtures/fake-chrome";
import { solidPng } from "./fixtures/png";
import { writeEvalToken, writeModernContract } from "./fixtures/ready-contract";

import type * as ActModule from "../lib/act";
import type * as OpenModule from "../tools/open";

const calls: string[][] = [];
const engineAnswers: Array<() => string> = [];
vi.mock("../lib/session-paths", async (importOriginal) => {
  const original = await importOriginal<{ evalTokenPresent: (projectPath: string, browser: string) => boolean }>();

  return { ...original, evalTokenPresent: (projectPath: string, browser: string) => browser === "firefox" || original.evalTokenPresent(projectPath, browser) };
});

vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      calls.push(cli);

      return engineAnswers.length ? engineAnswers.shift()!() : JSON.stringify({ ok: true });
    },
  };
});

const opens: unknown[] = [];
let openReply: null | (() => string) = null;
vi.mock("../tools/open", async (importOriginal) => {
  const actual = await importOriginal<typeof OpenModule>();

  return {
    ...actual,
    handler: async (args: Parameters<typeof actual.handler>[0]) => {
      if (!openReply) return actual.handler(args);

      opens.push(args);

      return openReply();
    },
  };
});

const domSnapshot = await import("../tools/dom-snapshot");
const evalTool = await import("../tools/eval");
const openTool = await import("../tools/open");
const screenshot = await import("../tools/screenshot");

afterEach(() => {
  calls.length = 0;
  engineAnswers.length = 0;
  opens.length = 0;
  openReply = null;
});

const closedPopup = () =>
  JSON.stringify({
    schema: 1,
    ok: false,
    command: "extension_dom_snapshot",
    status: "not-found",
    value: null,
    error: { code: "E_TARGET_NOT_FOUND", name: "Unsupported", message: "surface 'popup' is not open", engine: "chromium" },
    warnings: [],
  });

describe("518: dom_snapshot opens a closed surface before reading it", () => {
  it("opens the popup the way extension_open does, reads it again and says opened: true", async () => {
    engineAnswers.push(closedPopup, () => JSON.stringify({ ok: true, value: { url: "chrome-extension://abc/popup.html", summary: { bodyChildCount: 2 } } }));
    openReply = () => JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: { surface: "popup", opened: true } });

    const result = JSON.parse(await domSnapshot.handler({ projectPath: "/p", browser: "chrome", context: "popup" }));

    expect(opens).toEqual([{ projectPath: "/p", browser: "chrome", surface: "popup", timeout: undefined, asTab: true }]);
    expect(calls.filter((cli) => cli[0] === "inspect")).toHaveLength(2);
    expect(result.ok).toBe(true);
    expect(result.value).toMatchObject({ url: "chrome-extension://abc/popup.html", opened: true });
    expect(result.warnings.join(" ")).toContain('opened it the way extension_open surface: "popup", asTab: true does');
  });

  it("says where a popup it opened rendered and that a tab-rendered one cannot see the person's active tab", async () => {
    const asTab = () => JSON.stringify({ ok: true, command: "extension_open", status: "navigated", value: { renderedAsTab: { surface: "popup" }, target: { url: "moz-extension://abc/popup.html" } } });
    const toolbar = () => JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: { opened: "popup" } });

    for (const [reply, renderedAs, words] of [
      [asTab, "tab", "tabs.query({active: true, currentWindow: true}) answers this tab itself or another extension's page (such as the dev helper's welcome tab, which it cannot read), not the page the person is on"],
      [toolbar, "toolbar-popup", "opened by the extension's own openPopup call, not by the person's click"],
    ] as const) {
      engineAnswers.push(closedPopup, () => JSON.stringify({ ok: true, value: { count: 0 } }));
      openReply = reply;

      const result = JSON.parse(await evalTool.handler({ projectPath: "/p", browser: "firefox", context: "popup", expression: "1" }));
      const warnings = result.warnings.join(" ");

      expect(result.value).toMatchObject({ opened: true, renderedAs });
      expect(warnings).toContain(words);
      expect(warnings).toContain("ask the person to click the extension's toolbar button on their page");
    }
  });

  it("answers only the warnings a popup eval's value does not disprove, one activeTab warning, and says a repeated set once", async () => {
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "mcp-popup-warnings-"));
    fs.mkdirSync(nodePath.join(dir, "dist", "firefox"), { recursive: true });
    fs.writeFileSync(nodePath.join(dir, "dist", "firefox", "manifest.json"), JSON.stringify({ manifest_version: 2, name: "W", browser_action: { default_popup: "popup.html" }, permissions: ["activeTab"] }));
    const opened = () =>
      JSON.stringify({
        ok: true,
        command: "extension_open",
        status: "ok",
        value: { opened: "popup", confirmed: false },
        warnings: [
          "Firefox refused the popup at first because no browser window had the focus (another app was in front), so this server focused the session's window (window 3) through the extension's background and opened the popup again; that window is now in front of the person's other apps.",
          "The engine reported the popup as opened, and this server could not confirm a document for it: no tab shows popup.html on the debugger (RDP) tab list, which lists tabs only, so a popup window is not seen there. Read it with extension_dom_snapshot context: 'popup' to be sure.",
          openTool.activeTabWithoutClick(dir, "firefox", "open"),
        ],
      });

    const call = async () => {
      engineAnswers.push(closedPopup, () => JSON.stringify({ ok: true, value: "1,742" }));
      openReply = opened;

      return JSON.parse(await evalTool.handler({ projectPath: dir, browser: "firefox", context: "popup", expression: "document.querySelector('#count').textContent" }));
    };

    try {
      const first = await call();
      const again = await call();
      const warnings: string[] = first.warnings;

      expect(first.value).toMatchObject({ result: "1,742", opened: true, renderedAs: "toolbar-popup" });
      expect(warnings.join(" ")).not.toContain("could not confirm a document");
      expect(warnings.join(" ")).not.toContain("fail here too");
      expect(warnings.filter((w) => w.includes("activeTab"))).toHaveLength(1);
      expect(warnings.join(" ")).toContain("fail unless the tab still holds a grant from an earlier click by the person");
      expect(warnings).toHaveLength(2);
      expect(again.value).toMatchObject({ result: "1,742", opened: true });
      expect(again.warnings).toEqual(["The 2 warnings are unchanged from the previous extension_eval call on this session, so they are not repeated here."]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says a Firefox eval carries no user activation when the expression clicks", async () => {
    engineAnswers.push(() => JSON.stringify({ ok: true, value: null }));

    const firefox = JSON.parse(await evalTool.handler({ projectPath: "/p", browser: "firefox", context: "popup", expression: "document.querySelector('#copy').click()" }));
    engineAnswers.push(() => JSON.stringify({ ok: true, value: 2 }));
    const plain = JSON.parse(await evalTool.handler({ projectPath: "/p", browser: "firefox", context: "popup", expression: "1 + 1" }));

    expect(firefox.warnings.join(" ")).toContain("firefox runs extension_eval with no user activation, so what needs the person's input is refused here: clipboard writes (NotAllowedError)");
    expect(JSON.stringify(plain.warnings ?? [])).not.toContain("user activation");
    expect(evalTool.schema.description).toContain("a user gesture on Chromium only.");
    expect(firefox.warnings.join(" ")).not.toContain("user input handler");
  });

  it("refuses with the open's own reason when the popup does not open, reading nothing twice", async () => {
    engineAnswers.push(closedPopup);
    openReply = () =>
      JSON.stringify({
        ok: false,
        command: "extension_open",
        status: "no-surface",
        error: { code: "E_NO_SURFACE_DOCUMENT", name: "NoSurfaceDocument", message: "This extension declares no popup: nothing in its manifest sets action.default_popup." },
        hint: "Open one of the declared surfaces instead.",
      });

    const result = JSON.parse(await domSnapshot.handler({ projectPath: "/p", browser: "chrome", context: "popup" }));

    expect(opens).toHaveLength(1);
    expect(calls.filter((cli) => cli[0] === "inspect")).toHaveLength(1);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("no-surface");
    expect(result.error.code).toBe("E_NO_SURFACE_DOCUMENT");
    expect(result.error.message).toContain("The popup was not open (surface 'popup' is not open)");
    expect(result.error.message).toContain("declares no popup");
    expect(result.hint).toBe("Open one of the declared surfaces instead.");
    expect(result.value).toMatchObject({ surface: "popup", opened: false });
  });

  it("never opens for a targetId read or a content read", async () => {
    openReply = () => JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: {} });
    engineAnswers.push(closedPopup);

    await domSnapshot.handler({ projectPath: "/p", browser: "chrome", context: "content" });

    expect(opens).toEqual([]);
  });
});

describe("dom_snapshot targeting", () => {
  it("no longer demands a tab id for content", async () => {
    const result = JSON.parse(
      await domSnapshot.handler({ projectPath: "/p", context: "content" }),
    );

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("inspect");
    expect(calls[0]).not.toContain("--tab");
  });

  it("passes url through as the target selector", async () => {
    await domSnapshot.handler({
      projectPath: "/p",
      context: "content",
      url: "https://example.com",
    });

    expect(calls[0]).toContain("--url");
    expect(calls[0][calls[0].indexOf("--url") + 1]).toBe("https://example.com");
  });

  it("still honors an explicit tab id", async () => {
    await domSnapshot.handler({ projectPath: "/p", context: "page", tab: 7 });

    expect(calls[0][calls[0].indexOf("--tab") + 1]).toBe("7");
  });

  it("listTabs is a discovery call that ignores the other args, and answers an object a stamp can join (1572)", async () => {
    const tabs = [{ id: 4, url: "https://example.com/", title: "Example", active: true }];
    engineAnswers.push(() => JSON.stringify({ schema: 1, ok: true, command: "extension_dom_snapshot", status: "ok", value: tabs, error: null, warnings: [] }));

    const out = JSON.parse(await domSnapshot.handler({
      projectPath: "/p",
      listTabs: true,
      context: "content",
      tab: 7,
    }));

    expect(out.status).toBe("listed-tabs");
    expect(out.value).toEqual({ browser: "chrome", tabs });
    expect(calls[0]).toContain("--list-tabs");
    expect(calls[0]).not.toContain("--tab");
    expect(calls[0]).not.toContain("--context");
  });
});

describe("eval targeting", () => {
  it("forwards url without requiring a tab id", async () => {
    await evalTool.handler({
      projectPath: "/p",
      expression: "document.title",
      context: "content",
      url: "https://example.com",
    });

    expect(calls[0]).toContain("--url");
    expect(calls[0]).not.toContain("--tab");
  });

  it("sends neither selector when targeting the active tab", async () => {
    await evalTool.handler({
      projectPath: "/p",
      expression: "1 + 1",
      context: "content",
    });

    expect(calls[0]).not.toContain("--url");
    expect(calls[0]).not.toContain("--tab");
  });
});

describe("open command validates against the manifest", () => {
  const dirs: string[] = [];

  function projectWithCommands(commands: Record<string, unknown> | undefined) {
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "mcp-open-cmd-"));
    dirs.push(dir);
    fs.mkdirSync(nodePath.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      nodePath.join(dir, "src", "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "F", ...(commands ? { commands } : {}) }),
    );

    return dir;
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("refuses an undeclared command and lists the real ones", async () => {
    const dir = projectWithCommands({ "toggle-speed": { suggested_key: {} } });

    const result = JSON.parse(
      await openTool.handler({ projectPath: dir, surface: "command", name: "toggle-sped" }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.name).toBe("UnknownCommand");
    expect(result.error.code).toBe("E_UNKNOWN_COMMAND");
    expect(result.status).toBe("unknown-command");
    expect(result.value.declaredCommands).toEqual(["toggle-speed"]);
    expect(calls).toHaveLength(0);
  });

  it("allows a declared command through", async () => {
    const dir = projectWithCommands({ "toggle-speed": { suggested_key: {} } });

    await openTool.handler({ projectPath: dir, surface: "command", name: "toggle-speed" });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--name");
  });

  it("1697: a command replay and a background eval warn when two service workers share the background url", async () => {
    const dir = projectWithCommands({ "highlight-headings": { suggested_key: {} } });
    const id = "abcdefghijklmnopabcdefghijklmnop";
    const worker = `chrome-extension://${id}/background/service_worker.js`;
    const chrome = await startFakeChrome([{ id: "SW1", type: "service_worker", url: worker }, { id: "SW2", type: "service_worker", url: worker }], () => undefined);

    try {
      writeModernContract(dir, "chrome", { cdpPort: chrome.port, extensionId: id });
      engineAnswers.push(
        () => JSON.stringify({ ok: true, command: "extension_open", status: "ok", value: { triggered: "command", listeners: 1 } }),
        () => JSON.stringify({ ok: false, command: "extension_eval", status: "error", error: { code: "E_EVAL", message: "Error: No SW" } }),
      );

      const replay = JSON.parse(await openTool.handler({ projectPath: dir, browser: "chrome", surface: "command", name: "highlight-headings" }));

      expect(replay.ok).toBe(true);
      expect(replay.warnings.join(" ")).toContain(`2 at ${worker}`);

      const evaluated = JSON.parse(await evalTool.handler({ projectPath: dir, browser: "chrome", context: "background", expression: "chrome.tabs.query({})" }));

      expect(evaluated.ok).toBe(false);
      expect(evaluated.warnings.join(" ")).toContain("No SW");
      expect(evaluated.hint).toContain("extension_stop");
    } finally {
      await chrome.close();
    }
  });

  it("says so when the manifest declares no commands at all", async () => {
    const dir = projectWithCommands(undefined);

    const result = JSON.parse(
      await openTool.handler({ projectPath: dir, surface: "command", name: "anything" }),
    );

    expect(result.ok).toBe(false);
    expect(result.hint).toContain("no commands at all");
  });
});

describe("1771: context devtools is the extension's DevTools panel in every tool", () => {
  const id = "abcdefghijklmnopabcdefghijklmnop";
  const note = "DevTools panel targetId panel; devtools page targetId reg.";
  const sentence = `context: "devtools" is the extension's DevTools panel (chrome-extension://${id}/panel/index.html, targetId panel); the extension's devtools page that registers it (chrome-extension://${id}/devtools/index.html) is targetId reg: pass that targetId to read it.`;

  async function withRealChrome(run: (dir: string, chrome: Awaited<ReturnType<typeof startFakeChrome>>) => Promise<void>): Promise<void> {
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "mcp-devtools-context-"));
    fs.mkdirSync(nodePath.join(dir, "dist", "chrome"), { recursive: true });
    fs.writeFileSync(nodePath.join(dir, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "D", devtools_page: "devtools/index.html" }));
    const targets = [
      { id: "front", type: "page", url: "devtools://devtools/bundled/devtools_app.html?remoteBase=x" },
      { id: "reg", type: "other", url: `chrome-extension://${id}/devtools/index.html` },
      { id: "panel", type: "iframe", url: `chrome-extension://${id}/panel/index.html`, parentId: "front" },
      { id: "web", type: "page", url: "https://example.com/" },
    ];
    const chrome = await startFakeChrome(targets, (command) => {
      if (command.method === "Runtime.evaluate" && command.params.expression === "missing()") return { result: { type: "object" }, exceptionDetails: { text: "Uncaught", exception: { description: "ReferenceError: missing is not defined" } } };
      if (command.method === "Runtime.evaluate") return { result: { type: "object", value: String(command.params.expression).includes("var snap") ? { context: "page", readIn: command.sessionId } : { readIn: command.sessionId } } };
      if (command.method === "DOM.getFrameOwner") return { backendNodeId: 7 };
      if (command.method === "DOM.getBoxModel") return { model: { content: [0, 0, 320, 0, 320, 240, 0, 240] } };
      if (command.method === "Page.getLayoutMetrics") return { cssVisualViewport: { clientWidth: 320, clientHeight: 240 } };
      if (command.method === "Page.captureScreenshot") return command.sessionId === "S-front" ? { data: solidPng(320, 240).toString("base64") } : { cdpError: "Command can only be executed on top-level targets" };

      return undefined;
    });

    try {
      writeModernContract(dir, "chrome", { cdpPort: chrome.port, extensionId: id });
      writeEvalToken(dir, "chrome");
      await run(dir, chrome);
    } finally {
      await chrome.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it("dom_snapshot and eval read the panel, not the devtools page, and each names the devtools page's targetId", () =>
    withRealChrome(async (dir, chrome) => {
      const snapshot = JSON.parse(await domSnapshot.handler({ projectPath: dir, browser: "chrome", context: "devtools" }));

      expect(calls.filter((cli) => cli[0] === "inspect")).toEqual([]);
      expect(snapshot.value).toMatchObject({ readIn: "S-panel", target: { targetId: "panel" } });
      expect(snapshot.warnings).toContain(note);

      const evaluated = JSON.parse(await evalTool.handler({ projectPath: dir, browser: "chrome", context: "devtools", expression: "1" }));

      expect(evaluated).toMatchObject({ ok: true, value: { result: { readIn: "S-panel" } } });
      expect(evaluated.warnings).toContain(note);
      expect(evaluated.warnings.join(" ")).not.toContain("devtools page that registers it");

      const threw = JSON.parse(await evalTool.handler({ projectPath: dir, browser: "chrome", context: "devtools", expression: "missing()" }));

      expect(threw).toMatchObject({ ok: false, status: "eval-failed" });
      expect(threw.warnings).toEqual([sentence]);

      chrome.targets.splice(2, 1);
      const closed = JSON.parse(await domSnapshot.handler({ projectPath: dir, browser: "chrome", context: "devtools" }));

      expect(closed).toMatchObject({ ok: false, status: "no-target", error: { code: "E_NO_TARGET" } });
      expect(closed.hint).toContain(`The extension's devtools page that registers it (chrome-extension://${id}/devtools/index.html) is targetId reg`);
    }));

  it("1790: extension_screenshot takes context devtools and captures the open panel", () =>
    withRealChrome(async (dir, chrome) => {
      const shot = JSON.parse(await screenshot.handler({ projectPath: dir, browser: "chrome", context: "devtools", path: "shots/panel.png" }));

      expect(shot).toMatchObject({ ok: true, value: { url: `chrome-extension://${id}/panel/index.html`, width: 320, height: 240 } });
      expect(chrome.commands.filter((c) => c.method === "Page.captureScreenshot").map((c) => c.sessionId)).toEqual(["S-front"]);
    }));

  it("1791: every devtools answer names the same pair and echoes context devtools, by context or by the panel's targetId", () =>
    withRealChrome(async (dir) => {
      const snapshot = JSON.parse(await domSnapshot.handler({ projectPath: dir, browser: "chrome", context: "devtools" }));
      const byTarget = JSON.parse(await domSnapshot.handler({ projectPath: dir, browser: "chrome", targetId: "panel" }));
      const evaluated = JSON.parse(await evalTool.handler({ projectPath: dir, browser: "chrome", targetId: "panel", expression: "1" }));
      const shot = JSON.parse(await screenshot.handler({ projectPath: dir, browser: "chrome", targetId: "panel", path: "shots/by-target.png" }));
      const page = JSON.parse(await domSnapshot.handler({ projectPath: dir, browser: "chrome", targetId: "web" }));

      expect([snapshot.value.context, byTarget.value.context, shot.value.context, page.value.context]).toEqual(["devtools", "devtools", "devtools", "page"]);
      for (const read of [snapshot, byTarget, evaluated, shot]) expect(read.warnings).toContain(note);
      expect(shot.warnings).toEqual([note]);
      expect(shot.value.capture.windowTargetId).toBe("front");
      expect(page.warnings.join(" ")).not.toContain("DevTools panel");
    }));
});

describe("open popup validates against the manifest", () => {
  const dirs: string[] = [];

  function projectWithManifest(manifest: Record<string, unknown>) {
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "mcp-open-popup-"));
    dirs.push(dir);
    fs.mkdirSync(nodePath.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      nodePath.join(dir, "src", "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "F", ...manifest }),
    );

    return dir;
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("explains a popup-less extension instead of relaying the engine error", async () => {
    const dir = projectWithManifest({ options_ui: { page: "options.html" } });

    const result = JSON.parse(
      await openTool.handler({ projectPath: dir, surface: "popup" }),
    );

    expect(result.ok).toBe(false);
    expect(result.error.name).toBe("NoSurfaceDocument");
    expect(result.error.code).toBe("E_NO_SURFACE_DOCUMENT");
    expect(result.status).toBe("no-surface");
    expect(result.error.message).toContain("declares no popup");
    expect(result.error.message).toContain("action.default_popup");
    expect(result.value.declaredSurfaces).toEqual(["options"]);
    expect(result.hint).toContain('surface: "action"');
    expect(calls).toHaveLength(0);
  });

  it("does not block on a guess when no manifest is readable", async () => {
    const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "mcp-open-popup-"));
    dirs.push(dir);

    const result = JSON.parse(await openTool.handler({ projectPath: dir, surface: "popup" }));

    expect(result.status).not.toBe("no-surface");
    expect(result.error?.code).toBe("E_NO_SESSION");
  });
});

describe("dom_snapshot description honesty about CDP", () => {
  it("names the subpaths that need the debug port instead of claiming no CDP, and 1824: that a same-process frame has no targetId", () => {
    const description = domSnapshot.schema.description;
    expect(description).toContain("listTargets");
    expect(description).toContain("debug port");
    expect(domSnapshot.schema.inputSchema.properties.listTargets.description).toContain("A same-process frame has no targetId; capture its page.");
  });
});
