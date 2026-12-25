// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createHash } from "node:crypto";

import { SOURCE_ARCHIVE_MAX_BYTES, zipFiles } from "./source-archive";

export const INLINE_FILES_MAX = 500;

const MANIFESTS = ["manifest.json", "src/manifest.json"];

export interface SourcePlan {
  digest: string;
  tree: string;
  files: number;
  name: string;
  nameKey: string;
  version: string;
  grants: PlanGrant[];
  paths: string[];
}

export interface PlanGrant {
  label: string;
  values: string[];
}

export type InlineSource = { ok: true; zip: Buffer; bytes: number; files: number; plan: SourcePlan | null; contents: Array<{ path: string; data: Buffer }> } | { ok: false; message: string };

export interface UploadSummary {
  digest: string;
  files: number;
  bytes: number;
  name?: string;
  version?: string;
  root?: string;
}

const UPLOAD_SKIPPED_ENTRIES = new Set([".DS_Store", "Thumbs.db"]);

const PRINTABLE = /^[\x20-\x7e]{1,100}$/;

/* @invariant A FOLDER THE PAGE CANNOT LIST IS BOUND TO ITS BYTES (ledger
 * 2033). The digest is the sha256 of every path and the sha256 of its bytes,
 * sorted by path, with the entries every reader skips and the top
 * `_extension-dev/` folder left out, the
 * same digest www's uploadDigest computes over the archive these files zip
 * to; a shared vector pins both sides. The start sends it with the file
 * count, the size and the manifest's name and version for the page to print,
 * the grant signs it, and both doors refuse an archive that hashes to
 * anything else.
 */
export function uploadSummaryOf(contents: ReadonlyArray<{ path: string; data: Buffer }>, root = ""): UploadSummary {
  const files = contents
    .filter((file) => !file.path.endsWith("/") && !file.path.startsWith("__MACOSX/") && !file.path.startsWith("_extension-dev/") && !UPLOAD_SKIPPED_ENTRIES.has(file.path.split("/").pop() ?? ""))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const hash = createHash("sha256");

  for (const file of files) hash.update(`${file.path}\u0000${createHash("sha256").update(file.data).digest("hex")}\n`);

  const base = root ? `${root}/` : "";
  const named = ["manifest.json", "src/manifest.json", "package.json"].map((path) => files.find((file) => file.path === `${base}${path}`)).find(Boolean);
  let manifest: Record<string, unknown> = {};

  try {
    const parsed: unknown = named ? JSON.parse(named.data.toString("utf8")) : {};
    manifest = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    manifest = {};
  }

  const name = typeof manifest.name === "string" && PRINTABLE.test(manifest.name) ? manifest.name : "";
  const version = typeof manifest.version === "string" && PRINTABLE.test(manifest.version) ? manifest.version : "";

  return { digest: hash.digest("hex"), files: files.length, bytes: files.reduce((sum, file) => sum + file.data.length, 0), ...(name ? { name } : {}), ...(version ? { version } : {}), ...(root ? { root } : {}) };
}

const PLAN_PATHS = 20;

const sha1 = (text: string | Buffer) => createHash("sha1").update(text).digest("hex");

const PLAN_SCOPES = ["chromium", "firefox", "edge"] as const;

const SCOPE_NAMES: Readonly<Record<string, string>> = { chromium: "Chromium", firefox: "Firefox", edge: "Edge" };

const ITEM_PREFIX = /^([A-Za-z][\w-]*):(?!\/\/)([\s\S]*)$/;

type ScopedItems = Array<[string, string]>;

const isEntry = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).every((key) => !key.includes(":"));

function listItems(value: unknown, scoped: boolean): ScopedItems | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;

  const items: ScopedItems = [];

  for (const item of value as string[]) {
    const prefixed = ITEM_PREFIX.exec(item);

    if (!prefixed) {
      items.push(["", item]);
      continue;
    }

    if (scoped || !(PLAN_SCOPES as readonly string[]).includes(prefixed[1]!)) return null;

    items.push([prefixed[1]!, prefixed[2]!]);
  }

  return items;
}

function entriesOf(value: unknown, readEntry: (entry: Record<string, unknown>) => ScopedItems | null, bare?: string): ScopedItems | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;

  const items: ScopedItems = [];

  for (const entry of value) {
    if (typeof entry === "string" && bare !== undefined) {
      items.push(["", bare]);
      continue;
    }

    if (!isEntry(entry)) return null;

    const read = readEntry(entry);

    if (!read) return null;

    items.push(...read);
  }

  return items;
}

function namedKeys(value: unknown, names: Readonly<Record<string, string>>): ScopedItems | null {
  if (value === undefined) return [];
  if (!isEntry(value) || !Object.keys(value).every((key) => key in names)) return null;

  return Object.keys(value).map((key) => ["", names[key]!]);
}

const LOOSE_SOURCE = /^'(?:unsafe-eval|wasm-unsafe-eval)'$|^(?:https?|wss?):|^\*|^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:\/|$)/i;

function looseSources(value: unknown): ScopedItems | null {
  if (value === undefined) return [];

  const policies = typeof value === "string" ? [value] : isEntry(value) && Object.values(value).every((item) => typeof item === "string") ? (Object.values(value) as string[]) : null;

  if (!policies) return null;

  return policies.flatMap((policy) => policy.split(/[\s;]+/).filter((token) => LOOSE_SOURCE.test(token)).map((token): [string, string] => ["", token]));
}

function ruleFiles(value: unknown): ScopedItems | null {
  if (value === undefined) return [];
  if (!isEntry(value)) return null;

  return entriesOf(value.rule_resources, (entry) => (typeof entry.path === "string" ? [["", entry.path]] : null));
}

const GRANT_KINDS: ReadonlyArray<{ key: string; label: string; read: (value: unknown, scoped: boolean) => ScopedItems | null }> = [
  { key: "permissions", label: "Permissions", read: listItems },
  { key: "host_permissions", label: "Host permissions", read: listItems },
  { key: "optional_permissions", label: "Optional permissions", read: listItems },
  { key: "optional_host_permissions", label: "Optional host permissions", read: listItems },
  { key: "content_scripts", label: "Content scripts run on", read: (value, scoped) => entriesOf(value, (entry) => listItems(entry.matches, scoped)) },
  { key: "externally_connectable", label: "Externally connectable from", read: (value, scoped) => (value === undefined ? [] : isEntry(value) ? listItems(value.matches, scoped) : null) },
  { key: "externally_connectable", label: "Externally connectable from extensions", read: (value, scoped) => (value === undefined ? [] : isEntry(value) ? listItems(value.ids, scoped) : null) },
  { key: "web_accessible_resources", label: "Web accessible resources reachable from", read: (value, scoped) => entriesOf(value, (entry) => listItems(entry.matches, scoped), "<all_urls>") },
  { key: "web_accessible_resources", label: "Web accessible resources reachable from extensions", read: (value, scoped) => entriesOf(value, (entry) => listItems(entry.extension_ids, scoped), "") },
  { key: "chrome_url_overrides", label: "Replaces", read: (value) => namedKeys(value, { newtab: "the new tab page", history: "the history page", bookmarks: "the bookmarks page" }) },
  { key: "chrome_settings_overrides", label: "Changes", read: (value) => namedKeys(value, { homepage: "the homepage", search_provider: "the search engine", startup_pages: "the startup pages" }) },
  { key: "devtools_page", label: "Adds a devtools page", read: (value) => (value === undefined ? [] : typeof value === "string" ? [["", value]] : null) },
  { key: "content_security_policy", label: "Loosens script rules", read: looseSources },
  { key: "declarative_net_request", label: "Blocks or rewrites requests with rule files", read: ruleFiles },
];

const GRANT_KEYS = new Set(GRANT_KINDS.map((kind) => kind.key));

const scopedLabel = (scope: string, label: string) => (scope ? `${SCOPE_NAMES[scope]} ${label.charAt(0).toLowerCase()}${label.slice(1)}` : label);

/* @invariant THE PAGE PRINTS EVERYTHING THE MANIFEST GRANTS, OR THERE IS NO
 * PLAN (ledger 1993, option A). Every kind of access, from the plain key, from
 * a chromium, firefox or edge prefixed key, and from a list item carrying one
 * of those prefixes, lands in its browser's labeled group with the prefix
 * stripped; nothing is cut. Anything the page could not print as the person
 * would read it means no plan at all: a granting key or item under another
 * prefix, any key with a colon inside an entry object, a value of the wrong
 * shape, or an override the page has no words for. A prefixed key that grants
 * nothing, such as a browser's theme, is fine. www's create-plan.ts runs
 * the same reading, byte for byte.
 */
export function planGrants(manifest: Record<string, unknown>): PlanGrant[] | null {
  const groups = new Map<string, Set<string>>();

  const add = (scope: string, label: string, value: string) => {
    const text = value.trim();
    const name = scopedLabel(scope, label);

    if (!text) return;
    if (!groups.has(name)) groups.set(name, new Set());

    groups.get(name)!.add(text);
  };

  for (const key of Object.keys(manifest)) {
    const prefixed = /^([^:]+):([\s\S]+)$/.exec(key);
    const base = prefixed ? prefixed[2]! : key;

    if (!GRANT_KEYS.has(base)) continue;

    const scope = prefixed ? prefixed[1]! : "";

    if (scope && !(PLAN_SCOPES as readonly string[]).includes(scope)) return null;

    for (const kind of GRANT_KINDS.filter((candidate) => candidate.key === base)) {
      const items = kind.read(manifest[key], Boolean(scope));

      if (!items) return null;

      for (const [itemScope, value] of items) add(itemScope || scope, kind.label, value);
    }
  }

  return ["", ...PLAN_SCOPES].flatMap((scope) =>
    GRANT_KINDS.flatMap((kind) => {
      const values = groups.get(scopedLabel(scope, kind.label));

      return values?.size ? [{ label: scopedLabel(scope, kind.label), values: [...values].sort() }] : [];
    }),
  );
}

const BUILD_FILES = new Set(["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", ".npmrc", "deno.json", "deno.jsonc", "tsconfig.json", "jsconfig.json", "extension-js-control.json"]);

const CONFIG_FILE = /\.config\.[cm]?[jt]s$|^\.(?:postcss|babel)rc/;

const PLAN_FILE = /\.(?:html|css|js|mjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|json|md|txt)$/i;

/* @invariant A PLAN'S FILES ARE ONLY WHAT A BROWSER LOADS AS IT IS (ledger
 * 1993, option A, the hosted owner's allowlist). Every file must be a page,
 * a stylesheet, a script, an image, a font, a JSON data or rule file, a
 * locale's messages or a note; a dotfile, a `*.config.*` file, TypeScript,
 * JSX and framework components are refused, so nothing in the archive can
 * run as build or engine code and rewrite what the page printed.
 */
const RENDER_RECIPE_PATH = ".extension-dev/render.json";

const RENDER_SVG_ROOT = ".extension-dev/render/";

const RENDER_LIMITS = { files: 16, side: 8192, pixels: 16_777_216, svgBytes: 1_048_576 };

function renderedPng(path: string): string | null {
  if (!path.startsWith(RENDER_SVG_ROOT) || !path.endsWith(".png.svg")) return null;

  const png = path.slice(RENDER_SVG_ROOT.length, -".svg".length);

  return allowedPlanFile(png) ? png : null;
}

/* @invariant A PLAN TAKES A RENDERED ICON AS ITS RECIPE AND ITS SVG, AND
 * NOTHING ELSE UNDER A DOT-FOLDER (ledger 2184, General's ruling of
 * 2026-12-25 for the hosted owner's allowlist). A model gives a PNG it
 * cannot draw as render {from: "svg"}, which the create stores as
 * .extension-dev/render/<png>.svg and one recipe at .extension-dev/render.json,
 * so a first project with drawn icons fell out of the connect window. The
 * recipe must be exactly {png: [{path, svg, width, height}]}, every row a
 * plan-allowed .png path the tree does not also carry, its svg at that
 * path's own render address and present, whole sides within the renderer's
 * caps, at most sixteen rows, and every SVG under the render folder named by
 * exactly one row; anything else under .extension-dev, or a recipe that
 * does not read that way, means no plan.
 */
function rendersPlanable(files: ReadonlyArray<{ path: string; data: Buffer }>): boolean {
  const svgs = files.filter((file) => file.path.startsWith(RENDER_SVG_ROOT));
  const recipe = files.find((file) => file.path === RENDER_RECIPE_PATH);

  if (!recipe) return svgs.length === 0;
  if (files.some((file) => file.path.startsWith(".extension-dev/") && file.path !== RENDER_RECIPE_PATH && !renderedPng(file.path))) return false;

  let parsed: unknown;

  try {
    parsed = JSON.parse(recipe.data.toString("utf8"));
  } catch {
    return false;
  }

  const rows = parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length === 1 ? (parsed as { png?: unknown }).png : null;

  if (!Array.isArray(rows) || rows.length < 1 || rows.length > RENDER_LIMITS.files) return false;

  const paths = new Set(files.map((file) => file.path));
  const named = new Set<string>();

  for (const row of rows as Array<Record<string, unknown>>) {
    if (!row || typeof row !== "object" || Object.keys(row).sort().join(",") !== "height,path,svg,width") return false;

    const { path, svg, width, height } = row as { path: unknown; svg: unknown; width: unknown; height: unknown };

    if (typeof path !== "string" || typeof svg !== "string" || !Number.isInteger(width) || !Number.isInteger(height)) return false;
    if (svg !== `${RENDER_SVG_ROOT}${path}.svg` || renderedPng(svg) !== path || paths.has(path) || !paths.has(svg) || named.has(svg)) return false;
    if ((width as number) < 1 || (height as number) < 1 || (width as number) > RENDER_LIMITS.side || (height as number) > RENDER_LIMITS.side || (width as number) * (height as number) > RENDER_LIMITS.pixels) return false;

    named.add(svg);
  }

  return svgs.length === named.size && svgs.every((file) => named.has(file.path) && file.data.length <= RENDER_LIMITS.svgBytes);
}

function allowedPlanFile(path: string): boolean {
  if (path === RENDER_RECIPE_PATH || (path.startsWith(RENDER_SVG_ROOT) && renderedPng(path))) return true;

  const segments = path.split("/");
  const name = segments[segments.length - 1]!;

  return !segments.some((segment) => segment.startsWith(".")) && !/\.config\./i.test(name) && PLAN_FILE.test(name);
}

const PREFIXED_IDENTITY = new Set(["name", "version", "default_locale", "key", "update_url"]);

function updatesOrKeys(manifest: Record<string, unknown>): boolean {
  return Object.entries(manifest).some(([key, value]) => {
    const prefixed = key.includes(":");
    const base = key.slice(key.indexOf(":") + 1);
    const gecko = (base === "browser_specific_settings" || base === "applications") && value && typeof value === "object" ? (value as { gecko?: { update_url?: unknown } }).gecko : undefined;

    return base === "key" || base === "update_url" || (prefixed && PREFIXED_IDENTITY.has(base)) || (gecko !== undefined && gecko !== null && typeof gecko === "object" && gecko.update_url !== undefined);
  });
}

/* @invariant A PLAN COVERS ONLY A PROJECT WHOSE FILES ARE THE EXTENSION
 * (ledger 1993, option A). Build code, a build-time placeholder or an engine
 * config can rewrite the manifest the page printed, and a key or an update
 * URL changes what the extension is beyond the page, so none of them has a
 * plan: a package manifest, a lockfile, an npm, deno, TypeScript or
 * extension.config, a postcss, babel or tailwind config, a file outside the
 * allowlist, a second manifest.json, a manifest with no numeric
 * manifest_version, `$EXTENSION_` in the manifest's text or in its parsed
 * values (a JSON escape cannot hide it), a `key` or update URL, or a
 * browser-prefixed name, version, default_locale, key or update URL. Such a project still creates, under the plain create approval.
 */
export function planableFiles(paths: readonly string[], manifest: Record<string, unknown>, manifestText: string): boolean {
  const names = paths.map((path) => path.slice(path.lastIndexOf("/") + 1));

  return (
    names.filter((name) => name === "manifest.json").length === 1 &&
    !names.some((name) => BUILD_FILES.has(name) || name.startsWith("extension.config.") || CONFIG_FILE.test(name)) &&
    paths.every(allowedPlanFile) &&
    typeof manifest.manifest_version === "number" &&
    !manifestText.includes("$EXTENSION_") &&
    !JSON.stringify(manifest).includes("$EXTENSION_") &&
    !updatesOrKeys(manifest)
  );
}

/* @invariant THE PAGE PRINTS THE NAME A PERSON WILL SEE (ledger 1993, P1).
 * A `__MSG_x__` name is read from the default locale's messages beside the
 * manifest and printed with the key it came from; a missing locale file or
 * message, a message with a "$" (a placeholder the engine fills) or a key
 * left unresolved means no plan, never a raw key on the page.
 */
export function resolvedPlanName(manifest: Record<string, unknown>, readText: (path: string) => string | null, manifestDir: string): { name: string; nameKey: string } | null {
  const raw = String(manifest.name ?? "").trim();

  if (!raw.includes("__MSG_")) return { name: raw, nameKey: "" };

  const locale = typeof manifest.default_locale === "string" ? manifest.default_locale.trim() : "";
  const text = locale && !locale.includes("/") ? readText(`${manifestDir}_locales/${locale}/messages.json`) : null;
  let messages: Record<string, unknown> = {};

  try {
    const parsed: unknown = JSON.parse(text ?? "null");

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

    messages = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  let missing = false;

  const name = raw.replace(/__MSG_(\w+)__/g, (_whole, key: string) => {
    const found = Object.entries(messages).find(([entry]) => entry.toLowerCase() === key.toLowerCase())?.[1] as { message?: unknown } | undefined;

    if (typeof found?.message !== "string" || found.message.includes("$")) {
      missing = true;

      return "";
    }

    return found.message;
  });

  return missing || name.includes("__MSG_") ? null : { name: name.trim(), nameKey: raw };
}

/* @invariant THE PLAN IS WWW'S OWN, BYTE FOR BYTE (ledger 1993). The tree is
 * the git tree sha www's source door answers for the same files, and the
 * digest hashes it with every word the approval page prints about them, as
 * www's create-plan.ts does; a shared vector pins both sides. A digest that
 * differs is refused by the create door, never accepted for other files.
 * No list is cut: every value the page prints goes into the digest, and www
 * refuses at the start a list too long for its page to print.
 */
export function sourcePlanOf(files: ReadonlyArray<{ path: string; data: Buffer }>): SourcePlan | null {
  const sorted = [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const tree = createHash("sha1");

  for (const file of sorted) tree.update(`${file.path}\u0000${sha1(Buffer.concat([Buffer.from(`blob ${file.data.length}\0`), file.data]))}\n`);

  const manifestFile = MANIFESTS.map((name) => sorted.find((file) => file.path === name)).find(Boolean);
  const manifestText = manifestFile ? manifestFile.data.toString("utf8") : "{}";
  let manifest: Record<string, unknown> = {};

  try {
    const parsed: unknown = JSON.parse(manifestText);
    manifest = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    manifest = {};
  }

  const readText = (path: string) => sorted.find((file) => file.path === path)?.data.toString("utf8") ?? null;
  const manifestDir = manifestFile ? manifestFile.path.slice(0, manifestFile.path.lastIndexOf("/") + 1) : "";
  const named = resolvedPlanName(manifest, readText, manifestDir);
  const grants = planableFiles(sorted.map((file) => file.path), manifest, manifestText) && rendersPlanable(sorted) && named ? planGrants(manifest) : null;

  if (!grants || !named) return null;

  const plan = {
    tree: tree.digest("hex"),
    files: sorted.length,
    name: named.name,
    nameKey: named.nameKey,
    version: String(manifest.version ?? "").trim(),
    grants,
    paths: sorted.map((file) => file.path).slice(0, PLAN_PATHS),
  };
  const digest = createHash("sha256")
    .update(JSON.stringify([plan.tree, plan.files, plan.name, plan.nameKey, plan.version, plan.grants.map((grant) => [grant.label, grant.values]), plan.paths]))
    .digest("hex");

  return { ...plan, digest };
}

function cleanPath(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim().replace(/^\.?\/+/, "") : "";

  if (!raw || raw.includes("\\") || raw.includes("\0") || raw.endsWith("/")) return null;
  if (raw.split("/").some((segment) => !segment || segment === "." || segment === "..")) return null;

  return raw;
}

/* @invariant FILES SENT INLINE ARE THE WHOLE SOURCE AND TRAVEL AS THE SAME
 * UPLOAD A FOLDER DOES (ledger 1993). A client with no folder to name, such
 * as a hosted connection, starts a project as the files it wrote instead of
 * a template it would then overwrite, so the first build builds only those
 * files. They are packed here into the zip the source door already takes
 * under the provisioning grant, so the grant, the door and its checks stay
 * as they are, and every refusal comes before any network call.
 */
export function inlineSourceArchive(input: unknown): InlineSource {
  if (!Array.isArray(input) || input.length === 0 || input.length > INLINE_FILES_MAX) {
    return { ok: false, message: `files must list 1 to ${INLINE_FILES_MAX} { path, content, encoding } entries, the project's whole source.` };
  }

  const seen = new Set<string>();
  const packed: Array<{ path: string; data: Buffer }> = [];

  for (const entry of input as Array<Record<string, unknown> | null>) {
    const filePath = cleanPath(entry?.path);
    const encoding = entry?.encoding ?? "utf8";

    if (!filePath || typeof entry?.content !== "string" || (encoding !== "utf8" && encoding !== "base64")) {
      return { ok: false, message: `Every files entry needs a relative path with no '..' segment, a string content and an encoding of utf8 or base64; ${JSON.stringify(entry?.path ?? null)} has not.` };
    }

    if (seen.has(filePath)) return { ok: false, message: `files names ${filePath} twice.` };

    seen.add(filePath);
    packed.push({ path: filePath, data: Buffer.from(entry.content, encoding) });
  }

  if (!MANIFESTS.some((name) => seen.has(name))) {
    return { ok: false, message: "files holds no manifest.json at its root or in src/, so it is not an extension's source." };
  }

  const zip = zipFiles(packed);

  if (zip.length > SOURCE_ARCHIVE_MAX_BYTES) {
    return { ok: false, message: `files zips to ${zip.length} bytes, over the ${SOURCE_ARCHIVE_MAX_BYTES} byte limit of an uploaded source.` };
  }

  return { ok: true, zip, bytes: zip.length, files: packed.length, plan: sourcePlanOf(packed), contents: packed };
}
