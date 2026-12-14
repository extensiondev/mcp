
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { describe, it, expect } from "vitest";

import { SERVER_TITLE, tools } from "../index";
import { PACKAGE_SPEC, SERVER_NAME, buildRecipe } from "../clients";
import { renderToolsDoc, tableCell } from "../lib/docs-tools";
import { renderClientsJson, renderToolsJson } from "../lib/docs-json";
import { renderStoreMdFieldsDoc, renderStoreMdFieldsJson } from "../lib/docs-store-md-fields";
import { storeMdFieldRows } from "../lib/store-md-fields";
import { LISTING_STORES, STORE_FIELDS } from "../lib/store-md-listing";
import { TOOL_DOCS } from "../lib/docs-meta";
import { validateToolInput } from "../lib/validate-input";
import { DEFAULT_SERVER_OPTIONS, FEATURES_ENV, NO_SHIP_ENV, TOOL_POLICY, isServerFlag, resolveServerOptions, runsOnPlatform } from "../lib/tool-policy";
import { NO_AUTO_OPEN_ENV } from "../lib/approval-open";
import { NO_TELEMETRY_ENV } from "../lib/session-identity";
import { registryEnvironmentVariables } from "../lib/environment-variables";
import { ERAS, connectEra } from "./fixtures/era-client";

const require = createRequire(import.meta.url);
const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");
const DOCS = [
  "README.md",
  "llms-install.md",
  "claude/README.md",
  "claude/CLAUDE.md",
  "claude/ARCHITECTURE.md",
  "claude/rules/extension-dev.md",
  "claude/rules/cross-browser.md",
];

const PLATFORM_STORE_MD_LABELS = [
  "Name",
  "App Store name",
  "Subtitle",
  "Summary",
  "Description",
  "Category",
  "Single purpose",
  "Permissions justification",
  "Privacy policy URL",
  "Homepage",
  "Support URL",
  "Visibility",
  "Support email",
  "License",
  "Search terms",
  "Reviewer notes",
  "Release notes",
  "Certification notes",
  "Review contact name",
  "Review contact email",
  "Review contact phone",
  "Age rating",
  "Release",
  "Copyright",
];

function looseJson(objectText: string): Record<string, unknown> | null {
  const quoted = objectText
    .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":')
    .replace(/'([^'\\]*)'/g, '"$1"')
    .replace(/,\s*([}\]])/g, "$1");

  try {
    const parsed = JSON.parse(quoted);

    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

describe("the docs say what the code does", () => {
  it("renders the tool reference from the schemas, and the file on disk is that rendering", () => {
    const rendered = `${renderToolsDoc(tools.map((t) => t.schema))  }\n`;

    if (process.env.WRITE_TOOLS_DOC === "1") {
      fs.writeFileSync(fileURLToPath(new URL("../../claude/reference/mcp-tools.md", import.meta.url)), rendered);
    }

    expect([read("claude/reference/mcp-tools.md") === rendered, /^## extension_storage$/m.test(rendered), rendered.includes("| `extension_storage` | `extension_storage_read`, `extension_storage_write` |")]).toEqual([true, false, true]);
    for (const tool of tools.filter((listed) => !TOOL_POLICY[listed.schema.name]?.aliasOf)) expect(read("claude/reference/mcp-tools.md")).toContain(`## ${tool.schema.name}`);
  });

  it("897: writes a backslash and a pipe into a table cell so that both read back as themselves", () => {
    expect(tableCell("a | b")).toBe("a \\| b");
    expect(tableCell("C:\\dir|x")).toBe("C:\\\\dir\\|x");
    expect(tableCell("ends with \\")).toBe("ends with \\\\");
    expect(tableCell("plain `code` text")).toBe("plain `code` text");

    const row = renderToolsDoc([{ name: "probe", description: "d", inputSchema: { properties: { p: { type: ["string", "null"], description: "one \\| two | three \\" } } } }]).split("\n").find((line) => line.startsWith("| `p`"));

    expect(row).toBe("| `p` | string \\| null | no |  | one \\\\\\| two \\| three \\\\ |");
  });

  it("keeps claude/rules small enough to load into every session, with the generated tool reference outside it", () => {
    const dir = fileURLToPath(new URL("../../claude/rules/", import.meta.url));
    const rules = fs.readdirSync(dir).filter((name) => name.endsWith(".md"));
    const total = rules.reduce((sum, name) => sum + fs.readFileSync(`${dir}${name}`, "utf8").length, 0);

    expect(rules).not.toContain("mcp-tools.md");
    expect(total).toBeLessThan(10_000);
  });

  it("renders docs/tools.json and docs/clients.json for the docs site, the files on disk are that rendering, and the tool list ships in the package (ledger 1385)", () => {
    const pkg = require("../../package.json") as { version: string; files: string[] };
    const version = String(pkg.version);
    const toolsJson = `${JSON.stringify(renderToolsJson(tools.map((t) => t.schema), version), null, 2)}\n`;
    const clientsJson = `${JSON.stringify(renderClientsJson(version), null, 2)}\n`;

    if (process.env.WRITE_TOOLS_DOC === "1") {
      fs.writeFileSync(fileURLToPath(new URL("../../docs/tools.json", import.meta.url)), toolsJson);
      fs.writeFileSync(fileURLToPath(new URL("../../docs/clients.json", import.meta.url)), clientsJson);
    }

    expect(read("docs/tools.json")).toBe(toolsJson);
    expect(read("docs/clients.json")).toBe(clientsJson);
    expect(pkg.files).toContain("docs/tools.json");
  });

  it("carries the eight reviewer test cases the directory reviews ask for, five positive and three negative", () => {
    const page = read("docs/directory-review.md");
    const headings = page.split("\n").filter((line) => /^### (Positive|Negative) \d+: /.test(line));

    expect(headings).toEqual([
      "### Positive 1: Who am I signed in as",
      "### Positive 2: Which projects does the workspace hold",
      "### Positive 3: Did the latest build pass",
      "### Positive 4: Where does the project stand on the stores",
      "### Positive 5: Release the latest Stable build to Preview",
      "### Negative 1: Release a Preview build to Stable",
      "### Negative 2: Delete a project",
      "### Negative 3: Read a project in a workspace the reviewer is not in",
    ]);

    for (const heading of headings) {
      const section = page.slice(page.indexOf(heading));
      const body = section.slice(0, section.indexOf("\n### ", 1) === -1 ? undefined : section.indexOf("\n### ", 1));

      expect(body, heading).toContain("- Prompt:");
      expect(body, heading).toContain("- Expected tools:");
      expect(body, heading).toContain(heading.startsWith("### Negative") ? "- Expected refusal:" : "- Expected answer:");
    }
  });

  it("renders the STORE.md field table from the parser's declarations, the files on disk are that rendering, and every line is a label the platform's requirements name", () => {
    const version = String((require("../../package.json") as { version: string }).version);
    const doc = `${renderStoreMdFieldsDoc()}\n`;
    const json = `${JSON.stringify(renderStoreMdFieldsJson(version), null, 2)}\n`;

    if (process.env.WRITE_TOOLS_DOC === "1") {
      fs.writeFileSync(fileURLToPath(new URL("../../claude/reference/store-md-fields.md", import.meta.url)), doc);
      fs.writeFileSync(fileURLToPath(new URL("../../docs/store-md-fields.json", import.meta.url)), json);
    }

    expect(read("claude/reference/store-md-fields.md")).toBe(doc);
    expect(read("docs/store-md-fields.json")).toBe(json);

    for (const store of LISTING_STORES) {
      const rows = storeMdFieldRows(store);

      expect(rows.map((row) => row.field)).toEqual([...STORE_FIELDS[store]]);
      expect(doc).toContain(`## ${store} (`);

      for (const row of rows) {
        expect(PLATFORM_STORE_MD_LABELS, `${store} ${row.line}`).toContain(row.line.replace(/^(- |### )/, "").replace(/:$/, ""));
        expect(row.section.startsWith("## "), `${store} ${row.field} section`).toBe(true);
        expect(row.alsoRead).not.toContain(row.section);
        expect(row.limit.length).toBeGreaterThan(0);
      }
    }

    expect(doc).toContain("| `- Privacy policy URL:` | `## Privacy and data use` | `## Listing`, `## Chrome Web Store` |");
    expect(doc).toContain("| `### Single purpose` | `## Chrome Web Store` |  |");
    expect(doc).toContain("| `- Review contact phone:` | `## Safari` | `## Listing` |");
    expect(doc).not.toContain("- Screenshots:` | `## Listing`");
    expect(doc).toContain("Screenshots and the icon are never read from STORE.md");
  });

  it("gives every registered tool a tier, a gate and a sample prompt, and names no retired tool", () => {
    const registered = tools.map((t) => t.schema.name).sort();

    expect(Object.keys(TOOL_DOCS).sort()).toEqual(registered);

    for (const [name, meta] of Object.entries(TOOL_DOCS)) {
      expect(meta.samplePrompt.trim().length, `${name} sample prompt`).toBeGreaterThan(10);
      expect(meta.gate.trim().length, `${name} gate`).toBeGreaterThan(0);
      expect(runsOnPlatform(name), `${name} tier vs the lane that answers it`).toBe(meta.tier === "platform");
      if (TOOL_POLICY[name]?.group !== "local") expect(meta.gate, `${name} gate names its group`).toContain(TOOL_POLICY[name]!.group);
    }

    expect(TOOL_DOCS.extension_release_read.samplePrompt, "1974: release_read's prompt asks a channel question, not a submission one").toMatch(/channel/i);
    expect(TOOL_DOCS.extension_release_read.samplePrompt).not.toMatch(/submi/i);
  });

  it("validates every example call in the docs against the current schemas", () => {
    const byName = new Map(tools.map((t) => [t.schema.name, t.schema]));
    let checked = 0;

    for (const rel of DOCS) {
      const text = read(rel);
      const calls = text.matchAll(/\b(extension_[a-z_]+)\(\s*(\{[\s\S]*?\})\s*\)/g);

      for (const call of calls) {
        const [, name, objectText] = call;
        const schema = byName.get(name);
        expect(schema, `${rel} calls ${name}, which is not a tool`).toBeDefined();
        const args = looseJson(objectText);
        if (!args) continue;

        checked += 1;
        const issues = validateToolInput(schema!.inputSchema as Record<string, unknown>, args);
        expect(issues, `${rel}: ${name}(${objectText.replace(/\s+/g, " ")}) -> ${issues.map((i) => i.message ?? JSON.stringify(i)).join("; ")}`).toEqual([]);
      }
    }

    expect(checked).toBeGreaterThanOrEqual(3);
  });

  it("names no input, slug, event or recipe the code refuses", () => {
    const all = DOCS.map(read).join("\n");
    expect(all).not.toMatch(/sidebar-claude|sidebar-transformers-js|src\/lib\/claude\.ts/);
    expect(all).not.toMatch(/include: "releases"/);
    expect(all).not.toMatch(/`page_html`|`extension_root_tree`|`console_summary`/);
    expect(all).not.toMatch(/--browser=chrome,firefox/);
    expect(all).not.toMatch(/the assertions except `surface-rendered`/);
    expect(all).not.toMatch(/releases\/download\/nightly\/templates-meta\.json/);
    expect(read("claude/README.md")).toMatch(/Apache-2\.0/);
    expect(read("claude/README.md")).not.toMatch(/^MIT$/m);
  });

  it("quotes the engine's own Node floor", () => {
    const pkg = require("../../package.json") as { engines: { node: string } };
    const engine = require("extension-develop/package.json") as { engines: { node: string } };
    expect(pkg.engines.node).toBe(engine.engines.node);
    expect(read("README.md")).toContain("`--features=local,platform`");
  });

  it("describes the package in under 200 characters with no count, and keeps the store and client keywords", () => {
    const pkg = require("../../package.json") as { description: string; keywords: string[] };
    expect(pkg.description.length).toBeLessThan(200);
    expect(pkg.description).not.toMatch(/\d/);

    for (const keyword of ["chrome-web-store", "publish", "edge-add-ons", "firefox-add-ons", "safari", "browser-extension", "extension.js", "codex", "github-copilot", "mcp-server"]) {
      expect(pkg.keywords, keyword).toContain(keyword);
    }

    expect(new Set(pkg.keywords).size).toBe(pkg.keywords.length);
  });

  it("tracks every bin entry as executable, the mode an install gives it, so installing leaves the checkout clean (ledger 820)", () => {
    const { bin } = require("../../package.json") as { bin: Record<string, string> };
    const root = fileURLToPath(new URL("../..", import.meta.url));

    expect(Object.keys(bin).length).toBeGreaterThan(0);

    for (const file of Object.values(bin)) {
      const tracked = execFileSync("git", ["ls-files", "-s", "--", file], { cwd: root, encoding: "utf8" });

      expect(tracked.split(" ")[0], file).toBe("100755");
    }
  });

  it("lists the registry entry on the current schema, at the version package.json ships, with the flags and variables the launcher reads", () => {
    const { version } = require("../../package.json") as { version: string };
    const server = require("../../server.json") as {
      $schema: string;
      title?: string;
      description: string;
      version: string;
      repository: { url: string; source: string; id?: string };
      packages: Array<{
        identifier: string;
        version: string;
        transport: { type: string };
        packageArguments?: Array<{ type: string; name?: string; choices?: string[]; default?: string }>;
        environmentVariables?: Array<{ name: string; choices?: string[]; format?: string }>;
      }>;
      remotes?: Array<{ type: string; url: string }>;
      icons?: Array<{ src: string; mimeType?: string; sizes?: string[] }>;
    };

    expect(server.$schema).toBe("https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json");
    expect(server.title?.trim().length).toBeGreaterThan(0);
    expect(server.title?.length).toBeLessThanOrEqual(100);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.description).not.toMatch(/\d/);
    expect(server.repository).toMatchObject({ url: "https://github.com/extensiondev/mcp", source: "github" });
    expect(server.version).toBe(version);
    expect(server.packages.map((p) => `${p.identifier}@${p.version}`)).toEqual([
      `@extension.dev/mcp@${version}`,
    ]);

    const [pkg] = server.packages;
    expect(pkg.transport.type).toBe("stdio");

    const named = (pkg.packageArguments ?? []).filter((arg) => arg.type === "named") as Array<{ name?: string; choices?: string[]; default?: string; isRequired?: boolean }>;
    expect(named.map((arg) => arg.name)).toEqual(["--features"]);

    for (const arg of named) {
      expect(isServerFlag(arg.name!), arg.name).toBe(true);
      expect([arg.isRequired, typeof arg.default], arg.name).toEqual([false, "string"]);
      expect(resolveServerOptions([arg.name!, arg.default!], {}), arg.name).toMatchObject({ ok: true, options: DEFAULT_SERVER_OPTIONS });
    }

    expect(resolveServerOptions(["--no-ship"], {})).toMatchObject({ ok: true, options: { noShip: true } });
    const features = named.find((arg) => arg.name === "--features")!;
    expect(features.choices).toEqual(["local", "local,platform", "local,extras", "local,platform,extras"]);
    expect(features.default).toBe(DEFAULT_SERVER_OPTIONS.features.join(","));

    for (const choice of features.choices!) {
      expect(resolveServerOptions([`--features=${choice}`], {}).ok, choice).toBe(true);
    }

    const env = pkg.environmentVariables ?? [];
    expect(env).toEqual(registryEnvironmentVariables());
    expect(env.filter((v) => (v as { isRequired?: boolean }).isRequired !== false).map((v) => v.name)).toEqual([]);
    expect(env.filter((v) => (v as { isSecret?: boolean }).isSecret).map((v) => v.name)).toEqual(["EXTENSION_DEV_TOKEN"]);

    expect(env.find((v) => v.name === FEATURES_ENV)?.choices).toEqual(features.choices);

    for (const name of [NO_SHIP_ENV, NO_AUTO_OPEN_ENV, NO_TELEMETRY_ENV]) {
      expect(env.find((v) => v.name === name)?.format, name).toBe("boolean");
    }

    expect(resolveServerOptions([], { [FEATURES_ENV]: "local,platform", [NO_SHIP_ENV]: "1" })).toMatchObject({
      ok: true,
      options: { features: ["local", "platform"], noShip: true },
    });

    expect(server.remotes).toEqual([{ type: "streamable-http", url: "https://mcp.extension.dev/mcp" }]);
    const { homepage } = require("../../package.json") as { homepage: string };
    expect((server as { websiteUrl?: string }).websiteUrl).toBe(homepage);
    expect(homepage).toBe("https://docs.extension.dev/tools/mcp");
    expect(read("README.md")).toContain(`[Documentation](${homepage})`);
    expect(server.icons).toEqual([
      { src: "https://media.extension.land/brand/extension-dev/favicon/icon-512.png", mimeType: "image/png", sizes: ["512x512"] },
    ]);
  });

  it("carries the Cline listing kit: an install file an agent can follow alone and the brand icon at 400 and 512 pixels", () => {
    const pkg = require("../../package.json") as { name: string; engines: { node: string }; files: string[] };
    const server = require("../../server.json") as { packages: Array<{ environmentVariables: Array<{ name: string }> }> };
    const install = read("llms-install.md");
    const png = (rel: string) => fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)));

    const size = (bytes: Buffer) => {
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.subarray(12, 16).toString("latin1")).toBe("IHDR");

      return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    };

    expect(size(png("docs/icon-400.png"))).toEqual([400, 400]);
    expect(size(png("docs/icon-512.png"))).toEqual([512, 512]);
    expect(pkg.files.filter((entry) => entry === "docs" || entry.startsWith("docs/icon") || entry === "llms-install.md")).toEqual([]);

    expect(install).toContain(`Node.js ${pkg.engines.node.replace(/^>=/, "")}`);
    expect(install).toContain(`npx -y ${pkg.name}@latest\n`);
    expect(JSON.parse(install.match(/```json\n([\s\S]*?)```/)![1])).toEqual({
      mcpServers: { "extension-dev": { command: "npx", args: ["-y", PACKAGE_SPEC] } },
    });

    expect(JSON.parse(install.slice(install.indexOf("## No local install")).match(/```json\n([\s\S]*?)```/)![1])).toEqual(JSON.parse(buildRecipe({ client: "json", reach: "everything", project: "" }).hosted!.config!.text));

    expect(install).toMatch(/extension_doctor\(\{\}\)/);
    expect(install).toContain('"status": "healthy"');
    expect(install).toMatch(/extension_auth_login\(\{ project: "<workspace>\/<project>" \}\)/);
    expect(install).not.toMatch(/extension_login/);

    for (const { name } of server.packages[0].environmentVariables) expect(install, name).toContain(`\`${name}\``);
  });

  it("declares the server in a tracked root .mcp.json a catalog scanner reads, the same launch the install file gives and the default feature set, and keeps it out of the published package", () => {
    const pkg = require("../../package.json") as { name: string; files: string[] };
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const declared = JSON.parse(read(".mcp.json")) as { mcpServers: Record<string, { command: string; args: string[] }> };
    const launch = { command: "npx", args: ["-y", PACKAGE_SPEC] };

    expect(declared).toEqual({ mcpServers: { [SERVER_NAME]: launch } });
    expect(JSON.parse(read("llms-install.md").match(/```json\n([\s\S]*?)```/)![1])).toEqual(declared);
    expect(resolveServerOptions(declared.mcpServers[SERVER_NAME].args.slice(2), {})).toEqual({ ok: true, options: DEFAULT_SERVER_OPTIONS });
    expect(execFileSync("git", ["ls-files", "--", ".mcp.json"], { cwd: root, encoding: "utf8" }).trim()).toBe(".mcp.json");
    expect(pkg.files).not.toContain(".mcp.json");
  });

  it("never writes an install line that runs the package without the latest tag, outside the changelog and the vendored skill (ledger 1408)", () => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const files = execFileSync("git", ["ls-files", "--", "src", "bin", "*.md", "*.json", ".github"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((file) => file && !file.includes("__tests__") && file !== "CHANGELOG.md" && !file.startsWith("bundled/"));
    const bare = files.flatMap((file) => read(file).split("\n").flatMap((line, i) => (/npx (?:-y )?@extension\.dev\/mcp(?!@)/.test(line) ? [`${file}:${i + 1}`] : [])));

    expect(files.length).toBeGreaterThan(50);
    expect(bare).toEqual([]);
  });

  it("claims the Glama listing with the same name and sentence the registry carries, under three categories", () => {
    const glama = require("../../glama.json") as {
      $schema: string;
      maintainers: string[];
      name: string;
      description: string;
      categories: string[];
    };
    const server = require("../../server.json") as { title: string; description: string };

    expect(glama.$schema).toBe("https://glama.ai/mcp/schemas/server.json");
    expect(glama.maintainers.length).toBeGreaterThan(0);
    for (const login of glama.maintainers) expect(login).toMatch(/^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i);
    expect(glama.name).toBe(server.title);
    expect(glama.description.endsWith(server.description)).toBe(true);
    expect(glama.categories).toHaveLength(3);
    expect(new Set(glama.categories).size).toBe(3);
  });

  it.each(ERAS)("carries one display name and one first line in every field a person reads, the identity a $era client is told too, and leaves the identifiers alone", async ({ era }) => {
    const NAME = "extension.dev MCP";
    const LINE = "Build, run, debug, test and ship Chrome, Firefox, Edge and Safari extensions from your AI agent.";
    const FIRST = `${NAME} is the MCP server for building browser extensions.`;
    const server = require("../../server.json") as { name: string; title: string; description: string };
    const glama = require("../../glama.json") as { name: string; description: string };
    const pkg = require("../../package.json") as { name: string; mcpName: string; description: string };
    const readme = read("README.md").split("\n");
    const heading = readme.findIndex((line) => line.startsWith("# "));

    const info = (await connectEra(era)).client.getServerVersion();

    expect({
      constant: SERVER_TITLE,
      serverInfo: info?.title,
      registry: server.title,
      glama: glama.name,
      readme: readme[heading].slice(2).split(" [")[0],
      install: read("llms-install.md").split("\n")[0],
    }).toEqual({
      constant: NAME,
      serverInfo: NAME,
      registry: NAME,
      glama: NAME,
      readme: NAME,
      install: `# Install ${NAME}`,
    });

    expect(server.description).toBe(LINE);
    expect(glama.description).toBe(`${FIRST} ${LINE}`);
    expect(pkg.description).toBe(`${FIRST} ${LINE}`);
    expect(readme.slice(heading + 1).filter((line) => line.trim().length > 0)[2].startsWith(FIRST.slice(0, -1))).toBe(true);
    expect(read("llms-install.md").split("\n")[2]).toContain("is the MCP server for building browser extensions");
    expect(readme.slice(heading + 1).find((line) => line.trim().length > 0)).toBe(`> ${LINE}`);

    expect(info?.name).toBe("extension-dev");
    expect(pkg.name).toBe("@extension.dev/mcp");
    expect(pkg.mcpName).toBe("io.github.extensiondev/mcp");
    expect(server.name).toBe(pkg.mcpName);

    for (const file of ["server.json", "glama.json", "README.md", "llms-install.md", "package.json"]) {
      expect(read(file), file).not.toContain("extension.dev Browser Extensions");
    }
  });

  it.each(ERAS)("answers $opens with the description and the icons the registry entry carries", async ({ era, opens }) => {
    const registry = require("../../server.json") as {
      description: string;
      icons: Array<{ src: string; mimeType: string; sizes: string[] }>;
    };

    const { client, answered } = await connectEra(era);
    const info = client.getServerVersion();
    const opening = answered(opens) as { serverInfo?: unknown; _meta?: Record<string, unknown> };

    expect(opening.serverInfo ?? opening._meta?.["io.modelcontextprotocol/serverInfo"]).toEqual(info);

    expect(registry.description.length).toBeGreaterThan(0);
    expect(registry.icons).toHaveLength(1);
    expect({ description: info?.description, icons: info?.icons }).toEqual({
      description: registry.description,
      icons: registry.icons,
    });
  });
});
