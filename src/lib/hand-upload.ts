// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { packageFileOf, type PackageScope } from "./package-address";
import { text } from "./row";

export interface RequirementRow {
  id: string;
  label: string;
  required: boolean;
  format: string;
  status: "have" | "missing" | "unknown";
  satisfiedBy: string;
  how: string;
  docs?: string;
  actual?: string;
  value?: string;
  push?: string;
  pushError?: string;
  dashboardTab?: string;
  dashboardUrl?: string;
}

export interface HandUpload {
  browser: string;
  sha: string;
  head?: string;
  headRoute?: string;
}

export const SOURCE_FIRST_ROUTE =
  'build it with extension_builds_act (action: "rebuild") when the platform already holds this source; an uploaded project takes it by a re-seed first, extension_project_create with this projectPath, and a project built from a repository also builds on a push';

const SHORT = 7;

export const CONSOLE_FIRST_SUBMISSION = "The project's stores page in the console shows the same first submission.";

export const HAND_UPLOAD_ROWS: Record<string, { store: string; how: string }> = {
  "chrome.item": {
    store: "chrome",
    how: 'Call extension_submit {action: "first-submission", store: "chrome"} once: its guided window creates the item, attaches the platform\'s verified package, fills the listing and saves the item on the project, so nothing is pasted by hand.',
  },
  "edge.product": {
    store: "edge",
    how: 'Call extension_submit {action: "first-submission", store: "edge"} once: its guided window creates the product, uploads the platform\'s verified package, fills the listing and saves the Product ID on the project, so nothing is pasted by hand.',
  },
};

export function handUploadOf(scope: PackageScope, answered?: unknown): HandUpload {
  const parsed = packageFileOf(answered);
  const browser = text(scope.browser) || parsed?.browser || "chrome";
  const sha = text(scope.sha) || parsed?.sha || "";
  const head = text(scope.head);
  const headRoute = text(scope.headRoute);

  return { browser, sha, ...(head ? { head } : {}), ...(headRoute ? { headRoute } : {}) };
}

function unbuiltHead(upload: HandUpload): string {
  const head = text(upload.head).toLowerCase().slice(0, SHORT);
  const sha = upload.sha.toLowerCase();
  if (!head || (sha && (sha.startsWith(head) || head.startsWith(sha.slice(0, SHORT))))) return "";

  return head;
}

/* @invariant A FIRST PACKAGE IS NEVER A BUILD OLDER THAN THE SOURCE (ledger
 * 1549). On 2026-12-05 the Chrome preflight told the owner to upload build
 * a7fe956 as the item's first package while the same answer knew HEAD
 * b765693, with a new permission, had no platform build: the item would
 * have been created and first reviewed on old code. When the caller names
 * a HEAD the platform has not built, the first-submission step leads with
 * building it and mentions the stale build only as older than the source.
 */
export function sourceFirstSentence(upload: HandUpload): string {
  const head = unbuiltHead(upload);
  if (!head) return "";

  const older = upload.sha ? `build ${upload.sha} is older than your source, and ` : "";

  return `Build your current source first: ${older}HEAD ${head} has no platform build yet; ${text(upload.headRoute) || SOURCE_FIRST_ROUTE}.`;
}

export function platformVersionNote(nextVersion?: string): string {
  const next = text(nextVersion);

  return `Every later platform upload carries the store version <manifest version>.<n>, numbered by the platform${next ? `; the next one is ${next}` : ""}.`;
}

export function handUploadHow(id: string, upload: HandUpload, nextVersion?: string): string {
  const row = HAND_UPLOAD_ROWS[id];
  if (!row) return "";

  return [sourceFirstSentence(upload), row.how, platformVersionNote(nextVersion), CONSOLE_FIRST_SUBMISSION].filter(Boolean).join(" ");
}

export function withHandUploadRows(rows: RequirementRow[], scope: PackageScope, nextVersion?: string): RequirementRow[] {
  return rows.map((row) => {
    const known = HAND_UPLOAD_ROWS[row.id];
    if (!known || row.status === "have") return row;

    return { ...row, how: handUploadHow(row.id, handUploadOf({ ...scope, browser: known.store }), nextVersion) };
  });
}
