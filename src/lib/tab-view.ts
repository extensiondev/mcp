// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import type { CDPClient } from "./cdp";

export const TAB_VIEW_SCRIPT =
  "({ visibilityState: document.visibilityState, width: window.innerWidth, height: window.innerHeight })";

export interface TabViewFields {
  tab?: { active?: boolean; visibilityState?: string };
  viewport?: { width: number; height: number };
}

function sized(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/* @invariant tab.active IS WHAT THE BROWSER SAYS, NEVER READ OFF
 * VISIBILITY (ledger 1835). A new tab page navigated in place in a covered
 * window answered active: false because the page reported "hidden", while
 * chrome.tabs called it the active tab. A visible page is its window's
 * active tab; a hidden one may be a background tab or a covered window, so
 * active is left out unless the browser or the call itself settled it. */
export function tabViewFields(raw: unknown): TabViewFields {
  if (!raw || typeof raw !== "object") return {};

  const read = raw as Record<string, unknown>;
  const visibilityState =
    typeof read.visibilityState === "string" ? read.visibilityState : undefined;
  const active =
    typeof read.active === "boolean"
      ? read.active
      : visibilityState === "visible"
        ? true
        : undefined;
  const fields: TabViewFields = {};

  if (active !== undefined || visibilityState !== undefined) {
    fields.tab = { ...(active !== undefined ? { active } : {}), ...(visibilityState !== undefined ? { visibilityState } : {}) };
  }

  if (sized(read.width) && sized(read.height)) {
    fields.viewport = { width: read.width, height: read.height };
  }

  return fields;
}

export async function readTabView(
  cdp: Pick<CDPClient, "attachToTarget" | "evaluate">,
  targetId: string,
): Promise<TabViewFields> {
  try {
    const sessionId = await cdp.attachToTarget(targetId);

    return tabViewFields(await cdp.evaluate(sessionId, TAB_VIEW_SCRIPT));
  } catch {
    return {};
  }
}

export function tabViewSentence(fields: TabViewFields, evalReach = true): string | null {
  const parts: string[] = [];
  const stillReads = evalReach ? "extension_eval still runs in it." : "extension_dom_snapshot and extension_inspect still read it.";

  if (fields.tab?.active === undefined && fields.tab?.visibilityState === "hidden") {
    parts.push(`The page reports "hidden": its tab is not the one its window shows, or its window is covered or minimized, so IntersectionObserver callbacks, requestAnimationFrame and timers wait until it is shown; ${stillReads}`);
  } else if (fields.tab) {
    parts.push(
      fields.tab.active
        ? "The tab is the one its window shows, as read when this call landed; if its window is later covered by another app's window, the page may report \"hidden\" to the next call."
        : `The tab is hidden (${fields.tab.visibilityState ?? "not the active tab"}), so IntersectionObserver callbacks, requestAnimationFrame and timers wait until it is shown; ${stillReads}`,
    );
  }

  if (fields.viewport) {
    parts.push(
      `The viewport is ${fields.viewport.width}x${fields.viewport.height}: an element below it is not observed (IntersectionObserver, lazy loading) until it is scrolled into view${evalReach ? ", with extension_eval element.scrollIntoView() or window.scrollTo" : ""}.`,
    );
  }

  return parts.length > 0 ? parts.join(" ") : null;
}
