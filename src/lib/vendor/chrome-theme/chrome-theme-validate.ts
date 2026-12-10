// VENDORED FILE - DO NOT HAND-EDIT.
//
// Synced verbatim from packages/emulator/src/browser-ui/lib/chrome-theme-validate.ts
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
  CHROME_THEME_IMAGE_KEYS,
  CHROME_THEME_PROPERTY_KEYS,
  CHROME_THEME_TINT_KEYS,
  chromeThemeColorKeyInfo,
  chromeThemeEntries,
  foldChromeThemeKey,
} from "./chrome-theme-reference";

export type ChromeThemeFindingSeverity = "refusal" | "warning" | "ignored";

export type ChromeThemeFindingCode =
  | "version-invalid"
  | "version-leading-zero"
  | "version-above-documented-range"
  | "theme-invalid"
  | "color-invalid"
  | "tint-invalid"
  | "image-invalid-type"
  | "image-invalid-path"
  | "property-discarded"
  | "key-unknown"
  | "key-dropped"
  | "key-incognito"
  | "key-superseded";

export interface ChromeThemeFinding {
  code: ChromeThemeFindingCode;
  severity: ChromeThemeFindingSeverity;
  path: string;
  slot: string;
  message: string;
}

export interface ChromeThemeRefusal extends ChromeThemeFinding {
  write: string | null;
}

export interface Discarded extends ChromeThemeFinding {
  reason: string;
}

export interface ChromeThemeRefusals {
  colors: ChromeThemeRefusal[];
  tints: ChromeThemeRefusal[];
  images: ChromeThemeRefusal[];
}

export const CHROME_SAYS_BAD_VERSION =
  "Required value 'version' is missing or invalid. It must be between 1-4 dot-separated integers each between 0 and 65536.";
export const CHROME_SAYS_BAD_THEME = "Invalid value for 'theme'.";
export const CHROME_SAYS_BAD_COLORS =
  "Invalid value for theme colors - colors must be integers";
export const CHROME_SAYS_BAD_TINTS =
  "Invalid value for theme images - tints must be decimal numbers.";
export const CHROME_SAYS_BAD_IMAGE_TYPE =
  "Invalid value for theme images - images must be strings.";
export const CHROME_SAYS_BAD_IMAGE_PATH = "Invalid path for theme images.";

const UINT32_MAX = "4294967295";
const DOCUMENTED_VERSION_PART_MAX = 65535;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

function withoutLeadingZeros(part: string): string {
  return part.replace(/^0+(?=\d)/, "");
}

function chromeVersionParts(version: unknown): string[] | null {
  if (typeof version !== "string") return null;

  const parts = version.split(".");
  if (parts.length > 4) return null;

  for (const part of parts) {
    if (!/^[0-9]+$/.test(part)) return null;

    const digits = withoutLeadingZeros(part);

    if (
      digits.length > UINT32_MAX.length ||
      (digits.length === UINT32_MAX.length && digits > UINT32_MAX)
    ) {
      return null;
    }
  }

  if (withoutLeadingZeros(parts[0] ?? "") !== parts[0]) return null;

  return parts.map(withoutLeadingZeros);
}

export function chromeLoadsVersion(version: unknown): boolean {
  return chromeVersionParts(version) !== null;
}

export function isValidChromeVersion(version: string): boolean {
  const parts = chromeVersionParts(version);

  return (
    parts !== null &&
    parts.join(".") === version &&
    parts.every((part) => Number(part) <= DOCUMENTED_VERSION_PART_MAX)
  );
}

export function chromeVersionFindings(version: unknown): ChromeThemeFinding[] {
  const parts = chromeVersionParts(version);

  if (parts === null) {
    const shown =
      typeof version === "string"
        ? `version "${version}"`
        : "a version that is not a string";

    return [
      {
        code: "version-invalid",
        severity: "refusal",
        path: "version",
        slot: "version",
        message: `Chromium refuses to load a manifest with ${shown} ("${CHROME_SAYS_BAD_VERSION}"): it reads one to four integers separated by dots, the first without leading zeros, so write a version such as "1.0"`,
      },
    ];
  }

  const findings: ChromeThemeFinding[] = [];
  const canonical = parts.join(".");

  if (canonical !== version) {
    findings.push({
      code: "version-leading-zero",
      severity: "warning",
      path: "version",
      slot: "version",
      message: `Chromium loads version "${String(version)}" and reads it as "${canonical}" with an install warning ("The extension version is parsed as '${canonical}'."), so write "${canonical}"`,
    });
  }

  if (parts.some((part) => Number(part) > DOCUMENTED_VERSION_PART_MAX)) {
    findings.push({
      code: "version-above-documented-range",
      severity: "warning",
      path: "version",
      slot: "version",
      message: `Chromium loads version "${String(version)}", but Chrome's manifest reference limits each integer to 0 through ${DOCUMENTED_VERSION_PART_MAX}, so keep every part in that range`,
    });
  }

  return findings;
}

function isChromeInt(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    !Object.is(value, -0) &&
    value >= INT32_MIN &&
    value <= INT32_MAX
  );
}

function isChromeNumber(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

function isChromeColor(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    (value.length === 3 || value.length === 4) &&
    value.slice(0, 3).every(isChromeInt) &&
    (value.length === 3 || isChromeNumber(value[3]))
  );
}

function isChromeTint(value: unknown): boolean {
  return (
    Array.isArray(value) && value.length === 3 && value.every(isChromeNumber)
  );
}

const ILLEGAL_ANYWHERE = /["*/:<>?\\|\p{Cc}\p{Cf}﷐-﷯]/u;
const ILLEGAL_AT_ENDS = /^[\p{White_Space}.~]|[\p{White_Space}.~]$/u;
const SHELL_INTEGRATED_EXTENSIONS = new Set(["local", "lnk", "scf", "url"]);
const WINDOWS_DEVICE_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
  "clock$",
]);
const WINDOWS_MAGIC_NAMES = new Set([
  "desktop.ini",
  "thumbs.db",
  "conin$",
  "conout$",
]);

function hasNoncharacter(text: string): boolean {
  for (const character of text) {
    if (((character.codePointAt(0) ?? 0) & 0xfffe) === 0xfffe) return true;
  }

  return false;
}

function isSafePathComponent(component: string): boolean {
  if (!component) return false;
  if (ILLEGAL_ANYWHERE.test(component) || hasNoncharacter(component)) return false;
  if (ILLEGAL_AT_ENDS.test(component)) return false;

  const lower = component.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const extension = dot > 0 ? lower.slice(dot + 1) : "";

  if (SHELL_INTEGRATED_EXTENSIONS.has(extension)) return false;
  if (extension.startsWith("{") && extension.endsWith("}")) return false;

  return !(
    WINDOWS_DEVICE_NAMES.has(lower.split(".")[0] ?? "") ||
    WINDOWS_MAGIC_NAMES.has(lower)
  );
}

function isChromeResourcePath(value: string): boolean {
  const path = value.startsWith("/") ? value.slice(1) : value;

  if (!path || path.includes("\\")) return false;
  if (path.startsWith("/") || path.endsWith("/")) return false;

  const components = path.split("/").filter(Boolean);
  if (components[0] === ".") components.shift();

  return components.length > 0 && components.every(isSafePathComponent);
}

type ImageVerdict = "ok" | "image-invalid-type" | "image-invalid-path";

function imageVerdict(value: unknown): ImageVerdict {
  const paths =
    typeof value === "string"
      ? [value]
      : value && typeof value === "object" && !Array.isArray(value)
        ? Object.values(value as Record<string, unknown>)
        : null;

  if (paths === null) return "image-invalid-type";

  for (const path of paths) {
    if (typeof path !== "string") return "image-invalid-type";
    if (!isChromeResourcePath(path)) return "image-invalid-path";
  }

  return "ok";
}

function alphaOf(byte: number): number {
  return Math.round((byte / 255) * 100) / 100;
}

function arrayForCssColor(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)?.[1];

  if (hex) {
    const pairs =
      hex.length <= 4
        ? [...hex].map((digit) => digit + digit)
        : (hex.match(/../g) ?? []);
    const [r, g, b, a] = pairs.map((pair) => Number.parseInt(pair, 16));

    return a === undefined
      ? `[${r}, ${g}, ${b}]`
      : `[${r}, ${g}, ${b}, ${alphaOf(a)}]`;
  }

  const rgb =
    /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*(0|1|0?\.\d+)\s*)?\)$/.exec(
      text,
    );

  if (rgb && rgb.slice(1, 4).every((channel) => Number(channel) <= 255)) {
    return `[${rgb.slice(1, 4).map(Number).join(", ")}${rgb[4] === undefined ? "" : `, ${Number(rgb[4])}`}]`;
  }

  return null;
}

function sectionEntries(section: unknown): Array<[string, unknown]> {
  return section && typeof section === "object" && !Array.isArray(section)
    ? Object.entries(section as Record<string, unknown>)
    : [];
}

function themeBlock(theme: unknown): Record<string, unknown> {
  return theme && typeof theme === "object" && !Array.isArray(theme)
    ? (theme as Record<string, unknown>)
    : {};
}

export function chromeThemeRefusals(theme: unknown): ChromeThemeRefusals {
  const block = themeBlock(theme);

  return {
    colors: sectionEntries(block.colors)
      .filter(([, value]) => !isChromeColor(value))
      .map(([key, value]) => ({
        code: "color-invalid",
        severity: "refusal",
        path: `theme.colors.${key}`,
        slot: `colors.${key}`,
        message: `Chromium refuses to load this theme ("${CHROME_SAYS_BAD_COLORS}"): theme.colors.${key} has to be an array of integers, [r, g, b] or [r, g, b, alpha]`,
        write: arrayForCssColor(value),
      })),
    tints: sectionEntries(block.tints)
      .filter(([, value]) => !isChromeTint(value))
      .map(([key]) => ({
        code: "tint-invalid",
        severity: "refusal",
        path: `theme.tints.${key}`,
        slot: `tints.${key}`,
        message: `Chromium refuses to load this theme ("${CHROME_SAYS_BAD_TINTS}"): theme.tints.${key} has to be an array of three numbers, [hue, saturation, lightness]`,
        write: null,
      })),
    images: sectionEntries(block.images).flatMap(
      ([key, value]): ChromeThemeRefusal[] => {
        const verdict = imageVerdict(value);
        if (verdict === "ok") return [];

        return [
          {
            code: verdict,
            severity: "refusal",
            path: `theme.images.${key}`,
            slot: `images.${key}`,
            message:
              verdict === "image-invalid-type"
                ? `Chromium refuses to load this theme ("${CHROME_SAYS_BAD_IMAGE_TYPE}"): theme.images.${key} has to be a file path string, or an object of scale to file path string`
                : `Chromium refuses to load this theme ("${CHROME_SAYS_BAD_IMAGE_PATH}"): theme.images.${key} has to be a relative path inside the theme folder, with no "..", no backslash, and no name that begins or ends with a dot, a space or "~"`,
            write: null,
          },
        ];
      },
    ),
  };
}

function listed(parts: string[]): string {
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
    : parts.join("");
}

export function chromeThemeRefusalLines(theme: unknown): string[] {
  const { colors, tints, images } = chromeThemeRefusals(theme);
  const lines: string[] = [];

  if (colors.length) {
    const fixes = colors.map(
      ({ slot, write }) => `theme.${slot} as ${write ?? "its [r, g, b] values"}`,
    );

    lines.push(
      `Chromium refuses to load this theme ("${CHROME_SAYS_BAD_COLORS}"): it reads a theme.colors value only as an array of integers, [r, g, b] or [r, g, b, alpha], so write ${listed(fixes)}; Firefox reads the same arrays, so one manifest serves both, and CSS color strings kept for Firefox go under "firefox:theme" with the arrays under "chromium:theme"`,
    );
  }

  if (tints.length) {
    lines.push(
      `Chromium refuses to load this theme ("${CHROME_SAYS_BAD_TINTS}"): it reads a theme.tints value only as an array of three numbers, [hue, saturation, lightness], so write ${listed(tints.map(({ slot }) => `theme.${slot}`))} that way`,
    );
  }

  const badTypes = images.filter(({ code }) => code === "image-invalid-type");
  const badPaths = images.filter(({ code }) => code === "image-invalid-path");

  if (badTypes.length) {
    lines.push(
      `Chromium refuses to load this theme ("${CHROME_SAYS_BAD_IMAGE_TYPE}"): it reads a theme.images value only as a file path string, or as an object of scale to file path string, so write ${listed(badTypes.map(({ slot }) => `theme.${slot}`))} that way`,
    );
  }

  if (badPaths.length) {
    lines.push(
      `Chromium refuses to load this theme ("${CHROME_SAYS_BAD_IMAGE_PATH}"): it reads a theme.images path only as a relative path inside the theme folder, with no "..", no backslash, and no name that begins or ends with a dot, a space or "~", so correct ${listed(badPaths.map(({ slot }) => `theme.${slot}`))}`,
    );
  }

  return lines;
}

function discarded(key: string, reason: string): Discarded {
  return {
    code: "property-discarded",
    severity: "ignored",
    path: `theme.properties.${key}`,
    slot: `properties.${key}`,
    message: `Chromium discards theme.properties.${key}: ${reason}`,
    reason,
  };
}

export function discardedProperties(
  properties: Record<string, unknown>,
): Discarded[] {
  const out: Discarded[] = [];

  for (const [key, value] of sectionEntries(properties)) {
    const name = foldChromeThemeKey(key);

    if (name === "ntp_logo_alternate" && !isChromeInt(value)) {
      out.push(
        discarded(
          key,
          "not an integer (Chrome reads 0 or 1), the logo falls back to the derived default",
        ),
      );
    }

    if (
      (name === "ntp_background_alignment" ||
        name === "ntp_background_repeat") &&
      typeof value !== "string"
    ) {
      out.push(discarded(key, "not a string, Chrome falls back to the default"));
    }
  }

  return out;
}

function ignored(
  code: "key-unknown" | "key-dropped" | "key-incognito",
  section: string,
  key: string,
): ChromeThemeFinding {
  const path = `theme.${section}.${key}`;
  const message =
    code === "key-unknown"
      ? `Chromium does not recognize ${path}, so it is ignored`
      : code === "key-dropped"
        ? `Chromium no longer reads ${path}, so it is ignored`
        : `Chromium parses ${path}, but incognito windows never paint an extension theme, so it is never shown`;

  return { code, severity: "ignored", path, slot: `${section}.${key}`, message };
}

export function chromeThemeIgnoredKeys(theme: unknown): ChromeThemeFinding[] {
  const block = themeBlock(theme);
  const out: ChromeThemeFinding[] = [];

  for (const [key] of sectionEntries(block.colors)) {
    const status = chromeThemeColorKeyInfo(key)?.status;

    if (!status) out.push(ignored("key-unknown", "colors", key));
    if (status === "dropped") out.push(ignored("key-dropped", "colors", key));

    if (status === "incognito-dead") {
      out.push(ignored("key-incognito", "colors", key));
    }
  }

  const listedSections: Array<[string, readonly string[]]> = [
    ["tints", CHROME_THEME_TINT_KEYS],
    ["images", CHROME_THEME_IMAGE_KEYS],
    ["properties", CHROME_THEME_PROPERTY_KEYS],
  ];

  for (const [section, known] of listedSections) {
    for (const [key] of sectionEntries(block[section])) {
      const name = foldChromeThemeKey(key);

      if (!known.includes(name)) {
        out.push(ignored("key-unknown", section, key));
      } else if (name.includes("incognito")) {
        out.push(ignored("key-incognito", section, key));
      }
    }
  }

  return out;
}

function isPaintedColor(value: unknown): boolean {
  if (!isChromeColor(value)) return false;

  const channels = value as number[];
  const alpha = channels[3];

  return (
    channels.slice(0, 3).every((channel) => channel >= 0 && channel <= 255) &&
    (alpha === undefined || (alpha >= 0 && alpha <= 1))
  );
}

function readSlot(section: string, key: string, value: unknown): string | null {
  const name = foldChromeThemeKey(key);

  if (section === "colors") {
    const info = chromeThemeColorKeyInfo(key);
    const read =
      (info?.status === "rendered" || info?.status === "alias") &&
      isPaintedColor(value);

    return read ? (info.aliasFor ?? name) : null;
  }

  const tintKeys: readonly string[] = CHROME_THEME_TINT_KEYS;
  const imageKeys: readonly string[] = CHROME_THEME_IMAGE_KEYS;
  const propertyKeys: readonly string[] = CHROME_THEME_PROPERTY_KEYS;

  if (section === "tints") {
    return tintKeys.includes(name) && isChromeTint(value) ? name : null;
  }

  if (section === "images") {
    return imageKeys.includes(name) && imageVerdict(value) === "ok"
      ? name
      : null;
  }

  if (!propertyKeys.includes(name)) return null;

  const read =
    name === "ntp_logo_alternate" ? isChromeInt(value) : typeof value === "string";

  return read ? name : null;
}

/* @invariant
 * TWO SPELLINGS OF ONE KEY ARE ONE KEY TO CHROME, AND THE AUTHOR IS TOLD
 * WHICH ONE IT KEEPS.
 *
 * Chrome walks a section in sorted key order and folds ASCII case, so of
 * the spellings whose value it reads the one that sorts last stands and the
 * others change nothing (the resolver's invariant on parseManifestColors
 * carries the Chromium 157.0.8103.0 observations). A spelling whose value
 * Chrome does not read leaves the other standing and is not named here.
 * ntp_section is the one alias: it yields to any ntp_header that is read.
 */
export function chromeThemeSupersededKeys(theme: unknown): ChromeThemeFinding[] {
  const block = themeBlock(theme);
  const out: ChromeThemeFinding[] = [];

  for (const section of ["colors", "tints", "images", "properties"]) {
    const kept = new Map<string, { key: string; alias: boolean }>();
    const entries = chromeThemeEntries(
      block[section] as Record<string, unknown> | undefined,
    ).flatMap(({ key, value }) => {
      const slot = readSlot(section, key, value);

      return slot === null ? [] : [{ key, slot, alias: slot !== foldChromeThemeKey(key) }];
    });

    for (const { key, slot, alias } of entries) {
      const earlier = kept.get(slot);

      if (!earlier || !alias || earlier.alias) kept.set(slot, { key, alias });
    }

    for (const { key, slot } of entries) {
      const keeper = kept.get(slot)?.key;

      if (keeper === undefined || keeper === key) continue;

      const path = `theme.${section}.${key}`;

      out.push({
        code: "key-superseded",
        severity: "warning",
        path,
        slot: `${section}.${key}`,
        message: `Chromium reads ${path} and theme.${section}.${keeper} as one key and keeps theme.${section}.${keeper}, so ${path} changes nothing; keep one spelling`,
      });
    }
  }

  return out;
}

export function chromeThemeManifestFindings(
  manifest: unknown,
): ChromeThemeFinding[] {
  const root = themeBlock(manifest);
  const findings = chromeVersionFindings(root.version);

  if (
    "theme" in root &&
    (!root.theme || typeof root.theme !== "object" || Array.isArray(root.theme))
  ) {
    findings.push({
      code: "theme-invalid",
      severity: "refusal",
      path: "theme",
      slot: "theme",
      message: `Chromium refuses to load this manifest ("${CHROME_SAYS_BAD_THEME}"): theme has to be an object holding colors, tints, images or properties`,
    });

    return findings;
  }

  const { colors, tints, images } = chromeThemeRefusals(root.theme);
  const refused = new Set(
    [...colors, ...tints, ...images].map(({ slot }) => slot),
  );

  return [
    ...findings,
    ...images,
    ...colors,
    ...tints,
    ...discardedProperties(themeBlock(themeBlock(root.theme).properties)),
    ...chromeThemeIgnoredKeys(root.theme).filter(
      ({ slot }) => !refused.has(slot),
    ),
    ...chromeThemeSupersededKeys(root.theme),
  ];
}
