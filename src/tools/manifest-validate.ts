// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { engineManifestView } from "../lib/engine-manifest-view";
import { CHROMIUM_FAMILY, GECKO_FAMILY, WEBKIT_FAMILY, isChromiumFamily, isGeckoFamily } from "../lib/browser-family";
import { cutAt } from "../lib/linear-text";
import { listTemplates } from "../lib/templates-cache";
import { envelope, okOrRefusal } from "../lib/envelope";
import { apiUsesIn, chromePromiseUsesIn, resolveNamespaceAliases, type ApiUse, type ChromePromiseUse } from "../lib/guarded-api-uses";
import { droppedRuntimePages } from "../lib/dropped-runtime-pages";
import { icon128Fix } from "../lib/store-review";
import { geckoIdWarning, proposedGeckoId } from "../lib/firefox-addon-id";
import { chromeThemeRefusalLines } from "../lib/vendor/chrome-theme/chrome-theme-validate";
import { chromiumRefusedKeys } from "../lib/chromium-manifest-load";
import { findProjectManifest, manifestNotFoundMessage, readManifestFile } from "../lib/manifest-path";
import { gatedToolPointer } from "../lib/tool-policy";
import { storeMdPath } from "../lib/session-paths";
import { listingStoreOf, parseStoreMdListing, type ListingStore } from "../lib/store-md-listing";
import { manifestRequestsOf } from "../lib/store-md-justifications";
import { fileSha256, storeMdLeftoversAcross } from "../lib/store-md-leftovers";
import { chromeManifestRequestsOf, localIcon } from "../lib/store-facts-local";
import { CONTENT_SCRIPT_SENTENCE, UNSAFE_EVAL_PHRASE, WASM_GRANT, WASM_POLICY, WASM_POLICY_BLOCK, WASM_POLICY_KEY, WASM_WARNING_PREFIX, needsWasmGrant, wasmEvidence, wasmPolicyOf, wasmSignIn, type WasmSeen } from "../lib/wasm-policy";
import { ADMIN_INSTALL_ONLY_KEY, ENTERPRISE_CHANNEL_SENTENCE, adminInstallOnlyOf, adminInstallOnlyTypeIssue, dataCollectionLines } from "../lib/firefox-enterprise";

const COMMAND = "extension_manifest_validate";

const CHROMIUM_ONLY_KEYS = [
  "version_name",
  "minimum_chrome_version",
  "key",
  "update_url",
  "offline_enabled",
  "side_panel",
  "cross_origin_embedder_policy",
  "cross_origin_opener_policy",
];

function geckoHasUserSurface(view: Record<string, unknown>): boolean {
  const overrides = view.chrome_url_overrides as Record<string, unknown> | undefined;
  const scripts = view.content_scripts;

  return Boolean(
    view.action || view.browser_action || view.page_action || view.sidebar_action ||
    view.options_ui || view.options_page || view.devtools_page || view.omnibox ||
    overrides?.newtab || (Array.isArray(scripts) && scripts.length > 0),
  );
}

const CHROME_DESKTOP_ONLY_KEYS = [
  "file_browser_handlers",
  "file_system_provider_capabilities",
  "input_components",
  "chrome_os_system_extension",
];

const KNOWN_PERMISSIONS = new Set<string>([
  "activeTab", "alarms", "background", "bookmarks", "browsingData",
  "certificateProvider", "clipboardRead", "clipboardWrite", "contentSettings",
  "contextMenus", "cookies", "debugger", "declarativeContent",
  "declarativeNetRequest", "declarativeNetRequestWithHostAccess",
  "declarativeNetRequestFeedback", "desktopCapture", "dns", "documentScan",
  "downloads", "downloads.open", "downloads.ui", "enterprise.deviceAttributes",
  "enterprise.hardwarePlatform", "enterprise.networkingAttributes",
  "enterprise.platformKeys", "favicon", "fileBrowserHandler",
  "fileSystemProvider", "fontSettings", "gcm", "geolocation", "history",
  "identity", "identity.email", "idle", "loginState", "management",
  "nativeMessaging", "notifications", "offscreen", "pageCapture", "power",
  "printerProvider", "printing", "printingMetrics", "privacy", "processes",
  "proxy", "readingList", "runtime", "scripting", "search", "sessions",
  "sidePanel", "storage", "system.cpu", "system.display", "system.memory",
  "system.storage", "tabCapture", "tabGroups", "tabs", "topSites", "tts",
  "ttsEngine", "unlimitedStorage", "vpnProvider", "wallpaper", "webAuthenticationProxy",
  "webNavigation", "webRequest", "webRequestBlocking", "webRequestAuthProvider",
  "browserSettings", "captivePortal", "contextualIdentities", "dns",
  "menus", "menus.overrideContext", "pkcs11", "theme", "webRequestFilterResponse",
]);

export const schema = {
  name: "extension_manifest_validate",
  description:
    "Validate manifest.json against each browser: per-browser errors, permissions the code calls but lacks, and buildBlocking errors. Answers valid, errors, warnings and browserSupport; extension_build refuses the same errors, and a theme manifest is extension_theme_verify's. Reads files only.",
  inputSchema: {
    type: "object" as const,
    properties: {
      manifest: {
        type: ["object", "string"],
        description: "The manifest object or JSON text; skips the checks that read files.",
      },
      manifestPath: {
        type: "string",
        description: "Path to manifest.json; or projectPath.",
      },
      projectPath: {
        type: "string",
        description:
          "Project root (manifest at root or src/).",
      },
      browsers: {
        type: "array",
        items: { type: "string" },
        default: ["chrome", "firefox", "edge"],
        description: "Browsers to validate against.",
      },
      browser: {
        type: "string",
        description:
          "One browser; alias for browsers:[browser].",
      },
      include: {
        type: "array",
        items: { type: "string", enum: ["similarTemplates", "storeReadiness"] },
        description: "similarTemplates adds up to five catalog templates with the same surfaces; storeReadiness adds the store listing lines.",
      },
    },
    required: [],
  },
};

const INLINE_SKIPPED_CHECKS = [
  ["referencedFiles", "the files the manifest names (icons, pages, scripts)"],
  ["webAccessibleResourceFiles", "the web_accessible_resources files"],
  ["defaultLocaleCatalog", "the default_locale catalog"],
  ["sourceApiScan", "the source scan for chrome.* calls a permission is missing for"],
  ["wasmSourceEvidence", "the WebAssembly evidence in the source"],
  ["droppedRuntimePages", "the pages a browser's build drops while code opens them"],
] as const;

const INLINE_SKIPPED_WARNING = `Only the manifest was sent, so these checks that read the project's files were skipped: ${INLINE_SKIPPED_CHECKS.map(([, said]) => said).join("; ")}. Pass manifestPath or projectPath to run them.`;

function inlineManifest(raw: unknown): { ok: true; manifest: Record<string, unknown> } | { ok: false; message: string } {
  let parsed = raw;

  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, message: "manifest is not valid JSON text." };
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, message: "manifest has to be a JSON object, the content of manifest.json." };
  }

  return { ok: true, manifest: parsed as Record<string, unknown> };
}

function collectPathRefs(m: Record<string, unknown>): string[] {
  const refs: string[] = [];

  const push = (v: unknown) => {
    if (typeof v === "string") refs.push(v);
  };

  const action = (m.action || m.browser_action) as Record<string, unknown> | undefined;

  if (action) {
    push(action.default_popup);

    if (typeof action.default_icon === "string") push(action.default_icon);
    else if (action.default_icon)
      {Object.values(action.default_icon as Record<string, unknown>).forEach(push);}
  }

  const bg = m.background as Record<string, unknown> | undefined;

  if (bg) {
    push(bg.service_worker);
    push(bg.page);
    if (Array.isArray(bg.scripts)) bg.scripts.forEach(push);
  }

  if (m.icons) Object.values(m.icons as Record<string, unknown>).forEach(push);

  const cs = m.content_scripts as Array<Record<string, unknown>> | undefined;

  if (Array.isArray(cs)) {
    for (const c of cs) {
      if (Array.isArray(c.js)) c.js.forEach(push);
      if (Array.isArray(c.css)) c.css.forEach(push);
    }
  }

  push(m.options_page);
  const oui = m.options_ui as Record<string, unknown> | undefined;
  if (oui) push(oui.page);

  const sp = m.side_panel as Record<string, unknown> | undefined;
  if (sp) push(sp.default_path);

  const sa = m.sidebar_action as Record<string, unknown> | undefined;
  if (sa) push(sa.default_panel);

  const cuo = m.chrome_url_overrides as Record<string, unknown> | undefined;
  if (cuo) Object.values(cuo).forEach(push);

  const dnr = m.declarative_net_request as Record<string, unknown> | undefined;

  if (dnr && Array.isArray(dnr.rule_resources)) {
    for (const r of dnr.rule_resources) {
      if (r && typeof r === "object") push((r as Record<string, unknown>).path);
    }
  }

  const storage = m.storage as Record<string, unknown> | undefined;
  if (storage) push(storage.managed_schema);

  push(m.devtools_page);
  const pa = m.page_action as Record<string, unknown> | undefined;

  if (pa) {
    push(pa.default_popup);

    if (typeof pa.default_icon === "string") push(pa.default_icon);
    else if (pa.default_icon)
      {Object.values(pa.default_icon as Record<string, unknown>).forEach(push);}
  }

  return refs;
}

function collectWebAccessibleRefs(m: Record<string, unknown>): string[] {
  const refs: string[] = [];
  const war = m.web_accessible_resources;
  if (!Array.isArray(war)) return refs;

  for (const entry of war) {
    if (typeof entry === "string") refs.push(entry);
    else if (entry && typeof entry === "object") {
      const resources = (entry as Record<string, unknown>).resources;

      if (Array.isArray(resources)) {
        for (const r of resources) if (typeof r === "string") refs.push(r);
      }
    }
  }

  return refs;
}

function fileResolvesSomewhere(ref: string, roots: string[]): boolean {
  if (!ref || ref.includes("*") || /^(https?:|data:)/i.test(ref)) return true;

  const clean = cutAt(ref, "?#").replace(/^\.?\//, "");

  return roots.some((root) => {
    try {
      return fs.existsSync(path.resolve(root, clean));
    } catch {
      return false;
    }
  });
}

/* @invariant A KEY CHROMIUM REFUSES TO LOAD IS AN ERROR HERE, BEFORE ANY
 * BROWSER IS LAUNCHED, IN THE WORDS THE PLATFORM'S PREFLIGHT USES. Firefox
 * and Safari ignore a manifest key they do not know, so the build is green
 * and the extension still loads nowhere in the Chromium family. The rule is
 * `chromiumRefusedKeys`, the copy of the one the platform's Chrome and Edge
 * manifest-load checks run, read against each Chromium-family browser's own
 * view of the manifest. The key paths ride as `refusedKeys` beside the
 * browser's issues and at the top of the answer, the sentence is the
 * platform's ("refuses to load ..., so nobody can install it: ..."), and
 * extension_build for that browser refuses with the same paths.
 */
const CHROMIUM_LOAD_NAMES: Record<string, string> = { chrome: "Chrome", edge: "Microsoft Edge" };

function refusedToLoad(browser: string, view: Record<string, unknown>): { keys: string[]; issue: string } | null {
  const refused = chromiumRefusedKeys(view);
  if (!refused.length) return null;

  return {
    keys: refused.flatMap((entry) => entry.keys),
    issue: `${CHROMIUM_LOAD_NAMES[browser] ?? "Chromium"} refuses to load this manifest, so nobody can install the extension: ${refused.map((entry) => entry.reason).join("; ")}. Other browsers ignore these keys, which is why the build is green. Fix the manifest and validate again.`,
  };
}

interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  browserSupport: Record<string, { supported: boolean; issues: string[]; refusedKeys?: string[] }>;
  refusedKeys?: string[];
  similarTemplates?: Array<{ slug: string; surfaces: string[] }>;
  proposedGeckoId?: string;
}

const API_PERMISSION: Record<string, string> = {
  storage: "storage", webNavigation: "webNavigation", history: "history",
  cookies: "cookies", bookmarks: "bookmarks", alarms: "alarms",
  contextMenus: "contextMenus", notifications: "notifications",
  downloads: "downloads", webRequest: "webRequest", tabGroups: "tabGroups",
  topSites: "topSites", idle: "idle", management: "management",
  scripting: "scripting", declarativeNetRequest: "declarativeNetRequest",
  sessions: "sessions", proxy: "proxy", tts: "tts", pageCapture: "pageCapture",
  desktopCapture: "desktopCapture", debugger: "debugger", geolocation: "geolocation",
};
const API_GRANTS: Record<string, string[]> = {
  declarativeNetRequest: ["declarativeNetRequest", "declarativeNetRequestWithHostAccess"],
};
const API_SUPPLEMENTS: Record<string, { permission: string; unlocks: string }> = {
  declarativeNetRequest: {
    permission: "declarativeNetRequestFeedback",
    unlocks: "getMatchedRules and onRuleMatchedDebug",
  },
};

function grantsFor(api: string): string[] {
  return API_GRANTS[api] ?? [API_PERMISSION[api]];
}

function isGranted(declared: Set<string>, api: string): boolean {
  return grantsFor(api).some((p) => declared.has(p));
}

function grantPhrase(api: string): string {
  return grantsFor(api).map((p) => `"${p}"`).join(" or ");
}

const PERMISSION_KEYS = ["permissions", "optional_permissions"];

function permissionGapReason(manifest: Record<string, unknown>, browser: string, api: string): string {
  const grants = grantsFor(api);
  const baseOf = (key: string): string => key.slice(key.indexOf(":") + 1);
  const keys = Object.keys(manifest).filter((key) => PERMISSION_KEYS.includes(baseOf(key)));
  const holders = keys.filter((key) => {
    const list = manifest[key];

    return Array.isArray(list) && grants.some((grant) => list.includes(grant));
  });
  const readHere = (base: string): string | undefined =>
    keys.find((key) => key !== base && baseOf(key) === base && engineManifestView({ [key]: ["probe"] }, browser)[base] !== undefined);
  const replaced = PERMISSION_KEYS.find((base) => holders.includes(base) && readHere(base));
  const fixKey = readHere(replaced ?? "permissions") ?? "permissions";
  const fix = `to grant it here, add ${grantPhrase(api)} to "${fixKey}"`;

  if (replaced) {
    return `"${replaced}" lists it, but "${fixKey}" replaces "${replaced}" for ${browser} and does not list it; ${fix}`;
  }

  const elsewhere = holders.filter((key) => key.includes(":"));

  return elsewhere.length
    ? `it is declared only under ${elsewhere.map((key) => `"${key}"`).join(" and ")}, which ${browser} does not read; ${fix}`
    : `it is declared for another target only; ${fix}`;
}

function supplementNote(declared: Set<string>, api: string, ns: string): string {
  const s = API_SUPPLEMENTS[api];

  if (!s || !declared.has(s.permission)) return "";

  return ` "${s.permission}" alone does not expose ${ns}.${api}; it only unlocks ${s.unlocks} next to one of them.`;
}

const HARD_APIS = new Set([
  "history", "cookies", "bookmarks", "webNavigation", "downloads",
  "webRequest", "topSites", "management", "tabGroups", "sessions", "proxy",
  "debugger", "pageCapture", "desktopCapture",
]);

const SCAN_FILE_CAP = 300;

function scanApiUsage(
  roots: string[],
  excluded: string[] = [],
): { used: Set<string>; sources: Map<string, string>; filesRead: number; capped: boolean; unreadable: string[]; wasm: WasmSeen } {
  const wasm: WasmSeen = { files: [], references: [] };
  const used = new Set<string>();
  const sources = new Map<string, string>();
  const unreadable: string[] = [];
  const skip = new Set(excluded.map((d) => path.resolve(d)));
  const seen = new Set<string>();
  let filesRead = 0;
  let capped = false;

  const walk = (dir: string, depth: number): void => {
    if (depth > 6 || capped) return;
    if (skip.has(path.resolve(dir))) return;

    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const files = entries.filter((e) => !e.isDirectory() && /\.(js|mjs|cjs|ts|tsx|jsx|svelte|vue)$/.test(e.name));

    for (const e of entries) {
      const full = path.join(dir, e.name);

      if (!e.isDirectory() && e.name.endsWith(".wasm") && !wasm.files.includes(full)) wasm.files.push(full);
    }

    const dirs = entries
      .filter((e) => e.isDirectory() && e.name !== "node_modules" && e.name !== "dist" && !e.name.startsWith("."))
      .sort((a, b) => (a.name === "src" ? -1 : b.name === "src" ? 1 : a.name.localeCompare(b.name)));

    for (const e of files) {
      const full = path.join(dir, e.name);
      if (seen.has(full)) continue;

      seen.add(full);

      if (filesRead >= SCAN_FILE_CAP) {
        capped = true;

        return;
      }

      filesRead++;
      let src: string;

      try {
        src = fs.readFileSync(full, "utf8");
      } catch {
        unreadable.push(full);
        continue;
      }

      const sign = wasmSignIn(src);

      if (sign) wasm.references.push({ file: full, sign });

      const re = /\b(?:chrome|browser)\.(\w+)/g;
      const read = resolveNamespaceAliases(src).source;
      let m: RegExpExecArray | null;

      while ((m = re.exec(read))) {
        if (!API_PERMISSION[m[1]]) continue;

        used.add(m[1]);
        sources.set(full, src);
      }
    }

    for (const e of dirs) walk(path.join(dir, e.name), depth + 1);
  };

  for (const root of new Set(roots)) walk(root, 0);

  return { used, sources, filesRead, capped, unreadable, wasm };
}

const DEFAULT_BROWSERS = ["chrome", "firefox", "edge"];
const DEFAULT_TARGET = "chrome";
const KNOWN_TARGETS = [...CHROMIUM_FAMILY, ...GECKO_FAMILY, ...WEBKIT_FAMILY];

function storeMdReadiness(projectRoot: string, roots: string[], manifest: Record<string, unknown>, chromiumManifest: Record<string, unknown>, browsers: string[]): string[] {
  let content: string;

  try {
    content = fs.readFileSync(storeMdPath(projectRoot), "utf8");
  } catch {
    return [];
  }

  const stores = [...new Set(browsers.map(listingStoreOf))].filter((store): store is ListingStore => store !== null);
  const declared = (chromiumManifest.icons as Record<string, unknown> | undefined)?.["128"];
  const iconFile = typeof declared === "string" ? roots.map((root) => path.resolve(root, declared)).find((file) => fs.existsSync(file)) : undefined;
  const sha256 = iconFile ? fileSha256(iconFile) : null;

  try {
    return storeMdLeftoversAcross(parseStoreMdListing(content), stores, manifestRequestsOf(manifest), sha256 && iconFile ? { sha256, file: path.relative(projectRoot, iconFile) } : null);
  } catch {
    return [];
  }
}

/* @invariant A PROJECT'S LISTING LINES READ WHAT THE STORE RECEIVES. With a
 * projectPath the justification and placeholder icon lines take the manifest
 * and icon from the same readers the store preflight and the listing upload
 * use (chromeManifestRequestsOf, localIcon), so right after a production
 * build, dist/ or build/, every answer names the built folder (ledger 1917).
 */
export function storeListingLines(projectPath: string, browsers: string[]): string[] {
  let content: string;

  try {
    content = fs.readFileSync(storeMdPath(projectPath), "utf8");
  } catch {
    return [];
  }

  const stores = [...new Set(browsers.map(listingStoreOf))].filter((store): store is ListingStore => store !== null);

  const iconOf = (store: ListingStore) => {
    const read = localIcon(projectPath, store);

    return "icon" in read ? { sha256: read.icon.sha256, file: read.origin.file } : null;
  };

  try {
    return storeMdLeftoversAcross(parseStoreMdListing(content), stores, chromeManifestRequestsOf(projectPath), iconOf);
  } catch {
    return [];
  }
}

export async function handler(args: {
  manifest?: Record<string, unknown> | string;
  manifestPath?: string;
  projectPath?: string;
  browser?: string;
  browsers?: string[];
  include?: string[];
}): Promise<string> {
  if (!args.browsers && typeof (args as { browser?: string }).browser === "string") {
    args = { ...args, browsers: [(args as { browser: string }).browser] };
  }

  const wantsSimilar = Array.isArray(args.include) && args.include.includes("similarTemplates");
  const wantsStore = Array.isArray(args.include) && args.include.includes("storeReadiness");
  const storeReadiness: string[] = [];
  const explicitBrowsers = Array.isArray(args.browsers) && args.browsers.length > 0;
  const browsers = explicitBrowsers ? (args.browsers as string[]) : DEFAULT_BROWSERS;
  const unknownTargets = browsers.filter((b) => !KNOWN_TARGETS.includes(b));

  if (unknownTargets.length) {
    const errors = unknownTargets.map((b) => {
      const guess = KNOWN_TARGETS.find((k) => k === String(b).toLowerCase());

      return `"${b}" is not a known browser target${guess ? ` (did you mean "${guess}"?)` : ""}. Known targets: ${KNOWN_TARGETS.join(", ")}.`;
    });

    return envelope({
      ok: false,
      command: COMMAND,
      status: "unknown-browser",
      error: { code: "E_BAD_REQUEST", message: errors[0] },
      value: { valid: false, errors, browserSupport: {} },
      warnings: [],
    });
  }

  const result: ValidationResult = {
    valid: true,
    errors: [],
    warnings: [],
    browserSupport: {},
  };

  const inline = args.manifest !== undefined;

  if (inline && (args.manifestPath || args.projectPath)) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        message: "Pass manifest, manifestPath or projectPath, one of them: manifest is validated without files and a path reads them, so nothing was validated.",
      },
      hint: "Drop manifest to validate the project's files, or drop the path to validate the manifest alone, and call again.",
      value: { valid: false, errors: [], browserSupport: {} },
      warnings: [],
    });
  }

  const manifestPath = inline
    ? null
    : args.manifestPath ?? (args.projectPath ? findProjectManifest(args.projectPath) : null);

  if (!manifestPath && !inline) {
    const errors = [
      args.projectPath
        ? manifestNotFoundMessage(args.projectPath)
        : "Pass manifestPath (path to manifest.json), projectPath (project root) or manifest (the manifest itself).",
    ];

    return envelope({
      ok: false,
      command: COMMAND,
      status: "manifest-not-found",
      error: { code: "E_MANIFEST_NOT_FOUND", message: errors[0] },
      value: {
        valid: false,
        errors,
        browserSupport: {},
      },
      warnings: [],
    });
  }

  const manifestRead = manifestPath
    ? readManifestFile(manifestPath, args.projectPath)
    : (() => {
        const read = inlineManifest(args.manifest);

        return read.ok
          ? { ok: true as const, manifest: read.manifest }
          : { ok: false as const, kind: "unreadable" as const, message: read.message, hint: "Pass the content of manifest.json as an object or as its JSON text, and call again." };
      })();

  if (!manifestRead.ok) {
    const refused = manifestRead.kind === "refused";
    const errors = [refused ? manifestRead.message : `Cannot read manifest: ${manifestRead.message}`];

    return envelope({
      ok: false,
      command: COMMAND,
      status: refused ? "manifest-path-refused" : "manifest-unreadable",
      error: { code: refused ? "E_BAD_REQUEST" : "E_BAD_MANIFEST", message: errors[0] },
      hint: manifestRead.hint,
      value: {
        valid: false,
        errors,
        browserSupport: {},
      },
      warnings: [],
    });
  }

  const manifest = manifestRead.manifest as Record<string, unknown>;

  if (inline) result.warnings.push(INLINE_SKIPPED_WARNING);

  if (!manifest.name) {
    result.errors.push("Missing required field: name");
  }

  if (!manifest.version) {
    result.errors.push(
      'Missing field: version. Chrome refuses to load a manifest without it ("Required value \'version\' is missing"), and every store upload needs it.',
    );
  }

  const chromiumManifest = engineManifestView(manifest, "chrome");

  const manifestDir = manifestPath ? path.dirname(path.resolve(manifestPath)) : "";
  const projectRoot =
    path.basename(manifestDir) === "src" ? path.dirname(manifestDir) : manifestDir;
  const roots = manifestPath
    ? [
        manifestDir,
        path.join(manifestDir, "src"),
        ...(projectRoot !== manifestDir ? [projectRoot] : []),
        path.join(manifestDir, "public"),
        path.join(projectRoot, "public"),
      ]
    : [];
  const effectiveByBrowser = new Map<string, Record<string, unknown>>();

  for (const b of browsers) {
    effectiveByBrowser.set(b, engineManifestView(manifest, b));
  }

  const missingRefs = new Map<string, string[]>();
  const missingWar = new Map<string, string[]>();

  for (const [b, view] of manifestPath ? effectiveByBrowser : []) {
    for (const ref of new Set(collectPathRefs(view))) {
      if (fileResolvesSomewhere(ref, roots)) continue;

      missingRefs.set(ref, [...(missingRefs.get(ref) ?? []), b]);
    }

    for (const ref of new Set(collectWebAccessibleRefs(view))) {
      if (fileResolvesSomewhere(ref, roots)) continue;

      missingWar.set(ref, [...(missingWar.get(ref) ?? []), b]);
    }
  }

  for (const [ref, where] of missingRefs) {
    result.errors.push(
      `Referenced file "${ref}" was not found near the manifest (${where.join(", ")} view). extension_build fails on this dangling reference.`,
    );
  }

  for (const [ref, where] of missingWar) {
    result.warnings.push(
      `web_accessible_resources names "${ref}", which was not found near the manifest (${where.join(", ")} view). The build ships without it and the browser answers 404 when the extension or a page asks for it.`,
    );
  }

  const defaultLocale = manifest.default_locale;

  if (manifestPath && typeof defaultLocale === "string" && defaultLocale) {
    const hasCatalog = roots.some((root) =>
      fs.existsSync(
        path.resolve(root, "_locales", defaultLocale, "messages.json"),
      ),
    );

    if (!hasCatalog) {
      result.errors.push(
        `default_locale "${defaultLocale}" is declared but _locales/${defaultLocale}/messages.json was not found. The build fails on this; add the catalog or remove default_locale.`,
      );
    }
  }

  const iconMap = chromiumManifest.icons as Record<string, unknown> | undefined;

  if (!iconMap || typeof iconMap["128"] !== "string") {
    storeReadiness.push(
      `No 128x128 icon declared ("128" key in icons). The Chrome Web Store requires one for a store listing, and Edge Add-ons expects it too. ${icon128Fix(manifestPath ? path.resolve(manifestPath) : null)}`,
    );
  }

  if (manifestPath) storeReadiness.push(...(args.projectPath && !args.manifestPath ? storeListingLines(args.projectPath, browsers) : storeMdReadiness(projectRoot, roots, manifest, chromiumManifest, browsers)));

  const declaredPermSet = new Set<string>();

  for (const view of [chromiumManifest, ...effectiveByBrowser.values()]) {
    for (const p of [
      ...((view.permissions as string[] | undefined) ?? []),
      ...((view.optional_permissions as string[] | undefined) ?? []),
    ]) {
      if (typeof p === "string") declaredPermSet.add(p);
    }
  }

  const scan = scanApiUsage(
    roots,
    roots.map((r) => path.join(r, "extensions")),
  );
  const usedApis = scan.used;

  const usesByApi = new Map<string, ApiUse[]>();

  const usesOf = (api: string): ApiUse[] => {
    let uses = usesByApi.get(api);

    if (!uses) {
      uses = [...scan.sources].flatMap(([file, src]) => apiUsesIn(path.relative(projectRoot, file) || file, src, api));
      usesByApi.set(api, uses);
    }

    return uses;
  };

  let chromePromiseUses: ChromePromiseUse[] | undefined;

  const chromePromiseUsesOnce = (): ChromePromiseUse[] => {
    chromePromiseUses ??= [...scan.sources].flatMap(([file, src]) => chromePromiseUsesIn(path.relative(projectRoot, file) || file, src));

    return chromePromiseUses;
  };

  let executeScriptSites: string[] | undefined;

  const executeScriptFallbacks = (): string[] => {
    executeScriptSites ??= [...scan.sources].flatMap(([file, src]) =>
      src.split("\n").flatMap((text, index) => (/\b(?:chrome|browser)\.tabs\.executeScript\s*\(/.test(text) ? [`${path.relative(projectRoot, file) || file}:${index + 1}`] : [])),
    );

    return executeScriptSites;
  };

  if (scan.capped) {
    result.warnings.push(
      `The permission scan read ${scan.filesRead} source files and stopped at its cap, so files it did not reach were not checked for undeclared chrome.* APIs. Validate a narrower projectPath, or move unrelated code out of the manifest's tree.`,
    );
  }

  if (scan.unreadable.length) {
    result.warnings.push(
      `${scan.unreadable.length} source file${scan.unreadable.length === 1 ? "" : "s"} could not be read and ${scan.unreadable.length === 1 ? "was" : "were"} not scanned for undeclared APIs: ${scan.unreadable.slice(0, 5).map((f) => path.relative(projectRoot, f)).join(", ")}${scan.unreadable.length > 5 ? ", ..." : ""}.`,
    );
  }

  for (const api of usedApis) {
    const perm = API_PERMISSION[api];
    if (isGranted(declaredPermSet, api)) continue;

    const base = `Code calls chrome.${api} but "${perm}" is not in permissions`;
    const note = supplementNote(declaredPermSet, api, "chrome");

    if (HARD_APIS.has(api)) {
      result.warnings.push(
        `${base}; chrome.${api} is undefined without it and the call crashes its context at runtime. Found by a text search over the project's source files (comments and strings count), so confirm the call is live before adding ${grantPhrase(api)}.${note}`,
      );
    } else {
      result.warnings.push(
        `${base}; it may be undefined at runtime, add ${grantPhrase(api)} if you use it.${note}`,
      );
    }
  }

  const wasmLacking: string[] = [];
  const wasmUnsafe: string[] = [];
  let wasmPolicyHeld = false;

  for (const [b, view] of effectiveByBrowser) {
    if (!needsWasmGrant(view)) continue;

    const read = wasmPolicyOf(view);

    if (read.unsafeEval) wasmUnsafe.push(b);
    else if (!read.granted) {
      wasmLacking.push(b);
      wasmPolicyHeld ||= read.policy !== null;
    }
  }

  const wasmSeen = wasmLacking.length && manifestPath ? wasmEvidence(projectRoot, scan.wasm) : [];

  if (wasmUnsafe.length) {
    result.warnings.push(
      `${wasmUnsafe.join(", ")}: ${UNSAFE_EVAL_PHRASE}, and Manifest V3 permits only 'self', 'none' and ${WASM_GRANT} in script-src. For WebAssembly write ${WASM_GRANT} in its place; otherwise remove it.`,
    );
  }

  if (wasmSeen.length) {
    result.warnings.push(
      `${WASM_WARNING_PREFIX}${wasmSeen.join("; ")}, and the ${wasmLacking.join(", ")} manifest has no ${WASM_GRANT} in ${WASM_POLICY_KEY}, so extension pages and the background service worker or script cannot compile it. ${wasmPolicyHeld ? `Add ${WASM_GRANT} to script-src in ${WASM_POLICY_KEY} ("${WASM_POLICY}")` : `Add ${WASM_POLICY_BLOCK} to the manifest`}. ${CONTENT_SCRIPT_SENTENCE} Found by a file and text search, so confirm the module is loaded.`,
    );
  }

  if (!chromiumManifest.manifest_version) {
    result.errors.push(
      'Missing manifest_version. Use "chromium:manifest_version": 3 and "firefox:manifest_version": 2 for cross-browser support.',
    );
  } else if (
    chromiumManifest.manifest_version !== 2 &&
    chromiumManifest.manifest_version !== 3
  ) {
    result.errors.push(
      `manifest_version must be 2 or 3, got ${JSON.stringify(chromiumManifest.manifest_version)}. No browser installs this manifest.`,
    );
  }

  const declaredPerms = [
    ...((chromiumManifest.permissions as string[] | undefined) ?? []),
    ...((chromiumManifest.optional_permissions as string[] | undefined) ?? []),
  ].filter((p) => typeof p === "string");

  for (const perm of declaredPerms) {
    if (perm.includes("://") || perm.includes("*") || perm === "<all_urls>") {
      continue;
    }

    const prefixed = /^([a-z-]+):(.+)$/.exec(perm);

    if (prefixed && KNOWN_PERMISSIONS.has(prefixed[2])) {
      result.warnings.push(
        `"${perm}" in permissions is not a permission name: a browser prefix goes on the key, not on an item. Write "${prefixed[1]}:permissions": ["${prefixed[2]}"] (a prefixed key replaces "permissions" for that browser, so list there every permission that browser needs).`,
      );
    } else if (!KNOWN_PERMISSIONS.has(perm)) {
      result.warnings.push(
        `Unrecognized permission "${perm}", check for a typo (host/match patterns belong in host_permissions, not permissions).`,
      );
    }
  }

  for (const browser of browsers) {
    const isChromium = isChromiumFamily(browser);
    const isFirefox = isGeckoFamily(browser);
    const effective =
      effectiveByBrowser.get(browser) ?? engineManifestView(manifest, browser);
    const issues: string[] = [];

    /* @invariant
     * The Chromium view already resolves chromium: keys at any nesting, so a
     * manifest that ships its own service worker or action is not told to port.
     */
    const chromiumBg = chromiumManifest.background as Record<string, unknown> | undefined;
    const chromiumHasWorker = typeof chromiumBg?.service_worker === "string";
    const firefoxBg = effective.background as Record<string, unknown> | undefined;
    const firefoxScriptsOnly = Array.isArray(firefoxBg?.scripts) && !chromiumHasWorker;

    if (isFirefox && (effective.manifest_version as number) === 2) {
      const porting: string[] = [];

      if (firefoxScriptsOnly)
        {porting.push("background.scripts to a single chromium:service_worker");}

      if (effective.browser_action && !chromiumManifest.action)
        {porting.push("browser_action to chromium:action");}

      if (
        Array.isArray(effective.web_accessible_resources) &&
        effective.web_accessible_resources.some((e) => typeof e === "string")
      )
        {porting.push("web_accessible_resources strings to [{resources, matches}] objects");}

      const perms2 = (effective.permissions as string[] | undefined) ?? [];

      if (perms2.some((p) => typeof p === "string" && (p.includes("://") || p === "<all_urls>")))
        {porting.push("host patterns out of permissions into host_permissions");}

      if (perms2.includes("webRequestBlocking"))
        {porting.push("webRequestBlocking to declarativeNetRequest rules");}

      if (porting.length) {
        result.warnings.push(
          `${browser} stays on Manifest V2 here, and Firefox still runs it. To also target Chromium, which only loads MV3, the keys to port are: ${porting.join("; ")}. Keep both by prefixing the Chromium variants with chromium:.`,
        );
      }
    }

    if (isFirefox && (effective.manifest_version as number) === 3 && firefoxScriptsOnly) {
      result.warnings.push(
        `${browser}: background.scripts is declared and no service worker for Chromium. Firefox MV3 runs it, but Chromium MV3 only runs background.service_worker; to also target Chromium, declare chromium:service_worker next to firefox:scripts.`,
      );
    }

    if (isChromium) {
      const mv = effective.manifest_version as number;

      if (mv && mv < 3) {
        issues.push(
          "Manifest V2 is deprecated on Chromium. Use chromium:manifest_version: 3.",
        );
      }

      if (effective.side_panel) {
        const perms = (effective.permissions ?? []) as string[];

        if (!perms.includes("sidePanel")) {
          issues.push(
            'Side panel declared but "sidePanel" permission is missing.',
          );
        }
      }

      issues.push(...chromeThemeRefusalLines(effective.theme).map((line) => `${line}.`));

      if (manifest["firefox:browser_action"] && !effective.action) {
        result.warnings.push(
          `${browser}: firefox:browser_action is declared and no action for Chromium, so the ${browser} build ships no toolbar action; Chromium MV3 reads "action" (chromium:action). The build itself is not refused.`,
        );
      }

      if (browser === "edge") {
        for (const key of CHROME_DESKTOP_ONLY_KEYS) {
          if (effective[key] !== undefined) {
            result.warnings.push(
              `Manifest key "${key}" works on Chrome but is inert on Edge (it is a Chrome-only surface). The edge build ships it as a no-op; move it under "chrome:${key}" (the engine applies a chrome: key to Chrome only, while chromium: covers Edge too), or remove it.`,
            );
          }
        }
      }
    }

    if (isFirefox) {
      const contentScripts = effective.content_scripts as
        | Array<Record<string, unknown>>
        | undefined;

      if (contentScripts?.some((cs) => cs.world === "MAIN")) {
        const note =
          'content_scripts.world: "MAIN" needs Firefox 128 or later (earlier Firefox runs the script in the isolated world). If you depend on it, set browser_specific_settings.gecko.strict_min_version to "128.0".';

        if (!result.warnings.includes(note)) {
          result.warnings.push(note);
        }
      }

      const sidePanelPath = (chromiumManifest.side_panel as Record<string, unknown> | undefined)?.default_path;
      const unprefixedSidePanel = typeof (manifest.side_panel as Record<string, unknown> | undefined)?.default_path === "string";

      if (chromiumManifest.side_panel && !effective.sidebar_action) {
        if (unprefixedSidePanel && typeof sidePanelPath === "string") {
          result.warnings.push(
            `${browser}: side_panel is folded into sidebar_action by the engine for Gecko builds, so the ${browser} build ships the sidebar at ${sidePanelPath}. Declare firefox:sidebar_action to shape it yourself, or prefix the key chromium:side_panel to leave Firefox without one.`,
          );
        } else {
          result.warnings.push(
            `${browser}: chromium:side_panel is declared and no firefox:sidebar_action, so the ${browser} build ships without a sidebar. Firefox uses sidebar_action.`,
          );
        }
      }

      const chromiumOverrides = (chromiumManifest.chrome_url_overrides ?? {}) as Record<string, unknown>;
      const chromiumOnlyPages = ["history", "bookmarks"].filter((page) => typeof chromiumOverrides[page] === "string");

      if (chromiumOnlyPages.length) {
        const pages = chromiumOnlyPages.map((page) => `chrome_url_overrides.${page}`).join(" and ");

        if (!geckoHasUserSurface(effective)) {
          result.warnings.push(
            `${browser}: ${pages} is Chromium-only (Firefox overrides only newtab) and is this manifest's only page, so the ${browser} build installs with no UI and does nothing there. Give Firefox a surface of its own (firefox:browser_action, firefox:sidebar_action or a newtab override), or pass browsers: ["chrome", "edge"] if the extension is Chromium-only.`,
          );
        } else if (effective.chrome_url_overrides) {
          result.warnings.push(
            `${browser}: ${pages} is Chromium-only (Firefox overrides only newtab), so the ${browser} build ignores it. Move it under "chromium:chrome_url_overrides".`,
          );
        }
      }

      const bss = effective.browser_specific_settings as
        | Record<string, unknown>
        | undefined;
      const geckoId = (bss?.gecko as Record<string, unknown> | undefined)?.id;

      const dataCollection = (bss?.gecko as Record<string, unknown> | undefined)
        ?.data_collection_permissions;

      for (const line of dataCollectionLines(effective)) {
        if (!storeReadiness.includes(line)) storeReadiness.push(line);
      }

      if (typeof geckoId !== "string" || !geckoId) {
        const proposed = proposedGeckoId(manifest, effective, manifestPath);
        const line = explicitBrowsers
          ? geckoIdWarning(proposed)
          : `If this extension ships to Firefox: ${geckoIdWarning(proposed).replace(/^Firefox: /, "")} No browsers were named, so this call checked chrome, firefox and edge; pass browsers: ["chrome", "edge"] to validate for Chromium only.`;

        result.proposedGeckoId = proposed.id;

        if (!result.warnings.includes(line)) result.warnings.push(line);
      }

      const gecko = bss?.gecko as Record<string, unknown> | undefined;
      const minVersion = gecko?.strict_min_version;
      const minMajor = typeof minVersion === "string" ? Number.parseInt(minVersion, 10) : Number.NaN;
      const androidMin = (bss?.gecko_android as Record<string, unknown> | undefined)?.strict_min_version;
      const androidMajor = typeof androidMin === "string" ? Number.parseInt(androidMin, 10) : Number.NaN;

      /* @invariant
       * Measured with the bundled addons-linter (2026-10-09): no minimum at
       * all draws nothing, a minimum below 140 draws the unsupported-key
       * warning, and 140 or 141 without a gecko_android minimum of 142 draws
       * the Android one.
       */
      if (dataCollection && typeof dataCollection === "object" && Number.isFinite(minMajor)) {
        if (minMajor < 140) {
          result.warnings.push(
            `Firefox: data_collection_permissions is read by Firefox 140 and later, and strict_min_version is "${minVersion}", so Mozilla's linter reports the key as unsupported. Raise firefox:browser_specific_settings.gecko.strict_min_version to "140.0", or remove it.`,
          );
        } else if (minMajor < 142 && !(androidMajor >= 142)) {
          result.warnings.push(
            `Firefox: strict_min_version "${minVersion}" covers data_collection_permissions on desktop, but Firefox for Android reads it from 142, so Mozilla's linter warns for Android. Add firefox:browser_specific_settings.gecko_android.strict_min_version "142.0".`,
          );
        }
      }

      const adminInstallOnly = adminInstallOnlyOf(effective);
      const adminInstallOnlyIssue = adminInstallOnlyTypeIssue(adminInstallOnly);

      if (adminInstallOnlyIssue) {
        issues.push(adminInstallOnlyIssue);
      } else if (adminInstallOnly === true) {
        result.warnings.push(`Firefox: ${ENTERPRISE_CHANNEL_SENTENCE}`);
      } else if (adminInstallOnly === false) {
        result.warnings.push(
          `Firefox: ${ADMIN_INSTALL_ONLY_KEY} is false, and Mozilla's linter (addons-linter 10.15.0, measured 2026-11-11) refuses a listed or unlisted upload that carries the key at all (ADMIN_INSTALL_ONLY_PROP_RESERVED). Remove it; only an enterprise version sets it, to true.`,
        );
      }

      for (const key of CHROMIUM_ONLY_KEYS) {
        if (effective[key] !== undefined) {
          if (key === "side_panel" && unprefixedSidePanel) continue;

          result.warnings.push(
            `Firefox: manifest key "${key}" is Chromium-only and is ignored or refused by Firefox. Move it under "chromium:${key}".`,
          );
        }
      }

      const warEntries = effective.web_accessible_resources;

      if (
        Array.isArray(warEntries) &&
        warEntries.some(
          (entry) =>
            entry &&
            typeof entry === "object" &&
            (entry as Record<string, unknown>).extension_ids !== undefined,
        )
      ) {
        result.warnings.push(
          'Firefox: web_accessible_resources[].extension_ids is Chromium-only; Firefox accepts only "matches" there.',
        );
      }

      const bg = effective.background as Record<string, unknown> | undefined;

      if (bg) {
        if (bg.service_worker && !bg.scripts) {
          result.warnings.push(
            `${browser}: background.service_worker is declared and no firefox:background.scripts; the engine rewrites it to scripts: ["${String(bg.service_worker)}"] for Gecko builds, so the build is sound. Declare firefox:background.scripts to shape the Firefox background yourself.`,
          );
        }
      }
    }

    const effectivePerms = new Set<string>(
      [
        ...((effective.permissions as string[] | undefined) ?? []),
        ...((effective.optional_permissions as string[] | undefined) ?? []),
      ].filter((p) => typeof p === "string"),
    );

    for (const api of usedApis) {
      if (isGranted(effectivePerms, api)) continue;

      if (!isGranted(declaredPermSet, api)) continue;

      const ns = isFirefox ? "browser" : "chrome";
      const where = (uses: ApiUse[]): string =>
        uses.slice(0, 5).map((use) => `${use.file}:${use.line}`).join(", ") + (uses.length > 5 ? `, and ${uses.length - 5} more` : "");
      const named = (uses: ApiUse[]): string =>
        [...new Set(uses.map((use) => use.namespace))].map((namespace) => `${namespace}.${api}`).join(" and ");
      const uses = usesOf(api);
      const guarded = uses.filter((use) => use.guarded);
      const unproven = uses.filter((use) => !use.guarded && use.checked);
      const unguarded = uses.filter((use) => !use.guarded && !use.checked);
      const gap = `the ${browser} build's permissions do not include ${grantPhrase(api)} (${permissionGapReason(manifest, browser, api)})`;
      const gapSentence = `${gap[0].toUpperCase()}${gap.slice(1)}`;
      const menusNote =
        isFirefox && api === "contextMenus" && effectivePerms.has("menus")
          ? ` In Firefox "menus" grants browser.menus alone, and browser.contextMenus needs "contextMenus".`
          : "";

      if (!uses.length) {
        result.warnings.push(
          `${browser}: the source names ${ns}.${api} but never reads a member through it (only presence checks or bare references), and ${gap}. Grant ${grantPhrase(api)} to this target if that code should use it there.${menusNote}`,
        );
      }

      const fallback = guarded.length && isFirefox && api === "scripting" && (effective.manifest_version as number) === 2 ? executeScriptFallbacks() : [];

      if (fallback.length) {
        result.warnings.push(
          `${browser}: ${named(guarded)} at ${where(guarded)} is guarded, and Firefox Manifest V2 has no scripting API, so that branch is skipped there and the tabs.executeScript fallback at ${fallback.slice(0, 5).join(", ")} runs instead. Nothing is needed for ${browser}: "scripting" grants nothing on Manifest V2.`,
        );
      } else if (guarded.length) {
        result.warnings.push(
          `${browser}: ${named(guarded)} at ${where(guarded)} is guarded: runs only where ${named(guarded)} exists. ${gapSentence}, so on ${browser} that code is skipped; grant ${grantPhrase(api)} to this target if it should run there.${menusNote}`,
        );
      }

      if (unproven.length) {
        const root = unproven[0].namespace;
        result.warnings.push(
          `${browser}: ${named(unproven)} at ${where(unproven)} may run unguarded: the file checks for ${root}.${api} elsewhere, but that check could not be tied to this call. ${gapSentence}, so the call crashes on ${browser} if it runs there. Keep it behind the check (if (${root}.${api}) { ... } or ${root}.${api}?.method(...)), or grant ${grantPhrase(api)} to this target too.${menusNote}`,
        );
      }

      if (unguarded.length) {
        const root = unguarded[0].namespace;
        issues.push(
          `Code calls ${named(unguarded)} at ${where(unguarded)} but ${gap}. An unguarded call crashes this target at runtime. Guard it (${root}.${api}?.method(...), if (${root}.${api}), typeof ${root}.${api} !== "undefined", or '${api}' in ${root}), or grant ${grantPhrase(api)} to this target too.${menusNote}`,
        );
      }
    }

    if (isFirefox && (effective.manifest_version as number) === 2) {
      const promised = chromePromiseUsesOnce();

      if (promised.length) {
        const at = promised.slice(0, 5).map((use) => `${use.call} at ${use.file}:${use.line}`).join(", ") + (promised.length > 5 ? `, and ${promised.length - 5} more` : "");
        result.warnings.push(
          `${browser}: this target builds as manifest_version 2, where chrome.* takes callbacks and returns undefined, so awaiting it or calling .then on it fails at run time: ${at}. Call browser.* there (it returns promises), or bind const api = globalThis.browser ?? chrome and await api.*.`,
        );
      }
    }

    if (WEBKIT_FAMILY.has(browser)) {
      result.warnings.push(
        `${browser}: checked as its Chromium source manifest only; Safari-specific rules (the Xcode conversion) are not checked here.`,
      );
    }

    if (explicitBrowsers && manifestPath) {
      for (const page of droppedRuntimePages(projectRoot, browser, null, manifest)) result.warnings.push(page.say);
    }

    const refused = isChromium ? refusedToLoad(browser, effective) : null;

    if (refused) {
      issues.push(refused.issue);
      result.refusedKeys = [...new Set([...(result.refusedKeys ?? []), ...refused.keys])];
    }

    result.browserSupport[browser] = {
      supported: issues.length === 0,
      issues,
      ...(refused ? { refusedKeys: refused.keys } : {}),
    };

    if (issues.length) {
      result.valid = false;
    }
  }

  const surfaces: string[] = [];
  if (chromiumManifest.content_scripts) surfaces.push("content");

  if (chromiumManifest.side_panel || manifest["firefox:sidebar_action"])
    {surfaces.push("side-panel");}

  if (chromiumManifest.action || manifest["firefox:browser_action"])
    {surfaces.push("action");}

  if ((chromiumManifest.chrome_url_overrides as Record<string, unknown>)?.newtab)
    {surfaces.push("newtab");}

  if (chromiumManifest.devtools_page) surfaces.push("devtools");

  if (chromiumManifest.options_ui || chromiumManifest.options_page)
    {surfaces.push("options");}

  if (chromiumManifest.background) surfaces.push("background");

  const distinctive = surfaces.filter((s) => s !== "background");
  const matchOn = distinctive.length ? distinctive : surfaces;

  if (wantsSimilar && matchOn.length) {
    try {
      const templates = await listTemplates();
      result.similarTemplates = templates
        .map((t) => {
          const shared = t.surfaces.filter((s) => matchOn.includes(s)).length;
          const union = new Set([...t.surfaces, ...matchOn]).size;

          return {
            slug: t.slug,
            surfaces: t.surfaces,
            score: union ? shared / union : 0,
          };
        })
        .filter((t) => t.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
        .map((t) => ({ slug: t.slug, surfaces: t.surfaces }));
    } catch {
    }
  }

  for (const [browser, support] of Object.entries(result.browserSupport)) {
    if (support.supported) continue;

    const issues = support.issues?.length
      ? support.issues.join("; ")
      : `${browser} is not supported by this manifest.`;

    if (explicitBrowsers) {
      result.errors.push(`${browser}: ${issues}`);
    } else if (browser === DEFAULT_TARGET) {
      result.errors.push(`${browser} (the default build target): ${issues}`);
    } else {
      result.warnings.push(
        `${browser} (not requested, checked by default): ${issues}`,
      );
    }
  }

  result.valid = result.errors.length === 0;

  const isTheme = [chromiumManifest, ...effectiveByBrowser.values()].some((view) => Boolean(view.theme) && typeof view.theme === "object");
  const themeTarget = manifestPath ? `manifestPath "${path.resolve(manifestPath)}"` : "the same manifest object";
  const themeStep = isTheme
    ? `This is a theme manifest: ${gatedToolPointer("extension_theme_verify", { listed: `extension_theme_verify with ${themeTarget} reads the colors Chromium paints from it and the keys it drops; call it next.`, does: `with ${themeTarget} reads the colors Chromium paints from it and the keys it drops` })}`
    : "";

  const refusedStep = result.refusedKeys?.length ? ` (the Chromium family refuses to load ${result.refusedKeys.join(", ")})` : "";

  return envelope({
    ...okOrRefusal(result.valid, () => ({
      code: "E_BAD_MANIFEST",
      message: `The manifest has ${result.errors.length} error${result.errors.length === 1 ? "" : "s"}, the first: ${result.errors[0]}`,
    }), () => `Fix each line of value.errors in the manifest${refusedStep}, then call extension_manifest_validate again; extension_build refuses the same errors.${themeStep ? ` ${themeStep}` : ""}`),
    ...(themeStep && result.valid ? { hint: themeStep } : {}),
    command: COMMAND,
    status: result.valid ? "valid" : "invalid",
    value: {
      ...result,
      ...(wantsSimilar ? { similarTemplates: result.similarTemplates ?? [] } : {}),
      ...(wantsStore ? { storeReadiness } : { storeReadinessOmitted: storeReadiness.length }),
      ...(inline ? { skippedChecks: INLINE_SKIPPED_CHECKS.map(([name]) => name) } : {}),
      buildBlocking: result.errors.length > 0,
    },
  });
}
