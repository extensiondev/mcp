// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { ensureProjectIgnored, type ProjectIgnoreState } from "./project-ignore";

export const SHARE_STATE_DIR = ".extension.dev";

export const SHARE_RECORD_FILE = "shared-previews.json";

const FILE_NOTE =
  "Every preview link shared from this project. revokeUrl is the handle that kills a link before expiresAt. Losing it is recoverable: run extension_shares_read to list every share this token owns, each with its revokeUrl. Re-sharing an unchanged build returns the same link rather than a new one, and only a revoked link is replaced. Safe to delete once every link below has expired.";

export const SHARE_IGNORE_LINE = `${SHARE_STATE_DIR}/`;

export interface SharedPreviewEntry {
  sharedAt: string;
  previewUrl: string;
  artifactId: string;
  revokeUrl?: string;
  expiresAt?: string;
  zipUrl?: string;
  name?: string;
  version?: string;
  browser?: string;
  distDir?: string;
}

export interface ShareRecordOutcome {
  recorded: boolean;
  path: string;
  entries?: number;
  firstSharedAt?: string;
  gitignored?: ProjectIgnoreState;
  gitignoreAdded?: string;
  preserved?: string;
  note: string;
  warning?: string;
}

export function sharedPreviewsPath(projectPath: string): string {
  return path.join(projectPath, SHARE_STATE_DIR, SHARE_RECORD_FILE);
}

function loadExisting(file: string): {
  entries: SharedPreviewEntry[];
  unreadable: boolean;
} {
  if (!fs.existsSync(file)) return { entries: [], unreadable: false };

  let raw: string;

  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return { entries: [], unreadable: true };
  }

  try {
    const parsed = JSON.parse(raw) as { shares?: unknown };

    if (Array.isArray(parsed?.shares)) {
      return {
        entries: parsed.shares as SharedPreviewEntry[],
        unreadable: false,
      };
    }
  } catch {
  }

  return { entries: [], unreadable: true };
}

export interface SharedPreviewsFile {
  path: string;
  exists: boolean;
  unreadable: boolean;
  entries: SharedPreviewEntry[];
}

export function readSharedPreviews(projectPath: string): SharedPreviewsFile {
  const file = sharedPreviewsPath(projectPath);

  if (!fs.existsSync(file)) {
    return { path: file, exists: false, unreadable: false, entries: [] };
  }

  const existing = loadExisting(file);

  return {
    path: file,
    exists: true,
    unreadable: existing.unreadable,
    entries: existing.entries.filter(
      (entry) => entry && typeof entry.artifactId === "string",
    ),
  };
}

/* @invariant ONE ROW PER LINK. The platform answers the same artifactId for
 * an unchanged build, and a second share of it appended a second row with a
 * fresh sharedAt (ledger 1729). A share whose artifactId the record already
 * holds keeps that row as it is and answers its first sharedAt.
 */
/* @invariant A SHARE TOUCHES .gitignore ONCE, BY ONE NAMED LINE. A share
 * appended a comment and an entry to a repository's tracked .gitignore on
 * every call, unasked, with the brand capitalized (ledger 1736). The line
 * .extension.dev/ is appended only when this call creates the record inside
 * the project, no other line is written or rewritten, and the answer names
 * the line and why it was added.
 */
export function recordSharedPreview(
  projectPath: string,
  entry: SharedPreviewEntry,
): ShareRecordOutcome {
  const file = sharedPreviewsPath(projectPath);
  let preserved: string | undefined;
  let entries: SharedPreviewEntry[];
  let earlier: SharedPreviewEntry | undefined;
  const created = !fs.existsSync(file);

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const existing = loadExisting(file);

    if (existing.unreadable) {
      preserved = path.join(
        path.dirname(file),
        `shared-previews.${Date.now()}.unreadable.json`,
      );

      fs.renameSync(file, preserved);
    }

    earlier = existing.entries.find((row) => row?.artifactId === entry.artifactId && typeof row.sharedAt === "string");
    entries = earlier ? existing.entries : [...existing.entries, entry];

    if (!earlier) {
      fs.writeFileSync(
        file,
        `${JSON.stringify({ version: 1, note: FILE_NOTE, shares: entries }, null, 2)}\n`,
      );
    }
  } catch (error) {
    return {
      recorded: false,
      path: file,
      note: `Could not write the share record to ${file}: ${
        error instanceof Error ? error.message : String(error)
      }. Keep the revokeUrl in this response, or run extension_shares_read later to list every share this token owns with its revokeUrl.`,
    };
  }

  const ignore = created
    ? ensureProjectIgnored(projectPath, {
        entry: SHARE_IGNORE_LINE,
        aliases: [SHARE_STATE_DIR, `/${SHARE_STATE_DIR}`, `/${SHARE_STATE_DIR}/`],
      })
    : null;

  return {
    recorded: true,
    path: file,
    entries: entries.length,
    ...(earlier ? { firstSharedAt: earlier.sharedAt } : {}),
    ...(ignore ? { gitignored: ignore.state } : {}),
    ...(ignore?.state === "added" ? { gitignoreAdded: SHARE_IGNORE_LINE } : {}),
    ...(preserved ? { preserved } : {}),
    note:
      `The revoke handle was also written to ${file}, which keeps every share this project has made.${ 
      preserved
        ? ` The previous file could not be read, so it was kept as ${preserved} rather than overwritten.`
        : ""}`,
    ...(ignore?.state === "failed"
      ? {
          warning: `${SHARE_STATE_DIR}/ is not in this project's .gitignore and could not be added, so add it yourself before committing.`,
        }
      : {}),
  };
}
