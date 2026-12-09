import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";
import { actFailure, actFrame, actVerbAnswer, cliRefusal, tabRows } from "./fixtures/engine-answers";
import { writeModernContract } from "./fixtures/ready-contract";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

const actCalls: string[][] = [];
let controlChannel: "answers" | "silent" = "answers";
const listTabsReply = (): string =>
  JSON.stringify(
    controlChannel === "answers"
      ? actFrame("inspect", tabRows([{ id: 1, url: "about:blank", title: "New Tab" }]))
      : cliRefusal(
          "inspect",
          "E_SESSION_NOT_FOUND",
          "No active control channel found for firefox. Looked at /tmp/project/dist/extension-js/firefox/ready.json. Run `extension dev --browser=firefox --allow-control` first.",
        ),
  );
let inspectReply: () => string = () =>
  envelope({
    ok: true,
    command: "extension_assert",
    status: "ok",
    value: { context: "newtab", url: "moz-extension://abc/newtab/index.html", title: "NT", summary: { bodyChildCount: 4 } },
  });
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      actCalls.push(cli);
      if (cli.includes("--list-tabs")) return listTabsReply();

      return inspectReply();
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => null, resolveRdpPort: async () => null };
});

const opens: Array<Record<string, unknown>> = [];
let openReply: () => string = () =>
  JSON.stringify({ ok: false, command: "extension_open", status: "no-session", error: { code: "E_NO_SESSION", name: "NoSession", message: "no live session answers in this cell" } });

vi.mock("../tools/open", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();

  return {
    ...actual,
    handler: async (args: Record<string, unknown>) => {
      opens.push(args);

      return openReply();
    },
  };
});

const assertTool = await import("../tools/assert");

const dirs: string[] = [];

function project(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-assert-gecko-"));
  dirs.push(dir);
  const dist = path.join(dir, "dist", "firefox");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(
    path.join(dist, "manifest.json"),
    JSON.stringify({
      manifest_version: 2,
      name: "F",
      background: { scripts: ["bg.js"] },
      chrome_url_overrides: { newtab: "newtab/index.html" },
    }),
  );

  return dir;
}

function check(result: any, id: string) {
  return result.value.checks.find((c: { assert?: string; id?: string; check?: string }) =>
    [c.assert, c.id, c.check].includes(id),
  );
}

afterEach(() => {
  actCalls.length = 0;
  opens.length = 0;
  openReply = () =>
    JSON.stringify({ ok: false, command: "extension_open", status: "no-session", error: { code: "E_NO_SESSION", name: "NoSession", message: "no live session answers in this cell" } });

  controlChannel = "answers";
  inspectReply = () =>
    envelope({
      ok: true,
      command: "extension_assert",
      status: "ok",
      value: { context: "newtab", url: "moz-extension://abc/newtab/index.html", title: "NT", summary: { bodyChildCount: 4 } },
    });

  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("extension_assert reads Gecko through the control channel instead of answering inconclusive", () => {
  it("passes background-worker-booted when the bridge answers a tabs query with the engine's tab rows", async () => {
    const result = JSON.parse(
      await assertTool.handler({
        projectPath: project(),
        browser: "firefox",
        expect: [{ assert: "background-worker-booted" }],
      }),
    );
    const leg = check(result, "background-worker-booted");

    expect(leg.outcome ?? leg.status ?? leg.verdict).toMatch(/pass/i);
    expect(JSON.stringify(leg)).toContain("control channel");
    expect(JSON.stringify(leg)).not.toContain("exposes no such list");
    expect(leg.evidence?.tabsSeen ?? leg.details?.tabsSeen ?? leg.tabsSeen).toBe(1);
    expect(actCalls[0]).toEqual(expect.arrayContaining(["inspect", "--list-tabs", "--browser", "firefox"]));
  });

  it("stays inconclusive on the background when the CLI refuses with its no-control-channel frame", async () => {
    controlChannel = "silent";

    const result = JSON.parse(
      await assertTool.handler({
        projectPath: project(),
        browser: "firefox",
        expect: [{ assert: "background-worker-booted" }],
      }),
    );
    const leg = check(result, "background-worker-booted");

    expect(leg.outcome ?? leg.status ?? leg.verdict).toMatch(/inconclusive/i);
    expect(JSON.stringify(leg)).toContain("allowControl");
  });

  it("names the contract's detach stamp when the channel is silent because the background is between generations", async () => {
    controlChannel = "silent";
    const projectPath = project();
    writeModernContract(projectPath, "firefox", {
      runtime: "detached",
      executorAttachedAt: "2026-10-07T12:00:00.000Z",
      executorDetachedAt: "2026-10-07T12:00:09.000Z",
      ts: "2026-10-07T12:00:09.000Z",
    });

    const result = JSON.parse(
      await assertTool.handler({
        projectPath,
        browser: "firefox",
        expect: [{ assert: "background-worker-booted" }],
      }),
    );
    const leg = check(result, "background-worker-booted");

    expect(leg.outcome ?? leg.status ?? leg.verdict).toMatch(/inconclusive/i);
    expect(JSON.stringify(leg)).toContain("detached at 2026-10-07T12:00:09.000Z and has not attached again");
    expect(JSON.stringify(leg)).toContain("between generations");
    expect(JSON.stringify(leg)).toContain("2026-10-07T12:00:09.000Z");
    expect(JSON.stringify(leg)).not.toContain("allowControl");
  });

  it("passes surface-rendered when the surface relay answers with a document", async () => {
    const result = JSON.parse(
      await assertTool.handler({
        projectPath: project(),
        browser: "firefox",
        expect: [{ assert: "surface-rendered", surface: "newtab" }],
      }),
    );
    const leg = check(result, "surface-rendered");

    expect(leg.outcome ?? leg.status ?? leg.verdict).toMatch(/pass/i);
    expect(actCalls[0][0]).toBe("inspect");
    expect(actCalls[0][actCalls[0].indexOf("--context") + 1]).toBe("newtab");
    expect(JSON.stringify(leg)).toContain("4 body child elements");
  });

  const closedReply = () =>
    actVerbAnswer(
      actFailure(
        "inspect",
        { code: "E_TARGET_NOT_FOUND", name: "Unsupported", message: "surface 'newtab' is not open", engine: "firefox" },
        "not-found",
      ),
      "extension_assert",
    );

  it("518: opens the surface the way extension_open does when the relay has no open document, then passes on the document it answers", async () => {
    const openDocument = inspectReply;
    inspectReply = closedReply;

    openReply = () => {
      inspectReply = openDocument;

      return envelope({ ok: true, command: "extension_open", status: "ok", value: { surface: "newtab", opened: true } });
    };

    const result = JSON.parse(
      await assertTool.handler({
        projectPath: project(),
        browser: "firefox",
        expect: [{ assert: "surface-rendered", surface: "newtab" }],
      }),
    );
    const leg = check(result, "surface-rendered");

    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatchObject({ browser: "firefox", surface: "newtab" });
    expect(leg.outcome ?? leg.status ?? leg.verdict).toMatch(/pass/i);
    expect(leg.evidence.opened).toBe(true);
    expect(actCalls.filter((cli) => cli[0] === "inspect")).toHaveLength(2);
  });

  it("518: is not ready with the open's own reason when the relay has no open document and the open fails", async () => {
    inspectReply = closedReply;

    const result = JSON.parse(
      await assertTool.handler({
        projectPath: project(),
        browser: "firefox",
        expect: [{ assert: "surface-rendered", surface: "newtab" }],
      }),
    );
    const leg = check(result, "surface-rendered");

    expect(opens).toHaveLength(1);
    expect(leg.outcome ?? leg.status ?? leg.verdict).toMatch(/inconclusive/i);
    expect(leg.reason).toBe("not-ready");
    expect(JSON.stringify(leg)).toContain("nothing is rendering it");
    expect(JSON.stringify(leg)).toContain("extension_open answered no-session: no live session answers in this cell");
  });

  it("keeps a selector clause inconclusive on Gecko and names the tool that reads it", async () => {
    const result = JSON.parse(
      await assertTool.handler({
        projectPath: project(),
        browser: "firefox",
        expect: [{ assert: "surface-rendered", surface: "newtab", selector: "#root" }],
      }),
    );
    const leg = check(result, "surface-rendered");

    expect(leg.outcome ?? leg.status ?? leg.verdict).toMatch(/inconclusive/i);
    expect(JSON.stringify(leg)).toContain("extension_inspect");
  });

  it("names extension_eval for a Gecko selector clause only when the session can evaluate (ledger 1853)", async () => {
    const settledBy = async (allowEval: boolean): Promise<string> => {
      const dir = project();
      registerSession({ pid: process.pid, browser: "firefox", projectPath: dir, command: "dev", allowEval });

      try {
        const result = JSON.parse(await assertTool.handler({ projectPath: dir, browser: "firefox", expect: [{ assert: "surface-rendered", surface: "newtab", selector: "#root" }] }));

        return check(result, "surface-rendered").settledBy;
      } finally {
        removeSession(dir, "firefox", process.pid);
        removeSessionMarker(dir, "firefox", process.pid);
      }
    };

    expect(await settledBy(false)).toBe("Read it with extension_inspect (url: the document's moz-extension:// address, probe: ['#root']).");
    expect(await settledBy(true)).toBe("Read it with extension_inspect (url: the document's moz-extension:// address, probe: ['#root']) or extension_eval context: 'newtab'.");
  });
});
