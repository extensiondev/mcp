import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { handler } from "../tools/inspect";

import type * as OpenModule from "../tools/open";

const cdp = vi.hoisted(() => ({
  navigated: [] as Array<{ sessionId: string; url: string }>,
  opened: [] as Array<{ surface?: string; url?: string; newTab?: boolean; asTab?: boolean }>,
  readyStates: [] as string[],
  metaReads: 0,
  targets: [
    {
      id: "ext",
      type: "page",
      url: "chrome-extension://abcdef/popup.html",
      title: "popup",
    },
    { id: "web", type: "page", url: "https://site.test/", title: "site" },
  ],
}));

vi.mock("../lib/cdp", () => ({
  CDPClient: class {
    static async discoverTargets() {
      return cdp.targets;
    }
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:1/browser";
    }
    async connect() {}
    async attachToTarget(id: string) {
      return `session-${id}`;
    }
    async enableDomains() {}
    async navigate(sessionId: string, url: string) {
      cdp.navigated.push({ sessionId, url });
    }
    async evaluate() {
      return {};
    }
    async getPageMeta() {
      cdp.metaReads += 1;

      return { readyState: cdp.readyStates.shift() ?? "complete" };
    }
    getConsoleSummary() {
      return {};
    }
    resetConsole() {}
    async getPageHTML() {
      return "";
    }
    async getDomSnapshot() {
      return {};
    }
    async getExtensionRootMeta() {
      return {};
    }
    async probeSelectors() {
      return {};
    }
    async getClosedShadowRoots() {
      return {};
    }
    disconnect() {}
  },
}));

vi.mock("../tools/open", async (importOriginal) => {
  const actual = await importOriginal<typeof OpenModule>();

  const add = (id: string, url: string) => {
    cdp.targets = [...cdp.targets, { id, type: "page", url, title: id }];

    return JSON.stringify({ ok: true, status: "opened", value: { renderedAsTab: true, target: { targetId: id, url } } });
  };

  return {
    ...actual,
    handler: async (args: { surface: string; asTab?: boolean }) => {
      cdp.opened.push({ surface: args.surface, asTab: args.asTab });

      return add("popup-tab", "chrome-extension://abcdef/action/index.html");
    },
    navigateToUrl: async (_p: string, _b: string, url: string, _t?: number, options?: { newTab?: boolean }) => {
      cdp.opened.push({ url, newTab: options?.newTab });

      return add("new-tab", url);
    },
  };
});

vi.mock("../lib/cdp-port", () => ({
  resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }),
  CDP_PORT_MISSING_HINT: "",
}));

const WELCOME = { id: "welcome", type: "page", url: "chrome-extension://companion/pages/welcome.html", title: "Welcome" };

async function inspectWith(targets: typeof cdp.targets, args: { projectPath?: string; url: string; include?: string[] }) {
  cdp.navigated.length = 0;
  cdp.opened.length = 0;
  cdp.metaReads = 0;
  const prev = cdp.targets;
  cdp.targets = targets;

  try {
    return JSON.parse(await handler({ projectPath: args.projectPath ?? "/p", browser: "chrome", url: args.url, include: args.include ?? [] }));
  } finally {
    cdp.targets = prev;
  }
}

describe("extension_inspect never loads a url into a tab that is open (ledger 1907)", () => {
  it("opens an unmatched full url in a new background tab and navigates no open tab", async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const out = await inspectWith([WELCOME, cdp.targets[1]], { url: "https://nomatch.example/" });
    const waits = timers.mock.calls.map(([, ms]) => Number(ms ?? 0));
    timers.mockRestore();

    expect(out.ok).toBe(true);
    expect(out.value.target.targetId).toBe("new-tab");
    expect(out.value.opened).toBe(true);
    expect(out.warnings.join("\n")).toMatch(/opened it in a new background tab \(targetId new-tab\).*the tab stays open/);
    expect(cdp.opened).toEqual([{ url: "https://nomatch.example/", newTab: true }]);
    expect(cdp.navigated).toEqual([]);
    expect(waits).toEqual([]);
  }, 10000);

  it("reads a path the manifest declares as the popup as that surface, with no web navigation", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "inspect-1907-"));
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    fs.mkdirSync(path.join(root, "dist", "chrome", "action"), { recursive: true });
    fs.writeFileSync(path.join(root, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, action: { default_popup: "action/index.html" } }));
    fs.writeFileSync(path.join(root, "dist", "chrome", "action", "index.html"), "<html></html>");

    try {
      const out = await inspectWith([WELCOME], { projectPath: root, url: "action/index.html" });

      expect(out.ok).toBe(true);
      expect(out.value.target.targetId).toBe("popup-tab");
      expect(out.value.opened).toBe(true);
      expect(out.warnings.join("\n")).toMatch(/The popup was closed, so this call opened it the way extension_open surface: "popup", asTab: true does/);
      expect(cdp.opened).toEqual([{ surface: "popup", asTab: true }]);
      expect(cdp.navigated).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 10000);

  it("refuses a bare string no tab shows and no page of the extension is, naming what url can be", async () => {
    const out = await inspectWith([WELCOME], { url: "nothing-like-this" });

    expect(out.ok).toBe(false);
    expect(out.error.code).toBe("E_NO_MATCHING_TARGET");
    expect(out.error.message).toBe("No open tab's url contains nothing-like-this, and it is neither a full address nor a page of this extension, so nothing was opened or inspected.");
    expect(out.hint).toBe("Pass part of an open tab's url (extension_dom_snapshot {listTargets: true} lists them), a full address with its scheme such as https://, which opens in a new background tab, or a page of the extension by its path in the build, such as the manifest's popup document.");
    expect(out.value.targets).toEqual([{ targetId: "welcome", url: WELCOME.url }]);
    expect(cdp.opened).toEqual([]);
    expect(cdp.navigated).toEqual([]);
  });
});

describe("extension_inspect names a target's id targetId on every path (ledger 1912)", () => {
  it("lists value.targets with the same id key on the read and on the no-matching-target refusal", async () => {
    const read = await inspectWith([WELCOME, cdp.targets[1]], { url: "site.test" });
    const refused = await inspectWith([WELCOME, cdp.targets[1]], { url: "nothing-like-this" });

    expect(read.value.target).toEqual({ targetId: "web", url: "https://site.test/", title: "site" });
    expect(read.value.targets.map((t: object) => Object.keys(t))).toEqual([["targetId", "url", "title"], ["targetId", "url", "title"]]);
    expect(refused.value.targets.map((t: object) => Object.keys(t))).toEqual([["targetId", "url"], ["targetId", "url"]]);
  });
});

describe("extension_inspect reads a page it just opened once it has loaded (ledger 1913)", () => {
  const STILL_LOADING = "The page this call opened was still loading when read, after one wait of 500 ms, so this answer may be partial; the page is open now, and the same call again reads it once loaded.";

  async function opening(readyStates: string[], url = "https://nomatch.example/") {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const timers = vi.spyOn(globalThis, "setTimeout");
    cdp.readyStates = [...readyStates];

    try {
      const answer = inspectWith([WELCOME, cdp.targets[1]], { url, include: ["meta"] });
      await vi.advanceTimersByTimeAsync(500);
      const out = await answer;

      return { out, waits: timers.mock.calls.map(([, ms]) => Number(ms ?? 0)), reads: cdp.metaReads };
    } finally {
      timers.mockRestore();
      vi.useRealTimers();
      cdp.readyStates = [];
    }
  }

  it("re-reads a just-opened page read as loading once, after one bounded wait, and answers the loaded read", async () => {
    const { out, waits, reads } = await opening(["loading", "complete"]);

    expect(out.value.opened).toBe(true);
    expect(out.value.meta.readyState).toBe("complete");
    expect(out.warnings).not.toContain(STILL_LOADING);
    expect(waits).toEqual([500]);
    expect(reads).toBe(2);
  });

  it("answers what it read with one warning when the page is still loading after the wait", async () => {
    const { out, waits, reads } = await opening(["loading", "loading"]);

    expect(out.ok).toBe(true);
    expect(out.value.meta.readyState).toBe("loading");
    expect(out.warnings).toContain(STILL_LOADING);
    expect(waits).toEqual([500]);
    expect(reads).toBe(2);
  });

  it("never waits on a page that was already open, even one still loading", async () => {
    const { out, waits, reads } = await opening(["loading"], "site.test");

    expect(out.value.opened).toBeUndefined();
    expect(out.value.meta.readyState).toBe("loading");
    expect(out.warnings ?? []).not.toContain(STILL_LOADING);
    expect(waits).toEqual([]);
    expect(reads).toBe(1);
  });
});
