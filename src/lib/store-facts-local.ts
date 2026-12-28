// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { productionBuildDir, readBuiltManifest, storeManifestRead } from "./project-manifest";
import { sourceManifestFiles, sourceManifestLabel } from "./project-manifest-resolver";
import { isRow, text } from "./row";
import { engineProjectRoot } from "./session-paths";
import { iconFromDist, iconFromSource } from "./store-listing-media";
import { CHROMEWEBSTORE_MD_FILENAME, STORE_MD_FILENAME } from "./store-md";
import { manifestRequestsOf, type ManifestRequests } from "./store-md-justifications";
import { detectPackageManager, firefoxBuildScript, localBuildToolchain } from "./store-md-toolchain";
import { staleSentence, type LocalIcon, type OnboardingFacts, type SafariDescriptionRead, type StoreMdRead, type ToolchainFacts } from "./submit-facts";

import type { ListingStore } from "./store-md-declarations";
import type { ManifestLocaleMessages, ManifestLocales } from "./store-md-locales";

type Row = Record<string, unknown>;

const MESSAGE_KEY = /^__MSG_(\w+)__$/;
const PREFIXES = ["", "firefox:", "gecko:"];

interface ManifestRead {
  manifest: Row;
  dir: string;
  from: string;
}

export function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export const STORE_MD_MAX_BYTES = 256 * 1024;

/* @invariant A STORE.md IS READ ONLY AS A SMALL REGULAR FILE. A folder can
 * hold anything under that name: a link, a device or a file of any size. A
 * STORE.md that is not a regular file, or is over STORE_MD_MAX_BYTES, is read
 * as if no STORE.md were there, so no read on this machine follows a link out
 * of the folder or pulls something large into an answer.
 */
export function readStoreMdText(file: string): string | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > STORE_MD_MAX_BYTES) return null;

    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export function storeMdAt(dir: string): StoreMdRead {
  const file = path.join(dir, STORE_MD_FILENAME);

  return { file, content: readStoreMdText(file) };
}

export function chromeWebStoreMdText(projectPath: string): string | null {
  const root = projectPath.trim();

  return root ? readText(path.join(root, CHROMEWEBSTORE_MD_FILENAME)) : null;
}

export function gitHead(projectPath: string): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: projectPath,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      encoding: "utf8",
    })
      .trim()
      .toLowerCase();
  } catch {
    return "";
  }
}

/* @invariant A LOCAL ICON IS SENT ONLY WHEN IT IS THE SOURCE ICON. The
 * built folder is the last production build (productionBuildDir, never a dev
 * build, ledger 1910), so its icon is compared
 * with the icon the source manifest names: equal bytes mean the dist is
 * current and is sent as dist; different bytes mean the dist is older than
 * the source and the icon is withheld with that sentence, never sent as if it
 * were current (ledger 255, three stores kept the old icon). With no dist the
 * source icon itself is sent, since a build copies it as it is; with no
 * source icon to compare against the dist is taken as found.
 */
export function localIcon(projectPath: string, store: ListingStore): LocalIcon {
  const source = iconFromSource(projectPath);
  const built = (store === "chrome" ? [store] : [store, "chrome"]).map((browser) => productionBuildDir(projectPath, browser)).find(Boolean) ?? null;
  const dist = iconFromDist(projectPath, store, built);

  if ("icon" in dist) {
    if ("icon" in source && source.icon.sha256 !== dist.icon.sha256) {
      const stale = { dist: dist.icon.source.split("/").slice(0, 2).join("/"), source: source.icon.source };

      return { missing: staleSentence(stale, null), stale };
    }

    return { icon: dist.icon, origin: { from: "dist", file: dist.icon.source } };
  }

  if ("icon" in source) return { icon: source.icon, origin: { from: "source", file: source.icon.source } };

  return dist;
}

function readJson(file: string): Row | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));

    return isRow(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function manifestRead(projectPath: string): ManifestRead | null {
  const read = storeManifestRead(projectPath, "safari");

  return read ? { manifest: read.manifest, dir: path.dirname(read.file), from: read.from } : null;
}

function localized(value: string, read: ManifestRead): string | null {
  const key = MESSAGE_KEY.exec(value)?.[1];
  if (!key) return value;

  const locale = text(read.manifest.default_locale);
  if (!locale) return null;

  const messages = readJson(path.join(read.dir, "_locales", locale, "messages.json"));
  const entry = messages ? Object.entries(messages).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1] : null;

  return isRow(entry) && typeof entry.message === "string" ? entry.message : null;
}

function sourceManifestRead(projectPath: string): ManifestRead | null {
  const root = engineProjectRoot(projectPath);

  for (const [file, from] of sourceManifestFiles(root).map((source) => [source, sourceManifestLabel(root, source)] as const)) {
    const manifest = readJson(file);
    if (manifest) return { manifest, dir: path.dirname(file), from };
  }

  return null;
}

function messageOf(messages: Row | null, raw: unknown): string | undefined {
  const key = MESSAGE_KEY.exec(text(raw))?.[1];
  const entry = key && messages ? Object.entries(messages).find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1] : null;
  const message = isRow(entry) ? text(entry.message) : "";

  return message && !MESSAGE_KEY.test(message) ? message : undefined;
}

/* @invariant A LANGUAGE THE PACKAGE SHIPS IS READ FROM THE SOURCE IT SHIPS.
 * The source manifest names the extension and its description by message
 * keys, and each _locales folder beside it holds that language's words; only
 * those two messages are read, for the languages STORE.md writes no listing
 * for. A manifest whose name is not a message has no language of its own to
 * offer, so nothing is read.
 */
export function manifestLocalesOf(projectPath: string): ManifestLocales | null {
  if (!text(projectPath)) return null;

  const read = sourceManifestRead(projectPath);
  const defaultLocale = text(read?.manifest.default_locale);
  if (!read || !defaultLocale || !MESSAGE_KEY.test(text(read.manifest.name))) return null;

  const dir = path.join(read.dir, "_locales");
  let folders: string[];

  try {
    folders = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return null;
  }

  const messages: Record<string, ManifestLocaleMessages> = {};

  for (const folder of folders) {
    const json = readJson(path.join(dir, folder, "messages.json"));
    const name = messageOf(json, read.manifest.name);
    const description = messageOf(json, read.manifest.description);

    if (name || description) messages[folder] = { ...(name ? { name } : {}), ...(description ? { description } : {}) };
  }

  const folder = path.relative(engineProjectRoot(projectPath), dir).split(path.sep).join("/");

  return Object.keys(messages).length > 1 ? { defaultLocale, folder, messages } : null;
}

export function chromeManifestRequestsOf(projectPath: string): ManifestRequests | null {
  if (!text(projectPath)) return null;

  const read = storeManifestRead(projectPath, "chrome");
  const requests = manifestRequestsOf(read?.manifest);

  return requests && read ? { ...requests, from: read.unread ? `${read.from}; ${read.unread}` : read.from } : requests;
}

export function safariDescriptionOf(projectPath: string): SafariDescriptionRead | null {
  const read = manifestRead(projectPath);
  if (!read) return null;

  const raw = read.manifest["safari:description"] ?? read.manifest.description;
  if (typeof raw !== "string") return null;

  const description = localized(raw.trim(), read);

  return description === null ? null : { description, from: read.from };
}

function prefixed(row: unknown, key: string): unknown {
  if (!isRow(row)) return undefined;

  return PREFIXES.map((prefix) => row[`${prefix}${key}`]).find((value) => value !== undefined);
}

export function manifestUpdateUrlOf(projectPath: string): string | null {
  if (!text(projectPath)) return null;

  const manifest = readBuiltManifest(projectPath, "firefox")?.manifest;
  const settings = prefixed(manifest, "browser_specific_settings") ?? prefixed(manifest, "applications");
  const url = prefixed(prefixed(settings, "gecko"), "update_url");

  return typeof url === "string" && url.trim() ? url.trim() : null;
}

export function toolchainFactsOf(projectPath: string): ToolchainFacts {
  return {
    localBuild: localBuildToolchain(projectPath),
    packageManager: detectPackageManager(projectPath),
    firefoxBuildScript: firefoxBuildScript(projectPath),
  };
}

export function onboardingFactsOf(projectPath: string): OnboardingFacts {
  let pkg: Row = {};

  try {
    const parsed: unknown = JSON.parse(readText(path.join(projectPath, "package.json")) ?? "{}");
    if (isRow(parsed)) pkg = parsed;
  } catch {
    pkg = {};
  }

  const privacyFile = ["PRIVACY.md", "privacy.md", "PRIVACY"].find((name) => fs.existsSync(path.join(projectPath, name))) ?? null;
  const licenseFile = ["LICENSE", "LICENSE.md", "LICENSE.txt"].some((name) => fs.existsSync(path.join(projectPath, name)));

  return { pkg, privacyFile, licenseFile };
}
