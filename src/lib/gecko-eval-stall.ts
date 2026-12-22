// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";

import { actFrameJson } from "./act";
import { isGeckoFamily } from "./browser-family";
import { envelope } from "./envelope";
import { EXTENSION_PAGE_CONTEXTS } from "./extension-surfaces";
import { parseFrameObject } from "./frame-json";
import { geckoManifestVersion } from "./gecko-no-scripting";
import { rdpListAddons } from "./rdp";
import { RDP_PORT_ERROR_NEXT_STEP } from "./rdp-port-notes";
import { actionsPath } from "./session-paths";
import { readReadyContract } from "./stop-ended";
import { ruleDuration } from "./time-rule";

const PROBE_STEP_MS = 500;
const ACTIONS_TAIL_BYTES = 64 * 1024;

type Probe = { answers: true } | { answers: false; refused: boolean; why: string };

export interface GeckoEvalRoute {
  projectPath: string;
  browser: string;
  context: string;
  budgetMs?: number;
}

function debuggerPort(route: GeckoEvalRoute): number | null {
  if (!isGeckoFamily(route.browser)) return null;
  if (route.context !== "background" && !EXTENSION_PAGE_CONTEXTS.includes(route.context)) return null;
  if (geckoManifestVersion(route.projectPath, route.browser) !== 3) return null;

  const port = readReadyContract(route.projectPath, route.browser)?.rdpPort;

  return typeof port === "number" && port > 0 ? port : null;
}

async function probeDebugger(port: number): Promise<Probe> {
  try {
    await rdpListAddons(port, { timeoutMs: PROBE_STEP_MS });

    return { answers: true };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);

    return { answers: false, refused: /ECONNREFUSED/.test(why), why };
  }
}

function documentWords(context: string): string {
  return context === "background" ? "background" : `${context} document`;
}

function debuggerUnresponsive(route: GeckoEvalRoute, port: number, why: string, startedAt: number): string {
  const where = documentWords(route.context);

  return envelope({
    ok: false,
    command: "extension_eval",
    status: "debugger-unresponsive",
    error: {
      code: "E_RDP",
      name: "DebuggerUnresponsive",
      message: `A Firefox MV3 ${where} forbids the bridge's in-page eval, so the engine evaluates it over the Firefox debugger on port ${port} (the session's ready.json rdpPort), and that debugger did not answer: ${why}. This server stopped the eval ${Date.now() - startedAt} ms in rather than wait out ${ruleDuration(route.budgetMs ?? 30_000, { sentence: true })}; the expression did not reach the ${where} through it.`,
      retry: "no",
    },
    hint: `The debugger is the only route into this ${where} on Firefox. extension_doctor says whether the browser is still up; ${RDP_PORT_ERROR_NEXT_STEP}.`,
  });
}

interface ActionLine {
  ts?: string;
  op?: string;
  principal?: string;
  ok?: boolean;
  durationMs?: number;
  errorName?: string;
}

function bridgeLineSince(route: GeckoEvalRoute, startedAt: number): ActionLine | null {
  const file = actionsPath(route.projectPath, route.browser);
  let text: string;

  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, "r");
    const length = Math.min(size, ACTIONS_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    fs.closeSync(fd);
    text = buffer.toString("utf8");
  } catch {
    return null;
  }

  const lines = text.split("\n").reverse();

  for (const line of lines) {
    let entry: ActionLine;

    try {
      entry = JSON.parse(line) as ActionLine;
    } catch {
      continue;
    }

    if (entry.op !== "eval" || entry.principal !== "controller") continue;
    if (Date.parse(String(entry.ts)) < startedAt - 1_000) return null;

    return entry;
  }

  return null;
}

function bridgeClause(route: GeckoEvalRoute, startedAt: number): string {
  const line = bridgeLineSince(route, startedAt);
  const controlPort = readReadyContract(route.projectPath, route.browser)?.controlPort;
  const channel = typeof controlPort === "number" ? `the control bridge on port ${controlPort}` : "the control bridge";

  if (!line) {
    return `${channel} logged no answer to this eval in actions.ndjson, so the wait may have been on it or on`;
  }

  if (line.ok === true) return `${channel} answered it (actions.ndjson), and the engine then waited on`;

  return `the control bridge refused it in ${line.durationMs ?? "?"} ms (${line.errorName ?? "failed"}), so the engine went on to`;
}

function probeClause(probe: Probe): string {
  if (probe.answers) return "A probe now gets an answer from that debugger, so it stalled on a later request: the add-on's watcher or the evaluation itself.";
  if (probe.refused) return `Nothing listens on that port now: ${probe.why}.`;

  return `A probe now gets no answer from it either: ${probe.why}.`;
}

async function namedTimeout(raw: string, route: GeckoEvalRoute, port: number, startedAt: number): Promise<string> {
  const frame = parseFrameObject(raw);
  if (!frame || frame.status !== "cli-timeout" || !frame.error) return raw;

  const where = documentWords(route.context);
  const probe = await probeDebugger(port);

  frame.error.message = `The extension CLI gave no answer past the eval's ${ruleDuration(route.budgetMs ?? 30_000, { sentence: true })} timeout, so this server stopped it. What it waited on: ${bridgeClause(route, startedAt)} the Firefox debugger on port ${port} (the session's ready.json rdpPort), the engine's only route into a Firefox MV3 ${where}. ${probeClause(probe)} The expression may have run if the debugger stalled after it was sent; read the state it changes before repeating it.`;
  frame.hint = `extension_doctor says whether the browser is still up; ${RDP_PORT_ERROR_NEXT_STEP}.`;

  return actFrameJson(frame);
}

export async function evalWatchingGeckoDebugger(
  route: GeckoEvalRoute,
  run: (signal?: AbortSignal) => Promise<string>,
): Promise<string> {
  const port = debuggerPort(route);
  if (port === null) return run();

  const startedAt = Date.now();
  const stop = new AbortController();
  const answer = run(stop.signal);
  const first = await Promise.race([
    answer.then((raw) => ({ raw })),
    probeDebugger(port).then((probe) => ({ probe })),
  ]);

  if ("probe" in first && !first.probe.answers && !first.probe.refused) {
    stop.abort();
    void answer.catch(() => {});

    return debuggerUnresponsive(route, port, first.probe.why, startedAt);
  }

  return namedTimeout("raw" in first ? first.raw : await answer, route, port, startedAt);
}
