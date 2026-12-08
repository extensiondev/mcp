// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { envelope, sessionCommandSinceEnvelopeOwnsCommand } from "./envelope";
import { verifyGuestLoaded } from "./guest-load-oracle";
import { contractPidStart } from "./contract-pids";
import { pidState } from "./process-identity";
import { findSessionInfo } from "./process-manager";
import { isSafariTarget } from "./safari-dev-options";
import { buildingAppAnswer, safariAppBuilding, safariNotAttachedHint } from "./safari-app-stage";
import { safariEnableFrame } from "./safari-enable-read";
import { safariSigningFrame } from "./safari-signing";
import { browserProfileRootDir } from "./session-paths";
import { sessionPorts } from "./session-ports";
import { dropTrailing } from "./linear-text";
import { readUnpackedRefusal, unpackedRefusalLifted, unpackedRefusalSays, unpackedRefusalWayOut } from "./unpacked-refusal";
import { ruleDuration } from "./time-rule";

import type { ExecutorRecovery } from "./executor-recovery";
import type { UnpackedRefusal } from "./unpacked-refusal";
import type { ReadyContract } from "./types";

export const NO_ATTACH_DIAGNOSIS_NOTE =
  "the engine running here wrote no attach diagnosis into ready.json, so the reason is not in the contract";

const KEEPS_WAITING =
  "The dev server keeps waiting and stamps executorAttachedAt on the first attach, so a dialog dismissed in that window also turns the next extension_wait into ready.";

export interface NotAttachedContext {
  command: string;
  projectPath: string;
  browser: string;
  readyPath: string;
  budgetMs: number;
  elapsedMs: number;
  warnings?: Array<string | null | undefined | false>;
  contract?: ReadyContract | null;
  recovery?: ExecutorRecovery | null;
  refusal?: UnpackedRefusal | null;
}

export type FailedLeg = "browser" | "extension-load" | "executor";

export interface ObservedAttachLegs {
  failedLeg: FailedLeg | null;
  failedLegSays: string | null;
  legs: Record<string, unknown>;
  freshProfile: string | null;
}

export const REBUILD_NOT_REACHING_NOTE =
  "Until the background connects, an edit still compiles but does not reach the browser: the dev server applies every reload through that connection, so the browser keeps the build it loaded.";

export const CONTROL_PORT_KEPT_NOTE =
  "the engine keeps one control port per project and browser on purpose, so a worker cached in a reused profile can find the port it was built with; a replaced session answering with the same port is that design, not a port left bound";

export async function observeAttachLegs(
  contract: ReadyContract | null | undefined,
  ctx: { projectPath: string; browser: string },
): Promise<ObservedAttachLegs> {
  const none: ObservedAttachLegs = { failedLeg: null, failedLegSays: null, legs: {}, freshProfile: null };
  if (!contract || isSafariTarget(ctx.browser)) return none;

  const browserPid = typeof contract.browserPid === "number" ? contract.browserPid : null;
  const browserAlive =
    browserPid === null ? null : pidState(browserPid, contractPidStart(ctx.projectPath, ctx.browser, contract, "browser")) !== "dead";
  const profilePath = typeof contract.profilePath === "string" && contract.profilePath.trim() ? contract.profilePath : null;
  const profileReused =
    typeof contract.profileReused === "boolean"
      ? contract.profileReused
      : findSessionInfo(ctx.projectPath, ctx.browser)?.profileReused === true;
  const controlPort = typeof contract.controlPort === "number" ? contract.controlPort : null;
  const guest = browserAlive === false ? null : await verifyGuestLoaded(ctx.projectPath, ctx.browser, { timeoutMs: 2000 });
  const legs = {
    browser: { pid: browserPid, alive: browserAlive },
    extension: guest?.checked ? { loaded: guest.loaded, guestIds: guest.guestIds } : { loaded: null, note: guest?.reason ?? "not read: the browser is gone" },
    controlChannel: { port: controlPort, ...(controlPort !== null ? { note: CONTROL_PORT_KEPT_NOTE } : {}) },
    executor: { attached: false },
    profile: { path: profilePath, reused: profileReused },
  };
  const reusedProfile = profileReused
    ? ` The profile${profilePath ? ` at ${profilePath}` : ""} had been run before, and a stale copy of the extension in it can keep the worker from connecting; restarting on that same profile keeps it, so a plain restart does not help.`
    : "";
  const fresh = (leg: FailedLeg, says: string): ObservedAttachLegs => ({
    failedLeg: leg,
    failedLegSays: says,
    legs,
    freshProfile: profileReused ? freshProfilePath({ profilePath, projectPath: ctx.projectPath, browser: ctx.browser }) : null,
  });

  if (browserAlive === false) {
    return { failedLeg: "browser", failedLegSays: `The browser this session launched (pid ${browserPid}) is gone, so nothing is left to attach.`, legs, freshProfile: null };
  }

  if (!guest?.checked) return { ...none, legs };

  if (!guest.loaded) {
    return fresh("extension-load", `The browser is up${browserPid !== null ? ` (pid ${browserPid})` : ""}, but its target list shows no target for this extension, so it never loaded the build.${reusedProfile}`);
  }

  return fresh(
    "executor",
    `The browser is up${browserPid !== null ? ` (pid ${browserPid})` : ""} and the extension is loaded (its ${guest.guestIds.join(", ")} target is in the browser's list), but its background never connected to this session's control channel${controlPort !== null ? ` on port ${controlPort}` : ""}.${reusedProfile}`,
  );
}

export interface NotAttachedRelay {
  value: Record<string, unknown>;
  message: string;
  hint: string;
}

export const SAID_ONCE_IN_THE_HINT = ["browserUpNotAttachedHint", "sayToPerson", "unpackedRefusalSays", "failedLegSays", "nextStep"] as const;

export function withoutWhatTheHintSays(ready: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(ready).filter(([key]) => !(SAID_ONCE_IN_THE_HINT as readonly string[]).includes(key)));
}

function argsOnly(nextStep: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!nextStep) return undefined;

  const { say: _said, ...rest } = nextStep;

  return rest;
}

export function browserUpNotAttached(contract: ReadyContract): boolean {
  return (
    typeof contract.browserUpNotAttachedAt === "string" &&
    contract.browserUpNotAttachedAt.trim().length > 0
  );
}

function pad(part: number): string {
  return String(part).padStart(2, "0");
}

export function freshProfileStamp(now: Date = new Date()): string {
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}`;
}

export function freshProfilePath(input: {
  profilePath?: string | null;
  projectPath: string;
  browser: string;
  now?: Date;
}): string {
  const stamp = freshProfileStamp(input.now);
  const current =
    typeof input.profilePath === "string"
      ? dropTrailing(input.profilePath.trim(), "\\/")
      : "";

  if (current) return `${current}-fresh-${stamp}`;

  return path.join(
    browserProfileRootDir(input.projectPath, input.browser),
    `fresh-${stamp}`,
  );
}

function wayOutSentence(profile: string): string {
  return `Relaunch on a fresh profile: call extension_dev with replace: true and profile: "${profile}".`;
}

function refusalSentences(refusal: UnpackedRefusal, wayOut: string): { message: string; sayToPerson: string; hint: string } {
  const says = unpackedRefusalSays(refusal);

  return {
    message: `The extension compiled and the browser is up, but the browser turned the extension off, so nothing can connect. ${says}`,
    sayToPerson: `${says} ${wayOut}`,
    hint: `${says} ${wayOut}`,
  };
}

function sentences(hint: string, wayOut: string): { message: string; sayToPerson: string; hint: string } {
  return {
    message: `The extension compiled and the browser is up, but nothing inside it has connected. ${hint}`,
    sayToPerson: `${hint} ${wayOut}`,
    hint: `${hint} ${wayOut} ${KEEPS_WAITING}`,
  };
}

export function browserUpNotAttachedAnswer(
  contract: ReadyContract,
  ctx: NotAttachedContext,
): string {
  const hint =
    (contract.browserUpNotAttachedHint ?? "").trim() ||
    "the browser is up, but the extension has not connected";
  const profilePath =
    typeof contract.profilePath === "string" && contract.profilePath.trim()
      ? contract.profilePath
      : null;
  const profile = freshProfilePath({
    profilePath,
    projectPath: ctx.projectPath,
    browser: ctx.browser,
  });
  const refusal = ctx.refusal ?? null;
  const refusalWay = refusal ? unpackedRefusalWayOut(ctx.projectPath, ctx.browser) : null;
  const wayOut = refusalWay ? refusalWay.sentence : wayOutSentence(profile);
  const said = refusal ? refusalSentences(refusal, wayOut) : sentences(hint, wayOut);

  return envelope({
    ok: false,
    command: ctx.command,
    status: "compiled-not-attached",
    error: { code: "E_NOT_ATTACHED", message: `${said.message} ${answeredAtOnce(contract)}` },
    value: {
      compiled: true,
      browserAttached: false,
      ...sessionCommandSinceEnvelopeOwnsCommand(contract),
      browser: contract.browser,
      ...sessionPorts(contract),
      pid: contract.pid,
      browserPid: typeof contract.browserPid === "number" ? contract.browserPid : null,
      profilePath,
      profileReused: typeof contract.profileReused === "boolean" ? contract.profileReused : null,
      waitedMs:
        typeof contract.browserUpNotAttachedWaitMs === "number"
          ? contract.browserUpNotAttachedWaitMs
          : null,
      browserUpNotAttachedAt: contract.browserUpNotAttachedAt,
      browserUpNotAttachedHint: hint,
      ...(refusal ? { unpackedRefusal: refusal, unpackedRefusalSays: unpackedRefusalSays(refusal) } : {}),
      readyPath: ctx.readyPath,
      budgetMs: ctx.budgetMs,
      elapsedMs: ctx.elapsedMs,
      sayToPerson: said.sayToPerson,
      nextStep: {
        kind: "relaunch",
        tool: "extension_dev",
        args: refusalWay
          ? refusalWay.args
          : {
              projectPath: ctx.projectPath,
              browser: ctx.browser,
              replace: true,
              profile,
            },
        say: wayOut,
      },
    },
    warnings: ctx.warnings,
    hint: said.hint,
  });
}

export function browserUpNotAttachedRelay(
  ready: Record<string, unknown>,
): NotAttachedRelay | null {
  if (ready.status !== "compiled-not-attached") return null;
  if (typeof ready.browserUpNotAttachedHint !== "string") return null;

  const nextStep = ready.nextStep as ({ say?: unknown } & Record<string, unknown>) | undefined;
  const wayOut = typeof nextStep?.say === "string" ? nextStep.say : "";
  const refusal = ready.unpackedRefusal as UnpackedRefusal | undefined;
  const said = refusal ? refusalSentences(refusal, wayOut) : sentences(ready.browserUpNotAttachedHint, wayOut);
  const step = argsOnly(nextStep);

  return {
    value: {
      ...(refusal ? { unpackedRefusal: refusal } : {}),
      profilePath: ready.profilePath ?? null,
      profileReused: ready.profileReused ?? null,
      browserPid: ready.browserPid ?? null,
      waitedMs: ready.waitedMs ?? null,
      ...(step ? { nextStep: step } : {}),
    },
    message: refusal
      ? "The extension compiled and the browser is up, but the browser turned the extension off, so nothing can connect; hint says why and the one call that gets past it."
      : "The extension compiled and the browser is up, but nothing inside it has connected; hint says why and the one call that gets past it.",
    hint: said.hint,
  };
}

export function observedNotAttachedRelay(
  ready: Record<string, unknown>,
): NotAttachedRelay | null {
  if (ready.status !== "compiled-not-attached") return null;
  if (typeof ready.failedLegSays !== "string") return null;

  const nextStep = ready.nextStep as { say?: unknown } | undefined;
  if (typeof nextStep?.say !== "string") return null;

  return {
    value: {
      failedLeg: ready.failedLeg,
      legs: ready.legs,
      nextStep: argsOnly(nextStep as Record<string, unknown>),
    },
    message: "The extension compiled, but the runtime executor never attached; hint names the leg that failed and the one call that gets past it.",
    hint: `${ready.failedLegSays} ${nextStep.say} ${REBUILD_NOT_REACHING_NOTE}`,
  };
}

export async function compiledNotAttachedAnswer(
  ctx: NotAttachedContext,
): Promise<string> {
  const building = safariAppBuilding(ctx.projectPath, ctx.browser);
  if (building) return buildingAppAnswer(building, ctx);

  const signingFrame = await safariSigningFrame(ctx.projectPath, ctx.browser);
  const undiagnosed = isSafariTarget(ctx.browser) ? "" : `, and ${NO_ATTACH_DIAGNOSIS_NOTE}`;
  const legs = await observeAttachLegs(ctx.contract, ctx);
  const refusal = ctx.refusal ?? (legs.failedLeg === "extension-load" ? await readUnpackedRefusal(ctx.projectPath, ctx.browser) : null);
  const observed = refusal ? refusalLegs(refusal, legs) : legs;
  const refusalStep = refusal ? refusalNextStep(refusal, ctx) : null;
  const wayOut = refusalStep ? refusalStep.say : observed.freshProfile ? wayOutSentence(observed.freshProfile) : null;
  const enableExtension = findSessionInfo(ctx.projectPath, ctx.browser)?.enableExtension === true;
  const safariEnable = safariEnableFrame(ctx.projectPath, ctx.browser, enableExtension, { identity: signingFrame?.signing.identity });

  return envelope({
    ok: false,
    command: ctx.command,
    status: "compiled-not-attached",
    error: {
      code: "E_NOT_ATTACHED",
      message: `The extension compiled, but the runtime executor never attached within this call's ${ruleDuration(ctx.budgetMs, { sentence: true })} budget. The build is fine; the browser side is not connected, so extension_eval/storage/reload/open will fail with "no executor connected"${undiagnosed}.${observed.failedLegSays ? ` Read here instead: ${observed.failedLegSays}` : ""}${ctx.recovery ? ` ${ctx.recovery.say}` : ""} ${REBUILD_NOT_REACHING_NOTE}`,
    },
    value: {
      compiled: true,
      browserAttached: false,
      readyPath: ctx.readyPath,
      budgetMs: ctx.budgetMs,
      elapsedMs: ctx.elapsedMs,
      ...(observed.failedLeg ? { failedLeg: observed.failedLeg, failedLegSays: observed.failedLegSays } : {}),
      ...(Object.keys(observed.legs).length ? { legs: observed.legs } : {}),
      ...(ctx.recovery ? { executorRecovery: ctx.recovery } : {}),
      rebuildsReachBrowser: false,
      ...(refusal ? { unpackedRefusal: refusal } : {}),
      ...(refusalStep
        ? { sayToPerson: `${observed.failedLegSays} ${refusalStep.say}`, nextStep: refusalStep }
        : observed.freshProfile && wayOut
        ? {
            sayToPerson: `${observed.failedLegSays} ${wayOut}`,
            nextStep: {
              kind: "relaunch",
              tool: "extension_dev",
              args: { projectPath: ctx.projectPath, browser: ctx.browser, replace: true, profile: observed.freshProfile },
              say: wayOut,
            },
          }
        : {}),
      ...(signingFrame ? { signing: signingFrame.signing } : {}),
      ...(safariEnable ? { safari: safariEnable.safari } : {}),
    },
    warnings: [...(ctx.warnings ?? []), ...(signingFrame?.warnings ?? [])],
    hint: [
      observed.failedLegSays && wayOut
        ? `${observed.failedLegSays} ${wayOut}`
        : (safariEnable?.hint ?? safariNotAttachedHint(ctx.projectPath, ctx.browser, enableExtension)),
      ...(signingFrame?.hints ?? []),
    ].join(" "),
  });
}

function refusalLegs(refusal: UnpackedRefusal, legs: ObservedAttachLegs): ObservedAttachLegs {
  return { ...legs, failedLeg: "extension-load", failedLegSays: unpackedRefusalSays(refusal), freshProfile: null };
}

function refusalNextStep(refusal: UnpackedRefusal, ctx: NotAttachedContext): Record<string, unknown> & { say: string } {
  if (unpackedRefusalLifted(refusal)) {
    const say = "Call extension_wait again: the extension is on now, and the dev server stamps executorAttachedAt when its background connects.";

    return { kind: "wait", tool: "extension_wait", args: { projectPath: ctx.projectPath, browser: ctx.browser }, say };
  }

  const way = unpackedRefusalWayOut(ctx.projectPath, ctx.browser);

  return { kind: "relaunch", tool: "extension_dev", args: way.args, say: way.sentence };
}

function answeredAtOnce(contract: ReadyContract): string {
  const waited = typeof contract.browserUpNotAttachedWaitMs === "number" ? ` after waiting ${ruleDuration(contract.browserUpNotAttachedWaitMs, { sentence: true })}` : "";

  return `This answer comes at once, not at the end of the budget, because the dev server already stamped this diagnosis into ready.json${waited}.`;
}
