// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createHash } from "node:crypto";
import path from "node:path";

import { resolveCredential } from "../lib/credential-source";
import { envelope } from "../lib/envelope";
import { projectApiBytes } from "../lib/project-api-bytes";
import { projectApiGet, projectApiReadFailure, type ProjectApi } from "../lib/project-api";
import { zipFiles } from "../lib/source-archive";
import { buildPageRef, trackUrl } from "../lib/track-url";
import { readStoredSource } from "../lib/upload-folder";
import { COMMAND, actRefusal, badRequest, isRow, openFor, text, type ActArgs } from "./builds-acts";

export const DOWNLOAD_ACTION = "download";
export const SOURCE_ARCHIVE = "source";
export const ARTIFACTS_DIR = "artifacts";
export const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;

const PACKAGE_BROWSERS = ["chrome", "edge", "firefox", "safari"] as const;
const SHA256 = /^[0-9a-f]{64}$/;
const FULL_SHA = /^[a-f0-9]{7,40}$/i;

export type Verified = true | false | "no-report";

export interface DownloadArgs extends ActArgs {
  browser?: string;
  to?: string;
  projectPath?: string;
}

export interface DownloadLocal {
  explicitTarget(to: string, projectPath: string): string;
  defaultArtifactsDir(workspace: string, project: string, buildId: string): string;
  save(dir: string, filePath: string, bytes: Buffer): void;
  readBack(filePath: string): Buffer;
}

function shortSha(buildId: string): string {
  return FULL_SHA.test(buildId) ? buildId.slice(0, 7).toLowerCase() : buildId;
}

function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function describe(browser: string): string {
  return browser === SOURCE_ARCHIVE ? "source archive" : `${browser} package`;
}

async function expectedFromReport(api: ProjectApi, buildId: string, browser: string): Promise<string> {
  if (browser === SOURCE_ARCHIVE) return "";

  const read = await projectApiGet<unknown>(api, `builds/${encodeURIComponent(buildId)}/integrity/${encodeURIComponent(browser)}`);
  if (!read.ok || !isRow(read.json)) return "";

  const sha = text(read.json.sha256).toLowerCase();

  return SHA256.test(sha) ? sha : "";
}

async function recordedBuildNumber(api: ProjectApi, buildId: string): Promise<number | null> {
  const read = await projectApiGet<unknown>(api, `builds/${encodeURIComponent(buildId)}`).catch(() => null);
  const number = read?.ok && isRow(read.json) ? read.json.buildNumber : null;

  return typeof number === "number" && Number.isInteger(number) && number > 0 ? number : null;
}

function expectedFromRelay(headers: Headers): string {
  if (text(headers.get("x-integrity-report")).toLowerCase() === "absent") return "";

  const sha = text(headers.get("x-integrity-sha256")).toLowerCase();

  return SHA256.test(sha) ? sha : "";
}

/* @invariant THE VERDICT COMPARES THE BYTES ON DISK WITH THE DIGEST THE
 * PLATFORM RECORDED, OR SAYS THERE IS NONE. The integrity report the build
 * lane wrote names the package's sha256; the relay repeats the recorded
 * digest in a header for the source archive, whose record lives in the
 * build rollup. The file is hashed after it is written, so a short write
 * cannot pass, and when neither record names a digest the answer is
 * "no-report" rather than a true that nothing supports. A mismatch still
 * leaves the file where it was written so the person can inspect it, but
 * the answer is a refusal that says not to upload it.
 */
export function judge(expected: string, actual: string): Verified {
  if (!expected) return "no-report";

  return expected === actual;
}

async function storedSourceAnswer(
  api: ProjectApi,
  ctx: { sha: string; buildId: string; dir: string; value: Record<string, unknown>; local: DownloadLocal; untouched: boolean },
): Promise<string | null> {
  const stored = await readStoredSource(api);
  if ("unread" in stored) return null;

  const tree = stored.treeSha.toLowerCase();
  const storedSource = { treeSha: tree, files: stored.files.length };
  const kept = "an uploaded project's build keeps no source.zip; the platform keeps the uploaded source as the project's files";

  if (!tree.startsWith(ctx.buildId.toLowerCase())) {
    const say = `Build ${ctx.sha} has no source archive: ${kept}, and those files now hold tree ${tree.slice(0, 7)}, a later upload than build ${ctx.sha}, so no copy of build ${ctx.sha}'s source is kept.`;

    return envelope({
      ok: false,
      command: COMMAND,
      status: "not-found",
      value: { ...ctx.value, storedSource },
      error: { code: "E_BUILD_NOT_FOUND", name: "BuildsRefused", message: say },
      hint: `${say} extension_builds_download {buildId: "${tree.slice(0, 7)}", browser: "source"} saves the stored source as it is now, and extension_submission_read {action: "preflight", projectPath} says whether a folder matches it.`,
    });
  }

  const filePath = path.join(ctx.dir, `${SOURCE_ARCHIVE}.zip`);

  try {
    ctx.local.save(ctx.dir, filePath, zipFiles(stored.files));
  } catch (err: any) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "unavailable",
      value: { ...ctx.value, path: filePath, storedSource },
      error: { code: "E_PLATFORM", name: "BuildsWriteError", message: `The stored source of build ${ctx.sha} was read but could not be written to ${filePath}: ${err?.message || err}` },
    });
  }

  const written = ctx.local.readBack(filePath);
  const say = `Saved the source of build ${ctx.sha} at ${filePath}: ${kept}, and they hold tree ${tree.slice(0, 7)}, the tree build ${ctx.sha} was built from, so this zip packs those ${stored.files.length} files. ${ctx.untouched ? "The project's files and .gitignore were not touched." : "That is your cache directory, outside the project, whose files and .gitignore were not touched."}`;

  return envelope({
    ok: true,
    command: COMMAND,
    status: "downloaded",
    value: { ...ctx.value, buildId: ctx.sha, path: filePath, bytes: written.byteLength, sha256: sha256Of(written), from: "stored-source", storedSource, sayToPerson: say },
    hint: say,
  });
}

export async function download(args: DownloadArgs, local: DownloadLocal): Promise<string> {
  const buildId = text(args.buildId);
  const browser = text(args.browser).toLowerCase();
  const projectPath = text(args.projectPath);
  const value: Record<string, unknown> = { action: DOWNLOAD_ACTION, ...(buildId ? { buildId } : {}), ...(browser ? { browser } : {}) };

  if (!buildId) {
    if (!resolveCredential({ project: args.project, api: args.api }).token) {
      const opened = await openFor(args, DOWNLOAD_ACTION, value);
      if ("refused" in opened) return opened.refused;
    }

    return badRequest(DOWNLOAD_ACTION, "BuildsInputError", `action:"${DOWNLOAD_ACTION}" needs a buildId. Run action:"list" for the recent builds and pass one of their buildId values.`, value);
  }

  if (!browser || (!(PACKAGE_BROWSERS as readonly string[]).includes(browser) && browser !== SOURCE_ARCHIVE)) {
    return badRequest(
      DOWNLOAD_ACTION,
      "BuildsInputError",
      `action:"${DOWNLOAD_ACTION}" needs browser: one of ${PACKAGE_BROWSERS.join(", ")} for that browser's package, or "${SOURCE_ARCHIVE}" for the source archive a public project's build uploaded.`,
      value,
    );
  }

  const sha = shortSha(buildId);
  const chosen = local.explicitTarget(text(args.to), projectPath);
  const opened = await openFor(args, DOWNLOAD_ACTION, value);
  if ("refused" in opened) return opened.refused;

  const api = opened.api;
  const dir = chosen || local.defaultArtifactsDir(api.ref.workspace, api.ref.project, sha);
  const fileName = `${browser}.zip`;
  const [fetched, reportSha, buildNumber] = await Promise.all([
    projectApiBytes(api, `builds/${encodeURIComponent(buildId)}/artifacts/${fileName}`, { maxBytes: MAX_PACKAGE_BYTES }),
    expectedFromReport(api, buildId, browser),
    recordedBuildNumber(api, buildId),
  ]);
  const buildPage = trackUrl("build", { workspace: api.ref.workspace, project: api.ref.project, buildId: buildPageRef(sha, buildNumber) }, args.api);
  if (buildNumber) value.buildNumber = buildNumber;

  if (!fetched.ok) {
    if (fetched.status === 404 && browser === SOURCE_ARCHIVE) {
      const stored = await storedSourceAnswer(api, { sha, buildId, dir, value: { ...value, trackUrl: buildPage }, local, untouched: Boolean(chosen) });
      if (stored) return stored;
    }

    if (fetched.status === 404) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: "not-found",
        value: { ...value, trackUrl: buildPage },
        error: {
          code: "E_BUILD_NOT_FOUND",
          name: "BuildsRefused",
          ...(fetched.code ? { platformCode: fetched.code } : {}),
          message: `Build ${sha} has no ${describe(browser)} on the platform: ${fetched.message}`,
        },
        hint: `Read extension_builds_read (action: "get", buildId: "${sha}") for the browsers this build produced. The build page is ${buildPage}.`,
      });
    }

    if (fetched.status === 401 || fetched.status === 403) {
      return projectApiReadFailure(COMMAND, fetched, {
        api: args.api,
        name: "Builds",
        value: { ...value, trackUrl: buildPage },
        context: { workspace: api.ref.workspace, project: `${api.ref.workspace}/${api.ref.project}` },
      });
    }

    return actRefusal(fetched, DOWNLOAD_ACTION, api, args, { ...value, trackUrl: buildPage });
  }

  const filePath = path.join(dir, fileName);

  try {
    local.save(dir, filePath, fetched.bytes);
  } catch (err: any) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "unavailable",
      value: { ...value, path: filePath, trackUrl: buildPage },
      error: { code: "E_PLATFORM", name: "BuildsWriteError", message: `The ${describe(browser)} of build ${sha} was fetched but could not be written to ${filePath}: ${err?.message || err}` },
    });
  }

  const written = local.readBack(filePath);
  const actual = sha256Of(written);
  const expected = reportSha || expectedFromRelay(fetched.headers);
  const verified = judge(expected, actual);
  const untouched = chosen
    ? "The project's files and .gitignore were not touched."
    : "That is your cache directory, outside the project, whose files and .gitignore were not touched.";
  const common = {
    ...value,
    buildId: sha,
    path: filePath,
    bytes: written.byteLength,
    sha256: actual,
    verified,
    ...(expected ? { expectedSha256: expected, report: reportSha ? "integrity-report" : "build-record" } : { report: "none" }),
    trackUrl: buildPage,
  };

  if (verified === false) {
    const say = `The saved ${describe(browser)} for build ${sha} at ${filePath} is not the file the integrity report describes: its sha256 is ${actual}, the report says ${expected}. Do not upload it; rerun the checks with extension_builds_act (action: "recheck", buildId: "${sha}") or rebuild with action: "rebuild" first.`;

    return envelope({
      ok: false,
      command: COMMAND,
      status: "integrity-mismatch",
      value: { ...common, sayToPerson: say },
      error: { code: "E_PLATFORM", name: "BuildsArtifactMismatch", message: say },
      hint: `${say} The build page is ${buildPage}.`,
    });
  }

  const say =
    verified === true
      ? `Saved the platform's ${describe(browser)} for build ${sha} at ${filePath}, byte-identical to what the integrity report describes (sha256 ${actual}). ${untouched}`
      : `Saved the platform's ${describe(browser)} for build ${sha} at ${filePath} (sha256 ${actual}); no integrity report names a digest for it, so the bytes are the platform's but unverified. ${untouched}`;

  return envelope({
    ok: true,
    command: COMMAND,
    status: "downloaded",
    value: { ...common, sayToPerson: say },
    hint: `${say} The build page is ${buildPage}.`,
    warnings: [verified === "no-report" ? `Run extension_builds_act (action: "recheck", buildId: "${sha}") to have the platform record a digest for this build.` : null],
  });
}
