// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import * as build from "./build";
import { navigateToUrl } from "./open";
import { engineBrowserName } from "../lib/browser-family";
import { realPathInside } from "../lib/manifest-path";
import { uploadPreview } from "../lib/preview-upload";
import { liveProjectSessions } from "../lib/session-browser";
import { productionBuildDir } from "../lib/project-manifest";
import { engineProjectRoot } from "../lib/session-paths";
import { startLocalBuildServer, type LocalBuildServer } from "../lib/local-build-server";
import { readSharedPreviews, recordSharedPreview } from "../lib/share-record";
import { treeSha256 } from "../lib/tools-extension";

import type { PreviewWebLocal, SameSharedBuild } from "./preview-web";

const PREVIEW_APP_LOCATIONS = [
  ["apps", "web", "preview.extension.dev"],
  ["apps", "preview.extension.dev"],
  ["preview.extension.dev"],
];

function previewDevCheckout(startPaths: string[], label: string): string | null {
  const seen = new Set<string>();

  for (const start of startPaths) {
    let dir: string;

    try {
      dir = path.resolve(start);
    } catch {
      continue;
    }

    for (let depth = 0; depth < 8; depth++) {
      if (seen.has(dir)) break;

      seen.add(dir);

      for (const location of PREVIEW_APP_LOCATIONS) {
        const manifest = path.join(dir, ...location, "package.json");

        try {
          const parsed = JSON.parse(fs.readFileSync(manifest, "utf8")) as {
            name?: string;
          };
          if (parsed.name === label) return dir;
        } catch {
        }
      }

      const parent = path.dirname(dir);
      if (parent === dir) break;

      dir = parent;
    }
  }

  return null;
}

function reservedNamePaths(dir: string, prefix: string): string[] {
  let entries: fs.Dirent[];

  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries.flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const descend = entry.isDirectory() && (prefix !== "" || entry.name.startsWith("_"));

    return descend ? reservedNamePaths(path.join(dir, entry.name), relative) : [relative];
  });
}

let liveLocalBuild: LocalBuildServer | null = null;

async function serveLocalBuild(distDir: string, name: string) {
  if (liveLocalBuild) {
    const previous = liveLocalBuild;
    liveLocalBuild = null;
    await previous.close();
  }

  const started = await startLocalBuildServer({ distDir, name });

  if (started.ok) {
    liveLocalBuild = started.server;
    void started.server.closed.then(() => {
      if (liveLocalBuild === started.server) liveLocalBuild = null;
    });
  }

  return started;
}

function treeOf(dir: string): string | null {
  try {
    return fs.statSync(dir).isDirectory() ? treeSha256(dir) : null;
  } catch {
    return null;
  }
}

function sameSharedBuild(projectPath: string, distDir: string, browser: string): SameSharedBuild | null {
  const now = Date.now();
  const earlier = readSharedPreviews(projectPath)
    .entries.filter((entry) => entry.browser && entry.browser !== browser && entry.distDir && path.resolve(entry.distDir) !== path.resolve(distDir))
    .filter((entry) => !entry.expiresAt || !(Date.parse(entry.expiresAt) <= now))
    .reverse();
  if (!earlier.length) return null;

  const tree = treeOf(distDir);
  if (!tree) return null;

  const match = earlier.find((entry) => treeOf(entry.distDir as string) === tree);

  return match ? { browser: match.browser as string, previewUrl: match.previewUrl, sharedAt: match.sharedAt } : null;
}

export const PREVIEW_WEB_LOCAL: PreviewWebLocal = {
  build: (projectPath, browser) => build.handler({ projectPath, browser }),
  distDirOf: (args, browser) =>
    args.distPath
      ? path.resolve(args.distPath)
      : productionBuildDir(args.projectPath, browser) ?? path.join(engineProjectRoot(args.projectPath), "dist", engineBrowserName(browser)),
  distOutsideProject: (args) =>
    Boolean(args.distPath) &&
    fs.existsSync(path.resolve(args.distPath as string)) &&
    [args.projectPath, engineProjectRoot(args.projectPath)].every((root) => realPathInside(root, args.distPath as string) === null),
  manifestExists: (manifestPath) => fs.existsSync(manifestPath),
  readManifest: (manifestPath) => JSON.parse(fs.readFileSync(manifestPath, "utf8")),
  distPaths: (distDir) => reservedNamePaths(distDir, ""),
  devCheckout: (projectPath, label) => previewDevCheckout([projectPath], label),
  navigate: (projectPath, browser, url) => navigateToUrl(projectPath, browser, url),
  liveSessions: (projectPath) => liveProjectSessions(projectPath).map((session) => session.browser),
  serveLocal: serveLocalBuild,
  uploadPreview,
  recordSharedPreview,
  sameSharedBuild,
};
