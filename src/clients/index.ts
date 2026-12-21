// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export type ClientId =
  | "claude"
  | "claude-code"
  | "cursor"
  | "vscode"
  | "codex"
  | "antigravity"
  | "kiro"
  | "chatgpt"
  | "devin"
  | "json"
  | "goose"
  | "opencode"
  | "amp"
  | "android-studio";

export type ClientTier = "first-class" | "docs";

export type Reach = "everything" | "no-ship" | "local";

export interface ClientInfo {
  id: ClientId;
  label: string;
  tier: ClientTier;
  subtitle?: string;
}

export const CLIENTS: readonly ClientInfo[] = [
  { id: "claude", label: "Claude", tier: "first-class", subtitle: "Hosted server only" },
  { id: "claude-code", label: "Claude Code", tier: "first-class" },
  { id: "cursor", label: "Grok Build (formerly Cursor)", tier: "first-class" },
  { id: "vscode", label: "VS Code", tier: "first-class" },
  { id: "codex", label: "Codex", tier: "first-class" },
  { id: "antigravity", label: "Antigravity", tier: "first-class" },
  { id: "kiro", label: "Kiro", tier: "first-class" },
  { id: "chatgpt", label: "ChatGPT", tier: "first-class", subtitle: "Hosted server only" },
  { id: "devin", label: "Devin Desktop (formerly Windsurf)", tier: "first-class" },
  { id: "json", label: "Other clients", tier: "first-class", subtitle: "Claude Desktop and .mcp.json" },
  { id: "goose", label: "goose", tier: "docs" },
  { id: "opencode", label: "OpenCode", tier: "docs" },
  { id: "amp", label: "Amp", tier: "docs" },
  { id: "android-studio", label: "Android Studio", tier: "docs", subtitle: "Hosted server only" },
];

export interface RecipeConfig {
  language: "json" | "toml" | "yaml";
  path: string;
  text: string;
}

export interface HostedRecipe {
  command?: string;
  config?: RecipeConfig;
  deeplink?: string;
  listing?: string;
  steps?: string[];
  login?: string;
  note?: string;
}

export interface Recipe {
  client: ClientId;
  variants?: Record<PackageManager, RecipeVariant>;
  command?: string;
  config?: RecipeConfig;
  deeplink?: string;
  login?: string;
  note?: string;
  hosted?: HostedRecipe;
}

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export const PACKAGE_MANAGERS: readonly PackageManager[] = ["npm", "pnpm", "yarn", "bun"];

export interface RecipeVariant {
  command?: string;
  config?: RecipeConfig;
  login?: string;
}

export interface RecipeInput {
  client: ClientId;
  reach: Reach;
  project: string;
  manager?: PackageManager;
}

export const SERVER_NAME = "extension-dev";
export const PACKAGE = "@extension.dev/mcp";
export const PACKAGE_SPEC = `${PACKAGE}@latest`;
export const PACKAGE_BIN = "extension-mcp";
export const HOSTED_URL = "https://mcp.extension.dev/mcp";
export const HOSTED_NOTE =
  "The hosted server signs in through OAuth and works on extension.dev itself: it creates projects, builds and changes their stored source, runs them in a cloud browser session that you approve at each start, and moves releases. It cannot read or change files on your machine or run a browser there; the local server does, and it reaches the same platform tools. Both register under the name extension-dev, so add the local server or the hosted one to a given client, not both.";
export const ANTIGRAVITY_TIMEOUT_SECONDS = 1260;
export const CODEX_STARTUP_TIMEOUT_SECONDS = 60;
export const CODEX_TOOL_TIMEOUT_SECONDS = 1260;
export const GOOSE_TIMEOUT_SECONDS = 1260;
const VSCODE_CONFIG_PATH = "~/.copilot/mcp-config.json";
const ANTIGRAVITY_CONFIG_PATH = "~/.gemini/config/mcp_config.json";
const KIRO_CONFIG_PATH = ".kiro/settings/mcp.json";
const DEVIN_CONFIG_PATH = "~/.config/devin/mcp_config.json";
const GOOSE_CONFIG_PATH = "~/.config/goose/config.yaml";
const OPENCODE_CONFIG_PATH = "opencode.json";
const AMP_CONFIG_PATH = "~/.config/amp/settings.json";
const ANDROID_STUDIO_CONFIG_PATH = "<Android Studio configuration directory>/mcp.json";
const DEVIN_CLI_NOTE =
  "The devin mcp add line is the Devin CLI's. It saves the server for the current folder alone, in .devin/mcp_config.local.json; add -s user to save it for every project, in ~/.config/devin/mcp_config.json.";
const CURSOR_APP_NOTE =
  "The install link and the .cursor/mcp.json block are for the older Cursor app. Grok Build reads that file as a Cursor compatibility source only: grok mcp list leaves it out, and a copy inside a project does not start until Grok Build is told to trust the folder.";
const GROK_LOCAL_NOTE = `The grok mcp add line is Grok Build's own. It saves the server for every project in ~/.grok/config.toml, where grok mcp list shows it and no folder trust applies; add --scope project to save it in ./.grok/config.toml, which starts only in a folder Grok Build trusts. To get the skill too, install the plugin instead: grok plugin install 'extensiondev/skill#plugin' --trust. If its tools are missing, an earlier extension-dev server is switched off in that file; grok mcp doctor says so, and grok mcp enable extension-dev turns it back on. ${CURSOR_APP_NOTE}`;
const GROK_HOSTED_NOTE = `The grok mcp add line is Grok Build's own and saves the server in ~/.grok/config.toml. Sign in to extension.dev from inside a Grok Build session; until then grok mcp doctor reports Auth required. ${CURSOR_APP_NOTE}`;

/* @invariant
 * yarn dlx prints its install lines on stdout ahead of the JSON-RPC stream unless -q is passed, so the Yarn launch always carries it.
 */
const LAUNCHERS: Record<PackageManager, { command: string; args: string[] }> = {
  npm: { command: "npx", args: ["-y", PACKAGE_SPEC] },
  pnpm: { command: "pnpm", args: ["dlx", PACKAGE_SPEC] },
  yarn: { command: "yarn", args: ["dlx", "-q", "-p", PACKAGE_SPEC, PACKAGE_BIN] },
  bun: { command: "bunx", args: ["-p", PACKAGE_SPEC, PACKAGE_BIN] },
};

export function serverLaunch(input: Omit<RecipeInput, "client">): { command: string; args: string[] } {
  const launcher = LAUNCHERS[input.manager ?? "npm"];

  return { command: launcher.command, args: [...launcher.args, ...serverArgs(input).slice(2)] };
}

export function serverArgs(input: Omit<RecipeInput, "client">): string[] {
  const args = ["-y", PACKAGE_SPEC];

  if (input.reach !== "local") args.push("--features=local,platform");
  if (input.reach !== "local" && input.project) args.push("--project", input.project);
  if (input.reach === "no-ship") args.push("--no-ship");
  if (input.reach === "local") args.push("--features=local");

  return args;
}

const shellQuote = (value: string): string =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;

const base64 = (text: string): string =>
  typeof btoa === "function"
    ? btoa(text)
    : (globalThis as { Buffer?: { from(s: string): { toString(e: string): string } } })
        .Buffer!.from(text)
        .toString("base64");

const tomlString = (value: string): string => JSON.stringify(value);

const jsonConfig = (path: string, entry: unknown, key = "mcpServers"): RecipeConfig => ({
  language: "json",
  path,
  text: JSON.stringify({ [key]: { [SERVER_NAME]: entry } }, null, 2),
});

const cursorLink = (entry: unknown): string =>
  `https://cursor.com/en/install-mcp?name=${SERVER_NAME}&config=${encodeURIComponent(base64(JSON.stringify(entry)))}`;

export const vscodeLink = (entry: object): string => `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: SERVER_NAME, ...entry }))}`;

export const gooseRemoteLink = (url: string): string =>
  `goose://extension?url=${encodeURIComponent(url)}&type=streamable_http&id=${SERVER_NAME}&name=${encodeURIComponent("extension.dev")}&description=${encodeURIComponent("Build, run, debug, test and ship browser extensions on extension.dev")}`;

const kiroLink = (entry: object): string =>
  `https://kiro.dev/launch/mcp/add?name=${SERVER_NAME}&config=${encodeURIComponent(
    JSON.stringify({ ...entry, disabled: false, autoApprove: [] }),
  )}`;

const gooseConfig = (lines: string[]): RecipeConfig => ({
  language: "yaml",
  path: GOOSE_CONFIG_PATH,
  text: [
    "extensions:",
    `  ${SERVER_NAME}:`,
    `    name: ${SERVER_NAME}`,
    ...lines.map((line) => `    ${line}`),
    "    enabled: true",
    `    timeout: ${GOOSE_TIMEOUT_SECONDS}`,
  ].join("\n"),
});

const opencodeConfig = (entry: unknown): RecipeConfig => ({
  language: "json",
  path: OPENCODE_CONFIG_PATH,
  text: JSON.stringify(
    { $schema: "https://opencode.ai/config.json", mcp: { servers: { [SERVER_NAME]: entry } } },
    null,
    2,
  ),
});

export function loginCommand(project: string, manager: PackageManager = "npm"): string {
  const launcher = LAUNCHERS[manager];

  return [launcher.command, ...launcher.args, "login", "--project", shellQuote(project)].join(" ");
}

function localRecipe(input: RecipeInput): Recipe {
  const { command: launcher, args } = serverLaunch(input);
  const stdio = { command: launcher, args };
  const login = loginCommand(input.project, input.manager);
  const argLine = args.map(shellQuote).join(" ");
  const add = (cli: string): string => [cli, SERVER_NAME, "--", launcher, argLine].join(" ");

  switch (input.client) {
    case "claude-code":
      return { client: "claude-code", command: add("claude mcp add"), login };

    case "cursor":
      return {
        client: "cursor",
        command: add("grok mcp add"),
        deeplink: cursorLink(stdio),
        config: jsonConfig(".cursor/mcp.json", stdio),
        login,
        note: GROK_LOCAL_NOTE,
      };

    case "vscode":
      return {
        client: "vscode",
        deeplink: vscodeLink(stdio),
        config: jsonConfig(VSCODE_CONFIG_PATH, { type: "stdio", ...stdio, tools: ["*"] }),
        login,
      };

    case "codex": {
      const lines = [
        `[mcp_servers.${SERVER_NAME}]`,
        `command = ${tomlString(launcher)}`,
        `args = [${args.map(tomlString).join(", ")}]`,
        `startup_timeout_sec = ${CODEX_STARTUP_TIMEOUT_SECONDS}`,
        `tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SECONDS}`,
      ];

      return {
        client: "codex",
        command: add("codex mcp add"),
        config: { language: "toml", path: "~/.codex/config.toml", text: lines.join("\n") },
        login,
      };
    }

    case "antigravity":
      return {
        client: "antigravity",
        config: jsonConfig(ANTIGRAVITY_CONFIG_PATH, { ...stdio, timeoutSeconds: ANTIGRAVITY_TIMEOUT_SECONDS }),
        login,
      };

    case "kiro":
      return { client: "kiro", deeplink: kiroLink(stdio), config: jsonConfig(KIRO_CONFIG_PATH, stdio), login };

    case "devin":
      return {
        client: "devin",
        command: add("devin mcp add"),
        config: jsonConfig(DEVIN_CONFIG_PATH, stdio),
        login,
        note: DEVIN_CLI_NOTE,
      };

    case "json":
      return { client: "json", config: jsonConfig(".mcp.json", stdio), login };

    case "goose":
      return {
        client: "goose",
        config: gooseConfig(["type: stdio", `cmd: ${launcher}`, `args: [${args.map(tomlString).join(", ")}]`]),
        login,
      };

    case "opencode":
      return {
        client: "opencode",
        config: opencodeConfig({ type: "local", command: [launcher, ...args] }),
        login,
      };

    case "amp":
      return {
        client: "amp",
        command: add("amp mcp add"),
        config: jsonConfig(AMP_CONFIG_PATH, stdio, "amp.mcpServers"),
        login,
      };

    case "claude":
    case "chatgpt":
    case "android-studio":
      return { client: input.client };

    default:
      throw new Error(`no local recipe for ${String(input.client satisfies never)}`);
  }
}

function hostedRecipes(): Record<ClientId, HostedRecipe> {
  const remote = { url: HOSTED_URL };

  return {
    claude: {
      steps: [
        "Open https://claude.ai/directory/connectors/extension-dev and select Connect, then sign in to extension.dev.",
        `To add it by hand instead, open Customize, then Connectors, add a custom connector and paste ${HOSTED_URL}.`,
        "On a Team or Enterprise plan, an owner adds it under Organization settings first.",
      ],
      note: "Claude Code adds the server with its own command; see Claude Code.",
    },
    "claude-code": {
      command: `claude mcp add --transport http ${SERVER_NAME} ${HOSTED_URL}`,
      login: `claude mcp login ${SERVER_NAME}`,
    },
    cursor: {
      command: `grok mcp add --transport http ${SERVER_NAME} ${HOSTED_URL}`,
      deeplink: cursorLink(remote),
      config: jsonConfig(".cursor/mcp.json", remote),
      note: GROK_HOSTED_NOTE,
    },
    vscode: { deeplink: vscodeLink({ type: "http", ...remote }), config: jsonConfig(VSCODE_CONFIG_PATH, { type: "http", ...remote, tools: ["*"] }) },
    codex: {
      command: `codex mcp add ${SERVER_NAME} --url ${HOSTED_URL}`,
      config: {
        language: "toml",
        path: "~/.codex/config.toml",
        text: [
          `[mcp_servers.${SERVER_NAME}]`,
          `url = ${tomlString(HOSTED_URL)}`,
          `tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SECONDS}`,
        ].join("\n"),
      },
      login: `codex mcp login ${SERVER_NAME}`,
    },
    antigravity: {
      config: jsonConfig(ANTIGRAVITY_CONFIG_PATH, {
        serverUrl: HOSTED_URL,
        timeoutSeconds: ANTIGRAVITY_TIMEOUT_SECONDS,
      }),
    },
    kiro: { deeplink: kiroLink(remote), config: jsonConfig(KIRO_CONFIG_PATH, remote) },
    chatgpt: {
      listing: "Custom server, not in OpenAI's directory yet.",
      steps: [
        "Open https://chatgpt.com/plugins on the web.",
        "Select the plus button, then Add custom MCP server.",
        `Enter the name extension.dev and, under Connection, the Server URL ${HOSTED_URL}.`,
        "Choose OAuth for authentication.",
        "Review the risk warning and select I understand and want to continue.",
        "Select Create as a plugin, then install the plugin and sign in to extension.dev.",
        `In the ChatGPT desktop app, open Settings > Integrations > Plugins, then the MCPs tab, select Add, then Connect to a custom MCP, choose Streamable HTTP and enter ${HOSTED_URL}.`,
      ],
      note: "The ChatGPT desktop app shares its MCP list with Codex, so if Codex already runs the local extension.dev server, keep that one or this one, not both. ChatGPT keeps the tool descriptions it read when the plugin was added. After extension.dev updates its tools, open Settings, then Plugins under Integrations, choose the plugin, press Refresh tools under Manage app, and start a new chat.",
    },
    devin: {
      command: `devin mcp add ${SERVER_NAME} ${HOSTED_URL}`,
      config: jsonConfig(DEVIN_CONFIG_PATH, remote),
      login: `devin mcp login ${SERVER_NAME}`,
      note: DEVIN_CLI_NOTE,
    },
    json: { config: jsonConfig(".mcp.json", { type: "http", ...remote }) },
    goose: { deeplink: gooseRemoteLink(HOSTED_URL), config: gooseConfig(["type: streamable_http", `uri: ${HOSTED_URL}`]) },
    opencode: {
      config: opencodeConfig({ type: "remote", ...remote }),
      login: `opencode mcp auth ${SERVER_NAME}`,
    },
    amp: {
      command: `amp mcp add ${SERVER_NAME} ${HOSTED_URL}`,
      config: jsonConfig(AMP_CONFIG_PATH, remote, "amp.mcpServers"),
    },
    "android-studio": {
      config: jsonConfig(ANDROID_STUDIO_CONFIG_PATH, { httpUrl: HOSTED_URL }),
      steps: [
        "Open File (Android Studio on macOS), then Settings, Tools, AI and MCP Servers.",
        "Select Add via JSON and paste the block. Android Studio keeps it as mcp.json in its configuration directory: ~/Library/Application Support/Google/AndroidStudio<version> on macOS, ~/.config/Google/AndroidStudio<version> on Linux and %APPDATA%\\Google\\AndroidStudio<version> on Windows.",
        "Select Start Login when the sign-in notice appears and sign in to extension.dev.",
      ],
    },
  };
}

const variantOf = (recipe: Recipe): RecipeVariant => ({
  ...(recipe.command ? { command: recipe.command } : {}),
  ...(recipe.config ? { config: recipe.config } : {}),
  ...(recipe.login ? { login: recipe.login } : {}),
});

export function recipeVariants(input: Omit<RecipeInput, "manager">): Record<PackageManager, RecipeVariant> | undefined {
  if (!localRecipe(input).login) return undefined;

  return Object.fromEntries(
    PACKAGE_MANAGERS.map((manager) => [manager, variantOf(localRecipe({ ...input, manager }))]),
  ) as Record<PackageManager, RecipeVariant>;
}

export interface RecommendedSetup {
  server: "local" | "hosted";
  reach: Reach;
  manager: PackageManager | null;
}

export function recommendedSetup(client: ClientId): RecommendedSetup {
  const { command, config } = localRecipe({ client, reach: "everything", project: "" });

  return command || config ? { server: "local", reach: "everything", manager: "npm" } : { server: "hosted", reach: "everything", manager: null };
}

export function buildRecipe(input: RecipeInput): Recipe {
  const local = localRecipe(input);

  return input.reach === "everything" ? { ...local, hosted: hostedRecipes()[input.client] } : local;
}
