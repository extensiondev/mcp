// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CDPClient } from "./cdp";
import { resolveCdpPort } from "./cdp-port";
import { devtoolsTargets } from "./cdp-targets";
import { devtoolsPairOf } from "./surface-targets";

export type PanelConsoleLine = { level: string; text: string; timestamp: number };

export type PanelConsole = { targetId: string; url: string; lines: PanelConsoleLine[]; unread?: string };

export type PanelConsoleRead = { panels: PanelConsole[]; note: string } | { absent: string };

export interface PanelResolvers {
  surfaceDocument: (projectPath: string, browser: string, surface: string) => string | null;
  resolveExtensionId: (projectPath: string, browser: string) => Promise<string | null>;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function readPanel(cdp: CDPClient, targetId: string): Promise<PanelConsoleLine[]> {
  cdp.resetConsole();

  const sessionId = await cdp.attachToTarget(targetId);
  await cdp.sendCommand("Runtime.enable", {}, sessionId);
  const lines = cdp.getConsoleMessages().map(({ level, text, timestamp }) => ({ level, text, timestamp }));
  await cdp.sendCommand("Target.detachFromTarget", { sessionId }).catch(() => undefined);

  return lines;
}

/* @invariant A DEVTOOLS PANEL'S CONSOLE IS READ OVER THE DEBUG PORT (ledger
 * 1768). The panel is an iframe inside the DevTools window that the engine's
 * log relay never reaches, so context devtools carried only the devtools
 * page and the panel's lines had no tool at all. Attaching to the panel's
 * frame and enabling Runtime replays the console it kept; with no panel
 * open, the answer names what must be open instead of staying silent. */
export async function readDevtoolsPanelConsole(projectPath: string, browser: string, resolvers: PanelResolvers): Promise<PanelConsoleRead> {
  const doc = resolvers.surfaceDocument(projectPath, browser, "devtools");
  if (!doc) return { absent: "the manifest declares no devtools_page, so the extension has no DevTools page or panel to read" };

  const resolved = await resolveCdpPort(projectPath, browser, { timeoutMs: 2_000 });
  if (!resolved) return { absent: "the session has no debug port to reach a DevTools panel through" };

  const extensionId = await resolvers.resolveExtensionId(projectPath, browser);
  if (!extensionId) return { absent: "the extension id could not be read from the session, so its panel frames cannot be told apart" };

  const devtoolsPageUrl = `chrome-extension://${extensionId}/${doc}`;
  let raw;

  try {
    raw = await CDPClient.discoverTargets(resolved.port);
  } catch (err) {
    return { absent: `the session's targets could not be listed (${message(err)})` };
  }

  const panels = devtoolsTargets(raw, extensionId, devtoolsPageUrl).panels;
  const pair = devtoolsPairOf(raw, devtoolsPageUrl);

  if (!pair) return { absent: `no DevTools panel of this extension is open, so only ${doc} (the devtools page) could have written lines` };

  const cdp = new CDPClient();

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(resolved.port));

    const read: PanelConsole[] = [];

    for (const panel of panels) {
      try {
        read.push({ targetId: panel.targetId, url: panel.url, lines: await readPanel(cdp, panel.targetId) });
      } catch (err) {
        read.push({ targetId: panel.targetId, url: panel.url, lines: [], unread: message(err) });
      }
    }

    return { panels: read, note: pair.note };
  } catch (err) {
    return { absent: `the debug port refused the connection (${message(err)})` };
  } finally {
    cdp.disconnect();
  }
}
