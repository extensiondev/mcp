// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { AsyncLocalStorage } from "node:async_hooks";

const signals = new AsyncLocalStorage<AbortSignal>();

/* @invariant A CALL THE CLIENT GAVE UP ON WAITS FOR NOTHING AND STARTS NO
 * ACT. A client that cancels a request, or times it out (the v2 SDK client
 * sends notifications/cancelled after 60 seconds unless the caller asked for
 * more), already told its caller the call failed, so nothing this server
 * still does for that call can be read by anyone. The request's abort signal
 * rides the call here: a wait raced against it ends the moment it fires, and
 * every place that would start a gated act after a wait reads callCanceled
 * first. A call with no signal (a test, the hosted lane's own dispatch) is
 * never canceled.
 */
export function withCallSignal<T>(signal: AbortSignal | undefined, run: () => T): T {
  return signal ? signals.run(signal, run) : run();
}

export function callCanceled(): boolean {
  return signals.getStore()?.aborted === true;
}

export async function unlessCanceled<T>(pending: Promise<T>): Promise<T | undefined> {
  const signal = signals.getStore();
  if (!signal) return pending;
  if (signal.aborted) return undefined;

  let stop = (): void => undefined;
  const canceled = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
  });

  try {
    return await Promise.race([pending, canceled]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
