import { describe, it, expect, vi, beforeEach } from "vitest";

import { templateCatalogUrl } from "../lib/template-artifact-source";
import { createToolDispatcher, type ToolModule } from "../lib/tool-dispatch";
import { searchTemplates } from "../tools/list-templates";
import * as templatesTool from "../tools/templates";
import * as createTool from "../tools/create";

const ROWS = [
    {
      slug: "content-react",
      description: "A content script starter",
      uiFramework: "react",
      surfaces: ["content"],
      tags: ["react"],
      difficulty: "beginner",
      featured: true,
      useCases: ["Injecting a React widget into a page", "A panel over a site the person does not own"],
      repositoryUrl:
        "https://github.com/extension-js/templates/tree/abc/examples/content-react",
      downloads: { chrome: "https://example.com/content-react-chrome.zip" },
    },
];

vi.mock("../lib/templates-cache", () => ({
  listTemplates: async () => ROWS,
  listTemplatesWithSource: async (filters?: { surface?: string; query?: string }) => ({
    templates: filters?.query ? [] : ROWS.filter((row) => !filters?.surface || row.surfaces.includes(filters.surface)),
    source: "live",
    total: ROWS.length,
  }),
}));


beforeEach(() => {
  delete process.env.EXTENSION_DEV_API_URL;
  delete process.env.EXTENSION_DEV_CONSOLE_URL;
});

describe("templateCatalogUrl", () => {
  it("emits the templates.extension.dev detail URL with the mcp utm contract", () => {
    expect(templateCatalogUrl("react")).toBe(
      "https://templates.extension.dev/react?utm_source=mcp&utm_medium=tool",
    );
  });

  it("carries utm_source=mcp-create for the create tool", () => {
    expect(templateCatalogUrl("typescript", "mcp-create")).toBe(
      "https://templates.extension.dev/typescript?utm_source=mcp-create&utm_medium=tool",
    );
  });

  it("escapes the slug so it cannot rewrite the URL", () => {
    expect(templateCatalogUrl("a/b?c")).toBe(
      "https://templates.extension.dev/a%2Fb%3Fc?utm_source=mcp&utm_medium=tool",
    );
  });
});

describe("extension_templates_read list emission", () => {
  it("marks a purpose row with its shelf, and counts both shelves", async () => {
    ROWS.push({ ...ROWS[0]!, slug: "ask-this-page", uiFramework: "", surfaces: ["sidebar"], shelf: "purpose" } as (typeof ROWS)[number]);

    try {
      const same = JSON.parse(await searchTemplates({}));

      expect(same.value.count).toBe(2);
      expect(same.value.templates).toEqual([
        { slug: "content-react", description: "A content script starter", frameworkLabel: "react", surfaces: ["content"] },
        { slug: "ask-this-page", description: "A content script starter", frameworkLabel: "vanilla", surfaces: ["sidebar"], shelf: "purpose" },
      ]);

      expect(same.value).toMatchObject({ source: "live" });
    } finally {
      ROWS.splice(1);
    }
  });

  it("keeps the per-row URLs behind include: ['urls'], where catalogUrl sits beside repositoryUrl and downloads (ledger 503)", async () => {
    const plain = JSON.parse(await searchTemplates({}));
    expect(plain.ok).toBe(true);
    expect(Object.keys(plain.value.templates[0])).toEqual(["slug", "description", "frameworkLabel", "surfaces"]);

    const frame = JSON.parse(await searchTemplates({ include: ["urls"] }));
    expect(frame.ok).toBe(true);
    const t = frame.value.templates[0];
    expect(t.repositoryUrl).toContain("github.com/extension-js/templates");
    expect(t.downloads).toEqual({
      chrome: "https://example.com/content-react-chrome.zip",
    });

    expect(t.catalogUrl).toBe(
      "https://templates.extension.dev/content-react?utm_source=mcp&utm_medium=tool",
    );
  });

  it("916: a row is the four fields a pick needs and under 200 characters, and include: ['details'] adds the rest", async () => {
    const plain = JSON.parse(await searchTemplates({}));
    const row = plain.value.templates[0];

    expect(row).toEqual({ slug: "content-react", description: "A content script starter", frameworkLabel: "react", surfaces: ["content"] });
    expect(JSON.stringify(row).length).toBeLessThanOrEqual(200);

    const detailed = JSON.parse(await searchTemplates({ include: ["details"] })).value.templates[0];

    expect(detailed).toEqual({ ...row, tags: ["react"], difficulty: "beginner", featured: true, useCases: ROWS[0]!.useCases });
    expect(detailed.repositoryUrl).toBeUndefined();
  });

  it("916: the schema takes details beside urls and refuses any other include before the catalog is read", async () => {
    const dispatch = createToolDispatcher({ tools: [templatesTool as unknown as ToolModule], options: { features: ["local"], noShip: true } });
    const call = async (include: string[]) => JSON.parse((await dispatch({ name: "extension_templates_read", arguments: { include } })).content[0]!.text);

    expect(Object.keys((await call(["details", "urls"])).value.templates[0])).toEqual(["slug", "description", "frameworkLabel", "surfaces", "tags", "difficulty", "featured", "useCases", "repositoryUrl", "catalogUrl", "downloads"]);

    const refused = await call(["everything"]);

    expect(refused.error.code).toBe("E_INPUT_VALIDATION");
    expect(refused.hint).toContain('"details"');
    expect(refused.value.issues[0].path).toMatch(/^include/);
  });

  it("1686: surfaceMatch only keeps the templates whose sole surface is the one asked for", async () => {
    ROWS.push({ ...ROWS[0]!, slug: "pages", surfaces: ["background"] }, { ...ROWS[0]!, slug: "newtab", surfaces: ["newtab", "background"] });

    try {
      const only = JSON.parse(await searchTemplates({ surface: "background", surfaceMatch: "only" }));
      expect(only.value.templates.map((t: { slug: string }) => t.slug)).toEqual(["pages"]);
      expect(only.value.count).toBe(1);
    } finally {
      ROWS.splice(1);
    }
  });

  it("a filtered list names the catalog total and the filter it applied, and an unfiltered list carries neither", async () => {
    ROWS.push({ ...ROWS[0]!, slug: "sidebar-react", surfaces: ["sidebar"] }, { ...ROWS[0]!, slug: "action-react", surfaces: ["action"] });

    try {
      const filtered = JSON.parse(await searchTemplates({ surface: "sidebar" }));

      expect(filtered.value.count).toBe(1);
      expect(filtered.value.catalogTotal).toBe(3);
      expect(filtered.value.filter).toEqual({ surface: "sidebar" });
      expect(filtered.hint).toMatch(/^1 of 3 templates in the catalog have the sidebar surface\./);

      const whole = JSON.parse(await searchTemplates({}));

      expect(whole.value.count).toBe(3);
      expect(whole.value.catalogTotal).toBeUndefined();
      expect(whole.value.filter).toBeUndefined();
      expect(whole.hint).toBeUndefined();
    } finally {
      ROWS.splice(1);
    }
  });

  it("1701: a History or Bookmarks override ask with no match answers the newtab templates as nearest", async () => {
    ROWS.push({ ...ROWS[0]!, slug: "new-tab-react", surfaces: ["newtab"] });

    try {
      const frame = JSON.parse(await searchTemplates({ query: "history page override bookmarks page override", framework: "" }));

      expect(frame.value.count).toBe(0);
      expect(frame.value.nearest.map((t: { slug: string }) => t.slug)).toEqual(["new-tab-react"]);
      expect(frame.hint).toContain("The nearest is new-tab-react");
      expect(frame.hint).toContain("chromium: prefix");
    } finally {
      ROWS.splice(1);
    }
  });

  it("1143: a list longer than the answer cap pages with nextOffset and the next call reads the rest", async () => {
    const many = Array.from({ length: 200 }, (_, index) => ({ ...ROWS[0]!, slug: `t${index}`, description: "d".repeat(150) }));
    ROWS.push(...many);

    try {
      const dispatch = createToolDispatcher({ tools: [templatesTool as unknown as ToolModule], options: { features: ["local"], noShip: true } });
      const call = async (args: Record<string, unknown>) => JSON.parse((await dispatch({ name: "extension_templates_read", arguments: { include: ["details", "urls"], ...args } })).content[0]!.text);
      const seen: string[] = [];
      let offset: number | undefined;

      for (let page = 0; page < 10; page += 1) {
        const frame = await call(offset === undefined ? {} : { offset });

        expect(JSON.stringify(frame.value).length).toBeLessThanOrEqual(40_000);
        expect(frame.value.count).toBe(201);
        seen.push(...frame.value.templates.map((t: { slug: string }) => t.slug));

        if (frame.value.nextOffset === undefined) {
          expect(frame.truncated).toBeUndefined();
          break;
        }

        expect(frame.truncated).toBe(true);
        expect(frame.hint).toContain(`offset: ${frame.value.nextOffset}`);
        offset = frame.value.nextOffset;
      }

      expect(seen).toEqual(ROWS.map((row) => row.slug));
    } finally {
      ROWS.splice(1);
    }
  });

  it("1919: the list names the template extension_create uses with no template, once on the value and once on its row", async () => {
    ROWS.push({ ...ROWS[0]!, slug: "typescript", surfaces: ["action"] });

    try {
      const frame = JSON.parse(await searchTemplates({}));

      expect(frame.value.default).toBe(createTool.schema.inputSchema.properties.template.default);
      expect(frame.value.templates.filter((t: { default?: boolean }) => t.default).map((t: { slug: string }) => t.slug)).toEqual([frame.value.default]);
      expect(JSON.parse(await searchTemplates({ surface: "content" })).value.default).toBe("typescript");
    } finally {
      ROWS.splice(1);
    }
  });

  it("a query no template matches says so, and a theme ask on a catalog read without the theme template points to the theme editor", async () => {
    const kept = ROWS.splice(0);

    try {
      const theme = JSON.parse(await searchTemplates({ query: "browser theme colors" }));

      expect(theme.value.count).toBe(0);
      expect(theme.hint).toMatch(/^No theme template is in this catalog read: /);
      expect(theme.hint).toContain('extension_create {template: "theme"} makes one once the catalog lists it');
      expect(theme.hint).toContain("chromium:theme and firefox:theme");
      expect(theme.hint).toContain("Until then, the theme editor at https://themes.extension.dev makes one");
      expect(theme.hint).toContain('No template matches "browser theme colors".');

      const other = JSON.parse(await searchTemplates({ query: "weather radar" }));

      expect(other.hint).toBe('No template matches "weather radar". Call extension_templates_read without query for the whole catalog.');
    } finally {
      ROWS.push(...kept);
    }
  });

  it("a theme ask the filters leave empty says the theme template is listed and names its one-call create, never that it is coming", async () => {
    ROWS.push({ ...ROWS[0]!, slug: "theme", uiFramework: "", surfaces: [], shelf: "purpose" } as (typeof ROWS)[number]);

    try {
      const theme = JSON.parse(await searchTemplates({ query: "dark theme", framework: "react" }));

      expect(theme.value.count).toBe(0);
      expect(theme.hint).toMatch(/^The "theme" template is in the catalog /);
      expect(theme.hint).toContain('extension_create {template: "theme"} makes one in one call');
      expect(theme.hint).not.toContain("coming");
      expect(theme.hint).not.toContain("No theme template");
    } finally {
      ROWS.splice(1);
    }
  });
});
