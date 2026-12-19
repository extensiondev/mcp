// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";

import { rdpPortMissingReason, resolveRdpPort } from "./cdp-port";
import { envelope } from "./envelope";
import { evalReachable } from "./eval-reach";
import { ADDON_UNNAMED, addonPolicyExpression, geckoAddonIdentity, type GeckoAddonIdentity } from "./gecko-sidebar";
import { manifestCandidates } from "./project-manifest";
import { rdpEvaluateInParentProcess } from "./rdp";

export type ToolbarButton = {
  key: "action" | "browser_action" | "page_action";
  popup: string | null;
};

const TOOLBAR_KEYS = ["action", "browser_action", "page_action"] as const;

export function declaredToolbarButton(projectPath: string, browser: string): ToolbarButton | null {
  for (const file of manifestCandidates(projectPath, browser)) {
    let manifest: Record<string, any>;

    try {
      manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }

    for (const key of TOOLBAR_KEYS) {
      const entry = manifest[key];
      if (!entry || typeof entry !== "object") continue;

      const popup = typeof entry.default_popup === "string" && entry.default_popup ? entry.default_popup : null;

      return { key, popup };
    }

    return null;
  }

  return null;
}

function buttonLabel(button: ToolbarButton): string {
  return button.key === "page_action"
    ? "address-bar button (page_action)"
    : `toolbar button (${button.key})`;
}

function toolbarClickExpression(button: ToolbarButton, identity: GeckoAddonIdentity, focus: boolean): string {
  const lookup = button.key === "page_action" ? "pageActionFor" : "browserActionFor";

  return `(() => {
  const policy = ${addonPolicyExpression(identity)};
  const extension = policy && policy.extension;
  if (!extension) return { outcome: "no-extension" };
  const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
  const lookup = ExtensionParent.apiManager.global.${lookup};
  const action = typeof lookup === "function" ? lookup(extension) : null;
  if (!action || typeof action.triggerAction !== "function") return { outcome: "no-action-api" };
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  if (!win) return { outcome: "no-window" };
  ${focus ? "win.focus();" : ""}
  action.triggerAction(win);
  return { outcome: "triggered" };
})()`;
}

const OUTCOME_REASONS: Record<string, string> = {
  "no-extension": "the browser has no running add-on by that id",
  "no-action-api": "the browser holds no toolbar action for this add-on",
  "no-window": "the browser has no window for the button to sit in",
};

export async function replayToolbarClick(
  projectPath: string,
  browser: string,
  button: ToolbarButton,
  timeout?: number,
  focus = false,
): Promise<string | null> {
  const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 3_000, graceMs: 1_000 });
  if (!resolved?.port) return rdpPortMissingReason(resolved);

  const identity = await geckoAddonIdentity(projectPath, browser, timeout);
  if (!identity) return ADDON_UNNAMED;

  try {
    const outcome = await rdpEvaluateInParentProcess(resolved.port, {
      expression: toolbarClickExpression(button, identity, focus),
      timeoutMs: timeout ?? 10_000,
    });

    if (!outcome.ok) return `the browser refused it (${outcome.name}: ${outcome.message})`;

    const said = (outcome.value as { outcome?: unknown } | null)?.outcome;

    return said === "triggered"
      ? null
      : (OUTCOME_REASONS[String(said)] ?? `the browser answered ${JSON.stringify(outcome.value)}`);
  } catch (err) {
    return `the debugger port ${resolved.port} did not answer (${err instanceof Error ? err.message : String(err)})`;
  }
}

export const POPUP_VIEW_WAIT_MS = 1_000;
const POPUP_VIEW_POLL_MS = 100;

function popupViewCountExpression(identity: GeckoAddonIdentity, waitMs: number): string {
  return `(async () => {
  const policy = ${addonPolicyExpression(identity)};
  const extension = policy && policy.extension;
  if (!extension) return { outcome: "no-extension" };
  const views = extension.views;
  if (!views || typeof views[Symbol.iterator] !== "function") return { outcome: "no-views" };
  const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const count = () => [...views].filter((view) => view && view.viewType === "popup" && !view.unloaded).length;
  let seen = count();
  for (let waited = 0; seen === 0 && waited < ${waitMs}; waited += ${POPUP_VIEW_POLL_MS}) {
    await new Promise((resolve) => setTimeout(resolve, ${POPUP_VIEW_POLL_MS}));
    seen = count();
  }
  return { outcome: "counted", count: seen };
})()`;
}

const POPUP_COUNT_REASONS: Record<string, string> = {
  "no-extension": "the browser has no running add-on by that id",
  "no-views": "the browser keeps no list of this add-on's views",
};

/* @invariant A FIREFOX TOOLBAR POPUP IS COUNTED, NEVER LOOKED UP AS A TAB
 * (ledger 1847). The debugger tab list shows tabs only, so it never sees a
 * toolbar popup panel. Firefox's parent process holds every page of the
 * add-on with its view type, the set extension.getViews({type: "popup"})
 * reads, and a tab copy of the popup document is a "tab" view there. The
 * count is read over the debugger protocol in the parent process, so it
 * needs no allowEval and runs no code in the extension. */
export async function geckoPopupViewCount(
  projectPath: string,
  browser: string,
  timeout?: number,
): Promise<{ count: number } | { unread: string }> {
  const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 1_000, graceMs: 500 });
  if (!resolved?.port) return { unread: rdpPortMissingReason(resolved) };

  const identity = await geckoAddonIdentity(projectPath, browser, timeout);
  if (!identity) return { unread: ADDON_UNNAMED };

  return geckoPopupViewsAt(resolved.port, identity);
}

export async function geckoPopupViewsAt(
  port: number,
  identity: GeckoAddonIdentity,
  waitMs = POPUP_VIEW_WAIT_MS,
): Promise<{ count: number } | { unread: string }> {
  try {
    const outcome = await rdpEvaluateInParentProcess(port, {
      expression: popupViewCountExpression(identity, waitMs),
      timeoutMs: 5_000,
    });

    if (!outcome.ok) return { unread: `the browser refused it (${outcome.name}: ${outcome.message})` };

    const value = (outcome.value ?? {}) as { outcome?: unknown; count?: unknown };

    if (value.outcome === "counted" && typeof value.count === "number") return { count: value.count };

    return { unread: POPUP_COUNT_REASONS[String(value.outcome)] ?? `the browser answered ${JSON.stringify(outcome.value)}` };
  } catch (err) {
    return { unread: `the debugger port ${port} did not answer (${err instanceof Error ? err.message : String(err)})` };
  }
}

export type GeckoToolbarPopup = { browsingContextId: number; url: string | null };

function toolbarPopupViewExpression(identity: GeckoAddonIdentity): string {
  return `(() => {
  const policy = ${addonPolicyExpression(identity)};
  const extension = policy && policy.extension;
  const views = extension && extension.views;
  if (!views || typeof views[Symbol.iterator] !== "function") return { outcome: "none" };
  for (const view of views) {
    if (!view || view.viewType !== "popup" || view.unloaded || view.isTopContext === false) continue;
    const browser = view.xulBrowser;
    const context = browser && browser.browsingContext;
    if (!context) continue;
    return { outcome: "found", browsingContextId: context.id, url: browser.currentURI ? browser.currentURI.spec : null };
  }
  return { outcome: "none" };
})()`;
}

/* @invariant AN OPEN FIREFOX TOOLBAR POPUP IS FOUND BEFORE A TAB COPY IS
 * MADE (ledger 1986). The debugger tab list never shows a toolbar popup, so
 * extension_screenshot {context: "popup"} took the open popup for closed and
 * opened a tab copy of it. Firefox's parent process holds the popup view
 * with the browser element it renders in, whose browsing context the
 * screenshot actor captures as it does the sidebar panel's. A lookup that
 * cannot be read finds nothing and the tab route answers as before.
 */
export async function geckoToolbarPopupView(
  projectPath: string,
  browser: string,
  port: number,
  timeout?: number,
): Promise<GeckoToolbarPopup | null> {
  const identity = await geckoAddonIdentity(projectPath, browser, timeout);
  if (!identity) return null;

  try {
    const outcome = await rdpEvaluateInParentProcess(port, { expression: toolbarPopupViewExpression(identity), timeoutMs: 5_000 });
    const value = (outcome.ok ? outcome.value : null) as { outcome?: unknown; browsingContextId?: unknown; url?: unknown } | null;

    return value?.outcome === "found" && typeof value.browsingContextId === "number"
      ? { browsingContextId: value.browsingContextId, url: typeof value.url === "string" ? value.url : null }
      : null;
  } catch {
    return null;
  }
}

export async function clickGeckoToolbarButton(
  tool: string,
  projectPath: string,
  browser: string,
  button: ToolbarButton,
  engineFrame: Record<string, any>,
  declared: string[],
  timeout?: number,
  knownFailure: string | null = null,
): Promise<string> {
  const said = String(engineFrame.error?.message ?? "no answer").replace(/\s+/g, " ").trim();
  const label = buttonLabel(button);
  const why = knownFailure ?? (await replayToolbarClick(projectPath, browser, button, timeout));

  if (why === null) {
    const shortcut = button.key === "page_action" ? "_execute_page_action" : `_execute_${button.key}`;

    return envelope({
      ok: true,
      command: tool,
      status: "triggered",
      value: { triggered: "onClicked", manifestKey: button.key, via: "browser-toolbar-action" },
      warnings: [
        `Firefox gives extensions no API to replay a click on the ${label}, and the engine's own replay refused (${said}), so the server ran the browser's toolbar action for this add-on (the path the ${shortcut} shortcut takes) in Firefox's parent process over the debugger protocol. Firefox handles it as a click on the button in the front window, with that window's selected tab. Whether a listener ran, and what it did, is not read here.`,
      ],
      hint: "Read what the listener did with extension_logs_read, or the state it changes (extension_storage_read, or extension_dom_snapshot with listTabs: true).",
    });
  }

  return envelope({
    ok: false,
    command: tool,
    status: "action-not-replayed",
    error: {
      code: "E_ACTION_NOT_REPLAYED",
      name: "ActionNotReplayed",
      message: `This extension declares a ${label} with no popup, so clicking it runs its onClicked listener. Firefox gives extensions no API to replay that click, the engine's own replay refused (${said}), and the server's route through the browser's toolbar action did not run: ${why}.`,
    },
    value: { manifestKey: button.key },
    hint: evalReachable(projectPath, browser) ? `${declared.includes("side-panel") ? 'extension_open with surface: "side-panel" reaches the sidebar panel, and ' : ""}extension_eval with context: "background" runs the code the listener calls.` : `${declared.includes("side-panel") ? 'extension_open with surface: "side-panel" reaches the sidebar panel. ' : ""}Running the code the listener calls needs a session started with allowEval: true.`,
  });
}
