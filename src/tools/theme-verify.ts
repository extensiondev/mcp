// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  CHROME_THEME_IMAGE_KEYS,
  CHROME_THEME_PROPERTY_KEYS,
  CHROME_THEME_TINT_KEYS,
} from "../lib/vendor/chrome-theme/chrome-theme-reference";
import {
  resolveChromeTheme,
  type ChromeThemeManifestTheme,
} from "../lib/vendor/chrome-theme/chrome-theme-resolve";
import { envelope, okOrRefusal } from "../lib/envelope";
import {
  chromeThemeRefusalLines,
  chromeThemeRefusals,
  discardedProperties,
} from "../lib/theme-manifest-discards";
import { engineManifestView } from "../lib/engine-manifest-view";
import { readManifestFile } from "../lib/manifest-path";
import { readThemeEditorLink } from "../lib/theme-editor-link";

const COMMAND = "extension_theme_verify";

export const schema = {
  name: "extension_theme_verify",
  description:
    "Verify a Chrome theme manifest, not an extension's: the colors Chrome paints and the keys it drops. Answers the resolved colors, the discarded keys and the checks left for a person in a browser; extension_manifest_validate covers extension manifests. Static: no browser runs.",
  inputSchema: {
    type: "object" as const,
    properties: {
      manifest: {
        type: "object",
        description:
          "Theme manifest object; or manifestPath.",
      },
      manifestPath: {
        type: "string",
        description:
          "Path to a theme manifest.json.",
      },
      themeEditorUrl: {
        type: "string",
        description:
          "share.themeEditorUrl from extension_preview_web share:true; the check left for a person then names it.",
      },
    },
    required: [],
  },
};

type Severity = "error" | "warn" | "info";
type DivergenceClass = "D1" | "D3" | "D4";

interface Finding {
  class: DivergenceClass;
  severity: Severity;
  leg: string;
  key?: string;
  detail: string;
}

const DERIVABLE_COLOR_KEYS = new Set([
  "frame_inactive",
  "toolbar_text",
  "toolbar_button_icon",
  "bookmark_text",
  "tab_text",
  "tab_background_text",
  "tab_background_text_inactive",
  "background_tab",
  "background_tab_inactive",
  "ntp_text",
  "ntp_link",
  "ntp_header",
  "omnibox_text",
  "omnibox_background",
]);

const FABRICATION_SENTINEL = [0, 0, 0];

function isValidChromeVersion(version: string): boolean {
  const parts = version.split(".");
  if (parts.length < 1 || parts.length > 4) return false;

  return parts.every(
    (part) => /^(0|[1-9]\d{0,4})$/.test(part) && Number(part) <= 65535,
  );
}

function isFabricationBlack(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    FABRICATION_SENTINEL.every((c, i) => value[i] === c) &&
    (value.length === 3 || value[3] === 1 || value[3] === 255)
  );
}

function coerceInput(raw: unknown): {
  manifest: Record<string, unknown>;
  theme: ChromeThemeManifestTheme | null;
} {
  if (!raw || typeof raw !== "object") {
    throw new Error(
      "Theme manifest must be a JSON object with a `theme` block.",
    );
  }

  const obj = raw as Record<string, unknown>;
  const manifest = engineManifestView(
    obj.manifest && typeof obj.manifest === "object"
      ? (obj.manifest as Record<string, unknown>)
      : obj,
    "chrome",
  );
  const themeBlock =
    manifest.theme && typeof manifest.theme === "object"
      ? (manifest.theme as ChromeThemeManifestTheme)
      :
        manifest.colors || manifest.tints || manifest.images
        ? (manifest as unknown as ChromeThemeManifestTheme)
        : null;

  return { manifest, theme: themeBlock };
}

export async function handler(args: {
  manifest?: Record<string, unknown>;
  manifestPath?: string;
  themeEditorUrl?: string;
}): Promise<string> {
  let raw: unknown;
  const editor = readThemeEditorLink(args.themeEditorUrl);

  if (!editor.ok) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        name: "InputError",
        message: "themeEditorUrl is not a theme editor link. Pass the share.themeEditorUrl extension_preview_web share:true answered, or leave it out.",
      },
    });
  }

  if (args.manifestPath) {
    const read = readManifestFile(args.manifestPath);

    if (!read.ok) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: read.kind === "refused" ? "manifest-path-refused" : "bad-input",
        error: {
          code: "E_BAD_REQUEST",
          name: "InputError",
          message: read.kind === "unreadable" ? `Cannot read the theme manifest: ${read.message}` : read.message,
          hint: read.hint,
        },
      });
    }

    raw = read.manifest;
  } else if (args.manifest) {
    raw = args.manifest;
  } else {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        name: "InputError",
        message: "Pass `manifest` (an object) or `manifestPath` (a file path).",
      },
    });
  }

  let coerced: ReturnType<typeof coerceInput>;

  try {
    coerced = coerceInput(raw);
  } catch (err) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-input",
      error: {
        code: "E_BAD_REQUEST",
        name: "InputError",
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }

  const manifest = coerced.manifest;

  if (coerced.theme === null) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "no-theme",
      error: {
        code: "E_NO_THEME",
        name: "InputError",
        message: `The manifest declares no \`theme\` block and no top-level colors, tints or images (${Object.keys(manifest).length} top-level ${Object.keys(manifest).length === 1 ? "key" : "keys"} present, none of them one of those), so there is nothing to verify.`,
      },
      hint: "A Chrome theme is a manifest with a `theme` object holding colors, tints, images or properties. Check the key's spelling.",
    });
  }

  const theme = coerced.theme;

  const findings: Finding[] = [];

  const name = typeof manifest.name === "string" ? manifest.name : "";
  const version =
    typeof manifest.version === "string" ? manifest.version : "";
  const nameValid = name.trim().length > 0;
  const versionValid = version.length > 0 && isValidChromeVersion(version);
  const grammarErrors: string[] = [];
  if (!nameValid) grammarErrors.push("name must be a non-empty string");

  if (manifest.manifest_version === undefined && manifest["chromium:manifest_version"] === undefined) {
    grammarErrors.push(
      'manifest_version is missing: Chrome refuses to load any extension without it, themes included; add "manifest_version": 3 (or "chromium:manifest_version": 3 in an Extension.js project)',
    );
  }

  if (!versionValid) {
    grammarErrors.push(
      `version "${version}" is not a Chrome version (1-4 integers 0-65535, e.g. "1.0")`,
    );
  }

  const declaredColors = (theme.colors ?? {}) as Record<string, unknown>;
  const declaredTints = (theme.tints ?? {}) as Record<string, unknown>;
  const declaredImages = (theme.images ?? {}) as Record<string, unknown>;
  const declaredProps = (theme.properties ?? {}) as Record<string, unknown>;

  const resolved = resolveChromeTheme(theme);
  const refusals = chromeThemeRefusals(theme);
  const refused = new Set([...refusals.colors, ...refusals.tints].map(({ slot }) => slot));

  grammarErrors.push(...chromeThemeRefusalLines(theme));

  const discarded = [
    ...resolved.ignoredKeys.map(({ key, reason }) => ({
      slot: `colors.${key}`,
      reason,
    })),
    ...discardedProperties(declaredProps),
  ].filter(({ slot }) => !refused.has(slot));

  for (const { slot, reason } of discarded) {
    findings.push({
      class: "D4",
      severity: "warn",
      leg: "chrome-accepts",
      key: slot,
      detail: `Chrome discards ${slot}: ${reason}`,
    });
  }

  const imageKeys = new Set<string>(CHROME_THEME_IMAGE_KEYS);

  for (const key of Object.keys(declaredImages)) {
    if (!imageKeys.has(key)) {
      findings.push({
        class: "D4",
        severity: "warn",
        leg: "chrome-accepts",
        key: `images.${key}`,
        detail: `Chrome does not recognize images.${key} (not in kPersistingImages); it is dropped at parse.`,
      });
    } else if (key.includes("incognito")) {
      findings.push({
        class: "D4",
        severity: "warn",
        leg: "chrome-accepts",
        key: `images.${key}`,
        detail: `images.${key} parses but incognito windows never render extension themes (theme_service.cc:741).`,
      });
    }
  }

  const tintKeys = new Set<string>(CHROME_THEME_TINT_KEYS);

  for (const key of Object.keys(declaredTints)) {
    if (!tintKeys.has(key)) {
      findings.push({
        class: "D4",
        severity: "warn",
        leg: "chrome-accepts",
        key: `tints.${key}`,
        detail: `Chrome does not recognize tints.${key} (not in kTintTable); it is ignored.`,
      });
    } else if (key.includes("incognito")) {
      findings.push({
        class: "D4",
        severity: "warn",
        leg: "chrome-accepts",
        key: `tints.${key}`,
        detail: `tints.${key} parses but incognito windows never render extension themes (theme_service.cc:741).`,
      });
    }
  }

  const propKeys = new Set<string>(CHROME_THEME_PROPERTY_KEYS);

  for (const key of Object.keys(declaredProps)) {
    if (!propKeys.has(key)) {
      findings.push({
        class: "D4",
        severity: "warn",
        leg: "chrome-accepts",
        key: `properties.${key}`,
        detail: `Chrome does not recognize properties.${key} (not in kDisplayProperties); it is ignored.`,
      });
    }
  }

  for (const [key, value] of Object.entries(declaredColors)) {
    if (DERIVABLE_COLOR_KEYS.has(key) && isFabricationBlack(value)) {
      findings.push({
        class: "D1",
        severity: "info",
        leg: "manifest-says",
        key: `colors.${key}`,
        detail: `colors.${key} is opaque black [0,0,0]; Chrome would otherwise DERIVE this key. Confirm it was authored, not fabricated for an unset field (run the app-shows leg to settle it).`,
      });
    }
  }

  for (const caveat of resolved.caveats) {
    findings.push({
      class: "D3",
      severity: "info",
      leg: "chrome-paints",
      detail: `Real Chrome may paint differently: ${caveat}`,
    });
  }

  const hasError = grammarErrors.length > 0;
  const hasWarn = findings.some((f) => f.severity === "warn");
  const verdict: "invalid" | "diverged" | "headless-clean" | "headless-partial" = hasError
    ? "invalid"
    : hasWarn
      ? "diverged"
      : resolved.caveats.length
        ? "headless-partial"
        : "headless-clean";

  const attended = [
    {
      leg: "app-shows",
      proves: "the theme editor renders exactly the colors resolved above",
      how: editor.url
        ? `open ${editor.url} in a browser and compare the theme editor's preview with the colors above`
        : "share the built theme with extension_preview_web share:true, open the share.themeEditorUrl it answers in a browser, and compare the theme editor's preview with the colors above",
    },
    {
      leg: "chrome-paints (real pixels)",
      proves: "real Chrome paints exactly what the resolver derived",
      how: "run the theme with extension_dev and look at the browser window: the frame, toolbar, tabs and new tab page should show the colors above",
    },
    {
      leg: "chrome-accepts (live)",
      proves: "real Chrome loads the theme with no errors or warnings",
      how: "a Chrome theme is an unpacked extension: extension_dev then extension_logs_read on the exported theme dir (headless, focus-safe)",
    },
  ];

  return envelope({
    ...okOrRefusal(verdict !== "invalid", () => ({
      code: "E_BAD_MANIFEST",
      message: `The theme manifest is not one Chrome loads: ${grammarErrors.join("; ")}.`,
      hint: "Fix what error.message lists in the theme's manifest.json, then call extension_theme_verify again.",
    })),
    command: COMMAND,
    status: verdict,
    value: {
      needsAttended: true,
      summary: {
        errors: grammarErrors.length,
        warnings: findings.filter((f) => f.severity === "warn").length,
        advisories: findings.filter((f) => f.severity === "info").length,
        byClass: {
          D1: findings.filter((f) => f.class === "D1").length,
          D3: findings.filter((f) => f.class === "D3").length,
          D4: findings.filter((f) => f.class === "D4").length,
        },
      },
      legs: {
        appShows: {
          status: "needs-attended",
          detail:
            "Not run here (needs a browser). A person opens the theme in the theme editor and compares its preview with the resolved colors; how says where.",
          how: attended[0].how,
        },
        manifestSays: {
          status: hasError ? "invalid" : "verified",
          name,
          version,
          grammar: { nameValid, versionValid, errors: grammarErrors },
          declared: {
            colors: Object.keys(declaredColors),
            tints: Object.keys(declaredTints),
            images: Object.keys(declaredImages),
            properties: Object.keys(declaredProps),
          },
        },
        chromePaints: {
          resolver: {
            status: "reported",
            detail:
              `Headless proxy: the colors this resolver derives from the manifest, transcribed from Chromium main as fetched on 2026-07-04 (not a live Chrome read)${resolved.caveats.length ? "; the caveats name what it does not model" : ""}.`,
            resolved,
          },
          realPaint: { status: "needs-attended", how: attended[1].how },
        },
        chromeAccepts: {
          status: "reported",
          detail:
            "Static analysis of what Chrome parses but discards (the D4 acceptance gap).",
          discarded: findings
            .filter((f) => f.leg === "chrome-accepts")
            .map((f) => ({ key: f.key, detail: f.detail })),
          live: { status: "needs-attended", how: attended[2].how },
        },
      },
      findings,
      attended,
    },
  });
}
