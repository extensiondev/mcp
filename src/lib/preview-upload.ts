// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { NO_TOKEN_MESSAGE } from "./credentials";
import { formatBytes } from "./format-bytes";
import { PLATFORM_REQUEST_BODY_LIMIT_BYTES, PLATFORM_REQUEST_BODY_LIMIT_SOURCE } from "./listing-body-limit";
import { resolveToken } from "./publish";
import { resolveApiBase, safeApiBase } from "./login-flow";
import { bearerHeaders } from "./request-fetch";
import { identityHeaders } from "./session-identity";
import { wwwRevokeUrl } from "./artifacts-api";
import { platformHoldMessage, sawPlatformHold } from "./platform-hold";
import { withoutRedirects } from "./platform-fetch";
import { holdsSecret, isInstallConfig, isSecretFile, SECRET_FOLDERS } from "./source-archive";

type FetchImpl = typeof fetch;

const IGNORED_SEGMENTS = new Set([
  "node_modules",
  ".git",
  ".DS_Store",
  "__MACOSX",
]);

const TEXTUAL = /\.(json|js|mjs|cjs|ts|tsx|jsx|html|htm|css|svg|txt|md|map)$/i;

const MAX_FILES = 2_000;

const LARGEST_NAMED = 5;

function liveSharesFullMessage(data: Record<string, unknown> | null | undefined): string | null {
  const quota = data?.quota as { reason?: unknown; liveArtifacts?: unknown; liveBytes?: unknown; maxLiveArtifacts?: unknown; maxLiveBytes?: unknown } | undefined;
  if (data?.code !== "QUOTA_EXCEEDED" || !quota) return null;

  const megabytes = (bytes: unknown) => `${Math.round(Number(bytes) / (1024 * 1024))} MB`;
  const held =
    quota.reason === "bytes"
      ? `The owner's live shares already hold ${megabytes(quota.liveBytes)} of the ${megabytes(quota.maxLiveBytes)} they may use`
      : `The owner already holds ${Number(quota.liveArtifacts)} of the ${Number(quota.maxLiveArtifacts)} live shares they may keep`;

  return `${held}, so nothing was uploaded. extension_shares_read (action: "list") lists them; extension_shares_manage (action: "revoke", artifactId) frees one, then share again.`;
}

export interface PreviewUploadFile {
  path: string;
  content: string;
  encoding: "utf8" | "base64";
}

export interface PreviewUploadResult {
  artifactId: string;
  previewUrl: string;
  zipUrl?: string;
  revokeUrl?: string;
  expiresAt?: string;
  maxExpiresInDays?: number;
  liveShares?: { used: number; limit: number };
  leftOut: { secrets: string[] };
}

export interface DistListing {
  files: PreviewUploadFile[];
  leftOut: { secrets: string[] };
}

export type PreviewUploadOutcome =
  | { ok: true; data: PreviewUploadResult; body: unknown }
  | {
      ok: false;
      error: { name: string; message: string };
      held?: boolean;
      body?: unknown;
    };

function liveSharesOf(value: unknown): { liveShares?: { used: number; limit: number } } {
  const counted = value as { used?: unknown; limit?: unknown } | null;
  const used = counted?.used;
  const limit = counted?.limit;

  return typeof used === "number" && typeof limit === "number" && Number.isInteger(used) && Number.isInteger(limit) && used >= 0 && limit > 0
    ? { liveShares: { used, limit } }
    : {};
}

function encodeFile(
  relativePath: string,
  bytes: Buffer,
): { content: string; encoding: "utf8" | "base64" } {
  if (TEXTUAL.test(relativePath)) {
    const text = bytes.toString("utf8");

    if (Buffer.from(text, "utf8").equals(bytes)) {
      return { content: text, encoding: "utf8" };
    }
  }

  return { content: bytes.toString("base64"), encoding: "base64" };
}

export function collectDistFiles(distDir: string): DistListing {
  const files: PreviewUploadFile[] = [];
  const secrets: string[] = [];

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_SEGMENTS.has(entry.name)) continue;

      const absolute = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;

      const relative = path.relative(distDir, absolute).split(path.sep).join("/");

      if (entry.isDirectory()) {
        if (SECRET_FOLDERS.includes(entry.name)) {
          secrets.push(`${relative}/`);
          continue;
        }

        walk(absolute);
        continue;
      }

      if (!entry.isFile()) continue;

      if (isSecretFile(entry.name) || isInstallConfig(entry.name)) {
        secrets.push(relative);
        continue;
      }

      const bytes = fs.readFileSync(absolute);

      if (holdsSecret(entry.name, absolute, bytes.length)) {
        secrets.push(relative);
        continue;
      }

      const { content, encoding } = encodeFile(relative, bytes);
      files.push({ path: relative, content, encoding });
    }
  };

  walk(distDir);

  const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  return {
    files: files.sort((a, b) => byPath(a.path, b.path)),
    leftOut: { secrets: secrets.sort(byPath) },
  };
}

/* @invariant A SHARE TOO BIG FOR ONE REQUEST IS MEASURED AND REFUSED BEFORE
 * IT IS SENT. Every file of a shared build travels inside one JSON body to
 * /api/artifacts, and Vercel cuts a function request body at 4.5 MB, far
 * under the route's own 64 MiB content cap, so a 6.8 MB build went out
 * whole and came back as Vercel's raw 413 FUNCTION_PAYLOAD_TOO_LARGE page
 * (ledger 1763). The body is serialized once, measured, and refused over
 * the limit with its size, the limit and the five largest files; a 413
 * that still comes back is answered as the same refusal. */
export function previewTooLargeMessage(distDir: string, files: PreviewUploadFile[], bodyBytes: number, refusedByPlatform: boolean): string {
  const limit = `the ${formatBytes(PLATFORM_REQUEST_BODY_LIMIT_BYTES)} limit on one request (${PLATFORM_REQUEST_BODY_LIMIT_SOURCE})`;
  const fits = bodyBytes <= PLATFORM_REQUEST_BODY_LIMIT_BYTES;
  const lead = refusedByPlatform
    ? `The platform refused the share upload of ${distDir} as too large (413). The request measured ${formatBytes(bodyBytes)}${fits ? `, under ${limit} by this measure, so the platform's cap is lower than the one named here` : `, over ${limit}`}.`
    : `${distDir} is too large to share: the upload measures ${formatBytes(bodyBytes)}, over ${limit}, so nothing was sent.`;
  const largest = files
    .map((file) => ({ path: file.path, bytes: Buffer.byteLength(file.content, file.encoding), sent: Buffer.byteLength(file.content, "utf8"), base64: file.encoding === "base64" }))
    .sort((a, b) => b.sent - a.sent)
    .slice(0, LARGEST_NAMED)
    .map((file) => `${file.path} ${formatBytes(file.bytes)}${file.base64 ? ` (sent base64, ${formatBytes(file.sent)})` : ""}`)
    .join(", ");

  return `${lead} Every file goes in that one request, and images, fonts and wasm go base64-encoded, a third bigger. Largest files: ${largest}. Trim the build under the limit, starting with those: split or lazy-load the biggest bundles, shrink or drop large images and fonts, and build without source maps. No share route takes a bigger build today: extension_shares_manage action:"create" sends a platform build through the same request. For testers, extension_publish answers a link to a platform build: a page with a download and a run command for each browser.`;
}

export async function uploadPreview(options: {
  distDir: string;
  manifest: Record<string, unknown>;
  browser: string;
  api?: string;
  token?: string;
  ref?: { workspace: string; project: string } | null;
  fetchImpl?: FetchImpl;
  command?: string;
  expiresInDays?: number;
}): Promise<PreviewUploadOutcome> {
  const token = options.token ?? resolveToken({ api: options.api });

  if (!token) {
    return {
      ok: false,
      error: {
        name: "PreviewAuthError",
        message: NO_TOKEN_MESSAGE,
      },
    };
  }

  const apiCheck = safeApiBase(resolveApiBase(options.api), options.api);

  if (!apiCheck.ok) {
    return {
      ok: false,
      error: { name: "PreviewConfigError", message: apiCheck.message },
    };
  }

  let files: PreviewUploadFile[];
  let leftOut: { secrets: string[] };

  try {
    ({ files, leftOut } = collectDistFiles(options.distDir));
  } catch (err: any) {
    return {
      ok: false,
      error: {
        name: "PreviewReadError",
        message: `Could not read ${options.distDir}: ${err?.message || err}`,
      },
    };
  }

  if (files.length === 0) {
    return {
      ok: false,
      error: {
        name: "PreviewEmptyError",
        message: `${options.distDir} has no files to share.`,
      },
    };
  }

  if (files.length > MAX_FILES) {
    return {
      ok: false,
      error: {
        name: "PreviewTooLargeError",
        message: `${options.distDir} has ${files.length} files, over the ${MAX_FILES} allowed in a shared preview.`,
      },
    };
  }

  const name =
    typeof options.manifest.name === "string" && options.manifest.name.trim()
      ? (options.manifest.name as string)
      : path.basename(options.distDir);
  const version =
    typeof options.manifest.version === "string"
      ? (options.manifest.version as string)
      : undefined;

  const body = JSON.stringify({
    kind: "dist",
    ...(options.expiresInDays !== undefined ? { expiresInDays: options.expiresInDays } : {}),
    generation: {
      name,
      version,
      browser: options.browser,
      manifestVersion: options.manifest.manifest_version === 2 ? 2 : 3,
      files,
    },
  });
  const bodyBytes = Buffer.byteLength(body, "utf8");

  if (bodyBytes > PLATFORM_REQUEST_BODY_LIMIT_BYTES) {
    return {
      ok: false,
      error: { name: "PreviewTooLargeError", message: previewTooLargeMessage(options.distDir, files, bodyBytes, false) },
    };
  }

  const doFetch = options.fetchImpl ?? fetch;
  let res: Response;

  try {
    res = await withoutRedirects(doFetch)(`${apiCheck.base}/api/artifacts`, {
      method: "POST",
      headers: {
        ...bearerHeaders(token, options.ref),
        "content-type": "application/json",
        "x-extensiondev-origin": "mcp",
        ...identityHeaders(options.command ?? "extension_preview_web"),
      },
      body,
    });
  } catch (err: any) {
    return {
      ok: false,
      error: {
        name: "PreviewNetworkError",
        message: `Could not reach ${apiCheck.base}/api/artifacts: ${
          err?.message || err
        }`,
      },
    };
  }

  const text = await res.text();
  let data: Record<string, unknown>;

  try {
    data = JSON.parse(text);
  } catch {
    data = { message: text };
  }

  if (!res.ok) {
    if (sawPlatformHold(res, data)) {
      return {
        ok: false,
        held: true,
        body: data,
        error: {
          name: "PreviewHeld",
          message: platformHoldMessage(data, options.api),
        },
      };
    }

    if (res.status === 413) {
      return {
        ok: false,
        error: { name: "PreviewTooLargeError", message: previewTooLargeMessage(options.distDir, files, bodyBytes, true) },
      };
    }

    const full = res.status === 507 ? liveSharesFullMessage(data) : null;
    if (full) return { ok: false, error: { name: "LiveSharesFull", message: full } };

    return {
      ok: false,
      error: {
        name: "PreviewUploadError",
        message: `Preview upload failed (${res.status}): ${
          (data?.message as string) || text || "unknown error"
        }`,
      },
    };
  }

  const artifactId = typeof data.artifactId === "string" ? data.artifactId : "";
  const previewUrl = typeof data.previewUrl === "string" ? data.previewUrl : "";

  if (!artifactId || !previewUrl) {
    return {
      ok: false,
      error: {
        name: "PreviewUploadError",
        message:
          "The upload succeeded but the platform returned no preview link, so there is nothing to share.",
      },
    };
  }

  return {
    ok: true,
    body: data,
    data: {
      artifactId,
      previewUrl,
      zipUrl: typeof data.zipUrl === "string" ? data.zipUrl : undefined,
      revokeUrl:
        typeof data.revokeUrl === "string"
          ? wwwRevokeUrl(data.revokeUrl)
          : undefined,
      expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : undefined,
      ...(typeof data.maxExpiresInDays === "number" ? { maxExpiresInDays: data.maxExpiresInDays } : {}),
      ...liveSharesOf(data.liveShares),
      leftOut,
    },
  };
}
