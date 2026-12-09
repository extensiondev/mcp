// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { isChromiumFamily, isGeckoFamily } from "./browser-family";
import { readBuiltManifest, strings } from "./project-manifest";

export const LAUNCH_FLAG_SCHEMA = {
  profile: {
    type: "string",
    description:
      "Profile path; \"false\" reuses the real one.",
  },
  startingUrl: {
    type: "string",
    description: "URL opened on launch.",
  },
  chromiumBinary: {
    type: "string",
    description: "Chromium binary; browser still names the target family.",
  },
  geckoBinary: {
    type: "string",
    description: "Gecko binary; browser still names the target family.",
  },
  host: {
    type: "string",
    description:
      "Bind host (default 127.0.0.1).",
  },
  publicHost: {
    type: "string",
    description:
      "Host the browser dials, if not host.",
  },
  extensions: {
    type: "array",
    items: { type: "string" },
    description:
      "Extra extensions to load.",
  },
  headless: {
    type: "boolean",
    description:
      "false shows a window; omitted, the env decides.",
  },
} as const;

export interface LaunchFlagArgs {
  profile?: string;
  startingUrl?: string;
  chromiumBinary?: string;
  geckoBinary?: string;
  host?: string;
  publicHost?: string;
  extensions?: string[];
  headless?: boolean;
}

const HEADLESS_FLAG = /(^|\s)-{1,2}headless(=\S*)?(?=\s|$)/gi;

export function envIsHeadless(env: NodeJS.ProcessEnv | Record<string, string | undefined>): boolean {
  if (/^(1|true)$/i.test(env.EXTENSION_HEADLESS ?? "")) return true;

  return /(^|\s|=)-{1,2}headless\b/i.test(env.EXTENSION_BROWSER_FLAGS ?? "");
}

export function headlessLaunch(
  args: { headless?: boolean },
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): { headless: boolean; env?: Record<string, string> } {
  if (args.headless === true) return { headless: true, env: { EXTENSION_HEADLESS: "1" } };

  if (args.headless === false) {
    const flags = (env.EXTENSION_BROWSER_FLAGS ?? "").replace(HEADLESS_FLAG, " ").replace(/\s+/g, " ").trim();

    return { headless: false, env: { EXTENSION_HEADLESS: "0", EXTENSION_BROWSER_FLAGS: flags } };
  }

  return { headless: envIsHeadless(env) };
}

export interface HiddenBrowserUi {
  flag: string;
  hides: string;
  showAgain: string;
}

const SILENT_DEBUGGER_FLAG = "--silent-debugger-extension-api";

export function hiddenBrowserUi(headless: boolean, browser: string): HiddenBrowserUi[] | null {
  if (headless || !isChromiumFamily(browser)) return null;

  return [
    {
      flag: SILENT_DEBUGGER_FLAG,
      hides: 'the "started debugging this browser" bar Chrome shows above the page while the extension holds chrome.debugger.attach, with its Cancel button',
      showAgain: `set browser.${browser}.excludeBrowserFlags: ["${SILENT_DEBUGGER_FLAG}"] in extension.config.js and call extension_dev again with replace: true`,
    },
  ];
}

/* @invariant The engine passes --silent-debugger-extension-api to every headed Chromium launch, and the bar it hides comes
 * only from an extension holding chrome.debugger.attach, never from this server's own debug port, so the hint names it
 * only when the manifest declares debugger; an unread manifest leaves it out (ledgers 536, 1906). */
export function declaresDebugger(projectPath: string, browser: string): boolean {
  const manifest = readBuiltManifest(projectPath, browser)?.manifest;

  return Boolean(manifest) && [...strings(manifest?.permissions), ...strings(manifest?.optional_permissions)].includes("debugger");
}

export function hiddenBrowserUiHint(hidden: HiddenBrowserUi[], browser: string): string {
  return hidden
    .map((ui) => `The browser runs with ${ui.flag}, which hides the chrome.debugger.attach bar; to show it, add the flag to browser.${browser}.excludeBrowserFlags in extension.config.js and call extension_dev again with replace: true.`)
    .join(" ");
}

export function headlessHint(headless: boolean): string {
  return headless
    ? "The browser is headless, so it is not visible to the person: do not tell them it is open on their screen. When they want to see or try the extension, call this tool again with headless: false and replace: true, which opens a window they can see."
    : "The browser window is visible to the person.";
}

export function launchFlagArgs(args: LaunchFlagArgs, browser: string): string[] {
  const cli: string[] = [];
  if (args.profile !== undefined) cli.push("--profile", args.profile);
  if (args.startingUrl) cli.push("--starting-url", args.startingUrl);
  if (args.chromiumBinary && isChromiumFamily(browser)) cli.push("--chromium-binary", args.chromiumBinary);
  if (args.geckoBinary && isGeckoFamily(browser)) cli.push("--gecko-binary", args.geckoBinary);
  if (args.host) cli.push("--host", args.host);
  if (args.publicHost) cli.push("--public-host", args.publicHost);

  if (args.extensions?.length)
    {cli.push("--extensions", args.extensions.join(","));}

  return cli;
}
