// VENDORED FILE - DO NOT HAND-EDIT.
//
// Synced verbatim from packages/emulator/src/browser-ui/lib/chrome-theme-resolve.ts
// by public/mcp/scripts/sync-chrome-theme-vendor.mjs.
//
// The published @extension.dev/mcp must not take a workspace dependency on
// @extension.dev/emulator (the carrier ships decoupled), so this pure resolver
// is copied in. Edit the emulator source, then re-run the sync script.

// ███████╗███╗   ███╗██╗   ██╗██╗      █████╗ ████████╗ ██████╗ ██████╗
// ██╔════╝████╗ ████║██║   ██║██║     ██╔══██╗╚══██╔══╝██╔═══██╗██╔══██╗
// █████╗  ██╔████╔██║██║   ██║██║     ███████║   ██║   ██║   ██║██████╔╝
// ██╔══╝  ██║╚██╔╝██║██║   ██║██║     ██╔══██║   ██║   ██║   ██║██╔══██╗
// ███████╗██║ ╚═╝ ██║╚██████╔╝███████╗██║  ██║   ██║   ╚██████╔╝██║  ██║
// ╚══════╝╚═╝     ╚═╝ ╚═════╝ ╚══════╝╚═╝  ╚═╝   ╚═╝    ╚═════╝ ╚═╝  ╚═╝

import {
  type HslTint,
  type RgbaColor,
  HSL_NO_TINT,
  alphaBlend,
  blendForMinContrast,
  contrastRatio,
  getColorWithMaxContrast,
  getEndpointColorWithMinContrast,
  getResultingPaintColor,
  hslShift,
  isColorGrayscale,
  isDarkChromium,
  makeHslShiftValid,
  parseHexColor,
  relativeLuminance,
  rgba,
  toHexColor,
} from "./chrome-theme-color-math";
import {
  CHROME_CAPTION_BUTTON_OPAQUE_ALPHA,
  CHROME_NTP_UNTHEMED,
  CHROME_OMNIBOX_TOOLBAR_MIN_CONTRAST,
  CHROME_TAB_FOREGROUND_CONTRAST,
  CHROME_TAB_INACTIVE_WINDOW_FG_BLEND,
  CHROME_TAB_SURFACE_BLENDS,
  CHROME_THEME_DEFAULTS,
  CHROME_THEME_DEFAULT_TINTS,
  chromeThemeColorKeyInfo,
  chromeThemeEntries,
} from "./chrome-theme-reference";

export interface ChromeThemeManifestTheme {
  colors?: Record<string, number[]>;
  tints?: Record<string, number[]>;
  properties?: Record<string, unknown>;
  images?: Record<string, string>;
}

export interface ResolvedChromeTheme {
  frameActive: string;
  frameInactive: string;
  toolbar: string;
  toolbarText: string;
  toolbarButtonIcon: string;
  toolbarTopSeparator: string;
  tabBackgroundActiveFrameActive: string;
  tabBackgroundActiveFrameInactive: string;
  tabBackgroundInactiveFrameActive: string;
  tabBackgroundInactiveFrameInactive: string;
  tabForegroundActiveFrameActive: string;
  tabForegroundActiveFrameInactive: string;
  tabForegroundInactiveFrameActive: string;
  tabForegroundInactiveFrameInactive: string;
  tabBackgroundInactiveHoverFrameActive: string;
  tabBackgroundSelectedFrameActive: string;
  bookmarkText: string;
  ntpBackground: string;
  ntpText: string;
  ntpLink: string;
  ntpHeader: string;
  ntpSectionBorder: string;
  ntpLogoAlternate: 0 | 1;
  ntpPageText: string;
  ntpPageLogo: string | null;
  omniboxFieldBackground: string;
  omniboxFieldText: string;
  omniboxResultsBackground: string;
  windowControlButtonBackgroundActive: string;
  windowControlButtonBackgroundInactive: string;
  newTabButtonForeground: string;
  newTabButtonBackground: string;
  properties: {
    ntpBackgroundAlignment: string;
    ntpBackgroundRepeat: "no-repeat" | "repeat" | "repeat-x" | "repeat-y";
  };
  ignoredKeys: Array<{ key: string; reason: string }>;
  caveats: string[];
}

export function parseManifestColorValue(
  value: unknown,
): { color: RgbaColor } | { reason: string } {
  if (!Array.isArray(value) || value.length < 3 || value.length > 4) {
    return { reason: "malformed color value" };
  }
  const [r, g, b, alphaRaw] = value;
  if (
    [r, g, b].some(
      (channel) =>
        typeof channel !== "number" ||
        !Number.isInteger(channel) ||
        channel < 0 ||
        channel > 255,
    )
  ) {
    return { reason: "channel out of range" };
  }
  let a = 255;
  if (value.length === 4) {
    if (typeof alphaRaw !== "number" || alphaRaw < 0 || alphaRaw > 1) {
      return { reason: "alpha out of range" };
    }
    a = Number.isInteger(alphaRaw)
      ? alphaRaw
        ? 255
        : 0
      : Math.round(alphaRaw * 255);
  }
  return { color: rgba(r as number, g as number, b as number, a) };
}

/* @invariant
 * THEME KEYS MATCH WITHOUT REGARD TO ASCII CASE, AND OF TWO SPELLINGS OF ONE
 * KEY THE ONE THAT SORTS LAST BY BYTE WINS, WHATEVER THE MANIFEST'S ORDER.
 * SOURCE-READ at refs/tags/157.0.8103.0: colors, tints and display
 * properties resolve a key through GetIdForString and images through
 * GetPersistentIDByName, both base::EqualsCaseInsensitiveASCII
 * (browser_theme_pack.cc:171, :311). Each section is walked as a sorted
 * dictionary and every value that parses is written over the one before it,
 * while a value that does not parse writes nothing (:1141-1164, :1200-1254,
 * :1269-1289, :1314, :1339). ntp_section alone is compared exactly (:1243)
 * and yields to any ntp_header, which always sorts before it. The property
 * values fold too (theme_properties.cc:148-179).
 * OBSERVED headless on Chromium 157.0.8103.0, 2026-12-03, in
 * chrome://theme/colors.css and on the New Tab page. colors: Frame 200,10,10
 * paints frame-active c80a0a; beside frame 10,10,200 it paints 0a0ac8 in
 * either order, beside FRAME 10,10,200 it paints c80a0a, and beside a frame
 * of 300,0,0 it paints c80a0a. NTP_Section leaves new-tab-page-header at
 * 969696 where ntp_section sets it, and ntp_section sets it beside an
 * ntp_header of 300,0,0. tints: Frame shifts frame-active to ecf0eb as frame
 * does, and frame wins beside it. images: Theme_NTP_Background serves its
 * 40x30 file as IDR_THEME_NTP_BACKGROUND, and theme_ntp_background's 50x20
 * wins beside it. properties: NTP_Background_Alignment, NTP_Background_Repeat
 * and the values "Bottom LEFT" and "Repeat-X" place the background left
 * bottom repeating on x, NTP_Logo_Alternate 0 turns new-tab-page-logo from
 * ffffff to eeeeee, the lowercase key wins beside either, a lowercase value
 * of the wrong type leaves the other spelling standing, and an
 * ntp_logo_alternate of 0.5 is not read. Only 1 is the alternate logo: the
 * pack stores any integer and compares it with 1 (browser_theme_pack.cc:1731
 * at 157.0.8103.0), so 2 beside a colorful ntp_background keeps the logo at
 * eeeeee.
 */
/* @invariant
 * AN ALTERNATE LOGO ON A DARK THEMED NEW TAB IS WHITE. SOURCE-READ at
 * refs/tags/157.0.8103.0 chrome/browser/themes/browser_theme_pack.cc:1729-1737:
 * when ntp_logo_alternate is 1, no NTP image is present and the theme sets
 * ntp_background, the pack stores COLOR_NTP_LOGO as SK_ColorWHITE when
 * color_utils::IsDark(background) and as GetContrastingColor(background, 0.3)
 * otherwise, and custom_theme_supplier.cc:178 hands it to the page as
 * kColorNewTabPageLogo. The light branch stays with the page's own 0.3
 * contrast, so only the dark branch is resolved here.
 */
const CHROME_NTP_ALTERNATE_LOGO_ON_DARK = "#ffffff";

export function parseManifestColors(
  colors: Record<string, number[]> | undefined,
  ignoredKeys: ResolvedChromeTheme["ignoredKeys"] = [],
): Map<string, RgbaColor> {
  const out = new Map<string, RgbaColor>();
  const written = new Map<string, string>();
  for (const { key, name, value } of chromeThemeEntries(colors)) {
    const parsed = parseManifestColorValue(value);
    if ("reason" in parsed) {
      ignoredKeys.push({ key, reason: parsed.reason });
      continue;
    }
    const color = parsed.color;

    const info = chromeThemeColorKeyInfo(key);
    if (!info) {
      ignoredKeys.push({ key, reason: "unknown key (dropped by Chrome)" });
      continue;
    }
    if (info.status === "dropped") {
      ignoredKeys.push({
        key,
        reason: "not parsed by current Chrome (kOverwritableColorTable)",
      });
      continue;
    }
    if (info.status === "incognito-dead") {
      ignoredKeys.push({
        key,
        reason:
          "incognito windows never render extension themes (theme_service.cc:741)",
      });
      continue;
    }
    if (info.status === "alias" && info.aliasFor) {
      if (!out.has(info.aliasFor)) {
        out.set(info.aliasFor, color);
      } else {
        ignoredKeys.push({ key, reason: `superseded by ${info.aliasFor}` });
      }
      continue;
    }
    const earlier = written.get(name);
    if (earlier !== undefined) {
      ignoredKeys.push({ key: earlier, reason: `superseded by ${key}` });
    }
    written.set(name, key);
    out.set(name, color);
  }
  return out;
}

export function parseManifestTints(
  tints: Record<string, number[]> | undefined,
): Map<string, HslTint> {
  const out = new Map<string, HslTint>();
  for (const { name, value } of chromeThemeEntries(tints)) {
    if (!Array.isArray(value) || value.length !== 3) continue;
    const [h, s, l] = value;
    if ([h, s, l].some((channel) => typeof channel !== "number")) continue;
    out.set(
      name,
      makeHslShiftValid({ h: h as number, s: s as number, l: l as number }),
    );
  }
  return out;
}

function foldManifestImages(
  images: Record<string, string> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { name, value } of chromeThemeEntries(images)) out[name] = value;
  return out;
}

function foldManifestProperties(
  properties: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const { name, value } of chromeThemeEntries(properties)) {
    const parses =
      name === "ntp_logo_alternate"
        ? Number.isInteger(value)
        : typeof value === "string";
    if (parses) out[name] = value;
  }
  return out;
}

function toolbarTopSeparatorColor(
  toolbar: RgbaColor,
  frame: RgbaColor,
): RgbaColor {
  const kContrastRatio = 2.0;
  const generate = (): RgbaColor => {
    let separator = rgba(255, 255, 255);
    if (relativeLuminance(toolbar) >= relativeLuminance(frame)) {
      separator = getColorWithMaxContrast(separator);
    }
    const first = blendForMinContrast(frame, frame, separator, kContrastRatio);
    if (contrastRatio(first.color, frame) >= kContrastRatio) {
      return { ...separator, a: first.alpha };
    }
    separator = getColorWithMaxContrast(separator);
    const second = blendForMinContrast(
      frame,
      toolbar,
      separator,
      kContrastRatio,
    );
    return { ...separator, a: second.alpha };
  };
  return getResultingPaintColor(generate(), frame);
}

function chooseOmniboxBgBlendTarget(toolbar: RgbaColor): RgbaColor {
  const endpoint = getEndpointColorWithMinContrast(toolbar);
  return contrastRatio(toolbar, endpoint) >=
    CHROME_OMNIBOX_TOOLBAR_MIN_CONTRAST
    ? endpoint
    : getColorWithMaxContrast(endpoint);
}

function normalizeTiling(
  value: unknown,
): ResolvedChromeTheme["properties"]["ntpBackgroundRepeat"] {
  const raw = typeof value === "string" ? value.toLowerCase() : "";
  if (raw === "repeat-x" || raw === "repeat-y" || raw === "repeat") return raw;
  return "no-repeat";
}

function normalizeAlignment(value: unknown): string {
  const components =
    typeof value === "string" ? value.toLowerCase().split(/\s+/) : [];
  let vertical = "center";
  let horizontal = "center";
  for (const component of components) {
    if (component === "top" || component === "bottom") vertical = component;
    if (component === "left" || component === "right") horizontal = component;
  }
  return `${horizontal} ${vertical}`;
}

export interface ChromeThemeImageAnalysis {
  colors: Partial<
    Record<
      | "frame"
      | "frame_inactive"
      | "toolbar"
      | "background_tab"
      | "background_tab_inactive"
      | "ntp_text",
      RgbaColor
    >
  >;
  tabBackgroundGenerated: boolean;
}

export function resolveChromeTheme(
  theme: ChromeThemeManifestTheme,
  imageAnalysis?: ChromeThemeImageAnalysis,
): ResolvedChromeTheme {
  const ignoredKeys: ResolvedChromeTheme["ignoredKeys"] = [];
  const caveats: string[] = [];
  const colors = parseManifestColors(theme.colors, ignoredKeys);
  const tints = parseManifestTints(theme.tints);
  const images = foldManifestImages(theme.images);
  const properties = foldManifestProperties(theme.properties);

  if (imageAnalysis) {
    for (const [key, color] of Object.entries(imageAnalysis.colors)) {
      if (color && !colors.has(key)) colors.set(key, color);
    }
  }

  const tintOrDefault = (key: keyof typeof CHROME_THEME_DEFAULT_TINTS) =>
    tints.get(key) ?? CHROME_THEME_DEFAULT_TINTS[key];

  if (
    !imageAnalysis &&
    ["theme_frame", "theme_toolbar", "theme_tab_background"].some(
      (key) => images[key],
    )
  ) {
    caveats.push(
      "frame/toolbar/tab images present: Chrome derives missing surface colors from the image (k-means); this resolver uses color defaults instead",
    );
  }

  const defaultFrame = parseHexColor(CHROME_THEME_DEFAULTS.frame);
  const frameActive =
    colors.get("frame") ?? hslShift(defaultFrame, tintOrDefault("frame"));
  const frameInactive =
    colors.get("frame_inactive") ??
    hslShift(frameActive, tintOrDefault("frame_inactive"));

  const toolbarSpecified = colors.has("toolbar");
  const toolbar =
    colors.get("toolbar") ?? parseHexColor(CHROME_THEME_DEFAULTS.toolbar);
  if (toolbarSpecified && !colors.has("toolbar_text")) {
    colors.set(
      "toolbar_text",
      blendForMinContrast(
        parseHexColor(CHROME_THEME_DEFAULTS.toolbarText),
        toolbar,
      ).color,
    );
  }
  const toolbarText =
    colors.get("toolbar_text") ??
    parseHexColor(CHROME_THEME_DEFAULTS.toolbarText);
  if (colors.has("toolbar_text")) {
    if (!colors.has("bookmark_text")) colors.set("bookmark_text", toolbarText);
    if (!colors.has("tab_text")) colors.set("tab_text", toolbarText);
  }
  const packTabFgActiveFrameInactive = colors.get("tab_text");

  const omniboxBackgroundSpecified = colors.has("omnibox_background");
  if (omniboxBackgroundSpecified) {
    colors.set(
      "omnibox_background",
      getResultingPaintColor(colors.get("omnibox_background")!, toolbar),
    );
  }
  if (colors.has("omnibox_text")) {
    colors.set(
      "omnibox_text",
      getResultingPaintColor(
        colors.get("omnibox_text")!,
        colors.get("omnibox_background") ??
          parseHexColor(CHROME_THEME_DEFAULTS.omniboxTextOpaquifyBase),
      ),
    );
  }

  const captionButtonBase = colors.get("button_background") ?? rgba(0, 0, 0, 0);
  const captionAlpha =
    captionButtonBase.a === 255
      ? CHROME_CAPTION_BUTTON_OPAQUE_ALPHA
      : captionButtonBase.a;
  const windowControlActive = alphaBlend(
    captionButtonBase,
    frameActive,
    captionAlpha / 255,
  );
  const windowControlInactive = alphaBlend(
    captionButtonBase,
    frameInactive,
    captionAlpha / 255,
  );

  const hasNtpImage = Boolean(images.theme_ntp_background);
  const ntpBackgroundSpecified = colors.has("ntp_background");
  if (ntpBackgroundSpecified) {
    colors.set(
      "ntp_background",
      getResultingPaintColor(
        colors.get("ntp_background")!,
        parseHexColor(CHROME_THEME_DEFAULTS.ntpBackground),
      ),
    );
  }
  const ntpBackground =
    colors.get("ntp_background") ??
    parseHexColor(CHROME_THEME_DEFAULTS.ntpBackground);
  if (!colors.has("ntp_text") && (hasNtpImage || ntpBackgroundSpecified)) {
    if (hasNtpImage) {
      caveats.push(
        "ntp_text derived from the NTP image's dominant color in Chrome; resolver derives from ntp_background instead",
      );
    }
    colors.set("ntp_text", getColorWithMaxContrast(ntpBackground));
  }
  const ntpText =
    colors.get("ntp_text") ?? parseHexColor(CHROME_THEME_DEFAULTS.ntpText);
  const logoAlternateRaw = properties.ntp_logo_alternate;
  const ntpLogoAlternate: 0 | 1 =
    typeof logoAlternateRaw === "number"
      ? logoAlternateRaw === 1
        ? 1
        : 0
      : hasNtpImage ||
          (ntpBackgroundSpecified && !isColorGrayscale(ntpBackground))
        ? 1
        : 0;
  const ntpHeader =
    colors.get("ntp_header") ?? parseHexColor(CHROME_THEME_DEFAULTS.ntpHeader);

  const omniboxFieldBackground = blendForMinContrast(
    toolbar,
    toolbar,
    chooseOmniboxBgBlendTarget(toolbar),
    CHROME_OMNIBOX_TOOLBAR_MIN_CONTRAST,
  ).color;
  const omniboxFieldText =
    colors.get("omnibox_text") ?? getColorWithMaxContrast(omniboxFieldBackground);
  const omniboxResultsBackground =
    colors.get("omnibox_background") ?? getColorWithMaxContrast(omniboxFieldText);

  const tabBackgroundActiveFrameActive = toolbar;
  const tabBackgroundActiveFrameInactive = tabBackgroundActiveFrameActive;
  const backgroundTabTint = tints.get("background_tab") ?? HSL_NO_TINT;
  const backgroundTabTintShifts =
    tints.has("background_tab") &&
    (backgroundTabTint.h >= 0 ||
      backgroundTabTint.s >= 0 ||
      backgroundTabTint.l >= 0);
  if (
    images.theme_frame &&
    backgroundTabTintShifts &&
    !imageAnalysis?.tabBackgroundGenerated
  ) {
    caveats.push(
      "frame image with background_tab tint: Chrome HSL-shifts the frame bitmap when painting background tabs; this resolver shifts colors only and leaves the image untinted",
    );
  }
  const tabBackgroundInactiveFrameActive =
    colors.get("background_tab") ?? hslShift(frameActive, backgroundTabTint);
  const tabBackgroundInactiveFrameInactive =
    colors.get("background_tab_inactive") ??
    hslShift(frameInactive, backgroundTabTint);

  const resolveTabForeground = (
    packColor: RgbaColor | undefined,
    base: RgbaColor,
    background: RgbaColor,
    contrast: number,
    inactiveWindow: boolean,
  ): RgbaColor => {
    if (packColor) return packColor;
    const blendedBase = inactiveWindow
      ? alphaBlend(base, background, CHROME_TAB_INACTIVE_WINDOW_FG_BLEND)
      : base;
    return blendForMinContrast(
      blendedBase,
      background,
      getColorWithMaxContrast(background),
      contrast,
    ).color;
  };

  const tabForegroundActiveFrameActive = resolveTabForeground(
    colors.get("tab_text"),
    toolbarText,
    tabBackgroundActiveFrameActive,
    CHROME_TAB_FOREGROUND_CONTRAST.activeFrameActive,
    false,
  );
  const tabForegroundActiveFrameInactive = resolveTabForeground(
    packTabFgActiveFrameInactive,
    tabForegroundActiveFrameActive,
    tabBackgroundActiveFrameInactive,
    CHROME_TAB_FOREGROUND_CONTRAST.activeFrameInactive,
    true,
  );
  const tabForegroundInactiveFrameActive = resolveTabForeground(
    colors.get("tab_background_text"),
    toolbarText,
    tabBackgroundInactiveFrameActive,
    CHROME_TAB_FOREGROUND_CONTRAST.inactiveFrameActive,
    false,
  );
  const tabForegroundInactiveFrameInactive = resolveTabForeground(
    colors.get("tab_background_text_inactive"),
    colors.get("tab_background_text") ?? tabForegroundInactiveFrameActive,
    tabBackgroundInactiveFrameInactive,
    CHROME_TAB_FOREGROUND_CONTRAST.inactiveFrameInactive,
    true,
  );

  const bookmarkText = colors.get("bookmark_text") ?? toolbarText;
  const toolbarButtonIcon =
    colors.get("toolbar_button_icon") ??
    hslShift(
      parseHexColor(CHROME_THEME_DEFAULTS.toolbarButtonIconBase),
      tints.get("buttons") ?? CHROME_THEME_DEFAULT_TINTS.buttons,
    );

  const ntpSectionBorder = `rgba(${ntpHeader.r}, ${ntpHeader.g}, ${ntpHeader.b}, ${(
    0x50 / 255
  ).toFixed(3)})`;

  return {
    frameActive: toHexColor(frameActive),
    frameInactive: toHexColor(frameInactive),
    toolbar: toHexColor(toolbar),
    toolbarText: toHexColor(toolbarText),
    toolbarButtonIcon: toHexColor(toolbarButtonIcon),
    toolbarTopSeparator: toHexColor(
      toolbarTopSeparatorColor(toolbar, frameActive),
    ),
    tabBackgroundActiveFrameActive: toHexColor(tabBackgroundActiveFrameActive),
    tabBackgroundActiveFrameInactive: toHexColor(
      tabBackgroundActiveFrameInactive,
    ),
    tabBackgroundInactiveFrameActive: toHexColor(
      tabBackgroundInactiveFrameActive,
    ),
    tabBackgroundInactiveFrameInactive: toHexColor(
      tabBackgroundInactiveFrameInactive,
    ),
    tabForegroundActiveFrameActive: toHexColor(tabForegroundActiveFrameActive),
    tabForegroundActiveFrameInactive: toHexColor(
      tabForegroundActiveFrameInactive,
    ),
    tabForegroundInactiveFrameActive: toHexColor(
      tabForegroundInactiveFrameActive,
    ),
    tabForegroundInactiveFrameInactive: toHexColor(
      tabForegroundInactiveFrameInactive,
    ),
    tabBackgroundInactiveHoverFrameActive: toHexColor(
      alphaBlend(
        tabBackgroundActiveFrameActive,
        tabBackgroundInactiveFrameActive,
        CHROME_TAB_SURFACE_BLENDS.inactiveHover,
      ),
    ),
    tabBackgroundSelectedFrameActive: toHexColor(
      alphaBlend(
        tabBackgroundActiveFrameActive,
        tabBackgroundInactiveFrameActive,
        CHROME_TAB_SURFACE_BLENDS.selected,
      ),
    ),
    bookmarkText: toHexColor(bookmarkText),
    ntpBackground: toHexColor(ntpBackground),
    ntpText: toHexColor(ntpText),
    ntpLink: toHexColor(
      colors.get("ntp_link") ?? parseHexColor(CHROME_THEME_DEFAULTS.ntpLink),
    ),
    ntpHeader: toHexColor(ntpHeader),
    ntpSectionBorder,
    ntpLogoAlternate,
    ntpPageText: hasNtpImage ? CHROME_NTP_UNTHEMED.text : toHexColor(ntpText),
    ntpPageLogo: hasNtpImage
      ? CHROME_NTP_UNTHEMED.logoLight
      : ntpLogoAlternate === 1 && ntpBackgroundSpecified && isDarkChromium(ntpBackground)
        ? CHROME_NTP_ALTERNATE_LOGO_ON_DARK
        : null,
    omniboxFieldBackground: toHexColor(omniboxFieldBackground),
    omniboxFieldText: toHexColor(omniboxFieldText),
    omniboxResultsBackground: toHexColor(omniboxResultsBackground),
    windowControlButtonBackgroundActive: toHexColor(windowControlActive),
    windowControlButtonBackgroundInactive: toHexColor(windowControlInactive),
    newTabButtonForeground: toHexColor(tabForegroundInactiveFrameActive),
    newTabButtonBackground: toHexColor(tabBackgroundInactiveFrameActive),
    properties: {
      ntpBackgroundAlignment: normalizeAlignment(
        properties.ntp_background_alignment,
      ),
      ntpBackgroundRepeat: normalizeTiling(properties.ntp_background_repeat),
    },
    ignoredKeys,
    caveats,
  };
}

/* @invariant
 * A VISIBLY FOCUSED OMNIBOX RINGS IN THE ACCENT BLENDED AGAINST THE TOOLBAR
 * AND SELECTS ON THE TONAL CONTAINER, BY THE SYSTEM SCHEME, UNDER A THEME.
 * SOURCE-READ at refs/tags/157.0.8103.0: LocationBarView installs a
 * FocusRing with no color id (location_bar_view.cc:240-259), so FocusRing
 * paints GetCascadingAccentColor (focus_ring.cc:61-64), which is
 * BlendForMinContrast of kColorFocusableBorderFocused against the cascading
 * background at kMinimumVisibleContrastRatio 3 (cascading_property.cc:78-86),
 * and ToolbarView sets that background to kColorToolbar
 * (toolbar_view.cc:294-295). kColorFocusableBorderFocused is
 * kColorSysStateFocusRing, Primary80 dark and Primary40 light
 * (material_ui_color_mixer.cc:80, sys_color_mixer.cc:287-288). Under a
 * custom theme omnibox_color_mixer.cc:300-303 selects in
 * kColorTextfieldSelectionBackground, which is kColorSysTonalContainer
 * (material_ui_color_mixer.cc:183-184), Secondary30 dark and Primary90 light
 * (sys_color_mixer.cc:228-229), with the text in GetColorWithMaxContrast of
 * it (core_default_color_mixer.cc:75-76). The focused fill is
 * kColorOmniboxResultsBackground (location_bar_view.cc RefreshBackground).
 * OBSERVED on the Real lane (Chrome for Testing 157.0.8103.0, Linux, the
 * Extension.js theme's toolbar 30,30,32, parity-proof-2 p1-real-canvas-full,
 * 2026-11-29, 2x, through the stream's lossy encoder): ring 25,98,214 light
 * and 164,198,247 dark, selection 208,226,253 light and 0,69,117 dark, dark
 * ink on the light selection and white on the dark one, fill 28,28,30.
 */
export function omniboxFocusInk(
  toolbar: string,
  scheme: "light" | "dark",
): { ring: string; selection: string; selectionText: string } {
  const accent = parseHexColor(scheme === "dark" ? "#a8c7fa" : "#0b57d0");
  const selection = parseHexColor(scheme === "dark" ? "#004a77" : "#d3e3fd");
  return {
    ring: toHexColor(blendForMinContrast(accent, parseHexColor(toolbar), undefined, 3).color),
    selection: toHexColor(selection),
    selectionText: toHexColor(getColorWithMaxContrast(selection)),
  };
}

/* @invariant
 * A HOVERED, UNFOCUSED OMNIBOX BLENDS ITS REST FILL TOWARD THE HOVER COLOR
 * OVER 200 MS; A FOCUSED ONE NEVER DOES. SOURCE-READ at
 * refs/tags/157.0.8103.0: RefreshBackground tweens kColorLocationBarBackground
 * to kColorLocationBarBackgroundHovered by the hover animation
 * (location_bar_view.cc:1401-1414), whose slide is 200 ms (:524), and
 * OnOmniboxHovered shows it only while the omnibox lacks focus (:2125-2133).
 * Without a custom theme the hovered fill is GetResultingPaintColor of
 * kColorSysStateHoverBrightBlendProtection over the rest fill
 * (chrome_color_mixer.cc:128-132), Neutral99 at 0x29 dark and Neutral10 at
 * 0x0F light (sys_color_mixer.cc:307-309), 0xF9,0xFA,0xFC and 0x1F,0x1F,0x1F
 * (ref_color_mixer.cc:120, :142). Under a custom theme it is
 * kColorToolbarBackgroundSubtleEmphasisHovered, BlendTowardMaxContrast of the
 * rest fill at 0x0A (omnibox_color_mixer.cc:287-288). With the caret visible
 * the bar takes kColorOmniboxResultsBackground instead (:1415-1419), which
 * is kColorSysBase (omnibox_color_mixer.cc:96), Neutral25 0x36,0x38,0x40
 * dark and Neutral100 light (sys_color_mixer.cc:246, ref_color_mixer.cc:106,
 * :164), the default themes' toolbar, so a keyboard focus with no panel open
 * fills the bar as the zero input panel does and never keeps the rest fill.
 */
export function omniboxHoverFill(field: string, chromiumDefault: boolean): string {
  const rest = parseHexColor(field);
  if (!chromiumDefault) {
    return toHexColor(alphaBlend(getColorWithMaxContrast(rest), rest, 0x0a / 255));
  }
  const protection = isDarkChromium(rest) ? rgba(0xf9, 0xfa, 0xfc, 0x29) : rgba(0x1f, 0x1f, 0x1f, 0x0f);
  return toHexColor(getResultingPaintColor(protection, rest));
}
