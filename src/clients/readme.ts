// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { HOSTED_URL, buildRecipe, type ClientId, type HostedRecipe, type Recipe } from "./index";

export const README_SETUP_START = "<!-- setup:start (generated from src/clients, run pnpm readme:clients) -->";
export const README_SETUP_END = "<!-- setup:end -->";

const CLIENTS_DOC = "https://docs.extension.dev/tools/mcp/clients";
const CURSOR_BADGE = "https://cursor.com/deeplink/mcp-install-dark.svg";
const KIRO_BADGE = "https://kiro.dev/images/add-to-kiro.svg";
const VSCODE_BADGE =
  "https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white";

const hostedBadge = (client: string): string => `https://img.shields.io/badge/Hosted-${client.replace(/ /g, "_")}-1c1c1e?style=flat-square&labelColor=f4f4f5`;

const fence = (language: string, text: string): string =>
  [`\`\`\`${language}`, text, "```"].join("\n");

const PLUGIN_NOTE = [
  "Or install the `extension-dev` plugin, the MCP server pinned to one published version plus the `browser-extension` skill, in one step:",
  "",
  fence("", "/plugin marketplace add extensiondev/skill\n/plugin install extension-dev@extensiondev"),
].join("\n");

const recipe = (client: ClientId): Recipe =>
  buildRecipe({ client, reach: "everything", project: "" });

export function vscodeInstallLink(deeplink: string): string {
  return `https://insiders.vscode.dev/redirect?url=${encodeURIComponent(decodeURIComponent(deeplink))}`;
}

function hostedOf(client: ClientId): HostedRecipe {
  const hosted = recipe(client).hosted;
  if (!hosted?.deeplink) throw new Error(`the hosted ${client} install link is missing`);

  return hosted;
}

export function renderHostedSetup(): string[] {
  const links = [
    ["Grok Build", hostedOf("cursor").deeplink],
    ["VS Code", vscodeInstallLink(hostedOf("vscode").deeplink!)],
    ["Kiro", hostedOf("kiro").deeplink],
  ];

  return [
    `**No install:** add \`${HOSTED_URL}\` to any client that takes a remote MCP server and sign in to extension.dev when it asks. It works on your extension.dev projects, builds and releases, not on files on your machine.`,
    "",
    links.map(([client, link]) => `[![Hosted server in ${client}](${hostedBadge(client!)})](${link})`).join(" "),
  ];
}

export function renderReadmeSetup(): string {
  const claude = recipe("claude-code");
  const cursor = recipe("cursor");
  const vscode = recipe("vscode");
  const kiro = recipe("kiro");
  const shared = recipe("json").config;

  if (!claude.command || !cursor.deeplink || !vscode.deeplink || !kiro.deeplink || !shared) {
    throw new Error("a recipe the README setup needs is missing");
  }

  return [
    README_SETUP_START,
    "",
    ...renderHostedSetup(),
    "",
    "**Local server**, which also builds, runs and inspects the extension on your machine:",
    "",
    fence("bash", claude.command),
    "",
    PLUGIN_NOTE,
    "",
    `[![Install in Grok Build (formerly Cursor)](${CURSOR_BADGE})](${cursor.deeplink}) [![Install in VS Code](${VSCODE_BADGE})](${vscodeInstallLink(vscode.deeplink)}) [![Add to Kiro](${KIRO_BADGE})](${kiro.deeplink})`,
    "",
    `Other clients take the same server as \`${shared.path}\`; every client's block, with a local-only form and the hosted server's, is on [Install in your client](${CLIENTS_DOC}).`,
    "",
    fence(shared.language, shared.text),
    "",
    README_SETUP_END,
  ].join("\n");
}

export function spliceReadmeSetup(readme: string): string {
  const start = readme.indexOf(README_SETUP_START);
  const end = readme.indexOf(README_SETUP_END);

  if (start < 0 || end < start) throw new Error("README has no setup markers");

  return readme.slice(0, start) + renderReadmeSetup() + readme.slice(end + README_SETUP_END.length);
}
