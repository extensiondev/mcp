// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { execFileSync } from "node:child_process";

import { isSafariTarget } from "./safari-dev-options";

export interface MediaPermission {
  governedBy: string;
  settings: string;
}

export type ProcessReader = (pid: number) => { ppid: number; comm: string } | null;

export const MEDIA_SETTINGS_PANE = "System Settings > Privacy & Security > Microphone (and Camera)";
export const UNKNOWN_HOST_APP = "the app that runs this MCP server (your terminal or editor)";

const MAX_HOPS = 15;
const WALK_BUDGET_MS = 1500;
const PS_TIMEOUT_MS = 500;

const BUNDLE_APPS: Record<string, string> = {
  "com.apple.Terminal": "Terminal",
  "com.googlecode.iterm2": "iTerm",
  "com.microsoft.VSCode": "Visual Studio Code",
  "com.todesktop.230313mzl4w4u92": "Cursor",
  "dev.warp.Warp-Stable": "Warp",
  "com.mitchellh.ghostty": "Ghostty",
  "dev.zed.Zed": "Zed",
  "com.anthropic.claudefordesktop": "Claude",
};

const TERM_APPS: Record<string, string> = {
  Apple_Terminal: "Terminal",
  "iTerm.app": "iTerm",
  vscode: "Visual Studio Code",
  WarpTerminal: "Warp",
  ghostty: "Ghostty",
  WezTerm: "WezTerm",
};

export const readProcessWithPs: ProcessReader = (pid) => {
  try {
    const line = execFileSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: PS_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const match = /^(\d+)\s+(.+)$/.exec(line);

    return match ? { ppid: Number(match[1]), comm: match[2] } : null;
  } catch {
    return null;
  }
};

function outermostApp(comm: string): string | null {
  const match = /(?:^|\/)([^/]+)\.app(?:\/|$)/.exec(comm);

  return match ? match[1] : null;
}

function walkToApp(pid: number, readProcess: ProcessReader, now: () => number): string | null {
  const deadline = now() + WALK_BUDGET_MS;
  const seen = new Set<number>();
  let current = pid;

  for (let hop = 0; hop < MAX_HOPS && current > 0 && !seen.has(current) && now() <= deadline; hop++) {
    seen.add(current);
    const entry = readProcess(current);
    if (!entry) return null;

    const app = outermostApp(entry.comm);
    if (app) return app;

    current = entry.ppid;
  }

  return null;
}

export function responsibleApp(options: {
  pid?: number;
  readProcess?: ProcessReader;
  env?: Record<string, string | undefined>;
  now?: () => number;
} = {}): string {
  const env = options.env ?? process.env;

  try {
    const walked = walkToApp(options.pid ?? process.pid, options.readProcess ?? readProcessWithPs, options.now ?? Date.now);
    if (walked) return walked;
  } catch {
    return envApp(env);
  }

  return envApp(env);
}

function envApp(env: Record<string, string | undefined>): string {
  return BUNDLE_APPS[env.__CFBundleIdentifier ?? ""] ?? TERM_APPS[env.TERM_PROGRAM ?? ""] ?? UNKNOWN_HOST_APP;
}

let cached: string | null = null;

export function mediaPermissionFor(
  session: { headless: boolean; browser: string; noBrowser?: boolean },
  options: Parameters<typeof responsibleApp>[0] & { platform?: NodeJS.Platform } = {},
): MediaPermission | null {
  if ((options.platform ?? process.platform) !== "darwin") return null;
  if (session.headless || session.noBrowser || isSafariTarget(session.browser)) return null;

  const injected = Boolean(options.readProcess || options.env || options.pid);
  const governedBy = injected ? responsibleApp(options) : (cached ??= responsibleApp(options));

  return { governedBy, settings: MEDIA_SETTINGS_PANE };
}

export function mediaPermissionHint(media: MediaPermission | null | undefined): string {
  if (!media) return "";

  return `On macOS this browser's microphone and camera access belongs to ${media.governedBy}, not to the browser, so if the extension needs them, switch it on in ${media.settings}.`;
}
