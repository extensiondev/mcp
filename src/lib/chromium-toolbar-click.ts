// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { setTimeout as sleep } from "node:timers/promises";

import { hostAccess, type HostAccess } from "./active-tab-grant";
import { isChromiumFamily, isGeckoFamily } from "./browser-family";
import { CDPClient } from "./cdp";
import { evaluateOnExtensionPage } from "./cdp-extension-page";
import { resolveCdpPort } from "./cdp-port";
import { envelope } from "./envelope";
import { extensionPageKind } from "./extension-page-kind";
import { declaredToolbarButton } from "./gecko-toolbar-click";
import { findSessionInfo } from "./process-manager";
import { tabsWorker } from "./tab-switch-worker";

export const SIMULATED_CLICK = "simulated-toolbar-click";

const TOOL = "extension_open";
const WEB_PAGE = /^(https?|file):/i;
const ASK_PERSON = "Ask the person to click the extension's toolbar button on that tab instead.";

type TabTarget = { targetId: string; url: string; active: boolean | null; index: number | null };

function refused(message: string, hint = ASK_PERSON): string {
  return envelope({
    ok: false,
    command: TOOL,
    status: "toolbar-click-refused",
    error: { code: "E_TOOLBAR_CLICK_REFUSED", name: "ToolbarClickRefused", message },
    value: { gesture: SIMULATED_CLICK, granted: false },
    hint,
  });
}

/* @invariant A SIMULATED TOOLBAR CLICK RUNS ONLY IN A BROWSER THIS SERVER
 * LAUNCHED ON A PROFILE IT MADE. Chrome's Extensions.triggerAction is the
 * toolbar click itself: it grants activeTab to the tab, as the person's click
 * does (ledger 1571). In a browser started by hand, or on a profile the caller
 * named (the person's own, or "false" for the real one), it would act as the
 * person in their own browser, so it is refused there and says why.
 */
export function toolbarClickRefusal(projectPath: string, browser: string): string | null {
  if (isGeckoFamily(browser)) {
    return refused(
      "toolbarClick is Chromium only. Firefox's toolbar action is reachable (surface: \"action\" runs it for a popup-less button), but this server has not proven that it grants activeTab, so it does not claim to.",
    );
  }

  if (!isChromiumFamily(browser)) return refused(`toolbarClick is Chromium only; ${browser} has no debugger call for a toolbar click.`);

  const session = findSessionInfo(projectPath, browser);

  if (!session) {
    return refused(
      "toolbarClick runs only in a session extension_dev or extension_start launched. This browser was started outside this server, so a simulated click would act as the person in a browser this server does not own.",
      `${ASK_PERSON} Or call extension_dev to launch a session this server owns.`,
    );
  }

  if (session.customProfile === true) {
    return refused(
      "toolbarClick runs only on the profile this server makes for a session. This session was launched with a profile the caller named, which may be the person's own, so a simulated click would act as them there.",
      `${ASK_PERSON} Or relaunch with replace: true and no profile.`,
    );
  }

  return null;
}

async function windowOfTarget(cdp: CDPClient, targetId: string): Promise<number | null> {
  try {
    const found = (await cdp.sendCommand("Browser.getWindowForTarget", { targetId }, undefined, 3_000)) as { windowId?: unknown } | undefined;

    return typeof found?.windowId === "number" ? found.windowId : null;
  } catch {
    return null;
  }
}

async function tabTargets(cdp: CDPClient): Promise<TabTarget[]> {
  const listed = (await cdp.sendCommand("Target.getTargets", { filter: [{}] })) as { targetInfos?: Array<Record<string, any>> } | undefined;

  return (listed?.targetInfos ?? [])
    .filter((t) => t.type === "tab")
    .map((t) => ({
      targetId: String(t.targetId),
      url: String(t.url ?? ""),
      active: typeof t.embedderData?.tabActive === "boolean" ? t.embedderData.tabActive : null,
      index: typeof t.embedderData?.tabStripIndex === "number" ? t.embedderData.tabStripIndex : null,
    }));
}

async function namedTab(
  cdp: CDPClient,
  port: number,
  projectPath: string,
  browser: string,
  tab: number,
): Promise<TabTarget | string> {
  const worker = await tabsWorker(port, projectPath, browser);
  if ("reason" in worker) return `tab ${tab} could not be activated: ${worker.reason}`;

  const ran = await evaluateOnExtensionPage(
    port,
    worker.targetId,
    `(async () => { const t = await chrome.tabs.update(${tab}, { active: true }); return { windowId: t.windowId, index: t.index }; })()`,
    3_000,
  );
  if (!ran.ok) return `chrome.tabs.update(${tab}, { active: true }) refused: ${ran.message}`;

  const { windowId, index } = (ran.value ?? {}) as { windowId?: unknown; index?: unknown };

  for (const target of await tabTargets(cdp)) {
    if (target.index !== null && target.index !== index) continue;
    if ((await windowOfTarget(cdp, target.targetId)) === windowId) return target;
  }

  return `no tab target of the browser matches tab ${tab}`;
}

function defaultTab(targets: TabTarget[]): TabTarget | string {
  const web = targets.filter((t) => WEB_PAGE.test(t.url));
  const active = web.filter((t) => t.active === true);

  if (active.length === 1) return active[0]!;
  if (web.length === 1) return web[0]!;
  if (web.length === 0) return "no web page is open in the browser; open one with extension_open url first";

  return `${web.length} web pages are open (${web.map((t) => t.url).join(", ")}) and none is the one active tab; pass tab with a chrome.tabs id from extension_dom_snapshot listTabs: true`;
}

async function activeWebPage(projectPath: string, browser: string): Promise<string | null> {
  if (!isChromiumFamily(browser)) return null;

  const cdp = new CDPClient();

  try {
    const resolved = await resolveCdpPort(projectPath, browser);
    if (!resolved?.port) return null;

    await cdp.connect(await CDPClient.discoverBrowserWsUrl(resolved.port));
    const found = defaultTab(await tabTargets(cdp));

    return typeof found === "string" ? null : found.url;
  } catch {
    return null;
  } finally {
    cdp.disconnect();
  }
}

export async function activePageAccess(projectPath: string, browser: string): Promise<HostAccess> {
  const access = hostAccess(projectPath, browser);
  if (access.covered || !access.unless) return access;

  return hostAccess(projectPath, browser, await activeWebPage(projectPath, browser));
}

async function popupTarget(port: number, extensionId: string, popup: string): Promise<{ targetId: string; url: string; title: string; pageKind: string } | null> {
  const wanted = `chrome-extension://${extensionId}/${popup.replace(/^\.?\//, "")}`;

  for (let waited = 0; waited <= 3_000; waited += 250) {
    const found = (await CDPClient.discoverTargets(port).catch(() => [])).find((t) => t.type === "page" && t.url.split(/[?#]/)[0] === wanted);

    if (found) return { targetId: found.id, url: found.url, title: found.title, pageKind: await extensionPageKind(port, found.id, found.url) };

    await sleep(250);
  }

  return null;
}

export async function simulateToolbarClick(
  projectPath: string,
  browser: string,
  extensionId: string | null,
  tab?: number,
): Promise<string> {
  const refusal = toolbarClickRefusal(projectPath, browser);
  if (refusal) return refusal;

  if (!extensionId) return refused("The extension's id could not be read from the session, so there is no toolbar button to click.");

  const resolved = await resolveCdpPort(projectPath, browser, { waitMs: 2_000 }).catch(() => null);
  if (!resolved?.port) return refused("The session records no debug port to reach the browser through.");

  const cdp = new CDPClient();
  let chosen: TabTarget | string;

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(resolved.port));
    chosen = tab === undefined ? defaultTab(await tabTargets(cdp)) : await namedTab(cdp, resolved.port, projectPath, browser, tab);

    if (typeof chosen === "string") {
      cdp.disconnect();

      return refused(`No toolbar click was simulated: ${chosen}.`);
    }

    await cdp.sendCommand("Target.activateTarget", { targetId: chosen.targetId });
    await cdp.sendCommand("Extensions.triggerAction", { id: extensionId, targetId: chosen.targetId });
  } catch (err) {
    cdp.disconnect();

    return refused(
      `The browser refused the simulated toolbar click (Extensions.triggerAction: ${err instanceof Error ? err.message : String(err)}), so no activeTab grant was given.`,
    );
  }

  cdp.disconnect();

  const button = declaredToolbarButton(projectPath, browser);
  const opened = button?.popup ? await popupTarget(resolved.port, extensionId, button.popup) : null;
  const said = `Simulated toolbar click: Chrome's own toolbar action (Extensions.triggerAction) ran on ${chosen.url}, and Chrome treats it as the person's click, so it grants activeTab on that tab until it navigates to another site or closes. It is a test step; a store user still clicks the button themselves.`;

  return envelope({
    ok: true,
    command: TOOL,
    status: "triggered",
    value: {
      gesture: SIMULATED_CLICK,
      tab: { targetId: chosen.targetId, url: chosen.url },
      ...(button?.popup
        ? opened
          ? { pageKind: opened.pageKind, target: { targetId: opened.targetId, title: opened.title, url: opened.url } }
          : { target: null }
        : { triggered: "onClicked" }),
    },
    warnings: [
      button?.popup && !opened
        ? `${said} No popup page appeared within 3s, so nothing here says what it did.`
        : said,
    ],
    hint: button?.popup
      ? "Pass target.targetId as targetId to extension_eval, extension_dom_snapshot or extension_screenshot to read the popup; it closes when it loses focus."
      : "The button has no popup, so the click fired action.onClicked with that tab. Read what the listener did with extension_logs_read.",
  });
}
