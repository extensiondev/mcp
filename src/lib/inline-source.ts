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

export type InlineSource = { ok: true; zip: Buffer; bytes: number; files: number; plan: SourcePlan } | { ok: false; message: string };

const PLAN_PATHS = 20;

const sha1 = (text: string | Buffer) => createHash("sha1").update(text).digest("hex");

const GRANT_KINDS: ReadonlyArray<readonly [string, string]> = [
  ["permissions", "Permissions"],
  ["host_permissions", "Host permissions"],
  ["optional_permissions", "Optional permissions"],
  ["optional_host_permissions", "Optional host permissions"],
  ["content_scripts", "Content scripts run on"],
  ["externally_connectable", "Externally connectable from"],
  ["web_accessible_resources", "Web accessible resources reachable from"],
];

const GRANT_SCOPES: ReadonlyArray<readonly [string, string]> = [["", ""], ["chromium", "Chromium"], ["firefox", "Firefox"], ["edge", "Edge"]];

const GRANT_KEYS = new Set(GRANT_KINDS.map(([key]) => key));

const PRINTED_SCOPES = new Set(GRANT_SCOPES.map(([scope]) => scope).filter(Boolean));

const strings = (value: unknown): string[] | null =>
  value === undefined ? [] : Array.isArray(value) && value.every((item) => typeof item === "string") ? (value as string[]) : null;

function matchesOf(entries: unknown, bareMeansEverySite: boolean): string[] | null {
  if (entries === undefined) return [];
  if (!Array.isArray(entries)) return null;

  const found: string[] = [];

  for (const entry of entries) {
    if (typeof entry === "string" && bareMeansEverySite) {
      found.push("<all_urls>");
      continue;
    }

    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;

    const matches = strings((entry as { matches?: unknown }).matches);

    if (!matches) return null;

    found.push(...matches);
  }

  return found;
}

function grantValues(kind: string, value: unknown): string[] | null {
  if (kind === "content_scripts") return matchesOf(value, false);
  if (kind === "web_accessible_resources") return matchesOf(value, true);

  if (kind === "externally_connectable") {
    if (value === undefined) return [];
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;

    return strings((value as { matches?: unknown }).matches);
  }

  return strings(value);
}

/* @invariant THE PAGE PRINTS EVERYTHING THE MANIFEST GRANTS, OR THERE IS NO
 * PLAN (ledger 1993, seams re-review G2 as the hosted owner revised it). Each
 * kind of access, from the plain key and from each browser-prefixed key the
 * build merges for chromium, firefox or edge, is one labeled group; nothing
 * is cut, and a key the page cannot print (a granting key under another
 * prefix, or a value that is not a list of strings) means no plan at all.
 * A prefixed key that grants nothing, such as a browser's theme, is fine.
 * www runs the same reading in its create-plan.ts, byte for byte.
 */
export function planGrants(manifest: Record<string, unknown>): PlanGrant[] | null {
  for (const key of Object.keys(manifest)) {
    const prefixed = /^([a-z]+):(.+)$/.exec(key);

    if (prefixed && GRANT_KEYS.has(prefixed[2]!) && !PRINTED_SCOPES.has(prefixed[1]!)) return null;
  }

  const grants: PlanGrant[] = [];

  for (const [scope, scopeName] of GRANT_SCOPES) {
    for (const [kind, label] of GRANT_KINDS) {
      const raw = grantValues(kind, manifest[scope ? `${scope}:${kind}` : kind]);

      if (!raw) return null;

      const values = [...new Set(raw.map((item) => item.trim()).filter(Boolean))].sort();

      if (values.length) grants.push({ label: scopeName ? `${scopeName} ${label.charAt(0).toLowerCase()}${label.slice(1)}` : label, values });
    }
  }

  return grants;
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

  const grants = planGrants(manifest);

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

  const plan = sourcePlanOf(packed);

  if (!plan) {
    return { ok: false, message: "files' manifest grants access the approval page cannot print: a permission, host or match list that is not a list of strings, or one under a browser prefix other than chromium, firefox or edge." };
  }

  return { ok: true, zip, bytes: zip.length, files: packed.length, plan };
}
