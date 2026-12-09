import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { describe, it, expect, vi, afterEach } from "vitest";

import { remoteValueNote } from "../lib/cdp-extension-page";
import { domSnapshotScript, probeSelectorsScript } from "../lib/cdp-page-scripts";
import { scriptLiteral } from "../lib/script-literal";
import { activateTabScript } from "../lib/tab-foreground-by-id";
import { matchPatternRegexSource, executeScriptExpression } from "../tools/inspect-gecko";
import { CALL_TIMEOUT } from "../lib/common-schema";
import { actFrame } from "./fixtures/engine-answers";
import { schema as evalSchema } from "../tools/eval";

import type * as ExecModule from "../lib/exec";

const exec = vi.hoisted(() => ({ result: { code: 0, stdout: "", stderr: "", timedOut: false, signal: null as string | null }, args: [] as string[] }));
vi.mock("../lib/exec", async (importOriginal) => ({
  ...(await importOriginal<typeof ExecModule>()),
  runExtensionCli: async (args: string[]) => {
    exec.args = args;

    return exec.result;
  },
}));

const { runActVerb } = await import("../lib/act");

afterEach(() => {
  exec.result = { code: 0, stdout: "", stderr: "", timedOut: false, signal: null };
});

describe("wave 1: extension_eval says where and what it ran", () => {
  it("maps a legacy frame's error name to its code when the engine sent no code", async () => {
    exec.result = { code: 1, stdout: JSON.stringify({ ok: false, error: { name: "NoSession", message: "no session" } }), stderr: "", timedOut: false, signal: null };
    const out = JSON.parse(await runActVerb(["storage", "get", "/p"], "/p", 1000, "extension_storage"));
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe("E_NO_SESSION");
    expect(out.error.name).toBe("NoSession");
  });

  it("a run this server stopped is unconfirmed, not 'exited with code null'", async () => {
    exec.result = { code: null as unknown as number, stdout: "", stderr: "", timedOut: true, signal: "SIGTERM" };
    const out = JSON.parse(await runActVerb(["storage", "set", "/p"], "/p", 1000, "extension_storage"));
    expect(out.status).toBe("cli-timeout");
    expect(out.error.message).toMatch(/may already have acted/);
    expect(out.error.message).not.toMatch(/exited with code/);
  });

  it("an exit 0 with unreadable stdout is unconfirmed, not 'exited with code 0'", async () => {
    exec.result = { code: 0, stdout: "progress: done\n", stderr: "", timedOut: false, signal: null };
    const out = JSON.parse(await runActVerb(["open", "popup", "/p"], "/p", 1000, "extension_open"));
    expect(out.status).toBe("cli-unreadable");
    expect(out.error.message).toMatch(/may have acted/);
  });

  it("513: says the verb may have acted as error.retry after-read, and a refusal the engine answered as no", async () => {
    exec.result = { code: null as unknown as number, stdout: "", stderr: "", timedOut: true, signal: "SIGTERM" };
    expect(JSON.parse(await runActVerb(["storage", "set", "/p"], "/p", 1000, "extension_storage")).error.retry).toBe("after-read");
    exec.result = { code: 0, stdout: "progress: done\n", stderr: "", timedOut: false, signal: null };
    expect(JSON.parse(await runActVerb(["open", "popup", "/p"], "/p", 1000, "extension_open")).error.retry).toBe("after-read");
    exec.result = { code: 1, stdout: JSON.stringify({ ok: false, error: { name: "NoSession", message: "no session" } }), stderr: "", timedOut: false, signal: null };
    expect(JSON.parse(await runActVerb(["storage", "get", "/p"], "/p", 1000, "extension_storage")).error.retry).toBe("no");
    const engineFrame = { schema: 1, ok: false, command: "open", status: "no-session", value: null, error: { code: "E_NO_SESSION", message: "no session" }, warnings: [] };
    exec.result = { code: 1, stdout: JSON.stringify(engineFrame), stderr: "", timedOut: false, signal: null };
    expect(JSON.parse(await runActVerb(["open", "popup", "/p"], "/p", 1000, "extension_open")).error.retry).toBe("no");
  });

  it("1776: sends the engine its sidebar name for a side-panel context and leaves the expression alone", async () => {
    exec.result = { code: 0, stdout: JSON.stringify({ ok: true, value: {} }), stderr: "", timedOut: false, signal: null };
    await runActVerb(["inspect", "/p", "--context", "side-panel", "--browser", "chrome"], "/p", 1000, "extension_dom_snapshot");
    expect(exec.args.slice(0, 6)).toEqual(["inspect", "/p", "--context", "sidebar", "--browser", "chrome"]);
    await runActVerb(["eval", "/p", "--context", "popup", "--", "--context side-panel"], "/p", 1000, "extension_eval");
    expect(exec.args).toEqual(["eval", "/p", "--context", "popup", "--output", "json", "--", "--context side-panel"]);
  });

  it("1880: an engine warning names the tool's maxBytes and listTabs inputs, not the CLI flags", async () => {
    const warnings = ["html cut to 200 of 1974 characters by --max-bytes", "--max-bytes 300000 is above the 262144 bytes one result can carry, so 262144 was used", "list them with --list-tabs"];
    exec.result = { code: 0, stdout: JSON.stringify(actFrame("inspect", { html: "<html>" }, { warnings })), stderr: "", timedOut: false, signal: null };
    const out = JSON.parse(await runActVerb(["inspect", "/p", "--max-bytes", "200", "--browser", "firefox"], "/p", 1000, "extension_dom_snapshot"));
    expect(out.warnings).toEqual(["html cut to 200 of 1974 characters by maxBytes", "maxBytes: 300000 is above the 262144 bytes one result can carry, so 262144 was used", "list them with listTabs: true"]);
  });

  it("values JSON cannot carry are named", () => {
    expect(remoteValueNote({ type: "number", unserializableValue: "NaN" })).toMatch(/NaN.*string "NaN"/);
    expect(remoteValueNote({ type: "bigint", unserializableValue: "12n" })).toMatch(/BigInt/);
    expect(remoteValueNote({ type: "undefined" })).toMatch(/undefined.*null/);
    expect(remoteValueNote({ type: "number", value: 1 })).toBeUndefined();
  });

  it("the Gecko picker matches a match pattern, not a substring", () => {
    const re = new RegExp(matchPatternRegexSource("https://www.youtube.com/*"));
    expect(re.test("https://www.youtube.com/watch?v=x")).toBe(true);
    expect(re.test("https://youtube.com/")).toBe(false);
    const sub = new RegExp(matchPatternRegexSource("*://*.example.com/*"));
    expect(sub.test("https://a.example.com/x")).toBe(true);
    expect(sub.test("http://example.com/")).toBe(true);
    expect(sub.test("https://evil.com/example.com/")).toBe(false);
    expect(executeScriptExpression("https://www.youtube.com/*", "1")).toContain("new RegExp(");
    expect(executeScriptExpression("youtube", "1")).toContain("indexOf(");
  });

  it("897: a host in a match pattern is read as text, never as a regular expression", () => {
    const hostile = new RegExp(matchPatternRegexSource("https://(a+)+b|evil.test/*"));

    expect(hostile.test("https://evil.test/")).toBe(false);
    expect(hostile.test("https://(a+)+b|evil.test/x")).toBe(true);
    expect(matchPatternRegexSource("*://*.exa[mp]le.com/*")).toContain("exa\\[mp\\]le\\.com");
    expect(new RegExp(matchPatternRegexSource("*://*.exa[mp]le.com/*")).test("https://a.exale.com/")).toBe(false);
  });

  it("897: a value written into a generated script is one literal that reads back unchanged", () => {
    const hostile = "</script><script>alert(1)//\u2028\u2029 \"'\\ => x";
    const unsafe = /[<>\u2028\u2029]/;

    for (const value of [hostile, 42, null, true, [hostile, 7], { url: hostile }]) {
      expect(scriptLiteral(value)).not.toMatch(unsafe);
      expect(JSON.parse(scriptLiteral(value))).toEqual(value);
    }

    expect(scriptLiteral("https://plain.test/a?b=1&c=2")).toBe(JSON.stringify("https://plain.test/a?b=1&c=2"));
    expect(scriptLiteral(12)).toBe("12");

    for (const script of [executeScriptExpression(hostile, hostile), executeScriptExpression(`${hostile}*`, "1"), probeSelectorsScript([hostile])]) {
      expect(script).not.toContain("</script>");
      expect(script).not.toContain(hostile);
    }

    expect(executeScriptExpression(undefined, "1", 7)).toContain("t.id === 7;");
    expect(activateTabScript(7)).toContain("chrome.tabs.update(7, { active: true })");
    expect(domSnapshotScript(500)).toContain("const maxNodes = 500;");
  });

  it("the generated picker runs and picks the right tab", () => {
    const code = executeScriptExpression("https://www.youtube.com/*", "1");
    const script = `const tabs=[{id:1,url:"https://news.test/"},{id:2,url:"https://www.youtube.com/watch?v=x"}];
      const browser={tabs:{query:async()=>tabs,executeScript:async(id)=>[id]}};
      (${code}).then(r=>process.stdout.write(JSON.stringify(r)));`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-picker-"));

    try {
      const file = path.join(dir, "p.mjs");
      fs.writeFileSync(file, script);
      const run = spawnSync(process.execPath, [file], { encoding: "utf8" });
      expect(JSON.parse(run.stdout)).toEqual({ frames: [2] });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("and 99c, 99f: the descriptions say what the routes do", () => {
    expect(CALL_TIMEOUT.description).toMatch(/30000.*10000.*15000/);
    expect(evalSchema.description).toMatch(/user gesture/);
  });
});
