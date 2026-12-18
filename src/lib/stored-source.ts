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

import { requestApprovalAfterRefusal } from "./approval-gate";
import { approvalOutcomeKind, approvalRoundTrip } from "./approval-outcome";
import { envelope } from "./envelope";
import { openProjectApi, projectApiGet, projectApiOpenFailure, projectApiReadFailure, projectApiSend, type ProjectApi, type ProjectApiRead, type ProjectApiRefusal } from "./project-api";
import { isRow, text } from "./row";
import { collectSourceFiles } from "./source-archive";

type Row = Record<string, unknown>;

export const SOURCE_READ_COMMAND = "extension_source_read";
export const SOURCE_WRITE_COMMAND = "extension_source_write";
export const SOURCE_REPLACE_ACTION = "extension_project.source";
export const SOURCE_READ_MAX_PATHS = 50;
export const SOURCE_WRITE_MAX_BYTES = 4 * 1024 * 1024;

const PLATFORM_FOLDER = "_extension-dev/";
const STAGED_PACKAGE = "package.json";
const PROJECT_BUILD = 'extension_builds_act {action: "rebuild"} builds it on extension.dev';

export interface StoredFile {
  path: string;
  size?: number;
  encoding?: "utf8" | "base64";
  content?: string;
}

export interface StoredTree {
  rootDirectory?: string;
  treeSha: string | null;
  totalFiles?: number;
  files: StoredFile[];
}

export interface SentFile {
  path: string;
  content: string;
  encoding: "utf8" | "base64";
}

export interface Change {
  files: SentFile[];
  changed: string[];
  removed: string[];
}

export function cleanPath(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.startsWith("/") || value.includes("\\") || /^[a-z]:/i.test(value)) return null;

  return value.split("/").some((part) => part === "" || part === "." || part === "..") ? null : value;
}

export function bytesOf(file: { content?: string; encoding?: string }): Buffer {
  return Buffer.from(file.content ?? "", file.encoding === "base64" ? "base64" : "utf8");
}

export function sha256Of(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sentFileOf(filePath: string, bytes: Buffer): SentFile {
  const utf8 = bytes.toString("utf8");

  return !bytes.includes(0) && Buffer.from(utf8, "utf8").equals(bytes) ? { path: filePath, content: utf8, encoding: "utf8" } : { path: filePath, content: bytes.toString("base64"), encoding: "base64" };
}

export function refused(command: string, message: string, value: Row = {}, hint?: string): string {
  return envelope({ ok: false, command, status: "bad-request", value, error: { code: "E_BAD_REQUEST", message }, ...(hint ? { hint } : {}) });
}

export function projectOf(api: ProjectApi): string {
  return `${api.ref.workspace}/${api.ref.project}`;
}

export async function openSource(command: string, args: { project?: unknown; api?: unknown }): Promise<{ api: ProjectApi } | { out: string }> {
  const project = text(args.project) || undefined;
  const base = text(args.api) || undefined;
  const opened = await openProjectApi({ command, project, api: base });

  return opened.ok ? { api: opened.api } : { out: projectApiOpenFailure(command, opened, { api: base, name: "Source", value: project ? { project } : {} }) };
}

export function sourceChanged(command: string, value: Row, approvalId: string): string {
  return envelope({
    ok: false,
    command,
    status: "source-changed",
    value,
    error: { code: "E_BAD_REQUEST", platformCode: "SOURCE_CHANGED", message: "The stored source changed since the read that gave baseTreeSha, so nothing was written." },
    hint: `Read the source again with ${SOURCE_READ_COMMAND}, redo the change on it, and write with the new treeSha.${approvalId ? " The approval was not used, but it covers only the change it was asked for: leave approvalId out so the new change asks for its own." : ""}`,
  });
}

export function readFailure(api: ProjectApi, command: string, read: ProjectApiRefusal, value: Row, base: string | undefined, approvalId = ""): string {
  if (approvalId && approvalOutcomeKind(read.code)) {
    return approvalRoundTrip({ command, platformCode: read.code, message: read.message, approvalId, undone: "Nothing was written.", api: base, value, stateRead: `${SOURCE_READ_COMMAND} {project: "${projectOf(api)}"}` }) as string;
  }

  if (read.status === 409 && read.code === "SOURCE_CHANGED") return sourceChanged(command, { ...value, treeSha: isRow(read.body) ? (read.body.treeSha ?? null) : null }, approvalId);

  if (read.code === "PROJECT_NOT_UPLOADED") {
    return envelope({
      ok: false,
      command,
      status: "not-uploaded",
      value,
      error: { code: "E_PLATFORM", platformCode: read.code, message: read.message },
      hint: "This project builds from a git repository, so its source is read and changed in the repository.",
    });
  }

  return projectApiReadFailure(command, read, { api: base, name: "Source", value });
}

export async function readTree(api: ProjectApi): Promise<ProjectApiRead<StoredTree>> {
  const read = await projectApiGet<StoredTree>(api, "source-files");
  if (!read.ok) return read;

  const files = Array.isArray(read.json.files) ? read.json.files.filter(isRow).map((file): StoredFile => ({ path: text(file.path), size: typeof file.size === "number" ? file.size : undefined, content: typeof file.content === "string" ? file.content : "", encoding: file.encoding === "base64" ? "base64" : "utf8" })) : [];

  return { ok: true, json: { ...read.json, treeSha: text(read.json.treeSha) || null, files } };
}

export function folderRefusal(command: string, folder: string, wants: "empty" | "source"): string | null {
  let stat: fs.Stats | null = null;

  try {
    stat = fs.statSync(folder);
  } catch {
    stat = null;
  }

  if (wants === "empty") {
    if (!stat) return null;
    if (!stat.isDirectory()) return refused(command, `${folder} is a file, not a folder. Nothing was read.`, { to: folder });
    if (fs.readdirSync(folder).length === 0) return null;

    return refused(command, `${folder} already holds files, and a pull never overwrites them. Nothing was read.`, { to: folder }, `Pull into a new or empty folder, or send this folder's changes with ${SOURCE_WRITE_COMMAND} {from: "${folder}"}.`);
  }

  if (!stat || !stat.isDirectory()) return refused(command, `${folder} is not a folder on this machine. Nothing was written.`, { from: folder });

  return null;
}

export function pullInto(folder: string, files: StoredFile[]): { written: number } | { bad: string } {
  const root = path.resolve(folder);
  const placed = files.map((file) => ({ file, target: cleanPath(file.path) ? path.resolve(root, file.path) : null }));
  const outside = placed.find(({ target }) => !target || !target.startsWith(`${root}${path.sep}`));

  if (outside) return { bad: outside.file.path };

  for (const { file, target } of placed) {
    fs.mkdirSync(path.dirname(target!), { recursive: true });
    fs.writeFileSync(target!, bytesOf(file));
  }

  return { written: placed.length };
}

export function folderChange(folder: string, tree: StoredTree): Change {
  const stored = new Map(tree.files.map((file) => [file.path, file]));
  const local = new Map<string, Buffer>();

  for (const file of collectSourceFiles(path.resolve(folder)).files) {
    if (!file.path.startsWith(PLATFORM_FOLDER)) local.set(file.path, fs.readFileSync(file.absolute));
  }

  const changed = [...local].filter(([name, bytes]) => !stored.has(name) || !bytesOf(stored.get(name)!).equals(bytes)).map(([name]) => name);
  const removed = [...stored.keys()].filter((name) => !local.has(name) && !name.startsWith(PLATFORM_FOLDER) && !(name === STAGED_PACKAGE && !local.has(STAGED_PACKAGE)));
  const gone = new Set(removed);
  const kept = tree.files.filter((file) => !gone.has(file.path) && !local.has(file.path)).map((file) => ({ path: file.path, content: file.content ?? "", encoding: file.encoding ?? ("utf8" as const) }));
  const sent = [...local].map(([name, bytes]) => sentFileOf(name, bytes));

  return { files: [...kept, ...sent].sort((a, b) => a.path.localeCompare(b.path, "en")), changed, removed };
}

export function mergedChange(tree: StoredTree, given: { files: SentFile[]; remove: string[] }): Change | { bad: string } {
  const next = new Map<string, SentFile>(tree.files.map((file) => [file.path, { path: file.path, content: file.content ?? "", encoding: file.encoding ?? "utf8" }]));

  for (const file of given.files) next.set(file.path, file);

  for (const name of given.remove) {
    if (!next.delete(name)) return { bad: `${name} is not in the stored source, so it cannot be removed.` };
  }

  return { files: [...next.values()].sort((a, b) => a.path.localeCompare(b.path, "en")), changed: given.files.map((file) => file.path), removed: given.remove };
}

function changesOf(raw: unknown): Row | null {
  if (!isRow(raw) || !Array.isArray(raw.added) || !Array.isArray(raw.changed) || !Array.isArray(raw.removed)) return null;

  return { added: raw.added.map(String), changed: raw.changed.map(String), removed: raw.removed.map(String), changesFrom: "platform" };
}

export async function sendTree(args: {
  api: ProjectApi;
  base: string | undefined;
  body: Row;
  value: Row;
  approvalId: string;
  description: string;
}): Promise<string> {
  const { api, base, body, value, approvalId } = args;
  const project = projectOf(api);
  const sent = await projectApiSend<Row>(api, "PUT", "source-files", body);

  if (sent.ok) {
    const stored = changesOf(sent.json.changes);

    return envelope({
      ok: true,
      command: SOURCE_WRITE_COMMAND,
      status: "written",
      value: { ...value, ...(stored ?? {}), treeSha: sent.json.treeSha ?? null, written: sent.json.written ?? null },
      hint: `The new source is stored and no build started: ${PROJECT_BUILD}.`,
    });
  }

  const asked = isRow(sent.body) && isRow(sent.body.approvalRequest) ? sent.body.approvalRequest : null;

  if (!approvalId && sent.status === 403 && sent.code === "APPROVAL_REQUIRED" && asked && isRow(asked.scope)) {
    return requestApprovalAfterRefusal({
      command: SOURCE_WRITE_COMMAND,
      action: text(asked.action) || SOURCE_REPLACE_ACTION,
      scope: asked.scope as Record<string, string>,
      description: args.description,
      token: api.token,
      ref: api.ref,
      api: base,
      refusedStatus: "write-refused",
      platformAsked: true,
      nextCall: { tool: SOURCE_WRITE_COMMAND, args: { project } },
    });
  }

  return readFailure(api, SOURCE_WRITE_COMMAND, sent, value, base, approvalId);
}
