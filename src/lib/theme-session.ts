// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { isChromiumFamily, isGeckoFamily } from "./browser-family";
import { CDPClient } from "./cdp";
import { resolveCdpPort } from "./cdp-port";
import { ENGINE_4_4_4, sessionEngineAtLeast } from "./engine-version";
import { onlyLiveSession } from "./only-live-session";
import { findSessionInfo } from "./process-manager";
import { readBuiltManifest } from "./project-manifest";
import { liveProjectSessions } from "./session-browser";
import { carriesTheme } from "./theme-editor-link";

export const THEME_COLORS_URL = "chrome://theme/colors.css?sets=ui,chrome";

const NEW_TAB_URL = /^chrome:\/\/(newtab|new-tab-page)(\/|$|\?|#)/i;

export const NO_FRAME_CAPTURE =
  'extension_screenshot {context: "window"} pictures the browser\'s own window (frame, tabs, toolbar, omnibox) on macOS in a session started with headless: false (extension_start is the session for a theme); elsewhere a person has to look: check the window frame, the active and inactive tabs, the toolbar and the omnibox against the colors';

export const THEME_READY_SAYS =
  `This project is a browser theme: it compiled and the browser is up with it loaded, and there is nothing to attach, so eval, storage and reload have nothing to drive. extension_installed_read confirms Chrome installed it (ownExtension) and extension_theme_verify resolves its colors. ${NO_FRAME_CAPTURE} extension_theme_verify resolves.`;

export function projectIsTheme(projectPath: string, browser: string): boolean {
  return carriesTheme(readBuiltManifest(projectPath, browser)?.manifest);
}

const THEME_START_STEP =
  "This project is a theme, and Chrome can crash when an extension_dev session loads a theme, so do not run extension_dev on it again: call extension_start, and again with replace: true after each change, since it has no hot reload.";

export function themeStartStep(projectPath: string, browser: string): string | null {
  return isChromiumFamily(browser) && projectIsTheme(projectPath, browser) ? THEME_START_STEP : null;
}

const THEME_LAUNCH_SETTLE_MS = 6_000;

export function themeLaunchSettling(contract: object, browser: string): boolean {
  if (!isChromiumFamily(browser)) return false;

  const { browserStartedAt, startedAt } = contract as { browserStartedAt?: unknown; startedAt?: unknown };
  const launchedAt = Date.parse(String(browserStartedAt ?? startedAt ?? ""));
  const age = Date.now() - launchedAt;

  return age >= 0 && age < THEME_LAUNCH_SETTLE_MS;
}

function overridesNewTab(manifest: Record<string, unknown> | undefined): boolean {
  if (!manifest) return false;

  return Object.entries(manifest).some(([key, value]) => {
    if (key !== "chrome_url_overrides" && !key.endsWith(":chrome_url_overrides")) return false;

    return Boolean(value) && typeof value === "object" && typeof (value as Record<string, unknown>).newtab === "string";
  });
}

export function helperNewTabNote(projectPath: string, browser: string): string | null {
  if (!isChromiumFamily(browser)) return null;

  const command = findSessionInfo(projectPath, browser)?.command;
  if (command === "start" || command === "preview") return null;

  if (sessionEngineAtLeast(projectPath, browser, ENGINE_4_4_4)) return null;

  const manifest = readBuiltManifest(projectPath, browser)?.manifest;

  if (carriesTheme(manifest)) {
    return "The Extension.js dev helper overrides chrome://newtab in this dev profile, so the new tab shown is the helper's page, not Chrome's own, and the theme's ntp_* colors never show on it.";
  }

  if (overridesNewTab(manifest)) {
    return "The Extension.js dev helper also overrides chrome://newtab in this dev profile, so the new tab shown is not Chrome's own and may be the helper's page rather than this project's: check that its url names this extension's id.";
  }

  return null;
}

export function newTabNoteFor(projectPath: string, browser: string, ...urls: Array<string | null | undefined>): string | null {
  return urls.some((url) => typeof url === "string" && NEW_TAB_URL.test(url)) ? helperNewTabNote(projectPath, browser) : null;
}

export type ThemeSessionFound =
  | { kind: "none" }
  | { kind: "other-engine"; projectPath: string; browser: string }
  | { kind: "chromium"; projectPath: string; browser: string }
  | { kind: "gecko"; projectPath: string; browser: string };

function sessionIn(projectPath: string): ThemeSessionFound {
  const sessions = liveProjectSessions(projectPath);
  const chromium = sessions.find((session) => isChromiumFamily(session.browser));

  const gecko = sessions.find((session) => isGeckoFamily(session.browser));

  if (chromium) return { kind: "chromium", projectPath, browser: chromium.browser };
  if (gecko) return { kind: "gecko", projectPath, browser: gecko.browser };
  if (sessions.length) return { kind: "other-engine", projectPath, browser: sessions[0]!.browser };

  return { kind: "none" };
}

export function findThemeSession(manifestPath: string | undefined): ThemeSessionFound {
  if (manifestPath) {
    let dir = path.dirname(path.resolve(manifestPath));

    for (let depth = 0; depth < 4; depth++) {
      const found = sessionIn(dir);
      if (found.kind !== "none") return found;

      const parent = path.dirname(dir);
      if (parent === dir) break;

      dir = parent;
    }

    return { kind: "none" };
  }

  const only = onlyLiveSession();
  if (only.kind !== "one") return { kind: "none" };

  const found = sessionIn(only.projectPath);

  return (found.kind === "chromium" || found.kind === "gecko") && !projectIsTheme(found.projectPath, found.browser) ? { kind: "none" } : found;
}

export async function readAppliedThemeSheet(
  projectPath: string,
  browser: string,
  timeoutMs = 5_000,
): Promise<{ ok: true; text: string; chromium: string } | { ok: false; reason: string }> {
  const resolved = await resolveCdpPort(projectPath, browser, { waitMs: 0 }).catch(() => null);
  if (!resolved) return { ok: false, reason: `the ${browser} session left no debugging port to read from` };

  const client = new CDPClient();
  let targetId = "";

  try {
    const chromium = (await CDPClient.discoverBrowserVersion(resolved.port)) ?? `${browser} (version not reported)`;
    await client.connect(await CDPClient.discoverBrowserWsUrl(resolved.port));

    const created = (await client.sendCommand("Target.createTarget", { url: "about:blank", background: true }, undefined, timeoutMs)) as { targetId?: string } | undefined;
    targetId = created?.targetId ?? "";
    if (!targetId) return { ok: false, reason: "the browser opened no tab to read chrome://theme/colors.css in" };

    const sessionId = await client.attachToTarget(targetId);
    await client.sendCommand("Page.enable", {}, sessionId, timeoutMs);
    await client.navigate(sessionId, THEME_COLORS_URL);

    const text = await client.evaluateAwaited(sessionId, "document.documentElement ? document.documentElement.textContent : ''", timeoutMs);

    return typeof text === "string" && text.includes("--color-")
      ? { ok: true, text, chromium }
      : { ok: false, reason: `${chromium} served no color variables at ${THEME_COLORS_URL}` };
  } catch (err) {
    return { ok: false, reason: `reading ${THEME_COLORS_URL} failed: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    if (targetId) await client.sendCommand("Target.closeTarget", { targetId }, undefined, timeoutMs).catch(() => undefined);

    client.disconnect();
  }
}
