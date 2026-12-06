// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { readyContractPath } from "./session-paths";

export interface ExecutorStamp {
  runtime: "attached" | "detached" | null;
  ts: string | null;
  executorAttachedAt: string | null;
  executorDetachedAt: string | null;
}

export function readExecutorStamp(projectPath: string, browser: string): ExecutorStamp | null {
  try {
    const contract = JSON.parse(fs.readFileSync(readyContractPath(projectPath, browser), "utf8")) as Record<string, unknown>;
    const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
    const runtime = contract.runtime === "attached" || contract.runtime === "detached" ? contract.runtime : null;

    return {
      runtime,
      ts: str(contract.ts),
      executorAttachedAt: str(contract.executorAttachedAt),
      executorDetachedAt: str(contract.executorDetachedAt),
    };
  } catch {
    return null;
  }
}

/* @invariant A REATTACH IS DATED WHEN THIS SERVER SAW IT (ledger 1560).
 * The engine stamps executorAttachedAt only on the first attach and leaves
 * ts alone on a reattach, so on 2026-12-05 the reload answer's attachedTs
 * (the contract's ts) read 6 s before its own detachedAt, as if the
 * background never came back. reattachedAt is the moment the poll read
 * runtime "attached" again, within one poll of the real attach.
 */
export interface ReattachWatch {
  outcome: "reattached" | "still-detached" | "unobserved" | "unreadable";
  waitedMs: number;
  detachedAt: string | null;
  reattachedAt: string | null;
}

const POLL_MS = 20;

export async function watchExecutorReattach(
  projectPath: string,
  browser: string,
  before: ExecutorStamp | null,
  budgetMs: number,
): Promise<ReattachWatch> {
  const started = Date.now();

  if (before === null) {
    return { outcome: "unreadable", waitedMs: 0, detachedAt: null, reattachedAt: null };
  }

  let detachedAt: string | null = before.runtime === "detached" ? before.executorDetachedAt : null;

  for (;;) {
    const now = readExecutorStamp(projectPath, browser);
    const waitedMs = Date.now() - started;

    if (now !== null) {
      if (now.runtime === "detached") detachedAt = now.executorDetachedAt ?? detachedAt ?? "an unstated time";

      const cameBack = now.runtime === "attached" && (detachedAt !== null || (now.ts !== null && now.ts !== before.ts));

      if (cameBack) {
        return { outcome: "reattached", waitedMs, detachedAt, reattachedAt: new Date().toISOString() };
      }
    }

    if (waitedMs >= budgetMs) {
      return {
        outcome: detachedAt !== null ? "still-detached" : "unobserved",
        waitedMs,
        detachedAt,
        reattachedAt: null,
      };
    }

    await sleep(POLL_MS);
  }
}
