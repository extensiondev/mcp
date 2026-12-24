// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { LAUNCHABLE_BROWSERS, PROJECT_PATH } from "../lib/common-schema";
import { envelope } from "../lib/envelope";
import { engineBrowserName } from "../lib/browser-family";
import { readBuildType } from "../lib/build-type";
import { reviewCoverageNotes, reviewRiskWarnings, reviewRisksReport, storeMdLine, wasmGrantLine } from "../lib/store-review";
import { productionBuildDir } from "../lib/project-manifest";
import { buildSummaryPath, engineProjectRoot, sourceManifestPath, statedProjectRoot, storeMdPath, storeMdRepositoryNote } from "../lib/session-paths";
import { specialFolderEntrypoints, specialFolderSettings } from "../lib/special-folder-entries";
import { manifestByBrowser } from "../lib/manifest-by-browser";
import { formatBytes } from "../lib/format-bytes";
import { duplicateAssetSentence, duplicateOf, findDuplicateAssets } from "../lib/duplicate-assets";
import { jsonReadFailure } from "../lib/manifest-path";

const COMMAND = "extension_analyze";

function builtWithEngine(projectPath: string, browser: string): string | null {
  try {
    const ran: unknown = JSON.parse(fs.readFileSync(buildSummaryPath(projectPath, engineBrowserName(browser)), "utf8"))?.toolchain?.extension_js;

    return typeof ran === "string" && ran ? ran : null;
  } catch {
    return null;
  }
}

/* @invariant `browser` NAMES ONE FOLDER UNDER dist: it is joined into the
 * path that is walked, so the schema holds it to letters and dashes and the
 * handler to the browsers a build can target, before the disk is touched
 * (1058). The schema names no list because tools/list has a size budget. */

export const schema = {
  name: "extension_analyze",
  description:
    "Analyze what extension_build wrote for {browser}. Answers total and shippable sizes, entry points, permissions, reviewRisks and storeReadiness; extension_builds_read and extension_builds_act cover builds on extension.dev. A dev build gets a note to run extension_build first.",
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: PROJECT_PATH,
      browser: {
        type: "string",
        pattern: "^[a-z-]+$",
        default: "chrome",
        description: "Browser build to analyze.",
      },
      format: {
        type: "string",
        enum: ["summary", "tree", "json"],
        default: "summary",
        description: "Ignored; kept for compatibility.",
      },
    },
    required: ["projectPath"],
  },
};

interface FileEntry {
  path: string;
  size: number;
  type: string;
}

function walkDir(dir: string, base: string = ""): FileEntry[] {
  const entries: FileEntry[] = [];

  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = base ? `${base}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        entries.push(...walkDir(path.join(dir, entry.name), rel));
      } else {
        let stat: fs.Stats;

        try {
          stat = fs.statSync(path.join(dir, entry.name));
        } catch {
          entries.push({ path: rel, size: 0, type: "unreadable" });
          continue;
        }

        const ext = path.extname(entry.name).toLowerCase();
        let type = "other";
        if ([".js", ".mjs"].includes(ext)) type = "javascript";
        else if ([".css"].includes(ext)) type = "stylesheet";
        else if ([".html", ".htm"].includes(ext)) type = "html";
        else if ([".json"].includes(ext)) type = "json";
        else if (
          [".png", ".jpg", ".svg", ".gif", ".ico", ".webp"].includes(ext)
        )
          {type = "image";}
        else if ([".woff", ".woff2", ".ttf", ".otf"].includes(ext))
          {type = "font";}
        else if ([".wasm"].includes(ext)) type = "wasm";
        else if ([".map"].includes(ext)) type = "sourcemap";
        else if ([".zip"].includes(ext)) type = "archive";

        entries.push({ path: rel, size: stat.size, type });
      }
    }
  } catch {
  }

  return entries;
}

interface StoreZip {
  path: string;
  size: number;
  sizeFormatted: string;
  writtenAt: string;
  olderThanDist: boolean;
}

const MTIME_SLACK_MS = 1000;

function storeZipBeside(distPath: string, browser: string, files: FileEntry[]): StoreZip | null {
  const distRoot = path.dirname(distPath);
  const suffixes = [browser, engineBrowserName(browser)].map((name) => `-${name}.zip`);
  let newest: { path: string; size: number; mtimeMs: number } | null = null;

  for (const name of fs.readdirSync(distRoot)) {
    if (!suffixes.some((suffix) => name.toLowerCase().endsWith(suffix))) continue;

    const full = path.join(distRoot, name);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (stat?.isFile() && (!newest || stat.mtimeMs > newest.mtimeMs)) newest = { path: full, size: stat.size, mtimeMs: stat.mtimeMs };
  }

  if (!newest) return null;

  const distWritten = files.reduce((latest, f) => Math.max(latest, f.type === "unreadable" ? 0 : fs.statSync(path.join(distPath, f.path), { throwIfNoEntry: false })?.mtimeMs ?? 0), 0);

  return {
    path: newest.path,
    size: newest.size,
    sizeFormatted: formatBytes(newest.size),
    writtenAt: new Date(newest.mtimeMs).toISOString(),
    olderThanDist: newest.mtimeMs < distWritten - MTIME_SLACK_MS,
  };
}

export async function handler(args: {
  projectPath: string;
  browser?: string;
  format?: string;
}): Promise<string> {
  const browser = args.browser ?? "chrome";

  if (!(LAUNCHABLE_BROWSERS as readonly string[]).includes(browser)) {
    const message = `browser has to be one of ${LAUNCHABLE_BROWSERS.join(", ")}, and the value passed is not one, so nothing was read.`;
    const hint = 'Call extension_analyze again with the browser the project was built for, such as browser: "chrome".';

    return envelope({ ok: false, command: COMMAND, status: "unknown-browser", error: { code: "E_BAD_REQUEST", message }, hint });
  }

  const distPath = productionBuildDir(args.projectPath, browser) ?? path.join(engineProjectRoot(args.projectPath), "dist", engineBrowserName(browser));

  if (!fs.existsSync(distPath)) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "no-dist",
      error: {
        code: "E_NO_DIST",
        message: `Build output not found at ${distPath}. Run extension_build first.`,
      },
      hint: `Use extension_build with browser: "${browser}" to build the extension.`,
    });
  }

  const files = walkDir(distPath);

  if (files.length === 0) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "dist-empty",
      error: { code: "E_NO_DIST", message: `${distPath} holds no files, so there is nothing to analyze. Run extension_build first.` },
    });
  }

  const unreadable = files.filter((f) => f.type === "unreadable").map((f) => f.path);
  const totalSize = files.reduce((sum, f) => sum + f.size, 0);
  const duplicates = findDuplicateAssets(distPath, files);

  let manifest: Record<string, unknown> = {};
  const manifestPath = path.join(distPath, "manifest.json");

  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");

    manifest = parsed as Record<string, unknown>;
  } catch (err) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "dist-unreadable",
      error: {
        code: "E_NO_DIST",
        message: `${manifestPath} ${fs.existsSync(manifestPath) ? `could not be parsed (${jsonReadFailure(err, manifestPath)})` : "does not exist"}, so this dist cannot be analyzed. Run extension_build first.`,
      },
    });
  }

  const byType: Record<string, { count: number; size: number }> = {};

  for (const f of files) {
    if (!byType[f.type]) byType[f.type] = { count: 0, size: 0 };

    byType[f.type].count++;
    byType[f.type].size += f.size;
  }

  const storeZip = storeZipBeside(distPath, browser, files);
  const sourcemapSize = byType.sourcemap?.size ?? 0;
  const buildTypeReading = readBuildType(distPath, files);
  const buildType = buildTypeReading.buildType;
  const development = buildType === "development";
  const archiveSize = byType.archive?.size ?? 0;
  const shippableSize = totalSize - sourcemapSize - archiveSize;

  const sizeByPath = new Map(files.map((f) => [f.path, f.size]));
  const entrypoints: Array<{
    role: string;
    path: string;
    present: boolean;
    sizeFormatted?: string;
  }> = [];

  const addEntry = (role: string, ref: unknown) => {
    if (typeof ref !== "string") return;

    const size = sizeByPath.get(ref.replace(/^\.?\//, ""));
    entrypoints.push({
      role,
      path: ref,
      present: size !== undefined,
      ...(size !== undefined ? { sizeFormatted: formatBytes(size) } : {}),
    });
  };

  const bg = manifest.background as Record<string, unknown> | undefined;
  if (bg?.service_worker) addEntry("background.service_worker", bg.service_worker);

  if (Array.isArray(bg?.scripts))
    {bg.scripts.forEach((s) => addEntry("background.scripts", s));}

  const actionField = (manifest.action || manifest.browser_action) as
    | Record<string, unknown>
    | undefined;

  if (actionField?.default_popup)
    {addEntry("action.default_popup", actionField.default_popup);}

  const overrides = (manifest.chrome_url_overrides ?? {}) as Record<string, unknown>;

  for (const [page, ref] of Object.entries(overrides)) addEntry(`chrome_url_overrides.${page}`, ref);

  const optionsUi = manifest.options_ui as Record<string, unknown> | undefined;

  addEntry("options_ui.page", optionsUi?.page);
  addEntry("options_page", manifest.options_page);
  addEntry("side_panel.default_path", (manifest.side_panel as Record<string, unknown> | undefined)?.default_path);
  addEntry("sidebar_action.default_panel", (manifest.sidebar_action as Record<string, unknown> | undefined)?.default_panel);
  addEntry("devtools_page", manifest.devtools_page);

  const contentScripts = manifest.content_scripts as
    | Array<Record<string, unknown>>
    | undefined;

  if (Array.isArray(contentScripts)) {
    contentScripts.forEach((c, i) => {
      if (Array.isArray(c.js))
        {c.js.forEach((j) => addEntry(`content_scripts[${i}].js`, j));}

      if (Array.isArray(c.css))
        {c.css.forEach((s) => addEntry(`content_scripts[${i}].css`, s));}
    });
  }

  const specialRoots = [engineProjectRoot(args.projectPath), args.projectPath];

  for (const entry of specialFolderEntrypoints(specialRoots, distPath, specialFolderSettings(specialRoots, engineBrowserName(browser)), builtWithEngine(args.projectPath, browser))) addEntry(entry.role, entry.path);

  const PROMO_RE =
    /(screenshot|promo|marquee|tile|banner|preview)[-_.]?\d*\.(png|jpe?g|webp|gif)$/i;
  const sizeWarnings: string[] = [];

  for (const f of files) {
    if (f.type === "sourcemap" || f.type === "archive") continue;

    if (PROMO_RE.test(f.path)) {
      sizeWarnings.push(
        `${f.path} (${formatBytes(f.size)}) looks like a store-listing promo image shipped inside the extension package, move it out of the bundled sources so it does not inflate the store zip.`,
      );
    } else if (
      f.type === "image" &&
      !f.path.includes("icon") &&
      f.size > 50 * 1024 &&
      shippableSize > 0 &&
      f.size / shippableSize > 0.25
    ) {
      sizeWarnings.push(
        `${f.path} (${formatBytes(f.size)}) is ${Math.round(
          (f.size / shippableSize) * 100,
        )}% of the shipped bundle, unusually large for a shipped asset.`,
      );
    }
  }

  const devSentence = development
    ? `dist/${engineBrowserName(browser)} is a development build (${buildTypeReading.markers.join(", ")}), the one extension_dev writes; store checks (review risks, sourcemaps, store readiness) are skipped for a development build. extension_build with browser: "${browser}" produces the build to analyze.`
    : undefined;
  const note = development
    ? `${devSentence} shippableSize excludes sourcemaps.`
    : sourcemapSize > 0
      ? `This dist contains ${formatBytes(sourcemapSize)} of sourcemaps; they ship unless the build strips them. shippableSize excludes them.`
      : undefined;
  const archiveNote =
    archiveSize > 0
      ? `This dist contains ${formatBytes(archiveSize)} of .zip archive(s) (store packaging output, written into dist by zip builds). shippableSize excludes them so the packaged copy does not double-count the files it contains.`
      : undefined;

  const review = development ? null : reviewRisksReport({ distPath, browser, manifest, files, development, sourceManifest: sourceManifestPath(args.projectPath) });
  const risks = review?.risks ?? null;

  const stated = statedProjectRoot(args.projectPath);

  const result = {
    browser,
    ...(stated ? { projectRoot: stated.root } : {}),
    distPath,
    reviewRisks: risks,
    reviewCoverage: review ? { unreadable: review.unreadable, notScanned: review.notScanned } : null,
    entrypoints,
    buildType,
    buildTypeSource: buildTypeReading.source,
    buildTypeMarkers: buildTypeReading.markers,
    ...(development
      ? {
          note: devSentence,
          nextStep: { tool: "extension_build", browser, say: `Run extension_build with browser: "${browser}", then extension_analyze again.` },
        }
      : {}),
    totalSize,
    totalSizeFormatted: formatBytes(totalSize),
    shippableSize,
    shippableSizeFormatted: formatBytes(shippableSize),
    storeZip,
    fileCount: files.length,
    manifest: {
      name: manifest.name,
      version: manifest.version,
      manifest_version: manifest.manifest_version,
      permissions: manifest.permissions,
    },
    manifestByBrowser: manifestByBrowser(args.projectPath),
    byType: Object.fromEntries(
      Object.entries(byType).map(([type, data]) => [
        type,
        {
          count: data.count,
          size: data.size,
          sizeFormatted: formatBytes(data.size),
        },
      ]),
    ),
    ...(args.format === "tree" || args.format === "json"
      ? {
          files: files.map((f) => ({
            ...f,
            sizeFormatted: formatBytes(f.size),
          })),
        }
      : {
          largestFiles: files
            .sort((a, b) => b.size - a.size)
            .slice(0, 10)
            .map((f) => {
              const twin = duplicateOf(duplicates, f.path);

              return {
                path: f.path,
                size: f.size,
                sizeFormatted: formatBytes(f.size),
                ...(twin ? { duplicateOf: twin } : {}),
              };
            }),
        }),
    duplicateFiles: duplicates,
    storeReadiness: development
      ? null
      : {
          hasManifest: fs.existsSync(manifestPath),
          hasIcons: files.some((f) => f.type === "image" && f.path.includes("icon")),
          has128Icon: (() => {
            const icon = (manifest.icons as Record<string, unknown> | undefined)?.["128"];

            return typeof icon === "string" && fs.existsSync(path.join(distPath, icon.replace(/^\.?\//, "")));
          })(),
          noSourceMaps: !files.some((f) => f.type === "sourcemap"),
          noPromoAssets: !files.some((f) => PROMO_RE.test(f.path)),
          under10MB: totalSize - archiveSize < 10 * 1024 * 1024,
        },
    storeReadinessNotes: {
      under10MB: "this server's own 10 MB sanity threshold, not a store limit (the stores publish their own, larger caps)",
      hasIcons: "a file whose name contains 'icon' under the image types this server recognizes",
    },
  };

  return envelope({
    ok: true,
    command: COMMAND,
    status: "analyzed",
    value: result,
    ...(devSentence ? { hint: devSentence } : {}),
    warnings: [
      stated?.note,
      ...(risks ? reviewRiskWarnings(risks) : []),
      risks ? storeMdLine(path.dirname(storeMdPath(args.projectPath)), risks, browser) : null,
      risks ? storeMdRepositoryNote(args.projectPath) : null,
      review ? wasmGrantLine(review) : null,
      ...(review ? reviewCoverageNotes(review) : []),
      ...sizeWarnings,
      ...duplicates.map(duplicateAssetSentence),
      note,
      archiveNote,
      storeZip?.olderThanDist
        ? `${storeZip.path} (${storeZip.sizeFormatted}, written ${storeZip.writtenAt}) is older than ${distPath}, so it may not hold this build. Run extension_build with browser: "${browser}" and zip: true before you upload it.`
        : undefined,
      unreadable.length
        ? `${unreadable.length} entr${unreadable.length === 1 ? "y" : "ies"} could not be read and count as 0 bytes: ${unreadable.join(", ")}.`
        : undefined,
    ],
  });
}
