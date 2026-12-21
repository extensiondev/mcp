// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveRdpPort } from "./cdp-port";
import { geckoDocumentTab } from "./extension-surfaces";
import { geckoAddonId } from "./gecko-addon";
import { geckoPopupViewsAt } from "./gecko-toolbar-click";
import { rdpEvaluateInAddon, rdpListTabs, type RdpSettled, type RdpTab } from "./rdp";

import type { GeckoAddonIdentity } from "./gecko-sidebar";

export type GeckoSurfaceCopies = {
  context: string;
  document: string;
  port: number;
  identity: GeckoAddonIdentity;
  tabs: RdpTab[];
  popupViews: number | null;
  folder?: string;
};

const LIST_TIMEOUT_MS = 2_000;
const FRAME_WAIT_MS = 1_000;

function tabsShowing(tabs: RdpTab[], document: string): RdpTab[] {
  return tabs.filter((tab) => geckoDocumentTab([tab], document) !== undefined);
}

/* @invariant A FIREFOX SURFACE EVAL KNOWS WHICH DOCUMENTS SHOW ITS PAGE
 * (ledger 1849). The engine evaluates in the first document of the add-on
 * whose path is the surface's, so with a tab copy of the popup open beside
 * the toolbar popup it ran in the copy and said nothing. Before such an eval
 * the server lists the tabs once over the debugger protocol; only when a tab
 * shows the surface document does it count the popup views in Firefox's
 * parent process. No tab copy means one candidate and nothing else is read.
 */
export async function geckoSurfaceCopies(
  projectPath: string,
  browser: string,
  context: string,
  document: string,
): Promise<GeckoSurfaceCopies | null> {
  const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 0, graceMs: 0 });
  if (!resolved?.port) return null;

  let tabs: RdpTab[];

  try {
    tabs = tabsShowing(await rdpListTabs(resolved.port, { timeoutMs: LIST_TIMEOUT_MS }), document);
  } catch {
    return null;
  }

  if (!tabs.length) return null;

  const addonId = geckoAddonId(projectPath, browser);
  const host = /^moz-extension:\/\/([^/]+)\//.exec(String(tabs[0].url ?? ""))?.[1] ?? null;
  const identity: GeckoAddonIdentity = { addonId, host: addonId ? null : host };
  const counted = context === "popup" ? await geckoPopupViewsAt(resolved.port, identity, 0) : null;

  return { context, document, port: resolved.port, identity, tabs, popupViews: counted && "count" in counted ? counted.count : null };
}

function loadedFromUnder(url: unknown, folder: string): boolean {
  if (typeof url !== "string" || !url.startsWith("file:")) return false;

  try {
    const relative = path.relative(fs.realpathSync(folder), fs.realpathSync(fileURLToPath(url)));

    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

export async function geckoPopupWithoutCopies(projectPath: string, browser: string, document: string): Promise<GeckoSurfaceCopies | null> {
  const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 1_000, graceMs: 500 });
  if (!resolved?.port) return null;

  return { context: "popup", document, port: resolved.port, identity: { addonId: geckoAddonId(projectPath, browser), host: null }, folder: projectPath, tabs: [], popupViews: null };
}

export async function geckoTabCopiesNow(copies: GeckoSurfaceCopies): Promise<number | null> {
  try {
    return tabsShowing(await rdpListTabs(copies.port, { timeoutMs: LIST_TIMEOUT_MS }), copies.document).length;
  } catch {
    return null;
  }
}

function toolbarPopupFrame(
  frames: Array<Record<string, unknown>>,
  tabs: RdpTab[],
  document: string,
): Record<string, unknown> | undefined {
  const inTabs = new Set(tabs.map((tab) => tab.browsingContextID).filter((id) => typeof id === "number"));
  const shown = frames.filter(
    (frame) =>
      typeof frame.consoleActor === "string" &&
      frame.isFallbackExtensionDocument !== true &&
      typeof frame.browsingContextID === "number" &&
      !inTabs.has(frame.browsingContextID) &&
      geckoDocumentTab([{ url: String(frame.url ?? "") }], document) !== undefined,
  );

  return shown.length === 1 ? shown[0] : undefined;
}

/* @invariant context: "popup" ON FIREFOX MEANS THE TOOLBAR POPUP WHILE ONE
 * IS OPEN (ledger 1849). With a tab copy of the popup document open too, the
 * expression is evaluated over the debugger protocol in the add-on's one
 * document at the popup path that no tab holds (its browsing context is
 * none of the listed tabs'). Zero or several such documents evaluate
 * nothing here, and the caller keeps the engine's route.
 */
export async function evaluateInToolbarPopup(
  copies: GeckoSurfaceCopies,
  expression: string,
  timeoutMs: number,
): Promise<{ outcome: RdpSettled; url: string } | { thrown: string; url: string }> {
  let url = "";
  const { identity } = copies;
  const evaluated = rdpEvaluateInAddon(copies.port, {
    select: (addons) =>
      addons.find((addon) =>
        identity.addonId
          ? addon.id === identity.addonId
          : copies.folder
            ? loadedFromUnder(addon.url, copies.folder)
            : String(addon.manifestURL ?? addon.url ?? "").startsWith(`moz-extension://${identity.host}/`),
      ),
    pick: (frames, tabs) => {
      const frame = toolbarPopupFrame(frames, tabs, copies.document);
      url = frame ? String(frame.url ?? "") : "";

      return frame ? String(frame.consoleActor) : undefined;
    },
    frameWaitMs: FRAME_WAIT_MS,
    expression,
    timeoutMs,
  });

  try {
    return { outcome: await evaluated, url };
  } catch (err) {
    return { thrown: err instanceof Error ? err.message : String(err), url };
  }
}
