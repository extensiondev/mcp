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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createToolDispatcher, type ToolModule } from "../lib/tool-dispatch";
import { envelope } from "../lib/envelope";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";

import type { StubLink } from "../lib/network-stubs";

const live = vi.hoisted(() => ({ port: 9222 as number | null }));

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  return { ...actual, resolveCdpPort: async () => (live.port === null ? null : { port: live.port, source: "contract" }) };
});

const { handler } = await import("../tools/network");
const { dropNetworkStubs, liveNetworkStubs, patternMatches, stubLinks, stubbedReadWarning } = await import("../lib/network-stubs");

interface Sent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

class FakeLink implements StubLink {
  sent: Sent[] = [];
  disconnected = 0;
  private handlers = new Set<(msg: Record<string, unknown>) => void>();
  private closeHandlers: Array<() => void> = [];

  async sendCommand(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    this.sent.push({ method, params, ...(sessionId ? { sessionId } : {}) });

    return {};
  }

  onEvent(listener: (msg: Record<string, unknown>) => void): () => void {
    this.handlers.add(listener);

    return () => this.handlers.delete(listener);
  }

  onClose(listener: () => void): void {
    this.closeHandlers.push(listener);
  }

  disconnect(): void {
    this.disconnected += 1;
  }

  async emit(msg: Record<string, unknown>): Promise<void> {
    for (const listener of this.handlers) listener(msg);

    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  close(): void {
    for (const listener of this.closeHandlers) listener();
  }

  of(method: string): Sent[] {
    return this.sent.filter((entry) => entry.method === method);
  }
}

let project: string;
let link: FakeLink;
let opened: number[];
const originalOpen = stubLinks.open;

const attach = (sessionId: string, type: string, url: string, waiting = true) =>
  link.emit({
    method: "Target.attachedToTarget",
    params: { sessionId, waitingForDebugger: waiting, targetInfo: { targetId: `t-${sessionId}`, type, url } },
  });

const paused = (sessionId: string, requestId: string, method: string, url: string, networkId = `net-${requestId}`) =>
  link.emit({ method: "Fetch.requestPaused", sessionId, params: { requestId, networkId, request: { url, method } } });

const call = async (args: Record<string, unknown>) => JSON.parse(await handler({ projectPath: project, browser: "chrome", ...args } as never));

beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-network-stubs-"));
  link = new FakeLink();
  opened = [];
  live.port = 9222;

  stubLinks.open = async (port: number) => {
    opened.push(port);

    return link;
  };
});

afterEach(() => {
  dropNetworkStubs(project, "chrome");
  stubLinks.open = originalOpen;
  fs.rmSync(project, { recursive: true, force: true });
});

describe("extension_network refuses what it cannot carry", () => {
  it("refuses a Firefox session naming the engine bridge, and opens nothing", async () => {
    const frame = await call({ action: "add", browser: "firefox", url: "https://api.example.com/*", status: 500 });

    expect(frame.ok).toBe(false);
    expect(frame.status).toBe("not-supported");
    expect(frame.error.code).toBe("E_UNSUPPORTED_BROWSER");
    expect(frame.error.message).toContain("Firefox bridge does not carry request interception yet");
    expect(frame.error.message).toContain("no rule can be installed on a session running firefox");
    expect(frame.hint).toContain("extension_dev on chrome, chromium or edge");
    expect(opened).toEqual([]);
  });

  it("refuses a project with no debug port naming extension_dev", async () => {
    live.port = null;
    const frame = await call({ action: "add", url: "https://api.example.com/*", status: 500 });

    expect(frame.ok).toBe(false);
    expect(frame.status).toBe("no-session");
    expect(frame.error.code).toBe("E_NO_SESSION");
    expect(frame.hint).toContain("extension_dev");
    expect(opened).toEqual([]);
  });

  it("refuses a rule with no url, or body beside json, before touching the browser", async () => {
    const noUrl = await call({ action: "add", status: 500 });
    expect(noUrl.status).toBe("bad-request");
    expect(noUrl.error.message).toContain("url is required");

    const both = await call({ action: "add", url: "https://x/", body: "a", json: { a: 1 } });
    expect(both.status).toBe("bad-request");
    expect(both.error.message).toContain("not both");
    expect(opened).toEqual([]);
  });
});

describe("extension_network add installs Fetch interception on every attached context", () => {
  it("attaches with waitForDebuggerOnStart, enables Fetch with the rule's pattern on a waiting target, then lets it run", async () => {
    const frame = await call({ action: "add", url: "https://api.example.com/*", status: 500, json: { error: "down" } });

    expect(frame.ok).toBe(true);
    expect(frame.status).toBe("rule-added");
    expect(frame.value.rule).toMatchObject({ id: "stub-1", method: "ANY", url: "https://api.example.com/*", status: 500, contentType: "application/json", hits: 0 });
    expect(frame.value.live).toBe(true);
    expect(frame.value.covers).toContain("startup included, were not covered");
    expect(frame.value.covers).toContain("every web page tab, extension page and background");
    expect(frame.hint).toContain("extension_reload replays the background's startup");
    expect(frame.hint).toContain('extension_network_read {action: "requests"}');
    expect(opened).toEqual([9222]);
    expect(link.of("Target.setAutoAttach")[0]?.params).toEqual({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true });

    await attach("sw", "service_worker", "chrome-extension://abc/sw.js");

    const bySession = link.sent.filter((entry) => entry.sessionId === "sw").map((entry) => entry.method);
    expect(bySession).toEqual(["Network.enable", "Fetch.enable", "Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"]);
    expect(link.of("Fetch.enable")[0]?.params).toEqual({ patterns: [{ urlPattern: "https://api.example.com/*", requestStage: "Request" }] });
  });

  it("re-arms the live contexts with every pattern when a second rule is added", async () => {
    await call({ action: "add", url: "https://api.example.com/*", status: 500 });
    await attach("popup", "page", "chrome-extension://abc/popup.html", false);
    await call({ action: "add", id: "users", method: "post", url: "https://api.example.com/users", status: 201, body: "ok" });

    const enables = link.of("Fetch.enable").filter((entry) => entry.sessionId === "popup");
    expect(enables[enables.length - 1]?.params).toEqual({
      patterns: [
        { urlPattern: "https://api.example.com/*", requestStage: "Request" },
        { urlPattern: "https://api.example.com/users", requestStage: "Request" },
      ],
    });

    const listed = await call({ action: "list" });
    expect(listed.status).toBe("rules-listed");
    expect(listed.value.rules.map((rule: { id: string; method: string }) => [rule.id, rule.method])).toEqual([["stub-1", "ANY"], ["users", "POST"]]);
    expect(listed.hint).toContain("2 rule(s) are live");
  });
});

describe("extension_network answers matching requests and records hits and misses", () => {
  it("fulfills a matching request with the status, the JSON body and a CORS header, and continues the rest", async () => {
    await call({ action: "add", url: "https://api.example.com/*", status: 500, json: { error: "down" } });
    await attach("popup", "page", "chrome-extension://abc/popup.html", false);

    await paused("popup", "r1", "GET", "https://api.example.com/items?page=1");
    await paused("popup", "r2", "GET", "https://cdn.example.net/logo.png");

    const fulfilled = link.of("Fetch.fulfillRequest");
    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0]?.params).toMatchObject({ requestId: "r1", responseCode: 500 });
    expect(Buffer.from(String(fulfilled[0]?.params.body), "base64").toString("utf8")).toBe('{"error":"down"}');
    expect(fulfilled[0]?.params.responseHeaders).toEqual([
      { name: "Content-Type", value: "application/json" },
      { name: "Access-Control-Allow-Origin", value: "*" },
    ]);

    expect(link.of("Fetch.continueRequest").map((entry) => entry.params)).toEqual([{ requestId: "r2" }]);

    const requests = await call({ action: "requests" });
    expect(requests.status).toBe("requests-read");
    expect(requests.value.counts).toEqual({ total: 2, hit: 1, missed: 1 });
    expect(requests.value.requests[0]).toMatchObject({ method: "GET", url: "https://api.example.com/items?page=1", ruleId: "stub-1", target: { type: "page", url: "chrome-extension://abc/popup.html" } });
    expect(requests.value.requests[1]).toMatchObject({ url: "https://cdn.example.net/logo.png", missed: true });
    expect(requests.value.requests[1].ruleId).toBeUndefined();
    expect(requests.value.rules[0].hits).toBe(1);
    expect(requests.hint).toContain("1 were answered by a rule and 1 reached their real server while a rule was live");
  });

  it("matches the method, counts a request once across Network and Fetch events, and names a rule nothing hit", async () => {
    await call({ action: "add", id: "users", method: "POST", url: "https://api.example.com/users", status: 201, body: "made" });
    await attach("sw", "service_worker", "chrome-extension://abc/sw.js", false);

    await link.emit({ method: "Network.requestWillBeSent", sessionId: "sw", params: { requestId: "net-g1", request: { url: "https://api.example.com/users", method: "GET" } } });
    await paused("sw", "g1", "GET", "https://api.example.com/users", "net-g1");

    expect(link.of("Fetch.fulfillRequest")).toHaveLength(0);
    expect(link.of("Fetch.continueRequest")).toHaveLength(1);

    const requests = await call({ action: "requests" });
    expect(requests.value.counts).toEqual({ total: 1, hit: 0, missed: 1 });
    expect(requests.hint).toContain("Rule(s) users answered nothing yet");
    expect(requests.hint).toContain("extension_reload replays the background's startup");
  });

});

describe("1555: extension_network_read records every request with no rule live", () => {
  it("attaches the recorder on the first read and lists plain requests with status, type and timing, never missed", async () => {
    const first = await call({ action: "requests" });
    expect(first.ok).toBe(true);
    expect(first.status).toBe("recording-started");
    expect(first.hint).toContain("requests made before it are not listed");
    expect(opened).toEqual([9222]);

    await attach("tab", "page", "https://en.wikipedia.org/wiki/Web_browser", false);
    expect(link.of("Fetch.enable")).toEqual([]);

    await link.emit({ method: "Network.requestWillBeSent", sessionId: "tab", params: { requestId: "d1", type: "Document", timestamp: 10, request: { url: "https://en.wikipedia.org/wiki/Web_browser", method: "GET" } } });
    await link.emit({ method: "Network.responseReceived", sessionId: "tab", params: { requestId: "d1", type: "Document", response: { status: 200 } } });
    await link.emit({ method: "Network.loadingFinished", sessionId: "tab", params: { requestId: "d1", timestamp: 10.25 } });
    await link.emit({ method: "Network.requestWillBeSent", sessionId: "tab", params: { requestId: "x1", type: "XHR", timestamp: 11, request: { url: "https://en.wikipedia.org/api/x", method: "POST" } } });
    await link.emit({ method: "Network.loadingFailed", sessionId: "tab", params: { requestId: "x1", timestamp: 11.5, errorText: "net::ERR_CONNECTION_REFUSED" } });

    const read = await call({ action: "requests" });
    expect(read.status).toBe("requests-read");
    expect(read.value.counts).toEqual({ total: 2, hit: 0, missed: 0 });
    expect(read.value.requests[0]).toMatchObject({ method: "GET", type: "Document", status: 200, durationMs: 250 });
    expect(read.value.requests[1]).toMatchObject({ method: "POST", type: "XHR", durationMs: 500, failed: "net::ERR_CONNECTION_REFUSED" });
    expect(read.value.requests.some((row: Record<string, unknown>) => "missed" in row)).toBe(false);
    expect(read.hint).toContain("No stub rule was live");
    expect(stubbedReadWarning("extension_dom_snapshot", { projectPath: project })).toBeUndefined();
  });

  it("names extension_eval as a reader only when the session can evaluate (ledger 1853)", async () => {
    const hints = async (allowEval: boolean): Promise<string> => {
      registerSession({ pid: process.pid, browser: "chrome", projectPath: project, command: "dev", allowEval });

      try {
        const added = await call({ action: "add", url: "https://api.example.com/*", status: 500, json: {} });
        const read = await call({ action: "requests" });

        return `${added.hint} ${read.hint}`;
      } finally {
        removeSession(project, "chrome", process.pid);
        removeSessionMarker(project, "chrome", process.pid);
        dropNetworkStubs(project, "chrome");
      }
    };

    const refused = await hints(false);
    const granted = await hints(true);

    expect(refused).not.toContain("extension_eval");
    expect(refused).toContain("Then read the outcome with extension_dom_snapshot; extension_network_read {action: \"requests\"} says which requests hit the rule and which missed it.");
    expect(refused).toContain("Read what the page did with them through extension_dom_snapshot.");
    expect(granted).toContain("Then read the outcome with extension_dom_snapshot or extension_eval; extension_network_read {action: \"requests\"} says which requests hit the rule and which missed it.");
    expect(granted).toContain("A row carries status, type and durationMs once its response is in, and failed when it never completed. Read what the page did with them through extension_dom_snapshot or extension_eval.");
  });

  it("keeps the newest requests in a bounded ring and counts the dropped", async () => {
    await call({ action: "requests" });
    await attach("tab", "page", "https://example.com/", false);

    await Promise.all(
      Array.from({ length: 503 }, (_, n) => link.emit({ method: "Network.requestWillBeSent", sessionId: "tab", params: { requestId: `r${n}`, request: { url: `https://example.com/${n}`, method: "GET" } } })),
    );

    const read = await call({ action: "requests" });
    expect(read.value.counts).toMatchObject({ total: 500, dropped: 3 });
    expect(read.value.keeps).toBe(500);
    expect(read.value.requests.at(-1).url).toBe("https://example.com/502");
    expect(read.hint).toContain("The 3 oldest were dropped");
  });

  it("1651: says how many older rows a read left out, pages them with offset, and filters by url", async () => {
    await call({ action: "requests" });
    await attach("tab", "page", "https://en.wikipedia.org/", false);

    for (let n = 0; n < 77; n += 1) {
      const url = n < 40 ? `https://en.wikipedia.org/first/${n}` : `https://en.wikipedia.org/second/${n}`;
      await link.emit({ method: "Network.requestWillBeSent", sessionId: "tab", params: { requestId: `r${n}`, request: { url, method: "GET" } } });
    }

    const newest = await call({ action: "requests" });
    expect(newest.value.requests).toHaveLength(50);
    expect(newest.value.requests[0].url).toBe("https://en.wikipedia.org/first/27");
    expect(newest.value).toMatchObject({ offset: 27, leftOut: 27 });
    expect(newest.value.nextOffset).toBeUndefined();
    expect(newest.hint).toContain("the 27 older row(s) are left out: call again with offset: 0");

    const first = await call({ action: "requests", offset: 0 });
    expect(first.value.requests[0].url).toBe("https://en.wikipedia.org/first/0");
    expect(first.value.nextOffset).toBe(50);
    expect(first.hint).toContain("Showing rows 0 to 49 of 77, oldest first; offset: 50 reads the next 27.");

    const rest = await call({ action: "requests", offset: 50 });
    expect(rest.value.requests.map((row: { url: string }) => row.url)).toEqual(Array.from({ length: 27 }, (_, n) => `https://en.wikipedia.org/second/${n + 50}`));
    expect(rest.hint).toContain("these are the newest");

    const filtered = await call({ action: "requests", url: "/first/" });
    expect(filtered.value.matched).toBe(40);
    expect(filtered.value.requests).toHaveLength(40);
    expect(filtered.value.leftOut).toBeUndefined();
    expect(filtered.hint).toContain('40 of them have a URL containing "/first/"');

    const { tools } = await import("../lib/tool-registry");
    const listed = (name: string) => (tools.find((tool) => tool.schema.name === name)!.schema.inputSchema as { properties: Record<string, { description?: string }> }).properties;
    expect(listed("extension_network_read").offset?.description).toBe("requests: first row, oldest first.");
    expect(listed("extension_network_read").url?.description).toBe("requests: only URLs containing this.");
    expect(listed("extension_network_stub").offset).toBeUndefined();
    const dispatch = createToolDispatcher({ tools: tools.filter((tool) => tool.schema.name.startsWith("extension_network")), options: { features: ["local", "extras"], noShip: false } });
    const twin = JSON.parse((await dispatch({ name: "extension_network_read", arguments: { projectPath: project, browser: "chrome", action: "requests", url: "/second/", offset: 30 } })).content[0]!.text);
    expect(twin.value).toMatchObject({ matched: 37, offset: 30, leftOut: 30 });
    expect(twin.value.requests.map((row: { url: string }) => row.url)).toEqual(Array.from({ length: 7 }, (_, n) => `https://en.wikipedia.org/second/${n + 70}`));
  });

  it("refuses to record on Firefox naming the recorder", async () => {
    const frame = await call({ action: "requests", browser: "firefox" });

    expect(frame.status).toBe("not-supported");
    expect(frame.error.message).toContain("request recorder");
    expect(opened).toEqual([]);
  });

  it("1866: list on Firefox names the Chromium relaunch, not the stub tool it refuses", async () => {
    const frame = await call({ action: "list", browser: "firefox" });

    expect(frame.status).toBe("rules-listed");
    expect(frame.hint).not.toContain("extension_network_stub");
    expect(frame.hint).toContain("refused on firefox");
    expect(frame.hint).toContain("extension_dev on chrome, chromium or edge");
    expect((await call({ action: "list" })).hint).toContain("extension_network_stub {action");
  });

  it("1878: no description says Firefox is refused while list and clear answer there", async () => {
    const { TOOL_TWINS } = await import("../lib/tool-twins");
    const { schema } = await import("../tools/network");
    const described = (name: string) => TOOL_TWINS.find((twin) => twin.name === name)!.description;

    expect((await call({ action: "clear", browser: "firefox" })).ok).toBe(true);
    expect(schema.description).toContain("Firefox: list, clear only.");
    expect(described("extension_network_read")).toContain("Firefox: list only.");
    expect(described("extension_network_stub")).toContain("add: Chromium only.");
  });
});

describe("1556: a rule can slow a request, pass it through, or fail it with no response", () => {
  it("delays then continues a passThrough rule to the real server, and the read warning says the answer is real", async () => {
    const added = await call({ action: "add", url: "https://example.com/", passThrough: true, delayMs: 30 });
    expect(added.value.rule).toMatchObject({ delayMs: 30, passThrough: true });
    expect(added.hint).toContain("after 30 ms reaches its real server");
    await attach("tab", "page", "https://example.com/", false);
    await paused("tab", "r1", "GET", "https://example.com/");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(link.of("Fetch.fulfillRequest")).toHaveLength(0);
    expect(link.of("Fetch.continueRequest").map((entry) => entry.params)).toEqual([{ requestId: "r1" }]);
    expect(stubbedReadWarning("extension_dom_snapshot", { projectPath: project })).toContain("came from the real server, later");
  });

  it("1652: answers a delayed request the browser dropped in plain words, not the raw CDP error", async () => {
    await call({ action: "add", url: "https://en.wikipedia.org/wiki/*", passThrough: true, delayMs: 20 });
    await attach("tab", "page", "https://en.wikipedia.org/wiki/Web_browser", false);

    link.sendCommand = async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
      link.sent.push({ method, params, ...(sessionId ? { sessionId } : {}) });

      if (method === "Fetch.continueRequest") throw new Error(JSON.stringify({ code: -32602, message: "Invalid InterceptionId." }));

      return {};
    };

    await paused("tab", "r1", "GET", "https://en.wikipedia.org/wiki/Web_browser");
    await new Promise((resolve) => setTimeout(resolve, 40));

    const read = await call({ action: "requests" });
    const warnings = (read.warnings ?? []).join(" ");
    expect(read.value.requests[0]).toMatchObject({ url: "https://en.wikipedia.org/wiki/Web_browser", lost: true });
    expect(warnings).toContain("1 delayed request(s) were lost: the page reloaded, navigated or closed while the delay ran");
    expect(warnings).toContain("wait out delayMs before reloading, or lower delayMs");
    expect(warnings).not.toContain("InterceptionId");
    expect(warnings).not.toContain("refused interception");
    expect(stubbedReadWarning("extension_dom_snapshot", { projectPath: project })).toContain("1 delayed request(s) were lost");
  });

  it("1663: counts a held request as held, releases it and its lost lines when the rule is cleared, and never reuses its id", async () => {
    await call({ action: "add", url: "https://example.com/", passThrough: true, delayMs: 5_000 });
    await call({ action: "add", url: "https://api.example.com/*", status: 503, delayMs: 200 });
    await attach("tab", "page", "https://example.com/", false);
    await paused("tab", "r1", "GET", "https://example.com/");
    await paused("tab", "r2", "GET", "https://api.example.com/items");
    await paused("tab", "r3", "GET", "https://api.example.com/more");
    await link.emit({ method: "Network.loadingFailed", sessionId: "tab", params: { requestId: "net-r2", errorText: "net::ERR_ABORTED", canceled: true } });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const holding = await call({ action: "requests" });
    expect([holding.value.counts, holding.value.requests[1]]).toMatchObject([{ hit: 1, held: 1 }, { failed: "net::ERR_ABORTED", lost: true }]);
    expect(link.of("Fetch.fulfillRequest").map((entry) => entry.params)).toEqual([expect.objectContaining({ requestId: "r3", responseCode: 503 })]);
    expect(holding.hint).toContain("Rule(s) stub-1 answered nothing yet");
    expect(stubbedReadWarning("extension_dom_snapshot", { projectPath: project })).toContain("(stub-2: https://api.example.com/items)");
    for (const ruleId of ["stub-1", "stub-2"]) await call({ action: "clear", ruleId });
    expect(link.of("Fetch.continueRequest").map((entry) => entry.params)).toEqual([{ requestId: "r1" }]);
    expect((await call({ action: "add", url: "https://example.com/", fail: "offline" })).value.rule.id).toBe("stub-3");
    expect(stubbedReadWarning("extension_dom_snapshot", { projectPath: project })).not.toContain("lost");
  });

  it.each([
    ["connection-refused", "ConnectionRefused"],
    ["timed-out", "TimedOut"],
    ["offline", "InternetDisconnected"],
  ])("fails a request with no response for fail %s", async (fail, errorReason) => {
    const added = await call({ action: "add", url: "*", fail });
    expect(added.value.rule).toEqual({ id: "stub-1", method: "ANY", url: "*", fail, hits: 0 });
    await attach("tab", "page", "https://example.com/", false);
    await paused("tab", "r1", "GET", "https://example.com/");

    expect(link.of("Fetch.failRequest").map((entry) => entry.params)).toEqual([{ requestId: "r1", errorReason }]);
    expect(link.of("Fetch.fulfillRequest")).toHaveLength(0);
  });

  it.each([
    [{ delayMs: 30_001 }, "from 0 to 30000"],
    [{ passThrough: true }, "passThrough without delayMs"],
    [{ passThrough: true, delayMs: 10, status: 500 }, "takes no status"],
    [{ fail: "offline", status: 500 }, "for a failure with a status pass status"],
    [{ fail: "dns" }, "fail must be one of connection-refused, timed-out, offline"],
  ])("refuses %j before touching the browser", async (fields, message) => {
    const frame = await call({ action: "add", url: "https://x/", ...fields });

    expect(frame.status).toBe("bad-request");
    expect(frame.error.message).toContain(message);
    expect(opened).toEqual([]);
  });
});

describe("1721: a target that refused interception is named once, with whether it hides the extension's requests", () => {
  it("names type, url and targetId, says a browser-internal target affects nothing once, and repeats only an extension context", async () => {
    link.sendCommand = async (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
      link.sent.push({ method, params, ...(sessionId ? { sessionId } : {}) });

      if ((method === "Network.enable" || method === "Fetch.enable") && (sessionId === "oth" || sessionId === "pop")) throw new Error(`CDP command timed out (2000ms): ${method}`);
      if (method === "Target.getTargetInfo") return { targetInfo: { targetId: params.targetId, url: "", title: "" } };

      return {};
    };

    await call({ action: "add", url: "https://api.example.com/*", status: 500 });
    await attach("oth", "other", "");
    await attach("pop", "page", "chrome-extension://abc/popup.html");

    const first = (await call({ action: "requests" })).warnings.join(" ");
    const second = (await call({ action: "requests" })).warnings.join(" ");

    expect(first).toContain("other with no url (targetId t-oth) refused interception (CDP command timed out (2000ms): Network.enable): it is no tab, extension page or worker, so no request of the extension or of a web page is affected; this is said once");
    expect(first).toContain("page chrome-extension://abc/popup.html (targetId t-pop) refused interception (CDP command timed out (2000ms): Network.enable): it is an extension page or worker, so its requests are neither stubbed nor listed");
    expect(first.split("t-pop")).toHaveLength(2);
    expect(first).not.toContain("target(s) refused interception");
    expect(second).not.toContain("t-oth");
    expect(second).toContain("t-pop");
  });
});

describe("extension_network rules are session scoped", () => {
  it("clear disables Fetch on every context, drops the record, and list says none is live", async () => {
    await call({ action: "add", url: "https://api.example.com/*", status: 500 });
    await attach("popup", "page", "chrome-extension://abc/popup.html", false);
    await paused("popup", "r1", "GET", "https://api.example.com/items");

    const cleared = await call({ action: "clear" });
    expect(cleared.status).toBe("rules-cleared");
    expect(cleared.value.cleared).toBe(1);
    expect(link.disconnected).toBe(1);
    expect(liveNetworkStubs(project)).toEqual([]);

    const listed = await call({ action: "list" });
    expect(listed.value.rules).toEqual([]);
    expect(listed.value.live).toBe(false);
    expect(listed.hint).toContain("No network stub is live");

    const again = await call({ action: "clear" });
    expect(again.status).toBe("nothing-to-clear");
  });

  it("1141: takes one rule down by ruleId, and takes several down only with confirm", async () => {
    await call({ action: "add", url: "https://api.example.com/*", status: 500 });
    await call({ action: "add", id: "users", url: "https://api.example.com/users", status: 201, body: "ok" });
    await call({ action: "add", id: "items", url: "https://api.example.com/items", status: 204, body: "" });

    const one = await call({ action: "clear", ruleId: "users" });
    expect(one.status).toBe("rule-cleared");
    expect(one.value.rules.map((rule: { id: string }) => rule.id)).toEqual(["stub-1", "items"]);

    const held = await call({ action: "clear" });
    expect(held.status).toBe("confirm-required");
    expect(liveNetworkStubs(project)[0]?.rules).toHaveLength(2);

    const all = await call({ action: "clear", confirm: true });
    expect(all.status).toBe("rules-cleared");
    expect(all.value.cleared).toBe(2);
  });

  it("forgets the rules when the browser's connection closes, so a new session starts with none", async () => {
    await call({ action: "add", url: "https://api.example.com/*", status: 500 });
    expect(liveNetworkStubs(project)).toHaveLength(1);

    link.close();

    expect(liveNetworkStubs(project)).toEqual([]);
    const listed = await call({ action: "list" });
    expect(listed.value.rules).toEqual([]);
  });
});

describe("a read made while rules are live says so", () => {
  it("warns on a reader's answer through the dispatcher, and stops once the rules are cleared", async () => {
    await call({ action: "add", url: "https://api.example.com/*", status: 500 });

    const reader: ToolModule = {
      schema: { name: "extension_dom_snapshot", description: "fake", inputSchema: { type: "object", properties: { projectPath: { type: "string" } } } },
      handler: async () => envelope({ ok: true, command: "extension_dom_snapshot", status: "snapshot", value: { nodes: [] } }),
    };
    const dispatch = createToolDispatcher({ tools: [reader], options: { features: ["local", "extras"], noShip: false } });

    const frame = JSON.parse((await dispatch({ name: "extension_dom_snapshot", arguments: { projectPath: project } })).content[0]!.text);
    expect(frame.warnings).toHaveLength(1);
    expect(frame.warnings[0]).toContain("1 network stub rule(s) from extension_network_stub are live on the chrome session");
    expect(frame.warnings[0]).toContain('extension_network_read {action: "requests"}');

    expect(stubbedReadWarning("extension_build", { projectPath: project })).toBeUndefined();
    expect(stubbedReadWarning("extension_eval", { projectPath: project, browser: "firefox" })).toBeUndefined();

    await call({ action: "clear" });
    const clean = JSON.parse((await dispatch({ name: "extension_dom_snapshot", arguments: { projectPath: project } })).content[0]!.text);
    expect(clean.warnings).toEqual([]);
  });
});

describe("patternMatches", () => {
  it("matches an exact URL, a * glob and a ? glob, and nothing past the pattern", () => {
    expect(patternMatches("https://api.example.com/users", "https://api.example.com/users")).toBe(true);
    expect(patternMatches("https://api.example.com/users", "https://api.example.com/users?x=1")).toBe(false);
    expect(patternMatches("https://api.example.com/*", "https://api.example.com/users?x=1")).toBe(true);
    expect(patternMatches("https://api.example.com/*", "https://api.example.org/users")).toBe(false);
    expect(patternMatches("https://api.example.com/v?/items", "https://api.example.com/v1/items")).toBe(true);
    expect(patternMatches("https://api.example.com/v?/items", "https://api.example.com/v10/items")).toBe(false);
    expect(patternMatches("https://a.b/c.d", "https://a.b/cxd")).toBe(false);
  });
});
