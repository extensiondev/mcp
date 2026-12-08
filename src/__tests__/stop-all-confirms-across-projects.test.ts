// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, afterAll } from "vitest";

import * as stop from "../tools/stop";
import { credentialsPath } from "../lib/credentials";
import { guidedProfileDir, type GuidedBrowser } from "../lib/guided-browser";
import { guidedWindowEnded } from "../lib/guided-window-end";
import { startedWindowRecord, writeWindowRecord, type GuidedWindowRecord } from "../lib/guided-windows";
import {
  listSessions,
  registerSession,
  removeSession,
  removeSessionMarker,
  sessionMarkerPath,
} from "../lib/process-manager";

import type { ProcessInfo } from "../lib/types";

const previousSessionDir = process.env.EXTENSION_MCP_SESSION_DIR;
const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-stop-confirm-"));
process.env.EXTENSION_MCP_SESSION_DIR = sessionDir;

afterAll(() => {
  if (previousSessionDir === undefined) {
    delete process.env.EXTENSION_MCP_SESSION_DIR;
  } else {
    process.env.EXTENSION_MCP_SESSION_DIR = previousSessionDir;
  }

  fs.rmSync(sessionDir, { recursive: true, force: true });
});

const tmpDirs: string[] = [];
const victims = new Map<number, ChildProcess>();

function tmpProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-stop-confirm-project-"));
  tmpDirs.push(dir);

  return dir;
}

function victim(pid: number): ChildProcess {
  const child = victims.get(pid);
  if (!child) throw new Error(`pid ${pid} was not spawned by this file`);

  return child;
}

function isAlive(pid: number): boolean {
  const child = victim(pid);

  return child.exitCode === null && child.signalCode === null;
}

async function gone(pid: number, budgetMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + budgetMs;

  while (isAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return !isAlive(pid);
}

function register(projectPath: string, browser: string, command: ProcessInfo["command"] = "dev"): number {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  child.unref();
  const pid = child.pid!;
  victims.set(pid, child);
  registerSession({ pid, browser, projectPath, command });

  return pid;
}

afterEach(() => {
  for (const s of listSessions()) {
    removeSession(s.projectPath, s.browser);
    removeSessionMarker(s.projectPath, s.browser);
  }

  for (const child of victims.values()) {
    try {
      child.kill("SIGKILL");
    } catch {
    }
  }

  victims.clear();

  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const stoppedPids = (result: any): number[] => result.value.stopped.map((o: { pid: number }) => o.pid);

describe("extension_stop all: true asks before it crosses projects", () => {
  it("answers confirm-required with both projects and stops nothing when the sessions span two projects", async () => {
    const leon = tmpProject();
    const rebeccat = tmpProject();
    const firefox = register(leon, "firefox");
    const chrome = register(rebeccat, "chrome", "start");

    const result = JSON.parse(await stop.handler({ all: true }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("confirm-required");
    expect(result.error.code).toBe("E_BAD_REQUEST");
    expect(result.error.message).toBe("Nothing was stopped: all: true would end 2 sessions across 2 projects, which takes confirm: true.");
    expect(result.error.hint).toBe(result.hint);
    expect(result.value.wouldStop).toEqual([
      { projectPath: leon, sessions: [{ browser: "firefox", pid: firefox, mode: "dev" }] },
      { projectPath: rebeccat, sessions: [{ browser: "chrome", pid: chrome, mode: "start" }] },
    ]);

    expect(result.value.foreign).toEqual([]);
    expect(result.value.sayToPerson).toBe(
      `This would stop 2 sessions across 2 projects: ${leon}: firefox pid ${firefox} (dev); ${rebeccat}: chrome pid ${chrome} (start). Say stop again with confirm: true to end them all, or name projectPath to stop one project.`,
    );

    expect(result.value.trackUrl).toMatch(/^https?:\/\//);
    expect(result.hint).toContain("Nothing was stopped");
    expect(isAlive(firefox)).toBe(true);
    expect(isAlive(chrome)).toBe(true);
    expect(listSessions()).toHaveLength(2);
  });

  it("ends them all and answers stopped-all when the same call carries confirm: true", async () => {
    const leon = tmpProject();
    const rebeccat = tmpProject();
    const firefox = register(leon, "firefox");
    const chrome = register(rebeccat, "chrome");

    const result = JSON.parse(await stop.handler({ all: true, confirm: true }));

    expect(result.status).toBe("stopped-all");
    expect(result.ok).toBe(true);
    expect(stoppedPids(result).sort()).toEqual([firefox, chrome].sort());
    expect(result.value.trackUrl).toMatch(/^https?:\/\//);
    expect(await gone(firefox)).toBe(true);
    expect(await gone(chrome)).toBe(true);
    expect(listSessions()).toHaveLength(0);
  }, 20_000);

  it("stops one project's sessions with no confirmation when projectPath scopes it", async () => {
    const leon = tmpProject();
    const rebeccat = tmpProject();
    const leonFirefox = register(leon, "firefox");
    const leonChrome = register(leon, "chrome");
    const rebeccatChrome = register(rebeccat, "chrome");

    const result = JSON.parse(await stop.handler({ all: true, projectPath: leon }));

    expect(result.status).toBe("stopped-all");
    expect(result.ok).toBe(true);
    expect(stoppedPids(result).sort()).toEqual([leonFirefox, leonChrome].sort());
    expect(await gone(leonFirefox)).toBe(true);
    expect(await gone(leonChrome)).toBe(true);
    expect(isAlive(rebeccatChrome)).toBe(true);
    expect(listSessions().map((s) => s.pid)).toEqual([rebeccatChrome]);
  }, 20_000);

  it("needs no confirmation when every session belongs to one project", async () => {
    const leon = tmpProject();
    const firefox = register(leon, "firefox");
    const chrome = register(leon, "chrome");

    const result = JSON.parse(await stop.handler({ all: true }));

    expect(result.status).toBe("stopped-all");
    expect(result.ok).toBe(true);
    expect(stoppedPids(result).sort()).toEqual([firefox, chrome].sort());
    expect(await gone(firefox)).toBe(true);
    expect(await gone(chrome)).toBe(true);
  }, 20_000);

  it.each([
    ["has exited", { serverPid: 999_999 }, {}],
    ["is not on record", { serverPid: undefined }, {}],
    ["had this server's pid before a restart", { serverPid: process.pid }, {}],
    ["still runs and includeOtherServers is passed", { serverPid: process.ppid, serverStartedAt: undefined, serverStartTicks: undefined }, { includeOtherServers: true }],
  ])("1598: stops nothing in one project until confirm: true when the server that started the session %s", async (_owner, owner, args) => {
    const other = tmpProject();
    const pid = register(other, "chrome");
    const marker = sessionMarkerPath(other, "chrome");
    fs.writeFileSync(marker, JSON.stringify({ ...JSON.parse(fs.readFileSync(marker, "utf8")), ...owner }));
    removeSession(other, "chrome");

    const asked = JSON.parse(await stop.handler({ all: true, ...args }));
    const group = [{ projectPath: other, sessions: [{ browser: "chrome", pid, mode: "dev" }] }];

    expect(asked.status).toBe("confirm-required");
    expect(asked.value.wouldStop).toEqual(group);
    expect(asked.value.notStartedHere).toEqual(group);
    expect(isAlive(pid)).toBe(true);
    expect(fs.existsSync(marker)).toBe(true);

    const confirmed = JSON.parse(await stop.handler({ all: true, confirm: true, ...args }));

    expect(confirmed.status).toBe("stopped-all");
    expect(stoppedPids(confirmed)).toEqual([pid]);
    expect(await gone(pid)).toBe(true);
  }, 20_000);

  describe("1599: guided store windows follow the rules of sessions", () => {
    function guidedWindow(browser: GuidedBrowser, projectPath?: string, owner: GuidedWindowRecord = {}): number {
      const profile = guidedProfileDir(path.dirname(credentialsPath()), browser);
      fs.mkdirSync(profile, { recursive: true });
      tmpDirs.push(path.dirname(profile));
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", "preview", "--profile", profile], { detached: true, stdio: "ignore" });
      const pid = child.pid!;
      victims.set(pid, child);
      writeWindowRecord(profile, { ...startedWindowRecord({ pid, browser, projectPath }), ...owner });

      return pid;
    }

    it("closes the one this server started, forgets its record, and lists it when there is no session to stop", async () => {
      const pid = guidedWindow("chrome");
      const ended: string[] = [];
      const heard = (profile: string) => void ended.push(profile);
      guidedWindowEnded.add(heard);

      const bare = JSON.parse(await stop.handler({}));

      expect(bare.value.guidedWindows).toMatchObject([{ browser: "chrome", pid }]);
      expect(isAlive(pid)).toBe(true);

      const result = JSON.parse(await stop.handler({ all: true }));
      guidedWindowEnded.delete(heard);

      expect(result).toMatchObject({ ok: true, status: "stopped-all", value: { stopped: [], guidedWindows: [{ browser: "chrome", pid, stopped: true }] } });
      expect(await gone(pid)).toBe(true);
      expect(ended).toEqual([result.value.guidedWindows[0].profile]);
      expect(JSON.parse(await stop.handler({ all: true })).status).toBe("nothing-to-stop");
    }, 20_000);

    it("leaves one another running server started, and asks for confirm before closing one this server did not start", async () => {
      const other = guidedWindow("chrome", undefined, { serverPid: process.ppid, serverStartedAt: undefined, serverStartTicks: undefined });
      const skipped = JSON.parse(await stop.handler({ all: true, confirm: true }));

      expect(skipped.status).toBe("nothing-to-stop");
      expect(skipped.warnings.join(" ")).toContain(`guided chrome window pid ${other}`);

      const orphan = guidedWindow("edge", undefined, { serverPid: 999_999 });
      const asked = JSON.parse(await stop.handler({ all: true }));

      expect(asked.status).toBe("confirm-required");
      expect(asked.value.guidedWindows).toMatchObject([{ browser: "edge", pid: orphan, startedHere: false }]);
      expect(isAlive(orphan)).toBe(true);

      await stop.handler({ all: true, confirm: true });

      expect(await gone(orphan)).toBe(true);
      expect(isAlive(other)).toBe(true);
    }, 20_000);

    it("closes only the named project's window under projectPath, and asks before crossing projects", async () => {
      const leon = tmpProject();
      const rebeccat = tmpProject();
      const leonWindow = guidedWindow("chrome", leon);
      const rebeccatWindow = guidedWindow("edge", rebeccat);

      expect(JSON.parse(await stop.handler({ all: true })).status).toBe("confirm-required");
      expect(isAlive(leonWindow)).toBe(true);

      await stop.handler({ all: true, projectPath: leon });

      expect(await gone(leonWindow)).toBe(true);
      expect(isAlive(rebeccatWindow)).toBe(true);
    }, 20_000);
  });

  it("1598: leaves a session another running server started over this server's ended one", async () => {
    const leon = tmpProject();
    const ended = register(leon, "chrome");
    const marker = sessionMarkerPath(leon, "chrome");
    const record = JSON.parse(fs.readFileSync(marker, "utf8"));
    victim(ended).kill("SIGKILL");
    expect(await gone(ended)).toBe(true);
    fs.writeFileSync(marker, JSON.stringify({ ...record, pid: 999_999, serverPid: process.ppid, serverStartedAt: undefined, serverStartTicks: undefined }));

    const result = JSON.parse(await stop.handler({ all: true, confirm: true }));

    expect(result.value.stopped).toEqual([]);
    expect(result.value.skippedForeign).toEqual([{ projectPath: leon, browser: "chrome", serverPid: process.ppid }]);
    expect(fs.existsSync(marker)).toBe(true);
    fs.rmSync(marker, { force: true });
  });

  it("1794: reaps records whose process is gone or recycled instead of asking confirm for them", async () => {
    const leon = tmpProject();
    const others = [tmpProject(), tmpProject(), tmpProject()];
    const live = register(leon, "chrome");
    const deadPids: number[] = [];

    for (let i = 0; i < 2; i += 1) {
      const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
      await new Promise((resolve) => child.once("exit", resolve));
      deadPids.push(child.pid!);
    }

    const recycled = register(others[2], "edge");
    removeSession(others[2], "edge");
    const markers = [
      { pid: deadPids[0], browser: "edge", projectPath: others[0], processStartedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
      { pid: deadPids[1], browser: "firefox", projectPath: others[1] },
      { pid: recycled, browser: "edge", projectPath: others[2], processStartedAt: "2020-01-01T00:00:00.000Z" },
    ];

    for (const m of markers) fs.writeFileSync(sessionMarkerPath(m.projectPath, m.browser), JSON.stringify({ ...m, command: "start", serverPid: 999_999 }));

    const result = JSON.parse(await stop.handler({ all: true }));

    expect(result.status).toBe("stopped-all");
    expect(stoppedPids(result)).toEqual([live]);
    expect(result.value.reaped).toHaveLength(3);
    expect(result.value.reaped).toEqual(expect.arrayContaining([
      { projectPath: others[0], browser: "edge", pid: deadPids[0], age: "3h" },
      { projectPath: others[1], browser: "firefox", pid: deadPids[1], age: null },
      expect.objectContaining({ projectPath: others[2], browser: "edge", pid: recycled }),
    ]));

    expect(result.warnings.join(" ")).toContain(`pid ${deadPids[0]}, recorded 3h ago`);
    for (const m of markers) expect(fs.existsSync(sessionMarkerPath(m.projectPath, m.browser))).toBe(false);
    expect(await gone(live)).toBe(true);
    expect(isAlive(recycled)).toBe(true);
  }, 20_000);

  it("never lists a session another running server owns under wouldStop", async () => {
    const leon = tmpProject();
    const rebeccat = tmpProject();
    const other = tmpProject();
    register(leon, "firefox");
    register(rebeccat, "chrome");
    const foreignMarker = path.join(sessionDir, "foreign.json");
    fs.writeFileSync(
      foreignMarker,
      JSON.stringify({ pid: 999_999, browser: "safari", projectPath: other, command: "dev", serverPid: process.ppid, registeredAt: new Date().toISOString() }),
    );

    try {
      const result = JSON.parse(await stop.handler({ all: true }));

      expect(result.status).toBe("confirm-required");
      expect(result.value.wouldStop.map((g: { projectPath: string }) => g.projectPath)).toEqual([leon, rebeccat]);
      expect(result.value.foreign).toEqual([{ projectPath: other, browser: "safari", serverPid: process.ppid }]);
      expect(result.value.sayToPerson).not.toContain(other);
    } finally {
      fs.rmSync(foreignMarker, { force: true });
    }
  });
});
