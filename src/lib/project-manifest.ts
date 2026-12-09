// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { engineManifestView } from "./engine-manifest-view";
import { engineBrowserName } from "./browser-family";
import { sourceManifestFiles } from "./project-manifest-resolver";
import { buildSummaryPath, engineProjectRoot } from "./session-paths";
import { readReadyContract } from "./stop-ended";

function devSessionManifest(projectPath: string, browser: string): string | null {
  const contract = readReadyContract(projectPath, browser);

  return contract?.command === "dev" && contract.status !== "stopped" && typeof contract.distPath === "string" && contract.distPath
    ? path.join(contract.distPath, "manifest.json")
    : null;
}

function sourceManifests(projectPath: string): string[] {
  return sourceManifestFiles(projectPath);
}

export function manifestCandidates(
  projectPath: string,
  browser: string,
): string[] {
  const root = engineProjectRoot(projectPath);
  const loaded = devSessionManifest(projectPath, browser);
  browser = engineBrowserName(browser);
  const built = [
    ...(loaded ? [loaded] : []),
    path.join(root, "dist", browser, "manifest.json"),
    path.join(root, "dist", "manifest.json"),
  ];

  return [...new Set([...built, ...sourceManifests(projectPath)])];
}

export function isSourceManifest(file: string, projectPath: string): boolean {
  return sourceManifests(projectPath).includes(file);
}

export interface ReadManifest {
  file: string;
  manifest: Record<string, unknown>;
}

export function readBuiltManifest(
  projectPath: string,
  browser: string,
): ReadManifest | null {
  for (const file of manifestCandidates(projectPath, browser)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"));

      if (manifest && typeof manifest === "object") {
        const folded = isSourceManifest(file, projectPath)
          ? (engineManifestView(manifest, browser) as Record<string, unknown>)
          : (manifest as Record<string, unknown>);

        return { file, manifest: folded };
      }
    } catch {
      continue;
    }
  }

  return null;
}

function jsonRow(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));

    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function mtimeOf(file: string): number | null {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function realDir(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

function devDistOf(projectPath: string, browser: string): { dir: string; live: boolean } | null {
  const contract = readReadyContract(projectPath, browser);
  if (contract?.command !== "dev") return null;

  const dir = typeof contract.distPath === "string" && contract.distPath ? contract.distPath : path.join(engineProjectRoot(projectPath), "dist", engineBrowserName(browser));

  return { dir: realDir(dir), live: contract.status !== "stopped" };
}

/* @invariant A STORE READS THE PRODUCTION BUILD OR THE SOURCE, NEVER A DEV
 * BUILD. The engine's build-summary.json names the folder its last build for
 * a browser wrote (output_path, dist/<browser> or build/<browser> beside a
 * live session) and its buildType. That folder is the store's manifest only
 * while it is a production build no dev session serves or wrote over since,
 * and is not older than the source manifest; otherwise the source manifest,
 * resolved for the browser, is what a build would ship. A dev build adds
 * permissions and reload pieces a store never receives (ledger 1910). Session
 * tools keep readBuiltManifest, which reads what the browser runs. */
export function productionBuildDir(projectPath: string, browser: string): string | null {
  const root = engineProjectRoot(projectPath);
  const summaryFile = buildSummaryPath(projectPath, engineBrowserName(browser));
  const summaryAt = mtimeOf(summaryFile);
  const summary = jsonRow(summaryFile);

  if (summaryAt === null || !summary || summary.buildType === "development" || typeof summary.output_path !== "string" || !summary.output_path) return null;

  const dir = path.resolve(root, summary.output_path);
  const builtAt = mtimeOf(path.join(dir, "manifest.json"));
  const dev = devDistOf(projectPath, browser);
  const sourceAt = Math.max(0, ...sourceManifests(projectPath).map((file) => mtimeOf(file) ?? 0));

  if (builtAt === null || builtAt > summaryAt + 1000 || builtAt < sourceAt) return null;

  return dev?.live && dev.dir === realDir(dir) ? null : dir;
}

export interface StoreManifestRead extends ReadManifest {
  from: string;
  unread?: string;
}

export function storeManifestRead(projectPath: string, browser: string): StoreManifestRead | null {
  const root = engineProjectRoot(projectPath);
  const label = (file: string) => path.relative(root, file).split(path.sep).join("/");
  const built = productionBuildDir(projectPath, browser);

  if (built) {
    const file = path.join(built, "manifest.json");
    const manifest = jsonRow(file);
    if (manifest) return { file, manifest, from: `the built ${label(file)}` };
  }

  const dist = path.join(root, "dist", engineBrowserName(browser));
  const dev = devDistOf(projectPath, browser)?.dir === realDir(dist);
  const unread = fs.existsSync(path.join(dist, "manifest.json"))
    ? `${label(dist)} ${dev ? "is a dev build, whose added permissions are not counted" : "is not a production build newer than the source, so it was not read"}; extension_build {browser: "${browser}"} gives the exact list`
    : undefined;

  for (const file of sourceManifests(projectPath)) {
    const manifest = jsonRow(file);
    if (manifest) return { file, manifest: engineManifestView(manifest, browser), from: `the source ${label(file)}`, ...(unread ? { unread } : {}) };
  }

  return null;
}

export type BackgroundKind ="service_worker" | "scripts" | "page" | "none";

export interface DeclaredBackground {
  kind: BackgroundKind;
  ref?: string;
}

export function declaredBackground(
  manifest: Record<string, unknown>,
): DeclaredBackground {
  const background = manifest.background;
  if (!background || typeof background !== "object") return { kind: "none" };

  const block = background as Record<string, unknown>;

  if (typeof block.service_worker === "string" && block.service_worker) {
    return { kind: "service_worker", ref: block.service_worker };
  }

  if (Array.isArray(block.scripts) && block.scripts.length > 0) {
    return { kind: "scripts", ref: block.scripts.map(String).join(", ") };
  }

  if (typeof block.page === "string" && block.page) {
    return { kind: "page", ref: block.page };
  }

  return { kind: "none" };
}

export interface DeclaredContentScript {
  index: number;
  matches: string[];
  js: string[];
}

export function declaredContentScripts(
  manifest: Record<string, unknown>,
): DeclaredContentScript[] {
  const raw = manifest.content_scripts;
  if (!Array.isArray(raw)) return [];

  const out: DeclaredContentScript[] = [];
  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== "object") return;

    const block = entry as Record<string, unknown>;
    out.push({
      index,
      matches: Array.isArray(block.matches) ? block.matches.map(String) : [],
      js: Array.isArray(block.js) ? block.js.map(String) : [],
    });
  });

  return out;
}

export type PermissionSet = { permissions: string[]; origins: string[] };

export function strings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))] : [];
}

export function declaredOptional(manifest: Record<string, unknown>): PermissionSet {
  const isPattern = (entry: string) => entry === "<all_urls>" || entry.includes("://");
  const optional = strings(manifest.optional_permissions);
  const hosts = [...strings(manifest.optional_host_permissions), ...(manifest.manifest_version === 3 ? strings(manifest.host_permissions) : [])];

  return {
    permissions: optional.filter((entry) => !isPattern(entry)),
    origins: [...new Set([...optional.filter(isPattern), ...hosts.filter(isPattern)])],
  };
}

/* @invariant The engine passes --silent-debugger-extension-api to every headed Chromium launch, and the bar it hides comes
 * only from an extension holding chrome.debugger.attach, never from this server's own debug port, so the hint names it
 * only when the manifest declares debugger; an unread manifest leaves it out (ledgers 536, 1906). */
export function declaresDebugger(projectPath: string, browser: string): boolean {
  const manifest = readBuiltManifest(projectPath, browser)?.manifest;

  return Boolean(manifest) && [...strings(manifest?.permissions), ...strings(manifest?.optional_permissions)].includes("debugger");
}
