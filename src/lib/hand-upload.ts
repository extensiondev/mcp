// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { packageFileName, packageFileOf, printedPackageAddress, type PackageScope } from "./package-address";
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
  address: string;
  head?: string;
  headRoute?: string;
}

export const SOURCE_FIRST_ROUTE =
  'build it with extension_builds_act (action: "rebuild") when the platform already holds this source; an uploaded project takes it by a re-seed first, extension_project_create with this projectPath, and a project built from a repository also builds on a push';

const SHORT = 7;

export const HAND_UPLOAD_ROWS: Record<string, { store: string; create: string; paste: string }> = {
  "chrome.item": {
    store: "chrome",
    create: "Create the item once on the Chrome Web Store dashboard.",
    paste: "Then paste the item's dashboard address on the project's store settings page.",
  },
  "edge.product": {
    store: "edge",
    create: "Create the product once in Partner Center.",
    paste: "Then paste its Product ID (the GUID Partner Center shows) on the project's store settings page.",
  },
};

export function handUploadOf(scope: PackageScope, answered?: unknown): HandUpload {
  const parsed = packageFileOf(answered);
  const browser = text(scope.browser) || parsed?.browser || "chrome";
  const sha = text(scope.sha) || parsed?.sha || "";
  const address = sha ? printedPackageAddress(answered, { ...scope, sha, browser }) : "";
  const head = text(scope.head);
  const headRoute = text(scope.headRoute);

  return { browser, sha, address, ...(head ? { head } : {}), ...(headRoute ? { headRoute } : {}) };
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
 * a HEAD the platform has not built, the hand-upload step leads with
 * building it, names that build as the first package, and mentions the
 * stale build only as older than the source.
 */
export function sourceFirstSentence(upload: HandUpload): string {
  const head = unbuiltHead(upload);
  if (!head) return "";

  const older = upload.sha ? `build ${upload.sha} is older than your source, and ` : "";

  return `Build your current source first: ${older}HEAD ${head} has no platform build yet; ${text(upload.headRoute) || SOURCE_FIRST_ROUTE}.`;
}

export function handUploadSentence(upload: HandUpload): string {
  const head = unbuiltHead(upload);
  const file = packageFileName(upload.browser);
  if (head) return `Then download ${file} of build ${head} from its extension.dev build page once it completes, or let me save it with extension_builds_download (action: "download", buildId: "${head}", browser: "${upload.browser}"); upload it once as the item's first package.`;

  const save = upload.sha
    ? `extension_builds_download (action: "download", buildId: "${upload.sha}", browser: "${upload.browser}")`
    : `extension_builds_download (action: "download", buildId, browser: "${upload.browser}")`;
  const where = upload.sha && upload.address ? `of build ${upload.sha} at ${upload.address}` : upload.sha ? `of build ${upload.sha} from its extension.dev build page` : "of a completed build from its extension.dev build page";

  return `Download ${file} ${where}, or let me save it with ${save}; upload it once as the item's first package.`;
}

export function platformVersionNote(nextVersion?: string): string {
  const next = text(nextVersion);

  return `Every later platform upload carries the store version <manifest version>.<n>, numbered by the platform${next ? `; the next one is ${next}` : ""}.`;
}

export function handUploadHow(id: string, upload: HandUpload, nextVersion?: string): string {
  const row = HAND_UPLOAD_ROWS[id];
  if (!row) return "";

  return [sourceFirstSentence(upload), row.create, handUploadSentence(upload), platformVersionNote(nextVersion), row.paste].filter(Boolean).join(" ");
}

export function withHandUploadRows(rows: RequirementRow[], scope: PackageScope, nextVersion?: string): RequirementRow[] {
  return rows.map((row) => {
    const known = HAND_UPLOAD_ROWS[row.id];
    if (!known || row.status === "have") return row;

    return { ...row, how: handUploadHow(row.id, handUploadOf({ ...scope, browser: known.store }), nextVersion) };
  });
}
