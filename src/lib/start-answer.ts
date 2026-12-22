// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { envelope } from "./envelope";
import { headlessHint } from "./launch-flags";
import { mediaPermissionHint, type MediaPermission } from "./media-permission";
import { denoiseCliLog } from "./legacy-stdout";
import { noBackgroundProof, noBackgroundWords, type NoBackground } from "./no-background";
import { productionLoadProofLine } from "./production-launch";
import { waitCall } from "./production-receipt";
import { idleSentence } from "./session-idle";
import { START_WAIT_BUDGET_MS } from "./start-landing";
import { handRunCommand, handRunSentence } from "./store-md-toolchain";
import { handler as waitHandler } from "../tools/wait";
import { ruleDuration } from "./time-rule";

import type { ChildProcess } from "node:child_process";
import type { ProductionLaunchEvidence } from "./production-launch";
import type { RunningEngine } from "./project-engine-check";
import type { FailedBootStop } from "./boot-failed-stop";
import type { ToolbarPin } from "./toolbar-pin";
import type { ReadyContract } from "./types";

interface WaitFrame {
  ok?: boolean;
  status?: string;
  error?: { code: string; message: string } & Record<string, unknown>;
  value?: Record<string, unknown>;
  hint?: string;
  warnings?: unknown[];
}

export type StartLanding =
  | { kind: "landed"; frame: WaitFrame }
  | { kind: "timeout"; frame: WaitFrame }
  | { kind: "failed"; frame: WaitFrame };

export async function awaitStartLanding(projectPath: string, browser: string): Promise<StartLanding> {
  const frame = JSON.parse(
    await waitHandler({ projectPath, browser, timeoutMs: START_WAIT_BUDGET_MS }),
  ) as WaitFrame;

  if (frame.ok === true && frame.status !== "starting") return { kind: "landed", frame };
  if (frame.status === "timeout" || frame.status === "no-session" || frame.status === "starting") return { kind: "timeout", frame };

  return { kind: "failed", frame };
}

export interface StartFacts {
  command: string;
  verb: "start" | "preview";
  engine?: RunningEngine;
  projectPath: string;
  browser: string;
  pid: number;
  noBrowser: boolean;
  profileReused: boolean;
  headless: boolean;
  idleMinutes: number | null;
  allowControl: boolean;
  allowEval: boolean;
  controlPort: number | null;
  controlledCopy: string;
  noBackground: NoBackground | null;
  identity: Record<string, unknown>;
  launch: ProductionLaunchEvidence;
  contract: ReadyContract | null;
  replacedSession: unknown;
  warnings: Array<string | null | false | undefined>;
  landing: StartLanding | null;
  engineExit: EngineExit | null;
  deadStop?: FailedBootStop | null;
  mediaPermission?: MediaPermission | null;
  grants?: { permissions: Array<{ name: string; via: string }>; line: string } | null;
  profile?: { fact: { path: string | null; kept: boolean }; line: string } | null;
  toolbarPin?: ToolbarPin | null;
}

export interface EngineExit {
  exitCode: number | null;
  signal: string | null;
  output: string;
}

const OUTPUT_SHOWN = 2000;
const LAST_LINES = 3;

export function engineExitAfterBoot(
  child: Pick<ChildProcess, "exitCode" | "signalCode">,
  readOutput: () => string,
): EngineExit | null {
  const exitCode = typeof child.exitCode === "number" ? child.exitCode : null;
  const signal = typeof child.signalCode === "string" ? child.signalCode : null;

  if (exitCode === null && signal === null) return null;

  return { exitCode, signal, output: denoiseCliLog(readOutput()).trimEnd() };
}

function lastWords(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^at\s/.test(line))
    .slice(-LAST_LINES);
}

const STOP = "When you are done, call extension_stop to shut the session down.";

function runCommandOf(facts: StartFacts): string | null {
  return facts.verb === "start" && !facts.noBrowser ? handRunCommand(facts.projectPath, facts.browser, "start") : null;
}

function stopLine(facts: StartFacts): string {
  const runCommand = runCommandOf(facts);
  const byHand = runCommand ? `${handRunSentence(runCommand, facts.browser)} ` : "";
  const stop = `${byHand}${facts.idleMinutes === null ? STOP : `${STOP} ${idleSentence(facts.idleMinutes)}`}`;

  return facts.profile && !facts.noBrowser ? `${stop} ${facts.profile.line}` : stop;
}

function bridgeLine(facts: StartFacts): string {
  const { allowControl, allowEval, controlPort, controlledCopy } = facts;

  if (facts.noBackground) {
    const copy = allowControl ? ` The browser runs a copy of the build made once at ${controlledCopy}, so a rebuild reaches it only through extension_start with replace: true.` : "";

    return `${noBackgroundWords(facts.browser, facts.noBackground)}${copy}`;
  }

  if (!allowControl) {
    return "A production session carries no dev bridge, so extension_logs_read has no console stream for it and the control verbs cannot attach; pass allowControl:true to drive it.";
  }

  const channel =
    controlPort !== null
      ? `This production session carries the control channel (port ${controlPort})`
      : "This production session asked for the control channel, and the contract has not recorded its port yet because the build is still running; extension_wait reads it once the build lands. The channel rides";
  const evalWords = allowEval
    ? ", and extension_eval runs where the build's content_security_policy allows it (context:'page' in a tab always does)"
    : "; extension_eval needs allowEval:true";

  const watched = facts.noBrowser || facts.headless ? "" : ` ${WATCHED_UI_LINE}`;

  return `${channel} on a copy of the build at ${controlledCopy}, so extension_storage_read, extension_storage_write, extension_reload (a real reload of the installed extension under open tabs, as a store update does), extension_open and extension_dom_snapshot attach${evalWords}. extension_logs_read has no console stream for it. ${COPY_IS_FIXED_LINE}${watched}`;
}

export const COPY_IS_FIXED_LINE =
  "That copy is made once, when the session starts: extension_reload reloads the copy as it was and never reads a rebuilt build folder, so a rebuild reaches this browser only through extension_start with replace: true, which closes and relaunches the browser.";

export const WATCHED_UI_LINE =
  "A person is watching this window, so for UI changes use extension_dev instead: it rebuilds on every save and reloads the extension in place without closing the browser.";

function sessionValue(facts: StartFacts): Record<string, unknown> {
  const runCommand = runCommandOf(facts);

  return {
    pid: facts.pid,
    browser: facts.browser,
    projectPath: facts.projectPath,
    verb: facts.verb,
    ...(facts.engine ? { engine: facts.engine } : {}),
    ...(runCommand ? { runCommand } : {}),
    ...(facts.noBrowser ? {} : { profileReused: facts.profileReused }),
    ...(facts.profile && !facts.noBrowser ? { profile: facts.profile.fact } : {}),
    headless: facts.headless,
    idleMinutes: facts.idleMinutes,
    allowControl: facts.allowControl,
    allowEval: facts.allowEval,
    ...(facts.allowControl ? { controlPort: facts.controlPort } : {}),
    ...facts.identity,
    ...(facts.replacedSession ? { replacedSession: facts.replacedSession } : {}),
    ...(facts.toolbarPin ? { toolbarPin: facts.toolbarPin } : {}),
  };
}

function mediaValue(facts: StartFacts): { mediaPermission?: MediaPermission; permissionsGranted?: Array<{ name: string; via: string }> } {
  if (facts.noBrowser) return {};

  return {
    ...(facts.mediaPermission ? { mediaPermission: facts.mediaPermission } : {}),
    ...(facts.grants ? { permissionsGranted: facts.grants.permissions } : {}),
  };
}

function visibilityLine(facts: StartFacts): string {
  return facts.noBrowser ? "" : `${headlessHint(facts.headless)} ${facts.grants?.line ?? ""} ${mediaPermissionHint(facts.mediaPermission)}`.replace(/\s+/g, " ").trim();
}

function launchSeen(facts: StartFacts): string {
  const { launch } = facts;

  return launch.browserPid === null
    ? "the contract has not recorded a browser launch yet; extension_wait reads it once the build lands (browserPid, browserAlive)"
    : `the contract names the browser it launched (pid ${launch.browserPid}, ${launch.browserAlive ? "alive" : "gone"})`;
}

function startedHint(facts: StartFacts, lead: string): string {
  const { launch, browser, projectPath, contract, allowControl } = facts;
  const visibility = visibilityLine(facts);
  const proof = facts.noBackground && typeof launch.cdpPort === "number" ? noBackgroundProof(facts.noBackground) : productionLoadProofLine(contract, launch, allowControl, projectPath, browser);

  return launch.extensionLoaded === true
    ? `${lead} ${launchSeen(facts)}, and ${browser} loaded the extension: ${launch.loadEvidence} ${bridgeLine(facts)} ${visibility} ${stopLine(facts)}`
    : `${lead} ${launchSeen(facts)}. What this answer cannot confirm is that ${browser} loaded the extension: ${launch.loadEvidence} ${bridgeLine(facts)} ${proof} ${visibility} ${stopLine(facts)}`;
}

function waitedOut(frame: WaitFrame): Record<string, unknown> {
  const value = frame.value ?? {};

  return {
    status: frame.status ?? "timeout",
    budgetMs: value.budgetMs ?? START_WAIT_BUDGET_MS,
    elapsedMs: value.elapsedMs ?? null,
  };
}

function waitSaid(hint: string, facts: StartFacts): string {
  return facts.noBackground ? hint.replace(noBackgroundWords(facts.browser, facts.noBackground), "") : hint;
}

function landedAnswer(facts: StartFacts, frame: WaitFrame): string {
  const value = frame.value ?? {};
  const elapsed = typeof value.elapsedMs === "number" ? ruleDuration(value.elapsedMs, { sentence: true }) : "the wait";
  const loaded = frame.status === "ready" || value.extensionLoaded === true;
  const lead = loaded
    ? `The build landed and ${facts.browser} loaded the extension within ${elapsed} of the spawn, so no extension_wait is needed.`
    : `The build landed within ${elapsed} of the spawn; the load is not read yet.`;
  const visibility = visibilityLine(facts);

  return envelope({
    ok: true,
    command: facts.command,
    status: frame.status ?? "build-ready",
    value: { ...sessionValue(facts), ...value, ...mediaValue(facts), pid: facts.pid, waited: { ...waitedOut(frame), status: "landed" } },
    hint: `${lead} ${waitSaid(frame.hint ?? "", facts)} ${bridgeLine(facts)} ${visibility} ${stopLine(facts)}`.replace(/\s+/g, " ").trim(),
    warnings: [...facts.warnings, ...((frame.warnings ?? []) as Array<string | null>)],
  });
}

function engineState(facts: StartFacts): string {
  const { deadStop, engineExit, verb } = facts;

  if (deadStop) {
    return deadStop.sessionStopped
      ? `The ${verb} process was stopped, so nothing is running.`
      : `The ${verb} process could not be stopped: ${deadStop.stopDetail ?? "no reason given"}.`;
  }

  return engineExit
    ? `The engine's ${verb} process has exited, so nothing is running.`
    : `The ${verb} process is still running.`;
}

function failedAnswer(facts: StartFacts, frame: WaitFrame): string {
  const error = frame.error ?? {
    code: "E_CONTRACT_ERROR",
    message: `The ${facts.verb} process was alive 5s after spawn, but the wait for the build answered ${frame.status ?? "nothing"}.`,
  };
  const said = String(error.message ?? "").replace(/\.\s*$/, "");

  return envelope({
    ok: false,
    command: facts.command,
    status: frame.status ?? "wait-failed",
    error: { ...error, message: `${said}. ${engineState(facts)}` },
    value: {
      ...sessionValue(facts),
      ...(frame.value ?? {}),
      ...(facts.deadStop ?? {}),
      pid: facts.pid,
      waited: { ...waitedOut(frame), status: "failed" },
    },
    ...(frame.hint ? { hint: frame.hint } : {}),
    warnings: [...facts.warnings, ...((frame.warnings ?? []) as Array<string | null>)],
  });
}

function launchFailedAnswer(facts: StartFacts, exit: EngineExit): string {
  const how = exit.signal ? `signal ${exit.signal}` : `exit code ${exit.exitCode}`;
  const words = lastWords(exit.output);
  const said = words.length ? ` Its last output: ${words.join(" | ")}` : " It wrote no output.";
  const { landing } = facts;

  return envelope({
    ok: false,
    command: facts.command,
    status: "launch-failed",
    error: {
      code: "E_SESSION_EXITED",
      message: `The engine's ${facts.verb} process was alive 5s after spawn and then exited (${how}) before ${facts.browser} ran the extension, so no session is running.${said}`,
    },
    value: {
      ...sessionValue(facts),
      exitCode: exit.exitCode,
      signal: exit.signal,
      lastOutput: words,
      output: exit.output.slice(-OUTPUT_SHOWN),
      ...(exit.output.length > OUTPUT_SHOWN ? { outputTruncated: { shown: OUTPUT_SHOWN, total: exit.output.length, kept: "tail" } } : {}),
      ...(landing ? { waited: { ...waitedOut(landing.frame), status: "engine-exited" } } : {}),
    },
    hint: "Read value.lastOutput and value.output for the engine's own account of why it stopped, fix that, then call extension_start again. Nothing needs extension_stop.",
    warnings: facts.warnings,
  });
}

export function startAnswer(facts: StartFacts): string {
  const { landing, engineExit } = facts;

  if (landing?.kind === "failed") return failedAnswer(facts, landing.frame);
  if (engineExit) return launchFailedAnswer(facts, engineExit);
  if (landing?.kind === "landed") return landedAnswer(facts, landing.frame);

  const alive = `The engine's ${facts.verb} process was alive 5s after spawn and`;
  const lead =
    landing === null
      ? alive
      : `${alive} the build had not landed ${ruleDuration(Number(waitedOut(landing.frame).budgetMs), { sentence: true })} later (${String(landing.frame.error?.message ?? "no ready contract was observed")}). Call ${waitCall(facts.projectPath, facts.browser)} to keep waiting on the same contract, or pass wait: false to skip this wait. Meanwhile`;

  return envelope({
    ok: true,
    command: facts.command,
    status: "started",
    value: {
      ...sessionValue(facts),
      observed: "the engine process was alive 5s after it was spawned",
      ...facts.launch,
      ...(landing ? { waited: waitedOut(landing.frame) } : {}),
      ...mediaValue(facts),
    },
    hint: startedHint(facts, lead),
    warnings: facts.warnings,
  });
}
