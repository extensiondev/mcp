// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { SOURCE_ARCHIVE_MAX_BYTES, zipFiles } from "./source-archive";

export const INLINE_FILES_MAX = 500;

const MANIFESTS = ["manifest.json", "src/manifest.json"];

export type InlineSource = { ok: true; zip: Buffer; bytes: number; files: number } | { ok: false; message: string };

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

  return { ok: true, zip, bytes: zip.length, files: packed.length };
}
