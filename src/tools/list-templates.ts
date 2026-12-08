// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { listTemplatesWithSource } from "../lib/templates-cache";
import { templateCatalogUrl } from "../lib/template-artifact-source";
import { ANSWER_VALUE_CHAR_LIMIT } from "../lib/answer-cap";
import { envelope } from "../lib/envelope";
import { mcpOrigins } from "../lib/origins";

const THEME_ASK = /\bthemes?\b/i;

function noMatchHint(query: string): string {
  const theme = THEME_ASK.test(query)
    ? `No template makes a browser theme: a theme is a manifest.json with a theme key and no code. The theme editor at ${mcpOrigins().themes} makes one, exports it and creates its extension.dev project; extension_theme_verify reads the colors a theme manifest paints. `
    : "";

  return `${theme}No template matches "${query}". Call extension_templates_read without query for the whole catalog.`;
}

export async function searchTemplates(args: {
  surface?: string;
  surfaceMatch?: string;
  framework?: string;
  tags?: string[];
  featured?: boolean;
  query?: string;
  include?: string[];
  offset?: number;
}): Promise<string> {
  const read = await listTemplatesWithSource(args);
  const { source, note } = read;
  const templates =
    args.surface && args.surfaceMatch === "only"
      ? read.templates.filter((t) => t.surfaces.length === 1 && t.surfaces[0] === args.surface)
      : read.templates;
  const include = Array.isArray(args.include) ? args.include : [];
  const withUrls = include.includes("urls");
  const withDetails = include.includes("details");

  const results = templates.map((t) => ({
    slug: t.slug,
    description: t.description,
    frameworkLabel: t.uiFramework || "vanilla",
    surfaces: t.surfaces,
    ...(withDetails ? { tags: t.tags, difficulty: t.difficulty, featured: t.featured, useCases: t.useCases } : {}),
    ...(withUrls ? { repositoryUrl: t.repositoryUrl, catalogUrl: templateCatalogUrl(t.slug), downloads: t.downloads } : {}),
  }));

  const offset = Math.min(Math.max(0, Math.floor(Number(args.offset) || 0)), results.length);
  const page: typeof results = [];
  let size = JSON.stringify({ count: results.length, offset, source, nextOffset: results.length, templates: [] }).length;

  for (const row of results.slice(offset)) {
    const rowSize = JSON.stringify(row).length + 1;
    if (page.length > 0 && size + rowSize > ANSWER_VALUE_CHAR_LIMIT) break;

    page.push(row);
    size += rowSize;
  }

  const nextOffset = offset + page.length;
  const cut = nextOffset < results.length;

  return envelope({
    ok: true,
    command: "extension_templates_read",
    status: source === "live" || source === "cache" ? "listed" : "listed-from-fallback",
    value: {
      count: results.length,
      ...(offset > 0 || cut ? { offset } : {}),
      source,
      templates: page,
      ...(cut ? { nextOffset } : {}),
    },
    warnings: note ? [note] : [],
    ...(results.length === 0 && String(args.query ?? "").trim() ? { hint: noMatchHint(String(args.query).trim()) } : {}),
    ...(cut
      ? {
          truncated: true,
          hint: `${page.length} of ${results.length} templates fit in one answer (rows ${offset + 1} to ${nextOffset}). Call extension_templates_read again with the same arguments and offset: ${nextOffset} for the rest, or narrow with query, surface, framework or fewer include fields.`,
        }
      : {}),
  });
}
