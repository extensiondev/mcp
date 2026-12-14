// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { rdpPortMissingReason, resolveRdpPort } from "./cdp-port";
import { rdpEvaluateInParentProcess } from "./rdp";

/* @invariant
 * FIREFOX WRITES EACH THEME COLOR TO ONE CSS VARIABLE ON THE BROWSER
 * WINDOW'S ROOT ELEMENT, AND THAT INLINE STYLE IS WHAT IT PAINTS.
 * SOURCE-READ from the omni.ja of Firefox 162.0, 2026-12-14:
 * LightweightThemeManager.sys.mjs loadColors turns an array into
 * rgb()/rgba() and renames frame to accentcolor, tab_background_text to
 * textcolor, toolbar to toolbarColor, icons to icon_color and
 * icons_attention to icon_attention_color, and folds bookmark_text into
 * toolbar_text. LightweightThemeConsumer.sys.mjs _setProperties writes
 * every entry of its toolkitVariableMap and ThemeVariableMap.sys.mjs with
 * root.style.setProperty, as rgb(r, g, b) when opaque and rgba(...)
 * otherwise; accentcolor, textcolor and sidebar drop the alpha. The keys
 * whose processColor does more than that (toolbar_field_focus,
 * toolbar_field_highlight, the ntp_* keys, which paint about:newtab) are
 * left out, so a mapped key never fails on Firefox's own processing.
 * OBSERVED headless on Firefox 162.0, 2026-12-14, through
 * rdpEvaluateInParentProcess on an extension_start session (no
 * allowControl): frame, tab_background_text, tab_selected "red", toolbar
 * "#123456", toolbar_field [30,40,50,0.5] and sidebar [1,2,3,0.5] read back
 * as the manifest's (sidebar opaque, toolbar_field keeping its alpha), and
 * with toolbar_text and bookmark_text both set, toolbar_text won whatever
 * their order in the manifest.
 */
interface FirefoxColorMapping {
  key: string;
  part: string;
  cssVar: string;
  opaque?: true;
}

export const FIREFOX_APPLIED_COLOR_TABLE: readonly FirefoxColorMapping[] = [
  { key: "frame", part: "frame", cssVar: "--lwt-accent-color", opaque: true },
  { key: "frame_inactive", part: "frame, inactive window", cssVar: "--lwt-accent-color-inactive" },
  { key: "tab_background_text", part: "inactive tab text", cssVar: "--lwt-text-color", opaque: true },
  { key: "tab_selected", part: "active tab", cssVar: "--tab-background-color-selected" },
  { key: "tab_text", part: "active tab text", cssVar: "--tab-text-color-selected" },
  { key: "tab_line", part: "active tab line", cssVar: "--lwt-tab-line-color" },
  { key: "tab_loading", part: "tab loading indicator", cssVar: "--tab-icon-fill-loading" },
  { key: "tab_background_separator", part: "inactive tab separator", cssVar: "--lwt-background-tab-separator-color" },
  { key: "toolbar", part: "toolbar", cssVar: "--toolbar-background-color" },
  { key: "toolbar_text", part: "toolbar text", cssVar: "--toolbar-text-color" },
  { key: "toolbar_field", part: "address bar", cssVar: "--toolbar-field-background-color" },
  { key: "toolbar_field_text", part: "address bar text", cssVar: "--toolbar-field-text-color" },
  { key: "toolbar_field_border", part: "address bar border", cssVar: "--toolbar-field-border-color" },
  { key: "toolbar_field_text_focus", part: "focused address bar text", cssVar: "--toolbar-field-text-color-focus" },
  { key: "toolbar_field_border_focus", part: "focused address bar border", cssVar: "--toolbar-field-border-color-focus" },
  { key: "toolbar_field_highlight_text", part: "address bar selected text", cssVar: "--lwt-toolbar-field-highlight-text" },
  { key: "toolbar_top_separator", part: "line between tabs and toolbar", cssVar: "--tabs-navbar-separator-color" },
  { key: "toolbar_bottom_separator", part: "line between toolbar and page", cssVar: "--chrome-content-separator-color" },
  { key: "toolbar_vertical_separator", part: "toolbar separators", cssVar: "--toolbarseparator-color" },
  { key: "icons", part: "toolbar icons", cssVar: "--toolbarbutton-icon-fill" },
  { key: "icons_attention", part: "toolbar icons asking for attention", cssVar: "--toolbarbutton-icon-fill-attention" },
  { key: "button_background_hover", part: "toolbar button hover", cssVar: "--toolbarbutton-background-color-hover" },
  { key: "button_background_active", part: "toolbar button pressed", cssVar: "--toolbarbutton-background-color-active" },
  { key: "popup", part: "panels", cssVar: "--panel-background-color" },
  { key: "popup_text", part: "panel text", cssVar: "--panel-text-color" },
  { key: "popup_border", part: "panel border", cssVar: "--panel-border-color" },
  { key: "popup_highlight", part: "selected address bar suggestion", cssVar: "--urlbarview-background-color-selected" },
  { key: "popup_highlight_text", part: "selected address bar suggestion text", cssVar: "--urlbarview-text-color-selected" },
  { key: "sidebar", part: "sidebar", cssVar: "--sidebar-background-color", opaque: true },
  { key: "sidebar_text", part: "sidebar text", cssVar: "--sidebar-text-color" },
  { key: "sidebar_border", part: "sidebar border", cssVar: "--sidebar-border-color" },
];

const NOT_ON_THE_WINDOW: Record<string, string> = {
  bookmark_text: "Firefox writes bookmark_text to --toolbar-text-color, which toolbar_text wins when both are set; with no toolbar_text the toolbar_text row compares it",
  ntp_background: "it paints the new tab page (about:newtab), not the browser window this leg reads",
  ntp_card_background: "it paints the new tab page (about:newtab), not the browser window this leg reads",
  ntp_text: "it paints the new tab page (about:newtab), not the browser window this leg reads",
  toolbar_field_focus: "Firefox derives the focused address bar from it and toolbar_field, so the value it writes is not the manifest's",
  toolbar_field_highlight: "Firefox adjusts its alpha before it writes it, so the value it writes is not the manifest's",
};

export interface FirefoxAppliedRow {
  key: string;
  part: string;
  cssVar: string;
  status: "pass" | "fail";
  expected: string;
  applied: string;
}

export interface FirefoxAppliedRead {
  status: "pass" | "fail" | "nothing-to-compare";
  firefox: string;
  colors: FirefoxAppliedRow[];
  notReadable: Array<{ key: string; reason: string }>;
}

type Channels = [number, number, number, number] | null;

interface WindowRead {
  outcome: string;
  firefox?: string;
  rows?: Array<{ key: string; applied: Channels; expected: Channels }>;
}

function cssOf(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value;

  if (Array.isArray(value) && (value.length === 3 || value.length === 4) && value.every((c) => typeof c === "number")) {
    return `rgb${value.length > 3 ? "a" : ""}(${value.join(",")})`;
  }

  return null;
}

export function firefoxThemeColorsExpression(rows: Array<{ key: string; cssVar: string; css: string }>): string {
  return `(() => {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  if (!win) return { outcome: "no-window" };
  const root = win.document.documentElement;
  const channels = (css) => {
    const c = css ? win.InspectorUtils.colorToRGBA(css) : null;
    return c ? [c.r, c.g, c.b, Math.round(c.a * 255)] : null;
  };
  return {
    outcome: "read",
    firefox: "Firefox/" + Services.appinfo.version,
    rows: ${JSON.stringify(rows)}.map((row) => ({ key: row.key, applied: channels(root.style.getPropertyValue(row.cssVar).trim()), expected: channels(row.css) })),
  };
})()`;
}

function hexOf(channels: NonNullable<Channels>): string {
  return `#${channels.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

export function compareFirefoxApplied(colors: Record<string, unknown>, read: WindowRead): FirefoxAppliedRead {
  const out: FirefoxAppliedRow[] = [];
  const notReadable: FirefoxAppliedRead["notReadable"] = [];

  for (const row of read.rows ?? []) {
    const mapping = FIREFOX_APPLIED_COLOR_TABLE.find(({ key }) => key === row.key)!;

    if (!row.expected) {
      notReadable.push({ key: row.key, reason: "Firefox does not parse the manifest's value as a color" });
      continue;
    }

    const expected = hexOf(mapping.opaque ? [row.expected[0], row.expected[1], row.expected[2], 255] : row.expected);
    const applied = row.applied ? hexOf(row.applied) : "unset";

    out.push({ key: row.key, part: mapping.part, cssVar: mapping.cssVar, status: expected === applied ? "pass" : "fail", expected, applied });
  }

  for (const key of Object.keys(colors)) {
    if (FIREFOX_APPLIED_COLOR_TABLE.some((mapping) => mapping.key === key)) continue;

    notReadable.push({ key, reason: `not readable from the Firefox window: ${NOT_ON_THE_WINDOW[key] ?? "this server maps it to no variable Firefox writes on the window"}` });
  }

  return {
    status: out.length === 0 ? "nothing-to-compare" : out.every((row) => row.status === "pass") ? "pass" : "fail",
    firefox: read.firefox ?? "Firefox (version not reported)",
    colors: out,
    notReadable,
  };
}

export async function readFirefoxAppliedColors(
  projectPath: string,
  browser: string,
  colors: Record<string, unknown>,
  timeoutMs = 10_000,
): Promise<{ ok: true; read: FirefoxAppliedRead } | { ok: false; reason: string }> {
  const painted = new Map(Object.entries(colors));

  if (!painted.has("toolbar_text") && painted.has("bookmark_text")) painted.set("toolbar_text", painted.get("bookmark_text"));

  const rows = FIREFOX_APPLIED_COLOR_TABLE.flatMap(({ key, cssVar }) => {
    const css = cssOf(painted.get(key));

    return css ? [{ key, cssVar, css }] : [];
  });

  const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 0 }).catch(() => null);
  if (!resolved?.port) return { ok: false, reason: rdpPortMissingReason(resolved) };

  try {
    const outcome = await rdpEvaluateInParentProcess(resolved.port, { expression: firefoxThemeColorsExpression(rows), timeoutMs });

    if (!outcome.ok) return { ok: false, reason: `Firefox refused the read (${outcome.name}: ${outcome.message})` };

    const read = outcome.value as WindowRead;

    if (read?.outcome !== "read") return { ok: false, reason: "Firefox has no browser window to read the theme from" };

    return { ok: true, read: compareFirefoxApplied(colors, read) };
  } catch (err) {
    return { ok: false, reason: `the debugger port ${resolved.port} did not answer (${err instanceof Error ? err.message : String(err)})` };
  }
}
