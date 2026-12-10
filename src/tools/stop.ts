// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { PROJECT_PATH } from "../lib/common-schema";
import {
  describeForeignPid,
  describeRecycledPid,
  knownRunningAt,
  linuxBootId,
  namedLikeSessionProcess,
  pidState,
  processStartTicks,
  processStartTimes,
  processStartedAt,
  readWindowsProcessTable,
  serverStart,
  sessionStart,
  startRecord,
  startedAsRecorded,
  type PidState,
  type ProcessStart,
  type WindowsProcessRow,
} from "../lib/process-identity";
import {
  findSessionInfo,
  readSessionMarkers,
  listSessions,
  removeSession,
  removeSessionMarker,
} from "../lib/process-manager";
import {
  ambiguousSessionRefusal,
  resolveSessionBrowser,
} from "../lib/session-browser";
import { browserProfileRootDir, readyContractPath } from "../lib/session-paths";
import { removeCarrier } from "../lib/carrier";
import { contractPid, contractPidStart } from "../lib/contract-pids";
import { contractBrowserPid, describeEnded, endedProcesses, readReadyContract } from "../lib/stop-ended";
import { sweepCarriers, type CarrierSweepEntry } from "../lib/carrier-exit";
import { readRememberedCarriers } from "../lib/carrier-registry";
import { envelope, okOrRefusal, type EnvelopeError } from "../lib/envelope";
import { dropNetworkStubs } from "../lib/network-stubs";
import { describeGroups, groupByProject, onlyLiveSession, startedByThisServer } from "../lib/only-live-session";
import { killWindowsTree } from "../lib/exec";
import { describeGuidedWindows, readGuidedWindows, stopGuidedWindow, type GuidedWindowOutcome, type GuidedWindowRead } from "../lib/guided-windows";
import { trackUrl } from "../lib/track-url";
import { ruleDuration } from "../lib/time-rule";
import { outcomeClock } from "../lib/outcome-clock";

import type { SessionGroup } from "../lib/only-live-session";
import type { ProcessInfo, ReadyContract } from "../lib/types";

export const schema = {
  name: "extension_stop",
  description:
    "Stop a dev or start session and its browser. Answers the server and browser pid it ended. extension_dev and extension_start launch sessions, extension_reload reloads one, extension_open and extension_wait need one live.",
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: {
        ...PROJECT_PATH,
        description:
          "Project root; optional with one live project started here.",
      },
      browser: {
        type: "string",
        description:
          "Session browser; default the only live one.",
      },
      all: {
        type: "boolean",
        default: false,
        description:
          "Stop every session; across projects needs confirm.",
      },
      confirm: {
        type: "boolean",
        default: false,
        description:
          "With all: confirm the listed stop.",
      },
      includeOtherServers: {
        type: "boolean",
        default: false,
        description:
          "With all: include other servers' sessions.",
      },
    },
    required: [],
  },
};

interface StopOutcome {
  projectPath: string;
  browser: string;
  pid: number | null;
  serverGone: boolean | null;
  browserPid: number | null;
  browserGone: boolean | null;
  stopped: boolean;
  reaped: number[];
  reapUnconfirmed?: number[];
  detail: string;
  carrierRemoved?: string;
  carrierNote?: string;
  staleRecord?: boolean;
  survivorsUnverified?: boolean;
  pidIsStranger?: boolean;
}

function cleanCarrier(projectPath: string): { carrierRemoved?: string; carrierNote?: string } {
  const removal = removeCarrier(projectPath);
  if (removal.removed) return { carrierRemoved: removal.path };

  return removal.note && /Could not remove/i.test(removal.note)
    ? { carrierNote: `${removal.note} The carrier is still at ${removal.path}; the engine loads ./extensions, so remove it by hand before the next run.` }
    : {};
}

function pgrepPids(
  pattern: string,
  windowsTable?: () => WindowsProcessRow[] | null,
): number[] | null {
  if (process.platform === "win32") {
    const table = windowsTable ? windowsTable() : readWindowsProcessTable();
    if (!table) return null;

    const matcher = new RegExp(pattern, "i");

    return table
      .filter((row) => row.pid !== process.pid && matcher.test(row.commandLine))
      .map((row) => row.pid);
  }

  try {
    const out = execFileSync("pgrep", ["-f", pattern], { encoding: "utf8" });

    return out
      .split("\n")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
  } catch (err) {
    const status = (err as { status?: unknown })?.status;
    if (status === 1) return [];

    return process.platform === "linux" ? procCommandLinePids(pattern) : null;
  }
}

function procCommandLinePids(pattern: string): number[] | null {
  let entries: string[];

  try {
    entries = fs.readdirSync("/proc");
  } catch {
    return null;
  }

  const matcher = new RegExp(pattern);
  const pids: number[] = [];

  for (const entry of entries) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;

    try {
      if (matcher.test(fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" "))) pids.push(pid);
    } catch {
    }
  }

  return pids;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PATH_OPENS = "(^|[ =\"'])";
const PATH_CLOSES = "([\"'^ ]|$)";

/* @invariant AN ARGUMENT MAY ARRIVE QUOTED, AND ON WINDOWS IT ALWAYS DOES.
 * cross-spawn quotes every argument there, so the engine's own process reads
 * `...extension.cjs" "dev" "C:\proj" "--browser" "chrome"` in
 * Win32_Process.CommandLine, and the cmd.exe that wraps a .cmd shim carries
 * the same quotes behind one or three carets (`^"dev^"`, `^^^"dev^^^"`). A
 * matcher that wanted the verb, the folder and the browser bare recognized
 * no session on Windows (ledger 1022 e), so each one allows quotes and
 * carets around an argument. A folder whose name holds a character cmd.exe
 * escapes (a space, a parenthesis) is still not matched in the caret form.
 */
const ARGUMENT_QUOTES = "[\"'^]*";
const PATH_CLOSES_OR_DESCENDS = "([/\\\\\"' ]|$)";
const OPTIONAL_TRAILING_SEPARATOR = "[/\\\\]?";

export function cliCommandLinePattern(folder: string): string {
  return `extension[^ ]* ${ARGUMENT_QUOTES}(dev|start|preview)${ARGUMENT_QUOTES} ${ARGUMENT_QUOTES}${escapeRegex(folder)}${OPTIONAL_TRAILING_SEPARATOR}${PATH_CLOSES}`;
}

function projectPathForms(projectPath: string): string[] {
  const forms = new Set([projectPath, path.resolve(projectPath)]);

  try {
    forms.add(fs.realpathSync(projectPath));
  } catch {
  }

  return [...forms];
}

export interface ContractProcessHints {
  profilePath?: string;
  pids: number[];
  startedAt?: Record<number, string>;
  startTicks?: Record<number, number>;
  bootId?: string;
  startedByMs?: number;
}

export function contractProcessHints(
  projectPath: string,
  browser: string,
): ContractProcessHints {
  const contract = readReadyContract(projectPath, browser);
  if (!contract) return { pids: [] };

  const pids = [contract.browserPid, contract.launcherPid].filter(
    (pid): pid is number =>
      typeof pid === "number" && Number.isInteger(pid) && pid > 0,
  );
  const startedAt: Record<number, string> = {};
  const startTicks: Record<number, number> = {};
  let bootId: string | undefined;

  for (const role of ["browser", "launcher"] as const) {
    const stamp = contractPidStart(projectPath, browser, contract, role);
    const pid = role === "browser" ? contract.browserPid : contract.launcherPid;
    if (!stamp?.startedAt || typeof pid !== "number") continue;

    startedAt[pid] = stamp.startedAt;
    if (stamp.startTicks !== undefined) startTicks[pid] = stamp.startTicks;

    bootId ??= stamp.bootId;
  }

  return {
    ...(typeof contract.profilePath === "string" && contract.profilePath.trim()
      ? { profilePath: contract.profilePath }
      : {}),
    pids,
    ...(Object.keys(startedAt).length > 0 ? { startedAt } : {}),
    ...(Object.keys(startTicks).length > 0 ? { startTicks } : {}),
    ...(bootId !== undefined ? { bootId } : {}),
  };
}

function hintedStart(hints: ContractProcessHints, pid: number): ProcessStart {
  const start = startRecord(hints.startedAt?.[pid], hints.startTicks?.[pid], hints.bootId);

  return hints.startedByMs !== undefined && hints.pids.includes(pid) ? knownRunningAt(start, hints.startedByMs) : start;
}

function commandLineOf(
  pid: number,
  windowsTable: () => WindowsProcessRow[] | null,
): string | null {
  if (process.platform === "win32") {
    return windowsTable()?.find((row) => row.pid === pid)?.commandLine ?? null;
  }

  try {
    return execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
  }

  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim() || null;
  } catch {
    return null;
  }
}

const ENGINE_DEFAULT_BROWSER = "chrome";

const BROWSER_FLAG = new RegExp(`--browser${ARGUMENT_QUOTES}[= ]${ARGUMENT_QUOTES}([^\\s"'^]+)`);

export function namesAnotherBrowser(commandLine: string | null, browser: string): boolean {
  if (commandLine === null) return false;

  const named = commandLine.match(BROWSER_FLAG);

  return (named ? named[1] : ENGINE_DEFAULT_BROWSER) !== browser;
}

function sessionProcessPids(
  projectPath: string,
  browser: string,
  hints: ContractProcessHints = { pids: [] },
): { pids: number[]; verified: boolean } {
  const pids = new Set<number>();
  let verified = true;
  let table: WindowsProcessRow[] | null | undefined;

  const windowsTable = (): WindowsProcessRow[] | null => {
    if (table === undefined) table = readWindowsProcessTable();

    return table;
  };

  const found = (pattern: string): number[] => {
    const hits = pgrepPids(pattern, windowsTable);

    if (hits === null) {
      verified = false;

      return [];
    }

    return hits;
  };

  if (hints.profilePath) {
    for (const pid of found(`${PATH_OPENS}${escapeRegex(hints.profilePath)}${PATH_CLOSES_OR_DESCENDS}`)) pids.add(pid);
  }

  for (const pid of hints.pids) {
    if (pid !== process.pid && pidState(pid, hintedStart(hints, pid)) !== "dead") pids.add(pid);
  }

  for (const form of projectPathForms(projectPath)) {
    const cliCommandLine = cliCommandLinePattern(form);
    const browserArgvNamingTheManagedProfile = `${PATH_OPENS}${escapeRegex(browserProfileRootDir(form, browser))}${escapeRegex(path.sep)}`;

    for (const pid of found(cliCommandLine)) {
      if (!namesAnotherBrowser(commandLineOf(pid, windowsTable), browser)) pids.add(pid);
    }

    for (const pid of found(browserArgvNamingTheManagedProfile)) pids.add(pid);
  }

  return {
    pids: [...pids].filter(
      (pid) => startedAsRecorded(pid, hintedStart(hints, pid)) || namedLikeSessionProcess(pid),
    ),
    verified,
  };
}

/* @invariant THE RECORDS OF A SESSION LEAVE ONLY WITH THE SESSION. A recorded
 * PID that reads as a stranger's is never signalled, but that reading is not
 * proof the session is gone: on 2026-11-18 (ledger 943) a session started
 * through npm exec read as foreign by its title, extension_stop removed its
 * records, answered E_NO_SESSION and left the dev server and the browser up
 * with nothing on record to stop them by. Two rules follow. A PID with no
 * start time to compare whose own command line names this project's session
 * (the engine's dev, start or preview on this folder for this browser, or
 * the managed profile) is the session's and is ended. And when the PID is a
 * stranger's, the session's browser processes are still ended, and the
 * records are removed only when the recorded browser is gone, no survivor
 * is found and the search for survivors could run; otherwise the records
 * stay and the answer is E_STOP_INCOMPLETE, saying they were kept.
 */
const ENGINE_VERB_BEFORE_A_PATH = new RegExp(`extension[^ ]* ${ARGUMENT_QUOTES}(?:dev|start|preview)${ARGUMENT_QUOTES} ${ARGUMENT_QUOTES}$`);

export function engineRunsOn(commandLine: string, folder: string, insensitive = process.platform === "win32"): boolean {
  const haystack = insensitive ? commandLine.toLowerCase() : commandLine;
  const needle = insensitive ? folder.toLowerCase() : folder;

  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const after = haystack.charAt(at + needle.length);
    const closed = after === "" || after === '"' || after === "'" || after === "^" || after.trim() === "";

    if (closed && ENGINE_VERB_BEFORE_A_PATH.test(haystack.slice(Math.max(0, at - 96), at))) return true;
  }

  return false;
}

function commandLineNamesSession(
  pid: number,
  projectPath: string,
  browser: string,
  hints: ContractProcessHints,
): boolean {
  let table: WindowsProcessRow[] | null | undefined;
  const commandLine = commandLineOf(pid, () => {
    if (table === undefined) table = readWindowsProcessTable();

    return table;
  });
  if (!commandLine) return false;
  if (hints.profilePath && commandLine.includes(hints.profilePath)) return true;

  return projectPathForms(projectPath).some(
    (form) =>
      commandLine.includes(`${browserProfileRootDir(form, browser)}${path.sep}`) ||
      (engineRunsOn(commandLine, form) && !namesAnotherBrowser(commandLine, browser)),
  );
}

async function reapSessionProcesses(
  projectPath: string,
  browser: string,
  hints: ContractProcessHints = { pids: [] },
): Promise<{ reaped: number[]; unconfirmed: number[] }> {
  const { pids } = sessionProcessPids(projectPath, browser, hints);
  if (pids.length === 0) return { reaped: [], unconfirmed: [] };

  const startedAt = new Map<number, ProcessStart>();

  for (const [pid, stamp] of processStartTimes(pids)) startedAt.set(pid, knownRunningAt(startRecord(stamp, processStartTicks(pid), linuxBootId()), Date.now()));
  for (const pid of Object.keys(hints.startedAt ?? {})) startedAt.set(Number(pid), hintedStart(hints, Number(pid)));

  for (const pid of pids) {
    if (process.platform === "win32") {
      killWindowsTree(pid);
      continue;
    }

    try {
      process.kill(pid, "SIGKILL");
    } catch {
    }
  }

  await sleep(250);
  const reaped: number[] = [];
  const unconfirmed: number[] = [];

  for (const pid of pids) {
    (pidState(pid, startedAt.get(pid)) === "dead" ? reaped : unconfirmed).push(pid);
  }

  return { reaped, unconfirmed };
}

const SURVIVOR_SETTLE_MS = 3_000;
const SURVIVOR_POLL_MS = 250;

async function settledSurvivors(
  projectPath: string,
  browser: string,
  hints: ContractProcessHints,
  browserPid: number | null,
  browserStartedAt: ProcessStart,
): Promise<{ pids: number[]; verified: boolean }> {
  const until = outcomeClock.now() + SURVIVOR_SETTLE_MS;
  const browserUp = (): boolean => browserPid !== null && pidState(browserPid, browserStartedAt) === "alive";
  let read = sessionProcessPids(projectPath, browser, hints);

  while (read.verified && (read.pids.length > 0 || browserUp()) && outcomeClock.now() < until) {
    await outcomeClock.sleep(SURVIVOR_POLL_MS);
    read = sessionProcessPids(projectPath, browser, hints);
  }

  return read;
}

function signal(pid: number, sig: NodeJS.Signals): string | null {
  if (process.platform === "win32") return killWindowsTree(pid);

  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
    }
  }

  return null;
}

function pidFromReadyContract(
  projectPath: string,
  browser: string,
): number | null {
  try {
    const raw = fs.readFileSync(readyContractPath(projectPath, browser), "utf8");
    const contract: ReadyContract = JSON.parse(raw);

    return typeof contract.pid === "number" ? contract.pid : null;
  } catch {
    return null;
  }
}

const CONTRACT_WRITE_TOLERANCE_MS = 2_000;

function startedAfterContract(pid: number, projectPath: string, browser: string): string | null {
  let writtenMs: number;

  try {
    writtenMs = fs.statSync(readyContractPath(projectPath, browser)).mtimeMs;
  } catch {
    return null;
  }

  const current = processStartedAt(pid);
  if (current === null) return null;

  return Date.parse(current) - writtenMs > CONTRACT_WRITE_TOLERANCE_MS ? current : null;
}

/* @invariant A STOP THAT ENDED NOTHING IS A REFUSAL WITH A CODE AND A NEXT
 * STEP. It stays `ok: false` with the status it had ("not-found",
 * "still-alive"): value.stopped is false, the sibling call with no
 * projectPath already answers E_NO_SESSION for the same fact, and a caller
 * that named the wrong folder or browser has to learn the session it meant
 * is still up, which `ok: true` would hide. Before ledger 912 the answer
 * was `ok: false` with `error: null`. No session on record, or a record
 * whose process is already gone, is E_NO_SESSION; a process that was
 * signalled and still reports alive is E_STOP_INCOMPLETE. A PID this server
 * read as a stranger's is never offered for ending: its hint says to leave
 * it alone and names the one call that moves on. And a hint never says a
 * process still reports alive when the only open question is a survivor
 * search that could not run.
 */
function notStoppedRefusal(outcome: StopOutcome): { error: EnvelopeError; hint: string } {
  if (outcome.staleRecord) {
    return {
      error: { code: "E_NO_SESSION", message: outcome.detail },
      hint: "No session was left to stop and its stale records are gone. Start a new one with extension_dev.",
    };
  }

  if (outcome.pid === null && !outcome.reapUnconfirmed?.length) {
    return {
      error: { code: "E_NO_SESSION", message: outcome.detail },
      hint: "Nothing was stopped. If the session runs from another folder or browser, pass that projectPath and browser; all: true covers every session recorded on this machine and asks for confirm: true before ending one this server did not start.",
    };
  }

  if (outcome.pidIsStranger) {
    const leaveAlone = `Pid ${outcome.pid} is not this session's process: leave it running, and never hand it to the person to end.`;

    return {
      error: { code: "E_STOP_INCOMPLETE", message: outcome.detail },
      hint: outcome.survivorsUnverified && outcome.browserGone !== false
        ? `${leaveAlone} The session's records clear on a later extension_stop once that pid has exited or the search for surviving browser processes can run. Until then, call extension_dev with this projectPath and browser: it does not count these records as a live session and starts a fresh one over them.`
        : `${leaveAlone} The session's own browser is what is still up, and its records were kept so it can be stopped: call extension_stop with the same projectPath and browser again.`,
    };
  }

  if (outcome.survivorsUnverified && outcome.serverGone === true) {
    return {
      error: { code: "E_STOP_INCOMPLETE", message: outcome.detail },
      hint: "The session's server is gone and its records were removed; no process is known to be alive. What is missing is the search for surviving browser processes, which could not run, so a browser window may still be open. Ask the person whether the session's browser window is still open and to close it if so.",
    };
  }

  return {
    error: { code: "E_STOP_INCOMPLETE", message: outcome.detail },
    hint: "A process this answer names still reports alive. Call extension_stop with the same projectPath and browser again; if its pid survives, ask the person to end it.",
  };
}

export async function stopOne(
  projectPath: string,
  browser: string,
): Promise<StopOutcome> {
  dropNetworkStubs(projectPath, browser);
  const session = findSessionInfo(projectPath, browser);
  const contract = readReadyContract(projectPath, browser);
  const pid = session?.pid ?? pidFromReadyContract(projectPath, browser);
  const recordedStart =
    (session?.processStartedAt ? sessionStart(session) : null) ??
    (pid !== null && contractPid(contract, "engine") === pid ? contractPidStart(projectPath, browser, contract, "engine") : null);
  const reusedSince = pid !== null && !session && !recordedStart?.startedAt ? startedAfterContract(pid, projectPath, browser) : null;
  const contractHints = contractProcessHints(projectPath, browser);
  const browserPid = contractBrowserPid(projectPath, browser);
  const recordedBrowserStart = contractPidStart(projectPath, browser, contract, "browser");
  const startedByMs = Date.now();
  const hints = { ...contractHints, startedByMs };
  const startedAt = knownRunningAt(recordedStart, startedByMs);
  const browserStartedAt = knownRunningAt(recordedBrowserStart, startedByMs);
  const noBrowser = session?.noBrowser === true;

  if (pid == null) {
    const { reaped, unconfirmed } = await reapSessionProcesses(projectPath, browser, hints);
    removeSessionMarker(projectPath, browser);
    const ended = endedProcesses(null, browserPid, browserStartedAt);
    let detail: string;

    if (unconfirmed.length) {
      detail = `No dev pid on record. Killed orphaned session process(es), found by a command line that names this project's engine or its managed profile, but ${unconfirmed.length} still report alive ${ruleDuration(250, { sentence: true })} later (pids ${unconfirmed.join(", ")})${reaped.length ? `; ${reaped.length} confirmed gone` : ""}.`;
    } else if (reaped.length) {
      detail = `No dev pid on record, but reaped ${reaped.length} orphaned session process(es), found by a command line that names this project's engine or its managed profile, each confirmed gone.`;
    } else {
      detail = "No known session for this project/browser (nothing registered in this server and no ready.json contract found).";
    }

    return {
      projectPath,
      browser,
      pid: null,
      ...ended,
      stopped: reaped.length > 0 && unconfirmed.length === 0 && ended.browserGone !== false,
      reaped,
      ...(unconfirmed.length ? { reapUnconfirmed: unconfirmed } : {}),
      ...cleanCarrier(projectPath),
      detail: `${detail} ${describeEnded(ended, null, noBrowser)}`,
    };
  }

  let detail: string;
  let killFailure: string | null = null;

  const readState = (): PidState => {
    if (reusedSince !== null) return "dead";

    const read = pidState(pid, startedAt);

    return read === "foreign" && commandLineNamesSession(pid, projectPath, browser, hints) ? "alive" : read;
  };

  const state = readState();

  if (state === "foreign") {
    const stranger = describeForeignPid(pid);
    const { reaped } = await reapSessionProcesses(projectPath, browser, hints);
    const { pids: survivors, verified } = sessionProcessPids(projectPath, browser, hints);
    const ended = endedProcesses(null, browserPid, browserStartedAt);
    const provenGone = verified && survivors.length === 0 && ended.browserGone !== false;

    if (provenGone) {
      removeSession(projectPath, browser);
      removeSessionMarker(projectPath, browser);

      try {
        fs.rmSync(readyContractPath(projectPath, browser), { force: true });
      } catch {
      }
    }

    const kept = !verified
      ? "the search for surviving browser processes could not run (the process list could not be read), so survivors were NOT verified"
      : survivors.length
        ? `${survivors.length} browser process(es) still alive after reap (pids ${survivors.join(", ")})`
        : "the browser the launcher recorded is still alive";

    return {
      projectPath,
      browser,
      pid,
      ...ended,
      stopped: provenGone && reaped.length > 0,
      reaped,
      ...(provenGone && reaped.length === 0 ? { staleRecord: true } : {}),
      ...(verified ? {} : { survivorsUnverified: true }),
      ...(provenGone ? {} : { pidIsStranger: true }),
      ...(provenGone ? cleanCarrier(projectPath) : {}),
      detail: provenGone
        ? `Nothing was signalled: ${stranger}. The session that recorded it is already gone; its stale records were removed.${reaped.length ? ` Reaped ${reaped.length} browser process(es).` : ""} ${describeEnded(ended, null, noBrowser)}`
        : `Nothing was signalled: ${stranger}. The session's records were kept, because the session is not proven gone: ${kept}. Pid ${pid} is to be left running. ${describeEnded(ended, null, noBrowser)}`,
    };
  }

  let seenDead = state === "dead";

  if (state === "dead") {
    const recycled =
      reusedSince !== null
        ? `pid ${pid} now belongs to a process started at ${reusedSince}, after the ready contract that names it was last written`
        : describeRecycledPid(pid, startedAt);
    detail = recycled
      ? `Process was already gone: ${recycled}, so nothing was signalled; cleaned up session records.`
      : "Process was already gone; cleaned up session records.";
  } else {
    killFailure = signal(pid, "SIGTERM");
    await sleep(1500);
    let after = readState();

    if (after === "alive") {
      killFailure = signal(pid, "SIGKILL") ?? killFailure;
      await sleep(250);
      after = readState();
    }

    seenDead = after === "dead";

    detail =
      after === "alive"
        ? "Sent SIGTERM and SIGKILL but the process still reports alive; it may be exiting."
        : after === "foreign"
          ? `Sent SIGTERM; ${describeForeignPid(pid)}, so it was not signalled again and is to be left running.`
          : "Terminated.";
  }

  const { reaped } = await reapSessionProcesses(projectPath, browser, hints);

  const { pids: survivors, verified } = await settledSurvivors(projectPath, browser, hints, browserPid, browserStartedAt);
  const settled = seenDead ? "dead" : readState();
  const dead = settled === "dead";
  const strangerNow = settled === "foreign";
  if (!dead && killFailure) detail += ` ${killFailure.replace(/\.$/, "")}.`;

  const ended = endedProcesses(strangerNow ? null : dead, browserPid, browserStartedAt);
  const stopped = dead && verified && survivors.length === 0 && ended.browserGone !== false;

  if (!verified) {
    detail += " Warning: the search for surviving browser processes could not run (the process list could not be read), so survivors were NOT verified; the browser may still be up.";
  } else if (survivors.length) {
    detail += ` Warning: ${survivors.length} browser process(es) still alive after reap (pids ${survivors.join(", ")}).`;
  } else if (reaped.length) {
    detail += ` Reaped ${reaped.length} browser process(es).`;
  }

  detail += ` ${describeEnded(ended, strangerNow ? null : pid, noBrowser)}`;

  if (dead) {
    removeSession(projectPath, browser);
    removeSessionMarker(projectPath, browser);

    try {
      fs.rmSync(readyContractPath(projectPath, browser), { force: true });
    } catch {
    }
  }

  return {
    projectPath,
    browser,
    pid,
    ...ended,
    stopped,
    reaped,
    detail,
    ...(verified ? {} : { survivorsUnverified: true }),
    ...(strangerNow ? { pidIsStranger: true } : {}),
    ...cleanCarrier(projectPath),
  };
}

function listedWindow({ browser, pid, profile, projectPath }: GuidedWindowRead): Pick<GuidedWindowRead, "browser" | "pid" | "profile" | "projectPath"> {
  return { browser, pid, profile, projectPath };
}

function guidedWindowsOf(inScope: (window: GuidedWindowRead) => boolean, includeOtherServers: boolean): { windows: GuidedWindowRead[]; skipped: GuidedWindowRead[] } {
  const open = readGuidedWindows().filter(inScope);
  const skips = (window: GuidedWindowRead): boolean => window.otherServerPid !== null && !includeOtherServers;

  return { windows: open.filter((window) => !skips(window)), skipped: open.filter(skips) };
}

interface ReapedRecord {
  projectPath: string;
  browser: string;
  pid: number;
  age: string | null;
}

function recordAgeMs(s: ProcessInfo): number | null {
  for (const stamp of [s.processStartedAt, (s as ProcessInfo & { registeredAt?: string }).registeredAt]) {
    const at = typeof stamp === "string" ? Date.parse(stamp) : Number.NaN;
    if (Number.isFinite(at)) return Math.max(0, Date.now() - at);
  }

  return null;
}

/* @invariant A SESSION IS LIVE ONLY WHILE ITS PROCESS IS (ledger 1794). A
 * record whose pid is gone, or now belongs to a process started at another
 * time, is removed and listed under reaped, never signaled and never counted
 * toward confirm. A pid that exists with nothing tying it to the session is
 * counted as live and named, and stop never signals it.
 */
function sessionLiveness(s: ProcessInfo): "gone" | "live" | "untied" {
  if (typeof s.pid !== "number") return "live";

  const state = pidState(s.pid, sessionStart(s));
  if (state === "foreign") return "untied";
  if (state === "alive") return "live";

  return typeof s.browserPid !== "number" || pidState(s.browserPid, startRecord(s.browserStartedAt, s.browserStartTicks, s.bootId)) === "dead" ? "gone" : "live";
}

function describeUntied(untied: ProcessInfo[]): string | null {
  if (untied.length === 0) return null;

  return `Counted as live because the pid still exists, though nothing on record ties it to the session: ${untied.map((u) => `${u.browser} on ${u.projectPath}, pid ${u.pid}`).join("; ")}. Stop does not signal a pid it cannot tie to its session.`;
}

function reapRecord(s: ProcessInfo): ReapedRecord {
  removeSession(s.projectPath, s.browser, s.pid);
  removeSessionMarker(s.projectPath, s.browser, s.pid);
  const ageMs = recordAgeMs(s);

  return { projectPath: s.projectPath, browser: s.browser, pid: s.pid, age: ageMs === null ? null : ruleDuration(ageMs, { sentence: true }) };
}

function describeReaped(reaped: ReapedRecord[]): string | null {
  if (reaped.length === 0) return null;

  const listed = reaped.map((r) => `${r.browser} on ${r.projectPath}, pid ${r.pid}${r.age ? `, recorded ${r.age} ago` : ""}`).join("; ");

  return `Removed ${counted(reaped.length, "session record")} whose process no longer runs, without signaling anything: ${listed}.`;
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export async function handler(args: {
  projectPath?: string;
  browser?: string;
  all?: boolean;
  confirm?: boolean;
  includeOtherServers?: boolean;
}): Promise<string> {
  const consolePage = trackUrl("console", {});

  if (args.all) {
    const scope = args.projectPath ? path.resolve(args.projectPath) : null;
    const inScope = (projectPath: string): boolean => scope === null || path.resolve(projectPath) === scope;
    const candidates = new Map<string, ProcessInfo>();
    const notStartedHere = new Map<string, ProcessInfo>();

    const reapedRecords: ReapedRecord[] = [];
    const untied: ProcessInfo[] = [];

    for (const s of listSessions()) {
      if (!inScope(s.projectPath)) continue;

      const liveness = sessionLiveness(s);

      if (liveness === "gone") {
        reapedRecords.push(reapRecord(s));
        continue;
      }

      if (liveness === "untied") untied.push(s);

      candidates.set(`${path.resolve(s.projectPath)}::${s.browser}`, s);
    }

    const markersRead = readSessionMarkers();
    const skippedForeign: Array<{ projectPath: string; browser: string; serverPid: number }> = [];

    for (const m of markersRead.markers) {
      if (!inScope(m.projectPath)) continue;

      const key = `${path.resolve(m.projectPath)}::${m.browser}`;
      if (candidates.get(key)?.pid === m.pid) continue;
      if (reapedRecords.some((r) => r.pid === m.pid && `${path.resolve(r.projectPath)}::${r.browser}` === key)) continue;

      const foreign =
        typeof m.serverPid === "number" && m.serverPid !== process.pid && pidState(m.serverPid, serverStart(m)) === "alive";

      if (foreign && !args.includeOtherServers) {
        skippedForeign.push({ projectPath: m.projectPath, browser: m.browser, serverPid: m.serverPid as number });
        candidates.delete(key);
        continue;
      }

      const liveness = sessionLiveness(m);

      if (liveness === "gone") {
        reapedRecords.push(reapRecord(m));
        continue;
      }

      if (liveness === "untied") untied.push(m);

      candidates.set(key, m);
      notStartedHere.set(key, m);
    }

    const wouldStop = groupByProject(candidates.values());
    const { windows, skipped: skippedWindows } = guidedWindowsOf(
      (window) => scope === null || (window.projectPath !== null && inScope(window.projectPath)),
      args.includeOtherServers === true,
    );
    const strangeWindows = windows.filter((window) => !window.startedHere);
    const projects = new Set([...wouldStop, ...windows].flatMap(({ projectPath }) => (projectPath ? [path.resolve(projectPath)] : [])));

    if (scope === null && !args.confirm && (projects.size > 1 || notStartedHere.size > 0 || strangeWindows.length > 0)) {
      const total = [
        candidates.size ? `${counted(candidates.size, "session")} ${wouldStop.length === 1 ? "in 1 project" : `across ${wouldStop.length} projects`}` : "",
        windows.length ? counted(windows.length, "guided store window") : "",
      ].filter(Boolean).join(" and ");
      const listed = [describeGroups(wouldStop), describeGuidedWindows(windows)].filter(Boolean).join("; ");
      const strangers = groupByProject(notStartedHere.values());
      const strangersNote = strangers.length || strangeWindows.length ? ` This server did not start: ${[describeGroups(strangers), describeGuidedWindows(strangeWindows)].filter(Boolean).join("; ")}.` : "";
      const again = args.includeOtherServers ? "includeOtherServers: true and confirm: true" : "confirm: true";

      return envelope({
        ok: false,
        command: schema.name,
        status: "confirm-required",
        error: {
          code: "E_BAD_REQUEST",
          message: `Nothing was stopped: all: true would end ${total}, which takes confirm: true.${strangersNote}`,
        },
        value: {
          wouldStop,
          ...(strangers.length ? { notStartedHere: strangers } : {}),
          ...(windows.length ? { guidedWindows: windows.map((window) => ({ ...listedWindow(window), startedHere: window.startedHere })) } : {}),
          foreign: skippedForeign,
          ...(reapedRecords.length ? { reaped: reapedRecords } : {}),
          sayToPerson: `This would stop ${total}: ${listed}.${strangersNote} Say stop again with ${again} to end ${candidates.size + windows.length === 1 ? "it" : "them all"}, or name projectPath to stop one project.`,
          trackUrl: consolePage,
        },
        warnings: [
          markersRead.unreadable ? `Session markers could not be fully read: ${markersRead.unreadable}; a session recorded there may still be running.` : null,
          describeReaped(reapedRecords),
          describeUntied(untied),
        ],
        hint: `Nothing was stopped. Call again with ${again} to end ${windows.length ? "everything" : "every session"} listed, or pass projectPath beside all: true to stop one project's sessions with no confirmation.`,
      });
    }

    const outcomes: StopOutcome[] = [];

    for (const c of candidates.values()) {
      outcomes.push(await stopOne(c.projectPath, c.browser));
    }

    const windowOutcomes: GuidedWindowOutcome[] = [];

    for (const window of windows) windowOutcomes.push(await stopGuidedWindow(window));

    const skippedWindowsNote = skippedWindows.length
      ? `${counted(skippedWindows.length, "guided store window")} started by other MCP servers that are still running (${describeGuidedWindows(skippedWindows)}) ${skippedWindows.length === 1 ? "was" : "were"} left open; pass includeOtherServers: true to close ${skippedWindows.length === 1 ? "it" : "them"} too.`
      : null;
    const visited = new Set(
      outcomes.map((outcome) => path.resolve(outcome.projectPath)),
    );
    const carriersRead = readRememberedCarriers();
    const carriers: CarrierSweepEntry[] = sweepCarriers(
      carriersRead.carriers.filter((p) => inScope(p) && !visited.has(path.resolve(p))),
    );
    const unreadNotes = [
      skippedForeign.length
        ? `${skippedForeign.length} session(s) belong to other MCP servers that are still running (${skippedForeign.map((s) => `${s.browser} on ${s.projectPath}, server pid ${s.serverPid}`).join("; ")}) and were left alone; pass includeOtherServers: true to stop them too.`
        : null,
      markersRead.unreadable ? `Session markers could not be fully read: ${markersRead.unreadable}; a session recorded there may still be running.` : null,
      carriersRead.unreadable ? `Carrier records could not be fully read: ${carriersRead.unreadable}; a carrier recorded there may still be in place.` : null,
    ].filter((note): note is string => note !== null);

    if (candidates.size === 0 && windows.length === 0 && carriers.length === 0) {
      return envelope({
        ...okOrRefusal(unreadNotes.length === 0, () => ({
          code: "E_STOP_INCOMPLETE",
          message: "Nothing was found to stop, but part of the session record could not be read, so a session may still be running.",
        })),
        command: schema.name,
        status: unreadNotes.length ? "nothing-found-unreadable" : "nothing-to-stop",
        value: { stopped: [], ...(skippedForeign.length ? { skippedForeign } : {}), ...(reapedRecords.length ? { reaped: reapedRecords } : {}), trackUrl: consolePage },
        warnings: [...unreadNotes, skippedWindowsNote, describeReaped(reapedRecords)],
        hint: unreadNotes.length
          ? "warnings names what could not be read. Fix that and call extension_stop with all: true again, or pass projectPath to stop one project's session from its own folder. No sessions registered in this server and nothing readable on disk, but part of the record could not be read, so nothing is known to be stopped."
          : "No sessions registered in this server, no session markers on disk, and no carrier left in any project this machine recorded. Nothing to stop.",
      });
    }

    const unstopped = outcomes.filter((o) => !o.stopped);
    const leftOpen = windowOutcomes.filter((window) => !window.stopped);

    return envelope({
      ...okOrRefusal(unstopped.length === 0 && leftOpen.length === 0, () => ({
        code: "E_STOP_INCOMPLETE",
        message: [
          unstopped.length ? `${unstopped.length} of ${outcomes.length} sessions were not stopped: ${unstopped.map((o) => `${o.browser} on ${o.projectPath}`).join("; ")}.` : "",
          leftOpen.length ? `${counted(leftOpen.length, "guided store window")} could not be closed: ${describeGuidedWindows(leftOpen)}.` : "",
        ].filter(Boolean).join(" "),
      }), () => unstopped.length
        ? "warnings says why for each. Call extension_stop with that projectPath and browser to try one again."
        : "Every session was stopped. Ask the person to close the guided store window warnings names."),
      command: schema.name,
      status: "stopped-all",
      value: {
        ...(skippedForeign.length ? { skippedForeign } : {}),
        stopped: outcomes,
        ...(windowOutcomes.length ? { guidedWindows: windowOutcomes } : {}),
        ...(carriers.length ? { carriersSwept: carriers } : {}),
        ...(reapedRecords.length ? { reaped: reapedRecords } : {}),
        trackUrl: consolePage,
      },
      warnings: [
        describeReaped(reapedRecords),
        describeUntied(untied),
        ...outcomes.map((o) => (o.stopped ? null : o.detail)),
        ...leftOpen.map((window) => window.detail),
        skippedWindowsNote,
        ...carriers.map((c) =>
          c.removed
            ? `Took the live-preview carrier back out of ${c.projectPath}, which had no session left to stop it.`
            : `Left the carrier in ${c.projectPath} alone: ${c.note ?? "unknown reason"}`,
        ),
      ],
    });
  }

  let projectPath = args.projectPath;
  const unreadWarnings: Array<string | null> = [];
  let found: SessionGroup[] | null = null;

  if (!projectPath) {
    const only = onlyLiveSession();
    const unreadable = only.unreadable
      ? `Session markers could not be fully read: ${only.unreadable}; a session recorded there may still be running.`
      : null;

    if (only.kind === "none") {
      const { windows } = guidedWindowsOf((window) => window.startedHere, false);

      return envelope({
        ok: false,
        command: schema.name,
        status: "no-session",
        error: {
          code: "E_NO_SESSION",
          message: "No live session is known to this server, so there is nothing to stop without a projectPath.",
        },
        value: { sessions: [], ...(windows.length ? { guidedWindows: windows.map(listedWindow) } : {}), trackUrl: consolePage },
        warnings: [unreadable, windows.length ? `This server still has open: ${describeGuidedWindows(windows)}; all: true closes it.` : null],
        hint: "Nothing was stopped. Pass the projectPath used with extension_dev or extension_start to stop a session this server did not record; all: true covers every session recorded on this machine and asks for confirm: true before ending one this server did not start.",
      });
    }

    if (only.kind === "many") {
      return envelope({
        ok: false,
        command: schema.name,
        status: "bad-request",
        error: {
          code: "E_BAD_REQUEST",
          message: `projectPath is required because sessions for ${only.sessions.length} projects are live: ${describeGroups(only.sessions)}.`,
        },
        value: { sessions: only.sessions, trackUrl: consolePage },
        warnings: [unreadable],
        hint: `Nothing was stopped. Call extension_stop again with projectPath set to one of: ${only.sessions.map((g) => g.projectPath).join(", ")}; or pass all: true with confirm: true to end them all.`,
      });
    }

    projectPath = only.projectPath;
    found = only.sessions;
    unreadWarnings.push(unreadable);
  }

  const ambiguous = ambiguousSessionRefusal(schema.name, projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const { browser } = resolveSessionBrowser(projectPath, args.browser);

  if (found && !startedByThisServer(projectPath, browser)) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        message: `Nothing was stopped: this server did not start a ${browser} session in ${projectPath}, so ending one there takes its projectPath. Live: ${describeGroups(found)}.`,
      },
      value: { sessions: found, trackUrl: consolePage },
      warnings: unreadWarnings,
      hint: `Nothing was stopped. If that session is the one to end, call extension_stop again with projectPath: ${JSON.stringify(projectPath)} and browser: "${browser}".`,
    });
  }

  const outcome = await stopOne(projectPath, browser);

  return envelope({
    ...okOrRefusal(outcome.stopped, () => notStoppedRefusal(outcome).error, () => notStoppedRefusal(outcome).hint),
    command: schema.name,
    status:
      outcome.pid === null
        ? "not-found"
        : outcome.stopped
          ? "stopped"
          : "still-alive",
    value: { ...outcome, trackUrl: consolePage },
    warnings: [...unreadWarnings, outcome.stopped ? null : outcome.detail],
  });
}
