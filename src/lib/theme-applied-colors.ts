// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  parseManifestColors,
  type ChromeThemeManifestTheme,
  type ResolvedChromeTheme,
} from "./vendor/chrome-theme/chrome-theme-resolve";
import { readFirefoxAppliedColors } from "./theme-applied-firefox";
import { findThemeSession, readAppliedThemeSheet, THEME_COLORS_URL } from "./theme-session";
import { chromeThemeColorKeyInfo, chromeThemeEntries } from "./vendor/chrome-theme/chrome-theme-reference";

/* @invariant
 * ONE TABLE MAPS A MANIFEST COLOR KEY TO THE chrome://theme/colors.css
 * VARIABLE CHROME WRITES IT TO. The sheet's names are Chromium's ColorId
 * names and can change between Chromium releases, so a mapped variable the
 * sheet lacks is answered per key as missing on the version read, never as a
 * pass. OBSERVED headless on Chrome for Testing 156.0.8078.4, 2026-12-05,
 * with all 18 rendered color keys set to distinct values: each variable below
 * carried its key's value exactly. A translucent value is not kept as
 * written everywhere: frame [30,60,90,0.5] painted frame-active 1e3c5aff,
 * omnibox_text [19,38,57,0.5] painted omnibox-text 828c96ff (blended over
 * the results background), and toolbar_text [10,20,30,0.5] kept 0a141e80.
 * The same theme on Chromium 146.0.7670.0, 2026-12-05, matched every
 * variable but one: omnibox_background landed on location-bar-background
 * (the omnibox field), and omnibox-results-background stayed ffffff. So the
 * row carries the older variable up to 146, the newer from 156, and in the
 * releases between, which nobody read, either one may hold it.
 */
interface AppliedColorMapping {
  key: string;
  part: string;
  cssVar: string;
  older?: { throughMajor: number; newerFromMajor: number; part: string; cssVar: string };
}

export const APPLIED_COLOR_TABLE: readonly AppliedColorMapping[] = [
  { key: "frame", part: "frame", cssVar: "frame-active" },
  { key: "frame_inactive", part: "frame, inactive window", cssVar: "frame-inactive" },
  { key: "toolbar", part: "toolbar", cssVar: "toolbar" },
  { key: "toolbar", part: "active tab", cssVar: "tab-background-active-frame-active" },
  { key: "background_tab", part: "inactive tab", cssVar: "tab-background-inactive-frame-active" },
  { key: "background_tab_inactive", part: "inactive tab, inactive window", cssVar: "tab-background-inactive-frame-inactive" },
  { key: "ntp_background", part: "new tab page background", cssVar: "new-tab-page-background" },
  { key: "toolbar_text", part: "toolbar text", cssVar: "toolbar-text" },
  { key: "toolbar_button_icon", part: "toolbar button icons", cssVar: "toolbar-button-icon" },
  { key: "tab_text", part: "active tab text", cssVar: "tab-foreground-active-frame-active" },
  { key: "tab_background_text", part: "inactive tab text", cssVar: "tab-foreground-inactive-frame-active" },
  { key: "tab_background_text_inactive", part: "inactive tab text, inactive window", cssVar: "tab-foreground-inactive-frame-inactive" },
  { key: "bookmark_text", part: "bookmark bar text", cssVar: "bookmark-bar-foreground" },
  { key: "ntp_text", part: "new tab page text", cssVar: "new-tab-page-text" },
  { key: "ntp_link", part: "new tab page links", cssVar: "new-tab-page-link" },
  { key: "ntp_header", part: "new tab page header", cssVar: "new-tab-page-header" },
  { key: "omnibox_text", part: "omnibox suggestion text", cssVar: "omnibox-text" },
  {
    key: "omnibox_background",
    part: "omnibox suggestions",
    cssVar: "omnibox-results-background",
    older: { throughMajor: 146, newerFromMajor: 156, part: "omnibox field", cssVar: "location-bar-background" },
  },
  { key: "button_background", part: "window caption buttons", cssVar: "caption-button-background" },
];

export const PIXELS_NEED_A_PERSON =
  "Colors read from Chrome prove the colors only. A person still has to look for what no color read proves: the theme's images (theme_frame, theme_toolbar, theme_tab_background, theme_ntp_background and the other image keys), its tints, and the layout (image alignment, repeat and the new tab logo).";

export function parseThemeColorsCss(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const declaration = /--color-([a-z0-9-]+)\s*:\s*#([0-9a-f]{3,8})\s*(?=;|}|$)/gi;

  for (const match of text.matchAll(declaration)) {
    const hex = expandHex(match[2]!);
    if (hex) out.set(match[1]!.toLowerCase(), hex);
  }

  return out;
}

function expandHex(raw: string): string | null {
  const hex = raw.toLowerCase();

  if (hex.length === 3 || hex.length === 4) {
    const long = [...hex].map((c) => c + c).join("");

    return `#${long}${long.length === 6 ? "ff" : ""}`;
  }

  if (hex.length === 6) return `#${hex}ff`;
  if (hex.length === 8) return `#${hex}`;

  return null;
}

function hexOf({ r, g, b, a }: { r: number; g: number; b: number; a: number }): string {
  return `#${[r, g, b, a].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

export interface AppliedColorRow {
  key: string;
  part: string;
  cssVar: string;
  status: "pass" | "fail";
  expected: string;
  applied: string;
  note?: string;
}

export interface AppliedColorsRead {
  status: "pass" | "fail" | "nothing-to-compare";
  chromium: string;
  colors: AppliedColorRow[];
  notReadable: Array<{ key: string; reason: string }>;
}

function chromiumMajor(chromium: string): number | null {
  const major = /\/(\d+)\./.exec(chromium)?.[1];

  return major ? Number(major) : null;
}

function candidatesFor(mapping: AppliedColorMapping, major: number | null): Array<{ part: string; cssVar: string }> {
  const newer = { part: mapping.part, cssVar: mapping.cssVar };
  const { older } = mapping;

  if (!older) return [newer];
  if (major !== null && major <= older.throughMajor) return [{ part: older.part, cssVar: older.cssVar }];
  if (major !== null && major >= older.newerFromMajor) return [newer];

  return [newer, { part: older.part, cssVar: older.cssVar }];
}

export function compareAppliedColors(
  theme: ChromeThemeManifestTheme,
  sheet: Map<string, string>,
  chromium: string,
): AppliedColorsRead {
  const ignored: ResolvedChromeTheme["ignoredKeys"] = [];
  const expected = parseManifestColors(theme.colors, ignored);
  const colors: AppliedColorRow[] = [];
  const notReadable: AppliedColorsRead["notReadable"] = [];
  const mapped = new Set(APPLIED_COLOR_TABLE.map(({ key }) => key));

  const major = chromiumMajor(chromium);

  for (const mapping of APPLIED_COLOR_TABLE) {
    const { key } = mapping;
    const color = expected.get(key);
    if (!color) continue;

    const want = hexOf(color);
    const present = candidatesFor(mapping, major).filter(({ cssVar }) => sheet.has(cssVar));

    if (!present.length) {
      const { cssVar, part } = candidatesFor(mapping, major)[0]!;
      notReadable.push({ key, reason: `not readable from Chrome: ${chromium}'s chrome://theme/colors.css has no --color-${cssVar} (${part}); its names can change between Chromium releases` });
      continue;
    }

    const { part, cssVar } = present.find((candidate) => sheet.get(candidate.cssVar) === want) ?? present[0]!;
    const applied = sheet.get(cssVar)!;
    const row: AppliedColorRow = { key, part, cssVar, status: want === applied ? "pass" : "fail", expected: want, applied };

    if (row.status === "fail" && color.a < 255) {
      row.note = "The manifest value is translucent: Chrome paints some keys opaque (frame) and blends others over what is behind them (omnibox_text), so check whether the color part matches.";
    }

    colors.push(row);
  }

  for (const { key, name } of chromeThemeEntries(theme.colors as Record<string, unknown> | undefined)) {
    if (expected.has(name) && mapped.has(name)) continue;

    const aliasFor = chromeThemeColorKeyInfo(key)?.aliasFor;
    if (aliasFor && expected.has(aliasFor) && !ignored.some((entry) => entry.key === key)) continue;

    const dropped = ignored.find((entry) => entry.key === key);

    if (dropped) {
      notReadable.push({ key, reason: `not readable from Chrome: Chrome discards it (${dropped.reason})` });
    } else if (!mapped.has(name)) {
      notReadable.push({ key, reason: "not readable from Chrome: chrome://theme/colors.css exposes no variable this server maps it to" });
    }
  }

  return {
    status: colors.length === 0 ? "nothing-to-compare" : colors.every((row) => row.status === "pass") ? "pass" : "fail",
    chromium,
    colors,
    notReadable,
  };
}

export async function readAppliedColors(theme: ChromeThemeManifestTheme, manifestPath: string | undefined, sentBack: boolean, firefoxColors: Record<string, unknown> = {}) {
  if (sentBack) {
    return {
      status: "not-run" as const,
      detail: "The theme sent back is not in the project yet, so no session runs it. Write the files, call extension_start on the project, and call again with manifestPath to read the colors Chrome applies.",
    };
  }

  const session = findThemeSession(manifestPath);

  if (session.kind === "none") {
    return {
      status: "no-session" as const,
      detail: `No live Chromium or Firefox session runs this theme${manifestPath ? " in or above the manifest's folder" : ""}. Call extension_start on the theme's project in a Chromium browser or in Firefox and call again with manifestPath; this leg then reads the colors Chrome applied from ${THEME_COLORS_URL}, or the colors Firefox wrote on its window.`,
    };
  }

  if (session.kind === "other-engine") {
    return {
      status: "chromium-or-firefox-only" as const,
      browser: session.browser,
      detail: `This leg reads Chromium (${THEME_COLORS_URL}) and Firefox only, and the session for ${session.projectPath} runs ${session.browser}. Call extension_start on the project in Chrome, Chromium, Edge or Firefox to read the colors applied.`,
    };
  }

  if (session.kind === "gecko") {
    const firefox = await readFirefoxAppliedColors(session.projectPath, session.browser, firefoxColors);

    if (!firefox.ok) {
      return { status: "unreadable" as const, browser: session.browser, detail: `Could not read the colors Firefox applied: ${firefox.reason}.` };
    }

    return {
      ...firefox.read,
      source: "the browser window's root style",
      detail: `Read from the live ${session.browser} session for ${session.projectPath}. Each key's expected value is the manifest's firefox theme color as Firefox parses it, applied is the CSS variable Firefox wrote on its browser window; Firefox's variable names can change between releases, so a key it did not write reads as unset.`,
    };
  }

  const sheet = await readAppliedThemeSheet(session.projectPath, session.browser);

  if (!sheet.ok) {
    return { status: "unreadable" as const, browser: session.browser, detail: `Could not read the colors Chrome applied: ${sheet.reason}.` };
  }

  return {
    ...compareAppliedColors(theme, parseThemeColorsCss(sheet.text), sheet.chromium),
    source: THEME_COLORS_URL,
    detail: `Read from the live ${session.browser} session for ${session.projectPath}. Each key's expected value is the manifest's, applied is what Chrome wrote to its color sheet; chrome://theme variable names can change between Chromium releases, so a key the sheet lacks on this version is listed under notReadable, never as a pass.`,
  };
}
