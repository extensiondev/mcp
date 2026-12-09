// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import { contractPidState } from "../lib/contract-pids";
import { describeExtensionInvocation, resolveExtensionInvocation, runExtensionCli, type CliResult } from "../lib/exec";
import { nodeCheck } from "../lib/node-engine";
import {
  compareVersions,
  OUTPUT_JSON_FLOOR,
  outputFlagRefusalMessage,
  refusedTheOutputFlag,
} from "../lib/engine-version";
import { resolveEngineOverride } from "../lib/engine-override";
import { DEV_ENGINE_FLOOR, engineUpgradeCommand, projectEngineCheck, projectEngineValue, readProjectEngine } from "../lib/project-engine-check";
import { toMcpSpeak } from "../lib/act";
import { withoutParserQuote } from "../lib/manifest-path";
import { envelope, isEnvelope, okOrRefusal, type EnvelopeError } from "../lib/envelope";
import { oneHint } from "../lib/refusal-hints";
import {
  ambiguousSessionRefusal,
  liveProjectSessions,
  resolveSessionBrowser,
} from "../lib/session-browser";
import { isChromiumFamily, WEBKIT_FAMILY } from "../lib/browser-family";
import {
  readWebDriverSession,
  readWebDriverUnavailableReason,
  WebDriverClient,
  webdriverSessionEndedHint,
  webdriverSessionEndedMessage,
} from "../lib/webdriver";
import {
  detectSafariAutomation,
  safariAgentCheck,
} from "../lib/safari-automation";
import { readLogEvents, type LogQuery } from "./logs-filter";
import { environmentBrowsers, type EnvironmentBrowser } from "./detect-browsers";
import {
  readyContractPath,
  sessionArtifactsRootDir,
} from "../lib/session-paths";
import { readSessionCapabilities } from "../lib/session-capabilities";
import { readSessionReceipt } from "../lib/production-receipt";
import {
  productionDoctorHint,
  productionSessionChecks,
  spliceProductionLegs,
} from "../lib/doctor-production";
import { localMoment } from "../lib/device-wait";
import { loginCheck } from "../lib/login-check";
import { versionCheck } from "../lib/version-check";
import { readLastServerExit, serverLogPath, type LastServerExit } from "../lib/server-crash-log";
import { ruleDuration } from "../lib/time-rule";

import type { ReadyContract } from "../lib/types";

function serverLogRead(): { path: string; lastExit: LastServerExit | null } {
  return { path: serverLogPath(), lastExit: readLastServerExit() };
}

function lastExitSentence(serverLog: { path: string; lastExit: LastServerExit | null }): string {
  const last = serverLog.lastExit;
  if (!last) return "";

  const reason = last.reason.trim().replace(/[.;,:]*$/, ".");

  return ` The previous server (pid ${last.pid}, ${last.version}) ended at ${localMoment(last.at)}: ${reason} Its record is in ${serverLog.path}.`;
}

function readContractForDiagnosis(
  projectPath: string,
  browser: string,
): ReadyContract | null {
  try {
    const raw = fs.readFileSync(
      readyContractPath(projectPath, browser),
      "utf8",
    );

    return JSON.parse(raw) as ReadyContract;
  } catch {
    return null;
  }
}

function sightedContractBrowser(projectPath: string): string | null {
  let dirs: string[];

  try {
    dirs = fs.readdirSync(sessionArtifactsRootDir(projectPath));
  } catch {
    return null;
  }

  let best: { browser: string; mtimeMs: number } | null = null;

  for (const dir of dirs) {
    try {
      const stat = fs.statSync(readyContractPath(projectPath, dir));

      if (!best || stat.mtimeMs > best.mtimeMs) {
        best = { browser: dir, mtimeMs: stat.mtimeMs };
      }
    } catch {
    }
  }

  return best ? best.browser : null;
}

export const schema = {
  name: "extension_doctor",
  description:
    "Diagnose a dev session leg by leg, each with its remediation. Answers each check and value.capabilities (WebGPU, cross-origin isolation); with no projectPath, Node.js, the CLI, the template cache and the browsers a session can launch. extension_logs_read reads the extension's console.",
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: {
        type: "string",
        description:
          "Project root; omit for an environment check.",
      },
      browser: {
        type: "string",
        description:
          "Session browser; required when several run.",
      },
    },
  },
};

function browsersCheck(browsers: EnvironmentBrowser[]): {
  check: string;
  status: "pass" | "warn";
  detail: string;
  remediation?: string;
} {
  const found = browsers.filter((b) => b.found);
  const missing = browsers.filter((b) => !b.found);
  const missingWords = missing.map((b) => b.browser).join(", ");

  return {
    check: "browsers",
    status: found.length ? "pass" : "warn",
    detail: `${found.length ? `A session can launch ${found.length} ${found.length === 1 ? "browser" : "browsers"}` : "No browser a session can launch was found"}${missing.length ? `; not found: ${missingWords}` : ""}. value.browsers has each version and path.`,
    ...(missing.length
      ? {
          remediation: `Each missing entry in value.browsers carries its own remediation; ${found.length ? "a session runs on the browsers found without it" : "a session needs one of them first"}.`,
        }
      : {}),
  };
}

async function environmentPreflight(): Promise<string> {
  const checks: Array<{
    check: string;
    status: "pass" | "info" | "warn" | "fail";
    detail: string;
    remediation?: string;
  }> = [];

  const latest = versionCheck();
  checks.push(nodeCheck(process.versions.node));

  const { code, stdout, stderr } = await runExtensionCli(["--version"], {
    timeoutMs: 60_000,
  });
  const cliVersion = stdout.trim() || stderr.trim();
  const override = resolveEngineOverride();
  checks.push({
    check: "extension-cli",
    status: code === 0 ? "pass" : "fail",
    detail:
      code === 0
        ? `extension CLI resolvable (${cliVersion})${override ? ` from the engine override ${override.env}=${override.given}` : ""}`
        : override
          ? cliVersion || "extension CLI could not be resolved"
          : "extension CLI could not be resolved",
    remediation:
      code === 0
        ? undefined
        : override
          ? `Fix or unset ${override.env}; while it is set no other engine is used.`
          : "Install locally (npm i -D extension) or rely on npx; check network access to the npm registry.",
  });

  const cacheFile = path.join(
    os.homedir(),
    ".cache",
    "extension-js",
    "templates-meta.json",
  );
  const cacheExists = fs.existsSync(cacheFile);
  checks.push({
    check: "template-cache",
    status: cacheExists ? "pass" : "warn",
    detail: cacheExists
      ? `Template catalog cached at ${cacheFile}`
      : "Template catalog not cached yet (extension_templates_read will fetch it)",
  });

  const browsers = await environmentBrowsers();
  checks.push(browsersCheck(browsers));
  checks.push(loginCheck());
  checks.push(await latest);

  if (process.platform === "darwin") {
    const safariBinary = "/Applications/Safari.app/Contents/MacOS/Safari";
    const automation = await detectSafariAutomation(
      fs.existsSync(safariBinary) ? safariBinary : null,
    );
    checks.push(safariAgentCheck(automation));
  }

  const healthy = checks.every((c) => c.status !== "fail");
  const serverLog = serverLogRead();

  return envelope({
    ...okOrRefusal(healthy, () => unhealthyRefusal(checks).error),
    command: schema.name,
    status: healthy ? "healthy" : "unhealthy",
    value: { mode: "environment", checks, browsers, serverLog },
    hint: oneHint(healthy ? null : unhealthyRefusal(checks).hint, `Pass projectPath to diagnose a live session (extension_dev or extension_start) end-to-end.${lastExitSentence(serverLog)}`),
  });
}

/* @invariant AN UNHEALTHY DOCTOR ANSWER IS A REFUSAL WITH A CODE AND A NEXT
 * STEP, NOT `ok: false` WITH NO ERROR. The verdict stays what it was
 * (`ok: false`, status "unhealthy", the legs in value.checks): the tool
 * description promises a diagnosis leg by leg, and a caller that branches
 * on `ok` to learn whether the session is usable keeps working. What ledger
 * 912 adds is error.code E_UNHEALTHY, the failing legs by name in
 * error.message, and a hint sending the reader to each leg's detail and
 * remediation, which were always there and never pointed at. The hint is
 * the frame's own since ledger 1884.
 */
function unhealthyRefusal(checks: Array<{ check: string; status: string }>): { error: EnvelopeError; hint: string } {
  const failing = checks.filter((leg) => leg.status === "fail").map((leg) => leg.check);

  if (failing.length === 0) {
    return {
      error: { code: "E_UNHEALTHY", message: "The session did not pass, though no single check is marked as failed." },
      hint: "Read detail and remediation on each check in value.checks that is not pass, do what they say, then call extension_doctor again.",
    };
  }

  return {
    error: { code: "E_UNHEALTHY", message: `${failing.length} of ${checks.length} checks failed: ${failing.join(", ")}.` },
    hint: `value.checks says what is wrong with ${failing.join(", ")} in detail and what to do in remediation. Do that, then call extension_doctor again.`,
  };
}

function safeStringify(value: unknown): string {
  try {
    const text = JSON.stringify(value);

    return text ?? String(value);
  } catch {
    return String(value);
  }
}

/* @invariant AN ERROR A POPUP COPY IN A TAB LOGGED IS THE HARNESS'S, NOT THE
 * EXTENSION'S. A copy of the popup that extension_screenshot rendered in a
 * tab counted itself as the active tab, logged "Cannot access contents of
 * url" for its own page, and runtime-errors failed the extension for it
 * (ledger 1650). On Chromium the real popup is no tab, so a popup-context
 * event that carries a tabId came from a copy in a tab: it is shown as
 * harness-errors, a warning, and runtime-errors leaves it out.
 */
function loggedByPopupCopy(event: unknown, browser: string): boolean {
  const ev = event as { context?: unknown; tabId?: unknown };

  return isChromiumFamily(browser) && ev?.context === "popup" && typeof ev.tabId === "number";
}

export function recentErrorLogs(
  projectPath: string,
  browser: string,
  max = 5,
  query: Omit<LogQuery, "level"> = {},
  window: { fromMs?: number; beforeMs?: number } = {},
  source: "extension" | "harness" = "extension",
): string[] {
  const errs: string[] = [];

  for (const event of readLogEvents(projectPath, browser, {
    ...query,
    level: "error",
  })) {
    const at = Number((event as { timestamp?: unknown }).timestamp);

    if (Number.isFinite(at)) {
      if (window.fromMs !== undefined && at < window.fromMs) continue;
      if (window.beforeMs !== undefined && at >= window.beforeMs) continue;
    } else if (window.beforeMs !== undefined) {
      continue;
    }

    if (loggedByPopupCopy(event, browser) !== (source === "harness")) continue;

    const ev = event as {
      messageParts?: unknown[];
      errorName?: string;
      stack?: string;
      args?: unknown[];
      message?: string;
      text?: string;
    };
    const parts = Array.isArray(ev.messageParts)
      ? ev.messageParts
      : Array.isArray(ev.args)
        ? ev.args
        : null;
    let msg = parts
      ? parts.map((p) => (typeof p === "string" ? p : safeStringify(p))).join(" ")
      : ev.message || ev.text || "";
    if (!msg && ev.errorName) msg = ev.stack ? `${ev.errorName}: ${ev.stack}` : ev.errorName;

    msg = msg.replace(/\s+/g, " ").trim();
    if (msg) errs.push(msg.slice(0, 300));
  }

  return [...new Set(errs)].slice(-max);
}

function capabilityProbeChecks(parsed: unknown): unknown {
  if (!isEnvelope(parsed)) return parsed;

  const value = parsed.value;
  if (Array.isArray(value)) return value;

  return (value as { checks?: unknown } | null)?.checks;
}

interface DoctorCheck {
  check: string;
  status: string;
  detail?: string;
  remediation?: string;
}

const CONTROL_OFF_BY_CHOICE =
  /\brefused: control is off in the session that answered\b/i;

function reconcileRelaunchedBrowser(
  checks: DoctorCheck[],
  contract: ReadyContract | null,
  session: { projectPath: string; browser: string },
): boolean {
  const exitedLeg = checks.find(
    (leg) =>
      leg.check === "browser" &&
      leg.status === "fail" &&
      /\bexited\b/i.test(String(leg.detail ?? "")),
  );
  if (!exitedLeg) return false;

  const executorAnswered = checks.some(
    (leg) => leg.check === "executor" && leg.status === "pass",
  );
  const browserState = contractPidState(session.projectPath, session.browser, contract, "browser");
  const browserAlive = browserState !== null && browserState !== "dead";
  if (!executorAnswered && !browserAlive) return false;

  exitedLeg.status = "warn";
  exitedLeg.detail = `${exitedLeg.detail ?? "browser exited"}. ${
    browserAlive
      ? `The browser pid the launcher recorded (${contract?.browserPid}) is alive`
      : "The executor answered a probe after that exit"
  }, so the session is live and the recorded exit was an earlier process: Firefox hands a fresh profile to a relaunched process and the first one exits 0.`;

  exitedLeg.remediation =
    "Nothing to do. If a later call finds the session unreachable, extension_stop and extension_dev again.";

  return true;
}

type ReadOnlyStarter = "extension_dev" | "cli";

interface ReadOnlyWording {
  startedBy: ReadOnlyStarter;
  remediation: string;
  hint: string;
}

const READ_ONLY_VERBS =
  "logs, inspect, wait and doctor all work, while storage, reload, open, dom_snapshot and eval stay locked";

function readOnlyWording(projectPath: string, browser: string): ReadOnlyWording {
  const session = liveProjectSessions(projectPath).find(
    (live) => live.browser === browser,
  );

  if (session?.source === "registry") {
    return {
      startedBy: "extension_dev",
      remediation:
        "Nothing failed. To unlock the control verbs, call extension_dev again without allowControl: false (allowEval: true for eval as well) plus replace: true, which stops this session first; a plain second call is refused so the session does not fork.",
      hint: `This session is read-only because it was started with allowControl: false, not because anything is wrong: ${READ_ONLY_VERBS}.`,
    };
  }

  const rerun = `npx extension dev --browser ${browser} --allow-control`;

  return {
    startedBy: "cli",
    remediation: `Nothing failed. This session was started from the shell, not by extension_dev, and the CLI leaves control off unless --allow-control is given. To unlock the control verbs, stop it in its own terminal and rerun it with the same arguments plus --allow-control (${rerun}; add --allow-eval for extension_eval), which keeps the person's own window and terminal. extension_dev with replace: true also works, but it stops the browser the person is using and starts one this server owns, so only take that route when the person asks for it.`,
    hint: `This session is read-only because the CLI started it without --allow-control, not because anything is wrong: ${READ_ONLY_VERBS}. Rerun ${rerun} to unlock them.`,
  };
}

function controlOffByChoiceLeg(checks: DoctorCheck[]): DoctorCheck | null {
  return (
    checks.find(
      (leg) =>
        leg.check === "control-channel" &&
        leg.status === "fail" &&
        typeof leg.detail === "string" &&
        CONTROL_OFF_BY_CHOICE.test(leg.detail),
    ) ?? null
  );
}

function compileFailureNextStep(code: string | undefined): string {
  return code === "compile_failed"
    ? "The compiler failed outside a module (a plugin hook or extension.config.js threw), which the dev server's watcher does not recover from. Fix the cause, then call extension_dev with replace: true (or extension_stop, then extension_dev)."
    : 'The build failed. Fix the reported error and save: the dev server recompiles, and extension_wait with for: "rebuild" answers once the compile lands and the browser launches.';
}

function blockExecutorLeg(checks: DoctorCheck[], code: string | undefined): void {
  const leg = checks.find((entry) => entry.check === "executor" && entry.status !== "pass");
  if (!leg) return;

  leg.status = "skip";
  leg.detail = `blocked by runtime-errors: the session recorded status: error${code ? ` (${code})` : ""}, so no browser runs the extension and no executor will attach until a compile lands.`;
  leg.remediation = compileFailureNextStep(code);
}

/* @invariant A DOCTOR THAT DID NOT ANSWER SAYS WHY FROM WHAT THE SERVER
 * KNOWS, NEVER BY GUESS. Ledger 1731: a doctor stopped at its budget while
 * npx was still fetching this server's pinned engine answered "the
 * project's local install may predate it" on a project with no local
 * install. A stop names the budget or the signal and the engine that ran;
 * the stale engine sentence is said only when the project's own engine
 * reports a version under the doctor floor, and names that version.
 */
const DOCTOR_BUDGET_MS = 30_000;

interface DoctorCliFailure {
  message: string;
  hint: string;
  engine: string;
  stopped?: string;
}

function doctorCliFailure(projectPath: string, run: CliResult): DoctorCliFailure {
  const engine = describeExtensionInvocation(projectPath);
  const invocation = resolveExtensionInvocation(projectPath);
  const fetching = invocation.prefixArgs.find((arg) => /^extension@/.test(arg));
  const local = readProjectEngine(projectPath)?.version ?? null;
  const stopped = run.timedOut
    ? `stopped by this server after its ${ruleDuration(DOCTOR_BUDGET_MS)} budget`
    : run.signal
      ? `killed by ${run.signal}`
      : undefined;

  if (stopped) {
    return {
      message: `extension doctor was ${stopped} before it answered; the engine was ${engine}.`,
      engine,
      stopped,
      hint: fetching
        ? `${fetching} is not in the npm cache yet, so this call spent its time on the first fetch of the engine. Call extension_doctor again once that fetch lands; an extension_dev or extension_build of this project fetches the same engine.`
        : "The doctor was stopped, not refused: call extension_doctor again. If it stops again with the engine already installed, the engine hangs; extension_logs_read with this projectPath shows the session's last lines.",
    };
  }

  const exited = run.stderr.trim() || `extension exited with code ${run.code} and printed nothing`;

  if (local && (compareVersions(local, OUTPUT_JSON_FLOOR.doctor) ?? 0) < 0) {
    return {
      message: exited,
      engine,
      hint: `The project's own engine is extension ${local}, older than ${OUTPUT_JSON_FLOOR.doctor}, the first that answers doctor, and older than ${DEV_ENGINE_FLOOR}, the first extension_start and extension_dev run. Upgrade it with \`${engineUpgradeCommand(projectPath)}\`, then call extension_doctor again.`,
    };
  }

  return {
    message: exited,
    engine,
    hint: `The engine (${engine}) failed before it answered. Call extension_doctor with no projectPath to check node and the engine install, then read this project's log with extension_logs_read.`,
  };
}

export async function handler(args: {
  projectPath?: string;
  browser?: string;
}): Promise<string> {
  if (!args.projectPath) {
    return environmentPreflight();
  }

  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const projectPath = args.projectPath;
  const resolved = resolveSessionBrowser(projectPath, args.browser);
  const browser =
    resolved.source === "fallback"
      ? (sightedContractBrowser(projectPath) ?? resolved.browser)
      : resolved.browser;
  const engineFields = projectEngineValue(projectPath);
  const engine = projectEngineCheck(projectPath);

  if (engine?.status === "fail") {
    return envelope({
      ok: false,
      command: schema.name,
      status: "unhealthy",
      error: {
        code: "E_UNHEALTHY",
        message: `1 of 1 checks failed: ${engine.check}.`,
      },
      value: { browser, ...engineFields, checks: [engine] },
      hint: "No engine was spawned: the engine override is set but names no bin, so the session could not be diagnosed. Fix or unset it as value.checks says in remediation, then call extension_doctor again.",
    });
  }

  const run = await runExtensionCli(
    ["doctor", projectPath, "--browser", browser, "--output", "json"],
    { cwd: projectPath, timeoutMs: DOCTOR_BUDGET_MS },
  );
  const { code, stdout, stderr } = run;

  if (refusedTheOutputFlag(stderr ?? "")) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "engine-too-old",
      error: {
        code: "E_ENGINE_TOO_OLD",
        name: "CliError",
        message: await outputFlagRefusalMessage("doctor", "doctor", projectPath),
      },
      hint: "Until then, extension_logs_read without follow still reads this project's log file, and the session's ready.json still records how the last build ended.",
    });
  }

  const out = stdout.trim();

  try {
    const parsed = JSON.parse(out);
    const probed = capabilityProbeChecks(parsed);
    if (!Array.isArray(probed)) throw new Error("not a check array");

    let checks = probed as DoctorCheck[];
    const readOnlyLeg = controlOffByChoiceLeg(checks);

    for (const check of checks) {
      if (typeof check.detail === "string") {
        check.detail = toMcpSpeak(check.check === "peer-rspack" ? withoutParserQuote(check.detail, path.join(projectPath, "package.json")) : check.detail);
      }

      if (typeof check.remediation === "string") {
        check.remediation = toMcpSpeak(check.remediation);
      }
    }

    let healthy = code === 0;
    const contract = readContractForDiagnosis(projectPath, browser);
    const receipt = readSessionReceipt(projectPath, browser);
    const production =
      receipt.kind === "production" &&
      !checks.some((leg) => leg.check === "ready-contract" && leg.status === "pass")
        ? receipt
        : null;

    if (production) {
      checks = spliceProductionLegs(checks, await productionSessionChecks(projectPath, browser, production));
      healthy = !checks.some((leg) => leg.status === "fail");
    }

    const relaunched = reconcileRelaunchedBrowser(checks, contract, { projectPath, browser });

    if (relaunched) {
      healthy = !checks.some((leg) => leg.status === "fail");
    }

    if (contract?.status === "error" && !relaunched) {
      healthy = false;
      const browserExited =
        contract.code === "browser_exited" ||
        contract.browserExitCode !== undefined;
      const detail = browserExited
        ? `The ${browser} browser for this session exited unexpectedly${
            contract.browserExitCode != null
              ? ` (exit code ${contract.browserExitCode})`
              : ""
          }; the extension may have been rejected or the browser crashed. The session cannot be driven.`
        : contract.errors && contract.errors.length
          ? contract.errors.join("; ")
          : contract.message ||
            "The dev session recorded status: error in ready.json.";
      checks.push({
        check: "runtime-errors",
        status: "fail",
        detail: toMcpSpeak(detail),
        remediation: browserExited
          ? "Read extension_logs_read and the session log for the rejection cause, call extension_stop to clean up, then relaunch."
          : compileFailureNextStep(contract.code),
      });

      if (!browserExited) blockExecutorLeg(checks, contract.code);
    } else {
      const errs = recentErrorLogs(projectPath, browser);

      if (errs.length) {
        healthy = false;
        checks.push({
          check: "runtime-errors",
          status: "fail",
          detail: `${errs.length} distinct error-level log message(s) in this run, any context, any time since it started (up to 5 shown): ${errs.join(" | ")}`,
          remediation:
            "Error-level events were logged this run; read them with extension_logs_read (level: 'error') to see which context and when. A chrome.* API called without its permission is a common cause: extension_manifest_validate catches a permission MISSING FROM permissions[], but it does not model host-permission scope (e.g. webRequest with no matching host_permissions) or gesture requirements (e.g. activeTab without a user gesture), so a valid:true there does not rule those out.",
        });
      }
    }

    if (contract?.status !== "error" || relaunched) {
      const copied = recentErrorLogs(projectPath, browser, 5, {}, {}, "harness");

      if (copied.length) {
        checks.push({
          check: "harness-errors",
          status: "warn",
          detail: `${copied.length} distinct error-level log message(s) came from a copy of the popup rendered in a tab, not from the real popup, so they do not count against the extension: a copy counts itself as the active tab, and host calls on it fail there (up to 5 shown): ${copied.join(" | ")}`,
          remediation: 'Close the copy with extension_open close: true and its targetId (extension_dom_snapshot listTargets: true lists it), and read the real popup with extension_open surface: "popup", toolbarClick: true and observe: true.',
        });
      }
    }

    if (engine) checks.push(engine);

    if (WEBKIT_FAMILY.has(browser)) {
      const info = readWebDriverSession(projectPath, browser);
      const client = info ? new WebDriverClient(info) : null;
      const alive = client ? await client.alive() : false;
      const ended = client && !alive ? (await client.liveness()) === "session-ended" : false;
      if (info && !alive) healthy = false;

      checks.push({
        check: "safari-window",
        status: info ? (alive ? "pass" : "fail") : "skip",
        detail: info
          ? alive
            ? `Safari automation window recorded by the dev session (safaridriver on port ${info.port}, session ${info.sessionId})`
            : ended
              ? webdriverSessionEndedMessage(info, browser)
              : `ready.json records a Safari automation session on port ${info.port}, but it no longer answers: the window or the driver is gone`
          : (() => {
              const reason = readWebDriverUnavailableReason(projectPath, browser);

              return reason
                ? `the dev session opened no safaridriver session: ${reason}; page-world eval and open by url use the bridge, and everything else already does`
                : "no safaridriver session recorded; page-world eval and open by url use the bridge, and everything else already does";
            })(),
        ...(info && !alive
          ? {
              remediation: ended
                ? webdriverSessionEndedHint(browser)
                : "Stop and restart extension_dev --browser=safari; the session that recorded the window opens it again on the first package.",
            }
          : {}),
      });
    }

    const failures = checks.filter((leg) => leg.status === "fail");
    const readOnly =
      readOnlyLeg !== null && failures.length === 1 && failures[0] === readOnlyLeg;

    const wording =
      readOnly && readOnlyLeg ? readOnlyWording(projectPath, browser) : null;

    if (readOnlyLeg && wording) {
      readOnlyLeg.status = "warn";
      readOnlyLeg.detail = `read-only by choice: ${readOnlyLeg.detail}`;
      readOnlyLeg.remediation = wording.remediation;
    }

    const capabilitiesRead = await readSessionCapabilities(projectPath, browser);

    return envelope({
      ...okOrRefusal(healthy || readOnly, () => unhealthyRefusal(checks).error),
      command: schema.name,
      status: healthy ? "healthy" : readOnly ? "read-only" : "unhealthy",
      value: {
        browser,
        ...engineFields,
        ...(wording ? { readOnly: true, startedBy: wording.startedBy } : {}),
        ...(production ? { sessionCommand: production.verb } : {}),
        checks,
        capabilities: capabilitiesRead.capabilities,
        ...(capabilitiesRead.capabilities
          ? {}
          : { capabilitiesReason: capabilitiesRead.reason }),
        serverLog: serverLogRead(),
      },
      hint: oneHint(healthy || readOnly ? null : unhealthyRefusal(checks).hint, wording ? wording.hint : production ? productionDoctorHint(production) : null),
    });
  } catch {
    const cliReport = toMcpSpeak(out).trim().slice(0, 4000);
    const failure = doctorCliFailure(projectPath, run);

    return envelope({
      ok: false,
      command: schema.name,
      status: "cli-failed",
      error: {
        code: "E_CLI",
        name: "CliError",
        message: toMcpSpeak(failure.message),
      },
      value: {
        browser,
        engine: failure.engine,
        ...(failure.stopped ? { stopped: failure.stopped } : {}),
        ...(cliReport ? { cliReport } : {}),
      },
      hint: cliReport
        ? "cliReport is the doctor's own output, unparsed: read the failing checks and remediations there."
        : failure.hint,
    });
  }
}
