// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { evaluateOnExtensionPage } from "./cdp-extension-page";

export type ExtensionPageKind = "popup-window" | "tab" | "unknown";

export const EXTENSION_PAGE_KIND_SCRIPT =
  "(async () => { const c = globalThis.chrome; if (!c || !c.runtime || !c.runtime.id) return \"unknown\"; " +
  "if (c.extension && typeof c.extension.getViews === \"function\" && c.extension.getViews({ type: \"popup\" }).includes(window)) return \"popup-window\"; " +
  "if (c.tabs && typeof c.tabs.getCurrent === \"function\") { const tab = await c.tabs.getCurrent(); if (tab && typeof tab.id === \"number\") return \"tab\"; } " +
  "return \"unknown\"; })()";

const EXTENSION_PAGE = /^(chrome|moz)-extension:\/\//i;

/* @invariant THE PAGE ITSELF SAYS WHETHER IT IS THE TOOLBAR POPUP. A popup the
 * person opened from the toolbar icon and the same document rendered in a
 * tab are both CDP "page" targets at the same url, and Browser.getWindowForTarget
 * names no window for the popup, so neither the target list nor the window
 * lookup can tell them apart (ledger 1536). chrome.extension.getViews({type:
 * "popup"}) lists only real popup views, and chrome.tabs.getCurrent() answers
 * a tab only for a page in a tab; anything else is "unknown", never a guess. */
export async function extensionPageKind(port: number, targetId: string, url: string, timeoutMs = 1_500): Promise<ExtensionPageKind> {
  if (!EXTENSION_PAGE.test(url)) return "unknown";

  const read = await evaluateOnExtensionPage(port, targetId, EXTENSION_PAGE_KIND_SCRIPT, timeoutMs).catch(() => null);
  if (!read?.ok) return "unknown";

  return read.value === "popup-window" || read.value === "tab" ? read.value : "unknown";
}

export async function pageLoadedAtMs(port: number, targetId: string, timeoutMs = 1_500): Promise<number | null> {
  const read = await evaluateOnExtensionPage(port, targetId, "performance.timeOrigin", timeoutMs).catch(() => null);

  return read?.ok && typeof read.value === "number" && Number.isFinite(read.value) ? read.value : null;
}
