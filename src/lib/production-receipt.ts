// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CDP_PORT_MISSING_HINT, resolveCdpPort } from "./cdp-port";
import { envelope } from "./envelope";
import { contractErrorList } from "./wait-modes";
import { contractPidState } from "./contract-pids";
import { liveProjectSessions } from "./session-browser";
import { devDebugPortMiss, devDebugPortRelaunch } from "./session-ports";
import { readSessionReceipt, waitCall, type ProductionReceipt } from "./session-receipt";

import type { ReadyContract } from "./types";

export { readSessionReceipt, waitCall } from "./session-receipt";
export type { ProductionPhase, ProductionReceipt, SessionReceipt } from "./session-receipt";

export interface NoSessionWords {
  message: string;
  hint?: string;
}

const NOT_DEV = "Do not start extension_dev for it: that replaces the production session with a dev session.";

const BRIDGE_VERBS = "extension_storage_read, extension_storage_write, extension_reload, extension_open with a surface, extension_dom_snapshot by tab and extension_eval";

function controlNote(receipt: ProductionReceipt): string {
  if (receipt.control) return "";

  if (receipt.controlRequested === true) {
    return ` This run asked for the control channel (allowControl: true in this server's session registry) and the contract has not recorded its port yet; once it lands, ${BRIDGE_VERBS} reach it, and the debug-port reads need no control at all.`;
  }

  if (receipt.controlRequested === false && receipt.phase === "ready") {
    return ` This run was started without allowControl (this server's session registry recorded the launch, and the ready contract names no controlPort), so the debug-port reads work while ${BRIDGE_VERBS} need extension_start again with allowControl: true and replace: true.`;
  }

  return "";
}

function replacingRun(receipt: ProductionReceipt, projectPath: string, browser: string): number | null {
  const live = liveProjectSessions(projectPath).find((session) => session.browser === browser);

  return live && live.pid !== receipt.contract.pid ? live.pid : null;
}

function productionWords(receipt: ProductionReceipt, projectPath: string, browser: string, need: string): NoSessionWords {
  const { contract, path } = receipt;
  const session = `The ${browser} production session (extension_start)`;
  const again = receipt.control || receipt.controlRequested === true ? "extension_start again with allowControl: true" : "extension_start again";

  switch (receipt.phase) {
    case "engine-gone": {
      const replacing = replacingRun(receipt, projectPath, browser);

      if (replacing !== null) {
        return {
          message: `${session} is being replaced: the run that wrote ${path} (pid ${contract.pid}) has ended and the new extension_start run (pid ${replacing}) has not written its receipt yet, ${need}.`,
          hint: `Call ${waitCall(projectPath, browser)}, then this call again. ${NOT_DEV}`,
        };
      }

      return {
        message: `${session} has ended: its engine process (pid ${contract.pid}) is gone, so ${path} describes a run nothing listens for, ${need}.`,
        hint: `Call extension_stop to clean up, then ${again}.`,
      };
    }

    case "error": {
      const errors = contractErrorList(contract);

      return {
        message: `${session} has no browser to drive: its build failed${errors.length ? ` (${errors.join("; ")})` : ""}, ${need}.`,
        hint: `Fix the build error, then call ${again}.`,
      };
    }

    case "stopped":
      return {
        message: `${session} was stopped (${path} reads status: stopped), ${need}.`,
        hint: `Call ${again}.`,
      };
    default:
      break;
  }

  const browserPid = typeof contract.browserPid === "number" && contract.browserPid > 0 ? contract.browserPid : null;

  if (receipt.phase === "ready" && (browserPid !== null || receipt.attachedAt)) {
    return {
      message: `${session} names no debug port yet: ${path} reads status ready${browserPid !== null ? ` and the browser it launched (pid ${browserPid})` : ""}${receipt.attachedAt ? `, with the background attached at ${receipt.attachedAt}` : ""}, but no cdpPort, ${need}.`,
      hint: `Call ${waitCall(projectPath, browser)}, then this call again: the engine stamps cdpPort once the browser binds its debug port, and an engine that opens none on a production run (before Extension.js 4.1.34) never will.${controlNote(receipt)} ${NOT_DEV}`,
    };
  }

  return {
    message: `${session} is still starting: ${path} reads status ${contract.status}${receipt.phase === "ready" ? " and no browser launch yet" : ""}, ${need}.`,
    hint: `Call ${waitCall(projectPath, browser)}, then this call again.${controlNote(receipt)} ${NOT_DEV}`,
  };
}

export function noSessionWords(
  projectPath: string,
  browser: string,
  dev: NoSessionWords,
  need = "so there is no browser to ask yet",
): NoSessionWords {
  const receipt = readSessionReceipt(projectPath, browser);

  if (receipt.kind === "production") return productionWords(receipt, projectPath, browser, need);

  if (receipt.kind === "build") {
    return {
      message: `${receipt.path} is the receipt of a finished extension_build (command: build), not a running session, ${need}.`,
      hint: "Start a session first: extension_dev for the dev loop, or extension_start with allowControl: true to drive the production build; then extension_wait for ready.",
    };
  }

  if (receipt.kind === "dev") return devWithoutDebugPort(receipt.path, receipt.contract, projectPath, browser, need) ?? dev;

  return `${dev.message} ${dev.hint ?? ""}`.includes(CDP_PORT_MISSING_HINT) ? noSessionAtAll(browser, need) : dev;
}

/* @invariant WITH NO READY CONTRACT THE ANSWER NEVER TALKS ABOUT ONE. The
 * CDP port sentence reads a contract that lacks its port, and a project with
 * no contract at all has no session, so its answer is the plain no-session
 * words and the E_NO_SESSION refusal hint naming extension_dev (ledger 1964).
 */
function noSessionAtAll(browser: string, need: string): NoSessionWords {
  return { message: `No ${browser} dev session runs for this project, ${need}.` };
}

export function noSessionWithoutReceipt(command: string, projectPath: string, browser: string, need: string): string | null {
  if (readSessionReceipt(projectPath, browser).kind !== "none") return null;

  return noSessionEnvelope({ command, projectPath, browser, name: "NoSession", need, dev: noSessionAtAll(browser, need) });
}

function devWithoutDebugPort(path: string, contract: ReadyContract, projectPath: string, browser: string, need: string): NoSessionWords | null {
  if (contract.status !== "ready") return null;
  if (contractPidState(projectPath, browser, contract, "engine") === "dead") return null;

  const miss = devDebugPortMiss(contract);
  if (!miss) return null;

  const browserPid = typeof contract.browserPid === "number" && contract.browserPid > 0 ? contract.browserPid : null;

  return {
    message: `The ${browser} dev session (extension_dev, engine pid ${contract.pid ?? "unknown"}${browserPid !== null ? `, browser pid ${browserPid}` : ""}) is running but has no debug port, ${need}: ${path} reads status ready with no cdpPort because ${miss.reason}.`,
    hint: devDebugPortRelaunch(projectPath, browser),
  };
}

export function noSessionEnvelope(input: {
  command: string;
  projectPath: string;
  browser: string;
  need: string;
  dev: NoSessionWords;
  name?: string;
}): string {
  const words = noSessionWords(input.projectPath, input.browser, input.dev, input.need);

  return envelope({
    ok: false,
    command: input.command,
    status: "no-session",
    error: {
      code: "E_NO_SESSION",
      ...(input.name ? { name: input.name } : {}),
      message: words.message,
    },
    ...(words.hint ? { hint: words.hint } : {}),
  });
}

/* @invariant NO SESSION IS ANSWERED AS NO SESSION, NEVER AS A MISSING
 * EXTENSION ID. With no ready contract for the project and browser there is
 * no session whose targets could name the extension, and an
 * E_NO_EXTENSION_ID answer about a ready contract and a CDP port sent a model
 * through a retry and extension_doctor before extension_dev (ledger 1964).
 * A session that exists keeps its own E_NO_EXTENSION_ID answer.
 */
export async function noSessionBeforeExtensionId(command: string, projectPath: string, browser: string, need: string): Promise<string | null> {
  if (readSessionReceipt(projectPath, browser).kind !== "none") return null;
  if (await resolveCdpPort(projectPath, browser).catch(() => null)) return null;

  return noSessionEnvelope({ command, projectPath, browser, name: "NoSession", need, dev: noSessionAtAll(browser, need) });
}

export function productionSessionContext(projectPath: string, browser: string): string | null {
  const receipt = readSessionReceipt(projectPath, browser);
  if (receipt.kind !== "production") return null;
  if (receipt.phase === "ready" && receipt.control && (receipt.cdpPort !== null || receipt.attachedAt)) return null;

  const words = productionWords(receipt, projectPath, browser, "so the control verbs cannot reach it");

  return `${words.message}${words.hint ? ` ${words.hint}` : ""}`;
}
