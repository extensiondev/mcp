// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { PACKAGE } from "../clients/index";
import { FEATURE_GROUPS, isServerFlag, type ServerOptions } from "./tool-policy";

export const PROJECT_MCP_CONFIG = ".mcp.json";

const OWN_SERVER_KEY = "extension-dev";

const DOCS_SERVER_KEY = "extensionjs";

const DOCS_SERVER_URL = "https://extension.js.org/mcp";

export type ProjectMcpConfig =
  | { status: "written"; servers: string[]; features: string }
  | { status: "kept" }
  | { status: "left-out" }
  | { status: "none" };

type ServerEntry = Record<string, unknown> & { args?: unknown; url?: unknown; command?: unknown };

export function projectMcpConfigPath(projectPath: string): string {
  return path.join(projectPath, PROJECT_MCP_CONFIG);
}

function isOwnServer(key: string, entry: ServerEntry): boolean {
  if (key === OWN_SERVER_KEY) return true;

  return Array.isArray(entry.args) && entry.args.some((arg) => typeof arg === "string" && (arg === PACKAGE || arg.startsWith(`${PACKAGE}@`)));
}

function featuresValue(options: ServerOptions): string {
  return FEATURE_GROUPS.filter((group) => options.features.includes(group)).join(",") || "local";
}

function ownServerArgs(templateArgs: unknown, options: ServerOptions): string[] {
  const kept: string[] = [];
  const given = Array.isArray(templateArgs) ? templateArgs.filter((arg): arg is string => typeof arg === "string") : [];

  for (let i = 0; i < given.length; i++) {
    const arg = given[i];

    if (arg === "--features" || arg === "--project") {
      i += 1;
      continue;
    }

    if (!isServerFlag(arg)) kept.push(arg);
  }

  const base = kept.length ? kept : ["-y", `${PACKAGE}@latest`];

  return [...base, `--features=${featuresValue(options)}`, ...(options.noShip ? ["--no-ship"] : [])];
}

export function settleProjectMcpConfig(input: {
  projectPath: string;
  existedBefore: boolean;
  keep: boolean;
  options: ServerOptions;
}): ProjectMcpConfig {
  const file = projectMcpConfigPath(input.projectPath);

  if (input.existedBefore) return { status: "kept" };
  if (!fs.existsSync(file)) return { status: "none" };

  if (!input.keep) {
    fs.rmSync(file, { force: true });

    return { status: "left-out" };
  }

  const features = featuresValue(input.options);
  let config: { mcpServers?: Record<string, ServerEntry> };

  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { status: "written", servers: [], features };
  }

  const servers = config && typeof config.mcpServers === "object" && config.mcpServers ? config.mcpServers : {};

  for (const [key, entry] of Object.entries(servers)) {
    if (entry && typeof entry === "object" && isOwnServer(key, entry)) {
      servers[key] = { ...entry, args: ownServerArgs(entry.args, input.options) };
    } else if (key === DOCS_SERVER_KEY && entry && typeof entry === "object" && typeof entry.url === "string") {
      servers[key] = { ...entry, url: DOCS_SERVER_URL };
    }
  }

  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);

  const named = Object.entries(servers).map(([key, entry]) => {
    if (entry && typeof entry === "object" && isOwnServer(key, entry)) return `${key} (the extension.dev server with --features=${features}, as this server runs)`;
    if (entry && typeof entry.url === "string") return `${key} (${entry.url})`;

    return key;
  });

  return { status: "written", servers: named, features };
}

export function projectMcpConfigSentence(settled: ProjectMcpConfig): string | null {
  switch (settled.status) {
    case "written":
      return `I also wrote ${PROJECT_MCP_CONFIG}, which connects ${settled.servers.length ? settled.servers.join(" and ") : "the template's MCP servers"} for whoever opens this folder; clients such as Claude Code ask you to approve it the first time the folder opens.`;
    case "kept":
      return `This folder already had its own ${PROJECT_MCP_CONFIG}, so I left it as it was and did not write the template's over it.`;
    case "left-out":
      return `I left out the template's ${PROJECT_MCP_CONFIG} (mcpJson: false), so this folder connects no MCP servers of its own.`;
    default:
      return null;
  }
}
