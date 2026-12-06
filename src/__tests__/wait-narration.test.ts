import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { handler, schema } from "../tools/wait";
import { CDPClient } from "../lib/cdp";
import { readyContractPath } from "../lib/session-paths";
import {
  registerSession,
  removeSession,
  removeSessionMarker,
} from "../lib/process-manager";
import {
  writeCompiledUnattachedContract,
  writeModernContract,
} from "./fixtures/ready-contract";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-wait-narration-"));
});

afterEach(() => {
  removeSession(dir, "chrome");
  removeSessionMarker(dir, "chrome");
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("extension_wait budget disclosure", () => {
  it("documents timeoutMs with its default and clamp bounds in the schema", () => {
    const timeoutMs = schema.inputSchema.properties.timeoutMs;
    expect(timeoutMs.default).toBe(45000);
    expect(timeoutMs.description).toContain("1000-50000");
    expect(schema.inputSchema.properties.timeout.description).toContain(
      "timeoutMs",
    );
  });

  it("narrates a timeout: budget, elapsed, and what was observed", async () => {
    const file = writeModernContract(dir, "chrome", { status: "starting", pid: process.pid });
    fs.writeFileSync(file, "{ torn");
    let result;

    try {
      result = JSON.parse(
        await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1200 }),
      );
    } finally {
      removeSession(dir, "chrome");
    }

    expect(result.schema).toBe(1);
    expect(result.command).toBe("extension_wait");
    expect(result.ok).toBe(false);
    expect(result.status).toBe("timeout");
    expect(result.error.code).toBe("E_WAIT_TIMEOUT");
    expect(result.value.budgetMs).toBe(1200);
    expect(result.value.elapsedMs).toBeGreaterThanOrEqual(1200);
    expect(result.value.compiled).toBe(false);
    expect(result.value.browserAttached).toBe(false);
    expect(result.error.message).toContain("could not be read");
    expect(result.hint).toContain("call extension_wait again");
  }, 10_000);

  it("942: running out on a live session with no contract yet is a starting answer, not an error, and says what the session is doing", async () => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "cold", devDependencies: { extension: "latest" } }));
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1200 }));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("starting");
    expect(result.error).toBeNull();
    expect(result.value).toMatchObject({ compiled: false, browserAttached: false, waitingOn: "dependency-install", pid: process.pid, budgetMs: 1200, retry: "safe" });
    expect(result.value.elapsedMs).toBeGreaterThanOrEqual(1200);
    expect(result.hint).toBe(
      `Call extension_wait again: that is the correct next call, and it resumes polling the same contract. The dev session for ${dir} on chrome (pid ${process.pid}) is still starting: it is installing the project's dependencies, which a first run does before it compiles. It was not ready after 1200ms this call, which is progress and not a failure. A first run installs dependencies and can take a couple of minutes. The session exists: do not start or replace it. Do not load the source folder into a browser yourself: it cannot run unbuilt, because the build is what resolves the imports in its content scripts. If it never readies, extension_doctor checks the dev process.`,
    );

    expect(result.hint).not.toMatch(/extension_dev|replace: true/);
  }, 10_000);

  it("922: a session no longer alive is not starting, so running out on it stays a timeout", async () => {
    registerSession({ pid: 2 ** 30, browser: "chrome", projectPath: dir, command: "dev" });

    const result = JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1100 }));

    expect(result.status).toBe("timeout");
    expect(result.error.code).toBe("E_WAIT_TIMEOUT");
  }, 10_000);

  it("accepts the legacy timeout alias, with timeoutMs winning when both are given", async () => {
    const aliased = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeout: 1100 }),
    );
    expect(aliased.value.budgetMs).toBe(1100);

    const both = JSON.parse(
      await handler({
        projectPath: dir,
        browser: "chrome",
        timeoutMs: 1300,
        timeout: 9999,
      }),
    );
    expect(both.value.budgetMs).toBe(1300);
  }, 10_000);

  it("says the compile has not landed when only a starting stamp was seen", async () => {
    writeModernContract(dir, "chrome", {
      status: "starting",
      pid: process.pid,
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1200 }),
    );

    expect(result.ok).toBe(true);
    expect(result.status).toBe("starting");
    expect(result.error).toBeNull();
    expect(result.value.compiled).toBe(false);
    expect(result.value.waitingOn).toBe("first-compile");
    expect(result.hint).toContain("compiling for the first time");
  }, 10_000);
});

describe("extension_wait ignores contracts from a previous run", () => {
  function backdate(file: string, ms: number): void {
    const past = new Date(Date.now() - ms);
    fs.utimesSync(file, past, past);
  }

  it("does not report the previous run's compile error against a booting session", async () => {
    const file = writeModernContract(dir, "chrome", {
      status: "error",
      message: "old compile failed",
      errors: ["stale error"],
      pid: process.pid,
    });
    backdate(file, 60_000);
    registerSession({
      pid: process.pid,
      browser: "chrome",
      projectPath: dir,
      command: "dev",
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1200 }),
    );

    expect(result.status).not.toBe("contract-error");
    expect(result.status).toBe("starting");
    expect(result.warnings.join(" ")).toContain("previous run");
  }, 10_000);

  it("does not call a healthy booting session stale over a dead leftover ready stamp", async () => {
    const file = writeModernContract(dir, "chrome", {
      status: "ready",
      pid: 2 ** 30,
    });
    backdate(file, 60_000);
    registerSession({
      pid: process.pid,
      browser: "chrome",
      projectPath: dir,
      command: "dev",
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1200 }),
    );

    expect(result.error?.code).not.toBe("E_STALE_CONTRACT");
    expect(result.status).toBe("starting");
  }, 10_000);

  it("does not trust an error stamp whose dev-server pid is dead when no session is known", async () => {
    writeModernContract(dir, "chrome", {
      status: "error",
      message: "compile failed long ago",
      pid: 2 ** 30,
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1200 }),
    );

    expect(result.status).not.toBe("contract-error");
    expect(result.status).toBe("timeout");
    expect(result.warnings.join(" ")).toContain("dead");
  }, 10_000);

  it("still reports a fresh compile error from the live session", async () => {
    registerSession({
      pid: process.pid,
      browser: "chrome",
      projectPath: dir,
      command: "dev",
    });

    writeModernContract(dir, "chrome", {
      status: "error",
      message: "fresh compile failed",
      errors: ["broken import"],
      pid: process.pid,
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeoutMs: 2000 }),
    );

    expect(result.status).toBe("contract-error");
    expect(result.error.message).toContain("fresh compile failed");
  }, 10_000);
});

describe("extension_wait splits compiled from browserAttached", () => {
  it("reports both facts true, renaming the contract's own command to sessionCommand since the envelope owns the command key", async () => {
    const targets = vi.spyOn(CDPClient, "discoverTargets").mockRejectedValue(new TypeError("fetch failed"));
    writeModernContract(dir, "chrome", {
      command: "dev",
      port: 8083,
      pid: process.pid,
      runtime: "attached",
      executorAttachedAt: new Date().toISOString(),
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome" }),
    );

    expect(result.ok).toBe(true);
    expect(result.status).toBe("ready");
    expect(result.value.compiled).toBe(true);
    expect(result.value.browserAttached).toBe(true);
    expect(result.value.port).toBe(8083);
    expect(result.value.budgetMs).toBe(45000);
    expect(typeof result.value.elapsedMs).toBe("number");
    expect(result.command).toBe("extension_wait");
    expect(result.value.sessionCommand).toBe("dev");

    targets.mockRestore();
  });

  it("1327: reads the contract on a tenth of a second tick while it waits, not once a second", async () => {
    const targets = vi.spyOn(CDPClient, "discoverTargets").mockRejectedValue(new TypeError("fetch failed"));
    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    writeModernContract(dir, "chrome", { status: "starting", pid: process.pid });

    const readyPath = readyContractPath(dir, "chrome");
    const readFile = fs.readFileSync.bind(fs);
    const reads: number[] = [];

    let firstRead: () => void = () => {};

    const firstReadSeen = new Promise<void>((resolve) => {
      firstRead = resolve;
    });
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, options?: unknown) => {
      if (file === readyPath) {
        reads.push(Date.now());
        firstRead();
      }

      return readFile(file, options as BufferEncoding);
    }) as typeof fs.readFileSync);

    const answer = handler({ projectPath: dir, browser: "chrome", timeoutMs: 5000 });
    await firstReadSeen;
    await new Promise((resolve) => setTimeout(resolve, 800));
    writeModernContract(dir, "chrome", { command: "dev", pid: process.pid, runtime: "attached", executorAttachedAt: new Date().toISOString() });
    const result = JSON.parse(await answer);
    spy.mockRestore();
    targets.mockRestore();

    const readsInFirstSixTenths = reads.filter((at) => at > reads[0] && at - reads[0] <= 600).length;

    expect(result.status).toBe("ready");
    expect(result.value.browserAttached).toBe(true);
    expect(readsInFirstSixTenths).toBeGreaterThanOrEqual(3);
  }, 10_000);

  it("keeps the half-ready state separate when the budget runs out unattached", async () => {
    writeCompiledUnattachedContract(dir, "chrome", { pid: process.pid });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("compiled-not-attached");
    expect(result.error.code).toBe("E_NOT_ATTACHED");
    expect(result.value.compiled).toBe(true);
    expect(result.value.browserAttached).toBe(false);
    expect(result.value.budgetMs).toBe(1500);
    expect(result.value.elapsedMs).toBeGreaterThanOrEqual(1500);
  }, 10_000);
});

describe("extension_wait on a browser that died after ready", () => {
  it("does not call a detached runtime attached, and names the exit", async () => {
    writeModernContract(dir, "chrome", {
      pid: process.pid,
      browserExitedAt: "2026-10-05T12:00:00.000Z",
      browserExitCode: 0,
      browserExitSignal: null,
      executorDetachedAt: "2026-10-05T12:00:01.000Z",
      runtime: "detached",
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }),
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe("browser-gone");
    expect(result.error.code).toBe("E_SESSION_EXITED");
    expect(result.error.message).toContain("exited at 2026-10-05T12:00:00.000Z");
    expect(result.value.browserAttached).toBe(false);
    expect(result.value.compiled).toBe(true);
    expect(result.hint).toContain("extension_stop");
  });

  it("offers Enter only for a 4.4.3 dev session this server did not start", async () => {
    const exit = { pid: process.pid, browserPid: 999999, browserExitedAt: "2026-12-06T12:00:00.000Z", browserExitCode: 0, runtime: "detached" };
    const hint = async (): Promise<string> => JSON.parse(await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1500 })).hint;

    writeModernContract(dir, "chrome", { ...exit, toolchainVersion: "4.4.2" });
    expect(await hint()).not.toContain("pressing Enter");

    writeModernContract(dir, "chrome", { ...exit, toolchainVersion: "4.4.3" });
    expect(await hint()).toContain("pressing Enter there reopens the browser");

    registerSession({ pid: process.pid, browser: "chrome", projectPath: dir, command: "dev" });
    expect(await hint()).not.toContain("pressing Enter");
  });

  it("reads a detached runtime with no exit stamp the same way when the recorded browser pid is dead", async () => {
    writeModernContract(dir, "chrome", {
      pid: process.pid,
      browserPid: 999999,
      runtime: "detached",
      executorDetachedAt: "2026-10-05T12:00:01.000Z",
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome", timeoutMs: 1500 }),
    );

    expect(result.status).toBe("browser-gone");
    expect(result.error.message).toContain("detached at 2026-10-05T12:00:01.000Z");
    expect(result.value.browserAttached).toBe(false);
  });
});

describe("extension_wait on a Firefox background that went idle", () => {
  const detached = {
    pid: process.pid,
    browserPid: process.pid,
    cdpPort: undefined,
    rdpPort: 6000,
    runtime: "detached",
    executorDetachedAt: "2026-10-05T12:00:30.000Z",
  };

  it("reads a detached executor with the browser pid alive as an asleep background", async () => {
    writeModernContract(dir, "firefox", detached);

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "firefox", timeoutMs: 1500 }),
    );

    expect(result.ok).toBe(true);
    expect(result.status).toBe("background-asleep");
    expect(result.value.backgroundAsleep).toBe(true);
    expect(result.value.browserPid).toBe(process.pid);
    expect(result.hint).not.toContain("extension_stop");
  });

  it("keeps a relaunched Firefox alive when the recorded exit was the first process", async () => {
    writeModernContract(dir, "firefox", {
      ...detached,
      browserExitedAt: "2026-10-05T12:00:05.000Z",
      browserExitCode: 0,
    });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "firefox", timeoutMs: 1500 }),
    );

    expect(result.status).toBe("background-asleep");
  });
});

describe("extension_wait in build-only sessions", () => {
  it("returns at compile time instead of waiting for a browser that cannot attach", async () => {
    registerSession({
      pid: process.pid,
      browser: "chrome",
      projectPath: dir,
      command: "dev",
      noBrowser: true,
    });

    writeCompiledUnattachedContract(dir, "chrome", { pid: process.pid });

    const before = Date.now();
    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome" }),
    );

    expect(result.status).toBe("ready");
    expect(result.value.buildOnly).toBe(true);
    expect(result.value.compiled).toBe(true);
    expect(result.value.browserAttached).toBe(false);
    expect(result.hint).toContain("no browser was launched");
    expect(Date.now() - before).toBeLessThan(5_000);
  });

  it("still knows a session is build-only through its on-disk marker alone", async () => {
    registerSession({
      pid: process.pid,
      browser: "chrome",
      projectPath: dir,
      command: "dev",
      noBrowser: true,
    });

    removeSession(dir, "chrome");
    writeCompiledUnattachedContract(dir, "chrome", { pid: process.pid });

    const result = JSON.parse(
      await handler({ projectPath: dir, browser: "chrome" }),
    );

    expect(result.status).toBe("ready");
    expect(result.value.buildOnly).toBe(true);
    expect(result.value.browserAttached).toBe(false);
  });
});
