import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { readyContract } from "./fixtures/engine-answers";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async () => JSON.stringify({ ok: false, error: { message: "not used" } }),
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }) };
});

const slept: number[] = [];
vi.mock("node:timers/promises", () => ({
  setTimeout: async (ms: number) => {
    slept.push(ms);
  },
}));

let cdpTargets: Array<{ id: string; type: string; url: string; title?: string }> = [];
let evaluated: string[] = [];
let viewAnswer: () => unknown = () => null;
let titleAnswers: Array<{ title: string; readyState: string }> = [];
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
      cdpTargets = cdpTargets.map((t) => (t.id === id ? { ...t, url } : t));
    }
    async evaluate(_sessionId: string, expression: string) {
      evaluated.push(expression);

      return expression.includes("document.title") ? titleAnswers.shift() : viewAnswer();
    }
    async sendCommand(method: string, params?: Record<string, unknown>) {
      if (method === "Target.createTarget") {
        cdpTargets = [...cdpTargets, { id: "created", type: "page", url: String(params?.url ?? "") }];

        return { targetId: "created" };
      }

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const open = await import("../tools/open");

const dirs: string[] = [];

function project(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-open-tab-view-"));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "src", "manifest.json"),
    JSON.stringify({ manifest_version: 3, name: "F", action: { default_popup: "popup.html" } }),
  );

  const readyDir = path.join(dir, "dist", "extension-js", "chrome");
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(
    path.join(readyDir, "ready.json"),
    JSON.stringify(readyContract("dev", "chrome", { distPath: path.join(dir, "dist", "chrome") })),
  );

  return dir;
}

afterEach(() => {
  cdpTargets = [];
  evaluated = [];
  viewAnswer = () => null;
  titleAnswers = [];
  slept.length = 0;
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("extension_open with a url says whether the tab is shown, how big the viewport is and whether the session is headless", () => {
  it("answers tab, viewport and headless for a background tab in a headless session, and says what is not observed", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "1");
    cdpTargets = [{ id: "panel", type: "page", url: "chrome-extension://abc/pages/devpanel.html" }];
    viewAnswer = () => ({ visibilityState: "hidden", width: 1280, height: 769 });

    const result = JSON.parse(await open.handler({ projectPath: project(), url: "https://example.com/" }));

    expect(result.ok).toBe(true);
    expect(result.value.target.targetId).toBe("created");
    expect(result.value.tab).toEqual({ active: false, visibilityState: "hidden" });
    expect(result.value.viewport).toEqual({ width: 1280, height: 769 });
    expect(result.value.headless).toBe(true);
    expect(evaluated.some((e) => e.includes("document.visibilityState") && e.includes("innerHeight"))).toBe(true);
    expect(result.hint).toContain("The tab is hidden (hidden)");
    expect(result.hint).toContain("The viewport is 1280x769");
    expect(result.hint).toContain("not observed (IntersectionObserver, lazy loading) until it is scrolled into view");
  });

  it("1854: drops the extension_eval clauses from the hidden and viewport sentences on a session started without allowEval", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "1");

    const hintFor = async (allowEval: boolean): Promise<string> => {
      const dir = project();
      cdpTargets = [{ id: "panel", type: "page", url: "chrome-extension://abc/pages/devpanel.html" }];
      viewAnswer = () => ({ visibilityState: "hidden", width: 1280, height: 769 });
      registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev", allowEval });

      try {
        return JSON.parse(await open.handler({ projectPath: dir, url: "https://example.com/" })).hint;
      } finally {
        removeSession(dir, "chrome", process.pid);
        removeSessionMarker(dir, "chrome", process.pid);
      }
    };

    const refused = await hintFor(false);
    expect(refused).not.toContain("extension_eval");
    expect(refused).toContain("timers wait until it is shown; extension_dom_snapshot and extension_inspect still read it. The viewport is 1280x769: an element below it is not observed (IntersectionObserver, lazy loading) until it is scrolled into view.");
    expect(await hintFor(true)).toContain("timers wait until it is shown; extension_eval still runs in it. The viewport is 1280x769: an element below it is not observed (IntersectionObserver, lazy loading) until it is scrolled into view, with extension_eval element.scrollIntoView() or window.scrollTo.");
  });

  it("answers an active tab in a headed session as shown, and headless false", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "0");
    vi.stubEnv("EXTENSION_BROWSER_FLAGS", "");
    cdpTargets = [{ id: "reused", type: "page", url: "about:blank" }];
    viewAnswer = () => ({ visibilityState: "visible", width: 1440, height: 900 });

    const result = JSON.parse(await open.handler({ projectPath: project(), url: "https://example.com/" }));

    expect(result.ok).toBe(true);
    expect(result.value.tab).toEqual({ active: true, visibilityState: "visible" });
    expect(result.value.viewport).toEqual({ width: 1440, height: 900 });
    expect(result.value.headless).toBe(false);
    expect(result.hint).toContain("The tab is the one its window shows, as read when this call landed; if its window is later covered by another app's window, the page may report \"hidden\" to the next call.");
    expect(result.hint).not.toContain("The tab is hidden");
  });

  it("1835: leaves active out for a new tab page navigated in place that reports hidden, and says why it may be hidden", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "0");
    vi.stubEnv("EXTENSION_BROWSER_FLAGS", "");
    cdpTargets = [{ id: "ntp", type: "page", url: "chrome://newtab/" }];
    viewAnswer = () => ({ visibilityState: "hidden", width: 1440, height: 900 });

    const result = JSON.parse(await open.handler({ projectPath: project(), url: "https://example.com/" }));

    expect(result.value.target.targetId).toBe("ntp");
    expect(result.value.tab).toEqual({ visibilityState: "hidden" });
    expect(result.hint).toContain("The page reports \"hidden\": its tab is not the one its window shows, or its window is covered or minimized");
    expect(result.hint).not.toContain("The tab is hidden");
  });

  it("omits tab and viewport rather than guess when the page cannot be read, and still answers the navigation", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "1");
    cdpTargets = [{ id: "reused", type: "page", url: "about:blank" }];

    viewAnswer = () => {
      throw new Error("the page threw while evaluating: detached");
    };

    const result = JSON.parse(await open.handler({ projectPath: project(), url: "https://example.com/" }));

    expect(result.ok).toBe(true);
    expect(result.value.target.targetId).toBe("reused");
    expect(result.value).not.toHaveProperty("tab");
    expect(result.value).not.toHaveProperty("viewport");
    expect(result.value.headless).toBe(true);
    expect(result.hint).not.toContain("viewport is");
  });
});

describe("1858: extension_open with a url answers the document's title, not the empty title of a page still loading", () => {
  const titleReads = () => evaluated.filter((e) => e.includes("document.title")).length;

  it("reads once more after a short wait when the page is still loading with no title, and answers the title", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "0");
    cdpTargets = [{ id: "reused", type: "page", url: "about:blank" }];
    titleAnswers = [{ title: "", readyState: "loading" }, { title: "Example Domain", readyState: "interactive" }];

    const result = JSON.parse(await open.handler({ projectPath: project(), url: "https://example.org/" }));

    expect(result.value.target.title).toBe("Example Domain");
    expect(titleReads()).toBe(2);
    expect(slept.filter((ms) => ms !== 400)).toEqual([500]);
    expect(result.warnings ?? []).toEqual([]);
  });

  it("answers an empty title at once for a loaded page that has none, and says so only when the page was still loading", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "0");
    cdpTargets = [{ id: "reused", type: "page", url: "about:blank" }];
    titleAnswers = [{ title: "", readyState: "complete" }];

    const loaded = JSON.parse(await open.handler({ projectPath: project(), url: "https://example.org/" }));

    expect(loaded.value.target.title).toBe("");
    expect(titleReads()).toBe(1);
    expect(slept.filter((ms) => ms !== 400)).toEqual([]);
    expect(loaded.warnings ?? []).toEqual([]);

    evaluated = [];
    slept.length = 0;
    cdpTargets = [{ id: "reused", type: "page", url: "about:blank" }];
    titleAnswers = [{ title: "", readyState: "loading" }, { title: "", readyState: "loading" }];

    const loading = JSON.parse(await open.handler({ projectPath: project(), url: "https://example.org/" }));

    expect(loading.value.target.title).toBe("");
    expect(titleReads()).toBe(2);
    expect(slept.filter((ms) => ms !== 400)).toEqual([500]);
    expect(loading.warnings).toContain("The page was still loading when this call answered, so target.title is empty; extension_dom_snapshot or extension_inspect reads the title once it has loaded.");
  });

  it("takes the title from the target list read after landing and costs no page read when it is there", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "0");
    cdpTargets = [{ id: "reused", type: "page", url: "about:blank" }];
    const discover = (await import("../lib/cdp")).CDPClient.discoverTargets;
    vi.spyOn((await import("../lib/cdp")).CDPClient, "discoverTargets").mockImplementation(async () => {
      const rows = await discover(9222);

      return slept.includes(400) ? rows.map((t) => (t.id === "reused" ? { ...t, title: "Example Domain" } : t)) : rows;
    });

    const result = JSON.parse(await open.handler({ projectPath: project(), url: "https://example.org/" }));

    expect(result.value.target.title).toBe("Example Domain");
    expect(titleReads()).toBe(0);
    expect(slept.filter((ms) => ms !== 400)).toEqual([]);
    vi.restoreAllMocks();
  });
});
