// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { credentialsPath } from "./credentials";
import { killWindowsTree } from "./exec";
import { GUIDED_BROWSERS, guidedProfileDir, type GuidedBrowser } from "./guided-browser";
import { endGuidedWindow, guidedWindowEnded, leadsGuidedWindow, runningOwner } from "./guided-window-end";
import { knownRunningAt, pidState, processStart, serverStart, startRecord } from "./process-identity";

export interface GuidedWindowRecord {
  pid?: number;
  browser?: string;
  projectPath?: string;
  startedAt?: string;
  serverPid?: number;
  serverStartedAt?: string;
  serverStartTicks?: number;
  bootId?: string;
}

export interface GuidedWindow {
  browser: GuidedBrowser;
  pid: number;
  profile: string;
  projectPath: string | null;
}

export interface GuidedWindowRead extends GuidedWindow {
  startedHere: boolean;
  otherServerPid: number | null;
}

export interface GuidedWindowOutcome extends GuidedWindow {
  stopped: boolean;
  detail: string;
}

function recordFile(profileDir: string): string {
  return path.join(path.dirname(profileDir), "running.json");
}

export function readWindowRecord(profileDir: string): GuidedWindowRecord {
  try {
    const read: unknown = JSON.parse(fs.readFileSync(recordFile(profileDir), "utf8"));

    return read && typeof read === "object" ? (read as GuidedWindowRecord) : {};
  } catch {
    return {};
  }
}

export function writeWindowRecord(profileDir: string, record: GuidedWindowRecord): void {
  const file = recordFile(profileDir);

  fs.writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

export function startedWindowRecord(window: { pid: number; browser: string; projectPath?: string }): GuidedWindowRecord {
  const server = processStart(process.pid);
  const startedAt = processStart(window.pid).startedAt;

  return {
    ...window,
    ...(startedAt ? { startedAt } : {}),
    serverPid: process.pid,
    ...(server.startedAt ? { serverStartedAt: server.startedAt } : {}),
    ...(server.startTicks !== undefined ? { serverStartTicks: server.startTicks } : {}),
    ...(server.bootId ? { bootId: server.bootId } : {}),
  };
}

export function shareWindowRecord(profileDir: string, projectPath: string | undefined): void {
  const { projectPath: held, ...shared } = readWindowRecord(profileDir);

  if (held && held !== projectPath) writeWindowRecord(profileDir, shared);
}

function openWindowPid(profileDir: string, record: GuidedWindowRecord): number | null {
  const pid = record.pid ?? 0;

  if (process.platform === "win32") return pid > 1 && record.startedAt && pidState(pid, startRecord(record.startedAt)) === "alive" ? pid : null;

  return leadsGuidedWindow(profileDir, pid) ? pid : runningOwner(profileDir, null);
}

/* @invariant A GUIDED WINDOW IS OWNED THE WAY A SESSION IS (MCP ledger 1599).
 * The record beside the profile names the server that started the window,
 * by PID and start time, and the project folder it was opened for. A window
 * handed a page for another folder belongs to no single one. A window whose
 * record does not name the process that holds the profile, or names no
 * server, was not started here.
 */
export function readGuidedWindows(stateDir: string = path.dirname(credentialsPath())): GuidedWindowRead[] {
  return GUIDED_BROWSERS.flatMap((browser) => {
    const profile = guidedProfileDir(stateDir, browser);
    if (!fs.existsSync(recordFile(profile))) return [];

    const record = readWindowRecord(profile);
    const pid = openWindowPid(profile, record);
    if (pid === null) return [];

    const recorded = pid === record.pid;
    const serverPid = recorded && typeof record.serverPid === "number" ? record.serverPid : null;
    const serverAlive = serverPid !== null && pidState(serverPid, serverStart(record)) === "alive";

    return [{
      browser,
      pid,
      profile,
      projectPath: recorded ? (record.projectPath ?? null) : null,
      startedHere: serverAlive && serverPid === process.pid && Boolean(record.serverStartedAt),
      otherServerPid: serverAlive && serverPid !== process.pid ? serverPid : null,
    }];
  });
}

async function endedOnWindows(pid: number): Promise<boolean> {
  const startedAt = knownRunningAt(processStart(pid), Date.now());

  killWindowsTree(pid);
  await new Promise((resolve) => setTimeout(resolve, 250));

  return pidState(pid, startedAt) === "dead";
}

export async function stopGuidedWindow(window: GuidedWindowRead): Promise<GuidedWindowOutcome> {
  const { browser, pid, profile, projectPath } = window;
  const stopped = process.platform === "win32" ? await endedOnWindows(pid) : await endGuidedWindow(profile, pid);

  if (stopped) {
    fs.rmSync(recordFile(profile), { force: true });
    for (const ended of guidedWindowEnded) ended(profile);
  }

  return {
    browser,
    pid,
    profile,
    projectPath,
    stopped,
    detail: stopped
      ? `Closed the guided ${browser} window (pid ${pid}); its profile is kept.`
      : `The guided ${browser} window (pid ${pid}) could not be closed from here; ask the person to close it.`,
  };
}

export function describeGuidedWindows(windows: GuidedWindow[]): string {
  return windows.map((window) => `guided ${window.browser} window pid ${window.pid}${window.projectPath ? ` for ${window.projectPath}` : ""}`).join("; ");
}
