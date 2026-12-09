import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, vi, afterEach } from "vitest";

import { actFailure, attachedDevContract } from "./fixtures/engine-answers";
import { writeEvalToken } from "./fixtures/ready-contract";
import { nameRefusedInjection } from "../lib/injection-refusal";
import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";

import type * as ExecModule from "../lib/exec";
import type * as CdpPortModule from "../lib/cdp-port";

const cliCalls: string[][] = [];
let refusalMessage = "Missing host permission for the tab";

vi.mock("../lib/exec", async (importOriginal) => {
  const actual = await importOriginal<typeof ExecModule>();

  return {
    ...actual,
    runExtensionCli: async (args: string[]) => {
      cliCalls.push(args);

      return {
        code: 1,
        stdout: JSON.stringify(
          actFailure(args[0] ?? "eval", {
            name: "InjectionRefused",
            code: "E_COMMAND_UNSUPPORTED_FOR_TARGET",
            message: refusalMessage,
          }),
        ),
        stderr: "",
      };
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveRdpPort: async () => null, resolveCdpPort: async () => null };
});

const evalTool = await import("../tools/eval");
const domSnapshot = await import("../tools/dom-snapshot");
const inspect = await import("../tools/inspect");

const tmpDirs: string[] = [];

function liveProject(browser: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-injection-refused-"));
  tmpDirs.push(dir);
  const file = path.join(dir, "dist", "extension-js", browser, "ready.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(attachedDevContract(browser, { allowEval: true, cdpPort: undefined })));
  writeEvalToken(dir, browser);

  return dir;
}

afterEach(() => {
  cliCalls.length = 0;
  refusalMessage = "Missing host permission for the tab";
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const calls = {
  extension_eval: (projectPath: string, browser: string, url: string) =>
    evalTool.handler({ projectPath, browser, context: "page", url, expression: "document.title" }),
  extension_dom_snapshot: (projectPath: string, browser: string, url: string) =>
    domSnapshot.handler({ projectPath, browser, context: "page", url }),
  extension_inspect: (projectPath: string, browser: string, url: string) =>
    inspect.handler({ projectPath, browser, context: "page", url } as never),
};

describe("a tab the browser refuses to script is named as such, never as a missing target", () => {
  it("897: reads a long hostile document name in linear time", () => {
    const refusal = () => ({ ok: false, status: "", hint: "", error: { name: "InjectionRefused", code: "E_COMMAND_UNSUPPORTED_FOR_TARGET", message: "refused" } });
    const hostile = refusal();
    const started = performance.now();

    nameRefusedInjection(hostile, { browser: "firefox", url: `${".htm#".repeat(40_000)}\nx` });

    expect(performance.now() - started).toBeLessThan(400);
    expect(hostile.error.code).toBe("E_EXTENSION_PAGE_UNREACHABLE");

    for (const [url, code] of [["options.html", "E_EXTENSION_PAGE_UNREACHABLE"], ["pages/popup.htm?a=1#b", "E_EXTENSION_PAGE_UNREACHABLE"], ["https://example.com/a.html", "E_PAGE_NOT_SCRIPTABLE"], ["*.html", "E_PAGE_NOT_SCRIPTABLE"], ["two words.html", "E_PAGE_NOT_SCRIPTABLE"]] as const) {
      const frame = refusal();

      nameRefusedInjection(frame, { browser: "firefox", url });

      expect(frame.error.code, url).toBe(code);
    }
  });

  it("names extension_eval as the debug read only when the session can evaluate (ledger 1853)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-injection-eval-"));
    tmpDirs.push(dir);

    const hintFor = (allowEval: boolean): string => {
      const frame = { ok: false, status: "", hint: "", error: { name: "InjectionRefused", code: "E_COMMAND_UNSUPPORTED_FOR_TARGET", message: "refused" } };
      registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev", allowEval });
      nameRefusedInjection(frame, { browser: "chrome", url: "https://example.com/", projectPath: dir });
      removeSession(dir, "chrome", process.pid);
      removeSessionMarker(dir, "chrome", process.pid);

      return frame.hint;
    };

    expect(hintFor(false)).not.toContain("extension_eval");
    expect(hintFor(false)).toContain("extension_inspect with url reads it over the debugger protocol when the session records a debugger port, so keep the manifest as it is.");
    expect(hintFor(true)).toContain('extension_eval with context: "page" and url reads it over the debugger protocol when the session records a debugger port, so keep the manifest as it is.');
  });

  it.each(Object.keys(calls) as Array<keyof typeof calls>)(
    "%s answers a refused web page as not scriptable",
    async (tool) => {
      const project = liveProject("firefox");

      const answer = JSON.parse(await calls[tool](project, "firefox", "https://example.com/*"));

      expect(cliCalls.length).toBeGreaterThan(0);
      expect(answer.ok).toBe(false);
      expect(answer.error.code).toBe("E_PAGE_NOT_SCRIPTABLE");
      expect(answer.error.message).toContain("Missing host permission");
      expect(answer.hint).toMatch(/debugger protocol/);
      expect(answer.hint).not.toMatch(/add the origin to host_permissions/);
      expect(answer.hint).not.toMatch(/extension store\) is never scriptable/);
      expect(answer.hint).not.toMatch(/store|chrome:\/\//);
      expect(answer.hint.length).toBeLessThan(450);
      expect(answer.hint).toMatch(/extension_(eval|inspect) with [^.]* reads it over the debugger protocol/);
      expect(answer.error.hint).toBeUndefined();
      expect(JSON.stringify(answer).split(JSON.stringify(answer.hint).slice(1, -1)).length).toBe(2);
    },
  );

  it("1877: names the browser page, the store and the extension's own pages only where they apply", () => {
    const hintFor = (url: string | undefined, message = "Missing host permission for the tab") => {
      const frame: any = { ok: false, status: "", error: { name: "InjectionRefused", code: "E_COMMAND_UNSUPPORTED_FOR_TARGET", message } };
      nameRefusedInjection(frame, { browser: "chrome", url });

      return frame;
    };

    const browserPage = hintFor("chrome://settings/", "Cannot access a chrome:// URL");
    expect(browserPage.hint).toMatch(/^A browser page \(chrome:\/\/, about:\) is never scriptable/);
    expect(browserPage.hint).not.toMatch(/debugger protocol/);
    expect(hintFor("https://chromewebstore.google.com/detail/x", "The extensions gallery cannot be scripted").hint).toContain("the extension store refuses injection even with host access");
    expect(hintFor(undefined).hint).toContain('surface context instead (context: "options"');
    expect(hintFor("https://example.org/").hint).not.toMatch(/store|surface context/);
    for (const frame of [browserPage, hintFor("https://example.org/"), hintFor("options.html")]) expect(frame.error.hint).toBeUndefined();
  });

  it.each([
    ["extension_eval", () => evalTool.handler({ projectPath: tmpDirs[0]!, browser: "chrome", context: "page", tab: 12, expression: "document.title" })],
    ["extension_dom_snapshot", () => domSnapshot.handler({ projectPath: tmpDirs[0]!, browser: "chrome", context: "page", tab: 12 })],
  ] as const)("%s answers a refused extension tab as unreachable and names the surface route", async (_tool, call) => {
    liveProject("chrome");
    refusalMessage = 'Cannot access contents of url "chrome-extension://abc/options.html". Extension manifest must request permission to access this host.';

    const answer = JSON.parse(await call());

    expect(cliCalls.length).toBeGreaterThan(0);
    expect(answer.ok).toBe(false);
    expect(answer.error.code).toBe("E_EXTENSION_PAGE_UNREACHABLE");
    expect(answer.hint).toMatch(/context: "options"/);
  });
});

describe("1840: a Firefox refusal for want of host access names the person's click on a popup button that asks for a permission", () => {
  const POPUP_ASKS = { manifest_version: 3, name: "F", action: { default_popup: "popup.html" }, optional_host_permissions: ["*://*/*"] };
  const LIMIT = "On Firefox no tool clicks in the popup with user input, and a script click's permissions.request is refused (\"may only be called from a user input handler\"), so a person clicks it in a headed session (extension_dev {headless: false, replace: true}).";

  function withManifest(dir: string, browser: string, manifest: Record<string, unknown>): string {
    fs.mkdirSync(path.join(dir, "dist", browser), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", browser, "manifest.json"), JSON.stringify(manifest));

    return dir;
  }

  it("says it once in the hint on Firefox, names only inputs extension_dev takes, and says nothing on Chromium or without a popup or a permission to ask for", async () => {
    vi.stubEnv("EXTENSION_HEADLESS", "1");
    const dev = await import("../tools/dev");
    const answer = JSON.parse(await calls.extension_dom_snapshot(withManifest(liveProject("firefox"), "firefox", POPUP_ASKS), "firefox", "https://example.com/*"));

    expect(answer.error.code).toBe("E_PAGE_NOT_SCRIPTABLE");
    expect(answer.hint.endsWith(` ${LIMIT}`)).toBe(true);
    expect(LIMIT.length).toBeLessThanOrEqual(260);

    const inputs = [...LIMIT.matchAll(/(extension_\w+) \{([^}]*)\}/g)].flatMap((m) => [...m[2]!.matchAll(/(?:^|,\s*)(\w+):/g)].map((i) => [m[1]!, i[1]!]));

    expect(inputs).toEqual([["extension_dev", "headless"], ["extension_dev", "replace"]]);
    for (const [, input] of inputs) expect(input! in (dev.schema.inputSchema.properties as Record<string, unknown>)).toBe(true);

    for (const [browser, manifest] of [["firefox", { ...POPUP_ASKS, optional_host_permissions: [] }], ["firefox", { ...POPUP_ASKS, action: {} }], ["chrome", POPUP_ASKS]] as const) {
      const frame = { ok: false, status: "", hint: "", error: { name: "InjectionRefused", code: "E_COMMAND_UNSUPPORTED_FOR_TARGET", message: "Missing host permission for the tab" } };

      nameRefusedInjection(frame, { browser, url: "https://example.com/", projectPath: withManifest(liveProject(browser), browser, manifest) });

      expect(frame.error.code, browser).toBe("E_PAGE_NOT_SCRIPTABLE");
      expect(frame.hint, browser).not.toContain("user input handler");
    }

    vi.unstubAllEnvs();
  });

  it("1897: names the grant with the covering optional pattern, says the manifest declares no host access otherwise, and keeps the form with no url", () => {
    const dir = withManifest(liveProject("firefox"), "firefox", { ...POPUP_ASKS, optional_permissions: ["bookmarks"], optional_host_permissions: ["https://example.com/*"] });

    registerSession({ pid: process.pid, browser: "firefox", projectPath: dir, command: "dev", headless: true });

    const hintFor = (url?: string) => {
      const frame: any = { ok: false, status: "", error: { name: "InjectionRefused", code: "E_COMMAND_UNSUPPORTED_FOR_TARGET", message: "Missing host permission for the tab" } };
      nameRefusedInjection(frame, { browser: "firefox", url, projectPath: dir });

      return frame.hint as string;
    };

    try {
      const covered = hintFor("https://example.com/a");
      expect(covered).toContain('call extension_open {grantPermissions: {origins: ["https://example.com/*"]}}');
      expect(covered.split(". ").length).toBeLessThanOrEqual(3);
      const uncovered = hintFor("https://example.org/");
      expect(uncovered).toContain("the manifest declares no host access for this page, optional or not");
      expect(uncovered).not.toMatch(/popup|grant|person|click/i);
      expect(hintFor(undefined).endsWith(` ${LIMIT} To test the granted state without that click, call extension_open with grantPermissions, which runs no handler.`)).toBe(true);
    } finally {
      removeSession(dir, "firefox", process.pid);
      removeSessionMarker(dir, "firefox", process.pid);
    }
  });
});
