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
import { text } from "../lib/row";
import { SOURCE_READ_COMMAND, SOURCE_WRITE_COMMAND, SOURCE_WRITE_MAX_BYTES, cleanPath, folderChange, folderRefusal, mergedChange, openSource, projectOf, readFailure, readTree, refused, sendTree, sourceChanged, type SentFile } from "../lib/stored-source";

export interface SourceWriteArgs {
  project?: string;
  files?: Array<{ path?: unknown; content?: unknown; encoding?: unknown }>;
  remove?: string[];
  from?: string;
  baseTreeSha?: string;
  approvalId?: string;
  restoreVersionId?: string;
  api?: string;
}

export const schema = {
  name: SOURCE_WRITE_COMMAND,
  description: `Change the source a project stores on extension.dev; answers the paths changed and the new treeSha. files adds or replaces, remove deletes, or from sends what a folder on this machine changes. Needs baseTreeSha from ${SOURCE_READ_COMMAND}. A person approves each change at the hint's link, then call again with project and approvalId. Starts no build.`,
  inputSchema: {
    type: "object" as const,
    properties: {
      project: PROJECT_TOKEN_INPUT,
      files: {
        type: "array",
        items: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative path." },
            content: { type: "string", description: "Text, or base64." },
            encoding: { type: "string", enum: ["utf8", "base64"], default: "utf8", description: "How content is written." },
          },
          required: ["path", "content"],
        },
        description: "Files to add or replace.",
      },
      remove: { type: "array", items: { type: "string" }, description: "Stored entries to delete." },
      from: { type: "string", description: "Folder to send in place of files and remove." },
      baseTreeSha: { type: "string", description: "treeSha the change was made on." },
      approvalId: { type: "string", description: "Once approved; alone, it writes the approved tree." },
      restoreVersionId: { type: "string", description: "A kept version to put back." },
      api: API_BASE,
    },
    required: [],
  },
};

function givenFiles(files: SourceWriteArgs["files"]): SentFile[] | string {
  const sent: SentFile[] = [];

  for (const entry of files ?? []) {
    const name = cleanPath(entry?.path);

    if (!name) return "Each file needs a relative path inside the project, with no '..', '.', empty or backslash segment.";
    if (typeof entry.content !== "string") return `${name} needs a string content.`;

    sent.push({ path: name, content: entry.content, encoding: entry.encoding === "base64" ? "base64" : "utf8" });
  }

  return sent;
}

export async function handler(args: SourceWriteArgs): Promise<string> {
  const base = text(args.api) || undefined;
  const approvalId = text(args.approvalId);
  const restore = text(args.restoreVersionId);
  const from = text(args.from) ? path.resolve(text(args.from)) : "";
  const files = givenFiles(args.files);
  const remove = (args.remove ?? []).map(cleanPath);

  if (typeof files === "string") return refused(SOURCE_WRITE_COMMAND, files);
  if (remove.some((entry) => entry === null)) return refused(SOURCE_WRITE_COMMAND, "Each path to remove is relative to the project, with no '..', '.', empty or backslash segment.");

  const edits = files.length > 0 || remove.length > 0;

  if ([edits, Boolean(from), Boolean(restore)].filter(Boolean).length > 1) return refused(SOURCE_WRITE_COMMAND, "Send one of files and remove, from, or restoreVersionId in a call.");

  const unfit = from ? folderRefusal(SOURCE_WRITE_COMMAND, from, "source") : null;
  if (unfit) return unfit;

  const opened = await openSource(SOURCE_WRITE_COMMAND, args);
  if ("out" in opened) return opened.out;

  const { api } = opened;
  const project = projectOf(api);
  const givenBase = text(args.baseTreeSha).toLowerCase();
  const send = (body: Record<string, unknown>, value: Record<string, unknown>, description: string) => sendTree({ api, base, body: { ...body, ...(approvalId ? { approvalId } : {}) }, value, approvalId, description });

  if (restore) return send({ restoreVersionId: restore, baseTreeSha: givenBase }, { project, restoreVersionId: restore }, `Put back version ${restore} of the stored source of ${project}. No build starts.`);

  if (approvalId && !edits && !from) return send(givenBase ? { baseTreeSha: givenBase } : {}, { project, approvalId }, "");

  if (!edits && !from) return refused(SOURCE_WRITE_COMMAND, "Send files to add or replace, paths to remove, or a from folder.", { project });

  const read = await readTree(api);
  if (!read.ok) return readFailure(api, SOURCE_WRITE_COMMAND, read, { project }, base, approvalId);

  const tree = read.json;

  if (!givenBase && !approvalId && tree.treeSha) {
    return envelope({
      ok: false,
      command: SOURCE_WRITE_COMMAND,
      status: "bad-request",
      value: { project, needs: "baseTreeSha" },
      error: { code: "E_BAD_REQUEST", message: "baseTreeSha is missing, so this change could overwrite a newer file. Nothing was written and no approval was asked for." },
      hint: `Read the source again with ${SOURCE_READ_COMMAND}, redo the change on what it answers, and pass its value.treeSha as baseTreeSha.`,
    });
  }

  const baseTreeSha = givenBase || tree.treeSha;

  if (baseTreeSha !== tree.treeSha) return sourceChanged(SOURCE_WRITE_COMMAND, { project, baseTreeSha, treeSha: tree.treeSha }, approvalId);

  const change = from ? folderChange(from, tree) : mergedChange(tree, { files, remove: remove as string[] });

  if ("bad" in change) return refused(SOURCE_WRITE_COMMAND, change.bad, { project });

  if (!change.changed.length && !change.removed.length) {
    return envelope({ ok: true, command: SOURCE_WRITE_COMMAND, status: "unchanged", value: { project, treeSha: tree.treeSha, from }, hint: "This folder matches the stored source file for file, so nothing was sent and no approval was asked for." });
  }

  const body = { files: change.files, baseTreeSha };
  const bytes = Buffer.byteLength(JSON.stringify(body));

  if (bytes > SOURCE_WRITE_MAX_BYTES) {
    const largest = change.files
      .map((file) => ({ path: file.path, bytes: Buffer.byteLength(file.content) }))
      .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path, "en"))
      .slice(0, 5);

    return envelope({
      ok: false,
      command: SOURCE_WRITE_COMMAND,
      status: "source-too-large",
      value: { project, bytes, limitBytes: SOURCE_WRITE_MAX_BYTES, largest },
      error: {
        code: "E_BAD_REQUEST",
        message: `This write sends ${bytes} bytes, binary files as base64, over the 4 MB (${SOURCE_WRITE_MAX_BYTES} bytes) one write carries. Each write sends the whole stored tree, unchanged files included, in one request, and extension.dev takes no write in parts under one approval, so splitting the change into smaller writes does not get under it. Nothing was written and no approval was asked for.`,
      },
      hint: `Biggest files as sent: ${largest.map((file) => `${file.path} ${file.bytes} bytes`).join(", ")}. The tree has to shrink by ${bytes - SOURCE_WRITE_MAX_BYTES} bytes: remove or shrink those files, or re-seed the project from its folder with extension_project_create {projectPath}, which uploads it zipped (4 MB zipped at most) and starts one build.`,
    });
  }

  return send(body, { project, changed: change.changed, removed: change.removed, ...(from ? { from } : {}) }, `Replace the stored source of ${project}: ${change.changed.length} file(s) added or changed, ${change.removed.length} removed. No build starts.`);
}
