// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { listTemplates, listTemplatesWithSource } from "../lib/templates-cache";
import { DEFAULT_TEMPLATE, templateCatalogUrl } from "../lib/template-artifact-source";
import { ANSWER_VALUE_CHAR_LIMIT } from "../lib/answer-cap";
import { envelope } from "../lib/envelope";
import { mcpOrigins } from "../lib/origins";

const THEME_ASK = /\bthemes?\b/i;
const OVERRIDE_PAGE_ASK = /\b(history|bookmarks?)\b/i;

async function noMatchHint(query: string): Promise<string> {
  if (!THEME_ASK.test(query)) return `No template matches "${query}". Call extension_templates_read without query for the whole catalog.`;

  const listed = (await listTemplates()).some((t) => t.slug === "theme");
  const theme = listed
    ? `The "theme" template is in the catalog (a manifest.json with chromium:theme and firefox:theme keys, icons, no code), but this query or filter left it out: extension_create {template: "theme"} makes one in one call, and extension_theme_verify reads the colors a theme manifest paints. `
    : `No theme template is in this catalog read: a "theme" template (a manifest.json with chromium:theme and firefox:theme keys, icons, no code) is published, and extension_create {template: "theme"} makes one once the catalog lists it. Until then, the theme editor at ${mcpOrigins().themes} makes one, exports it and creates its extension.dev project; extension_theme_verify reads the colors a theme manifest paints. `;

  return `${theme}No template matches "${query}". Call extension_templates_read without query for the whole catalog.`;
}

async function nearestOverrideTemplates(framework: string | undefined): Promise<Array<{ slug: string; description: string; frameworkLabel: string; surfaces: string[] }>> {
  const sameFramework = (await listTemplatesWithSource({ surface: "newtab", framework })).templates;
  const rows = sameFramework.length > 0 || framework === undefined ? sameFramework : (await listTemplatesWithSource({ surface: "newtab" })).templates;

  return rows.slice(0, 5).map((t) => ({ slug: t.slug, description: t.description, frameworkLabel: t.uiFramework || "vanilla", surfaces: t.surfaces }));
}

function overrideHint(query: string, nearest: Array<{ slug: string }>): string {
  return `No template matches "${query}". The nearest is ${nearest[0]!.slug} (value.nearest): a newtab template, and the History and Bookmarks overrides use the same manifest key. Create from it, then rename chrome_url_overrides.newtab to history or bookmarks under the chromium: prefix, since only Chromium browsers override those two pages.`;
}

interface AppliedFilter {
  surface?: string;
  surfaceMatch?: string;
  framework?: string;
  tags?: string[];
  featured?: true;
  query?: string;
}

function appliedFilter(args: { surface?: string; surfaceMatch?: string; framework?: string; tags?: string[]; featured?: boolean }, query: string): AppliedFilter {
  return {
    ...(args.surface ? { surface: args.surface, ...(args.surfaceMatch ? { surfaceMatch: args.surfaceMatch } : {}) } : {}),
    ...(args.framework !== undefined ? { framework: args.framework } : {}),
    ...(args.tags?.length ? { tags: args.tags } : {}),
    ...(args.featured ? { featured: true as const } : {}),
    ...(query ? { query } : {}),
  };
}

function filterLine(count: number, total: number, filter: AppliedFilter): string {
  const parts = [
    ...(filter.surface ? [`have ${filter.surfaceMatch === "only" ? "only " : ""}the ${filter.surface} surface`] : []),
    ...(filter.framework !== undefined ? [filter.framework ? `use ${filter.framework}` : "use no UI framework"] : []),
    ...(filter.tags ? [`carry the tag ${filter.tags.join(" or ")}`] : []),
    ...(filter.featured ? ["are featured"] : []),
    ...(filter.query ? [`match "${filter.query}"`] : []),
  ];

  return `${count} of ${total} templates in the catalog ${parts.join(" and ")}. value.filter names the filter; extension_templates_read without it lists all ${total}.`;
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
  const query = String(args.query ?? "").trim();
  const filter = appliedFilter(args, query);
  const filtered = Object.keys(filter).length > 0;
  const scope = filtered ? { catalogTotal: read.total, filter } : {};
  const overrideAsk = templates.length === 0 && OVERRIDE_PAGE_ASK.test(query) ? await nearestOverrideTemplates(args.framework) : null;
  const include = Array.isArray(args.include) ? args.include : [];
  const withUrls = include.includes("urls");
  const withDetails = include.includes("details");

  const results = templates.map((t) => ({
    slug: t.slug,
    description: t.description,
    frameworkLabel: t.uiFramework || "vanilla",
    surfaces: t.surfaces,
    ...(t.shelf ? { shelf: t.shelf } : {}),
    ...(t.slug === DEFAULT_TEMPLATE ? { default: true } : {}),
    ...(withDetails ? { tags: t.tags, difficulty: t.difficulty, featured: t.featured, useCases: t.useCases } : {}),
    ...(withUrls ? { repositoryUrl: t.repositoryUrl, catalogUrl: templateCatalogUrl(t.slug), downloads: t.downloads } : {}),
  }));

  const offset = Math.min(Math.max(0, Math.floor(Number(args.offset) || 0)), results.length);
  const page: typeof results = [];
  let size = JSON.stringify({ count: results.length, ...scope, offset, source, default: DEFAULT_TEMPLATE, nextOffset: results.length, templates: [] }).length;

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
      ...scope,
      ...(offset > 0 || cut ? { offset } : {}),
      source,
      default: DEFAULT_TEMPLATE,
      templates: page,
      ...(cut ? { nextOffset } : {}),
      ...(overrideAsk?.length ? { nearest: overrideAsk } : {}),
    },
    warnings: note ? [note] : [],
    ...(filtered && results.length > 0 && !cut ? { hint: filterLine(results.length, read.total, filter) } : {}),
    ...(results.length === 0 && query ? { hint: overrideAsk?.length ? overrideHint(query, overrideAsk) : await noMatchHint(query) } : {}),
    ...(cut
      ? {
          truncated: true,
          hint: `${filtered ? `${filterLine(results.length, read.total, filter)} ` : ""}${page.length} of ${results.length} templates fit in one answer (rows ${offset + 1} to ${nextOffset}). Call extension_templates_read again with the same arguments and offset: ${nextOffset} for the rest, or narrow with query, surface, framework or fewer include fields.`,
        }
      : {}),
  });
}
