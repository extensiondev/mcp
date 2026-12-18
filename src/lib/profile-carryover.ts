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
import { pathToFileURL } from "node:url";

import { findSessionInfo } from "./process-manager";
import { gatedToolPointer } from "./tool-policy";
import {
  EXTENSION_CONFIG_FILENAMES,
  PERSISTED_PROFILE_DIR_NAME,
  browserProfileRootDir,
  engineProjectRoot,
  readyContractPath,
} from "./session-paths";

export const SYSTEM_PROFILE_ARG = "false";

const CONFIG_PROFILE_MARK = "__mcp_config_profile__";
const CONFIG_PERSISTS = "__mcp_config_persists__";
const CONFIG_PROFILE_SCRIPT = `import(process.argv[1]).then((m) => {
  const c = m && "default" in m ? m.default : m;
  const b = c && c.browser && c.browser[process.argv[2]];
  const o = b && typeof b === "object" ? b : {};
  const p = o.profile === undefined ? (o.persistProfile || o.keepProfileChanges ? "${CONFIG_PERSISTS}" : null) : o.profile;
  console.log("${CONFIG_PROFILE_MARK}" + JSON.stringify(p));
}, () => console.log("${CONFIG_PROFILE_MARK}null"));`;

export type ProfileSource = "input" | "config" | "real" | "default";

export interface ProfileCarryover {
  reused: boolean;
  profilePath: string | null;
  held: Map<string, boolean>;
  source: ProfileSource;
  kept: boolean;
}

function holdsState(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

function heldBefore(dir: string, launchedAt: number): boolean {
  let entries: string[];

  try {
    entries = fs.readdirSync(dir);
  } catch {
    return false;
  }

  return entries.some((name) => {
    try {
      const stat = fs.statSync(path.join(dir, name));
      const born = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;

      return born < launchedAt;
    } catch {
      return false;
    }
  });
}

function configSetProfile(root: string, browser: string): string | boolean | null {
  const file = EXTENSION_CONFIG_FILENAMES.map((name) => path.join(root, name)).find((candidate) =>
    fs.existsSync(candidate),
  );
  if (!file) return null;

  let out: string;

  try {
    out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", CONFIG_PROFILE_SCRIPT, pathToFileURL(file).href, browser],
      { cwd: root, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    return null;
  }

  const line = out.split("\n").reverse().find((l) => l.startsWith(CONFIG_PROFILE_MARK));
  if (!line) return null;

  let value: unknown;

  try {
    value = JSON.parse(line.slice(CONFIG_PROFILE_MARK.length));
  } catch {
    return null;
  }

  if (typeof value === "boolean") return value;

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function previousProfilePath(projectPath: string, browser: string): string | null {
  try {
    const contract = JSON.parse(fs.readFileSync(readyContractPath(projectPath, browser), "utf8")) as {
      profilePath?: unknown;
    };

    return typeof contract.profilePath === "string" && contract.profilePath.trim()
      ? contract.profilePath
      : null;
  } catch {
    return null;
  }
}

export function profileCarryoverBeforeLaunch(
  projectPath: string,
  browser: string,
  profileArg?: string,
): ProfileCarryover {
  const root = engineProjectRoot(projectPath);
  const held = new Map<string, boolean>();

  const snap = (dir: string): boolean => {
    const key = path.resolve(dir);
    if (!held.has(key)) held.set(key, holdsState(key));

    return held.get(key) === true;
  };

  const at = (dir: string, source: ProfileSource, kept = true): ProfileCarryover => ({
    reused: snap(dir),
    profilePath: path.resolve(dir),
    held,
    source,
    kept,
  });
  const system: ProfileCarryover = { reused: true, profilePath: null, held, source: "real", kept: true };

  const managed = path.join(browserProfileRootDir(projectPath, browser), PERSISTED_PROFILE_DIR_NAME);
  snap(managed);
  const previous = previousProfilePath(projectPath, browser);
  if (previous) snap(previous);

  const raw = typeof profileArg === "string" ? profileArg.trim() : "";
  if (raw === SYSTEM_PROFILE_ARG) return system;
  if (raw) return at(path.resolve(projectPath, raw), "input");

  const configured = configSetProfile(root, browser);
  if (configured === false || configured === SYSTEM_PROFILE_ARG) return system;
  if (configured === CONFIG_PERSISTS) return at(managed, "config");
  if (typeof configured === "string") return at(path.resolve(root, configured), "config");

  return at(managed, "default", false);
}

export function profileReusedAt(
  carryover: ProfileCarryover,
  profilePath: unknown,
  launchedAt: number,
): boolean {
  if (typeof profilePath !== "string" || !profilePath.trim()) return carryover.reused;

  const key = path.resolve(profilePath);
  const snapped = carryover.held.get(key);

  return snapped ?? heldBefore(key, launchedAt);
}

export const STORAGE_BY_EVAL = 'extension_eval {context: "background", expression: "chrome.storage.local.get(null)"}';

export function reusedProfileNote(profilePath?: unknown, session: { allowEval?: boolean } = {}): string {
  const where = typeof profilePath === "string" && profilePath.trim() ? ` (${profilePath})` : "";
  const read = gatedToolPointer("extension_storage_read", {
    listed: "extension_storage_read reads it.",
    instead: session.allowEval ? `${STORAGE_BY_EVAL} reads it on this session, which has allowEval on.` : null,
    does: "reads it without eval",
  });

  return `Not a fresh start: this session runs on a browser profile that already held state from an earlier run${where}. The extension's chrome.storage, the permissions it was granted and any restored tabs all come from that earlier run, so read storage before acting on a toggle, a setting or a first-run assumption (clicking a toggle that is already on turns it off). ${read} extension_inspect with no target ranks whatever is open and can land on a restored tab; it flags this session as profileReused for that reason. Pass url, or open the surface you mean with extension_open, before reading anything.`;
}

export function sessionProfileReused(
  projectPath: string,
  browser: string,
): boolean {
  return findSessionInfo(projectPath, browser)?.profileReused === true;
}

export function restoredTabWarning(url: string): string {
  return `No target was given and this session runs on a browser profile that already held a previous session's state, so ${url} may be a tab restored from that previous session rather than anything this run opened. Nothing here proves the page belongs to the extension you just started: pass url, or open a surface with extension_open, and inspect again.`;
}

const PREFERENCE_FILES = ["Preferences", "Secure Preferences"] as const;
const UNPACKED_LOCATION = 4;
const CONTROLLED_COPY_FOLDER = "controlled";

type ExtensionSetting = Record<string, unknown>;

function profileExtensionSettings(profilePath: string): Map<string, ExtensionSetting> {
  const settings = new Map<string, ExtensionSetting>();

  for (const name of PREFERENCE_FILES) {
    let listed: unknown;

    try {
      listed = (JSON.parse(fs.readFileSync(path.join(profilePath, "Default", name), "utf8")) as { extensions?: { settings?: unknown } })?.extensions?.settings;
    } catch {
      continue;
    }

    if (!listed || typeof listed !== "object") continue;

    for (const [id, setting] of Object.entries(listed as Record<string, unknown>)) {
      if (setting && typeof setting === "object") settings.set(id, { ...settings.get(id), ...(setting as ExtensionSetting) });
    }
  }

  return settings;
}

export function profileDisableReasons(profilePath: string, extensionId: string): number[] {
  const reasons = profileExtensionSettings(profilePath).get(extensionId)?.disable_reasons;

  if (Array.isArray(reasons)) return reasons.filter((reason): reason is number => typeof reason === "number" && reason !== 0);

  return typeof reasons === "number" && reasons !== 0 ? [reasons] : [];
}

export function profileControlledCopy(profilePath: string): { extensionId: string; path: string } | null {
  for (const [extensionId, setting] of profileExtensionSettings(profilePath)) {
    const loadedFrom = setting.path;

    if (setting.location === UNPACKED_LOCATION && typeof loadedFrom === "string" && loadedFrom.split(/[\\/]+/).filter(Boolean).pop() === CONTROLLED_COPY_FOLDER) {
      return { extensionId, path: loadedFrom };
    }
  }

  return null;
}

const DATA_WORDS = "the extension's storage, Cache Storage and permission grants";

export function startProfileAnswer(facts: {
  carryover: ProfileCarryover;
  kept: boolean;
  launchedPath: unknown;
  projectPath: string;
  browser: string;
  controlled: boolean;
  isolated?: boolean;
}): { fact: { path: string | null; kept: boolean }; line: string } {
  const { carryover, kept, browser, controlled } = facts;

  if (carryover.source === "real") {
    return { fact: { path: null, kept: true }, line: "This run uses your real browser profile, so what the extension stores stays there after extension_stop." };
  }

  const launched = typeof facts.launchedPath === "string" && facts.launchedPath.trim() ? path.resolve(facts.launchedPath) : null;
  const where = kept ? carryover.profilePath : launched ?? browserProfileRootDir(facts.projectPath, browser);

  if (kept) {
    return {
      fact: { path: where, kept: true },
      line: `Browser profile ${where} is kept after extension_stop, so ${DATA_WORDS} carry into the next start on it${carryover.source === "default" ? `; it is this project's default ${browser} profile, and deleting the folder starts clean` : ""}.`,
    };
  }

  const why = facts.isolated
    ? "This isolated run always starts clean."
    : controlled
    ? `Pass profile: "<folder>" without allowControl and allowEval to keep them; with either, a reused profile brings the controlled copy back disabled, so a second controlled start on it is refused.`
    : `Pass profile: "<folder>" to keep them.`;

  return {
    fact: { path: where, kept: false },
    line: `Browser profile ${where} is thrown away at extension_stop, so ${DATA_WORDS} do not reach the next start. ${why}`,
  };
}
