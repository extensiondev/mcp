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
  version: string;
  grants: PlanGrant[];
  paths: string[];
}

export interface PlanGrant {
  label: string;
  values: string[];
}

export type InlineSource = { ok: true; zip: Buffer; bytes: number; files: number; plan: SourcePlan | null } | { ok: false; message: string };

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

const BUILD_FILES = new Set(["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", ".npmrc", "deno.json", "deno.jsonc"]);

/* @invariant A PLAN COVERS ONLY A PROJECT WHOSE FILES ARE THE EXTENSION
 * (ledger 1993, option A). Build code can rewrite the manifest the page
 * printed, so an archive carrying a package manifest, a lockfile, an npm or
 * deno config or an extension.config has no plan, nor does one with a second
 * manifest.json anywhere in it or a manifest with no numeric manifest_version.
 * Such a project still creates, under the plain create approval.
 */
export function planableFiles(paths: readonly string[], manifest: Record<string, unknown>): boolean {
  const names = paths.map((path) => path.slice(path.lastIndexOf("/") + 1));

  return (
    names.filter((name) => name === "manifest.json").length === 1 &&
    !names.some((name) => BUILD_FILES.has(name) || name.startsWith("extension.config.")) &&
    typeof manifest.manifest_version === "number"
  );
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
  let manifest: Record<string, unknown> = {};

  try {
    const parsed: unknown = JSON.parse(manifestFile ? manifestFile.data.toString("utf8") : "{}");
    manifest = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    manifest = {};
  }

  const grants = planableFiles(sorted.map((file) => file.path), manifest) ? planGrants(manifest) : null;

  if (!grants) return null;

  const plan = {
    tree: tree.digest("hex"),
    files: sorted.length,
    name: String(manifest.name ?? "").trim(),
    version: String(manifest.version ?? "").trim(),
    grants,
    paths: sorted.map((file) => file.path).slice(0, PLAN_PATHS),
  };
  const digest = createHash("sha256")
    .update(JSON.stringify([plan.tree, plan.files, plan.name, plan.version, plan.grants.map((grant) => [grant.label, grant.values]), plan.paths]))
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

  return { ok: true, zip, bytes: zip.length, files: packed.length, plan: sourcePlanOf(packed) };
}
