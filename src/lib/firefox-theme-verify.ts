// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { engineManifestView } from "./engine-manifest-view";
import { okOrRefusal, type EnvelopeInit } from "./envelope";
import { buildThemeColor, readCssColor, type CssColorRead } from "./theme-css-colors";
import { passingText } from "./theme-contrast";
import { CHROME_THEME_COLOR_KEYS } from "./vendor/chrome-theme/chrome-theme-reference";
import {
  contrastRatio,
  getResultingPaintColor,
  MINIMUM_READABLE_CONTRAST_RATIO,
  parseHexColor,
  rgba,
  toHexColor,
  type RgbaColor,
} from "./vendor/chrome-theme/chrome-theme-color-math";

/* @invariant A FIREFOX THEME IS JUDGED BY FIREFOX'S THEME SCHEMA, NOT
 * CHROME'S. The keys are the WebExtensions theme manifest key's colors,
 * images and properties; a color is a CSS color string or [r, g, b] with
 * whole numbers 0-255, plus an optional alpha 0-1. accentcolor and
 * textcolor were removed in Firefox 70 for frame and tab_background_text.
 * Contrast is read only on text and surface pairs the manifest sets both
 * sides of, so no Firefox default is guessed. */
const FIREFOX_THEME_COLOR_KEYS = new Set([
  "bookmark_text", "button_background_active", "button_background_hover", "icons", "icons_attention", "frame", "frame_inactive",
  "ntp_background", "ntp_card_background", "ntp_text", "popup", "popup_border", "popup_highlight", "popup_highlight_text", "popup_text",
  "sidebar", "sidebar_border", "sidebar_highlight", "sidebar_highlight_text", "sidebar_text", "tab_background_separator",
  "tab_background_text", "tab_line", "tab_loading", "tab_selected", "tab_text", "toolbar", "toolbar_bottom_separator", "toolbar_field",
  "toolbar_field_border", "toolbar_field_border_focus", "toolbar_field_focus", "toolbar_field_highlight", "toolbar_field_highlight_text",
  "toolbar_field_text", "toolbar_field_text_focus", "toolbar_text", "toolbar_top_separator", "toolbar_vertical_separator",
]);
const FIREFOX_THEME_IMAGE_KEYS = new Set(["theme_frame", "additional_backgrounds"]);
const FIREFOX_THEME_PROPERTY_KEYS = new Set(["additional_backgrounds_alignment", "additional_backgrounds_tiling", "color_scheme", "content_color_scheme"]);
const REMOVED_COLOR_KEYS: Record<string, string> = { accentcolor: "frame", textcolor: "tab_background_text" };
const OPAQUE_SURFACES = new Set(["frame", "sidebar"]);

const TEXT_PAIRS: ReadonlyArray<{ part: string; text: string[]; background: string[] }> = [
  { part: "background tab text on the frame", text: ["tab_background_text"], background: ["frame"] },
  { part: "active tab text on the active tab", text: ["tab_text", "toolbar_text", "bookmark_text"], background: ["tab_selected", "toolbar"] },
  { part: "toolbar text on the toolbar", text: ["toolbar_text", "bookmark_text"], background: ["toolbar"] },
  { part: "address bar text in the address bar", text: ["toolbar_field_text"], background: ["toolbar_field"] },
  { part: "focused address bar text in the focused address bar", text: ["toolbar_field_text_focus"], background: ["toolbar_field_focus"] },
  { part: "panel text on the panels", text: ["popup_text"], background: ["popup"] },
  { part: "selected suggestion text on its highlight", text: ["popup_highlight_text"], background: ["popup_highlight"] },
  { part: "sidebar text on the sidebar", text: ["sidebar_text"], background: ["sidebar"] },
  { part: "selected sidebar text on its highlight", text: ["sidebar_highlight_text"], background: ["sidebar_highlight"] },
  { part: "new tab page text on its background", text: ["ntp_text"], background: ["ntp_background"] },
];

type Theme = { colors?: unknown; images?: unknown; properties?: unknown; tints?: unknown };
type Verdict = "invalid" | "diverged" | "low-contrast" | "headless-clean";

interface Finding {
  class: "D4" | "contrast";
  severity: "warn" | "info";
  leg: string;
  key?: string;
  detail: string;
}

export interface FirefoxContrastRow {
  part: string;
  key: string;
  text: string;
  background: string;
  ratio: number;
  suggest?: string;
}

const entriesOf = (block: unknown): Array<[string, unknown]> => (block && typeof block === "object" && !Array.isArray(block) ? Object.entries(block) : []);

export function hasFirefoxOnlyKeys(theme: Theme): boolean {
  return (
    entriesOf(theme.colors).some(([key]) => FIREFOX_THEME_COLOR_KEYS.has(key) && !(key in CHROME_THEME_COLOR_KEYS)) ||
    entriesOf(theme.images).some(([key]) => key === "additional_backgrounds") ||
    entriesOf(theme.properties).some(([key]) => FIREFOX_THEME_PROPERTY_KEYS.has(key))
  );
}

export function hasStringColors(theme: Theme): boolean {
  return entriesOf(theme.colors).some(([, value]) => typeof value === "string");
}

function readFirefoxColor(value: unknown): CssColorRead {
  if (typeof value === "string") return readCssColor(value);
  if (!Array.isArray(value) || (value.length !== 3 && value.length !== 4)) return null;

  const [r, g, b, a] = value as unknown[];
  const isByte = (c: unknown) => typeof c === "number" && Number.isInteger(c) && c >= 0 && c <= 255;
  if (![r, g, b].every(isByte)) return null;
  if (a !== undefined && !(typeof a === "number" && a >= 0 && a <= 1)) return null;

  return { color: rgba(r as number, g as number, b as number, a === undefined ? 255 : Math.round((a as number) * 255)) };
}

function round2(value: number): number {
  return Math.floor(value * 100) / 100;
}

function contrastPairs(colors: Map<string, RgbaColor>): FirefoxContrastRow[] {
  return TEXT_PAIRS.flatMap(({ part, text, background }) => {
    const textKey = text.find((key) => colors.has(key));
    const surfaceKey = background.find((key) => colors.has(key));
    if (!textKey || !surfaceKey) return [];

    const surface = OPAQUE_SURFACES.has(surfaceKey) ? { ...colors.get(surfaceKey)!, a: 255 } : colors.get(surfaceKey)!;
    if (surface.a < 255) return [];

    const painted = getResultingPaintColor(colors.get(textKey)!, surface);
    const ratio = contrastRatio(painted, surface);
    const suggest = ratio >= MINIMUM_READABLE_CONTRAST_RATIO ? undefined : passingText(painted, surface);

    return [{ part, key: textKey, text: toHexColor(painted), background: toHexColor(surface), ratio: round2(ratio), ...(suggest ? { suggest: toHexColor(suggest) } : {}) }];
  });
}

function contrastDetail(row: FirefoxContrastRow): string {
  const reaches = round2(contrastRatio(parseHexColor(row.suggest!), parseHexColor(row.background)));

  return `${row.part[0]!.toUpperCase()}${row.part.slice(1)}: ${row.text} on ${row.background} is ${row.ratio.toFixed(2)}:1, under the ${MINIMUM_READABLE_CONTRAST_RATIO}:1 WCAG text minimum. Set colors.${row.key} to "${row.suggest}" (${reaches.toFixed(2)}:1) or another color that reaches ${MINIMUM_READABLE_CONTRAST_RATIO}:1.`;
}

function unknownKeyFindings(theme: Theme): Finding[] {
  const findings: Finding[] = [];
  const drop = (key: string, detail: string) => findings.push({ class: "D4", severity: "warn", leg: "firefox-accepts", key, detail });

  for (const [key] of entriesOf(theme.colors)) {
    if (REMOVED_COLOR_KEYS[key]) drop(`colors.${key}`, `Firefox ignores theme.colors.${key}: it was removed in Firefox 70; write colors.${REMOVED_COLOR_KEYS[key]}.`);
    else if (!FIREFOX_THEME_COLOR_KEYS.has(key)) drop(`colors.${key}`, `Firefox ignores theme.colors.${key}: it is not one of Firefox's theme colors.`);
  }

  for (const [key] of entriesOf(theme.images)) if (!FIREFOX_THEME_IMAGE_KEYS.has(key)) drop(`images.${key}`, `Firefox ignores theme.images.${key}: Firefox reads theme_frame and additional_backgrounds only.`);
  for (const [key] of entriesOf(theme.properties)) if (!FIREFOX_THEME_PROPERTY_KEYS.has(key)) drop(`properties.${key}`, `Firefox ignores theme.properties.${key}: it is not one of Firefox's theme properties.`);
  if (theme.tints !== undefined) drop("tints", "Firefox ignores theme.tints: tints are Chrome's; Firefox themes have none.");

  return findings;
}

const FIREFOX_VERSION = /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){0,3}$/;

export function verifyFirefoxTheme(manifest: Record<string, unknown>, theme: Theme, appliedColors: unknown) {
  const errors: string[] = [];
  const findings: Finding[] = [];
  const name = typeof manifest.name === "string" ? manifest.name : "";
  const version = typeof manifest.version === "string" ? manifest.version : "";
  const nameValid = name.trim().length > 0;
  const strictVersion = FIREFOX_VERSION.test(version);
  const versionValid = version.length > 0 && (strictVersion || Number(manifest.manifest_version) !== 3);

  if (!nameValid) errors.push("name must be a non-empty string");
  if (manifest.manifest_version === undefined) errors.push('manifest_version is missing: Firefox refuses to install an add-on without it; add "manifest_version": 2 or 3 (or "firefox:manifest_version" in an Extension.js project)');
  if (!versionValid) errors.push(`version "${version}" is not a Firefox version (1-4 dot-separated integers of up to 9 digits, no leading zeros, e.g. "1.0")`);
  if (versionValid && !strictVersion) findings.push({ class: "D4", severity: "warn", leg: "firefox-accepts", key: "version", detail: `Firefox installs version "${version}" with a warning and refuses it under manifest_version 3; write 1-4 dot-separated integers, e.g. "1.0".` });

  const colors = new Map<string, RgbaColor>();

  for (const [key, value] of entriesOf(theme.colors)) {
    const read = readFirefoxColor(value);

    if (!read) {
      errors.push(`theme.colors.${key} ${JSON.stringify(value)} is not a color Firefox reads: write a CSS color string (hex such as "#1a2b3c", rgb(), hsl() or a named color such as "navy") or [r, g, b] with whole numbers 0-255 and an optional alpha 0-1`);
    } else if ("color" in read && FIREFOX_THEME_COLOR_KEYS.has(key)) {
      colors.set(key, read.color);
    }
  }

  findings.push(...unknownKeyFindings(theme));

  const contrast = { minimum: MINIMUM_READABLE_CONTRAST_RATIO, pairs: contrastPairs(colors) };

  findings.push(...contrast.pairs.filter((row) => row.suggest).map((row): Finding => ({ class: "contrast", severity: "warn", leg: "firefox-paints", key: `colors.${row.key}`, detail: contrastDetail(row) })));

  const verdict: Verdict = errors.length ? "invalid" : findings.some((f) => f.class !== "contrast" && f.severity === "warn") ? "diverged" : findings.length ? "low-contrast" : "headless-clean";
  const notes = manifest.theme_experiment !== undefined ? ["theme_experiment is not checked here: Firefox reads it only in Nightly and Developer Edition, and release Firefox ignores it."] : [];
  const attended = [
    {
      leg: "firefox-paints (real pixels)",
      proves: "real Firefox paints the theme's images and layout as the manifest says",
      how: "Colors read from Firefox prove the colors only. A person still has to look at the theme's images (theme_frame, additional_backgrounds) and their alignment and tiling. No tool can capture the browser's own window, so a person looks at those in the Firefox extension_start opens on the theme project.",
    },
    {
      leg: "firefox-accepts (live)",
      proves: "real Firefox installs the theme with no errors or warnings",
      how: "a Firefox theme is an add-on: extension_start on the theme project in Firefox loads it as a temporary add-on, and the appliedColors leg then reads the colors Firefox wrote on its window.",
    },
  ];

  return {
    verdict,
    errors,
    value: {
      browser: "firefox",
      needsAttended: true,
      summary: {
        errors: errors.length,
        warnings: findings.filter((f) => f.severity === "warn").length,
        byClass: { D4: findings.filter((f) => f.class === "D4").length, contrast: findings.filter((f) => f.class === "contrast").length },
      },
      legs: {
        manifestSays: {
          status: errors.length ? "invalid" : "verified",
          name,
          version,
          grammar: { nameValid, versionValid, errors },
          declared: { colors: entriesOf(theme.colors).map(([key]) => key), images: entriesOf(theme.images).map(([key]) => key), properties: entriesOf(theme.properties).map(([key]) => key) },
        },
        firefoxPaints: { contrast, appliedColors, realPaint: { status: "needs-attended", how: attended[0]!.how } },
        firefoxAccepts: {
          status: "reported",
          detail: "Static analysis of the keys Firefox's theme schema does not read.",
          discarded: findings.filter((f) => f.leg === "firefox-accepts").map((f) => ({ key: f.key, detail: f.detail })),
          live: { status: "needs-attended", how: attended[1]!.how },
        },
      },
      findings,
      attended,
      ...(notes.length ? { notes } : {}),
    },
  };
}

export const CONVERTED_AT_BUILD =
  "Hex converted at build, as Extension.js does: these theme.colors strings are read as the [R, G, B] arrays the Extension.js build writes for Chromium. Chrome itself loads only arrays, so a manifest loaded without Extension.js needs them written.";

export function chromeBuildColors<T extends { colors?: unknown }>(theme: T | null): { theme: T | null; built: Record<string, readonly number[]> } {
  const built = Object.fromEntries(entriesOf(theme?.colors).flatMap(([key, value]) => {
    const rgb = buildThemeColor(value);

    return rgb ? [[key, rgb] as const] : [];
  }));

  return !theme || !Object.keys(built).length ? { theme, built: {} } : { theme: { ...theme, colors: { ...(theme.colors as object), ...built } }, built };
}

export function unconvertedColorLines(colors: Record<string, unknown>): string[] {
  return Object.entries(colors)
    .filter(([, value]) => typeof value === "string")
    .map(([key, value]) => `theme.colors.${key} ${JSON.stringify(value)} is not a color the Extension.js build converts for Chromium (#rgb, #rrggbb, rgb(r, g, b) or a CSS color name), so the build stops on it and Chrome loads no other string`);
}

const isBlock = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export interface ThemeBrowserPlan {
  chrome: boolean;
  firefox: boolean;
  view: Record<string, unknown>;
  theme: Theme | null;
}

export function themeBrowserPlan(source: Record<string, unknown>, browser: unknown): ThemeBrowserPlan {
  const view = engineManifestView(source, "firefox");
  const theme = isBlock(view.theme) ? (view.theme as Theme) : null;

  if (browser === "chrome" || browser === "firefox") return { chrome: browser === "chrome", firefox: browser === "firefox", view, theme };

  const plain = isBlock(source.theme) ? (source.theme as Theme) : null;
  const firefoxKeys = Boolean(plain && hasFirefoxOnlyKeys(plain));
  const shared = Boolean(plain && !firefoxKeys && hasStringColors(plain));
  const chrome = isBlock(source["chromium:theme"]) || isBlock(source["chrome:theme"]) || Boolean(plain && !firefoxKeys);
  const firefox = isBlock(source["firefox:theme"]) || isBlock(source["gecko:theme"]) || firefoxKeys || shared;

  return { chrome: chrome || !firefox, firefox, view, theme };
}

const FIX_HINT = () => "Fix what error.message lists in the theme's manifest.json, then call extension_theme_verify again.";
const firefoxRefusal = (errors: string[]) => ({ code: "E_BAD_MANIFEST" as const, message: `The theme manifest is not one Firefox applies: ${errors.join("; ")}.` });

export async function firefoxOnlyAnswer(plan: ThemeBrowserPlan, readApplied: (colors: Record<string, unknown>) => Promise<unknown>, extra: Record<string, unknown>): Promise<EnvelopeInit> {
  if (!plan.theme) {
    return {
      ok: false,
      command: "extension_theme_verify",
      status: "no-theme",
      error: { code: "E_NO_THEME", name: "InputError", message: "The manifest declares no `theme` or `firefox:theme` block for Firefox, so there is nothing to verify." },
    };
  }

  const firefox = verifyFirefoxTheme(plan.view, plan.theme, await readApplied(Object.fromEntries(entriesOf(plan.theme.colors))));

  return {
    ...okOrRefusal(firefox.verdict !== "invalid", () => firefoxRefusal(firefox.errors), FIX_HINT),
    command: "extension_theme_verify",
    status: firefox.verdict,
    value: { ...firefox.value, ...extra },
  };
}

const VERDICT_ORDER = ["invalid", "diverged", "low-contrast", "headless-partial", "headless-clean"];

export function withFirefoxAnswer<A extends { ok: boolean; status: string; value: Record<string, unknown>; error?: { message: string } }>(chrome: A, plan: ThemeBrowserPlan): EnvelopeInit {
  if (!plan.firefox || !plan.theme) return chrome as unknown as EnvelopeInit;

  const firefox = verifyFirefoxTheme(plan.view, plan.theme, { status: "see-chrome-paints", detail: "legs.chromePaints.appliedColors reads the live session, Chromium or Firefox, that runs the theme." });
  const status = [chrome.status, firefox.verdict].sort((a, b) => VERDICT_ORDER.indexOf(a) - VERDICT_ORDER.indexOf(b))[0]!;
  const messages = [...(chrome.ok ? [] : [chrome.error?.message ?? ""]), ...(firefox.verdict === "invalid" ? [firefoxRefusal(firefox.errors).message] : [])];
  const { ok: _ok, error: _error, hint: _hint, ...rest } = chrome as A & { hint?: unknown };

  return {
    ...okOrRefusal(status !== "invalid", () => ({ code: "E_BAD_MANIFEST", message: messages.join(" ") }), FIX_HINT),
    ...rest,
    status,
    value: { ...chrome.value, firefox: firefox.value },
  } as EnvelopeInit;
}
