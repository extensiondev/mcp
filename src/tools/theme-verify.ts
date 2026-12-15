// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { PIXELS_NEED_A_PERSON, readAppliedColors } from "../lib/theme-applied-colors";
import { contrastFindingDetail, contrastFindingRows, themeTextContrast } from "../lib/theme-contrast";
import {
  resolveChromeTheme,
  type ChromeThemeManifestTheme,
} from "../lib/vendor/chrome-theme/chrome-theme-resolve";
import { chromeThemeColorKeyInfo, foldChromeThemeKey } from "../lib/vendor/chrome-theme/chrome-theme-reference";
import { envelope, okOrRefusal } from "../lib/envelope";
import {
  chromeThemeIgnoredKeys,
  chromeThemeRefusalLines,
  chromeThemeRefusals,
  discardedProperties,
  isValidChromeVersion,
} from "../lib/vendor/chrome-theme/chrome-theme-validate";
import { engineManifestView } from "../lib/engine-manifest-view";
import { CONVERTED_AT_BUILD, chromeBuildColors, firefoxOnlyAnswer, themeBrowserPlan, unconvertedColorLines, withFirefoxAnswer } from "../lib/firefox-theme-verify";
import { readManifestFile } from "../lib/manifest-path";
import { mergeSentBackTheme, readThemeEditorLink, readThemeSendBack, type SentBackFile } from "../lib/theme-editor-link";

const COMMAND = "extension_theme_verify";

const SEND_BACK_CODES = { "bad-request": "E_BAD_REQUEST", "not-found": "E_PLATFORM", unreachable: "E_NETWORK", unreadable: "E_PARSE" } as const;

export const schema = {
  name: "extension_theme_verify",
  description:
    "Verify a Chrome or Firefox theme manifest. Answers the colors the browser paints, the keys it drops, colors a live session applied and what a person checks; extension_manifest_validate covers extension manifests.",
  inputSchema: {
    type: "object" as const,
    properties: {
      manifest: { type: "object", description: "Theme manifest object; or manifestPath." },
      manifestPath: { type: "string", description: "Path to a theme manifest.json." },
      browser: { type: "string", enum: ["chrome", "firefox"], description: "Default: from the manifest." },
      themeEditorUrl: { type: "string", description: "share.themeEditorUrl from extension_preview_web share:true; named in the check left for a person." },
      sendBack: { type: "string", description: "Theme editor send-back link or gen_ id: verifies it merged into manifest (pass it to keep name, version); answers files to write." },
      takeIcons: { type: "boolean", default: false, description: "Takes the sent-back theme's icons; ask the person first." },
    },
    required: [],
  },
};

type Severity = "error" | "warn" | "info";
type DivergenceClass = "D1" | "D3" | "D4" | "contrast";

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

function isFabricationBlack(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    FABRICATION_SENTINEL.every((c, i) => value[i] === c) &&
    (value.length === 3 || value[3] === 1 || value[3] === 255)
  );
}

function coerceInput(raw: unknown): {
  source: Record<string, unknown>;
  manifest: Record<string, unknown>;
  theme: ChromeThemeManifestTheme | null;
  built: Record<string, readonly number[]>;
} {
  if (!raw || typeof raw !== "object") {
    throw new Error(
      "Theme manifest must be a JSON object with a `theme` block.",
    );
  }

  const obj = raw as Record<string, unknown>;
  const source = obj.manifest && typeof obj.manifest === "object" ? (obj.manifest as Record<string, unknown>) : obj;
  const manifest = engineManifestView(source, "chrome");
  const themeBlock =
    manifest.theme && typeof manifest.theme === "object"
      ? (manifest.theme as ChromeThemeManifestTheme)
      :
        manifest.colors || manifest.tints || manifest.images
        ? (manifest as unknown as ChromeThemeManifestTheme)
        : null;

  return { source, manifest, ...chromeBuildColors(themeBlock) };
}

export async function handler(args: {
  manifest?: Record<string, unknown>;
  manifestPath?: string;
  themeEditorUrl?: string;
  sendBack?: string;
  takeIcons?: boolean;
  browser?: string;
}): Promise<string> {
  let raw: unknown;
  const editor = readThemeEditorLink(args.themeEditorUrl);
  const sendBackRef = typeof args.sendBack === "string" && args.sendBack.trim() ? args.sendBack : editor.ok && editor.sentBack ? args.themeEditorUrl : undefined;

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
        },
        hint: read.hint,
      });
    }

    raw = read.manifest;
  } else if (args.manifest) {
    raw = args.manifest;
  } else if (!sendBackRef) {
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

  let sendBack: Record<string, unknown> | null = null;

  if (sendBackRef) {
    const sent = await readThemeSendBack(sendBackRef);

    if (!sent.ok) {
      return envelope({
        ok: false,
        command: COMMAND,
        status: sent.status === "bad-request" ? "bad-request" : `send-back-${sent.status}`,
        error: { code: SEND_BACK_CODES[sent.status], name: "SendBackError", message: sent.message },
      });
    }

    const merged = mergeSentBackTheme(raw, sent.manifest, args.takeIcons === true && sent.icons.length > 0);
    const files: SentBackFile[] = [
      { path: "manifest.json", encoding: "utf8", content: `${JSON.stringify(merged.manifest, null, 2)}\n` },
      ...sent.images,
      ...(merged.iconsFrom === "theme" ? sent.icons : []),
    ];

    raw = merged.manifest;
    sendBack = {
      artifactId: sent.artifactId,
      files,
      kept: merged.kept,
      icons: merged.iconsFrom,
      ...(merged.iconsFrom === "project" && sent.icons.length ? { iconsLeftOut: sent.icons.map((file) => file.path) } : {}),
      ...(sent.skipped.length ? { skipped: sent.skipped } : {}),
      ...(merged.hadProject ? {} : { warning: "No project manifest was passed, so the theme's name and version are answered as they are. Pass manifestPath or manifest to keep the project's." }),
      next: `Before writing, ask the person whether to keep the project's icons${merged.iconsFrom === "theme" ? " (this answer takes the theme's)" : sent.icons.length ? " (kept here; takeIcons: true takes the theme's)" : ""} and whether to keep the project's store screenshots, which may still show the old theme. Then, with the person's approval, write files into the project, with paths relative to the folder that holds its manifest.json: for source the platform stores, read the source first and pass its value.treeSha as baseTreeSha to extension_source_write (add remove for any screenshots the person drops); otherwise the project folder on this machine. Only these files are added or replaced; every other file stays.`,
    };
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

  const plan = themeBrowserPlan(coerced.source, args.browser);

  if (!plan.chrome) return envelope(await firefoxOnlyAnswer(plan, (colors) => readAppliedColors(coerced.theme ?? {}, args.manifestPath, sendBack !== null, colors), sendBack ? { sendBack } : {}));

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
  const refused = new Set([...refusals.colors, ...refusals.tints, ...refusals.images].map(({ slot }) => slot));

  grammarErrors.push(...unconvertedColorLines(declaredColors));
  grammarErrors.push(...chromeThemeRefusalLines(theme));

  const ignoredKeys = chromeThemeIgnoredKeys(theme);
  const keyed = new Set(ignoredKeys.map(({ slot }) => slot));
  const droppedValues = resolved.ignoredKeys
    .filter(({ key }) => chromeThemeColorKeyInfo(key) && !keyed.has(`colors.${key}`))
    .map(({ key, reason }) => ({ slot: `colors.${key}`, message: `Chromium discards theme.colors.${key}: ${reason}` }));
  const discarded = [...ignoredKeys, ...droppedValues, ...discardedProperties(declaredProps)].filter(({ slot }) => !refused.has(slot));

  for (const { slot, message } of discarded) {
    findings.push({
      class: "D4",
      severity: "warn",
      leg: "chrome-accepts",
      key: slot,
      detail: `${message}.`,
    });
  }

  for (const [key, value] of Object.entries(declaredColors)) {
    if (DERIVABLE_COLOR_KEYS.has(foldChromeThemeKey(key)) && isFabricationBlack(value)) {
      findings.push({
        class: "D1",
        severity: "info",
        leg: "manifest-says",
        key: `colors.${key}`,
        detail: `colors.${key} is opaque black [0,0,0]; Chrome would otherwise DERIVE this key. Confirm it was authored, not fabricated for an unset field (run the app-shows leg to settle it).`,
      });
    }
  }

  const contrast = themeTextContrast(theme, resolved);

  findings.push(...contrastFindingRows(contrast).map((row): Finding => ({ class: "contrast", severity: "warn", leg: "chrome-paints", key: `colors.${row.key}`, detail: contrastFindingDetail(row, contrast.minimum) })));

  for (const caveat of resolved.caveats) {
    findings.push({
      class: "D3",
      severity: "info",
      leg: "chrome-paints",
      detail: `Real Chrome may paint differently: ${caveat}`,
    });
  }

  const firefoxTheme = engineManifestView(coerced.source, "firefox").theme as { colors?: Record<string, unknown> } | undefined;
  const appliedColors = await readAppliedColors(theme, args.manifestPath, sendBack !== null, firefoxTheme?.colors ?? {});

  const appliedRead = "colors" in appliedColors ? appliedColors : null;

  for (const row of appliedRead?.colors ?? []) {
    if (row.status !== "fail" || !appliedRead) continue;

    findings.push({
      class: "D3",
      severity: "warn",
      leg: "chrome-paints",
      key: `colors.${row.key}`,
      detail: "chromium" in appliedRead
        ? `${appliedRead.chromium} applied ${row.applied} to the ${row.part} (--color-${row.cssVar}), but the manifest's colors.${row.key} is ${row.expected}.`
        : `${appliedRead.firefox} applied ${row.applied} to the ${row.part} (${row.cssVar}), but the manifest's Firefox theme colors.${row.key} is ${row.expected}.`,
    });
  }

  const hasError = grammarErrors.length > 0;
  const hasWarn = findings.some((f) => f.severity === "warn" && f.class !== "contrast");
  const verdict: "invalid" | "diverged" | "low-contrast" | "headless-clean" | "headless-partial" = hasError
    ? "invalid"
    : hasWarn
      ? "diverged"
      : findings.some((f) => f.class === "contrast")
        ? "low-contrast"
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
      how: `${PIXELS_NEED_A_PERSON} No tool can capture the browser's own window, so with extension_start headless: false a person looks at those. Before Extension.js 4.4.4 the new tab page of an extension_dev session is the Extension.js dev helper's, not Chrome's own, so the ntp_* colors do not show there; extension_start does not load that helper.`,
    },
    {
      leg: "chrome-accepts (live)",
      proves: "real Chrome loads the theme with no errors or warnings",
      how: `a Chrome theme is an unpacked extension: extension_start on the theme project, since Chrome can crash when extension_dev loads a theme, then extension_installed_read (it lists the theme as ownExtension). Whether Chrome applied its colors is the appliedColors leg, read from the live Chromium session.`,
    },
  ];

  const chromeAnswer = {
    ...okOrRefusal(verdict !== "invalid", () => ({
      code: "E_BAD_MANIFEST",
      message: `The theme manifest is not one Chrome loads: ${grammarErrors.join("; ")}.`,
    }), () => "Fix what error.message lists in the theme's manifest.json, then call extension_theme_verify again."),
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
          contrast: findings.filter((f) => f.class === "contrast").length,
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
          ...(Object.keys(coerced.built).length ? { convertedAtBuild: { detail: CONVERTED_AT_BUILD, colors: coerced.built } } : {}),
        },
        chromePaints: {
          resolver: {
            status: "reported",
            detail:
              `Headless proxy: the colors this resolver derives from the manifest, transcribed from Chromium main as fetched on 2026-07-04 (not a live Chrome read)${resolved.caveats.length ? "; the caveats name what it does not model" : ""}.`,
            resolved,
          },
          contrast,
          appliedColors,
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
      ...(sendBack ? { sendBack } : {}),
    },
  };

  return envelope(withFirefoxAnswer(chromeAnswer, plan));
}
