import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import purposeSnapshot from "../lib/purpose-templates-meta.snapshot.json";

import type * as OsModule from "node:os";

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof OsModule>();
  const fsx = await import("node:fs");
  const fakeHome = fsx.mkdtempSync(`${actual.tmpdir()}/mcp-templates-pin-home-`);
  const homedir = () => fakeHome;

  return { ...actual, homedir, default: { ...actual, homedir } };
});

const POINTER_URL = "https://registry.test/extension-dev/catalog/latest.json";
const OTHER_COMMIT = "f".repeat(40);
const cacheDir = path.join(os.homedir(), ".cache", "extension-js");

type Served = Record<string, unknown>;

const pointerAt = (commit: string): Served => ({
  schema: "templates-catalog-channel/v1",
  channel: "latest",
  commit,
  catalog: `/extension-dev/catalog/${commit}.json`,
});

const documentAt = (commit: string, templates: Served[]): Served => ({
  schema: "templates-catalog/v1",
  source: { repo: "extension-js/templates", commit },
  generatedAt: "2026-10-20T12:55:07.279Z",
  workspace: "extension-dev",
  templates,
});

const ROW = {
  slug: "action",
  surfaces: ["action"],
  description: "A popup",
  downloads: { chrome: "https://registry.test/extension-dev/action/chrome.zip" },
};

function serve(bodies: Record<string, Served | number>) {
  const seen: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      seen.push(url);
      const body = bodies[url];
      if (body === undefined) return new Response("not found", { status: 404 });
      if (typeof body === "number") return new Response("down", { status: body });

      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );

  return seen;
}

async function load() {
  vi.resetModules();
  const source = await import("../lib/template-artifact-source");
  const cache = await import("../lib/templates-cache");
  const purpose = await import("../lib/purpose-templates");

  return { ...source, ...cache, ...purpose };
}

let savedCommit: string | undefined;

beforeEach(() => {
  savedCommit = process.env.EXTENSION_TEMPLATES_COMMIT;
  delete process.env.EXTENSION_TEMPLATES_COMMIT;
  process.env.EXTENSION_TEMPLATES_CATALOG_URL = POINTER_URL;
  fs.rmSync(cacheDir, { recursive: true, force: true });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.EXTENSION_TEMPLATES_CATALOG_URL;
  if (savedCommit === undefined) delete process.env.EXTENSION_TEMPLATES_COMMIT;
  else process.env.EXTENSION_TEMPLATES_COMMIT = savedCommit;
});

describe("492: a template's file tree is read once at the pin", () => {
  const treeUrl = (commit: string, slug: string) =>
    `https://api.github.com/repos/extension-js/templates/git/trees/${commit}:examples/${slug}?recursive=1`;

  it("lists the blobs of the pinned tree sorted, serves the second call from the memo and the next process from disk", async () => {
    const { PINNED_COMMIT, templateFileTree } = await load();
    const seen = serve({
      [treeUrl(PINNED_COMMIT, "action")]: {
        sha: "tree",
        truncated: false,
        tree: [
          { path: "src", type: "tree" },
          { path: "src/manifest.json", type: "blob" },
          { path: "package.json", type: "blob" },
          { path: ".gitignore", type: "blob" },
        ],
      },
    });

    expect(await templateFileTree("action")).toEqual([".gitignore", "package.json", "src/manifest.json"]);
    expect(await templateFileTree("action")).toEqual([".gitignore", "package.json", "src/manifest.json"]);
    expect(seen.filter((url) => url.includes("git/trees"))).toHaveLength(1);

    const cached = path.join(cacheDir, "template-trees", PINNED_COMMIT, "action.json");
    expect(JSON.parse(fs.readFileSync(cached, "utf8"))).toEqual([".gitignore", "package.json", "src/manifest.json"]);

    const fresh = await load();
    const seenAgain = serve({});
    expect(await fresh.templateFileTree("action")).toEqual([".gitignore", "package.json", "src/manifest.json"]);
    expect(seenAgain).toEqual([]);
  });

  it("answers null on a refused or truncated tree and caches nothing", async () => {
    const { PINNED_COMMIT, templateFileTree } = await load();
    const seen = serve({
      [treeUrl(PINNED_COMMIT, "action")]: 403,
      [treeUrl(PINNED_COMMIT, "huge")]: { truncated: true, tree: [{ path: "a", type: "blob" }] },
    });

    expect(await templateFileTree("action")).toBeNull();
    expect(await templateFileTree("huge")).toBeNull();
    expect(await templateFileTree("action")).toBeNull();
    expect(seen.filter((url) => url.endsWith("action?recursive=1"))).toHaveLength(2);
    expect(fs.existsSync(path.join(cacheDir, "template-trees"))).toBe(false);
  });
});

describe("the registry catalog behind extension_templates_read", () => {
  it("lists the pinned catalog live, downloads included, and asks raw GitHub for nothing", async () => {
    const { PINNED_COMMIT, listTemplatesWithSource, resolvedTemplateCommit } = await load();
    const seen = serve({
      [POINTER_URL]: pointerAt(PINNED_COMMIT),
      [`https://registry.test/extension-dev/catalog/${PINNED_COMMIT}.json`]: documentAt(
        PINNED_COMMIT,
        [ROW],
      ),
    });

    const listed = await listTemplatesWithSource();
    const framework = listed.templates.filter((t) => !t.shelf);

    expect(listed.source).toBe("live");
    expect(framework.map((t) => t.slug)).toEqual(["action"]);
    expect(framework[0]!.downloads).toEqual(ROW.downloads);
    expect(await resolvedTemplateCommit()).toBe(PINNED_COMMIT);
    expect(seen.some((url) => new URL(url).hostname === "raw.githubusercontent.com")).toBe(false);
  });

  it("refuses a pointer at another commit and reads raw GitHub at the pin instead", async () => {
    const { PINNED_COMMIT, listTemplatesWithSource, resolvedTemplateCommit, templateFileUrls } =
      await load();
    const seen = serve({
      [POINTER_URL]: pointerAt(OTHER_COMMIT),
      [`https://registry.test/extension-dev/catalog/${OTHER_COMMIT}.json`]: documentAt(
        OTHER_COMMIT,
        [{ ...ROW, slug: "from-the-moved-pointer" }],
      ),
      [`https://raw.githubusercontent.com/extension-js/templates/${PINNED_COMMIT}/templates-meta.json`]:
        { version: "2", templates: [{ ...ROW, slug: "from-raw-github" }] },
    });

    const listed = await listTemplatesWithSource();

    expect(listed.templates.filter((t) => !t.shelf).map((t) => t.slug)).toEqual(["from-raw-github"]);
    expect(seen).not.toContain(
      `https://registry.test/extension-dev/catalog/${OTHER_COMMIT}.json`,
    );

    expect(await resolvedTemplateCommit()).toBe(PINNED_COMMIT);
    expect(await templateFileUrls("action", "examples/action/src/manifest.json")).toEqual([
      `https://raw.githubusercontent.com/extension-js/templates/${PINNED_COMMIT}/examples/action/src/manifest.json`,
    ]);
  });

  it("ignores a cached catalog that is not the pinned document and serves the snapshot offline", async () => {
    const { listTemplatesWithSource } = await load();
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, "templates-meta.json"),
      JSON.stringify({ templates: [{ ...ROW, surfaces: ["action"] }] }),
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    const read = await listTemplatesWithSource({ surface: "devtools" });

    expect(read.source).toBe("bundled-snapshot");
    expect(read.templates.length).toBeGreaterThan(0);
  });

  it("ignores a cached catalog cut at another commit", async () => {
    const { listTemplatesWithSource } = await load();
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, "templates-meta.json"),
      JSON.stringify(documentAt(OTHER_COMMIT, [{ ...ROW, surfaces: ["devtools"] }])),
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    const read = await listTemplatesWithSource({});

    expect(read.source).toBe("bundled-snapshot");
    expect(read.templates.some((t) => t.slug === "action")).toBe(true);
  });

  it("drops a document cut at another commit and names both shas in the fallback note", async () => {
    const { PINNED_COMMIT, fetchTemplatesMetaWithSource } = await load();
    serve({
      [POINTER_URL]: pointerAt(PINNED_COMMIT),
      [`https://registry.test/extension-dev/catalog/${PINNED_COMMIT}.json`]: documentAt(
        OTHER_COMMIT,
        [ROW],
      ),
      [`https://raw.githubusercontent.com/extension-js/templates/${PINNED_COMMIT}/templates-meta.json`]: 503,
    });

    const read = await fetchTemplatesMetaWithSource();

    expect(read.source).toBe("bundled-snapshot");
    expect(read.note).toContain(OTHER_COMMIT);
    expect(read.note).toContain(PINNED_COMMIT);
    expect(fs.existsSync(path.join(cacheDir, "templates-meta.json"))).toBe(false);
  });
});

describe("the purpose shelf beside the Extension.js catalog", () => {
  const PURPOSE_POINTER_URL = "https://registry.test/extension-dev/catalog/purpose/latest.json";

  const purposePointerAt = (commit: string): Served => ({
    schema: "templates-catalog-channel/v1",
    channel: "latest",
    commit,
    catalog: `/extension-dev/catalog/purpose/${commit}.json`,
  });

  const purposeDocumentAt = (commit: string, templates: Served[]): Served => ({
    schema: "templates-catalog/v1",
    source: { repo: "extensiondev/templates", commit },
    generatedAt: "2026-12-18T13:01:21.322Z",
    workspace: "extension-dev",
    templates,
  });

  const PURPOSE_ROW = { ...ROW, slug: "ask-this-page", description: "Ask about the page", surfaces: ["sidebar"], shelf: "purpose" };

  it("lists both shelves live at their pins, marks only the purpose rows, and drops a purpose slug the framework catalog already names", async () => {
    const { PINNED_COMMIT, PURPOSE_PINNED_COMMIT, listTemplatesWithSource } = await load();
    serve({
      [POINTER_URL]: pointerAt(PINNED_COMMIT),
      [`https://registry.test/extension-dev/catalog/${PINNED_COMMIT}.json`]: documentAt(PINNED_COMMIT, [ROW]),
      [PURPOSE_POINTER_URL]: purposePointerAt(PURPOSE_PINNED_COMMIT),
      [`https://registry.test/extension-dev/catalog/purpose/${PURPOSE_PINNED_COMMIT}.json`]: purposeDocumentAt(PURPOSE_PINNED_COMMIT, [
        PURPOSE_ROW,
        { ...PURPOSE_ROW, slug: "theme", description: "Colors for the browser", shelf: "theme" },
        { ...PURPOSE_ROW, slug: "action" },
      ]),
    });

    const listed = await listTemplatesWithSource();

    expect(listed.source).toBe("live");
    expect(listed.purposeSource).toBe("live");
    expect(listed.total).toBe(3);
    expect(listed.templates.map((t) => [t.slug, t.shelf])).toEqual([["ask-this-page", "purpose"], ["theme", "theme"], ["action", undefined]]);
    expect((await listTemplatesWithSource({ query: "ask about the page" })).templates.map((t) => t.slug)).toEqual(["ask-this-page"]);
  });

  it("refuses a purpose pointer at another commit and lists the bundled purpose snapshot, cut at the pin, with no warning", async () => {
    const { PINNED_COMMIT, PURPOSE_PINNED_COMMIT, listTemplatesWithSource } = await load();
    const seen = serve({
      [POINTER_URL]: pointerAt(PINNED_COMMIT),
      [`https://registry.test/extension-dev/catalog/${PINNED_COMMIT}.json`]: documentAt(PINNED_COMMIT, [ROW]),
      [PURPOSE_POINTER_URL]: purposePointerAt(OTHER_COMMIT),
      [`https://registry.test/extension-dev/catalog/purpose/${OTHER_COMMIT}.json`]: purposeDocumentAt(OTHER_COMMIT, [{ ...PURPOSE_ROW, slug: "moved" }]),
    });

    const listed = await listTemplatesWithSource();
    const purpose = listed.templates.filter((t) => t.shelf);

    expect(listed.purposeSource).toBe("bundled-snapshot");
    expect(listed.note).toBeUndefined();
    expect(purpose.map((t) => t.slug)).toEqual(purposeSnapshot.templates.map((t) => t.slug));
    expect(purpose.some((t) => t.slug === "moved")).toBe(false);
    expect(seen).not.toContain(`https://registry.test/extension-dev/catalog/purpose/${OTHER_COMMIT}.json`);
    expect(purposeSnapshot.source).toEqual({ repo: "extensiondev/templates", commit: PURPOSE_PINNED_COMMIT });
  });

  it("answers every purpose template that lists files, by list and by slug, with no network", async () => {
    const { getTemplateBySlug, listTemplatesWithSource } = await load();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    const seedable = purposeSnapshot.templates.filter((t) => t.files.length > 0).map((t) => t.slug);
    const listed = new Set((await listTemplatesWithSource()).templates.map((t) => t.slug));

    expect(seedable.length).toBeGreaterThan(0);

    for (const slug of seedable) {
      expect(listed.has(slug), slug).toBe(true);
      expect((await getTemplateBySlug(slug))?.shelf, slug).toBeTruthy();
    }
  });

  it("reads a purpose template's tree and files from extensiondev/templates at the purpose pin", async () => {
    const { PURPOSE_PINNED_COMMIT, purposeOrigin, templateFileTree, templateFileUrls } = await load();
    const seen = serve({
      [`https://api.github.com/repos/extensiondev/templates/git/trees/${PURPOSE_PINNED_COMMIT}:templates/ask-this-page?recursive=1`]: {
        truncated: false,
        tree: [{ path: "src/manifest.json", type: "blob" }, { path: "package.json", type: "blob" }],
      },
    });

    expect(await templateFileTree("ask-this-page", purposeOrigin())).toEqual(["package.json", "src/manifest.json"]);
    expect(seen).toHaveLength(1);
    expect(await templateFileUrls("ask-this-page", "templates/ask-this-page/src/manifest.json", purposeOrigin())).toEqual([
      `https://raw.githubusercontent.com/extensiondev/templates/${PURPOSE_PINNED_COMMIT}/templates/ask-this-page/src/manifest.json`,
    ]);
  });
});
