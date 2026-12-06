// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/* @invariant THE PINNED ENGINE ALREADY IN THE NPX CACHE STARTS WITHOUT ASKING
 * THE REGISTRY. `npx extension@<pin>` revalidates the package against the
 * registry before it runs what it already holds: in a session VM with no
 * registry egress it sat about 70 s on timeouts and then ran the cached
 * engine anyway (ledger 1326). The cache folder npx writes for a spec is
 * named by the first 16 hex characters of the spec's sha512, so the folder
 * for exactly `extension@<pin>` is read, and its engine runs directly when
 * the folder was made for that spec alone, its install finished, and the
 * installed package is that exact version. A pin that is not an exact
 * version, a missing folder or any mismatch goes to npx as before, so the
 * pin is never loosened and a stale cache is never trusted.
 */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function npmCacheDir(): string {
  const configured = String(process.env.npm_config_cache || process.env.NPM_CONFIG_CACHE || "").trim();
  if (configured) return configured;

  return process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "npm-cache")
    : path.join(os.homedir(), ".npm");
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));

    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function cachedPinnedEngineBin(version: string): string | null {
  if (!EXACT_VERSION.test(version)) return null;

  const spec = `extension@${version}`;
  const folder = path.join(npmCacheDir(), "_npx", createHash("sha512").update(spec).digest("hex").slice(0, 16));
  const manifest = readJson(path.join(folder, "package.json"));
  const packages = (manifest?._npx as { packages?: unknown } | undefined)?.packages;
  if (!Array.isArray(packages) || packages.length !== 1 || packages[0] !== spec) return null;

  const modules = path.join(folder, "node_modules");
  if (!fs.existsSync(path.join(modules, ".package-lock.json"))) return null;

  const engineDir = path.join(modules, "extension");
  const engine = readJson(path.join(engineDir, "package.json"));
  if (!engine || engine.name !== "extension" || engine.version !== version) return null;

  return engineEntry(engineDir);
}

export function engineEntry(engineDir: string): string | null {
  const bins = readJson(path.join(engineDir, "package.json"))?.bin;
  const relative = typeof bins === "string" ? bins : (bins as Record<string, unknown> | undefined)?.extension;
  if (typeof relative !== "string") return null;

  const bin = path.resolve(engineDir, relative);

  return fs.existsSync(bin) ? bin : null;
}

export function bundledNpxCli(): string | null {
  const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js");

  return fs.existsSync(cli) ? cli : null;
}
