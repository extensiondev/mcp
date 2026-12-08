// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { searchTemplates } from "./list-templates";
import { readTemplateSource } from "./get-template-source";
import { envelope } from "../lib/envelope";

export const schema = {
  name: "extension_templates_read",
  description:
    "Browse the template catalog or read a template's files. Answers slugs with surfaces and framework, or file contents; extension_create makes a project from one, extension_feature_plan plans a surface, extension_project_create puts a folder on extension.dev. Slugs: 'javascript' (plain), 'typescript', shadcn 'sidebar-shadcn'; AI templates tag 'ai'.",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: {
        type: "string",
        enum: ["list", "source"],
        default: "list",
        description: "list searches; source reads one template's files.",
      },
      slug: {
        type: "string",
        description:
          "source: the template, e.g. 'content-react'.",
      },
      files: {
        type: "array",
        items: { type: "string" },
        description:
          "source: paths to read; omit for the listing.",
      },
      query: {
        type: "string",
        description:
          "list: keywords or a natural phrase.",
      },
      surface: {
        type: "string",
        enum: ["content", "sidebar", "newtab", "background"],
        description:
          "list: surface; for a popup use query:'action'.",
      },
      surfaceMatch: {
        type: "string",
        enum: ["any", "only"],
        description: "list: 'only' keeps templates whose sole surface is surface, e.g. background-only.",
      },
      framework: {
        type: "string",
        enum: ["react", "vue", "svelte", "preact", ""],
        description: "list: UI framework; empty string is vanilla.",
      },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "list: tags, e.g. ['ai'].",
      },
      featured: {
        type: "boolean",
        description: "list: featured only.",
      },
      include: {
        type: "array",
        items: { type: "string", enum: ["details", "urls"] },
        description: "list: details adds tags, difficulty, featured, useCases; urls adds repositoryUrl, catalogUrl, downloads.",
      },
      offset: {
        type: "integer",
        description: "list: a cut answer's nextOffset.",
      },
    },
    required: [],
  },
};

export async function handler(args: {
  action?: string;
  slug?: string;
  files?: string[];
  query?: string;
  include?: string[];
  surface?: string;
  surfaceMatch?: string;
  framework?: string;
  tags?: string[];
  featured?: boolean;
  offset?: number;
}): Promise<string> {
  if ((args.action ?? "list") === "source" || (!args.action && args.slug)) {
    if (!args.slug) {
      return envelope({
        ok: false,
        command: "extension_templates_read",
        status: "bad-request",
        error: {
          code: "E_BAD_REQUEST",
          message: "action 'source' needs a slug.",
        },
        hint: 'Call extension_templates_read with action: "list" to find one.',
      });
    }

    return readTemplateSource({ slug: args.slug, files: args.files });
  }

  return searchTemplates({
    surface: args.surface,
    surfaceMatch: args.surfaceMatch,
    framework: args.framework,
    tags: args.tags,
    featured: args.featured,
    query: args.query,
    include: args.include,
    offset: args.offset,
  });
}
