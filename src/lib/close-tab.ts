// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { isChromiumFamily } from "./browser-family";
import { CDPClient } from "./cdp";
import { evaluateOnExtensionPage } from "./cdp-extension-page";
import { CDP_PORT_MISSING_HINT, resolveCdpPort } from "./cdp-port";
import { envelope } from "./envelope";
import { extensionPageKind } from "./extension-page-kind";
import { noSessionEnvelope } from "./production-receipt";
import { tabsWorker } from "./tab-switch-worker";
import { targetNotFound } from "./target-pick";

const TOOL = "extension_open";

export interface CloseRequest {
  projectPath: string;
  browser: string;
  tab?: number;
  targetId?: string;
  openedHere: (targetId: string) => boolean;
  copyUrls: string[];
}

type Page = { id: string; url: string };

function refuse(status: string, code: "E_BAD_REQUEST" | "E_UNSUPPORTED_BROWSER" | "E_TAB_NOT_FOUND" | "E_CLOSE_REFUSED" | "E_CDP", message: string, hint?: string): string {
  return envelope({ ok: false, command: TOOL, status, error: { code, message }, ...(hint ? { hint } : {}) });
}

async function pageOfTab(port: number, request: CloseRequest, tab: number, pages: Page[]): Promise<Page | string> {
  const worker = await tabsWorker(port, request.projectPath, request.browser);
  if ("reason" in worker) return refuse("tab-not-found", "E_TAB_NOT_FOUND", `Tab ${tab} could not be looked up: ${worker.reason}. Nothing was closed.`, "Pass targetId instead (extension_dom_snapshot listTargets: true lists them).");

  const read = await evaluateOnExtensionPage(port, worker.targetId, `chrome.tabs.get(${tab}).then(function (t) { return t.url || t.pendingUrl || ""; }, function () { return null; })`, 3_000).catch(() => null);
  const url = read?.ok && typeof read.value === "string" ? read.value : null;
  if (url === null) return refuse("tab-not-found", "E_TAB_NOT_FOUND", `No open tab has id ${tab}. Nothing was closed.`);

  const matches = pages.filter((p) => p.url === url);
  if (matches.length === 1) return matches[0]!;

  return refuse("bad-request", "E_BAD_REQUEST", `Tab ${tab} shows ${url}, which ${matches.length ? `${matches.length} open pages show` : "no page target shows"}, so its targetId cannot be told apart. Nothing was closed.`, "Pass targetId instead (extension_dom_snapshot listTargets: true lists them).");
}

/* @invariant A DEVTOOLS WINDOW THIS SERVER OPENED CLOSES BY ITS
 * devtoolsTargetId (ledger 1834). surface: "devtools" never recorded the
 * front end it opened, so close refused it as the person's and only a
 * session restart closed DevTools. open records the front end Target.openDevTools
 * made, never one already open before the call, and Target.closeTarget on
 * that devtools:// page closes DevTools; it is not a tab, so the last-tab rule
 * does not apply to it.
 */
/* @invariant A TAB IS CLOSED ONLY WHEN THIS SERVER OPENED IT OR IT IS A COPY
 * OF A SURFACE THAT IS NEVER A TAB. A popup copy an earlier screenshot left
 * in a tab fooled observe and doctor, and no tool could close it (ledger
 * 1653). close: true closes a tab by targetId or chrome.tabs id when this
 * server opened it in this run, or when it shows the popup or side panel
 * document in a tab. It refuses a tab the person or the extension opened, a
 * toolbar popup window, and the browser's last tab, whose closing closes the
 * window and can end the browser.
 */
export async function closeTab(request: CloseRequest): Promise<string> {
  const { tab, targetId, browser } = request;

  if ((tab === undefined) === (targetId === undefined)) return refuse("bad-request", "E_BAD_REQUEST", "close: true needs one tab to close: pass tab (a chrome.tabs id) or targetId, not both and not neither. Nothing was closed.");
  if (tab !== undefined && !(Number.isInteger(tab) && tab > 0)) return refuse("bad-request", "E_BAD_REQUEST", `\`tab\` expects a chrome.tabs id (a positive integer), got: ${JSON.stringify(tab)}. Nothing was closed.`);
  if (!isChromiumFamily(browser)) return refuse("unsupported-browser", "E_UNSUPPORTED_BROWSER", `close is Chromium only; ${browser} has no debug-port call that closes a tab here. Nothing was closed.`);

  const resolved = await resolveCdpPort(request.projectPath, browser, { waitMs: 2_000 }).catch(() => null);

  if (!resolved?.port) {
    return noSessionEnvelope({
      command: TOOL,
      projectPath: request.projectPath,
      browser,
      need: "so there is no tab to close",
      dev: { message: `No live ${browser} session with a debug port for this project, so there is no tab to close.`, hint: CDP_PORT_MISSING_HINT },
    });
  }

  const { port } = resolved;
  let listed: Array<{ id: string; type: string; url: string }>;

  try {
    listed = (await CDPClient.discoverTargets(port)).map((t) => ({ id: String(t.id), type: String(t.type), url: String(t.url ?? "") }));
  } catch (err) {
    return refuse("cdp-failed", "E_CDP", `The session's targets could not be listed: ${err instanceof Error ? err.message : String(err)}. Nothing was closed.`);
  }

  const pages = listed.filter((t) => t.type === "page");
  let page: Page | string;

  if (targetId !== undefined) {
    page = pages.find((p) => p.id === targetId) ?? targetNotFound(TOOL, targetId, pages.map((p) => ({ targetId: p.id, url: p.url })), { projectPath: request.projectPath, browser });
  } else {
    page = await pageOfTab(port, request, tab!, pages);
  }

  if (typeof page === "string") return page;

  const kind = await extensionPageKind(port, page.id, page.url);
  const copy = kind === "tab" && request.copyUrls.includes(page.url.split(/[?#]/)[0]!);
  const named = `${page.id} (${page.url})`;

  if (kind === "popup-window") return refuse("close-refused", "E_CLOSE_REFUSED", `${named} is the toolbar popup window, not a tab. Nothing was closed.`, "It closes by itself when the browser window loses focus or the extension reloads.");

  if (!request.openedHere(page.id) && !copy) {
    return refuse(
      "close-refused",
      "E_CLOSE_REFUSED",
      `${named} was not opened by this server in this run and is not a copy of the popup or side panel, so it may be the person's or the extension's own tab. Nothing was closed.`,
      "Ask the person to close it, or leave it open.",
    );
  }

  const tabs = page.url.startsWith("devtools://") ? null : await tabCount(port);

  if (tabs === 1) {
    return refuse("close-refused", "E_CLOSE_REFUSED", `${named} is the browser's last tab: closing it closes the window, and on Windows and Linux the browser with it, which ends this session. Nothing was closed.`, "Open another tab first (extension_open with url), then close this one.");
  }

  const cdp = new CDPClient();

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));
    await cdp.sendCommand("Target.closeTarget", { targetId: page.id });
  } catch (err) {
    return refuse("cdp-failed", "E_CDP", `The browser refused to close ${named}: ${err instanceof Error ? err.message : String(err)}.`);
  } finally {
    cdp.disconnect();
  }

  return envelope({
    ok: true,
    command: TOOL,
    status: "closed",
    value: { closed: { targetId: page.id, url: page.url, ...(tab !== undefined ? { tab } : {}) }, openedBy: request.openedHere(page.id) ? "this-server" : "surface-copy" },
    hint: "extension_dom_snapshot with listTabs: true lists the tabs still open.",
  });
}

async function tabCount(port: number): Promise<number | null> {
  const cdp = new CDPClient();

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));
    const listed = (await cdp.sendCommand("Target.getTargets", { filter: [{}] })) as { targetInfos?: Array<{ type?: string }> } | undefined;

    return (listed?.targetInfos ?? []).filter((t) => t.type === "tab").length;
  } catch {
    return null;
  } finally {
    cdp.disconnect();
  }
}
