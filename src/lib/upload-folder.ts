// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { openProjectApi, projectApiGet, type ProjectApi } from "./project-api";
import { isRow, text } from "./row";
import { collectSourceFiles, sourceManifestPath } from "./source-archive";
import { CHROMEWEBSTORE_MD_FILENAME, STORE_MD_FILENAME } from "./store-md";
import { screenshotFilesListed } from "./store-md-screenshots";

type Row = Record<string, unknown>;

export const UPLOAD_FOLDER_UNTOLD = /whether this folder changed since that upload cannot be told from here; if it did, re-seed it with extension_project_create and this projectPath/g;

const PLATFORM_FOLDER = "_extension-dev/";
const NAMED_MAX = 8;
const RESEED = "re-seed it with extension_project_create and this projectPath";

export type Blobs = Map<string, string>;

export interface StoredSource {
  treeSha: string;
  blobs: Blobs;
  files: Array<{ path: string; data: Buffer }>;
}

export interface FolderVerdict {
  matches: boolean;
  changed?: string[];
  added?: string[];
  removed?: string[];
  unnamed?: string;
  package?: string[];
  listing?: string[];
  neither?: string[];
}

type DriftGroup = "package" | "listing" | "neither";

const LISTING_FILES = new Set([STORE_MD_FILENAME, CHROMEWEBSTORE_MD_FILENAME]);
const NEITHER_NAMES = /^(?:readme|changelog|changes|history|license|licence|copying|notice|contributing|code_of_conduct|security|authors)(?:\.[a-z]+)?$/i;
const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|spec|e2e)\/|\.(?:test|spec)\.[a-z]+$/i;

export function gitBlobSha(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export function treeShaOf(blobs: Blobs): string {
  const hash = createHash("sha1");

  for (const name of [...blobs.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) hash.update(`${name}\u0000${blobs.get(name)}\n`);

  return hash.digest("hex");
}

function stagedPackageJson(manifestPath: string | null): Buffer | null {
  if (!manifestPath) return null;

  try {
    const name = String(JSON.parse(fs.readFileSync(manifestPath, "utf8"))?.name ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 214);

    return Buffer.from(`${JSON.stringify({ name: name || "extension", private: true }, null, 2)}\n`, "utf8");
  } catch {
    return null;
  }
}

export function folderBlobs(projectPath: string): Blobs | null {
  const root = path.resolve(projectPath);
  const manifest = sourceManifestPath(root);
  if (!manifest) return null;

  try {
    const blobs: Blobs = new Map();

    for (const file of collectSourceFiles(root).files) {
      if (!file.path.startsWith(PLATFORM_FOLDER)) blobs.set(file.path, gitBlobSha(fs.readFileSync(file.absolute)));
    }

    const staged = blobs.has("package.json") ? null : stagedPackageJson(manifest);
    if (staged) blobs.set("package.json", gitBlobSha(staged));

    return blobs;
  } catch {
    return null;
  }
}

export function storedSourceOf(json: unknown): StoredSource | null {
  if (!isRow(json) || !Array.isArray(json.files)) return null;

  const blobs: Blobs = new Map();
  const files: StoredSource["files"] = [];

  for (const file of json.files.filter(isRow)) {
    const name = text(file.path);
    if (!name || typeof file.content !== "string") return null;

    const data = Buffer.from(file.content, file.encoding === "base64" ? "base64" : "utf8");
    blobs.set(name, gitBlobSha(data));
    files.push({ path: name, data });
  }

  return { treeSha: text(json.treeSha) || treeShaOf(blobs), blobs, files };
}

export async function readStoredSource(api: ProjectApi): Promise<StoredSource | { unread: string }> {
  const read = await projectApiGet<unknown>(api, "source-files");
  if (!read.ok) return { unread: read.message };

  return storedSourceOf(read.json) ?? { unread: "the platform's answer listed no file contents" };
}

export function compareBlobs(local: Blobs, stored: Blobs): FolderVerdict {
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];

  for (const [name, sha] of local) {
    const kept = stored.get(name);
    if (kept === undefined) added.push(name);
    else if (kept !== sha) changed.push(name);
  }

  for (const name of stored.keys()) if (!local.has(name)) removed.push(name);

  if (!changed.length && !added.length && !removed.length) return { matches: true };

  return { matches: false, ...(changed.length ? { changed } : {}), ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}) };
}

function listingImages(projectPath: string): Set<string> {
  try {
    return new Set(screenshotFilesListed(fs.readFileSync(path.join(projectPath, STORE_MD_FILENAME), "utf8")).map((name) => name.replace(/^\.\//, "")));
  } catch {
    return new Set();
  }
}

function driftGroupOf(name: string, images: Set<string>): DriftGroup {
  if (LISTING_FILES.has(name) || name.startsWith("store/") || images.has(name)) return "listing";
  if (TEST_PATH.test(name) || (!name.includes("/") && (NEITHER_NAMES.test(name) || name.startsWith(".")))) return "neither";

  return "package";
}

export function groupDrift(verdict: FolderVerdict, projectPath: string): FolderVerdict {
  if (verdict.matches) return verdict;

  const images = listingImages(projectPath);
  const groups: Record<DriftGroup, string[]> = { package: [], listing: [], neither: [] };

  for (const name of [...(verdict.changed ?? []), ...(verdict.added ?? []), ...(verdict.removed ?? [])]) groups[driftGroupOf(name, images)].push(name);

  return { ...verdict, ...Object.fromEntries(Object.entries(groups).filter(([, names]) => names.length)) };
}

export function folderNeedsReseed(folder: unknown): boolean {
  if (!isRow(folder) || folder.matches !== false) return false;

  return !Array.isArray(folder.neither) || Array.isArray(folder.package) || Array.isArray(folder.listing);
}

export function folderDriftWhy(folder: Row): string {
  const said = [["package", "what ships in the package"], ["listing", "what feeds the listing"]].flatMap(([group, word]) => {
    const names = Array.isArray(folder[group!]) ? (folder[group!] as unknown[]).map(String) : [];

    return names.length ? [`${word} (${names.slice(0, NAMED_MAX).join(", ")})`] : [];
  });

  return said.length ? `${said.join(" and ")} changed since the last upload` : "it changed since the last upload";
}

function driftPart(verdict: FolderVerdict, group: DriftGroup, word: string): string {
  const names = verdict[group];
  if (!names?.length) return "";

  const how = (name: string) => (verdict.added?.includes(name) ? "only in this folder" : verdict.removed?.includes(name) ? "only in the upload" : "changed");
  const shown = names.slice(0, NAMED_MAX).map((name) => `${name} ${how(name)}`).join(", ");

  return `${word} (${shown}${names.length > NAMED_MAX ? ` and ${names.length - NAMED_MAX} more` : ""})`;
}

export function folderSentence(verdict: FolderVerdict): string {
  if (verdict.matches) return "this folder matches that upload file for file, so it needs no re-seed";

  const ships = [driftPart(verdict, "package", "what ships in the package"), driftPart(verdict, "listing", "what feeds the listing")].filter(Boolean);
  const neither = driftPart(verdict, "neither", "files that change neither");

  if (!ships.length && neither) return `this folder changed since that upload only in ${neither}, so that build is current and needs no re-seed`;

  if (ships.length) return `this folder changed since that upload in ${[...ships, neither].filter(Boolean).join(" and ")}, so that build is out of date; the one next step is extension_project_create with this projectPath, with nothing to ask the person`;

  return `this folder differs from that upload, and the files cannot be named here because ${verdict.unnamed ?? "the stored source could not be read"}; ${RESEED} to build what is here`;
}

export async function uploadFolderVerdict(projectPath: string, builds: string[], open: () => Promise<StoredSource | { unread: string }>): Promise<FolderVerdict | null> {
  const local = folderBlobs(projectPath);
  if (!local) return null;

  const tree = treeShaOf(local);
  const ids = builds.map((id) => id.toLowerCase()).filter((id) => /^[0-9a-f]{7,40}$/.test(id));
  if (ids.some((id) => tree.startsWith(id))) return { matches: true };

  const stored = await open();
  if ("unread" in stored) return { matches: false, unnamed: `the stored source could not be read (${stored.unread})` };
  if (stored.treeSha === tree) return { matches: true };

  return compareBlobs(local, stored.blobs);
}

function uploadRows(value: Row): Row[] {
  const stores = isRow(value.stores) ? value.stores : {};

  return Object.values(stores).filter(isRow).flatMap((row) => (isRow(row.packageBuild) && text(row.packageBuild.source) === "upload" ? [row.packageBuild] : []));
}

function retold(value: unknown, sentence: string): unknown {
  if (typeof value === "string") return value.replace(UPLOAD_FOLDER_UNTOLD, sentence);
  if (Array.isArray(value)) return value.map((entry) => retold(entry, sentence));
  if (!isRow(value)) return value;

  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, retold(entry, sentence)]));
}

function verdictRow(verdict: FolderVerdict): Row {
  const { unnamed: _unnamed, ...shown } = verdict;

  return shown;
}

export async function withUploadFolderVerdict(args: Row, body: unknown): Promise<unknown> {
  if (text(args.action) !== "preflight" || !text(args.projectPath) || !isRow(body) || !isRow(body.value)) return body;

  const rows = uploadRows(body.value);
  if (!rows.length || !JSON.stringify(body).match(UPLOAD_FOLDER_UNTOLD)) return body;

  const builds = rows.flatMap((row) => (Array.isArray(row.read) ? row.read.map((id) => text(id)) : []));
  const project = text(body.value.project) || text(args.project);

  const open = async (): Promise<StoredSource | { unread: string }> => {
    const opened = await openProjectApi({ command: "extension_submit", ...(project ? { project } : {}), ...(text(args.api) ? { api: text(args.api) } : {}) });

    return opened.ok ? readStoredSource(opened.api) : { unread: opened.message };
  };

  const read = await uploadFolderVerdict(text(args.projectPath), builds, open);
  if (!read) return body;

  const verdict = groupDrift(read, text(args.projectPath));

  const told = retold(body, folderSentence(verdict)) as Row;
  const value = told.value as Row;
  const stores = isRow(value.stores) ? value.stores : {};

  return {
    ...told,
    value: {
      ...value,
      stores: Object.fromEntries(
        Object.entries(stores).map(([store, row]) =>
          isRow(row) && isRow(row.packageBuild) && text(row.packageBuild.source) === "upload" ? [store, { ...row, packageBuild: { ...row.packageBuild, folder: verdictRow(verdict) } }] : [store, row],
        ),
      ),
    },
  };
}
