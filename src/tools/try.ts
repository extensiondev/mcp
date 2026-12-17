// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { PROJECT_PIN_ENV, isProjectRef } from "../lib/credentials";
import { pinnedElsewhere } from "../lib/tool-policy";
import { composedRefusal } from "../lib/composed-refusal";
import { compareVersions, resolvedEngineFacts } from "../lib/engine-version";
import { envelope, okOrRefusal } from "../lib/envelope";
import { evalReachable } from "../lib/eval-reach";
import { packageAddress } from "../lib/package-address";
import { PRODUCTION_DEBUG_PORT_FLOOR } from "../lib/production-launch";
import { userlandProjectUrl, type ProjectRef } from "../lib/registry";
import { expiredLoginFor, expiredLoginPage, loginExpiredRefusal } from "../lib/login-expired";
import { liveProjectSessions } from "../lib/session-browser";
import { DEFAULT_IDLE_MINUTES, IDLE_MINUTES_SCHEMA, idleSentence } from "../lib/session-idle";
import { buildPageRef } from "../lib/track-url";
import { downloadTryPackage, pickTryBuild, readTryBuilds, type TryRefusal } from "../lib/try-package";
import { readTryPermissions, type TryPermissionFacts } from "../lib/try-permissions";
import {
  TRY_PROFILE_DIR,
  displayName,
  listTryRuns,
  openTryRun,
  removeTryRun,
  tryScreenshotsDir,
  unpackTryPackage,
  type TryRun,
} from "../lib/try-runs";
import { SIMULATED_CLICK } from "../lib/chromium-toolbar-click";
import { handler as openHandler } from "./open";
import { handler as screenshotHandler } from "./screenshot";
import { handler as startHandler } from "./start";
import { handler as stopHandler } from "./stop";

const COMMAND = "extension_try";
export const TRY_BROWSERS = ["chrome", "edge", "firefox"];
const NO_SAMPLE_PAGE = "about:blank";

export const schema = {
  name: COMMAND,
  description:
    "Run a published extension.dev build in a fresh local profile, no install. Answers the opened page, a screenshot and the sites and permissions it can reach; extension_dev runs a local project.",
  inputSchema: {
    type: "object" as const,
    properties: {
      project: {
        type: "string",
        description: "Published \"{workspace}/{project}\".",
      },
      version: {
        type: "string",
        description: "Version or build sha; default newest.",
      },
      browser: {
        type: "string",
        default: "chrome",
        description: "chrome, edge or firefox; safari is refused.",
      },
      url: {
        type: "string",
        description: "http(s) page to open.",
      },
      headless: {
        type: "boolean",
        default: true,
        description: "false opens a usable window.",
      },
      action: {
        type: "string",
        enum: ["run", "close"],
        default: "run",
        description: "run launches; close ends this project's tries.",
      },
      idleMinutes: {
        ...IDLE_MINUTES_SCHEMA.idleMinutes,
        description: "Minutes idle before it ends; 0 never; default 30.",
      },
    },
    required: ["project"],
  },
};

interface Args {
  project: string;
  version?: string;
  browser?: string;
  url?: string;
  headless?: boolean;
  action?: string;
  idleMinutes?: number;
}

type Frame = { ok?: boolean; status?: string; value?: Record<string, any>; error?: { code?: string; message?: string }; hint?: string };

function refuse(status: string, code: string, message: string, hint: string, value: Record<string, unknown> = {}): string {
  return envelope({ ok: false, command: COMMAND, status, error: { code, message }, value, hint });
}

function parsed(raw: string): Frame {
  try {
    return JSON.parse(raw) as Frame;
  } catch {
    return { ok: false, status: "unreadable" };
  }
}

function closeCall(project: string): string {
  return `extension_try {project: "${project}", action: "close"}`;
}

function refusalEnvelope(refusal: TryRefusal, project: string, part: string, value: Record<string, unknown>, buildId?: string, pin = ""): string {
  const what = buildId ? `${part} of build ${buildId}` : part;

  if (refusal.kind === "not-public" && pin) {
    return composedRefusal({
      ok: false,
      command: COMMAND,
      status: "not-public",
      error: {
        code: "E_AUTH_REQUIRED",
        message: `${project} is not open to everyone on extension.dev (its ${part} answered ${Number(refusal.httpStatus) || "a refusal"}), and this server is pinned to ${pin}, so it tries another project only when that project is public and reads it with no login. Nothing was downloaded.`,
      },
      value: { project: value.project, browser: value.browser, pinned: pin },
      hint: `Try ${project} through an MCP server configured without --project, or with --project ${project} (or ${PROJECT_PIN_ENV}).`,
    });
  }

  if (refusal.kind === "not-public") {
    const [workspace = "", slug = ""] = project.split("/");
    const expired = expiredLoginFor({ workspace, project: slug });

    if (expired) {
      return loginExpiredRefusal({ command: COMMAND, expired, trackUrl: expiredLoginPage(expired), pageWord: "project page", extra: { browser: value.browser } });
    }

    return composedRefusal({
      ok: false,
      command: COMMAND,
      status: "not-public",
      error: {
        code: "E_AUTH_REQUIRED",
        message: `${project} is not open to everyone on extension.dev (its ${part} answered ${Number(refusal.httpStatus) || "a refusal"}), so there is nothing to run without signing in. Nothing was downloaded.`,
      },
      value: { project: value.project, browser: value.browser },
      hint: `This project is private or its builds are not public yet. A member of its workspace reaches it after extension_auth_login {action: "login", project: "${project}"} on this server; a public project needs nothing.`,
    });
  }

  if (refusal.kind === "held") {
    return refuse("platform-held", "E_PLATFORM", refusal.heldMessage || "extension.dev is not open to the public yet.", "Nothing was downloaded.", value);
  }

  if (refusal.kind === "not-found") {
    return refuse("not-found", "E_BUILD_NOT_FOUND", `extension.dev has no ${what} for ${project}. Nothing was downloaded.`, "Check the two names in the project's address, <workspace>.extension.dev/<project>.", value);
  }

  return refuse("unavailable", "E_NETWORK", `The ${what} of ${project} could not be read${refusal.httpStatus ? ` (${refusal.httpStatus})` : ""}. Nothing was downloaded.`, "Try again in a moment.", value);
}

async function useOnce(run: TryRun, browser: string, facts: TryPermissionFacts, page: string): Promise<{ confirmed: string[]; notConfirmed: string[]; screenshot: Record<string, unknown> | null }> {
  const confirmed: string[] = [];
  const notConfirmed: string[] = [];
  const projectPath = run.dir;
  let context = "page";

  if (facts.surfaces.popup || facts.surfaces.action) {
    const surface = facts.surfaces.popup ? "popup" : "action";
    const opened = parsed(await openHandler({ projectPath, browser, surface }));

    if (opened.ok) {
      confirmed.push(surface === "popup" ? `Opened its popup (${facts.surfaces.popup}).` : opened.value?.gesture === SIMULATED_CLICK ? "Clicked its toolbar button with Chrome's own toolbar action, a simulated click." : "Replayed its toolbar action: the listener ran with no user gesture, so the activeTab grant a real click gives did not apply.");
      if (surface === "popup") context = "popup";
    } else {
      notConfirmed.push(`Opening its ${surface === "popup" ? "popup" : "toolbar action"} was refused (${opened.status}): ${opened.error?.message ?? "no reason given"}`);
    }
  } else {
    notConfirmed.push("It declares no popup and no toolbar action, so there was nothing of its own to open; the screenshot is the page.");
  }

  const shot = parsed(await screenshotHandler({ projectPath, browser, context, ...(context === "page" && page !== NO_SAMPLE_PAGE ? { url: page } : {}), path: "shots/" }));

  if (!shot.ok || typeof shot.value?.path !== "string") {
    notConfirmed.push(`The screenshot was refused (${shot.status}): ${shot.error?.message ?? "no reason given"}`);

    return { confirmed, notConfirmed, screenshot: null };
  }

  const target = path.join(tryScreenshotsDir(), `${path.basename(run.dir)}-${context}.png`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(shot.value.path, target);
  confirmed.push(`Captured the ${context === "popup" ? "popup" : `page ${shot.value.url}`} at ${shot.value.width} x ${shot.value.height} pixels.`);

  return { confirmed, notConfirmed, screenshot: { path: target, context, width: shot.value.width, height: shot.value.height } };
}

async function close(args: Args, project: string): Promise<string> {
  const browser = String(args.browser ?? "").trim().toLowerCase() || undefined;
  const runs = listTryRuns(project, browser);
  const closed: Array<{ buildId: string; version: string | null; browser: string; serverGone: unknown; browserGone: unknown; removed: boolean }> = [];

  for (const run of runs) {
    const stop = parsed(await stopHandler({ projectPath: run.dir, browser: run.browser }));
    const removed = removeTryRun(run.dir);

    closed.push({ buildId: run.buildId, version: run.version, browser: run.browser, serverGone: stop.value?.serverGone ?? null, browserGone: stop.value?.browserGone ?? null, removed });
  }

  const left = closed.filter((entry) => !entry.removed || entry.browserGone === false);

  return envelope({
    ...okOrRefusal(left.length === 0, () => ({
      code: "E_STOP_INCOMPLETE",
      message: `${left.length} of ${closed.length} tries of ${project} were not fully removed.`,
    })),
    command: COMMAND,
    status: runs.length === 0 ? "nothing-to-close" : left.length ? "close-incomplete" : "closed",
    value: { project, closed, screenshots: tryScreenshotsDir() },
    hint: runs.length === 0
      ? `No try of ${project} is running on this machine; nothing was removed.`
      : `Ended ${closed.length} ${closed.length === 1 ? "try" : "tries"} of ${project}: the browser, its profile and the unpacked extension are gone${left.length ? ", except where removed is false or browserGone is false" : ""}. Screenshots stay in ${tryScreenshotsDir()}.${left.length ? ` Call ${COMMAND} with action: "close" again to end them.` : ""}`,
  });
}

/* @invariant A TRY NEVER STARTS A SECOND BROWSER UNSAID (ledger 1780). A run
 * of a build whose try is still live is refused with that try named, and a
 * run of another build beside a live one says so, so close is never the
 * first place the agent learns two browsers were up.
 */
function liveTries(project: string, browser: string): TryRun[] {
  return listTryRuns(project, browser).filter((run) => liveProjectSessions(run.dir).some((session) => session.browser === browser));
}

function tryRef(run: TryRun): Record<string, unknown> {
  return { buildId: run.buildId, version: run.version, browser: run.browser, startedAt: run.startedAt, tryPath: run.dir };
}

function validUrl(raw: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(raw).protocol);
  } catch {
    return false;
  }
}

export async function handler(args: Args): Promise<string> {
  const project = String(args.project ?? "").trim().toLowerCase();
  const browser = String(args.browser ?? "chrome").trim().toLowerCase();
  const url = String(args.url ?? "").trim();

  if (!isProjectRef(project)) {
    return refuse("bad-request", "E_BAD_REQUEST", `project takes "<workspace>/<project>", got "${project}".`, "Read the two names from the project's address, <workspace>.extension.dev/<project>.");
  }

  if (args.action === "close") return close(args, project);

  if (browser === "safari") {
    return refuse("unsupported-browser", "E_UNSUPPORTED_BROWSER", "safari cannot be tried this way: a Safari extension runs inside an app that needs signing and a manual enable in Safari > Settings > Extensions, and this tool installs an unpacked bundle. No Mac is needed to reach the App Store: the platform's Safari lane packages and signs the build with keys it holds encrypted at rest, after one approval, in the same flow as the other stores, with no hand upload.", `Try it in chrome, edge or firefox, or open its page and install it from there. For the App Store, start with extension_submission_read.`);
  }

  if (!TRY_BROWSERS.includes(browser)) {
    return refuse("unsupported-browser", "E_UNSUPPORTED_BROWSER", `${browser} is not a browser extension_try launches; it runs ${TRY_BROWSERS.join(", ")}.`, "Pass one of those, or leave browser out for chrome.");
  }

  if (url && !validUrl(url)) {
    return refuse("bad-request", "E_BAD_REQUEST", `url must be an http or https address, got "${url}".`, "Pass a web page, or leave url out for about:blank.");
  }

  const [workspaceSlug = "", projectSlug = ""] = project.split("/");
  const ref: ProjectRef = { workspace: workspaceSlug, project: projectSlug };
  const pin = pinnedElsewhere(project);
  const index = await readTryBuilds(ref, fetch, Boolean(pin));

  if (!index.ok) return refusalEnvelope(index.refusal, project, "build list", { project, browser }, undefined, pin);

  const pick = pickTryBuild(index.items, browser, args.version);

  if (!pick.ok) {
    const listed = pick.candidates.map((item) => `${item.version ?? "no version"} (${item.sha})`).join(", ");
    const said = {
      "no-builds": `${project} has no successful build to run.`,
      "no-match": `${project} has no build matching "${args.version}".`,
      ambiguous: `"${args.version}" matches more than one build of ${project}.`,
      "no-browser": `The build of ${project} matching "${args.version ?? "newest"}" has no ${browser} package.`,
    }[pick.reason];

    return refuse(pick.reason === "no-browser" ? "no-package" : "not-found", "E_BUILD_NOT_FOUND", `${said}${listed ? ` Recent: ${listed}.` : ""} Nothing was downloaded.`, "Pass version as one of those, or leave it out for the newest.", { project, browser });
  }

  const build = pick.build;
  const buildId = build.sha.slice(0, 7);
  const value: Record<string, unknown> = {
    project,
    version: build.version ?? null,
    buildId,
    browser,
    buildPage: userlandProjectUrl(ref, `builds/${buildPageRef(buildId, build.buildNumber)}`),
    packageAddress: packageAddress(ref, buildId, `${browser}.zip`),
  };
  const live = liveTries(project, browser);
  const same = live.find((run) => run.buildId === buildId);

  if (same) {
    return refuse(
      "already-running",
      "E_SESSION_EXISTS",
      `Build ${buildId} of ${project} is already being tried in ${browser} (started ${same.startedAt}), so no second browser was started and nothing was downloaded.`,
      `Use that try: pass value.alreadyRunning.tryPath as projectPath to extension_screenshot${evalReachable(same.dir, browser) ? " or extension_eval" : ""}. To start it fresh, call ${closeCall(project)} first, then run again.`,
      { ...value, alreadyRunning: tryRef(same) },
    );
  }

  const download = await downloadTryPackage(ref, buildId, browser, fetch, Boolean(pin));

  if (!download.ok) {
    if (download.tooLarge) return refuse("too-large", "E_BAD_REQUEST", `The ${browser} package of build ${buildId} is larger than this tool downloads. Nothing was kept.`, "Install it from its page instead.", value);

    return refusalEnvelope(download.refusal, project, `${browser} package`, value, buildId, pin);
  }

  const packageFacts = { packageBytes: download.bytes.length, sha256: download.integrity.sha256, integrity: download.integrity.verdict };

  if (download.integrity.verdict === "mismatch") {
    return refuse("integrity-mismatch", "E_ARTIFACTS_UNVERIFIED", `The downloaded ${browser} package of build ${buildId} is not the file the platform recorded (sha256 ${download.integrity.sha256}, recorded ${download.integrity.expectedSha256}). It was not unpacked or launched, and nothing was kept.`, "Nothing ran; the download did not match, so a later try is the step.", { ...value, ...packageFacts });
  }

  const run = openTryRun({ project, browser, buildId, version: build.version ?? null });
  const unpacked = unpackTryPackage(run, download.bytes);

  if (!unpacked.ok) {
    removeTryRun(run.dir);

    return refuse("package-refused", "E_BAD_MANIFEST", `The ${browser} package of build ${buildId} was refused: ${unpacked.message}. Nothing was launched or kept.`, "This build cannot be tried; nothing stays on the machine.", { ...value, ...packageFacts });
  }

  const facts = readTryPermissions(unpacked.manifest);
  const name = displayName(unpacked.extensionDir, unpacked.manifest) ?? facts.name;
  const engine = await resolvedEngineFacts(run.dir);
  const floorMet = engine.version !== null && (compareVersions(engine.version, PRODUCTION_DEBUG_PORT_FLOOR) ?? -1) >= 0;
  const page = url || NO_SAMPLE_PAGE;
  const headless = args.headless !== false;
  const idleMinutes = typeof args.idleMinutes === "number" && Number.isFinite(args.idleMinutes) ? args.idleMinutes : DEFAULT_IDLE_MINUTES;
  const started = parsed(
    await startHandler({
      projectPath: run.dir,
      browser,
      outputPath: unpacked.extensionDir,
      profile: path.join(run.dir, TRY_PROFILE_DIR),
      startingUrl: page,
      headless,
      idleMinutes,
      allowControl: floorMet,
    }),
  );

  if (!started.ok) {
    await stopHandler({ projectPath: run.dir, browser });
    removeTryRun(run.dir);

    return refuse("launch-failed", started.error?.code ?? "E_BROWSER_EXITED", `${browser} did not come up with build ${buildId}: ${started.error?.message ?? "the launch gave no reason"} Nothing stays on the machine.`, started.status === "launch-failed" ? "Run extension_try again; if it fails the same way, the build cannot be launched by this engine." : started.hint ?? "Read error.message for the cause.", { ...value, ...packageFacts, engine: engine.version, launchStatus: started.status ?? null });
  }

  const launched = started.value ?? {};
  const confirmed = [
    `Downloaded the ${browser} package of ${name}${build.version ? ` ${build.version}` : ""} (build ${buildId}, ${download.bytes.length} bytes).`,
    download.integrity.verdict === "verified"
      ? `It is byte for byte the file the platform recorded (sha256 ${download.integrity.sha256}).`
      : null,
    `Unpacked ${unpacked.files} files into a temporary folder and launched ${browser} ${headless ? "headless" : "in a window"} on a new profile with Extension.js ${engine.version ?? "(version unread)"}.`,
    launched.extensionLoaded === true ? `${browser} loaded it: ${launched.loadEvidence ?? ""}`.trim() : null,
  ].filter((line): line is string => typeof line === "string");
  const notConfirmed = [
    download.integrity.verdict === "no-report" ? `The platform recorded no digest for this package, so its sha256 ${download.integrity.sha256} was not checked against one.` : null,
    launched.extensionLoaded === true ? null : `That ${browser} loaded the extension: ${launched.loadEvidence ?? "the launch answer did not say"}`,
    url ? null : "No sample page ships with this server, so the browser opened about:blank, where content scripts that match websites do not run; pass url to try it on a page.",
  ].filter((line): line is string => typeof line === "string");
  let screenshot: Record<string, unknown> | null = null;

  if (floorMet) {
    const used = await useOnce(run, browser, facts, page);
    confirmed.push(...used.confirmed);
    notConfirmed.push(...used.notConfirmed);
    screenshot = used.screenshot;
  } else {
    notConfirmed.push(`The extension was not used: Extension.js ${engine.version ?? "(version unread)"} opens no control channel and no debug port on a production run, so nothing was opened and no screenshot was taken. Extension.js ${PRODUCTION_DEBUG_PORT_FLOOR} or later does both.`);
  }

  const warn = facts.plainWords.join(" ");

  return envelope({
    ok: true,
    command: COMMAND,
    status: screenshot ? "tried" : "launched",
    value: {
      ...value,
      name,
      ...packageFacts,
      engine: { version: engine.version, used: floorMet },
      headless,
      idleMinutes: typeof launched.idleMinutes === "number" ? launched.idleMinutes : null,
      page,
      confirmed,
      notConfirmed,
      screenshot,
      permissions: { everySite: facts.everySite, sites: facts.sites, contentScriptSites: facts.contentScriptSites, permissions: facts.permissions, optionalPermissions: facts.optionalPermissions, plainWords: facts.plainWords },
      session: { pid: launched.pid ?? null, browserPid: launched.browserPid ?? null, extensionId: launched.extensionId ?? null },
      tryPath: run.dir,
      ...(live.length ? { alsoRunning: live.map(tryRef) } : {}),
      close: { tool: COMMAND, arguments: { project, action: "close" } },
    },
    hint: `${screenshot ? `The screenshot is ${screenshot.path}; look at it before you describe the extension.` : "No screenshot was taken."} Say only what value.confirmed lists, and name what value.notConfirmed lists as not checked. Before the person relies on ${name}, tell them: ${warn} Nothing is installed in their own browser. When they are done, call ${closeCall(project)}, which ends the browser and deletes the folder and the profile.${typeof launched.idleMinutes === "number" ? ` ${idleSentence(launched.idleMinutes).replace("This session", "This try").replace("naming its projectPath", "naming its tryPath as projectPath")}` : ""}`,
    warnings: [
      headless ? null : "The browser window is on the person's screen and took the keyboard when it opened.",
      live.length ? `${live.length === 1 ? `A try of build ${live[0]!.buildId}` : `${live.length} other tries`} of ${project} ${live.length === 1 ? "is" : "are"} still running in ${browser} beside this one (value.alsoRunning); ${closeCall(project)} ends them all.` : null,
    ],
  });
}
