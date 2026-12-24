import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { LOGO_HEADER, renderReadmeSetup, spliceReadmeSetup, vscodeInstallLink } from "../clients/readme";

import purposeSnapshot from "../lib/purpose-templates-meta.snapshot.json";
import snapshot from "../lib/templates-meta.snapshot.json";

const readmePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "README.md",
);

describe("the README setup is generated from src/clients", () => {
  it("matches the recipes (run pnpm readme:clients to regenerate)", () => {
    const readme = fs.readFileSync(readmePath, "utf8");
    const current = spliceReadmeSetup(readme);

    if (process.env.UPDATE_README === "1") {
      fs.writeFileSync(readmePath, current);

      return;
    }

    expect(readme).toBe(current);
  });

  it("never tells anyone to turn approvals off", () => {
    expect(renderReadmeSetup()).not.toMatch(/APPROVAL_GATE=0/);
  });

  it("gives one install command and one shared config, each the recipe docs/clients.json carries, and one-click badges for Grok Build, VS Code and Kiro", () => {
    const setup = renderReadmeSetup();
    const documented = JSON.parse(fs.readFileSync(path.resolve(path.dirname(readmePath), "docs", "clients.json"), "utf8")) as {
      clients: Array<{ id: string; recipes: { everything: { command?: string; config?: { text: string } } } }>;
    };
    const everything = (id: string) => documented.clients.find((client) => client.id === id)!.recipes.everything;

    expect(setup.match(/```bash/g)).toHaveLength(1);
    expect(everything("claude-code").command).toBe("claude mcp add extension-dev -- npx -y @extension.dev/mcp@latest --features=local,platform");
    expect(setup).toContain(`\`\`\`bash\n${everything("claude-code").command}\n\`\`\``);
    expect(setup).toContain(`\`\`\`json\n${everything("json").config!.text}\n\`\`\``);
    expect(setup).toContain("/plugin marketplace add extensiondev/skill\n/plugin install extension-dev@extensiondev");
    expect(setup).toContain("](https://cursor.com/en/install-mcp?name=extension-dev&config=");
    expect(setup).toContain("](https://insiders.vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%7B%22name%22%3A%22extension-dev%22");
    expect(setup).toContain("[![Add to Kiro](https://kiro.dev/images/add-to-kiro.svg)](https://kiro.dev/launch/mcp/add?name=extension-dev&config=%7B%22command%22%3A%22npx%22");
  });

  it("opens with the hosted server, its install buttons labeled apart from the local ones and each the hosted recipe docs/clients.json carries", () => {
    const setup = renderReadmeSetup();
    const documented = JSON.parse(fs.readFileSync(path.resolve(path.dirname(readmePath), "docs", "clients.json"), "utf8")) as {
      clients: Array<{ id: string; recipes: { everything: { hosted?: { deeplink?: string } } } }>;
    };
    const hostedLink = (id: string) => documented.clients.find((client) => client.id === id)!.recipes.everything.hosted!.deeplink!;
    const buttons = [...setup.matchAll(/\[!\[([^\]]+)\]\([^)]+\)\]\(([^)]+)\)/g)].map(([, label, link]) => [label, link]);

    expect(setup.indexOf("https://mcp.extension.dev/mcp")).toBeLessThan(setup.indexOf("```bash"));
    expect(buttons.filter(([label]) => label!.startsWith("Hosted server in "))).toEqual([
      ["Hosted server in Grok Build", hostedLink("cursor")],
      ["Hosted server in VS Code", vscodeInstallLink(hostedLink("vscode"))],
      ["Hosted server in Kiro", hostedLink("kiro")],
    ]);

    expect(buttons.filter(([label]) => !label!.startsWith("Hosted server in ")).map(([label]) => label)).toEqual(["Install in Grok Build", "Install in VS Code", "Add to Kiro"]);
    expect(buttons.map(([, link]) => link).filter((link) => !link!.startsWith("https://"))).toEqual([]);
  });
});

describe("the README tables state what the repository's own data says", () => {
  const readme = fs.readFileSync(readmePath, "utf8");

  it("badges the npm version and downloads, the hosted server the recipes connect and the Glama listing, above the title", () => {
    const server = JSON.parse(fs.readFileSync(path.resolve(path.dirname(readmePath), "server.json"), "utf8")) as { remotes: Array<{ url: string }> };
    const lines = readme.split("\n");
    const title = lines.findIndex((line) => line.startsWith("# "));
    const badges = lines.slice(0, title).reverse().find((line) => line.startsWith("[!["))!;

    expect(lines[title]).toBe("# extension.dev");
    expect(badges).toBe("[![Version][npm-version-image]][npm-version-url] [![Downloads][npm-downloads-image]][npm-downloads-url] [![Hosted server][hosted-image]][hosted-url] [![Glama][glama-image]][glama-url]");
    expect(readme).toContain("[glama-url]: https://glama.ai/mcp/servers/extensiondev/mcp\n");
    expect(readme).toContain(`[hosted-image]: https://img.shields.io/badge/Hosted_server-${encodeURIComponent(new URL(server.remotes[0]!.url).host + new URL(server.remotes[0]!.url).pathname)}-`);
  });

  it("draws every table logo at 24 pixels, its column held open so a wide table cannot shrink it", () => {
    const logos = [...readme.matchAll(/<img src="[^"]*\/docs\/logos\/[^"]+"[^>]*>/g)].map(([tag]) => tag);
    const tables = readme.split("\n").filter((line, at, lines) => line.startsWith("| ") && lines[at + 2]?.includes("/docs/logos/") && lines[at + 1]?.startsWith("| ---"));

    expect(logos.length).toBeGreaterThan(0);
    expect(logos.filter((tag) => !tag.includes('width="24" height="24"'))).toEqual([]);
    expect(tables.length).toBe(3);
    expect(tables.filter((header) => !header.startsWith(`| ${LOGO_HEADER} |`))).toEqual([]);
  });

  it("connects Codex the way docs/clients.json does", () => {
    const documented = JSON.parse(fs.readFileSync(path.resolve(path.dirname(readmePath), "docs", "clients.json"), "utf8")) as {
      clients: Array<{ id: string; recipes: { everything: { command: string; config: { path: string } } } }>;
    };
    const codex = documented.clients.find((client) => client.id === "codex")!.recipes.everything;
    const row = readme.split("\n").find((line) => line.includes("| **Codex** |")) ?? "";
    const named = [...row.split("|")[3].matchAll(/`([^`]+)`/g)].map((match) => match[1]);

    expect(named).toEqual([codex.command.split(" -- ")[0].replace(" extension-dev", ""), codex.config.path]);
  });

  it("counts each framework's templates as the bundled catalog does, a TypeScript template being one with a tsconfig.json", () => {
    const counted: Record<string, number> = {};

    for (const template of snapshot.templates) {
      const framework = template.uiFramework || (template.configFiles.includes("tsconfig.json") ? "typescript" : "javascript");
      counted[framework] = (counted[framework] ?? 0) + 1;
    }

    const stated = Object.fromEntries([...readme.matchAll(/\| \*\*(\w+)\*\* \((\d+) templates?\) \|/g)].map((match) => [match[1].toLowerCase(), Number(match[2])]));

    expect(stated).toEqual(counted);
    expect(Number(/from (\d+)\+ \[templates\]/.exec(readme)?.[1])).toBeLessThanOrEqual(snapshot.templates.length + purposeSnapshot.templates.length);
  });
});

describe("the README's hosted server section cannot drift from what the server serves (1683)", () => {
  it("names no hosted tool and no tool count, and links the list generated from the server's reach", () => {
    const readme = fs.readFileSync(readmePath, "utf8");
    const section = readme.slice(readme.indexOf("## Hosted server"), readme.indexOf("\n## ", readme.indexOf("## Hosted server") + 1));

    expect(section).toContain("[hosted tool list](https://docs.extension.dev/tools/mcp#hosted-server)");
    expect(section).not.toMatch(/`extension_[a-z_]+`/);
    expect(section).not.toMatch(/\b\d+ tools\b/);
  });

  it("gives ChatGPT, which reaches only the hosted server, the URL and sign-in its own recipe uses", () => {
    const readme = fs.readFileSync(readmePath, "utf8");
    const documented = JSON.parse(fs.readFileSync(path.resolve(path.dirname(readmePath), "docs", "clients.json"), "utf8")) as { clients: Array<{ id: string; recipes: { everything: { hosted?: { steps?: string[] } } } }> };
    const steps = documented.clients.find((client) => client.id === "chatgpt")!.recipes.everything.hosted!.steps!.join(" ");
    const row = readme.split("\n").find((line) => line.includes("| **ChatGPT** |"))!;

    expect(steps).toContain("https://mcp.extension.dev/mcp");
    expect(row).toContain("`https://mcp.extension.dev/mcp`");
    expect(row).toContain("OAuth");
  });
});
