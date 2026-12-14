// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { engineBrowserName, isGeckoFamily } from "./browser-family";

/* @invariant A BUILD WITH NO BACKGROUND NEVER JOINS THE CONTROL CHANNEL. The
 * engine puts its control producer in the background of the copy it loads, so
 * a popup-only production build has nowhere to carry it. On 2026-12-06 (ledger
 * 1603) start and wait told the agent the bridge verbs would work "once it
 * does", and the refusal said both that no retry helps and to keep waiting.
 */
export type NoBackground = "theme" | "extension";

export function buildWithoutBackground(distPath: unknown, browser: string): NoBackground | null {
  if (typeof distPath !== "string" || !distPath) return null;

  let manifest: Record<string, unknown>;

  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(distPath, "manifest.json"), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

    manifest = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  if (manifest.theme) return "theme";

  const background = (manifest.background ?? {}) as Record<string, unknown>;
  const pages = Boolean(background.page) || (Array.isArray(background.scripts) && background.scripts.length > 0);

  const worker = Boolean(background.service_worker);
  const runs = isGeckoFamily(browser) ? pages : manifest.manifest_version === 3 ? worker : pages || worker;

  return runs ? null : "extension";
}

function devStep(browser: string): string {
  return `extension_dev with browser: "${browser}" and replace: true, whose dev build gets a background of its own; it overwrites dist/${engineBrowserName(browser)}, so run extension_build again before you ship`;
}

const THEME_STEP = "extension_theme_verify reads the theme's colors and extension_screenshot captures a page under it.";

export function noBackgroundWords(browser: string, kind: NoBackground): string {
  if (kind === "theme") return `A theme runs no code, so nothing in it can connect to the control channel and waiting does not change that. ${THEME_STEP}`;

  const refused = isGeckoFamily(browser)
    ? "extension_storage_read, extension_storage_write, extension_reload, extension_eval and extension_dom_snapshot by tab, url or context"
    : "extension_storage_read, extension_storage_write, extension_reload and extension_dom_snapshot by tab, url or context";

  return `This build has no background, so nothing in it can connect to the control channel: ${refused} are refused for the whole session, and waiting does not change that. ${debugPortReads(browser)} work over the debug port. For the refused verbs, use ${devStep(browser)}.`;
}

function debugPortReads(browser: string): string {
  return isGeckoFamily(browser)
    ? "extension_open with url, extension_assert and extension_screenshot"
    : "extension_open, extension_inspect, extension_assert, extension_screenshot and extension_dom_snapshot by targetId (listTargets: true lists them)";
}

export function noBackgroundProof(kind: NoBackground): string {
  return kind === "theme"
    ? "To prove the load, call extension_theme_verify; calling extension_wait again reads nothing new."
    : "To prove the load, open one of its pages with extension_open; calling extension_wait again reads nothing new before that.";
}

export const NO_BACKGROUND_REFUSAL = /^(.*\bno background this browser runs\b.*?\bno retry changes that)\b/s;

export function noBackgroundStep(command: string, browser: string, kind: NoBackground): string {
  if (kind === "theme") return `${command} has nothing to act on in a theme. ${THEME_STEP}`;

  if (command === "extension_dom_snapshot" && !isGeckoFamily(browser)) {
    return "Call extension_dom_snapshot with listTargets: true, then again with the targetId of the page to read: that read goes over the debug port and needs no background.";
  }

  return `${debugPortReads(browser)} work over the debug port with no background. For ${command}, call ${devStep(browser)}. Then call ${command} again.`;
}
