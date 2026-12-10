// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { PREVIEW_SURFACES, previewLocalPath, previewSharePath, type PreviewLinkOptions } from "@extension.dev/urls/paths";

import { isGeckoFamily, WEBKIT_FAMILY } from "../lib/browser-family";
import { PROJECT_PATH, REAL_BROWSERS } from "../lib/common-schema";
import { resolveCredential } from "../lib/credential-source";
import { envToken, requestCredential } from "../lib/credential-scope";
import { resolveApiBase, safeApiBase } from "../lib/login-flow";
import { clearShareSignIn, readShareSignIn, sharePendingHint, shareSignInStep, type ShareSignIn } from "../lib/share-sign-in";
import { LOCAL_BUILD_LIMITS, LOCAL_BUILD_ORIGIN, type LocalBuildStart } from "../lib/local-build-server";
import { LOGIN_STEPS, PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { readPlatformAllowance, spendNarration, ALLOWANCE_PHRASE } from "../lib/allowance";
import { probeShareCors, probeSharePage, SHARE_PAGE_NOT_CHECKED } from "../lib/share-cors-probe";
import { envelope } from "../lib/envelope";
import { shareExpirySentence } from "../lib/share-expiry";
import {
  PLATFORM_HOLD_CODE,
  PLATFORM_HOLD_STILL_WORKS,
  templatesOrigin,
} from "../lib/platform-hold";
import { PREVIEW_WEB_LOCAL } from "./preview-web-local";
import { renderableContentScripts, renderableSurfaces, soleLinkSurface } from "../lib/surface-names";
import { dropTrailing } from "../lib/linear-text";
import { jsonReadFailure } from "../lib/manifest-path";
import { THEME_EDITOR_NOTE, carriesTheme, themeEditorUrl } from "../lib/theme-editor-link";
import { ruleDuration } from "../lib/time-rule";

import type { uploadPreview } from "../lib/preview-upload";
import type { recordSharedPreview } from "../lib/share-record";

export interface PreviewWebLocal {
  build(projectPath: string, browser: string): Promise<string>;
  distDirOf(args: { projectPath: string; distPath?: string }, browser: string): string;
  distOutsideProject(args: { projectPath: string; distPath?: string }): boolean;
  manifestExists(manifestPath: string): boolean;
  readManifest(manifestPath: string): Record<string, any>;
  distPaths(distDir: string): string[];
  devCheckout(projectPath: string, label: string): string | null;
  navigate(projectPath: string, browser: string, url: string): Promise<string>;
  liveSessions?(projectPath: string): string[];
  serveLocal?(distDir: string, name: string): Promise<LocalBuildStart>;
  uploadPreview: typeof uploadPreview;
  recordSharedPreview: typeof recordSharedPreview;
  sameSharedBuild?(projectPath: string, distDir: string, browser: string): SameSharedBuild | null;
}

export interface SameSharedBuild {
  browser: string;
  previewUrl: string;
  sharedAt: string;
}

const COMMAND = "extension_preview_web";

const DEFAULT_PREVIEW_DEV_URL = "http://localhost:3110";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function safeHostBase(
  raw: string,
): { ok: true; base: string } | { ok: false; message: string } {
  const trimmed = dropTrailing(String(raw || ""), "/");
  let parsed: URL;

  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      message: `hostUrl is not a URL: ${raw}. Pass the origin of a running preview server, such as ${DEFAULT_PREVIEW_DEV_URL}.`,
    };
  }

  const isLocal =
    LOCAL_HOSTS.has(parsed.hostname) ||
    parsed.hostname.endsWith(".localhost") ||
    parsed.hostname === "preview.extension.dev";

  if (!isLocal) {
    return {
      ok: false,
      message: `Refusing to use ${raw} as the preview host: hostUrl may only name a local preview dev server, such as ${DEFAULT_PREVIEW_DEV_URL}. Pass one, or pass share:true for a link that needs no local server.`,
    };
  }

  return { ok: true, base: trimmed };
}

const HOST_CLAIM_MAX_CHARS = 120;

function clipHostClaim(value: string): string {
  return value.length > HOST_CLAIM_MAX_CHARS
    ? value.slice(0, HOST_CLAIM_MAX_CHARS)
    : value;
}

const DEV_SERVER_IDENTIFIER = /^preview-[0-9a-f]{32}$/;

const SURFACE = {
  defaultOrigin: DEFAULT_PREVIEW_DEV_URL,
  scheme: (encoded: string) => `preview://build/${encoded}`,
  fetchPath: "/__preview/fetch",
  devCommand: "pnpm --filter preview.extension.dev dev",
  label: "preview.extension.dev",
} as const;

function localLaneRemedy(checkout: string | null): string {
  const shareOut =
    "Pass share:true for a link that needs no local server and opens for anyone.";

  return checkout
    ? `Start it with '${SURFACE.devCommand}' in ${checkout}. ${shareOut}`
    : `No ${SURFACE.label} checkout was found near this project to start a preview server from, so pass hostUrl with the origin of one running on this machine. ${shareOut}`;
}

function shareOnlyFailed(result: Record<string, unknown>, warnings: string[]): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status: "no-preview-host",
    error: {
      code: "E_NO_PREVIEW_HOST",
      message: `share:true produced no working link, and with no hostUrl and no ${SURFACE.label} checkout near this project there is no local preview to fall back to.`,
    },
    hint: "Read share for why the upload failed, or pass hostUrl with the origin of a preview server running on this machine.",
    value: { ...result, hostReachable: false, previewLoadable: false },
    warnings,
  });
}

function noPreviewHost(args: PreviewWebArgs, read: Record<string, unknown> = {}): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status: "no-preview-host",
    error: {
      code: "E_NO_PREVIEW_HOST",
      message: `There is no preview server to link to: hostUrl was not passed and no ${SURFACE.label} checkout was found near ${args.projectPath}, so nothing was built or probed.`,
    },
    hint: localLaneRemedy(null),
    value: { stage: "resolve-host", ...read, share: unrequestedShare(args) },
  });
}

function unrequestedShare(args: {
  projectPath: string;
  browser?: string;
  build?: boolean;
  distPath?: string;
}): Record<string, unknown> {
  const call: Record<string, unknown> = { projectPath: args.projectPath };
  if (args.browser) call.browser = args.browser;
  if (args.build === false) call.build = false;
  if (args.distPath) call.distPath = args.distPath;

  call.share = true;

  return {
    requested: false,
    localLinkNeeds: `deepLink renders only against a ${SURFACE.label} dev server running on this machine, so to anyone else it is a dead link.`,
    shareSpends:
      `share:true uploads this build to extension.dev, which ${ALLOWANCE_PHRASE}, which is why it is off by default.`,
    shareCall: `extension_preview_web ${JSON.stringify(call)}`,
  };
}

function previewLinkOptions(
  browser: string,
  surface: string | undefined,
): { ok: true; options: PreviewLinkOptions } | { ok: false; message: string } {
  const options: PreviewLinkOptions = {
    engine: isGeckoFamily(browser) ? "firefox" : "chromium",
    ...(surface === undefined ? {} : { surface }),
  };

  try {
    previewLocalPath("", options);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }

  return { ok: true, options };
}

const ENGINE_OWN_BROWSERS: Record<string, string[]> = { chromium: ["chrome", "chromium"], firefox: ["firefox"] };

const ENGINE_WORDS: Record<string, string> = { chromium: "Chromium", firefox: "Firefox" };

/* @invariant A PREVIEW SAYS WHICH VIEW IT RUNS ON. A brave share answered a
 * link ending engine=chromium and nothing else said the preview was the
 * generic Chromium emulator, not Brave (ledger 1709), and a safari call
 * answered a Chromium localLink built from dist/safari with no word that
 * Safari has no view at all (ledger 1800). Every answer carries value.view
 * beside value.browser, a browser that is not its view's own gets one
 * warning, and a build whose files match a live share made for another
 * browser names that share in share.engineNote, so one link can serve both.
 */
function viewWarning(browser: string, engine: string): string | null {
  if ((ENGINE_OWN_BROWSERS[engine] ?? []).includes(browser)) return null;

  const words = ENGINE_WORDS[engine] ?? engine;

  return WEBKIT_FAMILY.has(browser)
    ? `Safari has no emulator view, so this ${browser} build previews on the ${words} view (value.view): it shows none of Safari's own interface or behavior, so do not report it as a Safari preview; a check of those needs Safari itself (extension_dev).`
    : `${browser} has no emulator view of its own, so this ${browser} build previews on the ${words} view (value.view), the one every ${words}-family browser shares: it shows none of ${browser}'s own interface or behavior, so a check of those needs ${browser} itself (extension_dev or extension_start).`;
}

function engineFacts(engine: string, same: SameSharedBuild | null): Record<string, unknown> {
  return {
    engine,
    ...(same
      ? {
          engineNote: `This build holds the same files as the ${same.browser} build shared at ${same.sharedAt} (${same.previewUrl}), so either link opens the same preview; hand out one.`,
          sameBuildAs: same,
        }
      : {}),
  };
}

function shareLinkOptions(options: PreviewLinkOptions, asked: string | undefined, surfaces: string[]): PreviewLinkOptions {
  const sole = asked === undefined ? soleLinkSurface(surfaces) : undefined;

  return sole ? { ...options, surface: sole as PreviewLinkOptions["surface"] } : options;
}

function sharedPreviewUrl(previewUrl: string, artifactId: string, options: PreviewLinkOptions): string {
  const origin = previewOriginOf(previewUrl);

  return origin ? `${origin}${previewSharePath(artifactId, options)}` : previewUrl;
}

function previewOriginOf(previewUrl: string): string | null {
  try {
    return new URL(previewUrl).origin;
  } catch {
    return null;
  }
}

async function buildShare(
  local: PreviewWebLocal,
  projectPath: string,
  distDir: string,
  manifest: Record<string, any>,
  browser: string,
  verifyInBrowserTerms: boolean,
  linkOptions: PreviewLinkOptions,
  project?: string,
  shareToken?: string,
): Promise<Record<string, unknown>> {
  const credential = shareToken ? null : resolveCredential({ ...(project ? { project } : {}) });
  const same = local.sameSharedBuild?.(projectPath, distDir, browser) ?? null;
  const result = await local.uploadPreview({
    distDir,
    manifest,
    browser,
    ...(shareToken ? { token: shareToken, ref: null } : { ...(project ? { token: credential?.token } : {}), ref: credential?.ref ?? null }),
  });

  if (!result.ok) {
    const isAuth = result.error.name === "PreviewAuthError";
    const signInGone = Boolean(shareToken) && /\(401\)/.test(result.error.message);

    if (signInGone) clearShareSignIn();

    return {
      requested: true,
      ok: false,
      supported: !isAuth,
      errorName: result.error.name,
      reason: result.error.message,
      ...(result.held
        ? {
            held: true,
            platformCode: PLATFORM_HOLD_CODE,
            stillWorks: PLATFORM_HOLD_STILL_WORKS,
            openSurface: templatesOrigin(),
          }
        : {}),
      ...(isAuth
        ? {
            loginHint: LOGIN_STEPS,
          }
        : {}),
      ...(signInGone ? { loginHint: "The platform refused this machine's share sign-in, so it was removed; call this again to sign in for sharing." } : {}),
    };
  }

  const previewUrl = sharedPreviewUrl(result.data.previewUrl, result.data.artifactId, linkOptions);
  const origin = previewOriginOf(previewUrl);
  const browserCheck =
    verifyInBrowserTerms && result.data.zipUrl && origin
      ? await probeShareCors({ zipUrl: result.data.zipUrl, origin })
      : null;
  const pageCheck = verifyInBrowserTerms ? await probeSharePage({ previewUrl }) : null;
  const loadVerdict = shareLoadVerdict(browserCheck, pageCheck);

  const themeEditor = carriesTheme(manifest) ? themeEditorUrl(result.data.artifactId) : null;
  const sharedNow = new Date().toISOString();
  const record = local.recordSharedPreview(projectPath, {
    sharedAt: sharedNow,
    previewUrl,
    artifactId: result.data.artifactId,
    ...(result.data.revokeUrl ? { revokeUrl: result.data.revokeUrl } : {}),
    ...(result.data.expiresAt ? { expiresAt: result.data.expiresAt } : {}),
    ...(result.data.zipUrl ? { zipUrl: result.data.zipUrl } : {}),
    ...(typeof manifest.name === "string" ? { name: manifest.name } : {}),
    ...(typeof manifest.version === "string"
      ? { version: manifest.version }
      : {}),
    browser,
    distDir,
  });
  const sharedAt = record.firstSharedAt ?? sharedNow;
  const counted = readPlatformAllowance(result.body);
  const { browserCheck: zipCheck, pageCheck: pageRead, ...verdict } = loadVerdict;
  const notes = [
    record.recorded ? "" : record.note,
    record.warning ?? "",
    record.gitignoreAdded
      ? `This share created .extension.dev/shared-previews.json in the project, which holds the link's revoke handle, so the line "${record.gitignoreAdded}" was appended to the project's .gitignore to keep it out of commits; no other line was written. Tell the person, since it shows in git status.`
      : "",
    leftOutNote(result.data.leftOut.secrets).trim(),
    themeEditor ? THEME_EDITOR_NOTE : "",
  ].filter(Boolean);

  return {
    ok: true,
    previewUrl,
    ...(record.firstSharedAt ? { reused: true } : {}),
    artifactId: result.data.artifactId,
    sharedAt,
    ...(result.data.expiresAt ? { expiresAt: result.data.expiresAt } : {}),
    ...(result.data.maxExpiresInDays !== undefined ? { maxExpiresInDays: result.data.maxExpiresInDays } : {}),
    ...(result.data.zipUrl ? { zipUrl: result.data.zipUrl } : {}),
    ...(result.data.revokeUrl ? { revokeUrl: result.data.revokeUrl } : {}),
    ...engineFacts(linkOptions.engine ?? "chromium", same),
    ...(themeEditor ? { themeEditorUrl: themeEditor } : {}),
    ...(result.data.leftOut.secrets.length ? { leftOut: result.data.leftOut } : {}),
    ...(counted && !shareToken ? { allowance: spendNarration({ what: "This share upload", body: result.body }) } : {}),
    ...verdict,
    ...(verdict.browserLoadable === true ? {} : { ...(zipCheck ? { browserCheck: zipCheck } : {}), ...(pageRead ? { pageCheck: pageRead } : {}) }),
    record: {
      recorded: record.recorded,
      path: onLocalApi() ? record.path : path.relative(projectPath, record.path).split(path.sep).join("/"),
      ...(record.entries !== undefined ? { entries: record.entries } : {}),
      ...(record.gitignored ? { gitignored: record.gitignored } : {}),
      ...(record.gitignoreAdded ? { gitignoreAdded: record.gitignoreAdded } : {}),
      ...(record.preserved ? { preserved: record.preserved } : {}),
      ...(record.warning ? { warning: record.warning } : {}),
    },
    ...(notes.length ? { note: notes.join(" ") } : {}),
  };
}

/* @invariant A SHARE ANSWER LEADS WITH ITS LINK. A share answered 4.5 KB with
 * the link at value.share.previewUrl beside revoke, record and zip-redirect
 * prose that extension_shares_read and extension_shares_manage already own
 * (ledger 1728). value.previewUrl comes first and the hint's first sentence
 * is the link, who can open it and until when; the share block keeps the
 * handles and drops passing probe details, empty leftOut, an allowance with
 * no count, and the notes that repeat its fields.
 */
function sharedAnswer(
  result: Record<string, unknown>,
  previewWarnings: string[],
  localLane: { hostBase: string; error: string } | null,
): string {
  const shared = result.share as { previewUrl?: string; expiresAt?: string; maxExpiresInDays?: unknown; browserLoadable?: unknown; heldFromPublic?: unknown; zipUrl?: unknown };
  const linkChecked =
    shared.browserLoadable === true && shared.heldFromPublic !== true && typeof shared.zipUrl === "string";
  const localSaid = localLane && onLocalApi() ? ` This server talks to the local API base ${resolveApiBase(undefined)}, so deepLink and distDir name this machine.` : "";
  const laneNote = localLane
    ? `${localSaid} The local ${SURFACE.label} dev lane at ${localLane.hostBase} did not answer, which is expected outside the extension.dev monorepo; hostReachable and previewLoadable describe that lane only, not the share.`
    : "";
  const linkNote =
    shared.heldFromPublic === true
      ? "The share uploaded, but the platform is holding share pages from the public, so the link does not open for strangers yet."
      : shared.browserLoadable === false
        ? "The share uploaded, but a check on its page or zip failed, so the link will not render for anyone until that is fixed; see share.checked."
        : linkChecked
          ? laneNote.trim()
          : `The share uploaded, but whether its link renders was not checked (no probe verdict).${laneNote}`;
  const expiry = shareExpirySentence(shared.expiresAt, shared.maxExpiresInDays);
  const lead = `${shared.previewUrl}: anyone with this link opens the build in the emulator with no install or sign-in, and can download it as a zip.${expiry ? ` ${expiry}` : ""} extension_shares_manage revokes it early and extension_shares_read finds it again.`;
  const { share, ...kept } = result;
  const rest = onLocalApi() ? kept : Object.fromEntries(Object.entries(kept).filter(([key]) => key !== "distDir"));
  const value = {
    previewUrl: shared.previewUrl,
    ...(shared.expiresAt ? { expiresAt: shared.expiresAt } : {}),
    ...rest,
    share,
  };

  return envelope({
    ok: true,
    command: COMMAND,
    status: linkChecked ? "shared" : "shared-unverified",
    value: localLane
      ? {
          ...value,
          hostReachable: false,
          previewLoadable: false,
          previewLoadableLane: "local-dev-host",
          probe: { error: localLane.error },
        }
      : value,
    hint: linkChecked
      ? `${lead} Its page and zip answered (share.checked); only a person opening it proves it renders (share.notChecked).`
      : `${lead} It is not confirmed to render; read share.checked before handing it to anyone.`,
    warnings: [...previewWarnings, ...(linkNote ? [linkNote] : [])],
  });
}

function shareLoadVerdict(
  browserCheck: Awaited<ReturnType<typeof probeShareCors>> | null,
  pageCheck: Awaited<ReturnType<typeof probeSharePage>> | null,
): Record<string, unknown> {
  if (!browserCheck && !pageCheck) {
    return { browserLoadable: null, checked: [], notChecked: [SHARE_PAGE_NOT_CHECKED] };
  }

  const checked = [
    ...(pageCheck ? [`share page: ${pageCheck.reason}`] : []),
    ...(browserCheck ? [`build zip: ${browserCheck.reason}`] : []),
  ];
  const notChecked = [SHARE_PAGE_NOT_CHECKED, ...(browserCheck ? [] : ["The build's zip was not fetched: the platform answered no zipUrl."])];
  const held = browserCheck?.held === true || pageCheck?.held === true;
  const failed = browserCheck?.ok === false && !browserCheck.held ? true : pageCheck?.ok === false && !pageCheck.held;
  const browserLoadable = failed ? false : held ? null : browserCheck?.ok === true && pageCheck?.ok === true ? true : null;

  return {
    browserLoadable,
    ...(held ? { heldFromPublic: true } : {}),
    ...(browserCheck ? { browserCheck } : {}),
    ...(pageCheck ? { pageCheck } : {}),
    checked,
    notChecked,
  };
}

function leftOutNote(secrets: string[]): string {
  if (secrets.length === 0) return "";

  return ` ${secrets.length === 1 ? "One credential file stayed" : `${secrets.length} credential files stayed`} on this machine and are not in the link: ${secrets.join(", ")} (leftOut.secrets).`;
}

function localLinkOf(address: string, fragment: string, options: PreviewLinkOptions): string {
  const view = options.surface !== undefined ? "/chromium/surface" : options.engine === "firefox" ? "/firefox" : "/chromium";

  const local = previewLocalPath(address, options);

  return `${LOCAL_BUILD_ORIGIN}${view}${local.slice(local.indexOf("?"))}#${fragment}`;
}

async function servedLocally(
  args: PreviewWebArgs,
  local: PreviewWebLocal,
  distDir: string,
  manifest: Record<string, any>,
  result: Record<string, unknown>,
  options: PreviewLinkOptions,
  viewSaid: string | null,
): Promise<string> {
  const name = typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : path.basename(distDir);
  const started = await (local.serveLocal as NonNullable<PreviewWebLocal["serveLocal"]>)(distDir, name);

  if (!started.ok && started.stage === "bind") {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "local-server-failed",
      error: {
        code: "E_LOCAL_SERVER",
        message: `The build is ready, but no local preview server could start on 127.0.0.1 (${started.code}), so there is no link to open. Nothing was uploaded.`,
      },
      hint: "Call again in a moment, or pass share:true for a link that needs no local server.",
      value: { stage: "serve-local", ...result, share: unrequestedShare(args) },
    });
  }

  if (!started.ok) {
    return noPreviewHost(args, { ...result, localLink: { started: false, reason: started.message } });
  }

  const server = started.server;
  const live = args.open ? local.liveSessions?.(args.projectPath) : undefined;
  const openSaid = !args.open
    ? null
    : live && live.length === 0
      ? "open:true was not acted on: no extension_dev or extension_start session is live for this project to open it in, and localLink opens once, so the person opens it in a browser on this machine."
      : "open:true was not acted on: localLink opens once, so opening it in the live session would spend it. Open localLink yourself.";
  const warnings = [viewSaid, openSaid].filter((line): line is string => line !== null);

  return envelope({
    ok: true,
    command: COMMAND,
    status: "previewed-local",
    value: {
      ...result,
      localLink: localLinkOf(server.address, server.fragment(), options),
      localServer: {
        address: server.address,
        files: server.files,
        bytes: server.bytes,
        opensOnce: true,
        linkExpiresAt: new Date(server.keyExpiresAt).toISOString(),
        closesBy: new Date(server.closesBy).toISOString(),
        ...(server.leftOut.length ? { leftOut: { secrets: server.leftOut } } : {}),
      },
      share: {
        ...unrequestedShare(args),
        localLinkNeeds: "localLink opens once, in a browser on this machine, so to anyone else it is a dead link.",
      },
    },
    hint: `Open localLink in a browser on this machine. ${SURFACE.label} reads this build from a server on 127.0.0.1 that answers only that page; nothing is uploaded. The link opens once and goes dead after ${ruleDuration(LOCAL_BUILD_LIMITS.keyMs, { sentence: true })} unused, and the server stops ${ruleDuration(LOCAL_BUILD_LIMITS.idleMs, { sentence: true })} after the page stops reading or ${ruleDuration(LOCAL_BUILD_LIMITS.lifeMs, { sentence: true })} after it started. For a fresh link call again; for a link anyone can open pass share:true.${leftOutNote(server.leftOut)}`,
    warnings,
  });
}

/* @invariant A SHARE ANSWER CARRIES NO ADDRESS ON THIS MACHINE. A share from
 * a project that sat inside an extension.dev checkout answered a deepLink on
 * localhost:3110 built from the dist's absolute path beside the public link
 * (ledger 1735). With share:true and no hostUrl the local preview lane is
 * used only when the server itself talks to a local API base, and the hint
 * says so; the answer names the record by its path inside the project and
 * leaves distDir out.
 */
function onLocalApi(): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(resolveApiBase(undefined)).hostname);
  } catch {
    return false;
  }
}

function usesShareSignIn(args: PreviewWebArgs): boolean {
  if (text(args.project) || requestCredential() || envToken()) return false;

  return args.shareSignInLane === true || !resolveCredential({}).token;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

async function shareSignInFirst(args: PreviewWebArgs): Promise<string | ShareSignIn> {
  const api = safeApiBase(resolveApiBase(undefined), undefined);

  if (!api.ok) {
    return envelope({ ok: false, command: COMMAND, status: "share-sign-in-failed", error: { code: "E_AUTH_FAILED", message: api.message } });
  }

  const step = await shareSignInStep({ apiBase: api.base, ...(text(args.deviceCode) ? { deviceCode: text(args.deviceCode) } : {}) });

  if (step.state === "signed-in") return step.signIn;

  if (step.state === "pending") {
    return envelope({
      ok: true,
      command: COMMAND,
      status: "authorization-pending",
      value: {
        deviceCode: step.deviceCode,
        ...(step.userCode ? { userCode: step.userCode } : {}),
        ...(step.approveAt ? { verificationUriComplete: step.approveAt } : {}),
        ...(step.expiresAt ? { expiresAt: step.expiresAt } : {}),
        signIn: "share",
      },
      hint: sharePendingHint(step, `call ${COMMAND} again with the same arguments`),
    });
  }

  return envelope({
    ok: false,
    command: COMMAND,
    status: "share-sign-in-failed",
    error: {
      code: "E_AUTH_FAILED",
      message: `The share sign-in did not complete: ${step.message.replace(/\.?$/, ".")} Nothing was uploaded.`,
    },
    hint: `Call ${COMMAND} again with the same arguments and no deviceCode to start a fresh sign-in.`,
    value: { signIn: "share", ...(step.code ? { platformCode: step.code } : {}) },
  });
}

export const schema = {
  name: "extension_preview_web",
  description:
    "Preview a build in the web emulator; share:true uploads it for previewUrl, a link anyone opens without installing, on any account's sign-in. Else answers localLink, served once from 127.0.0.1. extension_dev or extension_start run it in a real browser; extension_publish adds downloads, extension_shares_manage revokes. Content scripts run only on sample pages, a limit of the preview only.",
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: PROJECT_PATH,
      project: PROJECT_TOKEN_INPUT,
      browser: {
        type: "string",
        enum: REAL_BROWSERS,
        default: "chrome",
        description:
          "dist/{browser} to preview; Firefox view for Firefox.",
      },
      build: {
        type: "boolean",
        default: true,
        description:
          "Build dist/{browser} first; false previews the dist already there.",
      },
      distPath: {
        type: "string",
        description:
          "Preview this directory; implies build:false.",
      },
      hostUrl: {
        type: "string",
        description:
          "Origin of a local preview dev server instead of localLink, for developing extension.dev itself.",
      },
      probe: {
        type: "boolean",
        default: true,
        description:
          "Check that the preview host or share link loads the build.",
      },
      open: {
        type: "boolean",
        default: false,
        description:
          "Also open it in a live session.",
      },
      openIn: {
        type: "string",
        enum: REAL_BROWSERS,
        description:
          "Session browser to open in.",
      },
      surface: {
        type: "string",
        description: `Page the link opens on: ${PREVIEW_SURFACES.join(", ")}.`,
      },
      deviceCode: {
        type: "string",
        description: "share: resume a share sign-in with the deviceCode its first answer gave.",
      },
      share: {
        type: "boolean",
        default: false,
        description:
          "Upload for previewUrl; metered against the workspace's allowance, and hands over the code.",
      },
    },
    required: ["projectPath"],
  },
};

interface PreviewWebArgs {
  projectPath: string;
  browser?: string;
  build?: boolean;
  distPath?: string;
  hostUrl?: string;
  probe?: boolean;
  open?: boolean;
  openIn?: string;
  share?: boolean;
  surface?: string;
  project?: string;
  deviceCode?: string;
  shareSignInLane?: boolean;
}

export async function handler(args: PreviewWebArgs): Promise<string> {
  return previewWebWith(args, PREVIEW_WEB_LOCAL);
}

export async function previewWebWith(args: PreviewWebArgs, local: PreviewWebLocal): Promise<string> {
  const browser = args.browser ?? "chrome";
  const checkout = local.devCheckout(args.projectPath, SURFACE.label);
  const devLane = checkout && (!args.share || onLocalApi());
  const host = args.hostUrl ? safeHostBase(args.hostUrl) : devLane ? { ok: true as const, base: SURFACE.defaultOrigin } : null;

  const shouldBuild = args.distPath ? false : args.build !== false;

  const fastPath = !host && !args.share && !requestCredential() && typeof local.serveLocal === "function";

  if (!host && !args.share && shouldBuild && !fastPath) return noPreviewHost(args);

  if (host && !host.ok) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-host-url",
      error: { code: "E_BAD_HOST_URL", message: host.message },
      value: { stage: "resolve-host", hostUrl: args.hostUrl },
    });
  }

  const links = previewLinkOptions(browser, args.surface);

  if (!links.ok) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "unknown-surface",
      error: {
        code: "E_BAD_REQUEST",
        message: `${links.message} Nothing was built or uploaded.`,
      },
      hint: "Pass one of those surfaces, or leave surface out for the preview's default page, and call again.",
      value: { stage: "resolve-surface", surface: args.surface },
    });
  }

  if (args.distPath && local.distOutsideProject(args)) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "dist-path-refused",
      error: {
        code: "E_BAD_REQUEST",
        message: `distPath has to be a folder inside the project at ${args.projectPath} once its links are followed, and ${args.distPath} is not, so nothing was read or uploaded.`,
      },
      hint: "Pass a distPath inside projectPath, or leave distPath out so the project's own dist is previewed, and call again.",
      value: { stage: "resolve-dist" },
    });
  }

  const sharesSignedIn = Boolean(args.share) && usesShareSignIn(args);
  let shareSignIn = sharesSignedIn ? readShareSignIn() : null;

  if (sharesSignedIn && !shareSignIn) {
    const signedIn = await shareSignInFirst(args);
    if (typeof signedIn === "string") return signedIn;

    shareSignIn = signedIn;
  }

  const hostBase = host ? host.base : null;
  let buildResult: Record<string, unknown> | null = null;

  if (shouldBuild) {
    const raw = await local.build(args.projectPath, browser);

    try {
      buildResult = JSON.parse(raw);
    } catch {
      buildResult = { ok: false, raw };
    }

    if (!buildResult || buildResult.ok !== true) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: "build-failed",
        error: {
          code: "E_BUILD_FAILED",
          message:
            "The build failed, so there is nothing to preview. See buildResult for the cause.",
        },
        value: { stage: "build", buildResult },
      });
    }
  }

  const distDir = local.distDirOf(args, browser);
  const manifestPath = path.join(distDir, "manifest.json");

  if (!local.manifestExists(manifestPath)) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "no-dist",
      error: {
        code: "E_NO_DIST",
        message: `No manifest.json in ${distDir}. Build the project first (build:true), or pass distPath to an already-built directory.`,
      },
      value: { stage: "resolve-dist", distDir },
    });
  }

  let manifest: Record<string, any>;

  try {
    manifest = local.readManifest(manifestPath);
  } catch (err) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-dist-manifest",
      error: {
        code: "E_BAD_MANIFEST",
        message: `manifest.json in ${distDir} could not be read: ${jsonReadFailure(err, manifestPath)}`,
      },
      value: { stage: "resolve-dist", distDir },
    });
  }

  const encoded = Buffer.from(distDir).toString("base64url");
  const internalUrl = SURFACE.scheme(encoded);
  const deepLink = hostBase ? `${hostBase}${previewLocalPath(internalUrl, links.options)}` : null;

  const distPaths = local.distPaths(distDir);
  const contentScripts = renderableContentScripts(manifest, distPaths);
  const view = links.options.engine ?? "chromium";
  const viewSaid = viewWarning(browser, view);
  const result: Record<string, unknown> = {
    ...(deepLink ? { deepLink } : {}),
    browser,
    view,
    distDir,
    manifest: {
      name: manifest.name ?? path.basename(distDir),
      version: manifest.version ?? "0.0.0",
      manifestVersion: manifest.manifest_version === 2 ? 2 : 3,
    },
    surfaces: renderableSurfaces(manifest, distPaths),
    ...(contentScripts.length ? { contentScripts, contentScriptsNote: "Content scripts mount no surface of their own; the preview runs them on its sample pages, so look for them there." } : {}),
    ...(buildResult ? { built: true } : { built: false }),
  };

  if (!host && !args.share) {
    return fastPath ? servedLocally(args, local, distDir, manifest, result, links.options, viewSaid) : noPreviewHost(args, result);
  }

  if (!args.share) {
    result.share = unrequestedShare(args);
  }

  const remedy = localLaneRemedy(checkout);
  const hint = !deepLink
    ? `share.previewUrl opens for anyone and needs no local server. This answer carries no deepLink: hostUrl was not passed and no ${SURFACE.label} checkout was found near this project.`
    : `Open deepLink in a browser to see the extension render in ${SURFACE.label}'s emulator, where the Trace tab shows every chrome.* call it makes and the lane toggle switches between the emulated backend and a real carrier-equipped browser. It needs that surface's dev server running on this machine. ${remedy}`;
  const previewWarnings: string[] = viewSaid ? [viewSaid] : [];

  if (args.open && !deepLink) {
    previewWarnings.push("open:true needs a local preview server, so nothing was opened. Pass hostUrl to open the preview in the live session, or open share.previewUrl yourself.");
  }

  if (args.open && deepLink) {
    const sessionBrowser = args.openIn ?? browser;
    const navRaw = await local.navigate(args.projectPath, sessionBrowser, deepLink);
    let opened: Record<string, unknown>;

    try {
      opened = JSON.parse(navRaw);
    } catch {
      opened = { ok: false, raw: navRaw };
    }

    result.opened = opened;
    result.openedIn = sessionBrowser;

    if (opened.ok !== true) {
      previewWarnings.push(
        "Could not open the preview in a browser. This needs a live dev session (run extension_dev, then extension_wait for ready). The deepLink above still works if you open it yourself.",
      );
    }
  }

  if (args.share) {
    const share = await buildShare(
      local,
      args.projectPath,
      distDir,
      manifest,
      browser,
      args.probe !== false,
      shareLinkOptions(links.options, args.surface, result.surfaces as string[]),
      args.project,
      shareSignIn?.token,
    );
    result.share = share;

    if (share.ok !== true) {
      previewWarnings.push(
        `share: true was asked for and the upload did NOT produce a share (${String(share.errorName ?? "refused")}; value.share.reason says why). There is no public link; the result below is the local preview only.`,
      );
    }

    if (share.ok === true && share.browserLoadable === false) {
      const zip = share.browserCheck as { ok?: boolean; reason?: string } | undefined;
      const page = share.pageCheck as { ok?: boolean; reason?: string } | undefined;
      const reason = page?.ok === false ? page.reason : zip?.ok === false ? zip.reason : undefined;
      previewWarnings.push(
        `The link uploaded, but it will not render for anyone: ${
          reason ?? "its zip is not readable from the preview origin."
        } Do not hand this link out as working until that is fixed.`,
      );
    }
  }

  if (!hostBase) {
    return (result.share as { ok?: unknown } | undefined)?.ok === true
      ? sharedAnswer(result, previewWarnings, null)
      : shareOnlyFailed(result, previewWarnings);
  }

  if (args.probe === false) {
    return envelope({
      ok: true,
      command: COMMAND,
      status: "previewed",
      value: result,
      hint,
      warnings: previewWarnings,
    });
  }

  const probeUrl = `${hostBase}${SURFACE.fetchPath}?url=${encodeURIComponent(
    internalUrl,
  )}`;

  try {
    const res = await fetch(probeUrl, {
      headers: { accept: "application/json" },
    });
    const contentType = res.headers.get("content-type") ?? "";
    let raw: unknown = null;

    if (res.ok && contentType.includes("application/json")) {
      try {
        raw = await res.json();
      } catch {
        raw = null;
      }
    }

    const payload =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as {
            identifier?: unknown;
            version?: unknown;
            manifest?: { name?: unknown } | null;
            files?: unknown;
          })
        : null;

    if (!payload) {
      return envelope({
        ok: true,
        command: COMMAND,
        status: "host-not-serving-preview",
        value: {
          ...result,
          hostReachable: true,
          previewLoadable: false,
          probe: {
            status: res.status,
            contentType,
          },
        },
        hint,
        warnings: [
          ...previewWarnings,
          `${SURFACE.label} answered but not with a preview payload. On the deployed host ${SURFACE.fetchPath} does not exist, because it is dev-only. ${remedy}`,
        ],
      });
    }

    const localName = typeof manifest.name === "string" ? manifest.name : null;
    const localVersion =
      typeof manifest.version === "string" ? manifest.version : null;
    const remoteName =
      typeof payload.manifest?.name === "string" ? payload.manifest.name : null;
    const remoteVersion =
      typeof payload.version === "string" ? payload.version : null;
    const remoteIdentifier =
      typeof payload.identifier === "string" ? payload.identifier : null;
    const fileCount = Array.isArray(payload.files) ? payload.files.length : 0;
    const matchesDist =
      (localName === null || remoteName === localName) &&
      (localVersion === null || remoteVersion === localVersion);

    if (!matchesDist) {
      const hostReported = {
        ...(remoteIdentifier !== null
          ? { identifier: clipHostClaim(remoteIdentifier) }
          : {}),
        ...(remoteName !== null ? { name: clipHostClaim(remoteName) } : {}),
        ...(remoteVersion !== null
          ? { version: clipHostClaim(remoteVersion) }
          : {}),
      };

      return envelope({
        ok: true,
        command: COMMAND,
        status: "host-serving-different-artifact",
        value: {
          ...result,
          hostReachable: true,
          previewLoadable: false,
          probe: {
            method: "server-fetch",
            provesBrowserLoad: false,
            matchesDist: false,
            fileCount,
            ...(Object.keys(hostReported).length ? { hostReported } : {}),
          },
        },
        hint,
        warnings: [
          ...previewWarnings,
          `Something answered at ${hostBase}${SURFACE.fetchPath} but described a different artifact than the build this call minted, so previewLoadable stays false. probe.hostReported carries that host's own claims, clipped and unverified, not facts about your build; another local server on this port is the usual cause. ${remedy}`,
        ],
      });
    }

    const identifierConfirmed =
      remoteIdentifier !== null && DEV_SERVER_IDENTIFIER.test(remoteIdentifier);
    const unconfirmed = {
      ...(!identifierConfirmed && remoteIdentifier !== null
        ? { identifier: clipHostClaim(remoteIdentifier) }
        : {}),
      ...(localName === null && remoteName !== null
        ? { name: clipHostClaim(remoteName) }
        : {}),
      ...(localVersion === null && remoteVersion !== null
        ? { version: clipHostClaim(remoteVersion) }
        : {}),
    };

    return envelope({
      ok: true,
      command: COMMAND,
      status: "previewed",
      value: {
        ...result,
        hostReachable: true,
        previewLoadable: fileCount > 0,
        ...(fileCount > 0 ? {} : { previewLoadableNote: "the host answered this build's name and version but listed no files, so nothing is known to render; previewLoadable stays false" }),
        previewLoadableLane: "local-dev-host",
        probe: {
          ...(identifierConfirmed ? { identifier: remoteIdentifier } : {}),
          ...(localName !== null ? { loadedName: localName } : {}),
          ...(localVersion !== null ? { loadedVersion: localVersion } : {}),
          fileCount,
          method: "server-fetch",
          provesBrowserLoad: false,
          matchesDist: true,
          ...(Object.keys(unconfirmed).length
            ? { hostReported: unconfirmed }
            : {}),
        },
      },
      hint,
      warnings: previewWarnings,
    });
  } catch (err) {
    if (args.share && (result.share as { ok?: unknown } | undefined)?.ok === true) {
      return sharedAnswer(result, previewWarnings, {
        hostBase,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return envelope({
      ok: false,
      command: COMMAND,
      status: "host-unreachable",
      error: {
        code: "E_PREVIEW_HOST_UNREACHABLE",
        message: `Nothing is serving ${SURFACE.label} at ${hostBase}, so deepLink has nothing to open. ${remedy}`,
      },
      value: {
        ...result,
        hostReachable: false,
        previewLoadable: false,
        probe: {
          error: err instanceof Error ? err.message : String(err),
        },
      },
      hint,
      warnings: [
        ...previewWarnings,
        `Could not reach ${SURFACE.label} at ${hostBase}. ${remedy}`,
      ],
    });
  }
}
