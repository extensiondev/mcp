// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { LAUNCH_BROWSER, PROJECT_PATH } from "../lib/common-schema";
import { type CliResult, exactVersion, pinnedCliVersion, runExtensionCli } from "../lib/exec";
import {
  ENGINE_DOWNLOAD_RUNNING_HINT,
  INSTALL_RUNNING_HINT,
  engineDownloadLeftRunningMessage,
  engineDownloadStillRunningMessage,
  INSTALL_STOPPED_HINT,
  incompleteInstallHint,
  incompleteInstallMessage,
  installLeftRunningMessage,
  installRefusalShape,
  lockfileBytes,
  lockfileChange,
  lockfileSentence,
  installPidOf,
  installStillRunningMessage,
  installStoppedMessage,
  installerUnder,
  noteInstallStopped,
  pinnedEngineDownload,
  repairPlan,
  repairedInstallNote,
  settleInstall,
  waitedForInstallNote,
} from "../lib/project-install";
import { compareVersions, outputJsonVerdict, refusedTheOutputFlag, resolvedEngineFacts } from "../lib/engine-version";
import { engineUpgradeCommand, type ExtensionEngineSource, extensionEngineSource, projectEngineValue, readProjectEngine, runEngineTooOld } from "../lib/project-engine-check";
import { liveProjectSessions } from "../lib/session-browser";
import { lockfileOf } from "../lib/workspace-member";
import { readReadyContract } from "../lib/stop-ended";
import { channelAwareBuildWarnings } from "../lib/amo-update-url";
import { CARRIER_DIR_NAME, removeCarrier } from "../lib/carrier";
import { readZipEntryNames } from "../lib/zip-entries";
import { LARGE_ASSET_FLOOR, duplicateAssetSentence, findDuplicateAssets, largestFilesOf, listDistFiles, type SizedFile } from "../lib/duplicate-assets";
import {
  buildSummaryPath,
  readyContractPath,
  sessionPathHint,
  engineProjectRoot,
  sourceManifestPath,
  statedProjectRoot,
  storeMdPath,
  storeMdRepositoryNote,
} from "../lib/session-paths";
import { type Envelope, envelope, isEnvelope } from "../lib/envelope";
import { platformListed, toolListed } from "../lib/tool-policy";
import { manifestDivergence } from "../lib/manifest-by-browser";
import { droppedRuntimePages, engineNamesDroppedPage, isDroppedRuntimePageWarning } from "../lib/dropped-runtime-pages";
import { unshippedNamedFiles } from "../lib/unshipped-named-files";
import { specialFolderEntrypoints, specialFolderMissingNote, specialFolderSettings } from "../lib/special-folder-entries";
import { engineBrowserName } from "../lib/browser-family";
import { BUNDLE_ID_PATTERN, isSafariTarget } from "../lib/safari-dev-options";
import {
  SAFARI_BUILD_OPTION_SCHEMA,
  buildBudgetMs,
  buildTimeoutWords,
  keptTeamNote,
  safariBuildCliArgs,
  safariBuildRefusal,
  safariBuildTeam,
  type SafariBuildArgs,
} from "../lib/safari-build-options";
import { otherSafariRegistrations, safariHostAccess } from "../lib/safari-enable-read";
import { safariRunStep, safariSigningFrame } from "../lib/safari-signing";
import { teamUnknownToXcodeRefusal } from "../lib/xcode-teams";
import { isWasmPolicyLine } from "../lib/wasm-policy";
import { withoutEngineRepeats } from "../lib/engine-repeats";
import { reviewCoverageNotes, reviewDistReport, reviewRiskPointer, storeMdLine, wasmGrantLine } from "../lib/store-review";
import { npmLatest } from "../lib/npm-latest";
import { versionBehind } from "../lib/version-check";
import { handRunCommand, handRunSentence } from "../lib/store-md-toolchain";
import { dropTrailing, cutAt  } from "../lib/linear-text";
import { reportProgress } from "../lib/call-progress";
import { ruleDuration } from "../lib/time-rule";

const COMMAND = "extension_build";
const DEV_SESSION_OWNS_THE_DIST = "E_DEV_SESSION_DIST_SHARED" as const;
export const OUT_DIR_FLOOR = "4.1.36";
const SIDE_OUT_DIR = "build";

const OUT_DIR_REFUSED = /unknown option '--out-dir'|--out-dir/i;

export function resolveBuildOutDir(projectPath: string, outDir: string | undefined): string | null {
  const wanted = typeof outDir === "string" ? outDir.trim() : "";

  return wanted ? path.resolve(projectPath, wanted) : null;
}

function outDirRefusal(projectPath: string, outDir: string): string | null {
  const resolved = resolveBuildOutDir(projectPath, outDir);
  if (!resolved) return null;

  if (resolved === path.resolve(projectPath)) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        message: `outDir ${JSON.stringify(outDir)} is the project root; the build writes <outDir>/<browser>, so it needs a folder other than the project itself.`,
      },
      hint: 'Pass a folder such as outDir: "build", which writes build/<browser> and the zip beside it.',
    });
  }

  return null;
}

async function outDirEngineRefusal(projectPath: string): Promise<string | null> {
  let version: string | null;

  try {
    version = (await resolvedEngineFacts(projectPath)).version;
  } catch {
    return null;
  }

  if (version === null || (compareVersions(version, OUT_DIR_FLOOR) ?? 0) >= 0) return null;

  return envelope({
    ok: false,
    command: COMMAND,
    status: "engine-unsupported",
    error: {
      code: "E_ENGINE_TOO_OLD",
      message: `The project's Extension.js engine reports ${version}, and extension build takes --out-dir only from ${OUT_DIR_FLOOR} on, so outDir cannot be honored. Nothing was built.`,
    },
    hint: `Upgrade the project's engine with \`${engineUpgradeCommand(projectPath)}\` to build into outDir, or build without outDir after extension_stop on the session that serves dist/<browser>.`,
  });
}

function within(inner: string, outer: string): boolean {
  const relative = path.relative(outer, inner);

  return relative === "" || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..");
}

function realFolder(folder: string): string {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    const parent = path.dirname(folder);

    return parent === folder ? folder : path.join(realFolder(parent), path.basename(folder));
  }
}

/* @invariant A BUILD NEVER WRITES OVER A FOLDER A LIVE SESSION SERVES. From
 * Extension.js 4.4.4 a dev session can serve a folder other than
 * dist/<browser>, and ready.json's distPath names it. A build is refused when
 * the folder it writes is, holds or sits inside a served one, whichever
 * browser the session runs. A session whose contract names no folder, or
 * belongs to another process, counts as serving dist/<browser> as well.
 * While any live session holds a folder in dist/, whichever browser it runs,
 * a build without outDir goes to build/<browser> with its zip in build/ and
 * says so once, so every browser's build and zip share one root while it
 * runs (ledgers 1871, 1937). It stays in dist/ only when that folder is
 * served too or the engine predates --out-dir; it is refused then only if
 * dist/<browser> itself is served.
 */
function sessionsServing(projectPath: string, output: string): Array<{ browser: string; pid: number; folder: string }> {
  const target = realFolder(output);

  return liveProjectSessions(projectPath).flatMap(({ browser, pid }) => {
    const contract = readReadyContract(projectPath, browser);
    const named = typeof contract?.distPath === "string" && contract.distPath ? [contract.distPath] : [];
    const usual = named.length > 0 && contract?.pid === pid ? [] : [path.join(engineProjectRoot(projectPath), "dist", engineBrowserName(browser))];
    const folder = [...named, ...usual].find((served) => within(target, realFolder(served)) || within(realFolder(served), target));

    return folder ? [{ browser, pid, folder }] : [];
  });
}

function liveSessionsWho(serving: Array<{ pid: number }>): string {
  const pids = serving.map((session) => session.pid);

  return pids.length === 1 ? `A live dev session (pid ${pids[0]})` : `Live dev sessions (pids ${pids.join(", ")})`;
}

function sideBuildNote(projectPath: string, holders: Array<{ pid: number; folder: string }>, name: string, zip: boolean, kept: string[]): string {
  const stay = kept.length ? `; the ${kept.join(", ")} build${kept.length === 1 ? "" : "s"} already in dist/ stay${kept.length === 1 ? "s" : ""} there` : "";
  const served = [...new Set(holders.map(({ folder }) => path.relative(engineProjectRoot(projectPath), folder).split(path.sep).join("/")))].join(", ");
  const one = holders.length === 1;

  return `${liveSessionsWho(holders)} ${one ? "serves" : "serve"} ${served}, so this build went to ${SIDE_OUT_DIR}/${name}${zip ? ` and its zip to ${SIDE_OUT_DIR}/` : ""} instead (as outDir "${SIDE_OUT_DIR}"), leaving the session${one ? "" : "s"} untouched; every browser builds to ${SIDE_OUT_DIR}/ while ${one ? "it runs" : "they run"}${stay}.`;
}

function builtFoldersIn(root: string, skip: (folder: string) => boolean): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, "manifest.json")) && !skip(path.join(root, entry.name)))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/* @invariant ONE RELEASE, TWO FOLDERS, BOTH NAMED. A build that stays in
 * dist/ beside a live session (an engine before --out-dir, or build/<browser>
 * served) names where a sibling went to build/, and a build/ build names the
 * dist/ builds it left, so every folder is answered (ledgers 1898, 1937).
 */
function sideBuildsElsewhere(projectPath: string, browser: string, sideDir: string): string[] {
  return liveProjectSessions(projectPath)
    .filter((session) => session.browser !== browser)
    .flatMap(({ browser: other }) => {
      const name = engineBrowserName(other);
      const serving = sessionsServing(projectPath, path.join(engineProjectRoot(projectPath), "dist", name));
      if (!serving.length || !fs.existsSync(path.join(sideDir, name, "manifest.json"))) return [];

      const zip = newestZip(sideDir, 0, (file) => file.toLowerCase().endsWith(`-${other}.zip`));

      return [`The ${other} build is in ${SIDE_OUT_DIR}/${name}${zip ? ` and its zip is ${SIDE_OUT_DIR}/${path.basename(zip)}` : ""}, not dist/: ${liveSessionsWho(serving)} ${serving.length === 1 ? "serves" : "serve"} dist/${name}, so ${other} builds go to ${SIDE_OUT_DIR}/ while it runs.`];
    });
}

function devSessionOwnsOutputRefusal(serving: Array<{ browser: string; pid: number }>, output: string, call: { projectPath: string; browser?: string }, start: number, warnings: string[], oldEngine: boolean): string {
  const browser = call.browser ?? "chrome";
  const pids = serving.map((session) => session.pid);
  const browsers = [...new Set(serving.map((session) => session.browser))];
  const who = liveSessionsWho(serving);
  const stop = `extension_stop ${JSON.stringify({ projectPath: call.projectPath, browser: browsers[0] })}, then extension_build ${JSON.stringify(call)}`;

  return envelope({
    ok: false,
    command: COMMAND,
    status: "build-refused",
    error: {
      code: DEV_SESSION_OWNS_THE_DIST,
      message: `${who} for ${browsers.join(", ")} ${pids.length === 1 ? "is" : "are"} running on this project and ${pids.length === 1 ? "serves" : "serve"} ${output}, the folder this build would write. A production bundle written over it pulls the files out from under that browser, so nothing was built and the session is untouched.`,
    },
    value: { browser, duration: Date.now() - start, livePids: pids, outputPath: output },
    warnings,
    hint: oldEngine
      ? `Call ${stop}; or upgrade the engine with \`${engineUpgradeCommand(call.projectPath)}\` and this call builds into ${SIDE_OUT_DIR}/${browser} beside the session on its own.`
      : `Pass an outDir the session does not serve to build next to it, or call ${stop}.`,
  });
}

interface EngineSafariSummary {
  appName?: string;
  bundleId?: string;
  bundleIdDerived?: boolean;
  appPath?: string;
  xcodeProjectPath?: string;
  macOsOnly?: boolean;
}

interface EngineBuildSummary {
  browser?: string;
  output_path?: string;
  total_assets?: number;
  total_bytes?: number;
  largest_asset_bytes?: number;
  warnings_count?: number;
  errors_count?: number;
  warnings?: string[];
  safari?: EngineSafariSummary;
  zip_artifacts?: Array<{ kind?: string; path?: string; size?: number; root?: string; project_dir?: string }>;
  addon_lint?: EngineAddonLint;
  toolchain?: EngineToolchain;
}

interface EngineAddonLint {
  status?: string;
  findings?: number;
  reason?: string;
}

interface EngineToolchain {
  node?: string;
  extension_js?: string;
  package_manager?: { name?: string; version?: string };
}

export const AMO_REVIEWER_NOTE = "amo-reviewer-note.md";

export const ADDON_LINT_INSTALL = "npm install -D addons-linter";

const PLATFORM_LINT_BYTES = 2 * 1024 * 1024;

const LINTED_TEXT = /\.(?:[cm]?js|jsm|html?|json|css)$/i;

export interface AddonLintValue {
  status: "linted" | "missing" | "failed" | "skipped";
  findings?: number;
  reason?: string;
  reviewerNotePath?: string;
  installHint?: string;
}

/* @invariant A SKIPPED AMO LINT IS AN ANSWER, NOT A SILENCE. The engine
 * records summary.addon_lint on every build (linted with a count, missing
 * when addons-linter is not installed, failed, or skipped by mode, browser
 * or config) and prints the missing case as one info line that this tool
 * never relayed; and its writer removes dist/amo-reviewer-note.md only when
 * a lint ran and found nothing, so the missing path leaves an earlier run's
 * note beside a new dist. A Firefox build therefore answered clean while a
 * stale note sat there (ledger 425). The answer carries value.addonLint, a
 * missing lint is a warning with the install line and the config key only
 * when the platform will not lint the build by itself (script, HTML, JSON
 * and CSS above 2 MiB); below that the install line stays in
 * value.addonLint with the one case that needs it, a package sent to Firefox
 * Add-ons by hand. A note older than this build is named as stale. The toolchain the engine
 * writes beside it (node, package manager, Extension.js) is answered as
 * value.toolchain instead of being a sentence the person is told to copy
 * into a reviewer note by hand (ledger 424). */
export function addonLintFrame(summary: EngineBuildSummary | null, distRoot: string, since: number, files: SizedFile[]): { value: AddonLintValue | null; warnings: string[] } {
  const lint = summary?.addon_lint;
  const status = typeof lint?.status === "string" ? lint.status : "";
  if (!lint || !["linted", "missing", "failed", "skipped"].includes(status)) return { value: null, warnings: [] };

  const notePath = path.join(distRoot, AMO_REVIEWER_NOTE);
  let noteWrittenAt: number | null = null;

  try {
    noteWrittenAt = fs.statSync(notePath).mtimeMs;
  } catch {
  }

  const noteIsCurrent = noteWrittenAt !== null && noteWrittenAt >= since - COARSE_MTIME_CLOCK_SLACK_MS;
  const warnings: string[] = [];

  const textBytes = files.reduce((sum, file) => (LINTED_TEXT.test(file.path) ? sum + file.size : sum), 0);
  const platformLints = textBytes <= PLATFORM_LINT_BYTES;

  if (status === "missing" && !platformLints) {
    warnings.push(
      `The addons.mozilla.org lint did not run: addons-linter is not installed, and this build has more than 2 MiB of script, HTML, JSON and CSS, so extension.dev does not lint it when its build finishes. Install it (${ADDON_LINT_INSTALL}) and build again, or set commands.build.addonLint to false in extension.config.js to skip it.`,
    );
  }

  if (status === "failed") {
    warnings.push(`The addons.mozilla.org lint failed to run${lint.reason ? ` (${lint.reason})` : ""}, so this answer carries no findings from Mozilla's linter for the package.`);
  }

  if (noteWrittenAt !== null && !noteIsCurrent && status !== "linted") {
    warnings.push(
      `${notePath} was written by an earlier build (${new Date(noteWrittenAt).toISOString()}), not by this one: the lint that writes it did not run now, so its findings are stale and do not describe this package.`,
    );
  }

  return {
    value: {
      status: status as AddonLintValue["status"],
      ...(typeof lint.findings === "number" ? { findings: lint.findings } : {}),
      ...(lint.reason ? { reason: lint.reason } : {}),
      ...(noteIsCurrent ? { reviewerNotePath: notePath } : {}),
      ...(status === "missing" ? { installHint: platformLints ? `${ADDON_LINT_INSTALL}, only to submit by hand: extension.dev lints the Firefox builds it makes` : ADDON_LINT_INSTALL } : {}),
    },
    warnings,
  };
}

export interface EngineLabels {
  source: ExtensionEngineSource;
  pin: string;
  declared?: string | null;
  installed?: string | null;
}

export interface ToolchainValue {
  node: string;
  extensionJs?: string;
  extensionJsSource?: ExtensionEngineSource;
  extensionJsServerPin?: string;
  extensionJsDeclared?: string;
  extensionJsInstalled?: string;
  packageManager?: { name: string; version: string };
}

/* @invariant THE EXTENSION.JS VERSION A BUILD ANSWERS SAYS WHOSE ENGINE IT IS.
 * The engine writes its own version into summary.toolchain.extension_js, and
 * a build that starts on a project with no node_modules/extension runs this
 * server's pin, which then installs the project's own engine; the answer
 * carried "4.4.2" bare and the agent told the person the project's own
 * Extension.js was 4.4.2 while it held 4.1.32 (ledger 1762). extensionJs
 * stays the engine that ran; extensionJsSource names whose it is (project,
 * server-pin or override, read from the same invocation the spawn uses),
 * and the project's declared and installed versions ride beside it, with
 * the server's pin when the project's own engine ran a different one. */
export function toolchainValue(summary: EngineBuildSummary | null, labels?: EngineLabels): ToolchainValue | null {
  const chain = summary?.toolchain;
  if (!chain || typeof chain.node !== "string" || !chain.node) return null;

  const pm = chain.package_manager;
  const ran = typeof chain.extension_js === "string" && chain.extension_js ? chain.extension_js : null;
  const pinDiffers = labels !== undefined && labels.source !== "server-pin" && labels.pin !== "" && labels.pin !== "latest" && labels.pin !== ran;

  return {
    node: chain.node,
    ...(ran ? { extensionJs: ran } : {}),
    ...(ran && labels ? { extensionJsSource: labels.source } : {}),
    ...(ran && pinDiffers ? { extensionJsServerPin: labels.pin } : {}),
    ...(ran && labels?.declared ? { extensionJsDeclared: labels.declared } : {}),
    ...(ran && labels?.installed ? { extensionJsInstalled: labels.installed } : {}),
    ...(pm && typeof pm.name === "string" && typeof pm.version === "string" ? { packageManager: { name: pm.name, version: pm.version } } : {}),
  };
}

async function undeclaredEngineNote(projectPath: string, toolchain: ToolchainValue | null): Promise<string | null> {
  if (!toolchain?.extensionJs || toolchain.extensionJsSource !== "server-pin" || toolchain.extensionJsDeclared || toolchain.extensionJsInstalled) return null;

  const latest = await npmLatest("extension");
  const newer = latest && versionBehind(toolchain.extensionJs, latest) ? ` npm has ${latest}.` : "";

  return `This build ran this server's own extension@${toolchain.extensionJs}: ${projectPath} does not depend on Extension.js, so nothing in it runs dev or build without this server.${newer} extension_create (projectName: ${projectPath}, template: "none") adds the scripts, the dependency and the ignore lines.`;
}

export function serverPinBuildNote(projectPath: string, toolchain: ToolchainValue | null): string | null {
  if (!toolchain?.extensionJs || toolchain.extensionJsSource !== "server-pin") return null;

  const ran = toolchain.extensionJs;
  const declared = toolchain.extensionJsDeclared ?? null;
  const installed = toolchain.extensionJsInstalled ?? null;
  const declaredBase = declared && /^\d+\.\d+\.\d+/.test(exactVersion(declared)) ? exactVersion(declared) : null;
  const differs = installed ? installed !== ran : declaredBase !== null && declaredBase !== ran;
  if (!differs) return null;

  const project = [declared ? `declares extension ${declared}` : null, installed ? `now has extension@${installed} in node_modules/extension` : null].filter(Boolean).join(" and ");

  return `This build ran this server's pinned extension@${ran}, not the project's own Extension.js: ${projectPath} had no node_modules/extension when it started. The project ${project}, ${installed ? "which every later local build runs" : "which a local build runs once it is installed"}, so value.toolchain.extensionJs (${ran}) is not the project's version.`;
}

interface PersistedSummary {
  file: string;
  summary: EngineBuildSummary | null;
}

function readBuildSummary(
  projectPath: string,
  browser: string,
  since: number,
): PersistedSummary {
  const file = buildSummaryPath(projectPath, browser);

  try {
    const stat = fs.statSync(file);

    if (stat.mtimeMs >= since - COARSE_MTIME_CLOCK_SLACK_MS) {
      const summary = JSON.parse(fs.readFileSync(file, "utf8"));
      if (summary && typeof summary === "object") return { file, summary };
    }
  } catch {}

  return { file, summary: null };
}

interface EngineOutput {
  frame: Envelope | null;
  narration: string;
}

function readEngineOutput(stdout: string, stderr: string): EngineOutput {
  let frame: Envelope | null = null;
  const rest: string[] = [];

  for (const line of stdout.split("\n")) {
    const text = line.trim();

    if (!frame && text.startsWith("{")) {
      let parsed: unknown = null;

      try {
        parsed = JSON.parse(text);
      } catch {}

      if (isEnvelope(parsed)) {
        frame = parsed;
        continue;
      }
    }

    rest.push(line);
  }

  const narration = [rest.join("\n").trim(), stderr.trim()]
    .filter(Boolean)
    .join("\n");

  return { frame, narration };
}

export type BuildMode = "development" | "production" | "none";

const BUILD_MODES = new Set<string>(["development", "production", "none"]);

const NARRATED_MODE = /built for (development|production)\b/i;

/* @invariant THE ANSWER NAMES THE MODE THE ENGINE BUILT, NOT THE ONE ASKED
 * FOR. extension build --output json records `value.mode` as the mode the
 * build resolved to (production when no --mode was passed), and its narration
 * says "Extension built for <mode> in dist/<browser>"; a development and a
 * production build of one browser land in the same dist/<browser> unless
 * outDir separates them, so after two builds nothing else says which one is
 * there (ledger 419). The frame's word comes first, the narration second, and
 * only an engine that says neither is taken at the argument's word. */
export function builtMode(frame: Envelope | null, narration: string, requested: BuildMode | undefined): BuildMode {
  const recorded = (frame?.value as { mode?: unknown } | null | undefined)?.mode;
  if (typeof recorded === "string" && BUILD_MODES.has(recorded)) return recorded as BuildMode;

  const said = NARRATED_MODE.exec(narration)?.[1]?.toLowerCase();
  if (said === "development" || said === "production") return said;

  return requested ?? "production";
}

export function modeSentence(mode: BuildMode): string {
  if (mode === "development") {
    return "This is a development build (readable code, source maps, NODE_ENV=development), the one Playwright and e2e harnesses load; a store takes the production build, which extension_build makes without mode.";
  }

  return mode === "none" ? "This build ran with the bundler's mode unset (mode: \"none\")." : "";
}

function engineSummaries(frame: Envelope | null): EngineBuildSummary[] {
  const value = frame?.value as { summaries?: unknown } | null | undefined;
  if (!value || !Array.isArray(value.summaries)) return [];

  return value.summaries.filter(
    (entry): entry is EngineBuildSummary =>
      Boolean(entry) && typeof entry === "object",
  );
}

function summaryForBrowser(
  summaries: EngineBuildSummary[],
  browser: string,
): EngineBuildSummary | null {
  return (
    summaries.find((entry) => entry.browser === browser) ?? summaries[0] ?? null
  );
}

function builtEntrypoints(
  distDir: string,
): Array<{ role: string; path: string; present: boolean }> {
  let manifest: Record<string, unknown>;

  try {
    manifest = JSON.parse(
      fs.readFileSync(path.join(distDir, "manifest.json"), "utf8"),
    );
  } catch {
    return [];
  }

  const out: Array<{ role: string; path: string; present: boolean }> = [];

  const add = (role: string, ref: unknown) => {
    if (typeof ref !== "string") return;

    out.push({
      role,
      path: ref,
      present: fs.existsSync(path.join(distDir, cutAt(ref, "?#").replace(/^\.?\//, ""))),
    });
  };

  const bg = manifest.background as Record<string, unknown> | undefined;
  if (bg?.service_worker) add("background.service_worker", bg.service_worker);
  if (bg?.page) add("background.page", bg.page);

  if (Array.isArray(bg?.scripts))
    {bg.scripts.forEach((s) => add("background.scripts", s));}

  const action = (manifest.action || manifest.browser_action) as
    | Record<string, unknown>
    | undefined;
  if (action?.default_popup) add("action.default_popup", action.default_popup);

  const pageAction = manifest.page_action as
    | Record<string, unknown>
    | undefined;

  if (pageAction?.default_popup)
    {add("page_action.default_popup", pageAction.default_popup);}

  const cs = manifest.content_scripts as
    | Array<Record<string, unknown>>
    | undefined;

  if (Array.isArray(cs)) {
    cs.forEach((c, i) => {
      if (Array.isArray(c.js))
        {c.js.forEach((j) => add(`content_scripts[${i}].js`, j));}

      if (Array.isArray(c.css))
        {c.css.forEach((s) => add(`content_scripts[${i}].css`, s));}
    });
  }

  add("devtools_page", manifest.devtools_page);
  add("options_page", manifest.options_page);
  const optionsUi = manifest.options_ui as Record<string, unknown> | undefined;
  if (optionsUi?.page) add("options_ui.page", optionsUi.page);

  const sidePanel = manifest.side_panel as Record<string, unknown> | undefined;

  if (sidePanel?.default_path)
    {add("side_panel.default_path", sidePanel.default_path);}

  const sidebarAction = manifest.sidebar_action as
    | Record<string, unknown>
    | undefined;

  if (sidebarAction?.default_panel)
    {add("sidebar_action.default_panel", sidebarAction.default_panel);}

  const overrides = manifest.chrome_url_overrides as
    | Record<string, unknown>
    | undefined;

  if (overrides) {
    for (const [key, ref] of Object.entries(overrides)) {
      add(`chrome_url_overrides.${key}`, ref);
    }
  }

  const dnr = manifest.declarative_net_request as
    | Record<string, unknown>
    | undefined;

  if (dnr && Array.isArray(dnr.rule_resources)) {
    dnr.rule_resources.forEach((r, i) => {
      if (r && typeof r === "object") {
        add(
          `declarative_net_request[${i}].path`,
          (r as Record<string, unknown>).path,
        );
      }
    });
  }

  return out;
}

function engineSanitize(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9 ]/gi, "")
    .trim()
    .replace(/\s+/g, "-");
}

function newestZip(
  dir: string,
  since: number,
  match?: (name: string) => boolean,
): string | null {
  try {
    const fresh = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".zip") && (!match || match(name)))
      .map((name) => {
        const full = path.join(dir, name);

        return { full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .filter((entry) => entry.mtimeMs >= since - COARSE_MTIME_CLOCK_SLACK_MS)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    return fresh[0]?.full ?? null;
  } catch {
    return null;
  }
}

function engineZipBase(distDir: string, projectPath: string): string {
  let manifest: Record<string, unknown> = {};

  try {
    manifest = JSON.parse(
      fs.readFileSync(path.join(distDir, "manifest.json"), "utf8"),
    );
  } catch {}

  const rawName =
    typeof manifest.name === "string" && !/^__MSG_.+__$/.test(manifest.name)
      ? manifest.name
      : path.basename(path.resolve(projectPath));
  const version =
    typeof manifest.version === "string" && manifest.version
      ? manifest.version
      : "0.0.0";

  return `${engineSanitize(rawName)}-${version}`;
}

function zipFromSummary(
  summary: EngineBuildSummary | null,
  kind: "dist" | "source",
  since: number,
): string | null {
  for (const artifact of summary?.zip_artifacts ?? []) {
    if (artifact?.kind !== kind || typeof artifact.path !== "string") continue;
    if (freshFile(artifact.path, since)) return path.resolve(artifact.path);
  }

  return null;
}

const COARSE_MTIME_CLOCK_SLACK_MS = 1000;

function freshFile(file: string, since: number): boolean {
  try {
    return fs.statSync(file).mtimeMs >= since - COARSE_MTIME_CLOCK_SLACK_MS;
  } catch {
    return false;
  }
}

function explicitZipStem(zipFilename: string): string {
  const flat = path.basename(zipFilename.trim());
  const safe = dropTrailing([...flat].filter((ch) => !'<>:"/\\|?*'.includes(ch) && ch.charCodeAt(0) > 0x1f).join(""), ".").trim();

  return (safe || "extension").replace(/\.zip$/i, "");
}

function locateDistZip(
  projectPath: string,
  distRoot: string,
  browser: string,
  zipFilename: string | undefined,
  since: number,
  summary: EngineBuildSummary | null,
): string | null {
  const fromSummary = zipFromSummary(summary, "dist", since);
  if (fromSummary) return fromSummary;

  const distDir = path.resolve(distRoot, engineBrowserName(browser));
  const stem = zipFilename
    ? explicitZipStem(zipFilename)
    : engineZipBase(distDir, projectPath);
  const suffix = `-${browser}`;
  const named = stem.toLowerCase().endsWith(suffix) ? stem : `${stem}${suffix}`;
  const expected = path.join(distRoot, `${named}.zip`);
  if (freshFile(expected, since)) return expected;

  return (
    newestZip(
      distRoot,
      since,
      (name) => name.toLowerCase().endsWith(`${suffix}.zip`),
    ) ??
    newestZip(distDir, since)
  );
}

function locateSourceZip(
  projectPath: string,
  distRoot: string,
  browser: string,
  zipFilename: string | undefined,
  since: number,
  summary: EngineBuildSummary | null,
): string | null {
  const fromSummary = zipFromSummary(summary, "source", since);
  if (fromSummary) return fromSummary;

  const distDir = path.resolve(distRoot, engineBrowserName(browser));
  const stem = zipFilename
    ? explicitZipStem(zipFilename)
    : engineZipBase(distDir, projectPath);
  const expected = path.join(distRoot, `${stem}-source.zip`);
  if (freshFile(expected, since)) return expected;

  return newestZip(distRoot, since, (name) => name.endsWith("-source.zip"));
}

export const schema = {
  name: "extension_build",
  description:
    "Build an extension into dist/{browser}/ on this machine, one browser a call. extension_dev or extension_start run it. Installs missing dependencies; manifest errors refuse it unless skipValidation. Answers the output path, warnings and store review risks; extension_analyze reads it. Local only: extension_builds_read and extension_builds_act cover extension.dev. Safari needs macOS with Xcode.",
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: PROJECT_PATH,
      browser: LAUNCH_BROWSER,
      zip: {
        type: "boolean",
        default: false,
        description: "Also write a .zip.",
      },
      zipSource: {
        type: "boolean",
        default: false,
        description: "Also zip the source.",
      },
      zipFilename: {
        type: "string",
        description: "Zip file name.",
      },
      polyfill: {
        type: "boolean",
        default: false,
        description: "Cross-browser polyfill.",
      },
      silent: {
        type: "boolean",
        default: false,
        description: "Suppress build output.",
      },
      mode: {
        type: "string",
        enum: ["development", "production", "none"],
        default: "production",
        description:
          "development: readable, source maps (with outDir); none: unset.",
      },
      skipValidation: {
        type: "boolean",
        default: false,
        description:
          "Build despite manifest errors; none are reported.",
      },
      outDir: {
        type: "string",
        description:
          "Build folder instead of dist (Extension.js 4.1.36+).",
      },
      ...SAFARI_BUILD_OPTION_SCHEMA,
    },
    required: ["projectPath"],
  },
};

export { BUNDLE_ID_PATTERN };

const MARKER_FILE_NAME = "managed-by-extension-dev-mcp.json";

interface Contamination {
  paths: string[];
  unchecked: string[];
}

function namesCarrier(entryName: string): boolean {
  return entryName === CARRIER_DIR_NAME || entryName === MARKER_FILE_NAME;
}

function carrierEntriesInZip(zipPath: string): Contamination {
  const listing = readZipEntryNames(zipPath);
  if (!listing.readable) return { paths: [], unchecked: [zipPath] };

  const hits = listing.names
    .filter((name) => name.split("/").some(namesCarrier))
    .map((name) => `${zipPath} -> ${name}`);

  return { paths: hits, unchecked: [] };
}

function carrierContamination(dir: string, depth = 0): Contamination {
  if (depth > 4) return { paths: [], unchecked: [] };

  let entries: fs.Dirent[];

  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { paths: [], unchecked: [] };
  }

  const found: Contamination = { paths: [], unchecked: [] };

  const absorb = (other: Contamination) => {
    found.paths.push(...other.paths);
    found.unchecked.push(...other.unchecked);
  };

  for (const entry of entries) {
    const full = path.join(dir, entry.name);

    if (namesCarrier(entry.name)) {
      found.paths.push(full);
      continue;
    }

    if (entry.isDirectory()) {
      absorb(carrierContamination(full, depth + 1));
      continue;
    }

    if (entry.isFile() && entry.name.endsWith(".zip")) {
      absorb(carrierEntriesInZip(full));
    }
  }

  return found;
}

interface ValidationPreflight {
  valid: boolean;
  buildBlocking: boolean;
  errors: string[];
  warnings: string[];
  listing: string[];
  refusedKeys: string[];
  proposedGeckoId?: string;
}

type PreflightOutcome =
  | { state: "ran"; preflight: ValidationPreflight }
  | { state: "could-not-run"; reason: string };

function withListingAfterBuild(preflight: ValidationPreflight, listing: string[]): string[] {
  const kept = preflight.warnings.filter((line) => !preflight.listing.includes(line));
  const at = preflight.warnings.findIndex((line) => preflight.listing.includes(line));

  kept.splice(at < 0 ? 0 : at, 0, ...listing);

  return kept;
}

async function validationPreflight(
  projectPath: string,
  browser: string,
): Promise<PreflightOutcome> {
  try {
    const manifestValidate = await import("./manifest-validate");
    const parsed = JSON.parse(
      await manifestValidate.handler({ projectPath, browsers: [browser], include: ["storeReadiness"] }),
    );

    if (
      parsed?.ok === false &&
      /^manifest-(unreadable|not-found|path-refused)$/.test(String(parsed?.status ?? ""))
    ) {
      return {
        state: "could-not-run",
        reason: String(parsed?.error?.message || parsed?.status || "the validator refused"),
      };
    }

    const value = parsed?.value ?? {};

    return {
      state: "ran",
      preflight: {
        valid: Boolean(value.valid),
        buildBlocking: Boolean(value.buildBlocking),
        errors: Array.isArray(value.errors) ? value.errors : [],
        warnings: [...(Array.isArray(value.storeReadiness) ? value.storeReadiness : []), ...(Array.isArray(value.warnings) ? value.warnings : [])],
        listing: manifestValidate.storeListingLines(projectPath, [browser]),
        refusedKeys: Array.isArray(value.browserSupport?.[browser]?.refusedKeys) ? value.browserSupport[browser].refusedKeys : [],
        ...(typeof value.proposedGeckoId === "string" ? { proposedGeckoId: value.proposedGeckoId } : {}),
      },
    };
  } catch (err) {
    return {
      state: "could-not-run",
      reason: `the validator threw: ${(err as Error)?.message ?? String(err)}`,
    };
  }
}

export async function handler(args: {
  projectPath: string;
  browser?: string;
  zip?: boolean;
  zipSource?: boolean;
  zipFilename?: string;
  polyfill?: boolean;
  silent?: boolean;
  mode?: "development" | "production" | "none";
  skipValidation?: boolean;
  outDir?: string;
} & SafariBuildArgs): Promise<string> {
  const start = Date.now();
  const browser = args.browser ?? "chrome";
  const safari = isSafariTarget(browser);
  const safariRefusal = safariBuildRefusal(COMMAND, browser, args, start);
  if (safariRefusal) return safariRefusal;

  let outDir = resolveBuildOutDir(args.projectPath, args.outDir);

  if (outDir) {
    const invalid = outDirRefusal(args.projectPath, String(args.outDir));
    if (invalid) return invalid;

    const tooOld = await outDirEngineRefusal(args.projectPath);
    if (tooOld) return tooOld;
  }

  const liveSameBrowser = liveProjectSessions(args.projectPath).filter((session) => session.browser === browser);
  const outputPath = path.join(outDir ?? path.join(engineProjectRoot(args.projectPath), "dist"), engineBrowserName(browser));
  const serving = sessionsServing(args.projectPath, outputPath);
  const served = path.relative(engineProjectRoot(args.projectPath), outputPath).split(path.sep).join("/");
  const distFolder = path.join(engineProjectRoot(args.projectPath), "dist");
  const sideDir = outDir ? null : resolveBuildOutDir(args.projectPath, SIDE_OUT_DIR);
  const holders = sideDir ? sessionsServing(args.projectPath, distFolder) : [];
  const sideFree = holders.length > 0 && sideDir !== null && sessionsServing(args.projectPath, path.join(sideDir, engineBrowserName(browser))).length === 0;
  const engineTooOld = sideFree ? (await outDirEngineRefusal(args.projectPath)) !== null : false;

  if (serving.length > 0 && (!sideFree || engineTooOld)) {
    const checked = args.skipValidation ? null : await validationPreflight(args.projectPath, browser);

    return devSessionOwnsOutputRefusal(serving, served, args, start, checked?.state === "ran" ? checked.preflight.warnings : [], engineTooOld);
  }

  const sideNote = sideFree && !engineTooOld && sideDir ? sideBuildNote(args.projectPath, holders, engineBrowserName(browser), args.zip === true, builtFoldersIn(distFolder, (folder) => folder === outputPath || sessionsServing(args.projectPath, folder).length > 0)) : null;
  const elsewhere = sideNote || !sideDir ? [] : sideBuildsElsewhere(args.projectPath, browser, sideDir);
  if (sideNote) outDir = sideDir;

  const signingTeam = safariBuildTeam(args.projectPath, browser, args.developmentTeam);
  const teamRefusal = await teamUnknownToXcodeRefusal(COMMAND, browser, signingTeam.team, start);
  if (teamRefusal) return teamRefusal;

  const carrierCleanup = removeCarrier(args.projectPath);
  const carrierNotes: string[] = sideNote ? [sideNote] : [];

  if (carrierCleanup.removed) {
    carrierNotes.push(
      "Removed the extension.dev live-preview carrier from ./extensions before building. It was a debug companion an older server placed there, not part of your extension, and it is no longer offered.",
    );
  } else if (carrierCleanup.note) {
    carrierNotes.push(carrierCleanup.note);
  }

  const preflightOutcome = args.skipValidation
    ? null
    : await validationPreflight(args.projectPath, browser);
  const preflight =
    preflightOutcome?.state === "ran" ? preflightOutcome.preflight : null;

  if (preflightOutcome?.state === "could-not-run") {
    carrierNotes.push(
      `Manifest validation did not run before this build (${preflightOutcome.reason}), so nothing below was checked against the manifest rules. Run extension_manifest_validate on its own to see why.`,
    );
  }

  if (preflight?.buildBlocking) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "manifest-blocked",
      error: {
        code: "E_MANIFEST_BLOCKING",
        message:
          "Build refused: the manifest has errors that produce a broken extension even when the bundler succeeds.",
      },
      value: {
        browser,
        errors: preflight.errors,
        ...(preflight.refusedKeys.length ? { refusedKeys: preflight.refusedKeys } : {}),
        duration: Date.now() - start,
      },
      warnings: [...carrierNotes, ...preflight.warnings],
      hint:
        "Fix the errors above, then build again. Run extension_manifest_validate for the full report. " +
        "To build anyway (for example to inspect the broken output), pass skipValidation: true.",
    });
  }

  const warnings: string[] = carrierNotes;

  const cliArgs = ["build", args.projectPath, "--browser", browser];
  if (outDir) cliArgs.push("--out-dir", outDir);
  if (args.zip) cliArgs.push("--zip");
  if (args.zipSource) cliArgs.push("--zip-source");
  if (args.zipFilename) cliArgs.push("--zip-filename", args.zipFilename);
  if (args.polyfill) cliArgs.push("--polyfill");
  if (args.silent) cliArgs.push("--silent");
  if (args.mode) cliArgs.push("--mode", args.mode);
  if (safari) cliArgs.push(...safariBuildCliArgs(args, signingTeam.team));
  if (signingTeam.kept) warnings.push(keptTeamNote(signingTeam.team));

  const install = await settleInstall(args.projectPath);

  if (install.state === "running") {
    const fetching = install.running.fetching && pinnedEngineDownload(args.projectPath) === install.running.fetching ? install.running.fetching : null;

    return envelope({
      ok: true,
      command: COMMAND,
      status: "installing",
      value: {
        browser,
        built: false,
        waitingOn: fetching ? "engine-download" : "dependency-install",
        ...(fetching ? { engine: fetching } : {}),
        ...installPidOf(install.running),
        waitedMs: install.waitedMs,
        duration: Date.now() - start,
        retry: "safe",
      },
      warnings,
      hint: fetching
        ? `${engineDownloadStillRunningMessage(install.running, install.waitedMs, fetching)} ${ENGINE_DOWNLOAD_RUNNING_HINT}`
        : `${installStillRunningMessage(install.running, install.waitedMs)} ${INSTALL_RUNNING_HINT}`,
    });
  }

  if (install.state === "incomplete") {
    return incompleteInstallAnswer(browser, install.installRoot, install.command, install.output, start, warnings, {
      ...installRefusalShape(install),
      lockfile: install.lockfile,
      message: incompleteInstallMessage(install),
      hint: incompleteInstallHint(COMMAND, install),
    });
  }

  if (install.waitedOn) warnings.push(waitedForInstallNote(install.waitedOn, install.waitedMs));
  if (install.repaired && !install.repaired.fresh) warnings.push(repairedInstallNote(install.repaired));

  const freshInstall = install.repaired?.fresh ? install.repaired : null;
  const modulesDir = path.join(engineProjectRoot(args.projectPath), "node_modules");
  const modulesBefore = fs.existsSync(modulesDir);
  const enginePlan = modulesBefore ? null : repairPlan(engineProjectRoot(args.projectPath));
  const engineLockfile = (): string | null => (enginePlan && enginePlan.manager !== "deno" ? lockfileOf(enginePlan.cwd, enginePlan.manager) : null);
  const engineLockBefore = lockfileBytes(engineLockfile());
  const engineBefore = readProjectEngine(args.projectPath)?.version ?? null;
  const downloading = pinnedEngineDownload(args.projectPath);
  let leftDownloading: string | null = null;
  const spawn = {
    cwd: args.projectPath,
    timeoutMs: buildBudgetMs(browser),
    leaveRunning: (pid: number) => {
      if (install.turn === null) return false;

      leftDownloading = downloading && pinnedEngineDownload(args.projectPath) === downloading ? downloading : null;

      return leftDownloading !== null || installerUnder(pid) !== null;
    },
    onSpawn: (pid: number) => install.turn?.join(pid, "engine"),
  };
  let verdict: Awaited<ReturnType<typeof outputJsonVerdict>>;
  let engineKnownTooOld: boolean;
  let attempt: CliResult;
  let engineRefusedJsonOutput: boolean;
  let engineSource: ExtensionEngineSource;

  try {
    reportProgress(`Building for ${browser}`);
    verdict = await outputJsonVerdict("build", args.projectPath);
    engineKnownTooOld = verdict.supported === false;
    engineSource = extensionEngineSource(args.projectPath);
    attempt = engineKnownTooOld
      ? await runExtensionCli(cliArgs, spawn)
      : await runExtensionCli([...cliArgs, "--output", "json"], spawn);

    engineRefusedJsonOutput =
      !engineKnownTooOld &&
      attempt.code !== 0 &&
      !attempt.timedOut &&
      refusedTheOutputFlag(attempt.stderr ?? "");

    if (engineRefusedJsonOutput) {
      engineSource = extensionEngineSource(args.projectPath);
      attempt = await runExtensionCli(cliArgs, spawn);
    }
  } catch (err) {
    install.turn?.release();

    throw err;
  }

  const installWasCut =
    install.turn !== null &&
    attempt.timedOut === true &&
    !attempt.leftRunningPid &&
    INSTALL_NARRATION.test(`${attempt.stdout ?? ""}\n${attempt.stderr ?? ""}`);

  if (installWasCut) noteInstallStopped(args.projectPath);

  if (attempt.leftRunningPid) install.turn?.handOver(attempt.leftRunningPid, leftDownloading ? { role: "engine", fetching: leftDownloading } : undefined);
  else install.turn?.release();

  const { code, stdout, stderr } = attempt;

  if (engineRefusedJsonOutput) {
    warnings.push(
      "The Extension.js installed in this project is older than the one this server expects: it rejected --output json on build, so the build was run a second time without that flag and the result comes from the build summary the engine writes into dist/extension-js/ when this run left one there (a separate warning names the path when it did not). The extension that came out is exactly the same one. Upgrade the project's Extension.js to get the richer report back, including the Safari app identity and the byte totals from the run that just happened, and to stop paying for the second build.",
    );
  } else if (engineKnownTooOld) {
    warnings.push(
      `The Extension.js installed in this project is older than the one this server expects: it reports ${verdict.version}, and --output json only reached extension build in ${verdict.floor}, so the build was run without that flag and the result comes from the build summary the engine writes into dist/extension-js/ when this run left one there (a separate warning names the path when it did not). The extension that came out is exactly the same one, and nothing was built twice. Upgrade the project's Extension.js to get the richer report back, including the Safari app identity and the byte totals from the run that just happened.`,
    );
  }

  const duration = Date.now() - start;
  const engine = readEngineOutput(stdout ?? "", stderr ?? "");
  const out = engine.narration;
  const lastLines = (text: string, n: number): string =>
    withoutInstallNoise(text).split("\n").slice(-n).join("\n");

  if (code === 0) {
    const inlineSummary = summaryForBrowser(
      engineSummaries(engine.frame),
      browser,
    );
    const persisted = inlineSummary
      ? null
      : readBuildSummary(args.projectPath, browser, start);
    const engineSummary = inlineSummary ?? persisted?.summary ?? null;
    const summaryPathNote =
      persisted && !persisted.summary
        ? `This build reported no summary of its own, and no summary from this run was found on disk either, so the byte totals and the engine's structured warnings are missing from the result below. The extension that was built is unaffected. ${sessionPathHint(persisted.file)}`
        : null;
    const status = engine.frame?.status;
    const mode = builtMode(engine.frame, out, args.mode);
    const buildWarnings = await channelAwareBuildWarnings(
      engineSummary?.warnings?.length ? engineSummary.warnings : [],
      browser,
      args.projectPath,
    );
    const engineInstalled = !modulesBefore && fs.existsSync(modulesDir);
    const dependenciesInstalled = engineInstalled || freshInstall !== null;
    const engineCommand = enginePlan ? `${enginePlan.manager} ${(enginePlan.args ?? ["install"]).join(" ")}` : "";
    const dependenciesNote = freshInstall
      ? ` ${repairedInstallNote(freshInstall)}`
      : engineInstalled
        ? ` The engine installed the project's dependencies first with ${engineCommand} (${path.dirname(modulesDir)} had no node_modules), which is most of this build's ${ruleDuration(duration, { sentence: true })}; the next build skips that.${lockfileSentence(lockfileChange(engineLockfile(), engineLockBefore))}`
        : "";
    const isValidatorDeclarationLine = (line: string): boolean =>
      line.includes("no browser_specific_settings.gecko.data_collection_permissions");
    const isEngineDeclarationLine = (line: string): boolean =>
      line.includes("data_collection_permissions for new add-ons");
    const declarationByValidator = (preflight?.warnings ?? []).some(isValidatorDeclarationLine);
    const isEngineAddonIdLine = (line: string): boolean =>
      line.includes("browser_specific_settings.gecko.id") && line.includes("so Firefox has no add-on ID");
    const addonIdByValidator = (preflight?.warnings ?? []).some((line) => line.includes("no browser_specific_settings.gecko.id"));
    const buildWarningsTruncated =
      buildWarnings.length &&
      typeof engineSummary?.warnings_count === "number" &&
      engineSummary.warnings_count > buildWarnings.length
        ? engineSummary.warnings_count
        : undefined;
    const distRoot = outDir ?? path.join(engineProjectRoot(args.projectPath), "dist");
    const distDir =
      typeof engineSummary?.output_path === "string" && engineSummary.output_path
        ? path.resolve(engineSummary.output_path)
        : path.join(distRoot, engineBrowserName(browser));
    const distManifest = path.join(distDir, "manifest.json");
    let distWrittenAt: number | null = null;

    try {
      distWrittenAt = fs.statSync(distManifest).mtimeMs;
    } catch {
    }

    if (distWrittenAt === null || distWrittenAt < start - 1_000) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: "build-not-found",
        error: {
          code: "E_BUILD_NOT_FOUND",
          message:
            distWrittenAt === null
              ? `The bundler exited 0 but no manifest.json exists at ${distDir}, so nothing was built there.`
              : `The bundler exited 0 but the manifest at ${distDir} predates this build, so this run wrote nothing there.`,
        },
        value: {
          browser,
          buildExitCode: 0,
          distDir,
          duration,
          output: lastLines(out, 12),
        },
        warnings: [...warnings, ...(preflight?.warnings ?? [])],
        hint: `Check the build output above and the project's output configuration: the dist this tool reads is the one the engine reports (output_path), else ${outDir ? "<outDir>/<browser>" : "dist/<browser> under the package root"}.`,
      });
    }

    const preflightWarnings = preflight ? withListingAfterBuild(preflight, (await import("./manifest-validate")).storeListingLines(args.projectPath, [browser])) : [];
    const manifestEntrypoints = builtEntrypoints(distDir);
    const specialRoots = [engineProjectRoot(args.projectPath), args.projectPath];
    const specialEntrypoints = specialFolderEntrypoints(specialRoots, distDir, specialFolderSettings(specialRoots, engineBrowserName(browser)), engineSummary?.toolchain?.extension_js ?? null);
    const entrypoints = [...manifestEntrypoints, ...specialEntrypoints];
    const specialFolderNote = specialFolderMissingNote(specialEntrypoints, distDir);
    const review = reviewDistReport(distDir, browser, sourceManifestPath(args.projectPath));
    const risks = review.risks;
    const declarationByRisk = risks.some((risk) => risk.code === "FIREFOX_DATA_COLLECTION_MISSING");
    const iconByRisk = risks.some((risk) => risk.code === "ICON_128_MISSING");
    const policyByRisk = risks.some((risk) => risk.code === "WASM_GRANT_MISSING" || risk.code === "CSP_UNSAFE_EVAL");
    const shownBuildWarnings = buildWarnings.filter(
      (line) =>
        !((declarationByRisk || declarationByValidator) && isEngineDeclarationLine(line)) &&
        !(addonIdByValidator && isEngineAddonIdLine(line)),
    );
    const contamination = carrierContamination(path.dirname(distDir));
    const uncheckedNote = contamination.unchecked.length
      ? `Could not read the entry table of ${contamination.unchecked.join(", ")}, so those archives were not checked for the live-preview carrier. Unpack and check them yourself before submitting.`
      : null;

    if (contamination.paths.length) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: "carrier-in-dist",
        error: {
          code: "E_CARRIER_IN_DIST",
          message:
            `The build output contains the extension.dev live-preview carrier: ${contamination.paths.join(", ")}. ` +
            "That is a local debug companion and must never ship. This artifact is not safe to submit.",
        },
        value: {
          browser,
          buildExitCode: 0,
          duration,
        },
        warnings: [...warnings, uncheckedNote],
        hint: "Delete the listed paths from dist and build again. The carrier lives in ./extensions and is taken back before every build run through this tool, so an entry inside a zip means that archive was packed by something else, usually 'extension build --zip-source' driven straight at the engine while a dev session had the carrier in place.",
      });
    }

    const missing = manifestEntrypoints.filter((e) => !e.present);

    if (missing.length) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: "entrypoint-missing",
        error: {
          code: "E_ENTRYPOINT_MISSING",
          message:
            `The build reported success but ${missing.length} declared entrypoint(s) are missing from ${path.relative(engineProjectRoot(args.projectPath), distDir).split(path.sep).join("/")}: ${ 
            missing.map((m) => `${m.role} -> ${m.path}`).join(", ") 
            }. The browser will refuse to load this build.`,
        },
        value: {
          browser,
          buildExitCode: 0,
          entrypoints,
          duration,
          output: lastLines(out, 12),
        },
        warnings: [
          ...warnings,
          ...preflightWarnings,
          ...buildWarnings,
        ],
        hint: "The bundler exited 0 but did not emit these files. Check that the manifest paths match what the build produces, and that nothing references a file outside the source tree.",
      });
    }

    const zipNotes: string[] = [];
    const zipRootWords = outDir ? path.relative(args.projectPath, outDir) || outDir : "dist";
    const zipPath = args.zip
      ? locateDistZip(args.projectPath, distRoot, browser, args.zipFilename, start, engineSummary)
      : null;

    if (args.zip && !zipPath) {
      zipNotes.push(
        `zip: true was requested and the build succeeded, but the engine's summary names no zip and no .zip newer than this build was found under ${zipRootWords}/ (the engine writes ${zipRootWords}/<name>-<version>-${browser}.zip). Check the build output below.`,
      );
    }

    const zipSourcePath = args.zipSource
      ? locateSourceZip(args.projectPath, distRoot, browser, args.zipFilename, start, engineSummary)
      : null;

    if (args.zipSource && !zipSourcePath) {
      zipNotes.push(
        `zipSource: true was requested and the build succeeded, but the engine's summary names no source zip and no *-source.zip newer than this build was found under ${zipRootWords}/. Check the build output below.`,
      );
    }

    const zippedProjectDir = zipSourcePath ? engineSummary?.zip_artifacts?.find((artifact) => artifact.kind === "source" && artifact.path === zipSourcePath)?.project_dir : undefined;
    const sourceZipProjectDir = zippedProjectDir === "." ? undefined : zippedProjectDir;

    if (sourceZipProjectDir) {
      zipNotes.push(
        `The source zip starts at the workspace root, with this project in ${sourceZipProjectDir} inside it. A reviewer installs at the top of the zip and builds in ${sourceZipProjectDir}, so write both steps in the Firefox reviewer note in STORE.md.`,
      );
    }

    const distFiles = listDistFiles(distDir);
    const droppedPages = droppedRuntimePages(args.projectPath, browser, distDir);
    const unshipped = unshippedNamedFiles(args.projectPath, distDir).filter((named) => !droppedPages.some((page) => named.file === page.file || named.file.endsWith(`/${page.file}`)));
    const duplicates = findDuplicateAssets(distDir, distFiles);
    const largestFiles = largestFilesOf(distFiles, duplicates);
    const largestFilesInline = (largestFiles[0]?.size ?? 0) >= LARGE_ASSET_FLOOR || duplicates.length > 0 ? largestFiles : null;
    const addonLint = addonLintFrame(engineSummary, distRoot, start, distFiles);
    const projectEngine = projectEngineValue(args.projectPath);
    const toolchain = toolchainValue(engineSummary, {
      source: engineSource,
      pin: pinnedCliVersion(),
      declared: projectEngine.engineDeclared ?? null,
      installed: projectEngine.engineVersion ?? null,
    });

    const divergence = manifestDivergence(args.projectPath, browser);
    const safariIdentity = safari ? (engineSummary?.safari ?? null) : null;
    const derivedBundleIdNote =
      safariIdentity?.bundleIdDerived === true
        ? `The Safari app was packaged under the generated bundle identifier ${safariIdentity.bundleId ?? "the engine derived for you"}, which the engine derived from your app name rather than one you chose. It is fine for running the app locally. Two projects with the same app name derive the same identifier, and Apple binds one permanently to the first team that registers it, so whoever submits first takes it and everyone after is locked out. Rebuild with bundleId set to a reverse-DNS identifier under a domain you own, which regenerates the Xcode project, and do it before your first submission: afterwards a new identifier is a new extension carrying none of your users.`
        : null;
    const safariIdentityMissingNote =
      safari && !safariIdentity
        ? `The build succeeded but reported no Safari app identity, so this run cannot tell you which bundle identifier the app carries. Either the packager did not run (a host that is not macOS skips the local packaging step and leaves a plain bundle in dist/${browser}), or the engine installed in this project predates the reporting contract. No Mac is needed to reach the App Store: the platform's Safari lane packages and signs the build with keys it holds encrypted at rest, after one approval, in the same flow as the other stores, with no hand upload. Check the build output below, and run extension_doctor if you expected an app.`
        : null;

    const signingFrame = safari
      ? await safariSigningFrame(args.projectPath, browser, {
          requested: signingTeam.team,
          appName: safariIdentity?.appName ?? args.appName,
          ...(safariIdentity?.appPath ? { appPath: safariIdentity.appPath } : {}),
          sessionPid: null,
        })
      : null;

    const runStep = signingFrame?.signing.appPath
      ? safariRunStep(
          signingFrame.signing.appPath,
          signingFrame.signing.identity,
          otherSafariRegistrations(signingFrame.signing.appPath, safariIdentity?.bundleId ?? null),
          safariHostAccess(args.projectPath, browser),
        )
      : null;
    const stated = statedProjectRoot(args.projectPath);
    const runCommand = handRunCommand(args.projectPath, browser, safari ? "dev" : "start");
    const installedTooOld = engineBefore === null ? runEngineTooOld(args.projectPath) : null;

    if (installedTooOld) {
      warnings.push(`This build ran this server's extension@${installedTooOld.pin}, since ${args.projectPath} had no node_modules/extension when it started; the install it ran put the project's own extension@${installedTooOld.version} there, and from now on every local tool runs that one, the next extension_build included. extension_start and extension_dev need ${installedTooOld.floor} or later, so they refuse it until \`${installedTooOld.install}\` moves it.`);
    }

    const serverPinNote = installedTooOld ? null : serverPinBuildNote(args.projectPath, toolchain) ?? (await undeclaredEngineNote(args.projectPath, toolchain));

    if (serverPinNote) warnings.push(serverPinNote);

    const answerPointsAtOutput =
      !engineSummary || zipNotes.length > (sourceZipProjectDir ? 1 : 0) || buildWarningsTruncated !== undefined || Boolean(safariIdentityMissingNote);

    return envelope({
      ok: true,
      command: COMMAND,
      status: "built",
      value: {
        browser,
        mode,
        ...(safariIdentity ? { safariApp: safariIdentity } : {}),
        ...(signingFrame ? { signing: signingFrame.signing } : {}),
        ...(stated ? { projectRoot: stated.root } : {}),
        outputPath: distDir,
        ...(preflight?.proposedGeckoId ? { proposedGeckoId: preflight.proposedGeckoId } : {}),
        ...(typeof engineSummary?.total_bytes === "number"
          ? { totalBytes: engineSummary.total_bytes }
          : {}),
        ...(typeof engineSummary?.total_assets === "number"
          ? { totalAssets: engineSummary.total_assets }
          : {}),
        ...(typeof engineSummary?.largest_asset_bytes === "number"
          ? { largestAssetBytes: engineSummary.largest_asset_bytes }
          : {}),
        ...(status ? { engineBuildStatus: status } : {}),
        ...(largestFilesInline ? { largestFiles: largestFilesInline } : {}),
        ...(duplicates.length ? { duplicateFiles: duplicates } : {}),
        ...(addonLint.value ? { addonLint: addonLint.value } : {}),
        ...(toolchain ? { toolchain } : {}),
        ...(dependenciesInstalled ? { dependenciesInstalled, installCommand: freshInstall ? freshInstall.command : engineCommand } : {}),
        ...(engineRefusedJsonOutput ? { engineRejectedJsonOutput: true } : {}),
        ...(entrypoints.length ? { entrypoints } : {}),
        ...(risks.length ? { reviewRisks: risks } : {}),
        ...(buildWarningsTruncated !== undefined
          ? { buildWarningsTruncated }
          : {}),
        ...(divergence.length ? { productionDivergence: divergence } : {}),
        ...(droppedPages.length ? { droppedRuntimePages: droppedPages.map(({ say: _say, ...page }) => page) } : {}),
        ...(unshipped.length ? { unshippedNamedFiles: unshipped.map(({ say: _say, ...named }) => named) } : {}),
        zip: args.zip ?? false,
        ...(zipPath ? { zipPath } : {}),
        ...(zipSourcePath ? { zipSourcePath } : {}),
        ...(sourceZipProjectDir ? { sourceZipProjectDir } : {}),
        duration,
        runCommand,
        ...(runStep ? { nextSteps: [runStep] } : {}),
        ...(args.silent || !answerPointsAtOutput ? {} : { output: lastLines(out, 12) }),
      },
      warnings: [
        stated?.note,
        ...warnings,
        ...elsewhere,
        ...withoutEngineRepeats(preflightWarnings, shownBuildWarnings).filter(
          (line) =>
            !isDroppedRuntimePageWarning(line) &&
            !(declarationByRisk && isValidatorDeclarationLine(line)) &&
            !(iconByRisk && line.startsWith("No 128x128 icon declared")) &&
            !(policyByRisk && isWasmPolicyLine(line)),
        ),
        ...droppedPages.map((page) => page.say),
        ...unshipped.map((named) => named.say),
        ...shownBuildWarnings.filter((line) => !engineNamesDroppedPage(line, droppedPages)),
        ...reviewRiskPointer(risks),
        mode === "development" || !(args.zip || fs.existsSync(storeMdPath(args.projectPath))) ? null : storeMdLine(path.dirname(storeMdPath(args.projectPath)), risks, browser, preflightWarnings),
        mode === "development" ? null : storeMdRepositoryNote(args.projectPath),
        mode === "development" ? null : wasmGrantLine(review),
        ...reviewCoverageNotes(review),
        ...zipNotes,
        ...duplicates.map(duplicateAssetSentence),
        ...addonLint.warnings,
        uncheckedNote,
        specialFolderNote,
        derivedBundleIdNote,
        safariIdentityMissingNote,
        summaryPathNote,
        ...(signingFrame?.warnings ?? []),
        ...(signingFrame?.hints ?? []),
      ],
      hint: `The ${mode === "none" ? "" : `${mode} `}build is in ${distDir}.${modeSentence(mode) ? ` ${modeSentence(mode)}` : ""} ${handRunSentence(runCommand, browser)}${toolListed("extension_analyze") ? ` To read what is in it, call extension_analyze with this projectPath and browser "${browser}" (sizes, entry points, store checks and each built browser's emitted manifest in manifestByBrowser) instead of listing or grepping the folder.` : ""}${zipPath ? ` The store zip is ${zipPath}.` : ""}${safari ? ` To run it in Safari, call extension_dev with browser "${browser}"; extension_start does not run Safari.` : ""}${dependenciesNote}${platformListed() ? " To send the extension to someone, extension_publish gives the project's build on extension.dev a page with a download and a run command for each browser (the platform builds the source it holds, not this folder: extension_builds_act action:\"rebuild\" starts that build with no push)." : ""}`,
    });
  }

  if (attempt.timedOut && attempt.leftRunningPid) {
    const fetching: string | null = leftDownloading;

    return envelope({
      ok: false,
      command: COMMAND,
      status: "build-timeout",
      error: {
        code: "E_BUILD_TIMEOUT",
        name: "BuildTimeout",
        message: fetching
          ? engineDownloadLeftRunningMessage(browser, spawn.timeoutMs, fetching, attempt.leftRunningPid)
          : installLeftRunningMessage(browser, spawn.timeoutMs, attempt.leftRunningPid),
        retry: "safe",
      },
      value: {
        browser,
        buildExitCode: null,
        duration,
        budgetMs: spawn.timeoutMs,
        waitingOn: fetching ? "engine-download" : "dependency-install",
        ...(fetching ? { engine: fetching } : {}),
        installPid: attempt.leftRunningPid,
        output: lastLines(out, 12),
      },
      warnings,
      hint: fetching ? ENGINE_DOWNLOAD_RUNNING_HINT : INSTALL_RUNNING_HINT,
    });
  }

  if (attempt.timedOut && installWasCut) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "build-timeout",
      error: {
        code: "E_BUILD_TIMEOUT",
        name: "BuildTimeout",
        message: installStoppedMessage(spawn.timeoutMs, attempt.signal),
        retry: "safe",
      },
      value: { browser, buildExitCode: null, duration, budgetMs: spawn.timeoutMs, installStopped: true, output: lastLines(out, 12) },
      warnings,
      hint: INSTALL_STOPPED_HINT,
    });
  }

  if (attempt.timedOut) {
    const fetching = downloading && engineNeverSpoke(attempt) && pinnedEngineDownload(args.projectPath) === downloading ? downloading : null;
    const words = buildTimeoutWords(browser, spawn.timeoutMs, attempt.signal, fetching);

    return envelope({
      ok: false,
      command: COMMAND,
      status: "build-timeout",
      error: { code: "E_BUILD_TIMEOUT", name: "BuildTimeout", message: words.message },
      value: {
        browser,
        buildExitCode: null,
        duration,
        budgetMs: spawn.timeoutMs,
        ...(fetching ? { waitingOn: "engine-download", engine: fetching } : {}),
        ...(fetching && !lastLines(out, 12) ? {} : { output: lastLines(out, 12) }),
      },
      warnings,
      hint: words.hint,
    });
  }

  const engineFailure =
    typeof engine.frame?.error?.message === "string"
      ? engine.frame.error.message.trim()
      : "";
  const message =
    engineFailure ||
    stderr.trim() ||
    out ||
    `extension build exited with code ${code}`;

  if (engine.frame?.error?.code === DEV_SESSION_OWNS_THE_DIST) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "build-refused",
      error: { code: DEV_SESSION_OWNS_THE_DIST, message: message.slice(0, 1200) },
      value: {
        browser,
        duration,
        livePids: liveSameBrowser.map((session) => session.pid),
      },
      warnings: [...warnings, ...(preflight?.warnings ?? [])],
      hint: `A running dev session serves dist/${browser} and the engine refused to write over it, so nothing was built and the session is untouched. Pass outDir (for example "build", which writes build/${browser}) to build beside it, or call extension_stop with this projectPath and browser "${browser}" and build again.`,
    });
  }

  if (outDir && OUT_DIR_REFUSED.test(stderr) && /unknown option/i.test(stderr)) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "engine-unsupported",
      error: {
        code: "E_ENGINE_TOO_OLD",
        message: `The project's Extension.js engine refused --out-dir, which extension build takes only from ${OUT_DIR_FLOOR} on, so outDir cannot be honored. Nothing was built.`,
      },
      value: { browser, duration },
      warnings,
      hint: `Upgrade the project's engine with \`${engineUpgradeCommand(args.projectPath)}\` to build into outDir, or build without outDir after extension_stop on the session that serves dist/${browser}.`,
    });
  }

  const tail = [out, stderr.trim()].filter(Boolean).join("\n").trim();

  if (ENGINE_BINARY_NOT_FOUND.test(tail) && fs.existsSync(modulesDir)) {
    noteInstallStopped(args.projectPath);

    return incompleteInstallAnswer(browser, path.dirname(modulesDir), null, withoutInstallNoise(tail).slice(-2000), start, warnings, {
      message: `Nothing was built: the engine binary was not found although ${path.dirname(modulesDir)} has a node_modules, which is an install that did not finish, not a compile error.`,
      hint: INSTALL_STOPPED_HINT,
    });
  }

  const compileErrors = buildCompileErrors(args.projectPath, browser, start);

  return envelope({
    ok: false,
    command: COMMAND,
    status: "build-failed",
    error: { code: "E_BUILD_FAILED", message: message.slice(0, 1200) },
    value: {
      browser,
      duration,
      ...(compileErrors.length ? { errors: compileErrors } : {}),
      ...(tail && !compileErrors.length ? { output: withoutInstallNoise(tail).slice(-4000) } : {}),
    },
    warnings: [...warnings, ...(preflight?.warnings ?? [])],
    hint: compileErrors.length
      ? `Fix the ${compileErrors.length} compile error${compileErrors.length === 1 ? "" : "s"} in value.errors (file, loader and message as the bundler printed them) and build again. extension_manifest_validate covers the manifest; the engine installs dependencies only when none of the declared ones is present, so a missing one beside installed ones is yours to install`
      : "Read value.output for the bundler's own report. The manifest may live at the project root or under src; a failure here is usually a compile error, a manifest the engine refuses, or a Safari toolchain the host does not have.",
  });
}

const INSTALL_NARRATION = /Installing (?:the )?(?:project )?dependencies/i;
const NPM_OWN_LINE = /^npm (?:warn|notice|info|http|WARN|ERR!? network)\b/;

function engineNeverSpoke(attempt: CliResult): boolean {
  return `${attempt.stdout ?? ""}\n${attempt.stderr ?? ""}`
    .split("\n")
    .every((line) => !line.trim() || NPM_OWN_LINE.test(line.trim()));
}

const ENGINE_BINARY_NOT_FOUND = /\bextension(?:\.cmd)?['"]?: (?:command )?not found|'extension(?:\.cmd)?' is not recognized/i;

function incompleteInstallAnswer(
  browser: string,
  root: string,
  ran: string | null,
  output: string,
  start: number,
  warnings: string[],
  said: { message: string; hint: string; status?: string; name?: string; retry?: "safe" | "no"; lockfile?: string | null },
): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status: said.status ?? "install-incomplete",
    error: {
      code: "E_BUILD_FAILED",
      name: said.name ?? "InstallIncomplete",
      message: said.message,
      retry: said.retry ?? "safe",
    },
    value: { browser, duration: Date.now() - start, installRoot: root, ...(ran ? { installCommand: ran } : {}), ...(said.lockfile ? { lockfile: said.lockfile } : {}), ...(output ? { output } : {}) },
    warnings,
    hint: said.hint,
  });
}

const INSTALL_NOISE_LINE = /^\s*npm (notice|warn)\b/i;

export function withoutInstallNoise(text: string): string {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "" && !INSTALL_NOISE_LINE.test(line))
    .join("\n");
}

const ANSI_SEQUENCE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function buildCompileErrors(
  projectPath: string,
  browser: string,
  since: number,
): string[] {
  try {
    const file = readyContractPath(projectPath, browser);
    if (fs.statSync(file).mtimeMs < since - COARSE_MTIME_CLOCK_SLACK_MS) return [];

    const contract = JSON.parse(fs.readFileSync(file, "utf8"));
    const errors = Array.isArray(contract?.errors) ? contract.errors : [];

    return errors
      .filter((e: unknown) => typeof e === "string" && e.trim())
      .map((e: string) => e.replace(ANSI_SEQUENCE, "").trim())
      .slice(0, 20);
  } catch {
    return [];
  }
}
