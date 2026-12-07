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

const LOGOS = "https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos";

export const LOGO_HEADER = "&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;";

export const logoCell = (light: string, dark = light): string =>
  light === dark
    ? `<img src="${LOGOS}/${light}.svg" width="24" height="24" alt="">`
    : `<picture><source media="(prefers-color-scheme: dark)" srcset="${LOGOS}/${dark}.svg"><img src="${LOGOS}/${light}.svg" width="24" height="24" alt=""></picture>`;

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

function renderOneClickTable(cursor: string, vscode: string, kiro: string): string[] {
  const rows = [
    [logoCell("cursor-light", "cursor-dark"), "Grok Build", "Grok Build", hostedOf("cursor").deeplink!, `[![Install in Grok Build](${CURSOR_BADGE})](${cursor})`],
    [logoCell("vscode"), "VS Code", "VS Code", vscodeInstallLink(hostedOf("vscode").deeplink!), `[![Install in VS Code](${VSCODE_BADGE})](${vscodeInstallLink(vscode)})`],
    [logoCell("kiro"), "Kiro", "Kiro", hostedOf("kiro").deeplink!, `[![Add to Kiro](${KIRO_BADGE})](${kiro})`],
  ];

  return [
    `| ${LOGO_HEADER} | Client | Hosted server | Local server |`,
    "| --- | --- | --- | --- |",
    ...rows.map(([logo, name, short, hosted, local]) => `| ${logo} | **${name}** | [![Hosted server in ${short}](${hostedBadge(short!)})](${hosted}) | ${local} |`),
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
    `**No install:** add \`${HOSTED_URL}\` to any client that takes a remote MCP server and sign in to extension.dev when it asks. It works on your extension.dev projects, builds and releases, not on files on your machine.`,
    "",
    "**Local server**, which also builds, runs and inspects the extension on your machine:",
    "",
    fence("bash", claude.command),
    "",
    PLUGIN_NOTE,
    "",
    "One click installs either server in these clients:",
    "",
    ...renderOneClickTable(cursor.deeplink, vscode.deeplink, kiro.deeplink),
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
