// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import {
  LAUNCH_BROWSER,
  PROJECT_PATH,
} from "../lib/common-schema";
import {
  browserProfileRootDir,
  engineProjectRoot,
  profileRemediation,
} from "../lib/session-paths";
import { pollBootVerdict,
  bootFailureHint,
  bootFailureMessage,
} from "../lib/boot-verdict";
import { engineLaunchNotes } from "../lib/legacy-stdout";
import { devEngineVerdict, type DevEngineVerdict } from "../lib/project-engine-check";
import { isDeadContractCode, stopFailedBoot } from "../lib/boot-failed-stop";
import {
  profileCarryoverBeforeLaunch,
  profileReusedAt,
  reusedProfileNote,
} from "../lib/profile-carryover";
import { envelope } from "../lib/envelope";
import {
  describeExtensionInvocation,
  spawnExtensionCli,
  type SpawnedCli,
  spawnFailedEnvelope,
} from "../lib/exec";
import {
  registerSession,
  removeSession,
  removeSessionMarker,
} from "../lib/process-manager";
import {
  contractBoundPort,
  contractControlState,
} from "../lib/session-browser";
import { guardSameBrowserSession } from "../lib/same-browser-session";
import { IDLE_MINUTES_SCHEMA, armSessionIdle, idleSentence, resolveIdleMinutes } from "../lib/session-idle";
import { FIRST_RUN_NOTE } from "../lib/session-starting";
import { toolListed } from "../lib/tool-policy";
import { handRunCommand, handRunSentence } from "../lib/store-md-toolchain";
import { THEME_READY_SAYS, newTabNoteFor, themeStartStep } from "../lib/theme-session";
import { sessionInstallGate } from "../lib/project-install";
import { handler as waitHandler } from "./wait";
import { handler as logsHandler } from "./logs";
import {
  LAUNCH_FLAG_SCHEMA,
  headlessHint,
  headlessLaunch,
  hiddenBrowserUi,
  hiddenBrowserUiHint,
  launchFlagArgs,
  type LaunchFlagArgs,
} from "../lib/launch-flags";
import { mediaPermissionFor, mediaPermissionHint } from "../lib/media-permission";
import { geckoSocketLaunch } from "../lib/gecko-socket-process";
import { declaresDebugger } from "../lib/project-manifest";
import { firefoxConfigFact } from "../lib/firefox-config-prefs";
import {
  SAFARI_DEV_OPTION_SCHEMA,
  isSafariTarget,
  safariDevOptionArgs,
  safariDevOptionRefusal,
  type SafariDevOptionArgs,
} from "../lib/safari-dev-options";
import { safariSigningFrame } from "../lib/safari-signing";
import { safariNotAttachedHint } from "../lib/safari-app-stage";
import { safariEnableFrame, type SafariEnableValue } from "../lib/safari-enable-read";
import { droppedRuntimePages } from "../lib/dropped-runtime-pages";
import { declaredToolbarButton } from "../lib/gecko-toolbar-click";
import { declaresSidePanel } from "../lib/side-panel-click";
import { engineBrowserName, isChromiumFamily, isGeckoFamily } from "../lib/browser-family";
import { geckoManifestVersion } from "../lib/gecko-no-scripting";
import { teamUnknownToXcodeRefusal } from "../lib/xcode-teams";
import { safariStartingUrlWarning } from "../lib/safari-session-notes";
import {
  CONTROL_PORT_KEPT_NOTE,
  NO_ATTACH_DIAGNOSIS_NOTE,
  REBUILD_NOT_REACHING_NOTE,
  observedNotAttachedRelay,
  browserUpNotAttachedRelay,
  withoutWhatTheHintSays,
} from "../lib/compiled-not-attached";
import { reportProgress } from "../lib/call-progress";
import { devOverProductionNote, productionBuildAt } from "../lib/build-type";

export const schema = {
  name: "extension_dev",
  description:
    "Run the dev build in a browser with hot reload while it is edited. Answers ready.status; ready.status \"ready\" means nothing else to call. Pick extension_start for the build as it ships; extension_open acts inside this session. extension_reload forces a reload, extension_wait waits for a rebuild and extension_stop ends the session. Safari needs macOS.",
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: PROJECT_PATH,
      browser: LAUNCH_BROWSER,
      port: {
        type: "number",
        description: "Dev server port; 0 picks a free one.",
      },
      noBrowser: {
        type: "boolean",
        default: false,
        description: "Dev server only, no browser.",
      },
      polyfill: {
        type: "boolean",
        default: false,
        description: "Cross-browser polyfill.",
      },
      ...LAUNCH_FLAG_SCHEMA,
      ...SAFARI_DEV_OPTION_SCHEMA,
      replace: {
        type: "boolean",
        default: false,
        description:
          "Replace this project's session; else refused.",
      },
      allowControl: {
        type: "boolean",
        default: true,
        description:
          "Control channel for the bridge verbs.",
      },
      wait: {
        type: "boolean",
        default: true,
        description:
          "Wait up to 45s for ready.",
      },
      allowEval: {
        type: "boolean",
        default: false,
        description:
          "Enable extension_eval; implies allowControl.",
      },
      ...IDLE_MINUTES_SCHEMA,
    },
    required: ["projectPath"],
  },
};

function firefoxMv3ContentEvalNote(projectPath: string, browser: string): string {
  if (!isGeckoFamily(browser) || geckoManifestVersion(projectPath, browser) !== 3) return "";

  return ' (context "content" is refused on Firefox MV3, whose policy forbids eval of a string in the content-script world; context "page" with the same url reads the same DOM)';
}

export async function handler(
  args: {
    projectPath: string;
    browser?: string;
    port?: number;
    noBrowser?: boolean;
    polyfill?: boolean;
    replace?: boolean;
    allowControl?: boolean;
    allowEval?: boolean;
    wait?: boolean;
    idleMinutes?: number;
  } & LaunchFlagArgs &
    SafariDevOptionArgs,
): Promise<string> {
  const browser = args.browser ?? "chrome";

  const safariRefusal = safariDevOptionRefusal(schema.name, browser, args);
  if (safariRefusal) return safariRefusal;

  const teamRefusal = await teamUnknownToXcodeRefusal(schema.name, browser, args.developmentTeam);
  if (teamRefusal) return teamRefusal;

  let engineVerdict = devEngineVerdict(args.projectPath);
  if (engineVerdict?.kind === "too-old") return engineTooOldAnswer(args.projectPath, browser, engineVerdict);

  const guard = await guardSameBrowserSession({
    tool: schema.name,
    projectPath: args.projectPath,
    browser,
    replace: args.replace,
    hazard: `a second ${browser} session would overwrite them; the engine refuses one too.`,
    replacing: "the new one",
  });
  if ("refusal" in guard) return guard.refusal;

  const { replaced } = guard;

  const allowControl = args.allowControl !== false || Boolean(args.allowEval);
  const carryover = profileCarryoverBeforeLaunch(
    args.projectPath,
    browser,
    args.profile,
  );
  let profileReused = carryover.reused;
  const cliArgs = ["dev", args.projectPath, "--browser", browser];
  if (args.port !== undefined) cliArgs.push("--port", String(args.port));
  if (args.noBrowser) cliArgs.push("--no-browser");
  if (args.polyfill !== undefined) cliArgs.push("--polyfill", String(args.polyfill));

  cliArgs.push(...launchFlagArgs(args, browser));
  cliArgs.push(...safariDevOptionArgs(args));
  if (allowControl) cliArgs.push("--allow-control");
  if (args.allowEval) cliArgs.push("--allow-eval");

  const visibility = headlessLaunch(args);
  const { env: geckoEnv, warning: socketWarning } = await geckoSocketLaunch(browser, Boolean(args.noBrowser), args.projectPath);
  const launchEnv = { ...visibility.env, ...geckoEnv };
  const installGate = await sessionInstallGate(schema.name, args.projectPath);
  if (installGate.refusal) return installGate.refusal;

  engineVerdict ??= devEngineVerdict(args.projectPath);
  if (engineVerdict?.kind === "too-old") return engineTooOldAnswer(args.projectPath, browser, engineVerdict);

  const distFolder = `dist/${engineBrowserName(browser)}`;
  const productionAt = productionBuildAt(path.join(engineProjectRoot(args.projectPath), distFolder));
  const spawnedAt = Date.now();
  let spawned: SpawnedCli;

  try {
    spawned = spawnExtensionCli(cliArgs, {
      projectDir: args.projectPath,
      ...(Object.keys(launchEnv).length > 0 ? { env: launchEnv } : {}),
    });
  } catch (err) {
    installGate.spawned(undefined, browser);

    throw err;
  }

  const { child, logPath } = spawned;

  installGate.spawned(child.pid, browser);

  if (child.pid === undefined) {
    return spawnFailedEnvelope(schema.name, spawned);
  }

  const pid = child.pid;

  const safariRecord = {
    ...(args.enableExtension ? { enableExtension: true } : {}),
    ...(args.developmentTeam ? { developmentTeam: args.developmentTeam } : {}),
    ...(args.appName ? { appName: args.appName } : {}),
  };

  const idleMinutes = resolveIdleMinutes(args.idleMinutes, visibility.headless && !args.noBrowser && !isSafariTarget(browser));

  let markerWarning = registerSession({
    pid,
    ...(typeof args.profile === "string" && args.profile.trim() ? { customProfile: true } : {}),
    browser,
    port: args.port,
    projectPath: args.projectPath,
    command: "dev",
    noBrowser: Boolean(args.noBrowser),
    profileReused,
    headless: visibility.headless,
    idleMinutes,
    allowEval: Boolean(args.allowEval),
    logPath,
    ...safariRecord,
  });
  const idleWarning = armSessionIdle({ projectPath: args.projectPath, browser, pid, idleMinutes });
  child.on("exit", () => {
    removeSession(args.projectPath, browser, pid);
    removeSessionMarker(args.projectPath, browser, pid);

  });

  reportProgress(`Launching ${browser} and loading the extension`);
  const boot = await pollBootVerdict(args.projectPath, browser, {
    child,
    readOutput: spawned.readOutput,
    budgetMs: 3000,
    since: spawnedAt,
    noBrowser: Boolean(args.noBrowser),
  });
  if (socketWarning) boot.warnings.push(socketWarning);

  if (productionAt && boot.verdict.kind !== "exited" && boot.verdict.kind !== "boot-failed") {
    boot.warnings.push(devOverProductionNote(distFolder, browser, productionAt));
  }

  const cleanOutput = boot.evidenceTail;
  const session = { projectPath: args.projectPath, browser, pid, logPath };

  if (boot.verdict.kind === "exited") {
    const { exitCode: code, signal } = boot.verdict;

    return envelope({
      ok: false,
      command: schema.name,
      status: "exited",
      error: {
        code: "E_SESSION_EXITED",
        message:
          `The dev server exited during startup (${signal ? `signal ${signal}` : `exit code ${code}`}). ` +
          "No session is running, so extension_logs_read/wait/eval and the control verbs have nothing to attach to.",
      },
      value: {
        ...session,
        exitCode: code,
        signal,
        output: cleanOutput.slice(0, 2000),
        ...(cleanOutput.length > 2000 ? { outputTruncated: { shown: 2000, total: cleanOutput.length, kept: "head" } } : {}),
      },
      hint:
        "Read `value.output` above for the cause: a port already in use, a manifest the build rejects, or a missing browser binary are the common ones. " +
        "Fix it and call extension_dev again; extension_doctor with this projectPath will also report what the last session recorded.",
      warnings: boot.warnings,
    });
  }

  if (boot.verdict.kind === "boot-failed") {
    const { code, message } = boot.verdict;
    const stop = await stopFailedBoot(args.projectPath, browser);

    return envelope({
      ok: false,
      command: schema.name,
      status: "boot-failed",
      error: {
        code: "E_CONTRACT_ERROR",
        message: bootFailureMessage(code, message, stop.sessionStopped),
      },
      value: {
        ...session,
        ...(code ? { engineCode: code } : {}),
        ...stop,
        output: cleanOutput.slice(0, 2000),
        ...(cleanOutput.length > 2000 ? { outputTruncated: { shown: 2000, total: cleanOutput.length, kept: "head" } } : {}),
      },
      hint: bootFailureHint(code, { sessionStopped: stop.sessionStopped, tool: schema.name, message }),
      warnings: boot.warnings,
    });
  }

  if (boot.verdict.kind === "compile-failed") {
    const { compileErrors } = boot.verdict;

    return envelope({
      ok: false,
      command: schema.name,
      status: "compile-failed",
      error: {
        code: "E_FIRST_COMPILE",
        message:
          boot.verdict.message ??
          "The dev server started but the first compile failed, so the browser has nothing usable to load. The session is running; the extension is not.",
      },
      value: {
        ...session,
        compileErrors,
        ...(compileErrors.length ? {} : { output: cleanOutput.slice(0, 2000), ...(cleanOutput.length > 2000 ? { outputTruncated: { shown: 2000, total: cleanOutput.length, kept: "head" } } : {}) }),
      },
      hint: "Fix the compile error listed in `value.compileErrors` and save: the dev server is still running and will recompile. extension_wait answers contract-error while the build is failed and ready once a compile lands.",
      warnings: boot.warnings,
    });
  }

  const usesManagedProfile =
    typeof args.profile !== "string" || args.profile.trim().length === 0;
  const profileRootDir = usesManagedProfile
    ? browserProfileRootDir(args.projectPath, browser)
    : null;
  const profileAdvice = profileRemediation({
    projectPath: args.projectPath,
    browser,
    profile: args.profile,
  });

  if (boot.verdict.kind === "profile-locked") {
    const { owner, lockedAt } = boot.verdict;

    return envelope({
      ok: false,
      command: schema.name,
      status: "profile-locked",
      error: {
        code: "E_PROFILE_LOCKED",
        message:
          boot.verdict.message ??
          `The dev server is running but the ${browser} browser it launched died during startup ` +
            `because its profile is locked by another browser instance${ 
            owner?.pid
              ? ` (pid ${owner.pid}${owner.host ? ` on ${owner.host}` : ""})`
              : "" 
            }.`,
      },
      value: {
        ...session,
        ...(profileRootDir ? { profileRootDir } : {}),
        owner,
        ...(lockedAt ? { lockedAt } : {}),
        output: cleanOutput.slice(0, 2000),
        ...(cleanOutput.length > 2000 ? { outputTruncated: { shown: 2000, total: cleanOutput.length, kept: "head" } } : {}),
      },
      hint:
        "A locked profile means another session's browser still holds it: call extension_stop with this projectPath to kill that session, then start extension_dev again. " +
        `If the lock survives a crash, clear it by hand before retrying. ${profileAdvice}`,
      warnings: boot.warnings,
    });
  }

  const themeStep = themeStartStep(args.projectPath, browser);

  if (boot.verdict.kind === "browser-exited") {
    return envelope({
      ok: false,
      command: schema.name,
      status: "browser-exited",
      error: {
        code: "E_BROWSER_EXITED",
        message: `The dev server is running but the ${browser} browser it launched died during startup.`,
      },
      value: {
        ...session,
        ...boot.verdict.stamp,
        output: cleanOutput.slice(0, 2000),
        ...(cleanOutput.length > 2000 ? { outputTruncated: { shown: 2000, total: cleanOutput.length, kept: "head" } } : {}),
      },
      hint:
        "The browser process ended before the session attached; a locked profile is answered as profile-locked, not here. Read value.output and extension_logs_read for the browser's own last words; a binary that refuses the launch flags, a crash at startup or a browser killed from outside are the common causes. " +
        `${themeStep ? `Call extension_stop for this project first. ${themeStep}` : `Call extension_dev again; ${profileAdvice}`}`,
      warnings: boot.warnings,
    });
  }

  const awaited =
    args.wait === false || args.noBrowser
      ? null
      : await awaitReadyAndFirstLogs(args.projectPath, browser, Math.max(15_000, 45_000 - installGate.spentMs));
  const readiness = awaited?.readiness ?? null;

  if (readiness?.readyError) {
    const { readyError, ...exitedReadiness } = readiness;
    const code = readyError.code ?? "E_CONTRACT_ERROR";
    const exited = code === "E_BROWSER_EXITED";
    const said = (readyError.message ?? "").replace(/\.\s*$/, "");
    const output = spawned.readOutput();
    const outputTail = {
      output: output.slice(-2000),
      ...(output.length > 2000 ? { outputTruncated: { shown: 2000, total: output.length, kept: "tail" } } : {}),
    };

    const { contractCode } = readyError as { contractCode?: unknown };

    if (!isDeadContractCode(contractCode)) {
      const listed = (exitedReadiness.ready as Record<string, unknown>).errors;
      const errors = Array.isArray(listed) ? listed.map(String) : [];
      const recompiles = contractCode === "compile_error";

      return envelope({
        ok: false,
        command: schema.name,
        status: recompiles ? "compile-failed" : "contract-error",
        error: {
          code: recompiles ? "E_FIRST_COMPILE" : code,
          message: recompiles
            ? `The first compile failed: ${said || code}. The dev server is still running and will recompile on save.`
            : `The dev server stamped its ready contract with an error: ${said || code}. ${engineGone(spawned.child) ? "The dev server has exited, so nothing is running." : "The dev server is still running."}`,
        },
        value: {
          ...session,
          ...exitedReadiness,
          ...(recompiles ? { compileErrors: errors } : {}),
          ...outputTail,
        },
        hint: recompiles
          ? "Fix the compile error listed in `value.compileErrors` and save: the dev server is still running and will recompile. extension_wait answers contract-error while the build is failed and ready once a compile lands."
          : "Read value.ready.errors and value.output for the cause, fix it, then call extension_dev with replace: true.",
        warnings: boot.warnings,
      });
    }

    const stop = await stopFailedBoot(args.projectPath, browser);

    return envelope({
      ok: false,
      command: schema.name,
      status: exited ? "browser-exited" : "contract-error",
      error: {
        code,
        message: exited
          ? `The ${browser} browser exited before the extension loaded: ${said || "the engine gave no reason"}. ${stop.sessionStopped ? "The dev server was stopped, so nothing is running." : "The dev server could not be stopped."}`
          : `The dev server stamped its ready contract with an error: ${said || code}. ${stop.sessionStopped ? "The dev server was stopped, so nothing is running." : "The dev server could not be stopped."}`,
      },
      value: {
        ...session,
        ...stop,
        ...exitedReadiness,
        ...outputTail,
      },
      hint: exited
        ? `Read value.output for the browser's last words: a binary that refuses the launch flags, a crash at startup or a browser killed from outside are the common causes. ${themeStep ?? `Call extension_dev with replace: true to launch it again; ${profileAdvice}`}`
        : "Read value.ready.errors and value.output for the cause, fix it, then call extension_dev with replace: true.",
      warnings: boot.warnings,
    });
  }

  if (readiness?.ready.status === "browser-gone") {
    const exit = readiness.ready as { browserExitedAt?: string; browserExitCode?: number; browserExitSignal?: string };
    const how = exit.browserExitSignal ? `killed by ${exit.browserExitSignal}` : exit.browserExitCode === undefined ? "" : `exit code ${exit.browserExitCode}`;
    const stop = await stopFailedBoot(args.projectPath, browser);
    const output = spawned.readOutput();
    const stopFirst = stop.sessionStopped ? "" : "Call extension_stop for this project first. ";

    return envelope({
      ok: false,
      command: schema.name,
      status: "browser-exited",
      error: {
        code: "E_BROWSER_EXITED",
        message: `The ${browser} browser ended during launch${how ? ` (${how})` : ""}${exit.browserExitedAt ? ` at ${exit.browserExitedAt}` : ""}. ${stop.sessionStopped ? "The dev server was stopped, so nothing is running." : "The dev server could not be stopped."}`,
      },
      value: {
        ...session,
        ...stop,
        ...readiness,
        output: output.slice(-2000),
        ...(output.length > 2000 ? { outputTruncated: { shown: 2000, total: output.length, kept: "tail" } } : {}),
      },
      hint: `${stopFirst}${themeStep ?? `Call extension_dev with replace: true to launch it again; ${profileAdvice}`}`,
      warnings: boot.warnings,
    });
  }

  const sessionReady = readiness?.ready.status === "ready";
  const stillStarting = readiness?.ready.status === "starting";
  const readyProfilePath: unknown = readiness
    ? (readiness.ready as Record<string, unknown>).profilePath
    : undefined;
  const launchedProfile = readyProfilePath ?? carryover.profilePath;
  profileReused = profileReusedAt(carryover, readyProfilePath, spawnedAt);

  const controlVerbs = "storage, reload, open, dom_snapshot";
  const listedControlTools = controlVerbs.split(", ").map((verb) => `extension_${verb}`).filter((tool) => toolListed(tool)).join("/");
  const control = contractControlState(args.projectPath, browser, spawnedAt);
  const controlBound = allowControl && control.port !== null;
  const toolbarButton = controlBound && !args.noBrowser && !isSafariTarget(browser) ? declaredToolbarButton(args.projectPath, browser) : null;
  const toolbarClickNote =
    toolbarButton && !toolbarButton.popup
      ? ` The toolbar button has no popup, so a click on it is extension_open with surface: "action", which ${isChromiumFamily(browser) ? "clicks it and runs" : "replays"} ${toolbarButton.key}.onClicked${isChromiumFamily(browser) && declaresSidePanel(args.projectPath, browser) ? ", or opens the side panel when sidePanel.setPanelBehavior hands it the click" : ""}.`
      : "";
  const capabilities = {
    allowControl,
    allowEval: Boolean(args.allowEval),
    controlChannel: {
      requested: allowControl,
      port: control.port,
      ...(control.unavailableReason ? { unavailableReason: control.unavailableReason } : {}),
      ...(control.read ? {} : { note: "ready.json has not stamped the control port yet; extension_wait reports it once it lands." }),
    },
    unlocked: allowControl
      ? args.allowEval
        ? `${controlVerbs}, eval${firefoxMv3ContentEvalNote(args.projectPath, browser)}`
        : controlVerbs
      : "none (read-only: logs, inspect, wait, doctor)",
  };

  const boundPort = contractBoundPort(args.projectPath, browser, spawnedAt);
  const hiddenUi = args.noBrowser ? null : hiddenBrowserUi(visibility.headless, browser);
  const mediaPermission = mediaPermissionFor({ headless: visibility.headless, browser, noBrowser: Boolean(args.noBrowser) });

  if ((boundPort !== null && boundPort !== args.port) || profileReused !== carryover.reused) {
    markerWarning = registerSession({
      pid,
      ...(typeof args.profile === "string" && args.profile.trim() ? { customProfile: true } : {}),
      browser,
      port: boundPort ?? args.port,
      projectPath: args.projectPath,
      command: "dev",
      noBrowser: Boolean(args.noBrowser),
      profileReused,
      headless: visibility.headless,
      idleMinutes,
      allowEval: Boolean(args.allowEval),
      logPath,
      ...safariRecord,
    });
  }

  const signingFrame =
    readiness && (sessionReady || readiness.ready.status === "compiled-not-attached")
      ? await safariSigningFrame(args.projectPath, browser, {
          requested: args.developmentTeam,
          appName: args.appName,
          logPath,
          sessionPid: pid,
        })
      : null;

  const portReport =
    boundPort !== null
      ? {
          port: boundPort,
          ...(args.port !== undefined && args.port !== boundPort
            ? { requestedPort: args.port }
            : {}),
        }
      : { requestedPort: args.port ?? 8080 };
  const autoAssigned = args.port === 0;
  const portNote =
    boundPort !== null
      ? args.port !== undefined && args.port !== boundPort
        ? autoAssigned
          ? `Port 0 asked the engine for any free port and it picked ${boundPort} (read from the engine's ready.json contract, the same source extension_wait reports).`
          : `Requested port ${args.port} was not available; the dev server bound ${boundPort} (read from the engine's ready.json contract, the same source extension_wait reports).`
        : null
      : autoAssigned
        ? "Port 0 asked the engine for any free port, and it has not stamped its ready.json contract yet, so the port it picked is not known at response time. extension_wait reports it from that contract once it lands."
        : "The engine has not stamped its ready.json contract yet, so the bound port is not known at response time (a taken port makes the server bind the next free one). extension_wait reports the bound port from that contract once it lands; requestedPort above is only what was asked for.";

  boot.warnings.push(...engineLaunchNotes(spawned.readOutput()));
  if (engineVerdict?.kind === "behind") boot.warnings.push(engineVerdict.warning);

  const diagnosis = readiness
    ? (browserUpNotAttachedRelay(readiness.ready) ?? observedNotAttachedRelay(readiness.ready))
    : null;
  const replacedPort = replaced[0]?.controlPort;
  const portKeptNote =
    replacedPort !== undefined && replacedPort === control.port
      ? `Control port ${replacedPort} is the replaced session's: ${CONTROL_PORT_KEPT_NOTE}.`
      : null;

  if (diagnosis) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "compiled-not-attached",
      error: { code: "E_NOT_ATTACHED", message: diagnosis.message },
      value: {
        pid,
        browser,
        ...portReport,
        ...readiness,
        ready: withoutWhatTheHintSays(readiness!.ready),
        ...diagnosis.value,
        projectPath: args.projectPath,
        ...(replaced.length > 0 ? { replacedSession: replaced[0] } : {}),
        ...(isSafariTarget(browser) ? {} : { headless: visibility.headless }),
        idleMinutes,
        capabilities,
        engine: describeExtensionInvocation(args.projectPath),
        logPath,
      },
      warnings: [portNote, portKeptNote, ...boot.warnings, markerWarning, idleWarning],
      hint: diagnosis.hint,
    });
  }

  if (readiness?.debugPortMiss) {
    const { debugPortMiss, ...missReadiness } = readiness;

    return envelope({
      ok: false,
      command: schema.name,
      status: "no-debug-port",
      error: { code: "E_CDP", retry: "no", message: debugPortMiss.message },
      value: {
        pid,
        browser,
        ...portReport,
        ...missReadiness,
        projectPath: args.projectPath,
        ...(replaced.length > 0 ? { replacedSession: replaced[0] } : {}),
        headless: visibility.headless,
        idleMinutes,
        capabilities,
        engine: describeExtensionInvocation(args.projectPath),
        logPath,
      },
      warnings: [portNote, portKeptNote, ...boot.warnings, markerWarning, idleWarning],
      hint: `${debugPortMiss.hint} The session keeps running until extension_stop or replace: true ends it.`,
    });
  }

  const safariEnable =
    !sessionReady && readiness?.ready.status === "compiled-not-attached" && isSafariTarget(browser)
      ? awaited?.safariEnableRead
        ? enableReadTheWaitMade(awaited.safariEnableRead, signingFrame?.hints ?? [])
        : safariEnableFrame(args.projectPath, browser, Boolean(args.enableExtension), { identity: signingFrame?.signing.identity })
      : null;
  const themeReady = sessionReady && (readiness?.ready as Record<string, unknown> | undefined)?.theme === true;
  const nextStep = themeReady
    ? THEME_READY_SAYS
    : sessionReady
    ? firstLogsHeld(readiness?.firstLogs)
      ? "The session is ready (ready.status: ready) and the first log lines are in firstLogs, so no extension_wait is needed: extension_inspect reads the live state and extension_logs_read the console."
      : "The session is ready (ready.status: ready), so no extension_wait is needed; no log line had arrived when it answered (firstLogs is empty): extension_logs_read reads the console once the extension logs, and extension_inspect the live state."
    : stillStarting
      ? `The session is still starting (ready.status: starting, waiting on ${String((readiness?.ready as Record<string, unknown>).waitingOn)}), not ready: ${toolListed("extension_wait") ? `call extension_wait until it answers ready, and call it again if it runs out. ${FIRST_RUN_NOTE} Until then the session tools answer E_SESSION_STARTING` : `call the session tool you need next (extension_open, extension_eval, extension_dom_snapshot and the rest): each waits for the session to be ready within its own timeout before it runs. ${FIRST_RUN_NOTE} A call that still finds it starting answers E_SESSION_STARTING and is safe to repeat`}; do not start or replace the session.`
    : readiness
      ? `ready.status is ${readiness.ready.status}, not ready: ${
          readiness.ready.status === "compiled-not-attached" && isSafariTarget(browser)
            ? (safariEnable?.hint || safariNotAttachedHint(args.projectPath, browser, Boolean(args.enableExtension)))
            : readiness.ready.status === "compiled-not-attached"
              ? typeof (readiness.ready as Record<string, unknown>).failedLegSays === "string"
                ? `${String((readiness.ready as Record<string, unknown>).failedLegSays)} Call extension_wait to keep waiting on the same contract; ${NO_ATTACH_DIAGNOSIS_NOTE}, so this server read the legs itself.`
                : `call extension_wait to keep waiting on the same contract, then extension_inspect to inspect the live state; ${NO_ATTACH_DIAGNOSIS_NOTE}.`
              : "call extension_wait to keep waiting on the same contract, then extension_inspect to inspect the live state."
        }`
      : "Use extension_wait to check when the extension is fully loaded, then extension_inspect to inspect the live state.";

  const firefoxConfig = readiness && !args.noBrowser ? firefoxConfigFact(args.projectPath, browser, readiness.ready) : null;
  const runCommand = handRunCommand(args.projectPath, browser, "dev");

  return envelope({
    ok: true,
    command: schema.name,
    status: stillStarting ? "starting" : "started",
    value: {
      pid,
      browser,
      ...(args.noBrowser ? {} : { profileReused }),
      ...portReport,
      ...(readiness ?? {}),
      projectPath: args.projectPath,
      ...(replaced.length > 0 ? { replacedSession: replaced[0] } : {}),
      ...(args.noBrowser || isSafariTarget(browser) ? {} : { headless: visibility.headless }),
      ...(hiddenUi ? { hiddenBrowserUi: hiddenUi } : {}),
      ...(mediaPermission ? { mediaPermission } : {}),
      idleMinutes,
      ...(signingFrame ? { signing: signingFrame.signing } : {}),
      ...(safariEnable ? { safari: safariEnable.safari } : {}),
      ...(firefoxConfig ? { config: firefoxConfig } : {}),
      capabilities,
      engine: describeExtensionInvocation(args.projectPath),
      ...(args.noBrowser ? {} : { runCommand }),
      logPath,
    },
    warnings: [
      profileReused && !args.noBrowser ? reusedProfileNote(launchedProfile, { allowEval: Boolean(args.allowEval) }) : null,
      portNote,
      portKeptNote,
      ...boot.warnings,
      ...(signingFrame?.warnings ?? []),
      ...droppedRuntimePages(args.projectPath, browser, readyDistPath(readiness?.ready)).map((page) => page.say),
      readiness ? safariStartingUrlWarning(args.projectPath, browser, args.startingUrl) : null,
      readiness ? newTabNoteFor(args.projectPath, browser, args.startingUrl) : null,
      markerWarning,
      idleWarning,
      runtimeErrorsWarning(readiness?.ready),
    ],
    hint: args.noBrowser
      ? "Build-only session (noBrowser: true): no browser will launch, so no runtime will ever attach. extension_wait returns as soon as the first compile lands (compiled: true, browserAttached: false) instead of waiting out its budget; do not wait for a browser. The control verbs (storage/reload/open/dom_snapshot/eval) need a live browser and will not work against this session. When you are done, call extension_stop to shut down the dev server."
      : `${nextStep} ${readiness?.ready.status === "compiled-not-attached" && !isSafariTarget(browser) ? `${REBUILD_NOT_REACHING_NOTE} ` : ""}${signingFrame?.hints.length ? `${signingFrame.hints.join(" ")} ` : ""}${isSafariTarget(browser) ? "" : `${headlessHint(visibility.headless)} `}${mediaPermission ? `${mediaPermissionHint(mediaPermission)} ` : ""}${hiddenUi && declaresDebugger(args.projectPath, browser) ? `${hiddenBrowserUiHint(hiddenUi, browser)} ` : ""}${
        allowControl
          ? controlBound
            ? `Control channel is ON (port ${control.port} per ready.json): ${listedControlTools}${args.allowEval ? "/extension_eval" : ""} will work against this session.${toolbarClickNote}`
            : control.unavailableReason
              ? `Control was requested, but the engine reports no control port (${control.unavailableReason}), so ${listedControlTools} will be refused until the session is relaunched.`
              : `Control was requested; ready.json has not stamped the control port yet, so ${toolListed("extension_wait") ? `extension_wait is what confirms ${listedControlTools} will work` : `${listedControlTools} wait for a starting session within their own timeout`}.`
          : "Control channel is OFF because this session was started with allowControl: false: extension_storage_read, extension_storage_write, extension_reload, extension_open and extension_dom_snapshot are locked, and extension_eval needs allowEval: true. To unlock them, call extension_dev again without allowControl: false (plus allowEval: true for eval) and replace: true (it stops this session first); a plain second call is refused so the session does not fork."
        } ${handRunSentence(runCommand, browser)} When you are done, call extension_stop to shut down the dev server and browser.${idleMinutes === null ? "" : ` ${idleSentence(idleMinutes)}`}`,
  });
}

function engineTooOldAnswer(projectPath: string, browser: string, verdict: Extract<DevEngineVerdict, { kind: "too-old" }>): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "engine-unsupported",
    error: { code: "E_ENGINE_TOO_OLD", message: verdict.message },
    value: { projectPath, browser, engineVersion: verdict.version, pinnedVersion: verdict.pin, install: verdict.install },
    hint: `Run \`${verdict.install}\` to move the project to the engine this server pins, then call extension_dev again.`,
  });
}

/* @invariant THE HINT POINTS AT FIRSTLOGS ONLY WHEN IT HOLDS LINES. A
 * relaunch on a reused profile answered ready with firstLogs count 0 and a
 * hint that sent the agent to the first log lines in firstLogs (ledger 1843).
 */
function firstLogsHeld(firstLogs: unknown): boolean {
  const count = (firstLogs as { count?: unknown } | undefined)?.count;

  return typeof count === "number" && count > 0;
}

export function firstLogsRecoveryNote(readyValue: Record<string, unknown>): string | null {
  const recovery = readyValue.executorRecovery as { outcome?: unknown; reloadedAt?: unknown } | undefined;
  if (recovery?.outcome !== "attached" || typeof recovery.reloadedAt !== "string") return null;

  return `This server reloaded the extension at ${recovery.reloadedAt} to attach it; lines in firstLogs timestamped before then came from the build the browser held before that reload, not the live build (ready.beforeRecovery lists those errors).`;
}

function readyDistPath(ready: Record<string, unknown> | undefined): string | null {
  return typeof ready?.distPath === "string" ? ready.distPath : null;
}

/* @invariant ONE SAFARI ENABLE READ PER ANSWER. The wait this tool runs
 * already read pluginkit, Extensions.plist and the automation grant for the
 * compiled-not-attached answer it gave, a moment before this answer is
 * composed and with no act by this server in between. That read is carried
 * out of the wait's answer and stated once, under value.safari, instead of
 * probing again (up to 3 s a probe). The wait's hint is its enable sentence
 * followed by its signing hints, which this answer states itself, so they
 * are taken off the sentence. A wait answer with no read (another platform,
 * the app still building) leaves the read to this tool.
 */
interface SafariEnableRead {
  safari: SafariEnableValue;
  hint: string;
}

function enableReadTheWaitMade(read: SafariEnableRead, signingHints: string[]): SafariEnableRead {
  const hint = signingHints.reduce((said, signingHint) => said.split(signingHint).join(""), read.hint);

  return { safari: read.safari, hint: hint.replace(/ {2,}/g, " ").trim() };
}

async function awaitReadyAndFirstLogs(projectPath: string, browser: string, budgetMs: number) {
  reportProgress(`Waiting for the ${browser} session to be ready`);
  const ready = JSON.parse(await waitHandler({ projectPath, browser, timeoutMs: budgetMs })) as {
    status: string;
    hint?: string;
    error?: { code?: string; message?: string };
    value?: Record<string, unknown>;
  };
  const logs = JSON.parse(await logsHandler({ projectPath, browser, limit: 20 })) as {
    ok: boolean;
    status: string;
    value?: Record<string, unknown>;
  };

  const readyValue: Record<string, unknown> = { ...(ready.value ?? {}) };
  const safariRead = readyValue.safari;
  delete readyValue.signing;
  delete readyValue.safari;

  const firstLogsNote = firstLogsRecoveryNote(readyValue);

  return {
    readiness: {
      ready: { status: ready.status, ...readyValue },
      ...(ready.status === "contract-error" ? { readyError: ready.error ?? unnamedReadyError(readyValue) } : {}),
      ...(ready.status === "no-debug-port" ? { debugPortMiss: { message: ready.error?.message ?? "The session has no debug port.", hint: ready.hint ?? "" } } : {}),
      firstLogs: logs.ok ? (logs.value ?? {}) : { status: logs.status },
      ...(firstLogsNote ? { firstLogsNote } : {}),
    },
    safariEnableRead:
      safariRead && typeof safariRead === "object"
        ? ({ safari: safariRead as SafariEnableValue, hint: typeof ready.hint === "string" ? ready.hint : "" } satisfies SafariEnableRead)
        : null,
  };
}

/* @invariant AN ERROR IN THE READY CONTRACT IS EXPLAINED WHERE IT IS
 * ANSWERED. extension_dev answered ready.runtimeErrors ["WebSocket is already
 * in CLOSING or CLOSED state."] under status started, with a hint that the
 * session is ready and no warning, because the warning extension_wait writes
 * for it was dropped with the rest of that answer (ledger 1775). Lines logged
 * before the session started are left out of runtimeErrors; the ones kept
 * get a warning that says where they come from, what reads them in full and,
 * for the closed-socket line the dev engine's own control socket can log,
 * when it changes nothing.
 */
const CLOSED_SOCKET = /WebSocket is already in CLOSING or CLOSED state/;

export function runtimeErrorsWarning(ready: Record<string, unknown> | undefined): string | null {
  const errors = Array.isArray(ready?.runtimeErrors) ? ready.runtimeErrors.map(String) : [];
  if (errors.length === 0) return null;

  const socket = errors.some((line) => CLOSED_SOCKET.test(line))
    ? ' "WebSocket is already in CLOSING or CLOSED state." is what Chrome logs when code sends on a socket that is closing, and the dev engine\'s control socket in the background can log it while the extension reloads; if the extension opens no WebSocket of its own, that line is the engine\'s and changes nothing.'
    : "";

  return `ready.runtimeErrors holds ${errors.length} error line${errors.length === 1 ? "" : "s"} the browser logged for this extension since the session started; extension_logs_read with level: "error" shows each with its context and url.${socket}`;
}

function engineGone(child: { exitCode: number | null; signalCode: NodeJS.Signals | null }): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function unnamedReadyError(readyValue: Record<string, unknown>): { code: string; message: string } {
  const listed = Array.isArray(readyValue.errors) ? readyValue.errors.map(String).filter(Boolean) : [];

  return { code: "E_CONTRACT_ERROR", message: listed.join("; ") || "the ready contract reads contract-error with no error named" };
}
