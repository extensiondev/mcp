// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export type ClientId = "claude-code" | "cursor" | "vscode" | "codex" | "antigravity" | "json";

export type Reach = "everything" | "no-ship" | "local";

export interface ClientInfo {
  id: ClientId;
  label: string;
  subtitle?: string;
}

export const CLIENTS: readonly ClientInfo[] = [
  { id: "claude-code", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "vscode", label: "VS Code" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "Antigravity" },
  { id: "json", label: "Other clients", subtitle: "Claude Desktop and .mcp.json" },
];

export interface Recipe {
  client: ClientId;
  command?: string;
  config?: { language: "json" | "toml"; path: string; text: string };
  deeplink?: string;
  login: string;
}

export interface RecipeInput {
  client: ClientId;
  reach: Reach;
  project: string;
}

export const SERVER_NAME = "extension-dev";
export const PACKAGE = "@extension.dev/mcp";
export const ANTIGRAVITY_TIMEOUT_SECONDS = 1260;
export const CODEX_STARTUP_TIMEOUT_SECONDS = 60;
export const CODEX_TOOL_TIMEOUT_SECONDS = 1260;
const VSCODE_CONFIG_PATH = "~/.copilot/mcp-config.json";

export function serverArgs(input: Omit<RecipeInput, "client">): string[] {
  const args = ["-y", PACKAGE];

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

export function loginCommand(project: string): string {
  return `npx -y ${PACKAGE} login --project ${shellQuote(project)}`;
}

export function buildRecipe(input: RecipeInput): Recipe {
  const args = serverArgs(input);
  const stdio = { command: "npx", args };
  const login = loginCommand(input.project);
  const argLine = args.map(shellQuote).join(" ");

  switch (input.client) {
    case "claude-code":
      return {
        client: "claude-code",
        command: [
          "claude mcp add",
          SERVER_NAME,
          "-- npx",
          argLine,
        ].join(" "),
        login,
      };

    case "cursor":
      return {
        client: "cursor",
        deeplink: `https://cursor.com/en/install-mcp?name=${SERVER_NAME}&config=${encodeURIComponent(
          base64(JSON.stringify(stdio)),
        )}`,
        config: {
          language: "json",
          path: ".cursor/mcp.json",
          text: JSON.stringify({ mcpServers: { [SERVER_NAME]: stdio } }, null, 2),
        },
        login,
      };

    case "vscode": {
      const named = { name: SERVER_NAME, ...stdio };

      return {
        client: "vscode",
        deeplink: `vscode:mcp/install?${encodeURIComponent(JSON.stringify(named))}`,
        config: {
          language: "json",
          path: VSCODE_CONFIG_PATH,
          text: JSON.stringify(
            { mcpServers: { [SERVER_NAME]: { type: "stdio", ...stdio, tools: ["*"] } } },
            null,
            2,
          ),
        },
        login,
      };
    }

    case "codex": {
      const lines = [
        `[mcp_servers.${SERVER_NAME}]`,
        `command = "npx"`,
        `args = [${args.map(tomlString).join(", ")}]`,
        `startup_timeout_sec = ${CODEX_STARTUP_TIMEOUT_SECONDS}`,
        `tool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SECONDS}`,
      ];

      return {
        client: "codex",
        command: [
          "codex mcp add",
          SERVER_NAME,
          "-- npx",
          argLine,
        ].join(" "),
        config: { language: "toml", path: "~/.codex/config.toml", text: lines.join("\n") },
        login,
      };
    }

    case "antigravity":
      return {
        client: "antigravity",
        config: {
          language: "json",
          path: "~/.gemini/config/mcp_config.json",
          text: JSON.stringify({ mcpServers: { [SERVER_NAME]: { ...stdio, timeoutSeconds: ANTIGRAVITY_TIMEOUT_SECONDS } } }, null, 2),
        },
        login,
      };

    case "json":
      return {
        client: "json",
        config: {
          language: "json",
          path: ".mcp.json",
          text: JSON.stringify({ mcpServers: { [SERVER_NAME]: stdio } }, null, 2),
        },
        login,
      };
  }
}
