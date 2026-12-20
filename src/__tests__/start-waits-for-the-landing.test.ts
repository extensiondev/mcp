// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as BootVerdictModule from "../lib/boot-verdict";
import type * as CdpModule from "../lib/cdp";
import type * as ExecModule from "../lib/exec";
import type * as RdpModule from "../lib/rdp";
import type * as WaitModule from "../tools/wait";

const GUEST_ID = "abcdefghijklmnopabcdefghijklmnop";
const ENGINE_PID = 4242;

const live = {
  project: "",
  targets: [] as Array<{ id: string; type: string; url: string }>,
  waitCalls: [] as Array<Record<string, unknown>>,
  waitAnswer: null as null | (() => string),
  landContract: null as null | (() => void),
  child: null as null | (EventEmitter & { pid: number; exitCode: number | null; signalCode: string | null }),
  output: "",
  bootExit: null as null | { exitCode: number | null; signal: string | null; output: string },
  cdpCalls: [] as string[],
  chromePinned: false,
  geckoArea: "unified-extensions-area",
  chromeLoadsAfter: 0,
};

vi.mock("../lib/exec", async (importOriginal) => {
  const actual = await importOriginal<typeof ExecModule>();

  return {
    ...actual,
    spawnExtensionCli: () => {
      live.child = Object.assign(new EventEmitter(), { pid: ENGINE_PID, exitCode: null, signalCode: null, kill: () => true });

      return {
        child: live.child,
        logPath: path.join(live.project, "session.log"),
        readOutput: () => live.output,
      };
    },
  };
});

vi.mock("../lib/boot-verdict", async (importOriginal) => {
  const actual = await importOriginal<typeof BootVerdictModule>();

  return {
    ...actual,
    pollBootVerdict: async () => {
      live.landContract?.();

      if (live.bootExit) {
        const { exitCode, signal, output } = live.bootExit;

        return { verdict: { kind: "exited", exitCode, signal }, evidenceTail: output, warnings: [] };
      }

      return { verdict: { kind: "alive" }, evidenceTail: "", warnings: [] };
    },
  };
});

vi.mock("../lib/cdp", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpModule>();

  return {
    ...actual,
    CDPClient: Object.assign(
      class {
        connect = async () => undefined;
        disconnect = () => undefined;
        attachToTarget = async () => "page-session";
        async sendCommand(method: string, params: Record<string, unknown> = {}) {
          live.cdpCalls.push(method === "Target.createTarget" ? `${method} ${String(params.url)}` : method);
          if (method === "Target.createTarget") return { targetId: "extensions-page" };
          if (method !== "Runtime.evaluate") return {};

          const developerPrivate = {
            getExtensionInfo: async (id: string) => (id === GUEST_ID && live.chromeLoadsAfter-- <= 0 ? { id, pinnedToToolbar: live.chromePinned } : Promise.reject(new Error(`No extension with ID '${id}'`))),
            updateExtensionConfiguration: async (update: { extensionId: string; pinnedToToolbar?: boolean }) => {
              if (update.extensionId === GUEST_ID && typeof update.pinnedToToolbar === "boolean") live.chromePinned = update.pinnedToToolbar;
            },
          };

          return { result: { value: await vm.runInNewContext(String(params.expression), { chrome: { developerPrivate } }) } };
        }
      },
      {
        discoverTargets: async () => live.targets,
        discoverBrowserWsUrl: async () => "ws://127.0.0.1:9222/devtools/browser/fake",
      },
    ),
  };
});

vi.mock("../lib/rdp", async (importOriginal) => {
  const actual = await importOriginal<typeof RdpModule>();

  return {
    ...actual,
    rdpEvaluateInParentProcess: async (_port: number, options: { expression: string }) => {
      const CustomizableUI = {
        AREA_NAVBAR: "nav-bar",
        getPlacementOfWidget: (widget: string) => (widget === "pin_example_org-browser-action" ? { area: live.geckoArea } : null),
        addWidgetToArea: (widget: string, area: string) => {
          if (widget === "pin_example_org-browser-action") live.geckoArea = area;
        },
      };
      const context = {
        WebExtensionPolicy: { getByID: (id: string) => ({ extension: { id } }) },
        ChromeUtils: {
          importESModule: (url: string) => {
            if (url === "resource:///modules/CustomizableUI.sys.mjs") throw new Error(`Failed to load ${url}`);

            return { CustomizableUI, setTimeout: (resolve: () => void) => resolve() };
          },
        },
      };

      return { ok: true, value: await vm.runInNewContext(options.expression, context) };
    },
  };
});

vi.mock("../tools/wait", async (importOriginal) => {
  const actual = await importOriginal<typeof WaitModule>();

  return {
    ...actual,
    handler: async (args: Record<string, unknown>) => {
      live.waitCalls.push(args);

      return live.waitAnswer ? live.waitAnswer() : actual.handler(args as Parameters<typeof actual.handler>[0]);
    },
  };
});

const { handler, schema } = await import("../tools/start");
const { removeSession, removeSessionMarker } = await import("../lib/process-manager");
const { readyContractPath } = await import("../lib/session-paths");
const { readyContract } = await import("./fixtures/engine-answers");

function stampReady(overrides: Record<string, unknown> = {}, browser = "chrome"): void {
  const file = readyContractPath(live.project, browser);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify(
      readyContract("start", browser, {
        pid: process.pid,
        browserPid: process.pid,
        launcherPid: process.pid,
        distPath: path.join(live.project, "dist", browser),
        compiledAt: new Date().toISOString(),
        extensionId: GUEST_ID,
        cdpPort: 9222,
        toolchainVersion: "4.1.36",
        ...overrides,
      }),
    ),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  live.project = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-start-waits-"));
  live.targets = [{ id: "sw", type: "service_worker", url: `chrome-extension://${GUEST_ID}/sw.js` }];
  live.waitCalls = [];
  live.waitAnswer = null;
  live.landContract = () => stampReady();
  live.child = null;
  live.output = "";
  live.bootExit = null;
  live.cdpCalls = [];
  live.chromePinned = false;
  live.geckoArea = "unified-extensions-area";
  live.chromeLoadsAfter = 0;
});

function engineExits(exitCode: number | null, signalCode: string | null = null): void {
  live.output = [
    "npm notice run npx",
    "Error: Cannot copy /tmp/run/extension/ to a subdirectory of self /tmp/run/extension/dist/extension-js/chrome/controlled",
    "    at cpSyncFn (node:internal/fs/cp/cp-sync:56:13)",
    "    at async extensionPreview (file:///engine/dist/832~0.mjs:5218:25)",
    "",
  ].join("\n");

  Object.assign(live.child ?? {}, { exitCode, signalCode });
}

const NO_SESSION = () => {
  engineExits(1);

  return JSON.stringify({
    ok: false,
    command: "extension_wait",
    status: "no-session",
    error: { code: "E_NO_SESSION", message: "No chrome session is known for the project." },
    value: { budgetMs: 45_000, elapsedMs: 45_000 },
  });
};

afterEach(() => {
  vi.useRealTimers();

  for (const browser of ["chrome", "firefox"]) {
    removeSession(live.project, browser);
    removeSessionMarker(live.project, browser);
  }

  fs.rmSync(live.project, { recursive: true, force: true });
});

describe("extension_start waits for the build and the browser the way extension_dev does", () => {
  it("declares wait on by default", () => {
    const wait = schema.inputSchema.properties.wait;

    expect(wait.default).toBe(true);
    expect(wait.description).toMatch(/extension_wait/);
  });

  it("answers build-ready with the session, the extension id and cdpPort once the contract lands, and says no extension_wait is needed", async () => {
    const result = JSON.parse(await handler({ projectPath: live.project, allowControl: true }));

    expect(live.waitCalls).toEqual([{ projectPath: live.project, browser: "chrome", timeoutMs: 45_000 }]);
    expect(result.ok).toBe(true);
    expect(result.status).toBe("build-ready");
    expect(result.value).toMatchObject({
      pid: ENGINE_PID,
      browser: "chrome",
      projectPath: live.project,
      verb: "start",
      allowControl: true,
      compiled: true,
      browserAttached: true,
      extensionId: GUEST_ID,
      cdpPort: 9222,
      extensionLoaded: true,
      waited: { status: "landed", budgetMs: 45_000, elapsedMs: 0 },
    });

    expect(result.hint).toMatch(/^The build landed and chrome loaded the extension within under 1s of the spawn, so no extension_wait is needed\./);
    expect(result.hint).toMatch(/This is an extension_start session/);
    expect(result.hint).toMatch(/extension_stop/);
  });

  it.each([
    ["chrome", () => live.chromePinned],
    ["firefox", () => live.geckoArea === "nav-bar"],
  ])("pins the extension's toolbar button in a headed %s session and says the browser lists it pinned", async (browser, pinnedInBrowser) => {
    const manifest = { manifest_version: 3, name: "Pin", version: "1.0.0", action: {}, browser_specific_settings: { gecko: { id: "pin@example.org" } } };
    fs.mkdirSync(path.join(live.project, "dist", browser), { recursive: true });
    fs.writeFileSync(path.join(live.project, "dist", browser, "manifest.json"), JSON.stringify(manifest));
    live.landContract = () => stampReady(browser === "firefox" ? { rdpPort: 6000, cdpPort: undefined, extensionId: undefined } : {}, browser);

    const result = JSON.parse(await handler({ projectPath: live.project, browser, headless: false }));

    expect(result.status).toBe("build-ready");
    expect(pinnedInBrowser()).toBe(true);
    expect(result.value.toolbarPin).toMatchObject({ pinned: true });
    expect(result.warnings ?? []).not.toContainEqual(expect.stringContaining("was not pinned"));
    expect(live.cdpCalls).toEqual(browser === "chrome" ? ["Target.createTarget chrome://extensions/", "Runtime.evaluate", "Target.closeTarget"] : []);
  });

  it("pins the toolbar button once chrome lists the extension, when the start answers before the browser has loaded it", async () => {
    fs.mkdirSync(path.join(live.project, "dist", "chrome"), { recursive: true });
    fs.writeFileSync(path.join(live.project, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Pin", version: "1.0.0", action: {} }));
    live.chromeLoadsAfter = 1;

    const result = JSON.parse(await handler({ projectPath: live.project, headless: false }));

    expect(live.chromePinned).toBe(true);
    expect(result.value.toolbarPin).toMatchObject({ pinned: true });
  });

  it("says in one warning that a named profile turns off the pin and the simulated toolbar click, and why (ledger 2100)", async () => {
    fs.mkdirSync(path.join(live.project, "dist", "chrome"), { recursive: true });
    fs.writeFileSync(path.join(live.project, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Pin", version: "1.0.0", action: {} }));

    const result = JSON.parse(await handler({ projectPath: live.project, headless: false, allowControl: true, profile: "mine" }));
    const said = (result.warnings ?? []).filter((line: string) => /toolbar/.test(line));

    expect(result.value.toolbarPin).toEqual({ pinned: false, reason: expect.stringContaining("a profile the caller named") });
    expect(said).toEqual([expect.stringMatching(/^The toolbar pin and the simulated toolbar click are off for this session: .*relaunch with replace: true and no profile/)]);
    expect([live.chromePinned, live.cdpCalls]).toEqual([false, []]);
  });

  it("tells the first controlled start on a kept profile that a repeat there is refused (ledger 2100)", async () => {
    const result = JSON.parse(await handler({ projectPath: live.project, headless: true, allowControl: true, profile: "kept" }));

    expect(result.value.profile).toMatchObject({ path: path.join(live.project, "kept"), kept: true, controlledRepeat: "refused" });
    expect(result.hint).toContain(`the next start with allowControl or allowEval on ${path.join(live.project, "kept")} is refused (E_KEPT_PROFILE_CONTROLLED)`);
  });

  it("pins nothing in a headless session", async () => {
    fs.mkdirSync(path.join(live.project, "dist", "chrome"), { recursive: true });
    fs.writeFileSync(path.join(live.project, "dist", "chrome", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Pin", version: "1.0.0", action: {} }));

    const result = JSON.parse(await handler({ projectPath: live.project, headless: true }));

    expect(result.status).toBe("build-ready");
    expect(result.value.toolbarPin).toBeUndefined();
    expect(live.cdpCalls).toEqual([]);
  });

  it("keeps the started answer when the wait runs out, with the deadline and the extension_wait call to keep waiting", async () => {
    live.landContract = null;
    live.waitAnswer = () =>
      JSON.stringify({
        ok: false,
        command: "extension_wait",
        status: "timeout",
        error: { code: "E_WAIT_TIMEOUT", message: "Not ready after 45s this call: no ready contract was observed." },
        value: { compiled: false, browserAttached: false, budgetMs: 45_000, elapsedMs: 45_000 },
      });

    const result = JSON.parse(await handler({ projectPath: live.project }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("started");
    expect(result.value.pid).toBe(ENGINE_PID);
    expect(result.value.waited).toEqual({ status: "timeout", budgetMs: 45_000, elapsedMs: 45_000 });
    expect(result.hint).toMatch(/the build had not landed 45s later \(Not ready after 45s this call/);
    expect(result.hint).toContain(`extension_wait {projectPath: ${JSON.stringify(live.project)}, browser: "chrome"}`);
    expect(result.hint).toMatch(/pass wait: false to skip this wait/);
  });

  it("answers the wait's own failure, with the session beside it, when the build fails after the boot check", async () => {
    live.landContract = null;
    live.waitAnswer = () =>
      JSON.stringify({
        ok: false,
        command: "extension_wait",
        status: "contract-error",
        error: { code: "E_COMPILE_FAILED", message: "The dev server stamped its ready contract with an error." },
        value: { errors: ["src/background.ts: Unexpected token"], browser: "chrome", budgetMs: 45_000, elapsedMs: 3_000 },
        hint: "Fix the errors in value.errors and save.",
      });

    const result = JSON.parse(await handler({ projectPath: live.project }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("contract-error");
    expect(result.error.code).toBe("E_COMPILE_FAILED");
    expect(result.value).toMatchObject({ pid: ENGINE_PID, verb: "start", errors: ["src/background.ts: Unexpected token"], waited: { status: "failed" } });
    expect(result.hint).toBe("Fix the errors in value.errors and save.");
  });

  it("answers started right after the boot check with wait: false, and never calls the wait", async () => {
    const result = JSON.parse(await handler({ projectPath: live.project, wait: false }));

    expect(live.waitCalls).toEqual([]);
    expect(result.status).toBe("started");
    expect(result.value.waited).toBeUndefined();
    expect(result.hint).toMatch(/^The engine's start process was alive 5s after spawn and/);
  });

  it("refuses as launch-failed, never ok, when the engine exits during the wait, and quotes its last output without the stack", async () => {
    live.landContract = null;
    live.waitAnswer = NO_SESSION;
    fs.writeFileSync(path.join(live.project, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Bare", version: "1.0.0" }));

    const result = JSON.parse(await handler({ projectPath: live.project, outputPath: ".", allowControl: true }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("launch-failed");
    expect(result.error.code).toBe("E_SESSION_EXITED");
    expect(result.error.message).toBe(
      "The engine's preview process was alive 5s after spawn and then exited (exit code 1) before chrome ran the extension, so no session is running. Its last output: npm notice run npx | Error: Cannot copy /tmp/run/extension/ to a subdirectory of self /tmp/run/extension/dist/extension-js/chrome/controlled",
    );

    expect(result.value).toMatchObject({ pid: ENGINE_PID, verb: "preview", exitCode: 1, signal: null, waited: { status: "engine-exited", budgetMs: 45_000 } });
    expect(result.value.output).toContain("at cpSyncFn");
  });

  it.each([
    ["an exit code", 1, null, "exit code 1"],
    ["a signal", null, "SIGKILL", "signal SIGKILL"],
  ])("refuses as launch-failed with wait: false when the engine is gone by %s right after the boot check", async (_how, exitCode, signal, words) => {
    live.landContract = () => {
      stampReady();
      engineExits(exitCode, signal);
    };

    const result = JSON.parse(await handler({ projectPath: live.project, wait: false }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("launch-failed");
    expect(result.error.message).toContain(`then exited (${words})`);
    expect(result.value.waited).toBeUndefined();
  });

  it("never waits for a browser on a noBrowser start, and an engine that ends with its build after the boot check answers built", async () => {
    live.landContract = () => {
      stampReady();
      engineExits(0);
    };

    const result = JSON.parse(await handler({ projectPath: live.project, noBrowser: true }));

    expect(live.waitCalls).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.status).toBe("built");
    expect(result.value).toMatchObject({ sessionRunning: false, exitCode: 0, distPath: path.join(live.project, "dist", "chrome") });
    expect(result.value.pid).toBeUndefined();
  });

  it("answers built, with no session, when a noBrowser start ends cleanly with its build during the boot check", async () => {
    live.bootExit = { exitCode: 0, signal: null, output: "Extension built for production in dist/chrome (34.4 KB).\n" };

    const result = JSON.parse(await handler({ projectPath: live.project, noBrowser: true }));

    expect(live.waitCalls).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.status).toBe("built");
    expect(result.error).toBeFalsy();
    expect(result.value).toMatchObject({
      projectPath: live.project,
      browser: "chrome",
      verb: "start",
      built: true,
      sessionRunning: false,
      exitCode: 0,
      distPath: path.join(live.project, "dist", "chrome"),
    });

    expect(result.value.output).toContain("Extension built for production");
    expect(result.hint).toMatch(/no session is running/);
    expect(result.hint).toMatch(/nothing needs extension_stop/);
    expect(result.hint).toMatch(/without noBrowser/);
  });

  it("says nothing was built or launched when noBrowser rides build: false", async () => {
    fs.mkdirSync(path.join(live.project, "dist", "chrome"), { recursive: true });
    live.landContract = null;
    live.bootExit = { exitCode: 0, signal: null, output: "" };

    const result = JSON.parse(await handler({ projectPath: live.project, noBrowser: true, build: false }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("not-launched");
    expect(result.value).toMatchObject({ verb: "preview", built: false, sessionRunning: false });
    expect(result.value.distPath).toBeUndefined();
  });

  it.each([
    ["an exit code", 1, null, "exit code 1"],
    ["a signal", null, "SIGTERM", "signal SIGTERM"],
  ])("keeps a noBrowser start that ends by %s during the boot check a failure", async (_how, exitCode, signal, words) => {
    live.bootExit = { exitCode, signal, output: "ERROR in ./src/background.js\n" };

    const result = JSON.parse(await handler({ projectPath: live.project, noBrowser: true }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("exited");
    expect(result.error.code).toBe("E_SESSION_EXITED");
    expect(result.error.message).toContain(words);
  });

  it("refuses a noBrowser start whose engine exits non-zero after the boot check", async () => {
    live.landContract = () => engineExits(1);

    const result = JSON.parse(await handler({ projectPath: live.project, noBrowser: true }));

    expect(live.waitCalls).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("launch-failed");
    expect(result.error.code).toBe("E_SESSION_EXITED");
    expect(result.value.exitCode).toBe(1);
  });
});
