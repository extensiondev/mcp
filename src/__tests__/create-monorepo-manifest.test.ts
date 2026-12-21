
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, vi, afterEach } from "vitest";

import { DEFAULT_SERVER_OPTIONS, setServerOptions } from "../lib/tool-policy";

import type * as ExecModule from "../lib/exec";


let manifestRel = "packages/extension/src/manifest.json";
let withMcpJson = false;

const TEMPLATE_MCP_JSON = {
  mcpServers: {
    "extension-dev": { type: "stdio", command: "npx", args: ["-y", "@extension.dev/mcp@latest"], env: {} },
    extensionjs: { type: "http", url: "https://extensionjs.mintlify.app/mcp" },
  },
};

vi.mock("extension-create", () => ({
  extensionCreate: vi.fn(async (input: string, opts: { template: string }) => {
    const target = path.resolve(input);
    const manifest = path.join(target, manifestRel);
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, "{}");

    const mcpJson = path.join(target, ".mcp.json");
    if (withMcpJson && !fs.existsSync(mcpJson)) fs.writeFileSync(mcpJson, JSON.stringify(TEMPLATE_MCP_JSON));

    return { projectPath: target, projectName: path.basename(target), template: opts.template, depsInstalled: true, packageManager: "npm" };
  }),
}));

const installs: Array<{ command: string; args: string[]; cwd: string }> = [];
vi.mock("../lib/exec", async (importOriginal) => ({
  ...(await importOriginal<typeof ExecModule>()),
  runPackageInstall: async (command: string, args: string[], options: { cwd: string }) => {
    installs.push({ command, args, cwd: options.cwd });

    return { code: 0, timedOut: false, output: "" };
  },
}));

vi.mock("../lib/npm-latest", () => ({ npmLatest: async () => "9.9.9" }));

const create = await import("../tools/create");
const validate = await import("../tools/manifest-validate");
const { looksLikeExtensionFolder } = await import("../lib/source-archive");
const { PROJECT_CREATE_LOCAL } = await import("../tools/project-create-local");

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-create-monorepo-"));
  tmpDirs.push(dir);

  return dir;
}

afterEach(() => {
  manifestRel = "packages/extension/src/manifest.json";
  withMcpJson = false;
  installs.length = 0;
  setServerOptions(DEFAULT_SERVER_OPTIONS);
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("extension_create finds the manifest the way the scaffolder does on a monorepo template", () => {
  it("accepts a manifest at packages/extension/src and names it", async () => {
    const parent = tmpDir();
    const out = JSON.parse(await create.handler({ projectName: "mono", parentDir: parent, template: "sidebar-monorepo-turborepo" }));
    expect(out.ok).toBe(true);
    expect(out.status).toBe("created");
    expect(out.value.manifestPath).toBe(path.join(parent, "mono", "packages", "extension", "src", "manifest.json"));
  });

  it("still calls a scaffold with no manifest within depth 3 incomplete, and says where it looked", async () => {
    manifestRel = "a/b/c/d/manifest.json";
    const parent = tmpDir();
    const out = JSON.parse(await create.handler({ projectName: "deep", parentDir: parent }));
    expect(out.ok).toBe(false);
    expect(out.status).toBe("scaffold-incomplete");
    expect(out.error.message).toMatch(/depth 3/);
  });

  it("skips node_modules the way the scaffolder does", () => {
    const root = tmpDir();
    fs.mkdirSync(path.join(root, "node_modules", "dep"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules", "dep", "manifest.json"), "{}");
    expect(create.findScaffoldManifest(root)).toBeNull();
    fs.mkdirSync(path.join(root, "extension", "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "extension", "src", "manifest.json"), "{}");
    expect(create.findScaffoldManifest(root)).toBe(path.join(root, "extension", "src", "manifest.json"));
  });
});

describe("a project whose manifest sits in a subfolder is read as the engine reads it", () => {
  const write = (root: string, rel: string, content = JSON.stringify({ manifest_version: 3, name: "Lens", version: "1.0.0" })) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };

  const validated = async (root: string) => JSON.parse(await validate.handler({ projectPath: root, browsers: ["chrome"] }));

  it.each([["extension/manifest.json"], ["a/b/src/manifest.json"], ["extensions/lens/manifest.json"]])("reads the one manifest at %s and skips the built copies", async (rel) => {
    const root = tmpDir();
    write(root, "package.json", "{}");
    write(root, "dist/chrome/manifest.json");
    write(root, "build/manifest.json");
    write(root, rel);

    expect((await validated(root)).value.valid).toBe(true);
    expect(looksLikeExtensionFolder(root)).toBe(false);
  });

  it("names every folder when several hold one, and asks for rootDirectory on an upload", async () => {
    const root = tmpDir();
    write(root, "package.json", "{}");
    write(root, "chrome/manifest.json");
    const one = PROJECT_CREATE_LOCAL.readUploadSource(root);
    write(root, "firefox/manifest.json");
    const out = await validated(root);

    expect([out.ok, out.error.code]).toEqual([false, "E_MANIFEST_NOT_FOUND"]);
    expect(out.error.message).toContain("(chrome, firefox)");
    expect(one).toEqual({ kind: "no-manifest", candidates: ["chrome"], notWorkspace: true });
    expect(PROJECT_CREATE_LOCAL.readUploadSource(root)).toEqual({ kind: "no-manifest", candidates: ["chrome", "firefox"], notWorkspace: true });
  });

  it("leaves a framework that writes its own manifest and a manifest four folders down alone", async () => {
    const wxt = tmpDir();
    write(wxt, "wxt.config.ts", "export default {}");
    write(wxt, "fixtures/manifest.json");
    const deep = tmpDir();
    write(deep, "package.json", "{}");
    write(deep, "a/b/c/d/manifest.json");

    expect([(await validated(wxt)).ok, (await validated(deep)).ok]).toEqual([false, false]);
  });
});

describe("template none puts Extension.js into an extension that exists (ledger 2118)", () => {
  const MANIFEST = '{\n    "manifest_version": 3,\n    "name": "__MSG_title__",\n    "default_locale": "en",\n    "version": "1.2.0",\n    "permissions": ["tabs", "storage"]\n}\n';

  const folder = (files: Record<string, string>): string => {
    const root = tmpDir();

    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    }

    return root;
  };

  const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
  const adopt = async (projectName: string, install = true) => JSON.parse(await create.handler({ projectName, template: "none", install }));

  it("adds the scripts, the dependency, the ignore lines and the Firefox ID, keeps the author's lines, and a second call writes nothing", async () => {
    const root = folder({
      "manifest.json": MANIFEST,
      "package.json": '{\n\t"name": "lens",\n\t"scripts": {\n\t\t"test": "node t.js"\n\t}\n}',
      "pnpm-lock.yaml": "",
      ".gitignore": "/dist/",
      ".git/config": '[remote "origin"]\n\turl = https://github.com/Ada/tab-lens.git\n',
    });
    const out = await adopt(root);
    const pkg = JSON.parse(read(root, "package.json"));

    expect(out.status).toBe("adopted");
    expect(out.value.wrote.map((write: { file: string }) => write.file)).toEqual(["package.json", ".gitignore", "manifest.json"]);
    expect(pkg.scripts).toMatchObject({ test: "node t.js", dev: "extension dev", "build:edge": "extension build --browser=edge" });
    expect(pkg.devDependencies).toEqual({ extension: "^9.9.9" });
    expect(read(root, "package.json")).toContain('\n\t"name": "lens"');
    expect(read(root, ".gitignore")).toBe("/dist/\nnode_modules\n.extension-js\n");
    expect(read(root, "manifest.json").startsWith(MANIFEST.slice(0, MANIFEST.lastIndexOf("\n}")))).toBe(true);
    expect(JSON.parse(read(root, "manifest.json")).browser_specific_settings).toEqual({ gecko: { id: "tab-lens@ada.github.io" } });
    expect(installs).toEqual([{ command: "pnpm", args: expect.arrayContaining(["install", "--ignore-scripts", "--no-frozen-lockfile"]), cwd: root }]);
    expect(installs[0]!.args).not.toContain("--frozen-lockfile");
    expect(await adopt(root, false)).toMatchObject({ status: "already-adopted", value: { wrote: [] } });
  });

  it("suggests an ID from the _locales name and writes none when the project shows no owner", async () => {
    const root = folder({ "manifest.json": MANIFEST, "_locales/en/messages.json": '{"title":{"message":"Tab Lens"}}' });
    const out = await adopt(root, false);

    expect(read(root, "manifest.json")).toBe(MANIFEST);
    expect(out.warnings.join(" ")).toContain('"tab-lens@example.com"');
    expect(out.value.depsInstalled).toBe(false);
    expect(installs).toEqual([]);
  });

  it.each([
    ["a dev script that means something else", { "manifest.json": MANIFEST, "package.json": '{"scripts":{"dev":"vite"}}' }, "script-clash", '"dev": "vite"'],
    ["a package.json that does not parse", { "manifest.json": MANIFEST, "package.json": "{" }, "package-unreadable", "package.json"],
    ["a project another framework builds", { "manifest.json": MANIFEST, "wxt.config.ts": "" }, "other-framework", "WXT"],
    ["a folder with no manifest", { "readme.md": "" }, "manifest-not-found", "holds no manifest.json"],
  ])("refuses %s and leaves the folder as it was", async (_label, files, status, words) => {
    const root = folder(files as Record<string, string>);
    const out = await adopt(root);

    expect([out.ok, out.status]).toEqual([false, status]);
    expect(out.error.message).toContain(words);
    expect(fs.readdirSync(root).sort()).toEqual(Object.keys(files).sort());
    expect(installs).toEqual([]);
  });
});

describe("extension_create and the template's .mcp.json (ledger 1554)", () => {
  const mcpJsonAt = (dir: string): string => path.join(dir, ".mcp.json");

  it("sets the extension-dev entry to this server's features, points the docs server at Extension.js's own domain and says so", async () => {
    withMcpJson = true;
    setServerOptions({ features: ["local", "platform"], noShip: true });
    const parent = tmpDir();
    const out = JSON.parse(await create.handler({ projectName: "probe", parentDir: parent, template: "x" }));
    const written = JSON.parse(fs.readFileSync(mcpJsonAt(path.join(parent, "probe")), "utf8"));

    expect(written.mcpServers["extension-dev"].args).toEqual(["-y", "@extension.dev/mcp@latest", "--features=local,platform", "--no-ship"]);
    expect(written.mcpServers.extensionjs).toEqual({ type: "http", url: "https://extension.js.org/mcp" });
    expect(JSON.stringify(written)).not.toContain(parent);
    expect(out.value.sayToPerson).toContain("I also wrote .mcp.json, which connects extension-dev (the extension.dev server with --features=local,platform");
    expect(out.value.sayToPerson).toContain("clients such as Claude Code ask you to approve it the first time the folder opens");
    expect(out.value.nextSteps.join(" ")).toContain("Say value.sayToPerson");
  });

  it("removes the template's copy on mcpJson: false and says it was left out", async () => {
    withMcpJson = true;
    const parent = tmpDir();
    const out = JSON.parse(await create.handler({ projectName: "probe", parentDir: parent, template: "x", mcpJson: false }));

    expect(fs.existsSync(mcpJsonAt(path.join(parent, "probe")))).toBe(false);
    expect(out.value.sayToPerson).toContain("I left out the template's .mcp.json (mcpJson: false)");
  });

  it("never rewrites a .mcp.json the folder already had, even with mcpJson: false", async () => {
    withMcpJson = true;
    const parent = tmpDir();
    const own = JSON.stringify({ mcpServers: { mine: { command: "my-server" } } });
    fs.mkdirSync(path.join(parent, "probe"));
    fs.writeFileSync(mcpJsonAt(path.join(parent, "probe")), own);
    const out = JSON.parse(await create.handler({ projectName: "probe", parentDir: parent, template: "x", mcpJson: false }));

    expect(fs.readFileSync(mcpJsonAt(path.join(parent, "probe")), "utf8")).toBe(own);
    expect(out.value.sayToPerson).toContain("already had its own .mcp.json");
  });
});
