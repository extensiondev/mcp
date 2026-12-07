// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { buildRecipe, SERVER_NAME, type ClientId } from "../clients/index";
import { connectedClient } from "./connected-client";

const execFileAsync = promisify(execFile);

export interface SafariAutomation {
  safaridriver: string | null;
  mcp: boolean;
  bidi: boolean;
  helpUnreadable?: string;
}

export const SAFARI_MCP_SETTING =
  'Safari > Settings > Developer > "Allow remote automation" (Safari > Develop > Allow Remote Automation on older Safari)';

const SAFARI_MCP_NAME = "safari-mcp";

export function safariMcpAddCommand(driverPath: string | null, client: ClientId | null = connectedClient()): string {
  const driver = driverPath || "/usr/bin/safaridriver";
  const entry = `command "${driver}" and args ["--mcp"]`;
  const recipe = client ? buildRecipe({ client, reach: "local", project: "" }) : null;
  const cli = recipe?.command?.split(` ${SERVER_NAME} `)[0];

  if (cli) return `${cli} ${SAFARI_MCP_NAME} -- "${driver}" --mcp`;
  if (recipe?.config) return `a server named ${SAFARI_MCP_NAME} in ${recipe.config.path} with ${entry}`;

  return `a server named ${SAFARI_MCP_NAME} in your MCP client's configuration with ${entry}`;
}

export function parseSafariDriverHelp(helpText: string): {
  mcp: boolean;
  bidi: boolean;
} {
  const flags = new Set(
    Array.from(helpText.matchAll(/(?:^|\s)--([a-z][a-z-]*)/g)).map(
      (m) => m[1],
    ),
  );

  return { mcp: flags.has("mcp"), bidi: flags.has("bidi") };
}

export function safariDriverCandidates(safariBinary: string | null): string[] {
  const candidates: string[] = [];

  if (safariBinary) {
    candidates.push(path.join(path.dirname(safariBinary), "safaridriver"));
  }

  candidates.push("/usr/bin/safaridriver");

  return Array.from(new Set(candidates));
}

export async function readSafariDriverHelp(
  driverPath: string,
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(driverPath, ["--help"], {
      timeout: 5000,
      env: { ...process.env },
    });

    return `${stdout}\n${stderr}`;
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    const text = `${failed.stdout ?? ""}\n${failed.stderr ?? ""}`.trim();

    return text.length > 0 ? text : null;
  }
}

export async function detectSafariAutomation(
  safariBinary: string | null,
): Promise<SafariAutomation> {
  if (process.platform !== "darwin") {
    return { safaridriver: null, mcp: false, bidi: false };
  }

  let unreadable: string | null = null;

  for (const candidate of safariDriverCandidates(safariBinary)) {
    if (!fs.existsSync(candidate)) continue;

    const help = await readSafariDriverHelp(candidate);

    if (help === null) {
      unreadable = unreadable ?? candidate;
      continue;
    }

    return { safaridriver: candidate, ...parseSafariDriverHelp(help) };
  }

  if (unreadable) {
    return {
      safaridriver: unreadable,
      mcp: false,
      bidi: false,
      helpUnreadable: `${unreadable} --help printed nothing or could not be run, so whether it has --mcp is unknown`,
    };
  }

  return { safaridriver: null, mcp: false, bidi: false };
}

export async function readSafariVersion(
  safariBinary: string,
): Promise<string | null> {
  const plist = path.resolve(safariBinary, "..", "..", "Info.plist");
  if (!fs.existsSync(plist)) return null;

  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/defaults",
      ["read", plist, "CFBundleShortVersionString"],
      { timeout: 5000 },
    );
    const version = stdout.trim();

    return /^\d+(\.\d+)*$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

export function safariAutomationHint(automation: SafariAutomation): string {
  if (automation.mcp) {
    return (
      `Safari ships Apple's Safari MCP server (${automation.safaridriver} --mcp). ` +
      `Enable ${SAFARI_MCP_SETTING}, then add it beside this server: ${safariMcpAddCommand(automation.safaridriver)}. ` +
      "It drives an isolated automation window with page-level tools (tabs, console, network, screenshots, evaluate); it has no extension-aware tool, so use it to read a page your content script touches, not the popup or background."
    );
  }

  if (automation.safaridriver) {
    return (
      `This safaridriver (${automation.safaridriver}) has no --mcp flag: Apple's Safari MCP server needs Safari 27 or Safari Technology Preview 247+. ` +
      "Until then this server reaches a Safari dev session at page level only, through the session's own WebDriver automation window: extension_open url navigates it, extension_eval context: \"page\" evaluates in that page and extension_screenshot captures it. The background and the extension's own surfaces (popup, options, sidebar) stay out of reach, while extension_logs_read still reads what the extension itself logs through the bridge."
    );
  }

  return "No safaridriver found beside Safari, so no automation reading is possible for it from this machine.";
}

export interface SafariAgentCheck {
  check: "safari-agent";
  status: "info" | "warn";
  detail: string;
  remediation: string;
}

export function safariAgentCheck(automation: SafariAutomation, client: ClientId | null = connectedClient()): SafariAgentCheck {
  if (automation.mcp) {
    return {
      check: "safari-agent",
      status: "info",
      detail: `Apple's Safari MCP server is available (${automation.safaridriver} --mcp) and optional`,
      remediation: `Enable ${SAFARI_MCP_SETTING}, then add it beside this server: ${safariMcpAddCommand(automation.safaridriver, client)}. It reads pages in an isolated automation window and has no extension-aware tool.`,
    };
  }

  return {
    check: "safari-agent",
    status: "warn",
    detail: automation.helpUnreadable
      ? `${automation.helpUnreadable}; Safari's agent-readable window is unverified from this machine`
      : automation.safaridriver
        ? `${automation.safaridriver} has no --mcp flag, so Safari has no agent-readable window from this machine`
        : "No safaridriver found, so Safari has no agent-readable window from this machine",
    remediation:
      "Install Safari 27 (Software Update) or Safari Technology Preview 247+ for Apple's Safari MCP server. A Safari dev session still builds, opens and guides the enable step without it.",
  };
}
