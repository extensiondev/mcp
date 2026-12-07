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
}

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

function named(list: string[] | undefined, word: string): string {
  if (!list?.length) return "";

  const shown = list.slice(0, NAMED_MAX).join(", ");

  return `${word} ${shown}${list.length > NAMED_MAX ? ` and ${list.length - NAMED_MAX} more` : ""}`;
}

export function folderSentence(verdict: FolderVerdict): string {
  if (verdict.matches) return "this folder matches that upload file for file, so it needs no re-seed";

  const lists = [named(verdict.changed, "changed:"), named(verdict.added, "only in this folder:"), named(verdict.removed, "only in the upload:")].filter(Boolean);

  if (!lists.length) return `this folder differs from that upload, and the files cannot be named here because ${verdict.unnamed ?? "the stored source could not be read"}; ${RESEED} to build what is here`;

  return `this folder changed since that upload (${lists.join("; ")}); ${RESEED} to build what is here`;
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

  const verdict = await uploadFolderVerdict(text(args.projectPath), builds, open);
  if (!verdict) return body;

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
