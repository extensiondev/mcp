// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PROD_ORIGINS } from "@extension.dev/urls/origins";

import { mcpOrigins } from "./origins";
import { dropTrailing } from "./linear-text";

import type { TemplateOrigin } from "./types";

const DEFAULT_CATALOG_URL = `${PROD_ORIGINS.registry}/extension-dev/catalog/latest.json`;

const CATALOG_SCHEMA = "templates-catalog/v1";

export const DEFAULT_TEMPLATE = "typescript";

export const PINNED_COMMIT = "93fb4babea70e98caf4c4ec64a115ab7808c650f";

const CHANNEL_CACHE_TTL_MS = 5 * 60 * 1000;

function catalogPointerUrl(): string {
  return (process.env.EXTENSION_TEMPLATES_CATALOG_URL || "").trim() || DEFAULT_CATALOG_URL;
}

function pinnedCommitOverride(): string {
  return (process.env.EXTENSION_TEMPLATES_COMMIT || "").trim();
}

export function pinnedTemplateCommit(): string {
  return pinnedCommitOverride() || PINNED_COMMIT;
}

const FRAMEWORK_REPO = "extension-js/templates";

export function frameworkOrigin(): TemplateOrigin {
  return { repo: FRAMEWORK_REPO, commit: pinnedTemplateCommit(), dir: "examples" };
}

function rawBase(repo: string, commit: string): string {
  return `https://raw.githubusercontent.com/${repo}/${commit}`;
}

function catalogDocumentUrl(pointerUrl: string, catalogPath: string): string {
  return new URL(catalogPath, pointerUrl).toString();
}

/* @invariant
 * A CATALOG CUT AT ANOTHER COMMIT IS REFUSED, NEVER SILENTLY SERVED.
 *
 * extension_create scaffolds from the engine's own copy of the pinned corpus,
 * and the template reads here hand the agent files from raw GitHub at the same
 * pin, so a catalog listing files at another commit would describe templates
 * the create tool does not scaffold. The registry channel pointer moves when
 * the templates app publishes, and this server never follows it on its own:
 * a pointer or a document naming another commit is dropped and the resolver
 * falls back to raw GitHub at the pin. The document's reason is returned as a
 * sentence so the tool's fallback note can carry both shas to the agent.
 */
export function isPinnedCatalog(payload: unknown): boolean {
  const document = payload as { schema?: unknown; source?: { commit?: unknown } } | null;
  if (document?.schema !== CATALOG_SCHEMA) return false;

  return String(document.source?.commit ?? "").trim() === pinnedTemplateCommit();
}

export function catalogCommitProblem(payload: unknown): string | null {
  const document = payload as {
    schema?: unknown;
    source?: { commit?: unknown };
  } | null;
  if (document?.schema !== CATALOG_SCHEMA) return null;

  const commit = String(document.source?.commit ?? "").trim();
  if (commit === pinnedTemplateCommit()) return null;

  return `the catalog document describes commit ${commit || "(none)"} while this package pins ${pinnedTemplateCommit()}`;
}

type ResolvedRelease = {
  commit: string;
  catalogUrl: string;
};

let releaseCache: ResolvedRelease | null = null;
let releaseCacheExpiresAt = 0;
let releaseRefusedUntil = 0;
let releaseRequest: Promise<ResolvedRelease | null> | null = null;

async function resolveRelease(): Promise<ResolvedRelease | null> {
  const now = Date.now();
  if (releaseCache && now < releaseCacheExpiresAt) return releaseCache;
  if (now < releaseRefusedUntil) return null;
  if (releaseRequest) return releaseRequest;

  const pointerUrl = catalogPointerUrl();
  const override = pinnedCommitOverride();

  if (override) {
    releaseCache = {
      commit: override,
      catalogUrl: catalogDocumentUrl(pointerUrl, `${override}.json`),
    };

    releaseCacheExpiresAt = now + CHANNEL_CACHE_TTL_MS;

    return releaseCache;
  }

  releaseRequest = (async () => {
    try {
      const response = await fetch(pointerUrl, {
        headers: { Accept: "application/json" },
      });
      if (!response.ok) return null;

      const pointer = (await response.json()) as { commit?: string; catalog?: string };
      const commit = String(pointer?.commit || "").trim();
      if (!commit) return null;

      if (commit !== PINNED_COMMIT) {
        process.stderr.write(
          `[extension-mcp] the templates catalog pointer names commit ${commit} while this package pins ${PINNED_COMMIT}; reading the pinned corpus instead.\n`,
        );

        releaseRefusedUntil = Date.now() + CHANNEL_CACHE_TTL_MS;

        return null;
      }

      const catalogPath = String(pointer?.catalog || "").trim() || `${commit}.json`;
      releaseCache = {
        commit,
        catalogUrl: catalogDocumentUrl(pointerUrl, catalogPath),
      };

      releaseCacheExpiresAt = Date.now() + CHANNEL_CACHE_TTL_MS;

      return releaseCache;
    } catch {
      return null;
    }
  })();

  try {
    return await releaseRequest;
  } finally {
    releaseRequest = null;
  }
}

export type TemplateCatalogUtmSource = "mcp" | "mcp-create";

export function templateCatalogUrl(
  slug: string,
  utmSource: TemplateCatalogUtmSource = "mcp",
): string {
  const origin = dropTrailing(mcpOrigins().templates, "/");

  return `${origin}/${encodeURIComponent(slug)}?utm_source=${utmSource}&utm_medium=tool`;
}

export async function resolvedTemplateCommit(): Promise<string> {
  const release = await resolveRelease();

  return release?.commit || pinnedTemplateCommit();
}

export async function templateMetaUrls(): Promise<string[]> {
  const urls: string[] = [];
  const release = await resolveRelease();
  if (release) urls.push(release.catalogUrl);

  urls.push(`${rawBase(FRAMEWORK_REPO, pinnedTemplateCommit())}/templates-meta.json`);

  return urls;
}

export function stripTemplatePathPrefix(
  slug: string,
  relativePath: string,
): string {
  for (const dir of ["public", "examples", "templates"]) {
    const prefix = `${dir}/${slug}/`;
    if (relativePath.startsWith(prefix)) return relativePath.slice(prefix.length);
  }

  return relativePath;
}

const treeMemo = new Map<string, Promise<string[] | null>>();

function treeCacheFile(commit: string, slug: string): string {
  return path.join(os.homedir(), ".cache", "extension-js", "template-trees", commit, `${slug}.json`);
}

function readCachedTree(file: string): string[] | null {
  try {
    const cached: unknown = JSON.parse(fs.readFileSync(file, "utf8"));

    return Array.isArray(cached) && cached.length > 0 && cached.every((entry) => typeof entry === "string")
      ? (cached as string[])
      : null;
  } catch {
    return null;
  }
}

function writeCachedTree(file: string, files: string[]): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmpFile = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(files));
    fs.renameSync(tmpFile, file);
  } catch {
  }
}

async function fetchTemplateTree(origin: TemplateOrigin, slug: string): Promise<string[] | null> {
  try {
    const response = await fetch(
      `https://api.github.com/repos/${origin.repo}/git/trees/${origin.commit}:${origin.dir}/${encodeURIComponent(slug)}?recursive=1`,
      { headers: { Accept: "application/vnd.github+json" } },
    );
    if (!response.ok) return null;

    const body = (await response.json()) as {
      truncated?: boolean;
      tree?: Array<{ type?: string; path?: string }>;
    };
    if (body.truncated || !Array.isArray(body.tree)) return null;

    const files = body.tree
      .filter((entry) => entry.type === "blob" && typeof entry.path === "string")
      .map((entry) => entry.path as string)
      .sort();

    return files.length > 0 ? files : null;
  } catch {
    return null;
  }
}

export async function templateFileTree(slug: string, origin: TemplateOrigin = frameworkOrigin()): Promise<string[] | null> {
  const commit = origin.commit;
  const key = `${commit}/${slug}`;
  const pending = treeMemo.get(key);
  if (pending) return pending;

  const request = (async () => {
    const file = treeCacheFile(commit, slug);
    const cached = readCachedTree(file);
    if (cached) return cached;

    const files = await fetchTemplateTree(origin, slug);
    if (files) writeCachedTree(file, files);
    else treeMemo.delete(key);

    return files;
  })();

  treeMemo.set(key, request);

  return request;
}

export async function templateFileUrls(
  slug: string,
  relativePath: string,
  origin: TemplateOrigin = frameworkOrigin(),
): Promise<string[]> {
  const relative = stripTemplatePathPrefix(slug, relativePath);

  return [`${rawBase(origin.repo, origin.commit)}/${origin.dir}/${slug}/${relative}`];
}
