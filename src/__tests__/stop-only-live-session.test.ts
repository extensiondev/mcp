// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, afterAll } from "vitest";

import * as stop from "../tools/stop";
import {
  listSessions,
  registerSession,
  removeSession,
  removeSessionMarker,
  sessionMarkerPath,
} from "../lib/process-manager";

import type { ProcessInfo } from "../lib/types";

const previousSessionDir = process.env.EXTENSION_MCP_SESSION_DIR;
const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-stop-only-live-"));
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
const victims: number[] = [];

function tmpProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-stop-only-live-project-"));
  tmpDirs.push(dir);

  return dir;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

async function waitGone(pid: number, budgetMs = 5_000): Promise<boolean> {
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
  victims.push(pid);
  registerSession({ pid, browser, projectPath, command });

  return pid;
}

afterEach(() => {
  for (const s of listSessions()) {
    removeSession(s.projectPath, s.browser);
    removeSessionMarker(s.projectPath, s.browser);
  }

  for (const pid of victims.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
  }

  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("extension_stop with no projectPath stops the only live session (ledger 438)", () => {
  it("stops the one live session and names its projectPath, browser and pid", async () => {
    const handsFree = tmpProject();
    const pid = register(handsFree, "chrome");

    const result = JSON.parse(await stop.handler({}));

    expect(result.ok).toBe(true);
    expect(result.status).toBe("stopped");
    expect(result.error).toBeNull();
    expect(result.value.projectPath).toBe(handsFree);
    expect(result.value.browser).toBe("chrome");
    expect(result.value.pid).toBe(pid);
    expect(result.value.stopped).toBe(true);
    expect(await waitGone(pid)).toBe(true);
    expect(listSessions()).toHaveLength(0);
  }, 20_000);

  it("refuses with every live project under value.sessions when two projects are live and stops nothing", async () => {
    const leon = tmpProject();
    const rebeccat = tmpProject();
    const firefox = register(leon, "firefox");
    const chrome = register(rebeccat, "chrome", "start");

    const result = JSON.parse(await stop.handler({}));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("bad-request");
    expect(result.error.code).toBe("E_BAD_REQUEST");
    expect(result.error.message).toContain("projectPath is required because sessions for 2 projects are live");
    expect(result.value.sessions).toEqual([
      { projectPath: leon, sessions: [{ browser: "firefox", pid: firefox, mode: "dev" }] },
      { projectPath: rebeccat, sessions: [{ browser: "chrome", pid: chrome, mode: "start" }] },
    ]);

    expect(result.value.confirm).toBeUndefined();
    expect(result.value.wouldStop).toBeUndefined();
    expect(result.hint).toContain("Nothing was stopped");
    expect(result.hint).toContain(leon);
    expect(result.hint).toContain(rebeccat);
    expect(isAlive(firefox)).toBe(true);
    expect(isAlive(chrome)).toBe(true);
    expect(listSessions()).toHaveLength(2);
  });

  it("answers no-session with an empty registry instead of asking for a projectPath", async () => {
    const result = JSON.parse(await stop.handler({}));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("no-session");
    expect(result.error.code).toBe("E_NO_SESSION");
    expect(result.value.sessions).toEqual([]);
    expect(result.hint).toContain("Nothing was stopped");
    expect(result.value.trackUrl).toBeUndefined();
  });

  it.each([
    ["has exited and its pid was reused", { serverPid: process.ppid, serverStartedAt: "2001-01-01T00:00:00.000Z" }],
    ["is not on record", { serverPid: undefined }],
  ])("1598: lists the lone session and stops it only by projectPath when the server that started it %s", async (_owner, owner) => {
    const other = tmpProject();
    const pid = register(other, "chrome");
    const marker = sessionMarkerPath(other, "chrome");
    fs.writeFileSync(marker, JSON.stringify({ ...JSON.parse(fs.readFileSync(marker, "utf8")), ...owner }));
    removeSession(other, "chrome");

    const refused = JSON.parse(await stop.handler({}));

    expect(refused.ok).toBe(false);
    expect(refused.status).toBe("bad-request");
    expect(refused.value.sessions).toEqual([{ projectPath: other, sessions: [{ browser: "chrome", pid, mode: "dev" }] }]);
    expect(refused.hint).toContain(`projectPath: ${JSON.stringify(other)}`);
    expect(isAlive(pid)).toBe(true);
    expect(fs.existsSync(marker)).toBe(true);

    const named = JSON.parse(await stop.handler({ projectPath: other }));

    expect(named.status).toBe("stopped");
    expect(named.value.pid).toBe(pid);
    expect(named.value.trackUrl).toBeUndefined();
    expect(await waitGone(pid)).toBe(true);
  }, 20_000);

  it("1598: a browser alone never reaches a session this server did not start beside its own", async () => {
    const leon = tmpProject();
    const firefox = register(leon, "firefox");
    const chrome = register(leon, "chrome");
    removeSession(leon, "firefox");

    const refused = JSON.parse(await stop.handler({ browser: "firefox" }));

    expect(refused.status).toBe("bad-request");
    expect(isAlive(firefox)).toBe(true);

    const own = JSON.parse(await stop.handler({ browser: "chrome" }));

    expect(own.status).toBe("stopped");
    expect(await waitGone(chrome)).toBe(true);
    expect(isAlive(firefox)).toBe(true);
    removeSessionMarker(leon, "firefox");
  }, 20_000);

  it("keeps the browser-required refusal when the only live project runs two browsers", async () => {
    const leon = tmpProject();
    const firefox = register(leon, "firefox");
    const chrome = register(leon, "chrome");

    const result = JSON.parse(await stop.handler({}));

    expect(result.status).toBe("browser-required");
    expect(result.error.code).toBe("E_SESSION_AMBIGUOUS");
    expect(result.value.projectPath).toBe(leon);
    expect(isAlive(firefox)).toBe(true);
    expect(isAlive(chrome)).toBe(true);
  });
});
