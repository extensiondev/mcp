// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { isGeckoFamily } from "./browser-family";
import { resolveProjectManifest } from "./project-manifest-resolver";
import { EXTENSION_CONFIG_FILENAMES } from "./session-paths";

/* @invariant THE DEV ANSWER SAYS WHAT THE FIREFOX PROFILE STARTED WITH.
 * Extension.js reads browser.firefox.preferences (browser["gecko-based"] for
 * the gecko-based target) from extension.config.{js,mjs,cjs}, merges it over
 * its own defaults and writes the result to user.js in the profile it stamps
 * as ready.profilePath; ready.json does not say which prefs came from the
 * config (ledger 1841). This server never runs the config: it reads user.js
 * and keeps the prefs whose quoted name appears in the config file's text,
 * so value.config names what the profile was started with from the config.
 */
const READ_CAP_BYTES = 256 * 1024;
const MAX_PREFS = 20;
const MAX_VALUE_CHARS = 200;
const USER_PREF = /^\s*user_pref\(\s*("(?:[^"\\]|\\.)*")\s*,\s*(.*?)\s*\)\s*;\s*$/;

type PrefValue = string | number | boolean;

export interface FirefoxConfigFact {
  path: string;
  userJs?: string;
  firefoxPreferences: Record<string, PrefValue>;
  firefoxPreferencesOmitted?: number;
  note?: string;
}

function readCapped(file: string): string | null {
  let fd: number | null = null;

  try {
    fd = fs.openSync(file, "r");
    const buffer = Buffer.alloc(READ_CAP_BYTES);
    const read = fs.readSync(fd, buffer, 0, READ_CAP_BYTES, 0);

    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export function projectConfigFile(projectPath: string): string | null {
  const roots = [projectPath];
  const manifest = resolveProjectManifest(projectPath);
  if (manifest.ok) roots.push(path.dirname(manifest.manifestPath));

  for (const root of roots) {
    const found = EXTENSION_CONFIG_FILENAMES.map((name) => path.join(root, name)).find((file) => fs.existsSync(file));
    if (found) return found;
  }

  return null;
}

function parsePref(raw: string): PrefValue {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "string") return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value;
    if (typeof value === "number" || typeof value === "boolean") return value;
  } catch {
  }

  return raw.slice(0, MAX_VALUE_CHARS);
}

function userPrefs(text: string): Array<[string, PrefValue]> {
  return text.split(/\r?\n/).flatMap((line): Array<[string, PrefValue]> => {
    const match = USER_PREF.exec(line);
    if (!match) return [];

    try {
      return [[JSON.parse(match[1]!) as string, parsePref(match[2]!)]];
    } catch {
      return [];
    }
  });
}

function namedIn(source: string, name: string): boolean {
  return [`"${name}"`, `'${name}'`, `\`${name}\``].some((quoted) => source.includes(quoted));
}

export function firefoxConfigFact(projectPath: string, browser: string, ready: Record<string, unknown> | undefined): FirefoxConfigFact | null {
  if (!isGeckoFamily(browser)) return null;

  const configPath = projectConfigFile(projectPath);
  if (!configPath) return null;

  const profilePath = typeof ready?.profilePath === "string" && ready.profilePath.trim() ? ready.profilePath : null;

  if (!profilePath) {
    return { path: configPath, firefoxPreferences: {}, note: "ready.json names no profile yet, so the prefs Firefox started with were not read." };
  }

  const userJs = path.join(profilePath, "user.js");
  const text = readCapped(userJs);

  if (text === null) {
    return { path: configPath, userJs, firefoxPreferences: {}, note: "The profile's user.js could not be read, so the prefs Firefox started with are not known." };
  }

  const source = readCapped(configPath) ?? "";
  const fromConfig = userPrefs(text).filter(([name]) => namedIn(source, name));
  const kept = fromConfig.slice(0, MAX_PREFS);
  const mentionsPreferences = /\bpreferences\b/.test(source);

  return {
    path: configPath,
    userJs,
    firefoxPreferences: Object.fromEntries(kept),
    ...(fromConfig.length > kept.length ? { firefoxPreferencesOmitted: fromConfig.length - kept.length } : {}),
    ...(kept.length === 0 && mentionsPreferences
      ? { note: "The config file mentions preferences, and no pref in the profile's user.js is named in it." }
      : {}),
  };
}
