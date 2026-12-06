// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { CHROMIUM_FAMILY, GECKO_FAMILY, WEBKIT_FAMILY, engineBrowserName } from "./browser-family";
import { engineProjectRoot } from "./session-paths";

type Manifest = Record<string, unknown>;

const ACTION_KEYS = ["action", "browser_action", "page_action"] as const;
const SIDEBAR_KEYS = ["side_panel", "sidebar_action"] as const;
const ENGINE_SESSION_DIR = "extension-js";
const KNOWN_DIST_BROWSERS: ReadonlySet<string> = new Set(
  [...CHROMIUM_FAMILY, ...GECKO_FAMILY, ...WEBKIT_FAMILY].map(engineBrowserName),
);

export interface ResolvedManifestKeys {
  background: unknown;
  actionKey: string | null;
  sidebarKey: string | null;
  permissions: unknown;
  host_permissions: unknown;
  chrome_url_overrides: unknown;
  browser_specific_settings: unknown;
}

export interface ManifestByBrowser {
  browsers: string[];
  otherFolders: string[];
  resolved: Record<string, ResolvedManifestKeys>;
  differences: string[];
  emitted: Record<string, Manifest>;
  builtAt: Record<string, string>;
  sourceChangedAt: string | null;
  stale?: Record<string, string>;
  sourceDivergence?: Record<string, string[]>;
}

const SOURCE_SKIP_DIRS: ReadonlySet<string> = new Set(["dist", "node_modules", "store", "screenshots"]);
const SHIPPED_DIRS = ["src", "public", "_locales"] as const;
const NOT_SHIPPED_FILES = /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|license(?:\.\w+)?|.*\.md)$/i;
const SOURCE_WALK_LIMIT = 5000;
const BUILD_SLACK_MS = 1000;
const OLDER_THAN_OTHERS_MS = 10 * 60 * 1000;

function mtimeOf(file: string): number | null {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/* @invariant STALENESS READS THE INPUTS THAT SHIP, NEVER THE PACKAGE FILES
 * (MCP ledger 1590). On 2026-12-06 adding a dev dependency marked every
 * build folder stale, though package.json and the lockfile never reach the
 * package. With a src folder the walk reads src, public and _locales (and a
 * manifest.json at the root); without one it reads the root but skips
 * package.json, lockfiles, licenses, Markdown and the store and screenshots
 * folders.
 */
function newestSourceChange(root: string): number | null {
  let newest: number | null = null;
  let seen = 0;
  const hasSrc = isDirectory(path.join(root, "src"));
  const stack = hasSrc ? SHIPPED_DIRS.map((dir) => path.join(root, dir)).filter(isDirectory) : [root];
  const note = (file: string): void => {
    const at = mtimeOf(file);
    if (at !== null && (newest === null || at > newest)) newest = at;
  };

  if (hasSrc) note(path.join(root, "manifest.json"));

  while (stack.length && seen < SOURCE_WALK_LIMIT) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;

      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!(dir === root && SOURCE_SKIP_DIRS.has(entry.name))) stack.push(full);

        continue;
      }

      if (!entry.isFile() || NOT_SHIPPED_FILES.test(entry.name)) continue;

      seen += 1;
      note(full);
    }
  }

  return newest;
}

function minutesBetween(later: number, earlier: number): number {
  return Math.max(1, Math.round((later - earlier) / 60000));
}

/* @invariant A BUILD FOLDER OLDER THAN THE SOURCE IS NEVER READ AS A BROWSER
 * DIFFERENCE (ledger 1558). On 2026-12-05 dist/chrome was built minutes
 * after storage was added to src/manifest.json while dist/edge and
 * dist/firefox dated from hours before, and differences listed permissions
 * as if Edge and Firefox shipped without storage. Every built browser
 * carries its folder's build time in builtAt; one built before the source
 * last changed is named in stale with the one call that rebuilds it and is
 * left out of differences while a current folder exists; one far older than
 * the newest folder is dated against it too.
 */
function staleness(
  builtAt: Record<string, number>,
  sourceAt: number | null,
): { stale: Record<string, string>; outdated: Set<string> } {
  const stale: Record<string, string> = {};
  const outdated = new Set<string>();
  const times = Object.values(builtAt);
  const newest = times.length ? Math.max(...times) : 0;
  const newestBrowser = Object.keys(builtAt).find((browser) => builtAt[browser] === newest);
  const iso = (at: number): string => new Date(at).toISOString();

  for (const [browser, at] of Object.entries(builtAt)) {
    const rebuild = `extension_build with browser: "${browser}" rebuilds it.`;

    if (sourceAt !== null && sourceAt > at + BUILD_SLACK_MS) {
      outdated.add(browser);
      stale[browser] = `dist/${browser} was built at ${iso(at)}, before the source last changed at ${iso(sourceAt)}, so it does not show the current source and is not counted in differences; ${rebuild}`;
    } else if (newestBrowser && newest - at > OLDER_THAN_OTHERS_MS) {
      stale[browser] = `dist/${browser} was built at ${iso(at)}, ${minutesBetween(newest, at)} min before dist/${newestBrowser}; the source has not changed since, so it still matches it. ${rebuild}`;
    }
  }

  return { stale, outdated };
}

function readManifest(file: string): Manifest | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));

    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Manifest) : null;
  } catch {
    return null;
  }
}

export function sourceManifest(projectPath: string): Manifest | null {
  return (
    readManifest(path.resolve(projectPath, "src", "manifest.json")) ??
    readManifest(path.resolve(projectPath, "manifest.json"))
  );
}

function builtManifest(projectPath: string, browser: string): Manifest | null {
  return readManifest(path.join(engineProjectRoot(projectPath), "dist", engineBrowserName(browser), "manifest.json"));
}

function divergenceBetween(source: Manifest, built: Manifest): string[] {
  const notes: string[] = [];
  const listOf = (m: Manifest, key: string): string[] =>
    Array.isArray(m[key]) ? (m[key] as unknown[]).filter((x): x is string => typeof x === "string") : [];

  for (const key of ["permissions", "host_permissions", "optional_permissions"]) {
    const lost = listOf(source, key).filter((p) => !listOf(built, key).includes(p));

    if (lost.length) {
      notes.push(
        `The built manifest drops ${key}: ${lost.join(", ")}. The production build has narrower access than the source you tested in dev.`,
      );
    }
  }

  const sourceWar = source.web_accessible_resources;

  if (Array.isArray(sourceWar) && sourceWar.length && !Array.isArray(built.web_accessible_resources)) {
    notes.push(
      "The built manifest has no web_accessible_resources although the source declares them. Anything injected into a page (scripting.insertCSS targets, injected scripts, images) will be blocked at runtime.",
    );
  }

  return notes;
}

export function manifestDivergence(projectPath: string, browser: string): string[] {
  const built = builtManifest(projectPath, browser);
  const source = sourceManifest(projectPath);

  return built && source ? divergenceBetween(source, built) : [];
}

function firstPresent(manifest: Manifest, keys: readonly string[]): string | null {
  return keys.find((key) => manifest[key] !== undefined) ?? null;
}

export function resolvedManifestKeys(manifest: Manifest): ResolvedManifestKeys {
  return {
    background: manifest.background ?? null,
    actionKey: firstPresent(manifest, ACTION_KEYS),
    sidebarKey: firstPresent(manifest, SIDEBAR_KEYS),
    permissions: manifest.permissions ?? null,
    host_permissions: manifest.host_permissions ?? null,
    chrome_url_overrides: manifest.chrome_url_overrides ?? null,
    browser_specific_settings: manifest.browser_specific_settings ?? null,
  };
}

/* @invariant A DIST FOLDER IS A BROWSER ONLY WHEN THE ENGINE COULD HAVE
 * WRITTEN IT. The engine builds into dist/<browser> for the browser names in
 * browser-family.ts (firefox-based is written as gecko-based), so only those
 * names are read as browsers and carry an emitted manifest here; every other
 * folder under dist, a hand copy such as chrome-test-host or a test fixture
 * with its own manifest.json, is listed by name under otherFolders and its
 * manifest is never read, and the engine's own dist/extension-js session
 * folder is neither. On 2026-10-23 chrome-dev-assets, chrome-test-host,
 * chrome-license and firefox-test-host were answered as browsers. */
function distFolders(projectPath: string): { browsers: string[]; otherFolders: string[] } {
  const dist = path.join(engineProjectRoot(projectPath), "dist");

  try {
    const folders = fs
      .readdirSync(dist, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== ENGINE_SESSION_DIR)
      .map((entry) => entry.name)
      .sort();

    return {
      browsers: folders.filter(
        (name) => KNOWN_DIST_BROWSERS.has(name) && readManifest(path.join(dist, name, "manifest.json")),
      ),
      otherFolders: folders.filter((name) => !KNOWN_DIST_BROWSERS.has(name)),
    };
  } catch {
    return { browsers: [], otherFolders: [] };
  }
}

export function manifestByBrowser(projectPath: string): ManifestByBrowser {
  const source = sourceManifest(projectPath);
  const emitted: Record<string, Manifest> = {};
  const resolved: Record<string, ResolvedManifestKeys> = {};
  const sourceDivergence: Record<string, string[]> = {};
  const builtMs: Record<string, number> = {};

  const folders = distFolders(projectPath);

  for (const browser of folders.browsers) {
    const manifest = builtManifest(projectPath, browser);
    if (!manifest) continue;

    emitted[browser] = manifest;
    const at = mtimeOf(path.join(engineProjectRoot(projectPath), "dist", engineBrowserName(browser), "manifest.json"));
    if (at !== null) builtMs[browser] = at;

    resolved[browser] = resolvedManifestKeys(manifest);

    const notes = source ? divergenceBetween(source, manifest) : [];
    if (notes.length) sourceDivergence[browser] = notes;
  }

  const browsers = Object.keys(emitted);
  const sourceAt = newestSourceChange(engineProjectRoot(projectPath));
  const { stale, outdated } = staleness(builtMs, sourceAt);
  const current = browsers.filter((browser) => !outdated.has(browser));
  const compared = current.length ? current : browsers;
  const keys = Object.keys(resolvedManifestKeys({})) as Array<keyof ResolvedManifestKeys>;
  const differences = keys.filter(
    (key) => new Set(compared.map((browser) => JSON.stringify(resolved[browser]?.[key]))).size > 1,
  );

  return {
    browsers,
    otherFolders: folders.otherFolders,
    resolved,
    differences,
    emitted,
    builtAt: Object.fromEntries(Object.entries(builtMs).map(([browser, at]) => [browser, new Date(at).toISOString()])),
    sourceChangedAt: sourceAt === null ? null : new Date(sourceAt).toISOString(),
    ...(Object.keys(stale).length ? { stale } : {}),
    ...(Object.keys(sourceDivergence).length ? { sourceDivergence } : {}),
  };
}
