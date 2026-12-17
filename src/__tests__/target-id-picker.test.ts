// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { unpackedExtensionId } from "../lib/extension-identity";
import { solidPng } from "./fixtures/png";
import { writeEvalToken } from "./fixtures/ready-contract";

import type * as ActModule from "../lib/act";
import type * as CaptureModule from "../lib/capture";
import type * as CdpPortModule from "../lib/cdp-port";
import type * as OpenModule from "../tools/open";
import type * as RdpModule from "../lib/rdp";
import type { RdpTab } from "../lib/rdp";

const engineCalls: string[][] = [];
let engineAnswer: (cli: string[]) => string | undefined = () => undefined;
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[], _projectPath: string, _timeout: unknown, command: string) => {
      engineCalls.push(cli);

      return engineAnswer(cli) ?? envelope({ ok: true, command, status: "ok", value: { via: "engine" } });
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return {
    ...actual,
    resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }),
    resolveRdpPort: async () => ({ port: 6000, source: "contract" as const }),
  };
});

type Target = { id: string; type: string; url: string; title: string };
let cdpTargets: Target[] = [];
const attached: string[] = [];
const navigations: string[] = [];
const evaluations: Array<{ sessionId?: string; expression: unknown }> = [];

vi.mock("../lib/cdp", () => {
  class CDPClient {
    static async discoverTargets() {
      return cdpTargets;
    }
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:9222/devtools/browser/x";
    }
    connect = async () => undefined;
    async attachToTarget(targetId: string) {
      attached.push(targetId);

      return `session-${targetId}`;
    }
    enableDomains = async () => undefined;
    async navigate(_sessionId: string, url: string) {
      navigations.push(url);
    }
    async evaluate() {
      return "";
    }
    async getPageMeta(sessionId: string) {
      return { session: sessionId };
    }
    getConsoleSummary() {
      return {};
    }
    resetConsole() {}
    async sendCommand(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
      if (method === "Runtime.evaluate") {
        evaluations.push({ sessionId, expression: params.expression });

        return { result: { type: "object", value: { read: sessionId } } };
      }

      if (method === "Page.captureScreenshot") return { data: solidPng(4, 3).toString("base64") };

      return {};
    }
    disconnect() {}
  }

  return { CDPClient, normalizeDomSnapshot: () => ({ nodes: [], truncated: false }) };
});

let openTabs: RdpTab[] = [];
const rdpPicked: Array<RdpTab | null | undefined> = [];
vi.mock("../lib/rdp", async (importOriginal) => {
  const actual = await importOriginal<typeof RdpModule>();

  return {
    ...actual,
    rdpListTabs: async () => openTabs,
    rdpEvaluateInTab: async (_port: number, options: { select: (tabs: RdpTab[]) => RdpTab | null | undefined }) => {
      const tab = options.select(openTabs);
      rdpPicked.push(tab);
      if (!tab) return { ok: false, name: "TargetNotFound", message: "no open tab matches" };

      return { ok: true, value: { meta: { url: tab.url, title: tab.title } }, tab: { url: String(tab.url), title: String(tab.title ?? "") } };
    },
  };
});

const rdpCaptures: number[] = [];
vi.mock("../lib/capture", async (importOriginal) => {
  const actual = await importOriginal<typeof CaptureModule>();

  return {
    ...actual,
    captureRdpTab: async (_port: number, contextId: number) => {
      rdpCaptures.push(contextId);

      return { ok: true as const, png: solidPng(4, 3) };
    },
  };
});

const navigated: Array<Record<string, unknown>> = [];
vi.mock("../tools/open", async (importOriginal) => {
  const actual = await importOriginal<typeof OpenModule>();

  return {
    ...actual,
    navigateToUrl: async (_projectPath: string, browser: string, url: string, timeout: unknown, options: Record<string, unknown>) => {
      navigated.push({ browser, url, timeout, ...options });
      if (browser === "firefox") openTabs = [...openTabs, { actor: "tab9", browserId: 9, browsingContextID: 90, url, title: "tab 9" }];
      else cdpTargets = [...cdpTargets, { id: "NEW", type: "page", url, title: "NEW" }];

      return envelope({ ok: true, command: "extension_open", status: "navigated", value: { navigated: url, openedNewTab: true, target: { targetId: "NEW", url } } });
    },
  };
});

const screenshot = await import("../tools/screenshot");
const domSnapshot = await import("../tools/dom-snapshot");
const inspect = await import("../tools/inspect");
const evalTool = await import("../tools/eval");
const open = await import("../tools/open");

const dirs: string[] = [];

function project(browser: string, token = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-target-id-"));
  dirs.push(dir);
  const distPath = path.join(dir, "dist", browser);
  fs.mkdirSync(distPath, { recursive: true });
  fs.writeFileSync(path.join(distPath, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Pick", version: "1.0.0" }));
  const readyDir = path.join(dir, "dist", "extension-js", browser);
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(path.join(readyDir, "ready.json"), JSON.stringify({ status: "ready", distPath }));
  if (token) writeEvalToken(dir, browser);

  return dir;
}

const PAGE = "http://127.0.0.1:8765/index.html";
const GECKO = "1e5c8097-57a9-4052-bd54-d5d37a7086de";
const page = (id: string, url = PAGE): Target => ({ id, type: "page", url, title: id });
const tab = (browserId: number, url = PAGE, extra: Partial<RdpTab> = {}): RdpTab => ({
  actor: `server1.conn9.tabDescriptor${browserId}`,
  browserId,
  browsingContextID: browserId * 10,
  url,
  title: `tab ${browserId}`,
  ...extra,
});

afterEach(() => {
  engineAnswer = () => undefined;
  cdpTargets = [];
  openTabs = [];
  for (const list of [engineCalls, attached, navigations, evaluations, rdpPicked, rdpCaptures, navigated]) list.length = 0;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("extension_screenshot picks a target when two tabs show the same page", () => {
  it("captures the most recently active Chromium target and names the other instead of refusing", async () => {
    cdpTargets = [page("RECENT"), page("OLDER")];

    const result = JSON.parse(await screenshot.handler({ projectPath: project("chrome"), browser: "chrome", url: "127.0.0.1:8765/index.html" }));

    expect(result.ok).toBe(true);
    expect(result.value.targetId).toBe("RECENT");
    expect([...new Set(attached)]).toEqual(["RECENT"]);
    expect(result.warnings.join("\n")).toContain("this used targetId RECENT");
    expect(result.warnings.join("\n")).toContain("The others: OLDER");
  });

  it("captures exactly the target named by targetId and ignores url", async () => {
    cdpTargets = [page("RECENT"), page("OLDER"), page("ELSE", "https://example.com/")];

    const result = JSON.parse(
      await screenshot.handler({ projectPath: project("chrome"), browser: "chrome", url: "example.com", targetId: "OLDER" }),
    );

    expect(result.ok).toBe(true);
    expect(result.value.targetId).toBe("OLDER");
    expect([...new Set(attached)]).toEqual(["OLDER"]);
  });

  it("refuses a targetId that is gone with E_TARGET_NOT_FOUND naming the live targets", async () => {
    cdpTargets = [page("RECENT")];

    const result = JSON.parse(await screenshot.handler({ projectPath: project("chrome"), browser: "chrome", targetId: "CLOSED" }));

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_TARGET_NOT_FOUND");
    expect(result.error.message).toContain("RECENT");
    expect(result.value.liveTargets).toEqual([{ targetId: "RECENT", url: PAGE }]);
    expect(attached).toEqual([]);
  });

  it("still refuses different pages, and the hint and candidates carry the targetId way out", async () => {
    cdpTargets = [page("A", `${PAGE}#one`), page("B", `${PAGE}#two`)];

    const result = JSON.parse(await screenshot.handler({ projectPath: project("chrome"), browser: "chrome", url: "127.0.0.1:8765/index.html" }));

    expect(result.ok).toBe(false);
    expect(result.error.code).toBe("E_AMBIGUOUS_TARGET");
    expect(result.hint).toContain("targetId");
    expect(result.value.matchingTargets).toEqual([
      { targetId: "A", url: `${PAGE}#one` },
      { targetId: "B", url: `${PAGE}#two` },
    ]);

    expect(attached).toEqual([]);
  });

  it("on Firefox captures the selected tab among identical ones, else the most recently created", async () => {
    openTabs = [tab(3), tab(7), tab(5)];

    const newest = JSON.parse(await screenshot.handler({ projectPath: project("firefox"), browser: "firefox", url: "127.0.0.1:8765/index.html" }));

    expect(newest.ok).toBe(true);
    expect(rdpCaptures).toEqual([70]);
    expect(newest.value.targetId).toBe("7");
    expect(newest.warnings.join("\n")).toContain("The others: 5, 3");

    openTabs = [tab(3, PAGE, { selected: true }), tab(7)];
    const selected = JSON.parse(await screenshot.handler({ projectPath: project("firefox"), browser: "firefox", url: "127.0.0.1:8765/index.html" }));

    expect(selected.value.targetId).toBe("3");
    expect(rdpCaptures).toEqual([70, 30]);
  });

  it("on Firefox takes the tab's browserId as targetId", async () => {
    openTabs = [tab(3), tab(7)];

    const result = JSON.parse(await screenshot.handler({ projectPath: project("firefox"), browser: "firefox", targetId: "3" }));

    expect(result.ok).toBe(true);
    expect(rdpCaptures).toEqual([30]);
  });
});

describe("1856: extension_screenshot context page with no url takes the one web page over the browser's own pages", () => {
  const shoot = () => screenshot.handler({ projectPath: project("chrome"), browser: "chrome", context: "page" }).then((raw) => JSON.parse(raw));

  it("captures the web page beside chrome://extensions and names the page it left out", async () => {
    cdpTargets = [page("WEB", "https://example.com/"), page("EXT", "chrome://extensions/")];

    const result = await shoot();

    expect(result.ok).toBe(true);
    expect(result.value.targetId).toBe("WEB");
    expect([...new Set(attached)]).toEqual(["WEB"]);
    expect(result.warnings.join("\n")).toContain("left out the browser's own page chrome://extensions/");
  });

  it("still refuses two web pages and lists the browser page among the candidates", async () => {
    cdpTargets = [page("WEB", "https://example.com/"), page("LOCAL", PAGE), page("EXT", "chrome://extensions/")];

    const result = await shoot();

    expect(result.error.code).toBe("E_AMBIGUOUS_TARGET");
    expect(result.value.matchingTargets.map((t: { targetId: string }) => t.targetId)).toEqual(["WEB", "LOCAL", "EXT"]);
    expect(attached).toEqual([]);
  });

  it("captures chrome://extensions when it is the only page open, as before", async () => {
    cdpTargets = [page("EXT", "chrome://extensions/")];

    const result = await shoot();

    expect(result.ok).toBe(true);
    expect(result.value.targetId).toBe("EXT");
    expect(result.warnings.join("\n")).not.toContain("left out");
  });
});

describe("1865: extension_screenshot opens a full url no tab shows in a new background tab", () => {
  it("opens it the way extension_open {url, newTab: true} does, captures that tab and says so, on Chromium and Firefox", async () => {
    cdpTargets = [page("MINE", "https://example.org/")];
    const chromium = JSON.parse(await screenshot.handler({ projectPath: project("chrome"), browser: "chrome", context: "page", url: "https://example.com/" }));

    expect(chromium).toMatchObject({ ok: true, value: { opened: true, targetId: "NEW", url: "https://example.com/" } });
    expect(chromium.warnings.join("\n")).toContain("opened it in a new background tab (targetId NEW) the way extension_open {url, newTab: true} does before capturing; value.opened says so, and the tab stays open.");
    expect([[...new Set(attached)], navigations]).toEqual([["NEW"], []]);

    openTabs = [tab(3, "https://example.org/", { selected: true })];
    const gecko = JSON.parse(await screenshot.handler({ projectPath: project("firefox"), browser: "firefox", url: "https://example.com/" }));

    expect(gecko).toMatchObject({ ok: true, value: { opened: true, targetId: "9" } });
    expect(rdpCaptures).toEqual([90]);
    expect(navigated).toEqual(["chrome", "firefox"].map((browser) => ({ browser, url: "https://example.com/", timeout: undefined, newTab: true })));
  });

  it("still refuses a url substring no tab shows, and opens nothing", async () => {
    cdpTargets = [page("MINE", "https://example.org/")];
    const result = JSON.parse(await screenshot.handler({ projectPath: project("chrome"), browser: "chrome", url: "example.com" }));

    expect([result.error.code, result.value?.opened, navigated]).toEqual(["E_NO_TARGET", undefined, []]);
    expect(result.hint).toBe("It is matched as part of an open tab's url; a full address with its scheme (https://...) is opened and captured by this same call. extension_dom_snapshot with listTargets: true lists the open pages to pick from.");

    openTabs = [tab(3, "https://example.org/", { selected: true })];
    const gecko = JSON.parse(await screenshot.handler({ projectPath: project("firefox"), browser: "firefox", url: "iana" }));

    expect([gecko.error.code, gecko.hint]).toEqual(["E_NO_TARGET", expect.stringContaining("extension_dom_snapshot with listTabs: true lists the open tabs to pick from.")]);
  });

  it("2056: opens an extension page path or extension address no tab shows and captures it in the same call", async () => {
    const dir = project("chrome");
    const id = unpackedExtensionId(path.join(dir, "dist", "chrome"));
    cdpTargets = [page("MINE", "https://example.org/"), { id: "SW", type: "service_worker", url: `chrome-extension://${id}/background.js`, title: "SW" }];
    const byPath = JSON.parse(await screenshot.handler({ projectPath: dir, browser: "chrome", context: "page", url: "sidebar/index.html?setup=mic" }));

    expect(byPath).toMatchObject({ ok: true, value: { opened: true, targetId: "NEW", url: `chrome-extension://${id}/sidebar/index.html?setup=mic` } });

    openTabs = [tab(3, "https://example.org/", { selected: true })];
    const gecko = JSON.parse(await screenshot.handler({ projectPath: project("firefox"), browser: "firefox", url: `moz-extension://${GECKO}/sidebar/index.html` }));

    expect(gecko).toMatchObject({ ok: true, value: { opened: true, targetId: "9" } });
    expect(navigated.map((n) => n.url)).toEqual([`chrome-extension://${id}/sidebar/index.html?setup=mic`, `moz-extension://${GECKO}/sidebar/index.html`]);
  });

  it("2056: a failed open of an extension page names extension_open and why in the hint, never the https-only line", async () => {
    cdpTargets = [page("MINE", "https://example.org/")];
    openTabs = [tab(3, "https://example.org/", { selected: true })];
    const failed = JSON.parse(await screenshot.handler({ projectPath: project("firefox"), browser: "firefox", url: "sidebar/index.html" }));

    expect([failed.error.code, navigated]).toEqual(["E_NO_TARGET", []]);
    expect(failed.hint).toBe('This call opened sidebar/index.html with extension_open {url: "sidebar/index.html", newTab: true} first, which failed as the warning says, so nothing was captured. Check the path against the built manifest (extension_source_read), then call extension_screenshot again.');
  });
});

describe("1876: extension_dom_snapshot opens a full url no tab shows, as extension_screenshot does", () => {
  const noTab = (url: string, shown: string[]) => (shown.some((at) => at.includes(url)) ? undefined : envelope({ ok: false, command: "extension_dom_snapshot", status: "not-found", error: { code: "E_TARGET_NOT_FOUND", name: "TargetNotFound", message: `no open tab matches url: ${url}` }, hint: "List the open tabs and their ids with extension_dom_snapshot with listTabs: true, or drop `tab` to target the active tab." }));

  it("opens it in a new background tab on Chromium and Firefox and reads it; a substring refuses naming url at the top level", async () => {
    engineAnswer = (cli) => noTab(cli[cli.indexOf("--url") + 1]!, [...cdpTargets, ...openTabs].map((t) => String(t.url)));
    const chromium = JSON.parse(await domSnapshot.handler({ projectPath: project("chrome"), browser: "chrome", url: "https://example.com/" }));
    cdpTargets = [];
    const gecko = JSON.parse(await domSnapshot.handler({ projectPath: project("firefox"), browser: "firefox", context: "page", url: "https://example.com/" }));

    expect([chromium.value, gecko.value]).toEqual([{ via: "engine", opened: true }, { via: "engine", opened: true }]);
    expect(chromium.warnings.join("\n")).toContain("opened it in a new background tab (targetId NEW) the way extension_open {url, newTab: true} does before reading it; value.opened says so, and the tab stays open.");
    expect(navigated).toEqual(["chrome", "firefox"].map((browser) => ({ browser, url: "https://example.com/", timeout: undefined, newTab: true })));

    const substring = JSON.parse(await domSnapshot.handler({ projectPath: project("chrome"), browser: "chrome", url: "example.org" }));
    expect([substring.value?.opened, navigated.length, substring.error.hint, substring.hint]).toEqual([undefined, 2, undefined, "Call extension_dom_snapshot {listTabs: true} for the open tabs, then pass part of one's url as `url`, or leave `url` out to read the active tab. A full http(s) url no tab shows is opened in a new tab."]);
  });
});

describe("extension_dom_snapshot takes a targetId and picks among identical tabs", () => {
  it("reads the target named by targetId over CDP and ignores url", async () => {
    cdpTargets = [page("RECENT"), page("OLDER")];

    const result = JSON.parse(
      await domSnapshot.handler({ projectPath: project("chrome"), browser: "chrome", url: "nothing-matches", targetId: "OLDER" }),
    );

    expect(result.ok).toBe(true);
    expect(evaluations.map((e) => e.sessionId)).toEqual(["session-OLDER"]);
    expect(result.value.target).toEqual({ targetId: "OLDER", url: PAGE, transport: "cdp" });
    expect(engineCalls).toEqual([]);
  });

  it("reads the most recently active of identical tabUrl matches instead of refusing", async () => {
    cdpTargets = [page("RECENT"), page("OLDER")];

    const result = JSON.parse(await domSnapshot.handler({ projectPath: project("chrome"), browser: "chrome", tabUrl: "127.0.0.1:8765/index.html" }));

    expect(result.ok).toBe(true);
    expect(evaluations.map((e) => e.sessionId)).toEqual(["session-RECENT"]);
    expect(result.warnings.join("\n")).toContain("The others: OLDER");
  });

  it("refuses a gone targetId with E_TARGET_NOT_FOUND", async () => {
    openTabs = [tab(3)];

    const result = JSON.parse(await domSnapshot.handler({ projectPath: project("firefox"), browser: "firefox", targetId: "99" }));

    expect(result.error.code).toBe("E_TARGET_NOT_FOUND");
    expect(result.value.liveTargets).toEqual([{ targetId: "3", url: PAGE }]);
  });
});

describe("extension_inspect takes a targetId and names identical url matches", () => {
  it("attaches to the targetId's target without navigating, url ignored", async () => {
    cdpTargets = [page("RECENT"), page("OLDER")];

    const result = JSON.parse(
      await inspect.handler({ projectPath: project("chrome"), browser: "chrome", url: "https://example.com/", targetId: "OLDER", include: ["meta"] }),
    );

    expect(result.ok).toBe(true);
    expect(attached).toEqual(["OLDER"]);
    expect(navigations).toEqual([]);
    expect(result.value.target.targetId).toBe("OLDER");
  });

  it("refuses a gone targetId with E_TARGET_NOT_FOUND", async () => {
    cdpTargets = [page("RECENT")];

    const result = JSON.parse(await inspect.handler({ projectPath: project("chrome"), browser: "chrome", targetId: "CLOSED" }));

    expect(result.error.code).toBe("E_TARGET_NOT_FOUND");
    expect(attached).toEqual([]);
  });

  it("warns with the other targetIds when a url matches identical tabs", async () => {
    cdpTargets = [page("RECENT"), page("OLDER")];

    const result = JSON.parse(await inspect.handler({ projectPath: project("chrome"), browser: "chrome", url: "127.0.0.1:8765/index.html", include: ["meta"] }));

    expect(attached).toEqual(["RECENT"]);
    expect(result.warnings.join("\n")).toContain("The others: OLDER");
  });

  it("on Firefox reads the targetId's tab over the debugger protocol", async () => {
    openTabs = [tab(3), tab(7, "https://example.com/")];

    const result = JSON.parse(await inspect.handler({ projectPath: project("firefox"), browser: "firefox", targetId: "7", include: ["meta"] }));

    expect(result.ok).toBe(true);
    expect(rdpPicked.map((t) => t?.browserId)).toEqual([7]);
    expect(result.value.target).toEqual({ targetId: "7", url: "https://example.com/", title: "tab 7" });
    expect(engineCalls).toEqual([]);
  });
});

describe("extension_eval takes a targetId", () => {
  it("evaluates in the targetId's target over CDP, url ignored", async () => {
    cdpTargets = [page("RECENT"), page("OLDER")];

    const result = JSON.parse(
      await evalTool.handler({ projectPath: project("chrome"), browser: "chrome", context: "page", url: "elsewhere", targetId: "OLDER", expression: "1" }),
    );

    expect(result.ok).toBe(true);
    expect(evaluations.map((e) => e.sessionId)).toEqual(["session-OLDER"]);
  });

  it("refuses a gone targetId with E_TARGET_NOT_FOUND, and refuses without the eval token", async () => {
    cdpTargets = [page("RECENT")];

    const gone = JSON.parse(await evalTool.handler({ projectPath: project("chrome"), browser: "chrome", targetId: "CLOSED", expression: "1" }));
    expect(gone.error.code).toBe("E_TARGET_NOT_FOUND");

    const disabled = JSON.parse(await evalTool.handler({ projectPath: project("chrome", false), browser: "chrome", targetId: "RECENT", expression: "1" }));
    expect(disabled.error.code).toBe("E_EVAL_DISABLED");
    expect(evaluations).toEqual([]);
  });

  it("on Firefox evaluates in the tab whose browserId is the targetId", async () => {
    openTabs = [tab(3, PAGE, { selected: true }), tab(7)];

    const result = JSON.parse(await evalTool.handler({ projectPath: project("firefox"), browser: "firefox", targetId: "7", expression: "document.title" }));

    expect(result.ok).toBe(true);
    expect(rdpPicked.map((t) => t?.browserId)).toEqual([7]);
  });
});

describe("1813, 1827: the readers name the DevTools front end as open and not theirs, never as closed", () => {
  const FRONT = { id: "FRONT", type: "page", url: "devtools://devtools/bundled/devtools_app.html", title: "DevTools" };

  it("eval, dom_snapshot, inspect and element refuse the devtoolsTargetId as Chrome's own DevTools window and point at the panel and devtools page", async () => {
    cdpTargets = [page("RECENT"), FRONT];
    const dir = project("chrome");
    const element = await import("../tools/element");

    const answers = [
      JSON.parse(await evalTool.handler({ projectPath: dir, browser: "chrome", targetId: "FRONT", expression: "location.href" })),
      JSON.parse(await domSnapshot.handler({ projectPath: dir, browser: "chrome", targetId: "FRONT" })),
      JSON.parse(await inspect.handler({ projectPath: dir, browser: "chrome", targetId: "FRONT" })),
      JSON.parse(await element.handler({ projectPath: dir, browser: "chrome", action: "text", selector: "body", targetId: "FRONT" })),
    ];

    const schemas = Object.fromEntries([evalTool, domSnapshot, inspect, element, screenshot, open].map((tool) => [tool.schema.name, tool.schema]));
    const takes = (name: string, input: string): boolean => input in (schemas[name]!.inputSchema.properties as Record<string, unknown>);

    for (const answer of answers) {
      expect(answer).toMatchObject({ ok: false, status: "devtools-front-end", error: { code: "E_COMMAND_UNSUPPORTED_FOR_TARGET" }, value: { targetId: "FRONT", devtoolsFrontEnd: true } });
      expect(answer.error.message).toContain("targetId FRONT is open: it is Chrome's own DevTools window");
      expect(answer.error.message).not.toContain("never belonged to this session");
      expect(answer.hint).toContain("devtoolsPageTargetId as targetId");

      const hint = String(answer.hint);
      const named = [...hint.matchAll(/(extension_\w+) \{([^}]*)\}/g)].flatMap((m) => [...m[2]!.matchAll(/(?:^|,\s*)(\w+)/g)].map((i) => [m[1]!, i[1]!]));
      const own = hint.replace(/extension_\w+ \{[^}]*\}/g, "");
      named.push(...[...own.matchAll(/(\w+): "|\bas (\w+)/g)].map((m) => [answer.command, (m[1] ?? m[2])!]));

      expect(named.filter(([tool]) => tool === answer.command).length, answer.command).toBeGreaterThan(0);
      for (const [tool, input] of named) expect(takes(tool!, input!), `${answer.command} hint names ${tool} ${input}`).toBe(true);
    }

    expect(evaluations).toEqual([]);
    expect(attached).toEqual([]);
  });
});

describe("every tool that takes targetId says so and where to get it", () => {
  it("lists targetId in the four readers' schemas and points extension_open's answer at them", () => {
    for (const tool of [screenshot, domSnapshot, inspect, evalTool]) {
      const props = tool.schema.inputSchema.properties as Record<string, { description?: string }>;
      expect(props.targetId?.description, tool.schema.name).toContain("extension_open");
      expect(tool.schema.description, tool.schema.name).toContain("targetId");
    }

    expect(open.schema.description).toContain("target.targetId");
    expect(open.schema.description).toContain("extension_screenshot");
  });
});
