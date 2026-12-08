// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { actFrameJson, addWarning } from "./act";
import { isChromiumFamily } from "./browser-family";
import { CDPClient } from "./cdp";
import { sessionGuestIdentity } from "./extension-identity";
import { parseFrameObject } from "./frame-json";
import { readReadyContract } from "./stop-ended";

export type SplitWorker = { url: string; count: number };

export function splitWorkers(targets: ReadonlyArray<{ type?: unknown; url?: unknown }>, extensionIds: readonly string[]): SplitWorker[] {
  const counts = new Map<string, number>();

  for (const target of targets) {
    if (target.type !== "service_worker") continue;

    const url = String(target.url ?? "");
    if (!extensionIds.some((id) => url.startsWith(`chrome-extension://${id}/`))) continue;

    counts.set(url, (counts.get(url) ?? 0) + 1);
  }

  return [...counts].filter(([, count]) => count > 1).map(([url, count]) => ({ url, count }));
}

export function splitWorkerSentence(split: readonly SplitWorker[]): string {
  const named = split.map((s) => `${s.count} at ${s.url}`).join(", ");

  return `The browser runs more than one service worker for this extension's background (${named}). In that state chrome.* calls in the background throw "No SW" (seen after extension_dev {replace:true} relaunched a reused profile whose manifest had changed), so a listener this call reached may have done nothing while the answer reads ok.`;
}

export const SPLIT_WORKER_STEP =
  "Call extension_stop for this project, then extension_dev without replace, so the browser starts with one worker; extension_assert background-worker-booted fails while two run.";

/* @invariant TWO LIVE WORKERS AT ONE URL ARE NOT A HEALTHY BACKGROUND
 * (ledger 1697). After a replace on a reused profile Chrome kept a stale
 * service worker beside the registered one, every chrome.* call in the
 * background threw "No SW", and command replays, reloads and asserts all
 * answered ok. Any answer that vouches for the background reads the target
 * list first and carries this warning when a worker url is listed twice. */
export async function splitWorkerWarning(projectPath: string, browser: string): Promise<string | null> {
  if (!isChromiumFamily(browser)) return null;

  const port = (readReadyContract(projectPath, browser) as { cdpPort?: unknown } | null)?.cdpPort;
  if (typeof port !== "number") return null;

  const targets = await CDPClient.discoverTargets(port).catch(() => null);
  if (!targets) return null;

  const split = splitWorkers(targets, sessionGuestIdentity(projectPath, browser).expectedIds);

  return split.length > 0 ? `${splitWorkerSentence(split)} ${SPLIT_WORKER_STEP}` : null;
}

export async function withSplitWorkerWarning(raw: string, projectPath: string, browser: string): Promise<string> {
  const frame = parseFrameObject(raw);
  if (!frame) return raw;

  const warning = await splitWorkerWarning(projectPath, browser);
  if (!warning) return raw;

  addWarning(frame, warning);
  if (frame.ok !== true) frame.hint = SPLIT_WORKER_STEP;

  return actFrameJson(frame);
}
