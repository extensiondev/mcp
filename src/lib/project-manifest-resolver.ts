// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { dropTrailing } from "./linear-text";

const MANIFEST = "manifest.json";
const PNPM_WORKSPACE = "pnpm-workspace.yaml";
const PACKAGE_JSON = "package.json";
const SKIPPED_MEMBERS = new Set(["node_modules"]);

export type ManifestFoundVia = "src" | "root" | "workspace-member" | "subfolder";

export interface ManifestFound {
  ok: true;
  manifestPath: string;
  extensionRoot: string;
  workspaceRoot: string | null;
  via: ManifestFoundVia;
}

export interface ManifestInSeveralMembers {
  ok: false;
  reason: "several-members";
  workspaceRoot: string;
  candidates: string[];
  message: string;
}

export interface ManifestMissing {
  ok: false;
  reason: "none";
  workspaceRoot: string | null;
}

export type ManifestResolution = ManifestFound | ManifestInSeveralMembers | ManifestMissing;

export interface GeneratedManifest {
  framework: string;
  evidence: string;
  output: string;
}

const GENERATING_FRAMEWORKS = [
  { framework: "WXT", config: /^wxt\.config\.[cm]?[jt]s$/, dependency: "wxt", output: ".output/chrome-mv3" },
  { framework: "Plasmo", config: /^plasmo\.config\.[cm]?[jt]s$/, dependency: "plasmo", output: "build/chrome-mv3-prod" },
  { framework: "CRXJS", config: null, dependency: "@crxjs/vite-plugin", output: "dist" },
];

export interface ResolveOptions {
  rootFirst?: boolean;
  noSubfolders?: boolean;
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function posix(file: string): string {
  return file.split(path.sep).join("/");
}

function ownManifest(dir: string, rootFirst: boolean): { file: string; via: "src" | "root" } | null {
  const src = { file: path.join(dir, "src", MANIFEST), via: "src" as const };
  const root = { file: path.join(dir, MANIFEST), via: "root" as const };

  return (rootFirst ? [root, src] : [src, root]).find((candidate) => isFile(candidate.file)) ?? null;
}

function unquoted(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, "").trim();
}

function pnpmPackages(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^packages\s*:/.test(line));
  if (start === -1) return [];

  const inline = /^packages\s*:\s*\[(.*)\]\s*(#.*)?$/.exec(lines[start] ?? "");
  if (inline) return (inline[1] ?? "").split(",").map(unquoted).filter(Boolean);

  const globs: string[] = [];

  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const item = /^\s+-\s*(.+?)\s*(#.*)?$/.exec(line);
    if (!item) break;

    globs.push(unquoted(item[1] ?? ""));
  }

  return globs.filter(Boolean);
}

function packageWorkspaces(file: string): string[] | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { workspaces?: unknown };
    const declared = parsed?.workspaces;
    const list = Array.isArray(declared) ? declared : declared && typeof declared === "object" ? (declared as { packages?: unknown }).packages : null;

    return Array.isArray(list) ? list.filter((glob): glob is string => typeof glob === "string" && glob.trim() !== "") : null;
  } catch {
    return null;
  }
}

export function workspaceGlobs(dir: string): string[] | null {
  const pnpm = path.join(dir, PNPM_WORKSPACE);

  if (isFile(pnpm)) {
    try {
      return pnpmPackages(fs.readFileSync(pnpm, "utf8"));
    } catch {
      return [];
    }
  }

  return packageWorkspaces(path.join(dir, PACKAGE_JSON));
}

function segmentPattern(segment: string): RegExp {
  const escaped = segment.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^/]*").replace(/\?/g, "[^/]");

  return new RegExp(`^${escaped}$`);
}

function membersOf(root: string, globs: string[]): string[] {
  const members = new Set<string>();
  const excluded = new Set<string>();

  for (const raw of globs) {
    const negated = raw.startsWith("!");
    const glob = dropTrailing(posix(raw.replace(/^!/, "").trim()).replace(/^\.\//, ""), "/");
    if (!glob || glob.split("/").includes("..")) continue;

    const segments = glob.split("/");
    const wild = segments.findIndex((segment) => /[*?]/.test(segment));
    const found: string[] = [];

    if (wild === -1) {
      found.push(path.join(root, ...segments));
    } else {
      const rest = segments.slice(wild + 1).filter((segment) => segment !== "**");
      if (rest.some((segment) => /[*?]/.test(segment))) continue;

      const parent = path.join(root, ...segments.slice(0, wild));
      const pattern = segmentPattern(segments[wild] ?? "");
      let names: string[] = [];

      try {
        names = fs.readdirSync(parent);
      } catch {
        continue;
      }

      for (const name of names) {
        if (SKIPPED_MEMBERS.has(name) || name.startsWith(".") || !pattern.test(name)) continue;

        found.push(path.join(parent, name, ...rest));
      }
    }

    for (const dir of found) {
      if (negated) excluded.add(dir);
      else if (isDirectory(dir)) members.add(dir);
    }
  }

  return [...members].filter((dir) => !excluded.has(dir)).sort();
}

function stopsTheWalk(dir: string, home: string | null): boolean {
  return dir === home || fs.existsSync(path.join(dir, ".git"));
}

export function enclosingWorkspaceRoot(projectPath: string): string | null {
  const start = path.resolve(projectPath);
  const home = (() => {
    try {
      return path.resolve(os.homedir());
    } catch {
      return null;
    }
  })();

  for (let dir = start; ; dir = path.dirname(dir)) {
    const globs = workspaceGlobs(dir);
    if (globs) return dir === start || membersOf(dir, globs).includes(start) ? dir : null;

    if (stopsTheWalk(dir, home) || path.dirname(dir) === dir) return null;
  }
}

const SCAN_SKIPS = ["node_modules", "dist", "public", "extensions"];
const BUILD_OUTPUT = ["build", "out", "coverage"];
const BUILT_IN_COMPANIONS = ["extension-js-devtools", "extension-js-theme"];
const SCANNED_FOLDERS_MAX = 4_000;
const CANDIDATES_MAX = 10;

function manifestsBelow(root: string, maxDepth: number, skip: readonly string[]): string[] {
  const found: string[] = [];
  let scanned = 0;

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || found.length >= CANDIDATES_MAX || (scanned += 1) > SCANNED_FOLDERS_MAX) return;

    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isFile() && entry.name === MANIFEST) found.push(path.join(dir, entry.name));
      else if (entry.isDirectory() && !entry.name.startsWith(".") && !skip.includes(entry.name)) walk(path.join(dir, entry.name), depth + 1);
    }
  };

  walk(root, 0);

  return scanned > SCANNED_FOLDERS_MAX ? [] : found;
}

function insidePackage(start: string): boolean {
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (["package.json", "deno.json", "deno.jsonc"].some((name) => isFile(path.join(dir, name)))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/* @invariant A MANIFEST IN A SUBFOLDER IS FOUND AS THE ENGINE FINDS IT
 * (ledger 2124). Extension.js builds a project whose one manifest sits below
 * the root, to a depth of three folders with a package.json and five
 * without, and refuses several by name; this server called the same project
 * empty. The folders skipped are the engine's. A home folder, a filesystem
 * root and a framework that writes its own manifest are never searched, and
 * a folder nobody named (the client's directory) is asked with noSubfolders.
 */
function manifestInSubfolder(projectPath: string): string[] {
  const root = path.resolve(projectPath);
  if (path.dirname(root) === root || root === path.resolve(os.homedir()) || generatedManifestOf(root)) return [];

  const packaged = insidePackage(root);
  const depth = packaged ? 3 : 5;
  const sources = manifestsBelow(root, depth, [...SCAN_SKIPS, ...BUILD_OUTPUT]);
  if (sources.length) return sources;

  const companions = manifestsBelow(path.join(root, "extensions"), 2, [...SCAN_SKIPS, ...BUILD_OUTPUT]);
  if (companions.length === 1 && !path.dirname(companions[0]!).split(path.sep).some((part) => BUILT_IN_COMPANIONS.includes(part))) return companions;

  return packaged ? [] : manifestsBelow(root, depth, SCAN_SKIPS).slice(0, 1);
}

function resolveBelow(projectPath: string, workspaceRoot: string | null): ManifestResolution {
  const root = path.resolve(projectPath);
  const found = manifestInSubfolder(projectPath);
  const [only] = found;
  if (!only) return { ok: false, reason: "none", workspaceRoot };

  if (found.length === 1) {
    const relative = path.relative(root, only);
    const holder = path.dirname(relative);

    return {
      ok: true,
      manifestPath: path.join(projectPath, relative),
      extensionRoot: path.join(projectPath, path.basename(holder) === "src" ? path.dirname(holder) : holder),
      workspaceRoot,
      via: "subfolder",
    };
  }

  const candidates = found.map((file) => posix(path.relative(root, path.dirname(file))));

  return {
    ok: false,
    reason: "several-members",
    workspaceRoot: root,
    candidates,
    message: `${root} has no manifest.json of its own, and ${candidates.length} folders below it hold one (${candidates.join(", ")}), so which extension is meant is not clear. Pass projectPath as that folder, for example ${path.join(root, candidates[0] ?? "")}.`,
  };
}

export function resolveProjectManifest(projectPath: string, options: ResolveOptions = {}): ManifestResolution {
  const rootFirst = options.rootFirst === true;
  const own = ownManifest(projectPath, rootFirst);

  if (own) {
    return { ok: true, manifestPath: own.file, extensionRoot: path.join(projectPath), workspaceRoot: enclosingWorkspaceRoot(projectPath), via: own.via };
  }

  const globs = workspaceGlobs(path.resolve(projectPath));
  const below = (workspaceRoot: string | null): ManifestResolution => (options.noSubfolders ? { ok: false, reason: "none", workspaceRoot } : resolveBelow(projectPath, workspaceRoot));
  if (!globs) return below(null);

  const workspaceRoot = path.resolve(projectPath);
  const holding = membersOf(workspaceRoot, globs).flatMap((member) => {
    const found = ownManifest(member, rootFirst);

    return found ? [{ member, file: found.file }] : [];
  });

  const [only] = holding;

  if (only && holding.length === 1) {
    const relative = path.relative(workspaceRoot, only.member);

    return {
      ok: true,
      manifestPath: path.join(projectPath, path.relative(workspaceRoot, only.file)),
      extensionRoot: path.join(projectPath, relative),
      workspaceRoot,
      via: "workspace-member",
    };
  }

  if (holding.length > 1) {
    const candidates = holding.map(({ member }) => posix(path.relative(workspaceRoot, member)));

    return {
      ok: false,
      reason: "several-members",
      workspaceRoot,
      candidates,
      message: `${workspaceRoot} is a workspace root with no manifest.json of its own, and ${candidates.length} of its members hold one (${candidates.join(", ")}), so which extension is meant is not clear. Pass projectPath as that member's folder, for example ${path.join(workspaceRoot, candidates[0] ?? "")}.`,
    };
  }

  return below(workspaceRoot);
}

export function sourceManifestFiles(projectPath: string): string[] {
  const resolved = resolveProjectManifest(projectPath);
  const dir = resolved.ok ? resolved.extensionRoot : projectPath;

  return [path.join(dir, "src", MANIFEST), path.join(dir, MANIFEST)];
}

export function sourceManifestLabel(projectPath: string, file: string): string {
  return posix(path.relative(projectPath, file));
}

export function manifestRefusal(projectPath: string): string | null {
  const resolved = resolveProjectManifest(projectPath);

  return !resolved.ok && resolved.reason === "several-members" ? resolved.message : null;
}

function packageJsonOf(dir: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(dir, PACKAGE_JSON), "utf8"));

    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function generatedManifestOf(dir: string): GeneratedManifest | null {
  let names: string[];

  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }

  for (const known of GENERATING_FRAMEWORKS) {
    const config = names.find((name) => known.config?.test(name));
    if (config) return { framework: known.framework, evidence: config, output: known.output };
  }

  const pkg = packageJsonOf(dir);
  if (!pkg) return null;

  const deps = { ...(pkg.devDependencies as object), ...(pkg.dependencies as object) } as Record<string, unknown>;
  const known = GENERATING_FRAMEWORKS.find((entry) => deps[entry.dependency]);
  if (known) return { framework: known.framework, evidence: `package.json's ${known.dependency} dependency`, output: known.output };

  const plasmo = GENERATING_FRAMEWORKS[1]!;

  return pkg.manifest && typeof pkg.manifest === "object" ? { framework: plasmo.framework, evidence: "package.json's manifest field", output: plasmo.output } : null;
}

export function generatedManifestWords(root: string, generated: GeneratedManifest): string {
  return `${root} is a ${generated.framework} project (${generated.evidence}) whose build writes its manifest.json, by default into ${path.join(root, generated.output)}`;
}
