// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { API_BASE } from "../lib/common-schema";
import { PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { envelope } from "../lib/envelope";
import { projectApiGet } from "../lib/project-api";
import { isRow, text } from "../lib/row";
import { SOURCE_READ_COMMAND, SOURCE_READ_MAX_PATHS, SOURCE_WRITE_COMMAND, bytesOf, cleanPath, folderRefusal, openSource, projectOf, pullInto, readFailure, readTree, refused, sha256Of } from "../lib/stored-source";

type Row = Record<string, unknown>;

export interface SourceReadArgs {
  project?: string;
  paths?: string[];
  versions?: boolean;
  to?: string;
  api?: string;
}

export const schema = {
  name: SOURCE_READ_COMMAND,
  description: `Read the source a project stores on extension.dev. Answers each file's path, size and sha256 and the treeSha; with paths, their contents; with versions, the kept trees; with to, it pulls the whole tree into a new or empty folder on this machine. ${SOURCE_WRITE_COMMAND} sends changes back.`,
  inputSchema: {
    type: "object" as const,
    properties: {
      project: PROJECT_TOKEN_INPUT,
      paths: { type: "array", items: { type: "string" }, description: `Up to ${SOURCE_READ_MAX_PATHS} relative paths to read.` },
      versions: { type: "boolean", description: "List the kept versions instead." },
      to: { type: "string", description: "New or empty folder to pull the tree into." },
      api: API_BASE,
    },
    required: [],
  },
};

function versionsOf(raw: unknown): Row[] {
  return Array.isArray(raw) ? raw.filter(isRow).filter((row) => typeof row.id === "string" && typeof row.treeSha === "string").map((row) => ({ id: row.id, time: row.time ?? null, treeSha: row.treeSha, complete: row.complete !== false, size: typeof row.size === "number" ? row.size : 0 })) : [];
}

export async function handler(args: SourceReadArgs): Promise<string> {
  const wanted = (args.paths ?? []).map(cleanPath);
  const to = text(args.to);
  const base = text(args.api) || undefined;

  if (wanted.some((entry) => entry === null)) return refused(SOURCE_READ_COMMAND, "Each path is relative to the project, with no '..', '.', empty or backslash segment.");
  if (wanted.length > SOURCE_READ_MAX_PATHS) return refused(SOURCE_READ_COMMAND, `Read at most ${SOURCE_READ_MAX_PATHS} paths in one call.`);
  if ([wanted.length > 0, args.versions === true, Boolean(to)].filter(Boolean).length > 1) return refused(SOURCE_READ_COMMAND, "Ask for one of paths, versions or to in a call.");

  const folder = to ? path.resolve(to) : "";
  const unfit = folder ? folderRefusal(SOURCE_READ_COMMAND, folder, "empty") : null;
  if (unfit) return unfit;

  const opened = await openSource(SOURCE_READ_COMMAND, args);
  if ("out" in opened) return opened.out;

  const { api } = opened;
  const project = projectOf(api);

  if (args.versions === true) {
    const read = await projectApiGet<Row>(api, "source-files/versions");
    if (!read.ok) return readFailure(api, SOURCE_READ_COMMAND, read, { project }, base);

    const versions = versionsOf(read.json.versions);

    return envelope({
      ok: true,
      command: SOURCE_READ_COMMAND,
      status: "versions",
      value: { project, treeSha: read.json.treeSha ?? null, total: versions.length, versions },
      hint: versions.length ? `To put one back, call ${SOURCE_WRITE_COMMAND} with restoreVersionId set to its id and value.treeSha as baseTreeSha; a person approves it like any source change.` : "extension.dev keeps no earlier version of this source yet: one is kept each time the source changes.",
    });
  }

  const read = await readTree(api, folder ? "all" : wanted.length ? (wanted as string[]) : "listing");
  if (!read.ok) return readFailure(api, SOURCE_READ_COMMAND, read, { project }, base);

  const tree = read.json;
  const root = tree.rootDirectory ? { rootDirectory: tree.rootDirectory } : {};

  if (folder) {
    const pulled = pullInto(folder, tree.files);

    if ("bad" in pulled) return refused(SOURCE_READ_COMMAND, `The stored source names ${pulled.bad}, a path outside the folder, so nothing was written.`, { project, to: folder });

    return envelope({
      ok: true,
      command: SOURCE_READ_COMMAND,
      status: "pulled",
      value: { project, ...root, treeSha: tree.treeSha, to: folder, files: pulled.written },
      hint: `Edit the files there, then ${SOURCE_WRITE_COMMAND} {project: "${project}", from: "${folder}", baseTreeSha: "${tree.treeSha ?? ""}"} sends what changed for a person to approve.`,
    });
  }

  if (!wanted.length) {
    return envelope({
      ok: true,
      command: SOURCE_READ_COMMAND,
      status: "listed",
      value: { project, ...root, treeSha: tree.treeSha, totalFiles: tree.files.length, files: tree.files.map((file) => ({ path: file.path, size: file.size ?? null, sha256: file.sha256 || sha256Of(bytesOf(file)) })) },
      hint: `Call again with paths to read file contents, or with to to pull the tree into a folder; pass value.treeSha as baseTreeSha to ${SOURCE_WRITE_COMMAND}.`,
    });
  }

  const byPath = new Map(tree.files.map((file) => [file.path, file]));
  const found = wanted.flatMap((entry) => {
    const file = byPath.get(entry as string);

    return file ? [{ path: file.path, encoding: file.encoding ?? "utf8", content: file.content ?? "" }] : [];
  });
  const missing = wanted.filter((entry) => !byPath.has(entry as string));

  return envelope({
    ok: true,
    command: SOURCE_READ_COMMAND,
    status: "read",
    value: { project, ...root, treeSha: tree.treeSha, files: found, ...(missing.length ? { missing } : {}) },
    ...(missing.length ? { warnings: [`Not in the stored source: ${missing.join(", ")}.`] } : {}),
  });
}
