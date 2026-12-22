// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { PROJECT_PATH, START_BROWSER } from "../lib/common-schema";
import { pollBootVerdict,
  bootFailureHint,
  noDisplayStep,
  saysNoDisplay,
  bootFailureMessage,
} from "../lib/boot-verdict";
import { engineLaunchNotes } from "../lib/legacy-stdout";
import { isDeadContractCode, stopFailedBoot } from "../lib/boot-failed-stop";
import {
  GRANT_PERMISSIONS_SCHEMA,
  clearStaleWorkerCache,
  grantAnswer,
  MEDIA_FAKE_UI_FLAG,
  grantPlan,
  grantProfilePermissions,
  grantRefusal,
  profileCarryoverBeforeLaunch,
  profileControlledCopy,
  profileDisableReasons,
  profileReusedAt,
  reusedProfileNote,
  startProfileAnswer,
} from "../lib/profile-carryover";
import { engineBrowserName, isChromiumFamily, isGeckoFamily } from "../lib/browser-family";
import { buildWithoutBackground } from "../lib/no-background";
import { engineProjectRoot, manifestFolderBuildRoot } from "../lib/session-paths";
import { removeCarrier } from "../lib/carrier";
import { envelope, isEnvelope, type Envelope, reframed } from "../lib/envelope";
import { buildIsolatedRun, isolatedEngineRefusal, isolatedSentence, openIsolatedRun, readIsolatedMarker, removeIsolatedRun, type IsolatedRun } from "../lib/isolated-run";
import { productionLaunchEvidence, readFreshContract, readLoadOverDebugPort } from "../lib/production-launch";
import { exitSettled } from "../lib/exit-settled";
import { awaitStartLanding, engineExitAfterBoot, startAnswer } from "../lib/start-answer";
import { controlledCopyPath, controlledIdentity, grantExtensionIds, resolveLoadedId, sessionIdentityWarnings, settledIdentity } from "../lib/controlled-identity";
import { runExtensionCli, spawnExtensionCli, spawnFailedEnvelope, type SpawnedCli } from "../lib/exec";
import { buildBudgetMs } from "../lib/safari-build-options";
import { sessionInstallGate } from "../lib/project-install";
import { DEV_ENGINE_FLOOR, engineUpgradeCommand, readProjectEngine, runEngineTooOld, runningEngine } from "../lib/project-engine-check";
import { compareVersions } from "../lib/engine-version";
import { geckoAddonId } from "../lib/gecko-addon";
import {
  registerSession,
  removeSession,
  removeSessionMarker,
} from "../lib/process-manager";
import { guardSameBrowserSession } from "../lib/same-browser-session";
import { DEFAULT_IDLE_MINUTES, IDLE_MINUTES_SCHEMA, armSessionIdle, resolveIdleMinutes } from "../lib/session-idle";
import {
  LAUNCH_FLAG_SCHEMA,
  headlessLaunch,
  launchFlagArgs,
  withBrowserFlag,
  type LaunchFlagArgs,
} from "../lib/launch-flags";
import { mediaPermissionFor } from "../lib/media-permission";
import { geckoSocketLaunch } from "../lib/gecko-socket-process";
import { reportProgress } from "../lib/call-progress";
import { projectIsTheme } from "../lib/theme-session";
import { unownedSession } from "../lib/active-tab-grant";
import { NAMED_PROFILE_PIN_REASON, namedProfileWarning, pinToolbarButton, toolbarPinWarning, type ToolbarPin } from "../lib/toolbar-pin";

const THEME_STARTS_WITHOUT_CONTROL = (askedEval: boolean) =>
  `This project is a browser theme, which has no background or pages for the control channel to attach to, so it started without ${askedEval ? "allowControl and allowEval" : "allowControl"}: the controlled build adds content_security_policy, which Firefox refuses in a theme. extension_theme_verify reads the colors the browser applied without control.`;

export const schema = {
  name: "extension_start",
  description:
    "Run the PRODUCTION build in a browser, as users get it; no hot reload or extension_logs_read. Bridge verbs need allowControl:true: extension_open acts inside this session, the readers read it (Extension.js 4.1.34 or later; older is refused as engine-unsupported). Pick extension_dev while editing. extension_reload reloads, extension_wait follows wait:false, extension_stop ends. Answers its ports.",
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: PROJECT_PATH,
      browser: START_BROWSER,
      build: {
        type: "boolean",
        default: true,
        description:
          "false: launch the existing dist.",
      },
      polyfill: {
        type: "boolean",
        default: false,
        description: "Cross-browser polyfill.",
      },
      port: {
        type: "number",
        description: "Engine --port; unused here.",
      },
      noBrowser: {
        type: "boolean",
        default: false,
        description: "Build only; the process ends with the build.",
      },
      allowControl: {
        type: "boolean",
        default: false,
        description:
          "Control channel for the bridge verbs.",
      },
      allowEval: {
        type: "boolean",
        default: false,
        description:
          "Enable extension_eval; implies allowControl.",
      },
      outputPath: {
        type: "string",
        description:
          "Unpacked directory to launch as is.",
      },
      replace: {
        type: "boolean",
        default: false,
        description:
          "Replace this project's session; else refused.",
      },
      isolated: {
        type: "boolean",
        default: false,
        description:
          "Throwaway headless run in a temp folder (4.1.36+); later calls and extension_stop use value.isolated.projectPath.",
      },
      wait: {
        type: "boolean",
        default: true,
        description:
          "Wait up to 45s; false: call extension_wait.",
      },
      ...IDLE_MINUTES_SCHEMA,
      ...LAUNCH_FLAG_SCHEMA,
      ...GRANT_PERMISSIONS_SCHEMA,
    },
    required: ["projectPath"],
  },
};

export async function handler(
  args: {
    projectPath: string;
    browser?: string;
    build?: boolean;
    polyfill?: boolean;
    port?: number;
    noBrowser?: boolean;
    outputPath?: string;
    allowControl?: boolean;
    allowEval?: boolean;
    replace?: boolean;
    wait?: boolean;
    isolated?: boolean;
    idleMinutes?: number;
    grantPermissions?: string[];
  } & LaunchFlagArgs,
): Promise<string> {
  const browser = args.browser ?? "chrome";

  if (args.isolated) return isolatedStart(args, browser);

  const outputPath =
    typeof args.outputPath === "string" && args.outputPath.trim()
      ? path.resolve(args.projectPath, args.outputPath.trim())
      : null;

  if (outputPath) {
    const manifest = path.join(outputPath, "manifest.json");

    if (!fs.existsSync(manifest)) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "no-unpacked-extension",
        error: {
          code: "E_NO_DIST",
          name: "NoUnpackedExtension",
          message: `outputPath ${outputPath} holds no manifest.json, so there is no unpacked extension to launch.`,
        },
        hint: "Point outputPath at the directory that holds the built manifest.json (for an Extension.js project that is dist/<browser>; for another toolchain, its build output), or omit it to build and run the project.",
      });
    }
  }

  const building = args.build !== false && !outputPath;
  const buildRoot = building ? manifestFolderBuildRoot(args.projectPath) : null;
  const command = building && !buildRoot ? "start" : "preview";

  if (browser === "safari" || browser === "webkit-based") {
    return envelope({
      ok: false,
      command: schema.name,
      status: "unsupported-browser",
      error: {
        code: "E_UNSUPPORTED_BROWSER",
        message: `The engine's ${command} verb does not run Safari; extension_dev builds, packages and opens the Safari app.`,
      },
      hint: "Use extension_dev with browser: \"safari\", or extension_build with browser: \"safari\" for the packaged app.",
    });
  }

  if (command === "preview" && (args.host || args.publicHost)) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        message: buildRoot
          ? `host and publicHost are not options of the engine's preview verb, which launches ${args.projectPath} once it is built: that folder sits inside the package at ${buildRoot}, whose build lands in its dist, so this server builds first and launches that build.`
          : `host and publicHost are not options of the engine's preview verb, which build: false and outputPath run; they apply only when start builds.`,
      },
      hint: buildRoot ? `Drop host and publicHost, or pass projectPath: "${buildRoot}" if its manifest is the one to run.` : "Drop host and publicHost, or let extension_start build (build: true, no outputPath).",
    });
  }

  const cliArgs = [command, args.projectPath, "--browser", browser];
  if (outputPath) cliArgs.push("--output-path", outputPath);
  if (command === "start" && args.polyfill !== undefined) cliArgs.push("--polyfill", String(args.polyfill));
  if (args.port !== undefined) cliArgs.push("--port", String(args.port));
  if (args.noBrowser) cliArgs.push("--no-browser");

  const askedControl = Boolean(args.allowControl) || Boolean(args.allowEval);
  const themeWithoutControl = askedControl && projectIsTheme(args.projectPath, browser);
  const allowEval = Boolean(args.allowEval) && !themeWithoutControl;
  const allowControl = askedControl && !themeWithoutControl;

  if (allowControl) cliArgs.push("--allow-control");
  if (allowEval) cliArgs.push("--allow-eval");

  const identity = controlledIdentity({
    projectPath: args.projectPath,
    browser,
    outputPath: buildRoot ? path.join(buildRoot, "dist", engineBrowserName(browser)) : outputPath,
    allowControl,
    startingUrl: args.startingUrl,
  });

  const carryover = profileCarryoverBeforeLaunch(
    args.projectPath,
    browser,
    args.profile,
  );
  const keepsDefault = carryover.source === "default" && !allowControl && !args.noBrowser && isChromiumFamily(browser);
  const isolatedRun = readIsolatedMarker(args.projectPath) !== null;
  const keptProfile = !isolatedRun && (carryover.kept || keepsDefault);
  const asked = Array.isArray(args.grantPermissions) ? args.grantPermissions : [];
  const grantProfile = carryover.source === "default" && !keepsDefault ? null : carryover.profilePath;
  const refusedGrant = asked.length
    ? grantRefusal({ asked, browser, chromium: isChromiumFamily(browser), noBrowser: Boolean(args.noBrowser), source: carryover.source, profilePath: grantProfile })
    : null;

  if (refusedGrant) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: { code: "E_BAD_REQUEST", message: `${refusedGrant} Nothing was launched.` },
      hint: "Change the call as the message says, or drop grantPermissions.",
    });
  }

  const heldCopy = allowControl && keptProfile && carryover.profilePath ? profileControlledCopy(carryover.profilePath) : null;

  if (heldCopy && carryover.profilePath) return keptCopyRefusal(args.projectPath, browser, carryover.profilePath, heldCopy, allowEval);

  const guard = await guardSameBrowserSession({
    tool: schema.name,
    projectPath: args.projectPath,
    browser,
    replace: args.replace,
    hazard: `a production ${command} for ${browser} would rebuild or reload them under it; the engine refuses only a second dev session, so this server refuses here.`,
    replacing: "the production run",
  });
  if ("refusal" in guard) return guard.refusal;

  const { replaced } = guard;

  const flagged = identity.startingUrl === args.startingUrl ? args : { ...args, startingUrl: identity.startingUrl };
  cliArgs.push(...launchFlagArgs(keepsDefault && carryover.profilePath ? { ...flagged, profile: carryover.profilePath } : flagged, browser));

  const stale = removeCarrier(args.projectPath);
  const visibility = headlessLaunch(args);
  const { env: geckoEnv, warning: socketWarning } = await geckoSocketLaunch(browser, Boolean(args.noBrowser), args.projectPath);
  const launchEnv = { ...visibility.env, ...geckoEnv };
  const installGate = await sessionInstallGate(schema.name, args.projectPath);
  if (installGate.refusal) return installGate.refusal;

  const tooOld = runEngineTooOld(args.projectPath);

  if (tooOld) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "engine-unsupported",
      error: { code: "E_ENGINE_TOO_OLD", message: tooOld.message },
      value: { projectPath: args.projectPath, browser, engineVersion: tooOld.version, pinnedVersion: tooOld.pin, install: tooOld.install },
      hint: `Run \`${tooOld.install}\` to move the project to the engine this server pins, then call extension_start again.`,
    });
  }

  const built = buildRoot ? await buildManifestFolder(args.projectPath, buildRoot, browser, args.polyfill) : null;
  if (built && "refusal" in built) return built.refusal;
  if (built) cliArgs.push("--output-path", built.dist);

  const launchOutput = built?.dist ?? outputPath;

  const workerCacheCleared =
    command === "preview" && keptProfile && !args.noBrowser && isChromiumFamily(browser) && carryover.profilePath
      ? clearStaleWorkerCache(carryover.profilePath, launchOutput ?? path.join(engineProjectRoot(args.projectPath), "dist", engineBrowserName(browser)))
      : false;

  const plan = asked.length && grantProfile ? grantPlan(grantProfile, asked) : null;
  const grantIds = plan?.profile.length ? grantExtensionIds(identity, args.projectPath, browser) : [];
  const grantProblem = plan && grantIds.length && grantProfile ? grantProfilePermissions(grantProfile, grantIds, plan.profile) : null;
  const grantEnv = plan?.flag.length ? withBrowserFlag(MEDIA_FAKE_UI_FLAG, launchEnv) : launchEnv;

  const spawnedAt = Date.now();
  let spawned: SpawnedCli;

  try {
    spawned = spawnExtensionCli(cliArgs, {
      projectDir: args.projectPath,
      ...(Object.keys(grantEnv).length > 0 ? { env: grantEnv } : {}),
    });
  } catch (err) {
    installGate.spawned(undefined, browser);

    throw err;
  }

  const { child } = spawned;

  installGate.spawned(child.pid, browser);

  if (child.pid === undefined) {
    return spawnFailedEnvelope(schema.name, spawned);
  }

  const pid = child.pid;
  const idleMinutes = resolveIdleMinutes(args.idleMinutes, visibility.headless);

  let markerWarning = registerSession({
    pid,
    ...(typeof args.profile === "string" && args.profile.trim() ? { customProfile: true } : {}),
    browser,
    projectPath: args.projectPath,
    command,
    profileReused: carryover.reused,
    headless: visibility.headless,
    idleMinutes,
    allowControl,
    allowEval,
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
    budgetMs: 5000,
    since: spawnedAt,
    noBrowser: Boolean(args.noBrowser),
  });
  if (socketWarning) boot.warnings.push(socketWarning);
  if (themeWithoutControl) boot.warnings.push(THEME_STARTS_WITHOUT_CONTROL(Boolean(args.allowEval)));

  const cleanOutput = boot.evidenceTail;
  const engine = runningEngine(args.projectPath);
  const session = { projectPath: args.projectPath, browser, pid, engine };

  if (boot.verdict.kind === "exited") {
    const { exitCode: code, signal } = boot.verdict;

    if (args.noBrowser && code === 0 && !signal) {
      return buildOnlyAnswer({
        projectPath: args.projectPath,
        browser,
        verb: built ? "start" : command,
        distPath: readFreshContract(args.projectPath, browser, spawnedAt)?.distPath,
        output: cleanOutput,
        warnings: boot.warnings,
      });
    }

    const refusedFlag = allowControl
      ? /unknown option '(--allow-(?:control|eval))'/.exec(`${cleanOutput}\n${spawned.readOutput()}`)
      : null;

    if (refusedFlag) {
      const own = readProjectEngine(args.projectPath)?.version ?? null;
      const devRuns = own !== null && (compareVersions(own, DEV_ENGINE_FLOOR) ?? -1) >= 0;
      const install = engineUpgradeCommand(args.projectPath);

      return envelope({
        ok: false,
        command: schema.name,
        status: "engine-unsupported",
        error: {
          code: "E_ENGINE_TOO_OLD",
          message: `The project's Extension.js engine${own ? ` (extension@${own} in node_modules)` : ""} refused ${refusedFlag[1]}: its ${command} verb has no control channel. Extension.js 4.1.33 and earlier do not have it; a production run takes --allow-control and --allow-eval from Extension.js 4.1.34 on. No session is running.`,
        },
        value: { ...session, exitCode: code, signal, allowControl, allowEval, ...(own ? { engineVersion: own } : {}), install },
        hint: `Upgrade the project's engine to Extension.js 4.1.34 or later with \`${install}\`${devRuns ? `, or drive the run with extension_dev, which carries the control channel on extension@${own}` : ""}. extension_start without allowControl still runs the production build.`,
        warnings: boot.warnings,
      });
    }

    return envelope({
      ok: false,
      command: schema.name,
      status: "exited",
      error: {
        code: "E_SESSION_EXITED",
        message:
          `The ${command} process exited during startup (${signal ? `signal ${signal}` : `exit code ${code}`}). ` +
          "No session is running.",
      },
      value: {
        ...session,
        exitCode: code,
        signal,
        output: cleanOutput.slice(0, 2000),
        ...(cleanOutput.length > 2000 ? { outputTruncated: { shown: 2000, total: cleanOutput.length, kept: "head" } } : {}),
      },
      hint: saysNoDisplay(cleanOutput)
        ? noDisplayStep(schema.name)
        : building
        ? "Read `value.output` above for the cause: a failed production build, a port already in use, or a missing browser binary are the common ones. extension_build will surface a build error on its own."
        : "Read `value.output` above for the cause: a missing or broken dist/ (run extension_build first, or drop build:false), or a missing browser binary are the common ones.",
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
          `The ${command} process is running but the build failed, so the browser has nothing usable to load.`,
      },
      value: {
        ...session,
        buildErrors: compileErrors,
        ...(compileErrors.length ? {} : { output: cleanOutput.slice(0, 2000), ...(cleanOutput.length > 2000 ? { outputTruncated: { shown: 2000, total: cleanOutput.length, kept: "head" } } : {}) }),
      },
      hint: "Fix the build error listed in `value.buildErrors`, then call extension_start again. extension_build reports the same failure on its own.",
      warnings: boot.warnings,
    });
  }

  if (
    boot.verdict.kind === "browser-exited" ||
    boot.verdict.kind === "profile-locked"
  ) {
    const stamp =
      boot.verdict.kind === "browser-exited" ? boot.verdict.stamp : {};

    return envelope({
      ok: false,
      command: schema.name,
      status: boot.verdict.kind,
      error: {
        code:
          boot.verdict.kind === "profile-locked"
            ? "E_PROFILE_LOCKED"
            : "E_BROWSER_EXITED",
        message:
          `The ${command} process is running but the browser it launched has exited ` +
          "(the extension may have been rejected or the browser crashed). The session cannot be driven.",
      },
      value: { ...session, ...stamp, output: cleanOutput.slice(0, 2000) },
      hint: "Read `value.output` above and extension_logs_read for the cause, then call extension_stop to clean up before retrying.",
      warnings: boot.warnings,
    });
  }

  const landing =
    args.wait === false || args.noBrowser ? null : await awaitStartLanding(args.projectPath, browser);
  const deadStop =
    landing?.kind === "failed" && isDeadContractCode(landing.frame.error?.contractCode, command)
      ? await stopFailedBoot(args.projectPath, browser)
      : null;
  if (landing?.kind === "failed" && !deadStop) await exitSettled(child);

  const freshContract = readFreshContract(args.projectPath, browser, spawnedAt);
  const engineExit = deadStop ? null : engineExitAfterBoot(child, spawned.readOutput);

  if (args.noBrowser && engineExit?.exitCode === 0 && !engineExit.signal) {
    return buildOnlyAnswer({
      projectPath: args.projectPath,
      browser,
      verb: command,
      distPath: freshContract?.distPath,
      output: engineExit.output,
      warnings: boot.warnings,
    });
  }

  const profileReused = profileReusedAt(carryover, freshContract?.profilePath, spawnedAt);

  if (!deadStop && profileReused !== carryover.reused) {
    markerWarning = registerSession({
      pid,
      ...(typeof args.profile === "string" && args.profile.trim() ? { customProfile: true } : {}),
      browser,
      projectPath: args.projectPath,
      command,
      profileReused,
      headless: visibility.headless,
      idleMinutes,
      allowControl,
      allowEval,
    });
  }

  const settled = settledIdentity(identity, { projectPath: args.projectPath, browser, outputPath: launchOutput, allowControl });
  const loaded = resolveLoadedId(settled, freshContract);
  const evidence = productionLaunchEvidence(freshContract, allowControl, { projectPath: args.projectPath, browser });
  const launch = await readLoadOverDebugPort(freshContract, {
    ...evidence,
    ...(loaded.extensionId ? { extensionId: loaded.extensionId } : {}),
  });
  const controlPort =
    typeof freshContract?.controlPort === "number" ? freshContract.controlPort : null;
  const launchedProfile = keptProfile ? carryover.profilePath : freshContract?.profilePath;
  const disabledId = loaded.extensionId ?? launch.extensionId;
  const disabled =
    !deadStop && !engineExit && landing?.kind !== "failed" && !args.noBrowser && !isGeckoFamily(browser) && disabledId && typeof launchedProfile === "string"
      ? profileDisableReasons(launchedProfile, disabledId)
      : [];

  if (disabled.length && disabledId && typeof launchedProfile === "string") {
    return disabledAnswer({ projectPath: args.projectPath, browser, pid, extensionId: disabledId, profilePath: launchedProfile, reasons: disabled, kept: keptProfile, allowControl, warnings: boot.warnings });
  }

  boot.warnings.push(...engineLaunchNotes(spawned.readOutput()));
  const grants = plan && grantProfile
    ? grantAnswer({ profile: grantIds.length && !grantProblem ? plan.profile : [], flag: plan.flag, extensionIds: grantIds, profilePath: grantProfile, browser, loadedId: loaded.extensionId ?? launch.extensionId })
    : null;

  const cdpPort = typeof freshContract?.cdpPort === "number" && freshContract.cdpPort > 0 ? freshContract.cdpPort : null;
  const pinnable = landing?.kind !== "failed" && !deadStop && !engineExit && !visibility.headless && !args.noBrowser;
  const owner = unownedSession(args.projectPath, browser);
  const namedProfile = pinnable && owner === "profile-named" && (isChromiumFamily(browser) || isGeckoFamily(browser));
  const toolbarPin: ToolbarPin | null = namedProfile
    ? { pinned: false, reason: NAMED_PROFILE_PIN_REASON }
    : pinnable && owner === null
    ? await pinToolbarButton({ projectPath: args.projectPath, browser, extensionId: disabledId ?? loaded.extensionId ?? launch.extensionId ?? null, cdpPort })
    : null;

  return startAnswer({
    command: schema.name,
    verb: command,
    engine,
    toolbarPin,
    projectPath: args.projectPath,
    browser,
    pid,
    noBrowser: Boolean(args.noBrowser),
    profileReused,
    headless: visibility.headless,
    idleMinutes,
    allowControl,
    allowEval,
    controlPort,
    controlledCopy:
      controlPort !== null && typeof freshContract?.distPath === "string"
        ? freshContract.distPath
        : `dist/extension-js/${browser}/controlled`,
    noBackground: buildWithoutBackground(
      freshContract?.status === "ready" ? freshContract.distPath : command === "start" ? null : launchOutput ?? path.join(engineProjectRoot(args.projectPath), "dist", engineBrowserName(browser)),
      browser,
    ),
    identity: settled.copyId && isGeckoFamily(browser)
      ? { addonId: geckoAddonId(args.projectPath, browser) }
      : settled.copyId
      ? { buildExtensionId: settled.plainId, controlledCopyId: loaded.extensionId ?? settled.copyId, extensionIdSource: loaded.source }
      : {},
    launch,
    contract: freshContract,
    replacedSession: replaced[0],
    landing,
    engineExit,
    deadStop,
    mediaPermission: mediaPermissionFor({ headless: visibility.headless, browser, noBrowser: Boolean(args.noBrowser) }),
    grants: grants?.granted.length ? { permissions: grants.granted, line: grants.line } : null,
    profile: startProfileAnswer({ carryover, kept: keptProfile, launchedPath: launchedProfile, projectPath: args.projectPath, browser, controlled: allowControl, isolated: isolatedRun, workerCacheCleared }),
    warnings: [
      profileReused && !args.noBrowser
        ? `${reusedProfileNote(freshContract?.profilePath ?? carryover.profilePath, { allowEval })}${settled.copyId && !settled.keyId && !isGeckoFamily(browser) ? ` That carry-over does not reach this controlled copy: its id ${loaded.extensionId ?? settled.copyId} is its own, so its chrome.storage starts empty and it holds no grants from the plain build's runs.` : ""}`
        : null,
      ...sessionIdentityWarnings(settled, loaded, args.projectPath, browser),
      grantProblem,
      grants?.warning,
      namedProfile ? namedProfileWarning(launchedProfile ?? carryover.profilePath) : toolbarPinWarning(toolbarPin),
      ...boot.warnings,
      markerWarning,
      idleWarning,
      stale.removed &&
        "Removed a Live Preview carrier left behind by an earlier dev session, so it was not loaded beside your extension here.",
      !stale.removed &&
        stale.note &&
        /Could not remove/i.test(stale.note) &&
        `${stale.note} A Live Preview carrier is still in ./extensions and the engine loads that folder, so this run has the debug companion beside your extension.`,
    ],
  });
}

async function buildManifestFolder(
  projectPath: string,
  root: string,
  browser: string,
  polyfill: boolean | undefined,
): Promise<{ dist: string } | { refusal: string }> {
  const expected = path.join(root, "dist", engineBrowserName(browser));
  const where = `${projectPath} is a manifest folder inside the package at ${root}, whose package.json lists extension, so the engine builds it into ${expected} and its start verb would launch ${projectPath}, the source, as if it were that build.`;

  reportProgress(`Building ${projectPath} for ${browser}`);
  const since = Date.now();
  const result = await runExtensionCli(
    ["build", projectPath, "--browser", browser, ...(polyfill !== undefined ? ["--polyfill", String(polyfill)] : [])],
    { cwd: projectPath, timeoutMs: buildBudgetMs(browser) },
  );

  if (result.code !== 0) {
    const tail = `${result.stdout}\n${result.stderr}`.trim().split("\n").slice(-20).join("\n");

    return {
      refusal: envelope({
        ok: false,
        command: schema.name,
        status: "build-failed",
        error: {
          code: "E_COMPILE",
          message: `${where} This server builds it first and launches that build, and the build ${result.timedOut ? "timed out" : `failed (${result.signal ? `signal ${result.signal}` : `exit code ${result.code}`})`}, so nothing was launched.`,
        },
        value: { projectPath, browser, projectRoot: root, distPath: expected, output: tail },
        hint: "Fix the error in value.output and call extension_start again.",
      }),
    };
  }

  const reported = readFreshContract(projectPath, browser, since)?.distPath;
  const dist = [reported, expected].find((dir): dir is string => typeof dir === "string" && dir.length > 0 && fs.existsSync(path.join(dir, "manifest.json")));

  if (dist) return { dist };

  return {
    refusal: envelope({
      ok: false,
      command: schema.name,
      status: "no-unpacked-extension",
      error: {
        code: "E_NO_DIST",
        name: "NoUnpackedExtension",
        message: `${where} The build exited cleanly but ${typeof reported === "string" && reported && reported !== expected ? `neither ${reported}, the folder the engine reported, nor ${expected}` : expected} holds a manifest.json, so nothing was launched rather than load the source.`,
      },
      value: { projectPath, browser, projectRoot: root, distPath: typeof reported === "string" && reported ? reported : expected },
      hint: `Build the package at ${root} and call extension_start with outputPath set to the folder that holds the built manifest.json.`,
    }),
  };
}

const ENGINE_COPY_LIMIT =
  "The engine loads the controlled copy as an unpacked extension and does not clear the disable reason a reused profile holds for it, so this server cannot reuse that profile with the control channel.";

function keptCopyRefusal(
  projectPath: string,
  browser: string,
  profilePath: string,
  held: { extensionId: string; path: string },
  allowEval: boolean,
): string {
  const asked = allowEval ? "allowEval" : "allowControl";
  const own = path.resolve(held.path) === path.resolve(controlledCopyPath(projectPath, browser))
    ? " It is this project's own controlled copy from an earlier controlled start here; being the same copy does not help, since the engine still loads it disabled."
    : "";

  return envelope({
    ok: false,
    command: schema.name,
    status: "profile-holds-controlled-copy",
    error: {
      code: "E_KEPT_PROFILE_CONTROLLED",
      message: `The kept profile ${profilePath} already holds a controlled copy (${held.extensionId}, loaded from ${held.path}) from an earlier allowControl or allowEval run, and a second controlled start on it comes up with that copy disabled (ERR_BLOCKED_BY_CLIENT on its pages), so nothing was launched.${own} ${ENGINE_COPY_LIMIT}`,
    },
    value: { projectPath, browser, profile: { path: profilePath, kept: true }, controlledCopyId: held.extensionId, controlledCopyPath: held.path },
    hint: `Drop allowControl and allowEval to run on this profile with its data, or pass profile: "<new folder>" (or delete ${profilePath}) to run ${asked} on a clean one.`,
  });
}

function disabledAnswer(facts: {
  projectPath: string;
  browser: string;
  pid: number;
  extensionId: string;
  profilePath: string;
  reasons: number[];
  kept: boolean;
  allowControl: boolean;
  warnings: string[];
}): string {
  const { projectPath, browser, extensionId, profilePath, reasons } = facts;

  return envelope({
    ok: false,
    command: schema.name,
    status: "extension-disabled",
    error: {
      code: "E_EXTENSION_DISABLED",
      message: `${browser} started, but its profile ${profilePath} lists the extension ${extensionId} as disabled (disable_reasons ${JSON.stringify(reasons)}), so its pages answer ERR_BLOCKED_BY_CLIENT and its background does not run. The session is still running.${facts.allowControl ? ` ${ENGINE_COPY_LIMIT}` : ""}`,
    },
    value: { projectPath, browser, pid: facts.pid, extensionId, extensionEnabled: false, disableReasons: reasons, profile: { path: profilePath, kept: facts.kept } },
    hint: `Call extension_stop {projectPath: ${JSON.stringify(projectPath)}, browser: ${JSON.stringify(browser)}}, then start again ${facts.allowControl ? "without allowControl and allowEval to keep this profile's data, or with profile: \"<new folder>\" for a clean one" : "with profile: \"<new folder>\", or delete that profile folder"}.`,
    warnings: facts.warnings,
  });
}

function buildOnlyAnswer(facts: {
  projectPath: string;
  browser: string;
  verb: "start" | "preview";
  distPath: unknown;
  output: string;
  warnings: string[];
}): string {
  const { projectPath, browser, verb, output } = facts;
  const built = verb === "start";
  const distPath = typeof facts.distPath === "string" && facts.distPath ? facts.distPath : path.join(projectPath, "dist", browser);
  const nothingRuns = "No browser was launched and no session is running, so nothing needs extension_stop or extension_wait, and the session verbs have nothing to attach to.";

  return envelope({
    ok: true,
    command: schema.name,
    status: built ? "built" : "not-launched",
    value: {
      projectPath,
      browser,
      verb,
      built,
      sessionRunning: false,
      exitCode: 0,
      ...(built ? { distPath } : {}),
      output: output.slice(0, 2000),
      ...(output.length > 2000 ? { outputTruncated: { shown: 2000, total: output.length, kept: "head" } } : {}),
    },
    hint: built
      ? `noBrowser: true builds and ends: the production build is at ${distPath} and the engine exited cleanly (exit code 0). ${nothingRuns} To run this build in ${browser}, call extension_start again without noBrowser (build: false launches the dist as it is); extension_build packages it and reports its size.`
      : `noBrowser: true with build: false or outputPath builds nothing and launches nothing: the engine exited cleanly (exit code 0) without touching the dist. ${nothingRuns} Drop noBrowser to launch the existing dist in ${browser}, or drop build: false to build it.`,
    warnings: facts.warnings,
  });
}

type IsolatedStartArgs = Parameters<typeof handler>[0];

function isolatedAnswer(answer: string, run: IsolatedRun, allowEval: boolean): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(answer);
  } catch {
    return answer;
  }

  if (!isEnvelope(parsed)) return answer;

  const frame = parsed as Envelope & { hint?: string };
  const value = frame.value && typeof frame.value === "object" && !Array.isArray(frame.value) ? (frame.value as Record<string, unknown>) : {};
  const isolated = {
    projectPath: run.dir,
    sourceProject: run.sourceProject,
    extensionDir: run.extensionDir,
    profile: run.profileDir,
    startedAt: run.startedAt,
  };

  return reframed({
    ok: frame.ok,
    command: frame.command,
    status: frame.status,
    value: { ...value, isolated },
    error: frame.error ?? undefined,
    warnings: frame.warnings,
    ...(frame.truncated !== undefined ? { truncated: frame.truncated } : {}),
    hint: frame.ok ? `${isolatedSentence(run, allowEval)} ${frame.hint ?? ""}`.trim() : `${frame.hint ?? ""} The isolated run folder ${run.dir} was removed; the person's own session was not touched.`.trim(),
  });
}

async function isolatedStart(args: IsolatedStartArgs, browser: string): Promise<string> {
  const clashing: string[] = (["replace", "outputPath", "noBrowser"] as const).filter((name) => Boolean(args[name]));
  if (args.build === false) clashing.push("build: false");

  if (clashing.length) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        message: `isolated builds the project itself into a temporary folder and launches it there, so ${clashing.join(", ")} ${clashing.length === 1 ? "does" : "do"} not apply with it.`,
      },
      hint: "Drop those arguments and call extension_start with isolated: true again, or drop isolated to run the project's own dist.",
    });
  }

  if (browser === "safari" || browser === "webkit-based") {
    return envelope({
      ok: false,
      command: schema.name,
      status: "unsupported-browser",
      error: {
        code: "E_UNSUPPORTED_BROWSER",
        message: "An isolated run launches through the engine's preview verb, which does not run Safari.",
      },
      hint: 'Use extension_dev with browser: "safari", which builds, packages and opens the Safari app.',
    });
  }

  const tooOld = await isolatedEngineRefusal(schema.name, args.projectPath);
  if (tooOld) return tooOld;

  const run = openIsolatedRun(args.projectPath, browser);
  const built = await buildIsolatedRun(schema.name, run);
  if (!built.ok) return built.refusal;

  const { isolated: _isolated, ...rest } = args;
  const answer = await handler({
    ...rest,
    projectPath: run.dir,
    browser,
    outputPath: run.extensionDir,
    profile: run.profileDir,
    headless: args.headless !== false,
    idleMinutes: args.idleMinutes ?? DEFAULT_IDLE_MINUTES,
    replace: false,
  });
  let parsed: { ok?: boolean } = {};

  try {
    parsed = JSON.parse(answer);
  } catch {
    parsed = {};
  }

  if (parsed.ok !== true) removeIsolatedRun(run.dir);

  return isolatedAnswer(answer, run, args.allowEval === true);
}
