// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";

import { readyContractPath } from "./session-paths";
import {
  LEGACY_FIDELITY_WARNING,
  denoiseCliLog,
  legacyCompileScrape,
  legacyProfileLockScrape,
} from "./legacy-stdout";

import type { ChildProcess } from "node:child_process";
import type { ReadyContract } from "./types";

export interface ProfileLockOwner {
  host?: string;
  pid?: number;
}

const READY_STAMP_PROFILE_LOCKED_CODE = "profile_locked";

export type BootVerdict =
  | { kind: "alive" }
  | { kind: "silent-within-budget" }
  | { kind: "exited"; exitCode: number | null; signal: string | null }
  | { kind: "compile-failed"; message?: string; compileErrors: string[] }
  | { kind: "boot-failed"; code?: string; message?: string }
  | {
      kind: "browser-exited";
      stamp: {
        code?: string;
        browserExitCode?: number | null;
        browserExitedAt?: string;
      };
    }
  | {
      kind: "profile-locked";
      owner: ProfileLockOwner | null;
      message?: string;
      lockedAt?: string;
    };

export interface BootReading {
  verdict: BootVerdict;
  machineContract: boolean;
  evidenceTail: string;
  warnings: string[];
}

export interface PollOptions {
  child: ChildProcess;
  readOutput: () => string;
  budgetMs: number;
  since: number;
  noBrowser?: boolean;
  intervalMs?: number;
}

interface ContractReading {
  contract: ReadyContract & Record<string, unknown>;
  fresh: boolean;
}

function readContract(
  projectPath: string,
  browser: string,
  since: number,
): ContractReading | null {
  try {
    const file = readyContractPath(projectPath, browser);
    const stat = fs.statSync(file);
    const contract = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!contract || typeof contract !== "object") return null;

    return { contract, fresh: stat.mtimeMs >= since };
  } catch {
    return null;
  }
}

export function speaksMachineContract(contract: unknown): boolean {
  return (
    !!contract &&
    typeof contract === "object" &&
    (contract as { schema?: unknown }).schema === 1
  );
}

function profileLockOwner(
  contract: Record<string, unknown>,
): ProfileLockOwner | null {
  const owner = contract.profileLockOwner;
  if (!owner || typeof owner !== "object") return null;

  const { host, pid } = owner as ProfileLockOwner;

  return { ...(host ? { host } : {}), ...(pid != null ? { pid } : {}) };
}

function contractVerdict(
  reading: ContractReading,
  noBrowser: boolean,
): BootVerdict | null {
  const { contract, fresh } = reading;
  if (!fresh) return null;
  if (contract.status !== "error") return null;

  if (!noBrowser && contract.code === READY_STAMP_PROFILE_LOCKED_CODE) {
    return {
      kind: "profile-locked",
      owner: profileLockOwner(contract),
      message:
        typeof contract.message === "string" ? contract.message : undefined,
      lockedAt:
        typeof contract.profileLockedAt === "string"
          ? contract.profileLockedAt
          : undefined,
    };
  }

  const browserExited =
    contract.code === "browser_exited" ||
    contract.browserExitCode !== undefined ||
    contract.browserExitedAt !== undefined;

  if (!noBrowser && browserExited) {
    return {
      kind: "browser-exited",
      stamp: {
        code: contract.code,
        browserExitCode: contract.browserExitCode ?? null,
        ...(contract.browserExitSignal ? { browserExitSignal: contract.browserExitSignal } : {}),
        browserExitedAt: contract.browserExitedAt,
      },
    };
  }

  const compileErrors = Array.isArray(contract.errors) ? contract.errors : [];
  const compileCode =
    typeof contract.code !== "string" ||
    contract.code === "first_compile" ||
    contract.code === "compile_error";

  if (compileCode || (compileErrors.length > 0 && typeof contract.code !== "string")) {
    return {
      kind: "compile-failed",
      message: contract.message,
      compileErrors,
    };
  }

  return {
    kind: "boot-failed",
    code: contract.code,
    message: typeof contract.message === "string" ? contract.message : undefined,
  };
}

const NO_DISPLAY = /no display to draw its window on/i;

function bootFailureCause(code: string | undefined, tool: string, message = ""): string {
  if (saysNoDisplay(message)) return noDisplayStep(tool);

  switch (code) {
    case "compile_failed":
      return `The compiler failed outside a module (a plugin hook or extension.config.js threw), which the dev server's watcher does not recover from: fix the cause the engine names above, then call ${tool} again.`;
    case "browser_launch_failed":
      return `The browser process could not start. extension_browsers_read (action: detect) says which binaries are usable; pass chromiumBinary or geckoBinary to ${tool} to pick one, then call ${tool} again.`;
    case "extension_load_refused":
      return `The browser refused to load the built extension. Run extension_manifest_validate and read extension_logs_read for the browser's reason, fix it, then call ${tool} again.`;
    case "dev_server_start_failed":
      return `The dev server could not start, usually a port already in use. Pass another port, or stop what holds it, then call ${tool} again.`;
    default:
      return `Read the engine's message above, fix the cause, then call ${tool} again.`;
  }
}

export function noDisplayStep(tool: string): string {
  return `This machine has no display (DISPLAY and WAYLAND_DISPLAY are both unset), so a browser window cannot open here. Call ${tool} again with headless: true.`;
}

export function saysNoDisplay(output: string): boolean {
  return NO_DISPLAY.test(output.replace(/\s+/g, " "));
}

export function bootFailureHint(
  code: string | undefined,
  stop: { sessionStopped: boolean; tool: string; message?: string },
): string {
  const cause = bootFailureCause(code, stop.tool, stop.message);

  return stop.sessionStopped
    ? `This call stopped the session it started, so nothing is left running and the next call starts fresh. ${cause}`
    : `This call could not stop the session it started (value.stopDetail), so a plain second call is refused: call extension_stop with this projectPath and browser, or pass replace: true. ${cause}`;
}

export function bootFailureMessage(
  code: string | undefined,
  message: string | undefined,
  sessionStopped: boolean,
): string {
  return `The session recorded status: error${code ? ` (${code})` : ""}${message ? `: ${message}` : ""}. ${
    sessionStopped
      ? "The extension never ran, and this call stopped the session it started."
      : "The process is running; the extension is not."
  }`;
}

export async function pollBootVerdict(
  projectPath: string,
  browser: string,
  options: PollOptions,
): Promise<BootReading> {
  const { child, readOutput, budgetMs, since } = options;
  const noBrowser = Boolean(options.noBrowser);
  const intervalMs = options.intervalMs ?? 250;
  const deadline = Date.now() + budgetMs;

  let contractSeen: ContractReading | null = null;

  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return {
        verdict: {
          kind: "exited",
          exitCode: child.exitCode,
          signal: child.signalCode,
        },
        machineContract: speaksMachineContract(contractSeen?.contract),
        evidenceTail: denoiseCliLog(readOutput()),
        warnings: [],
      };
    }

    contractSeen = readContract(projectPath, browser, since) ?? contractSeen;

    if (contractSeen) {
      const verdict = contractVerdict(contractSeen, noBrowser);

      if (verdict) {
        return {
          verdict,
          machineContract: speaksMachineContract(contractSeen.contract),
          evidenceTail: denoiseCliLog(readOutput()),
          warnings: [],
        };
      }
    }

    if (Date.now() >= deadline) break;

    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(intervalMs, Math.max(deadline - Date.now(), 1))),
    );
  }

  const machineContract = speaksMachineContract(contractSeen?.contract);
  const evidenceTail = denoiseCliLog(readOutput());

  if (machineContract) {
    return {
      verdict: { kind: "alive" },
      machineContract,
      evidenceTail,
      warnings: [],
    };
  }

  if (legacyCompileScrape(evidenceTail)) {
    return {
      verdict: { kind: "compile-failed", compileErrors: [] },
      machineContract,
      evidenceTail,
      warnings: [LEGACY_FIDELITY_WARNING],
    };
  }

  if (!noBrowser && legacyProfileLockScrape(evidenceTail)) {
    return {
      verdict: { kind: "profile-locked", owner: null },
      machineContract,
      evidenceTail,
      warnings: [LEGACY_FIDELITY_WARNING],
    };
  }

  return {
    verdict: { kind: "silent-within-budget" },
    machineContract,
    evidenceTail,
    warnings: [],
  };
}
