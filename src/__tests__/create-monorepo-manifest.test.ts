
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, vi, afterEach } from "vitest";

import { DEFAULT_SERVER_OPTIONS, setServerOptions } from "../lib/tool-policy";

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

const create = await import("../tools/create");

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-create-monorepo-"));
  tmpDirs.push(dir);

  return dir;
}

afterEach(() => {
  manifestRel = "packages/extension/src/manifest.json";
  withMcpJson = false;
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
