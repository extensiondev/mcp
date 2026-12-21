// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import bundledFrameworkSnapshot from "./templates-meta.snapshot.json";
import bundledPurposeSnapshot from "./purpose-templates-meta.snapshot.json";

import type { TemplateMeta, TemplateOrigin } from "./types";

export const PURPOSE_PINNED_COMMIT = "c4ad90709a05e6fcfa2bc05c975725f6f3d5e319";

const PURPOSE_REPO = "extensiondev/templates";

const PURPOSE_DIR = "templates";

export function purposeOrigin(): TemplateOrigin {
  return { repo: PURPOSE_REPO, commit: PURPOSE_PINNED_COMMIT, dir: PURPOSE_DIR };
}

function purposeTemplateTreeUrl(slug: string): string {
  return `https://github.com/${PURPOSE_REPO}/tree/${PURPOSE_PINNED_COMMIT}/${PURPOSE_DIR}/${encodeURIComponent(slug)}`;
}

function shelved(rows: unknown): TemplateMeta[] {
  if (!Array.isArray(rows)) return [];

  return rows.flatMap((row) => {
    const template = row as TemplateMeta | null;
    if (!template || typeof template.slug !== "string" || !template.slug) return [];

    return [{ ...template, shelf: typeof template.shelf === "string" && template.shelf ? template.shelf : "purpose" }];
  });
}

const PURPOSE_TEMPLATES: TemplateMeta[] = shelved((bundledPurposeSnapshot as { templates?: unknown }).templates);

export function readPurposeCatalog(): TemplateMeta[] {
  return PURPOSE_TEMPLATES;
}

export function purposeTemplateBySlug(slug: string): TemplateMeta | undefined {
  return PURPOSE_TEMPLATES.find((template) => template.slug === slug);
}

export function pinnedPurposeScaffold(template: string): string | null {
  const slug = template.trim();
  const listed = (bundledPurposeSnapshot as { templates?: Array<{ slug?: unknown }> }).templates ?? [];
  const framework = (bundledFrameworkSnapshot as { templates?: Array<{ slug?: unknown }> }).templates ?? [];

  if (!listed.some((row) => row.slug === slug) || framework.some((row) => row.slug === slug)) return null;

  return purposeTemplateTreeUrl(slug);
}
