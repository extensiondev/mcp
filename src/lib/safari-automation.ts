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

const execFileAsync = promisify(execFile);

export interface SafariAutomation {
  safaridriver: string | null;
  mcp: boolean;
  bidi: boolean;
  helpUnreadable?: string;
}

export const SAFARI_MCP_SETTING =
  'Safari > Settings > Developer > "Allow remote automation" (Safari > Develop > Allow Remote Automation on older Safari)';

export function safariMcpAddCommand(driverPath: string | null): string {
  return `claude mcp add safari-mcp -- "${driverPath || "/usr/bin/safaridriver"}" --mcp`;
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
