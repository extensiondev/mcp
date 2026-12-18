import { describe, it, expect, beforeEach, vi } from "vitest";

import { PURPOSE_PINNED_COMMIT } from "../lib/purpose-templates";
import { readTemplateSource } from "../tools/get-template-source";

vi.mock("../lib/templates-cache", () => ({
  getTemplateBySlug: async (slug: string) =>
    slug === "ask-this-page"
      ? {
          slug: "ask-this-page",
          description: "Ask about the page",
          uiFramework: "",
          surfaces: ["sidebar"],
          permissions: [],
          configFiles: ["tsconfig.json"],
          files: ["templates/ask-this-page/src/manifest.json"],
          shelf: "purpose",
        }
      : slug === "action"
      ? {
          slug: "action",
          description: "An action template",
          uiFramework: "vanilla",
          surfaces: ["action"],
          permissions: [],
          patternExplanation: "",
          keyFiles: [],
          configFiles: ["tsconfig.json", "extension.config.js"],
          repositoryUrl: "https://example.invalid/action",
          files: ["action/src/images/icon.png", "action/manifest.json"],
        }
      : null,
}));

let tree: string[] | null = null;

const origins: Array<{ repo: string; commit: string; dir: string } | undefined> = [];

vi.mock("../lib/template-artifact-source", () => ({
  stripTemplatePathPrefix: (slug: string, file: string) =>
    file.startsWith(`${slug}/`) ? file.slice(slug.length + 1) : file,
  templateCatalogUrl: (slug: string) => `https://example.invalid/${slug}`,
  templateFileUrls: async (slug: string, file: string, origin?: { repo: string; commit: string; dir: string }) => {
    origins.push(origin);

    return [`https://example.invalid/${slug}/${file}`];
  },
  resolvedTemplateCommit: async () => "abc1234",
  templateFileTree: async (_slug: string, origin?: { repo: string; commit: string; dir: string }) => {
    origins.push(origin);

    return tree;
  },
}));

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0xff, 0xfe, 0xc0, 0x80,
]);

const MANIFEST = '{\n  "name": "Ação"\n}\n';
const MANIFEST_BYTES = Buffer.from(MANIFEST, "utf8");

const bytesOf = (buffer: Buffer): ArrayBuffer =>
  buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;

function serve() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      arrayBuffer: async () =>
        url.endsWith(".png") ? bytesOf(PNG) : bytesOf(MANIFEST_BYTES),
      text: async () => {
        throw new Error("text() would corrupt the bytes");
      },
    })),
  );
}

async function readValue(files: string[]) {
  const frame = JSON.parse(
    await readTemplateSource({ slug: "action", files }),
  ) as {
    hint?: string;
    value: {
      fileContents: Record<string, string>;
      fileEncodings: Record<string, string>;
    };
  };

  return frame;
}

describe("492: the file listing names every file the tool can read", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    serve();
  });

  it("lists the template's whole tree at the pin, root files included, and names the scaffolding files", async () => {
    tree = [
      ".gitignore",
      "README.md",
      "components.json",
      "extension.config.js",
      "package.json",
      "postcss.config.js",
      "screenshot.png",
      "src/manifest.json",
      "template.meta.json",
      "template.spec.ts",
      "tsconfig.json",
    ];

    const frame = JSON.parse(await readTemplateSource({ slug: "action" }));

    expect(frame.status).toBe("file-list");
    expect(frame.value.filesSource).toBe("tree");
    expect(frame.value.files).toEqual(tree);
    expect(frame.value.files).toEqual(expect.arrayContaining(["package.json", "components.json", "postcss.config.js", "tsconfig.json"]));
    expect(frame.hint).toContain("Every file of the template at sourceCommit");
    expect(frame.hint).toContain("template.meta.json, template.spec.ts, screenshot.png are catalog scaffolding that extension_create does not copy");
    expect(frame.warnings).toEqual([]);
  });

  it("reads a purpose template from extensiondev/templates at the purpose pin and says which shelf it is on", async () => {
    tree = ["package.json", "src/manifest.json"];
    origins.length = 0;

    const listing = JSON.parse(await readTemplateSource({ slug: "ask-this-page" }));
    const read = JSON.parse(await readTemplateSource({ slug: "ask-this-page", files: ["src/manifest.json"] }));
    const pin = { repo: "extensiondev/templates", commit: PURPOSE_PINNED_COMMIT, dir: "templates" };

    expect(listing.value).toMatchObject({ slug: "ask-this-page", shelf: "purpose", sourceCommit: PURPOSE_PINNED_COMMIT, files: tree });
    expect(read.value.fileContents["src/manifest.json"]).toBe(MANIFEST);
    expect(read.value.sourceCommit).toBe(PURPOSE_PINNED_COMMIT);
    expect(origins).toEqual([pin, pin]);

    origins.length = 0;
    await readTemplateSource({ slug: "action" });

    expect(origins).toEqual([undefined]);
  });

  it("falls back to the catalog's files plus its config files and says what that listing leaves out", async () => {
    tree = null;

    const frame = JSON.parse(await readTemplateSource({ slug: "action" }));

    expect(frame.value.filesSource).toBe("catalog");
    expect(frame.value.files).toEqual(["extension.config.js", "manifest.json", "src/images/icon.png", "tsconfig.json"]);
    expect(frame.warnings).toEqual([
      expect.stringContaining("leaves out root files such as package.json, README.md and STORE.md"),
    ]);

    expect(frame.hint).not.toContain("scaffolding");
  });
});

describe("a template icon reaches the agent as an image, not as mojibake", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    serve();
  });

  it("returns a png base64-encoded and round-trips it byte for byte", async () => {
    const frame = await readValue(["src/images/icon.png"]);
    expect(frame.value.fileEncodings["src/images/icon.png"]).toBe("base64");
    expect(
      Buffer.from(frame.value.fileContents["src/images/icon.png"], "base64"),
    ).toEqual(PNG);
  });

  it("names the base64 files in the hint so the agent decodes before writing", async () => {
    const frame = await readValue(["src/images/icon.png"]);
    expect(frame.hint).toContain("Base64-encoded, not text");
    expect(frame.hint).toContain("src/images/icon.png");
    expect(frame.hint).toContain("fileEncodings");
  });

  it("still returns text as text, non-ascii included, and no hint for it", async () => {
    const frame = await readValue(["manifest.json"]);
    expect(frame.value.fileEncodings["manifest.json"]).toBe("utf8");
    expect(frame.value.fileContents["manifest.json"]).toBe(MANIFEST);
    expect(frame.hint).toBeUndefined();
  });
});

describe("1143: a source read over the answer cap sends what fits and names the rest", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => bytesOf(Buffer.from("x".repeat(9_000))) })));
  });

  it("keeps whole files under 40,000 characters and lists the others in filesNotSent", async () => {
    const files = Array.from({ length: 8 }, (_, index) => `src/file${index}.js`);
    const frame = JSON.parse(await readTemplateSource({ slug: "action", files }));
    const sent = Object.keys(frame.value.fileContents);

    expect(JSON.stringify(frame.value).length).toBeLessThanOrEqual(40_000);
    expect(frame.truncated).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
    expect([...sent, ...frame.value.filesNotSent]).toEqual(files);
    expect(sent.every((file) => frame.value.fileContents[file].length === 9_000)).toBe(true);
    expect(frame.hint).toContain(JSON.stringify(frame.value.filesNotSent));
  });
});
