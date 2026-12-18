// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { PROD_ORIGINS } from "@extension.dev/urls/origins";

import bundledFrameworkSnapshot from "./templates-meta.snapshot.json";
import bundledPurposeSnapshot from "./purpose-templates-meta.snapshot.json";

import type { TemplateMeta, TemplateOrigin } from "./types";

export const PURPOSE_PINNED_COMMIT = "d86ca0e4d1845a54fe27e29d66da0303feca578b";

const PURPOSE_REPO = "extensiondev/templates";

const PURPOSE_DIR = "templates";

const CATALOG_SCHEMA = "templates-catalog/v1";

const READ_BUDGET_MS = 4000;

const KEPT_MS = 5 * 60 * 1000;

export type PurposeSource = "live" | "bundled-snapshot";

interface PurposeRead {
  templates: TemplateMeta[];
  source: PurposeSource;
  note?: string;
}

export function purposeOrigin(): TemplateOrigin {
  return { repo: PURPOSE_REPO, commit: PURPOSE_PINNED_COMMIT, dir: PURPOSE_DIR };
}

function purposeTemplateTreeUrl(slug: string): string {
  return `https://github.com/${PURPOSE_REPO}/tree/${PURPOSE_PINNED_COMMIT}/${PURPOSE_DIR}/${encodeURIComponent(slug)}`;
}

function purposePointerUrl(): string {
  const frameworkPointer =
    (process.env.EXTENSION_TEMPLATES_CATALOG_URL || "").trim() || `${PROD_ORIGINS.registry}/extension-dev/catalog/latest.json`;

  return new URL("purpose/latest.json", frameworkPointer).toString();
}

function shelved(rows: unknown): TemplateMeta[] {
  if (!Array.isArray(rows)) return [];

  return rows.flatMap((row) => {
    const template = row as TemplateMeta | null;
    if (!template || typeof template.slug !== "string" || !template.slug) return [];

    return [{ ...template, shelf: typeof template.shelf === "string" && template.shelf ? template.shelf : "purpose" }];
  });
}

function commitOf(document: unknown): string {
  const read = document as { schema?: unknown; source?: { commit?: unknown } } | null;
  if (read?.schema !== CATALOG_SCHEMA) return "";

  return String(read.source?.commit ?? "").trim();
}

async function readJson(url: string): Promise<Record<string, unknown> | null> {
  const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(READ_BUDGET_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);

  const body = (await response.json()) as unknown;

  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

async function readLive(): Promise<TemplateMeta[]> {
  const pointerUrl = purposePointerUrl();
  const pointer = await readJson(pointerUrl);
  const commit = String(pointer?.commit ?? "").trim();

  if (commit !== PURPOSE_PINNED_COMMIT) {
    throw new Error(`the purpose catalog pointer names commit ${commit || "(none)"} while this package pins ${PURPOSE_PINNED_COMMIT}`);
  }

  const catalogPath = typeof pointer?.catalog === "string" && pointer.catalog ? pointer.catalog : `${commit}.json`;
  const documentUrl = new URL(catalogPath, pointerUrl);
  if (documentUrl.origin !== new URL(pointerUrl).origin) throw new Error(`the purpose catalog pointer names a document on another host (${documentUrl.origin})`);

  const document = await readJson(documentUrl.toString());

  if (commitOf(document) !== PURPOSE_PINNED_COMMIT) {
    throw new Error(`the purpose catalog document describes commit ${commitOf(document) || "(none)"} while this package pins ${PURPOSE_PINNED_COMMIT}`);
  }

  const templates = shelved(document?.templates);
  if (templates.length === 0) throw new Error(`${documentUrl} lists no templates`);

  return templates;
}

function readBundled(why: string): PurposeRead {
  const snapshotCommit = commitOf(bundledPurposeSnapshot);

  return {
    templates: shelved((bundledPurposeSnapshot as { templates?: unknown }).templates),
    source: "bundled-snapshot",
    ...(snapshotCommit === PURPOSE_PINNED_COMMIT
      ? {}
      : { note: `The purpose templates came from the snapshot bundled with this package, cut at ${snapshotCommit || "an unknown commit"} while it pins ${PURPOSE_PINNED_COMMIT}, because the live read failed (${why}).` }),
  };
}

let kept: { until: number; reading: Promise<PurposeRead> } | null = null;

export function readPurposeCatalog(): Promise<PurposeRead> {
  if (kept && kept.until > Date.now()) return kept.reading;

  const reading = readLive().then(
    (templates): PurposeRead => ({ templates, source: "live" }),
    (err: unknown) => readBundled(err instanceof Error ? err.message : String(err)),
  );

  kept = { until: Date.now() + KEPT_MS, reading };

  return reading;
}

export async function purposeTemplateBySlug(slug: string): Promise<TemplateMeta | undefined> {
  return (await readPurposeCatalog()).templates.find((template) => template.slug === slug);
}

export function pinnedPurposeScaffold(template: string): string | null {
  const slug = template.trim();
  const listed = (bundledPurposeSnapshot as { templates?: Array<{ slug?: unknown }> }).templates ?? [];
  const framework = (bundledFrameworkSnapshot as { templates?: Array<{ slug?: unknown }> }).templates ?? [];

  if (!listed.some((row) => row.slug === slug) || framework.some((row) => row.slug === slug)) return null;

  return purposeTemplateTreeUrl(slug);
}
