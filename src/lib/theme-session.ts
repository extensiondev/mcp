// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { isChromiumFamily } from "./browser-family";
import { readBuiltManifest } from "./project-manifest";
import { carriesTheme } from "./theme-editor-link";

const NEW_TAB_URL = /^chrome:\/\/(newtab|new-tab-page)(\/|$|\?|#)/i;

export const NO_FRAME_CAPTURE =
  "No tool can capture the browser's own window today (frame, tabs, toolbar, omnibox), so a person has to look: with extension_dev headless: false, check the window frame, the active and inactive tabs, the toolbar and the omnibox against the colors";

export const THEME_READY_SAYS =
  `This project is a browser theme: it compiled and the browser is up with it loaded, and there is nothing to attach, so eval, storage and reload have nothing to drive. extension_installed_read confirms Chrome installed it (ownExtension) and extension_theme_verify resolves its colors. ${NO_FRAME_CAPTURE} extension_theme_verify resolves.`;

export function projectIsTheme(projectPath: string, browser: string): boolean {
  return carriesTheme(readBuiltManifest(projectPath, browser)?.manifest);
}

function overridesNewTab(manifest: Record<string, unknown> | undefined): boolean {
  if (!manifest) return false;

  return Object.entries(manifest).some(([key, value]) => {
    if (key !== "chrome_url_overrides" && !key.endsWith(":chrome_url_overrides")) return false;

    return Boolean(value) && typeof value === "object" && typeof (value as Record<string, unknown>).newtab === "string";
  });
}

export function helperNewTabNote(projectPath: string, browser: string): string | null {
  if (!isChromiumFamily(browser)) return null;

  const manifest = readBuiltManifest(projectPath, browser)?.manifest;

  if (carriesTheme(manifest)) {
    return "The Extension.js dev helper overrides chrome://newtab in this dev profile, so the new tab shown is the helper's page, not Chrome's own, and the theme's ntp_* colors never show on it.";
  }

  if (overridesNewTab(manifest)) {
    return "The Extension.js dev helper also overrides chrome://newtab in this dev profile, so the new tab shown is not Chrome's own and may be the helper's page rather than this project's: check that its url names this extension's id.";
  }

  return null;
}

export function newTabNoteFor(projectPath: string, browser: string, ...urls: Array<string | null | undefined>): string | null {
  return urls.some((url) => typeof url === "string" && NEW_TAB_URL.test(url)) ? helperNewTabNote(projectPath, browser) : null;
}
