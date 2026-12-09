import { describe, expect, it, vi } from "vitest";

import { handler } from "../tools/inspect";

const COMPANION = "kgdaecdpfkikjncaalnmmnjjfpofkcbl";

const cdp = vi.hoisted(() => ({
  targets: [] as Array<{ id: string; type: string; url: string; title: string; parentId?: string }>,
  evaluations: [] as string[],
  evalResult: undefined as unknown,
  meta: {} as Record<string, unknown>,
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
    async navigate() {}
    async evaluate(_sessionId: string, expr: string) {
      cdp.evaluations.push(expr);

      return expr === "location.href" ? cdp.evalResult : {};
    }
    async getPageMeta() {
      return cdp.meta;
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

vi.mock("../lib/cdp-port", () => ({
  resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }),
  CDP_PORT_MISSING_HINT: "",
}));

describe("extension_inspect default target selection", () => {
  it("prefers the guest's surface over the toolchain's newtab welcome page", async () => {
    cdp.targets = [
      { id: "welcome", type: "page", url: "chrome://newtab/", title: "Welcome" },
      {
        id: "guest",
        type: "page",
        url: "chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh/popup.html",
        title: "popup",
      },
    ];

    const out = JSON.parse(
      await handler({ projectPath: "/p", browser: "chrome", include: [] }),
    );
    expect(out.ok).toBe(true);
    expect(out.value.target.targetId).toBe("guest");
    expect(out.warnings).toEqual([]);
  });

  it("ranks the engine companion's own pages last", async () => {
    cdp.targets = [
      {
        id: "companion",
        type: "page",
        url: `chrome-extension://${COMPANION}/welcome.html`,
        title: "Extension.js",
      },
      { id: "web", type: "page", url: "https://site.test/", title: "site" },
    ];

    const out = JSON.parse(
      await handler({ projectPath: "/p", browser: "chrome", include: [] }),
    );
    expect(out.value.target.targetId).toBe("web");
  });

  it("names the toolchain when only its welcome override is open", async () => {
    cdp.targets = [
      { id: "welcome", type: "page", url: "chrome://newtab/", title: "Welcome" },
    ];

    cdp.evaluations.length = 0;
    cdp.evalResult = `chrome-extension://${COMPANION}/pages/welcome.html`;
    const out = JSON.parse(
      await handler({ projectPath: "/p", browser: "chrome", include: [] }),
    );
    expect(out.ok).toBe(true);
    expect(out.value.target.targetId).toBe("welcome");
    expect(out.value.target.documentUrl).toContain(COMPANION);
    expect(out.warnings.join(" ")).toMatch(/toolchain/);
    expect(out.warnings.join(" ")).toMatch(/not by this project/);
  });

  it("still warns, without accusing the guest, when the override's document is not the companion", async () => {
    cdp.targets = [
      { id: "welcome", type: "page", url: "chrome://newtab/", title: "tab" },
    ];

    cdp.evalResult =
      "chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh/newtab.html";

    const out = JSON.parse(
      await handler({ projectPath: "/p", browser: "chrome", include: [] }),
    );
    expect(out.value.target.targetId).toBe("welcome");
    expect(out.warnings.join(" ")).toMatch(/pass url or open a surface/i);
    expect(out.warnings.join(" ")).not.toMatch(/not by this project/);
  });

  it("keeps explicit url selection untouched", async () => {
    cdp.targets = [
      { id: "welcome", type: "page", url: "chrome://newtab/", title: "Welcome" },
      { id: "web", type: "page", url: "https://site.test/", title: "site" },
    ];

    const out = JSON.parse(
      await handler({
        projectPath: "/p",
        browser: "chrome",
        url: "https://site.test/",
        include: [],
      }),
    );
    expect(out.value.target.targetId).toBe("web");
    expect(out.warnings).toEqual([]);
  });

  it("1766: reads a live DevTools panel frame by targetId and names it a panel, not a missing target", async () => {
    const ext = "aaaabbbbccccddddeeeeffffgggghhhh";
    cdp.targets = [
      { id: "web", type: "page", url: "https://site.test/", title: "site" },
      { id: "dt", type: "page", url: "devtools://devtools/bundled/devtools_app.html", title: "DevTools" },
      { id: "panel", type: "iframe", url: `chrome-extension://${ext}/panel/index.html`, title: "", parentId: "dt" },
    ];

    const out = JSON.parse(await handler({ projectPath: "/p", browser: "chrome", targetId: "panel", include: ["console"] }));

    expect(out.ok).toBe(true);
    expect(out.value.target.targetId).toBe("panel");
    expect(out.warnings.join(" ")).toMatch(/a DevTools panel inside the DevTools window/);

    const gone = JSON.parse(await handler({ projectPath: "/p", browser: "chrome", targetId: "nope", include: [] }));

    expect(gone.status).toBe("target-not-found");
    expect(gone.value.liveTargets.map((t: { targetId: string }) => t.targetId)).toEqual(["web", "panel"]);
  });

  it("1825, 1827: reads a cross-site iframe by targetId under its document title, and refuses the DevTools front end naming only its own inputs", async () => {
    cdp.targets = [
      { id: "web", type: "page", url: "https://site.test/", title: "site" },
      { id: "ad", type: "iframe", url: "https://ads.other.test/frame.html", title: "https://ads.other.test/frame.html", parentId: "web" },
      { id: "dt", type: "page", url: "devtools://devtools/bundled/devtools_app.html", title: "DevTools" },
    ];

    cdp.meta = { title: "Ad slot" };
    const out = JSON.parse(await handler({ projectPath: "/p", browser: "chrome", targetId: "ad", include: ["summary", "meta", "console"] }));
    cdp.meta = {};

    expect(out.ok).toBe(true);
    expect(out.value.target.targetId).toBe("ad");
    expect(out.value.target.title).toBe("Ad slot");
    expect(out.warnings.join(" ")).toMatch(/targetId ad is a frame, not a tab: a cross-site frame inside https:\/\/site\.test\//);

    const front = JSON.parse(await handler({ projectPath: "/p", browser: "chrome", targetId: "dt", include: [] }));

    expect(front.status).toBe("devtools-front-end");
    expect(front.hint).not.toContain("context");
    expect(front.hint).toContain("panel.targetId extension_open answered as targetId");
  });
});
