// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { captureRdpTab, type CaptureOutcome, type CaptureSize } from "./capture";
import { settleWaitWithin } from "./element-list";
import { outcomeClock } from "./outcome-clock";
import { rdpEvaluateInParentProcess } from "./rdp";
import { ruleDuration } from "./time-rule";

export const QUIET_GAP_MS = 100;
const LOAD_POLL_MS = 50;

export type SettledCapture = {
  outcome: CaptureOutcome;
  loaded: boolean | null;
  quiet: boolean;
  pictures: number;
  waitedMs: number;
};

function loadedExpression(browsingContextId: number, waitMs: number): string {
  return `(async () => {
  const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const loading = () => {
    const context = BrowsingContext.get(${browsingContextId});
    if (!context) return null;
    const progress = context.webProgress;
    return Boolean(progress && progress.isLoadingDocument);
  };
  let state = loading();
  for (let waited = 0; state === true && waited < ${waitMs}; waited += ${LOAD_POLL_MS}) {
    await new Promise((resolve) => setTimeout(resolve, ${LOAD_POLL_MS}));
    state = loading();
  }
  return { outcome: state === null ? "gone" : state ? "loading" : "loaded" };
})()`;
}

async function contextLoaded(port: number, browsingContextId: number, waitMs: number): Promise<boolean | null> {
  try {
    const read = await rdpEvaluateInParentProcess(port, { expression: loadedExpression(browsingContextId, waitMs), timeoutMs: waitMs + 2_000 });
    const said = read.ok ? (read.value as { outcome?: unknown } | null)?.outcome : null;

    return said === "loaded" ? true : said === "loading" ? false : null;
  } catch {
    return null;
  }
}

/* @invariant A SURFACE THIS CALL OPENED IS CAPTURED ONCE IT SETTLES, NOT AT
 * FIRST PAINT. A Firefox popup opened as a tab copy was captured before its
 * script had read storage, so its switches showed off while storage held
 * them on, and the same call a few seconds later drew them on (ledger 1986).
 * The capture waits for the document's load to end, read in Firefox's parent
 * process, then takes pictures QUIET_GAP_MS apart until two match, each wait
 * bounded by the observe budget. A page already open is never waited on.
 */
export async function captureGeckoSettled(port: number, browsingContextId: number, size: CaptureSize, timeoutMs: number): Promise<SettledCapture> {
  const budgetMs = settleWaitWithin(timeoutMs);
  const started = outcomeClock.now();
  const loaded = await contextLoaded(port, browsingContextId, budgetMs);
  const quietFrom = outcomeClock.now();
  let last = await captureRdpTab(port, browsingContextId, size, timeoutMs);
  let pictures = 1;

  while (last.ok && outcomeClock.now() - quietFrom < budgetMs) {
    await outcomeClock.sleep(QUIET_GAP_MS);
    const next = await captureRdpTab(port, browsingContextId, size, timeoutMs);
    pictures += 1;
    if (!next.ok) break;

    const same = next.png.equals(last.png);
    last = next;
    if (same) return { outcome: last, loaded, quiet: true, pictures, waitedMs: outcomeClock.now() - started };
  }

  return { outcome: last, loaded, quiet: false, pictures, waitedMs: outcomeClock.now() - started };
}

export function settledNote(surface: string, settled: SettledCapture, timeoutMs: number): string {
  const name = surface.replace("-", " ");
  const load = settled.loaded === true ? "its page had loaded and " : settled.loaded === false ? "its page was still loading after the wait, and " : "";
  const budget = ruleDuration(settleWaitWithin(timeoutMs), { sentence: true });

  return settled.quiet
    ? `This call opened the ${name}, so it captured once ${load}two pictures ${QUIET_GAP_MS} ms apart matched (${settled.pictures} taken, ${settled.waitedMs} ms), not at first paint, so state the page sets after it paints (such as a read of storage) is drawn.`
    : `This call opened the ${name} and ${load}its picture was still changing after ${budget} (${settled.pictures} taken), so this is the last picture, which may miss state the page sets later; the ${name} is open now, and the same call again captures it as it is.`;
}
