// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  blendForMinContrast,
  contrastRatio,
  MINIMUM_READABLE_CONTRAST_RATIO,
  parseHexColor,
  rgba,
  type RgbaColor,
} from "./vendor/chrome-theme/chrome-theme-color-math";
import {
  parseManifestColors,
  type ChromeThemeManifestTheme,
  type ResolvedChromeTheme,
} from "./vendor/chrome-theme/chrome-theme-resolve";

type HexKey = { [K in keyof ResolvedChromeTheme]: ResolvedChromeTheme[K] extends string ? K : never }[keyof ResolvedChromeTheme];

interface TextPair {
  part: string;
  key: string;
  text: HexKey;
  background: HexKey;
  ntp?: true;
}

const TEXT_PAIRS: TextPair[] = [
  { part: "toolbar text on the toolbar", key: "toolbar_text", text: "toolbarText", background: "toolbar" },
  { part: "bookmark text on the toolbar", key: "bookmark_text", text: "bookmarkText", background: "toolbar" },
  { part: "active tab text on the active tab", key: "tab_text", text: "tabForegroundActiveFrameActive", background: "tabBackgroundActiveFrameActive" },
  { part: "active tab text in an inactive window", key: "tab_text", text: "tabForegroundActiveFrameInactive", background: "tabBackgroundActiveFrameInactive" },
  { part: "background tab text on its tab", key: "tab_background_text", text: "tabForegroundInactiveFrameActive", background: "tabBackgroundInactiveFrameActive" },
  { part: "background tab text on its tab in an inactive window", key: "tab_background_text_inactive", text: "tabForegroundInactiveFrameInactive", background: "tabBackgroundInactiveFrameInactive" },
  { part: "new tab page text on its background", key: "ntp_text", text: "ntpText", background: "ntpBackground", ntp: true },
  { part: "new tab page links on its background", key: "ntp_link", text: "ntpLink", background: "ntpBackground", ntp: true },
  { part: "omnibox text in the omnibox field", key: "omnibox_text", text: "omniboxFieldText", background: "omniboxFieldBackground" },
  { part: "omnibox text on the suggestions", key: "omnibox_text", text: "omniboxFieldText", background: "omniboxResultsBackground" },
];

export interface ThemeContrastRow {
  part: string;
  key: string;
  source: "set" | "derived";
  text: string;
  background: string;
  ratio: number;
  suggest?: number[];
}

export interface ThemeContrast {
  minimum: number;
  pairs: ThemeContrastRow[];
}

function round2(value: number): number {
  return Math.floor(value * 100) / 100;
}

export function passingText(text: RgbaColor, background: RgbaColor): RgbaColor {
  const blended = blendForMinContrast(text, background).color;

  if (contrastRatio(blended, background) >= MINIMUM_READABLE_CONTRAST_RATIO) return blended;

  const white = rgba(255, 255, 255);
  const black = rgba(0, 0, 0);

  return contrastRatio(white, background) >= contrastRatio(black, background) ? white : black;
}

export function themeTextContrast(theme: ChromeThemeManifestTheme, resolved: ResolvedChromeTheme): ThemeContrast {
  const declared = parseManifestColors(theme.colors, []);
  const hasNtpImage = Object.keys(theme.images ?? {}).some((key) => key.toLowerCase() === "theme_ntp_background");

  const pairs = TEXT_PAIRS.filter((pair) => !(pair.ntp && hasNtpImage)).map((pair): ThemeContrastRow => {
    const text = parseHexColor(resolved[pair.text]);
    const background = parseHexColor(resolved[pair.background]);
    const ratio = contrastRatio(text, background);
    const suggest = ratio >= MINIMUM_READABLE_CONTRAST_RATIO ? undefined : passingText(text, background);

    return {
      part: pair.part,
      key: pair.key,
      source: declared.has(pair.key) ? "set" : "derived",
      text: resolved[pair.text],
      background: resolved[pair.background],
      ratio: round2(ratio),
      ...(suggest ? { suggest: [suggest.r, suggest.g, suggest.b] } : {}),
    };
  });

  return { minimum: MINIMUM_READABLE_CONTRAST_RATIO, pairs };
}

export function contrastFindingDetail(row: ThemeContrastRow, minimum: number): string {
  const suggest = row.suggest ?? [];
  const reaches = round2(contrastRatio(rgba(suggest[0], suggest[1], suggest[2]), parseHexColor(row.background)));
  const origin = row.source === "set" ? `the manifest sets colors.${row.key}` : `Chrome derives colors.${row.key} (the manifest does not set it)`;

  const part = `${row.part[0].toUpperCase()}${row.part.slice(1)}`;

  return `${part}: ${row.text} on ${row.background} is ${row.ratio.toFixed(2)}:1, under the ${minimum}:1 WCAG text minimum; ${origin}. Set colors.${row.key} to [${suggest.join(",")}] (${reaches.toFixed(2)}:1) or another color that reaches ${minimum}:1.`;
}

export function contrastFindingRows(contrast: ThemeContrast): ThemeContrastRow[] {
  const seen = new Set<string>();

  return contrast.pairs.filter((row) => {
    if (!row.suggest) return false;

    const pair = `${row.text}/${row.background}`;
    const repeat = seen.has(pair);

    seen.add(pair);

    return row.source === "set" || !repeat;
  });
}
