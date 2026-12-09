// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { findSessionInfo } from "./process-manager";
import { evalTokenPresent } from "./session-paths";

/* @invariant AN ANSWER NAMES extension_eval AS A NEXT STEP ONLY WHEN THE
 * SESSION CAN EVALUATE (ledger 1853). A session this server recorded as
 * started without allowEval: true refuses every eval with E_EVAL_DISABLED,
 * so pointing there spends a round trip on a refusal known in advance. A
 * missing token on a session recorded with allowEval: true is a token still
 * pending, the same distinction extension_eval draws, and keeps the pointer;
 * so does a session with no record, which this server cannot judge.
 */
export function evalReachable(projectPath: string, browser: string): boolean {
  if (evalTokenPresent(projectPath, browser)) return true;

  const started = findSessionInfo(projectPath, browser);

  return started === undefined || started.allowEval === true;
}

export const EVAL_NEEDS_GRANT = "Running code in it needs a session started with allowEval: true.";
