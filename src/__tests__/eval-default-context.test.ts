import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { writeEvalToken } from "./fixtures/ready-contract";
import { actVerbAnswer, evalRefusal } from "./fixtures/engine-answers";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

const okFrame = () =>
  envelope({ ok: true, command: "extension_eval", status: "ok", value: 42 });

const calls: string[][] = [];
let reply: () => string = okFrame;
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      calls.push(cli);

      return reply();
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => null };
});

const evalTool = await import("../tools/eval");
const { toMcpSpeak } = await import("../lib/act");

const dirs: string[] = [];

function project(manifests: Record<string, Record<string, unknown>>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-eval-default-"));
  dirs.push(dir);

  for (const [rel, manifest] of Object.entries(manifests)) {
    const file = path.join(dir, rel, "manifest.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(manifest));
  }

  writeEvalToken(dir, "chrome");

  return dir;
}

afterEach(() => {
  calls.length = 0;
  reply = okFrame;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("eval default context", () => {
  it("782: the context input says the default the code picks, page on Chromium MV3 and background elsewhere", () => {
    const said = (evalTool.schema.inputSchema.properties as Record<string, { description: string }>).context.description;
    const mv3 = project({ "dist/chrome": { manifest_version: 3, name: "F" } });
    const mv2 = project({ "dist/chrome": { manifest_version: 2, name: "F" } });

    expect([evalTool.resolveDefaultEvalContext(mv3, "chrome"), evalTool.resolveDefaultEvalContext(mv2, "chrome"), evalTool.resolveDefaultEvalContext(mv3, "firefox")]).toEqual(["page", "background", "background"]);
    expect(said).toMatch(/^Default page on a Chromium MV3 session or with url\/tab, else background;/);
  });

  it("defaults to page on a Chromium MV3 session and says why", async () => {
    const dir = project({
      "dist/chrome": { manifest_version: 3, name: "F", background: { service_worker: "background.js" } },
    });

    const result = JSON.parse(
      await evalTool.handler({ projectPath: dir, expression: "1 + 1", browser: "chrome" }),
    );

    const idx = calls[0].indexOf("--context");
    expect(idx).toBeGreaterThan(-1);
    expect(calls[0][idx + 1]).toBe("page");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(42);
    expect(result.warnings[0]).toContain('defaulted to "page"');
    expect(result.warnings[0]).toContain('context: "background"');
    expect(result.warnings[0]).not.toMatch(/works on Firefox\/MV2/);
  });

  it("leaves an explicit background context untouched on Chromium MV3", async () => {
    const dir = project({
      "dist/chrome": { manifest_version: 3, name: "F", background: { service_worker: "background.js" } },
    });

    const result = JSON.parse(
      await evalTool.handler({
        projectPath: dir,
        expression: "1 + 1",
        browser: "chrome",
        context: "background",
      }),
    );

    const idx = calls[0].indexOf("--context");
    expect(calls[0][idx + 1]).toBe("background");
    expect(result.value.defaultedContext).toBeUndefined();
    expect(result.warnings).toEqual([]);
  });

  it("reads the page a url or tab names on Firefox, never the background", async () => {
    const dir = project({ "dist/firefox": { manifest_version: 2, name: "F", background: { scripts: ["background.js"] } } });

    await evalTool.handler({ projectPath: dir, expression: "document.title", browser: "firefox", url: "https://example.com/" });
    await evalTool.handler({ projectPath: dir, expression: "document.title", browser: "firefox", tab: 3 });

    expect(calls.map((cli) => cli[cli.indexOf("--context") + 1])).toEqual(["page", "page"]);
  });

  it("keeps the CLI background default on Firefox", async () => {
    const dir = project({
      "dist/firefox": { manifest_version: 2, name: "F", background: { scripts: ["background.js"] } },
    });

    const result = JSON.parse(
      await evalTool.handler({ projectPath: dir, expression: "1 + 1", browser: "firefox" }),
    );

    expect(calls[0]).not.toContain("--context");
    expect(result.value.defaultedContext).toBeUndefined();
  });

  it("keeps the background default on a Chromium MV2 build", async () => {
    const dir = project({
      "dist/chrome": { manifest_version: 2, name: "F", background: { scripts: ["background.js"] } },
    });

    await evalTool.handler({ projectPath: dir, expression: "1 + 1", browser: "chrome" });

    expect(calls[0]).not.toContain("--context");
  });

  it("reads the prefixed source manifest when nothing is built yet", async () => {
    const dir = project({
      src: { "chromium:manifest_version": 3, "firefox:manifest_version": 2, name: "F" },
    });

    await evalTool.handler({ projectPath: dir, expression: "1 + 1", browser: "chrome" });

    const idx = calls[0].indexOf("--context");
    expect(calls[0][idx + 1]).toBe("page");
  });

  it("keeps the background default when no manifest is readable", async () => {
    const dir = project({});

    await evalTool.handler({ projectPath: dir, expression: "1 + 1", browser: "chrome" });

    expect(calls[0]).not.toContain("--context");
  });

  it("explains an unreachable active tab on the defaulted path", async () => {
    const dir = project({
      "dist/chrome": { manifest_version: 3, name: "F", background: { service_worker: "background.js" } },
    });
    reply = () =>
      actVerbAnswer(
        evalRefusal({
          code: "E_EVAL",
          name: "EvalError",
          message: "Cannot access a chrome-extension:// URL of different extension",
        }),
        "extension_eval",
      );

    const result = JSON.parse(
      await evalTool.handler({ projectPath: dir, expression: "1 + 1", browser: "chrome" }),
    );

    expect(result.ok).toBe(false);
    expect(result.warnings.join(" ")).toContain('defaulted to "page"');
    expect(result.hint).toContain("Navigate the dev browser");
    expect(result.hint).toMatch(/outside the extension's host permissions/);
    expect(result.hint).toContain("listTabs: true");
  });

  it("1695: every result is value.result beside the server stamp, whatever its type", async () => {
    const { createServerStamp } = await import("../lib/server-stamp");
    const stamp = createServerStamp("");
    const dir = project({ "dist/firefox": { manifest_version: 2, name: "F", background: { scripts: ["background.js"] } } });

    const answer = async (value: unknown) => {
      reply = () => envelope({ ok: true, command: "extension_eval", status: "ok", value });

      return JSON.parse(stamp.apply(await evalTool.handler({ projectPath: dir, expression: "x", browser: "firefox" }))).value;
    };

    const text = await answer("x");
    const object = await answer({ a: 1, server: 1 });
    const none = await answer(null);

    expect(text.result).toBe("x");
    expect(object.result).toEqual({ a: 1, server: 1 });
    expect(object).not.toHaveProperty("a");
    expect(object.server.pid).toBe(process.pid);
    expect(none).toHaveProperty("result", null);
    expect(none.server.pid).toBe(process.pid);
  });

  it("resolves the rule directly", () => {
    const mv3 = project({ "dist/chrome": { manifest_version: 3 } });
    const mv2 = project({ "dist/chrome": { manifest_version: 2 } });

    expect(evalTool.resolveDefaultEvalContext(mv3, "chrome")).toBe("page");
    expect(evalTool.resolveDefaultEvalContext(mv3, "firefox")).toBe("background");
    expect(evalTool.resolveDefaultEvalContext(mv2, "chrome")).toBe("background");
  });
});

describe("eval error prose speaks tool args, not CLI flags", () => {
  it("rewrites the MV3 CSP remedy without leaking --tab", () => {
    const engine =
      "eval is blocked in the MV3 service worker by CSP. Use --context page --tab <id> (eval runs in the page's MAIN world), or run on an MV2/Firefox build. Engine: 4.0.14";
    const out = toMcpSpeak(engine);

    expect(out).toContain('context: "page"');
    expect(out).not.toContain("--tab");
    expect(out).not.toContain("--context");
  });

  it("rewrites the no-target remedy without garbling the url clause", () => {
    const engine =
      "eval/inspect in context content needs a --tab id, a --url to match, or an active tab";
    const out = toMcpSpeak(engine);

    expect(out).toBe(
      "eval/inspect in context content needs a `tab` id, a `url` to match, or an active tab",
    );
  });

  it("rewrites any bare flag mention as the arg name", () => {
    expect(toMcpSpeak("inspect a content/page (with --tab) or an open surface")).toBe(
      "inspect a content/page (with `tab`) or an open surface",
    );

    expect(toMcpSpeak("pass --url or --context to choose")).toBe(
      "pass `url` or `context` to choose",
    );
  });

  it("still rewrites valued flags to JSON args", () => {
    expect(toMcpSpeak("retry with --tab 7")).toBe("retry with tab: 7");
    expect(toMcpSpeak("retry with --url https://a.dev/*")).toBe(
      'retry with url: "https://a.dev/*"',
    );
  });
});
