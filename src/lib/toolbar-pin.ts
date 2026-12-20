// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { setTimeout as sleep } from "node:timers/promises";

import { isChromiumFamily, isGeckoFamily } from "./browser-family";
import { CDPClient } from "./cdp";
import { rdpPortMissingReason, resolveRdpPort } from "./cdp-port";
import { declaredToolbarButton } from "./gecko-toolbar-click";
import { ADDON_UNNAMED, addonPolicyExpression, geckoAddonIdentity, type GeckoAddonIdentity } from "./gecko-sidebar";
import { rdpEvaluateInParentProcess } from "./rdp";

export type ToolbarPin = { pinned: true; via: string; already?: true } | { pinned: false; reason: string };

const EXTENSIONS_PAGE = "chrome://extensions/";
const PAGE_TRIES = 20;
const PAGE_RETRY_MS = 250;

const CHROMIUM_VIA = "chrome.developerPrivate.updateExtensionConfiguration({pinnedToToolbar: true}) on a background tab of the browser's extensions page";
const GECKO_VIA = "CustomizableUI.addWidgetToArea(<widget>, AREA_NAVBAR) in Firefox's parent process";

const OUTCOME_REASONS: Record<string, string> = {
  "no-extension": "the browser has no running add-on by that id",
  "no-widget": "the browser made no toolbar button for this add-on within 2s",
  "no-customizable-ui": "this Firefox has no CustomizableUI module at either path the pin knows",
  "not-moved": "the browser left the button where it was",
  "no-pin": "the browser lists no pinned state for this extension, so it has no toolbar action",
  unchanged: "the browser still lists the button as unpinned after the change",
};

export function chromiumPinExpression(extensionId: string): string {
  return `(async () => {
  const dev = globalThis.chrome && chrome.developerPrivate;
  if (!dev) return { outcome: "no-api" };
  const id = ${JSON.stringify(extensionId)};
  const info = await dev.getExtensionInfo(id);
  if (typeof info.pinnedToToolbar !== "boolean") return { outcome: "no-pin" };
  if (info.pinnedToToolbar) return { outcome: "already" };
  await dev.updateExtensionConfiguration({ extensionId: id, pinnedToToolbar: true });
  const after = await dev.getExtensionInfo(id);
  return { outcome: after.pinnedToToolbar === true ? "pinned" : "unchanged" };
})()`;
}

export function geckoPinExpression(identity: GeckoAddonIdentity): string {
  return `(async () => {
  const policy = ${addonPolicyExpression(identity)};
  const extension = policy && policy.extension;
  if (!extension) return { outcome: "no-extension" };
  const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  let CustomizableUI;
  for (const url of ["moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs", "resource:///modules/CustomizableUI.sys.mjs"]) {
    try {
      ({ CustomizableUI } = ChromeUtils.importESModule(url));
      break;
    } catch {}
  }
  if (!CustomizableUI) return { outcome: "no-customizable-ui" };
  const widget = extension.id.toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";
  let placement = CustomizableUI.getPlacementOfWidget(widget);
  for (let waited = 0; !placement && waited < 2000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    placement = CustomizableUI.getPlacementOfWidget(widget);
  }
  if (!placement) return { outcome: "no-widget" };
  if (placement.area === CustomizableUI.AREA_NAVBAR) return { outcome: "already" };
  CustomizableUI.addWidgetToArea(widget, CustomizableUI.AREA_NAVBAR);
  const moved = CustomizableUI.getPlacementOfWidget(widget);
  return { outcome: moved && moved.area === CustomizableUI.AREA_NAVBAR ? "pinned" : "not-moved" };
})()`;
}

function outcomeOf(value: unknown, via: string): ToolbarPin {
  const said = String((value as { outcome?: unknown } | null)?.outcome);

  if (said === "pinned") return { pinned: true, via };
  if (said === "already") return { pinned: true, via, already: true };

  return { pinned: false, reason: OUTCOME_REASONS[said] ?? `the browser answered ${JSON.stringify(value)}` };
}

async function pinChromium(port: number, extensionId: string): Promise<ToolbarPin> {
  const cdp = new CDPClient();
  let targetId = "";

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));
    const created = (await cdp.sendCommand("Target.createTarget", { url: EXTENSIONS_PAGE, background: true })) as { targetId?: unknown } | undefined;
    targetId = typeof created?.targetId === "string" ? created.targetId : "";
    if (!targetId) return { pinned: false, reason: "the browser opened no extensions page" };

    const sessionId = await cdp.attachToTarget(targetId);

    for (let tries = 0; tries < PAGE_TRIES; tries += 1) {
      const reply = (await cdp.sendCommand("Runtime.evaluate", { expression: chromiumPinExpression(extensionId), awaitPromise: true, returnByValue: true }, sessionId)) as
        | { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } }
        | undefined;

      if (reply?.exceptionDetails) {
        return { pinned: false, reason: `the extensions page threw (${(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? "no message").split("\n")[0]})` };
      }

      const value = reply?.result?.value;
      if ((value as { outcome?: unknown } | null)?.outcome !== "no-api") return outcomeOf(value, CHROMIUM_VIA);

      await sleep(PAGE_RETRY_MS);
    }

    return { pinned: false, reason: `the extensions page exposed no developer API within ${(PAGE_TRIES * PAGE_RETRY_MS) / 1000}s` };
  } catch (err) {
    return { pinned: false, reason: `the debug port ${port} refused it (${err instanceof Error ? err.message : String(err)})` };
  } finally {
    if (targetId) await cdp.sendCommand("Target.closeTarget", { targetId }).catch(() => undefined);

    cdp.disconnect();
  }
}

async function pinGecko(projectPath: string, browser: string): Promise<ToolbarPin> {
  const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 2_000, graceMs: 500 });
  if (!resolved?.port) return { pinned: false, reason: rdpPortMissingReason(resolved) };

  const identity = await geckoAddonIdentity(projectPath, browser);
  if (!identity) return { pinned: false, reason: ADDON_UNNAMED };

  try {
    const outcome = await rdpEvaluateInParentProcess(resolved.port, { expression: geckoPinExpression(identity), timeoutMs: 8_000 });
    if (!outcome.ok) return { pinned: false, reason: `the browser refused it (${outcome.name}: ${outcome.message})` };

    return outcomeOf(outcome.value, GECKO_VIA);
  } catch (err) {
    return { pinned: false, reason: `the debugger port ${resolved.port} did not answer (${err instanceof Error ? err.message : String(err)})` };
  }
}

/* @invariant A HEADED SESSION PINS THE EXTENSION'S OWN TOOLBAR BUTTON
 * (ledger 2094). Chromium and Firefox put a new extension's button under
 * their extensions menu, so a session's window did not look like the
 * browser of a person who uses the extension, and an action without a popup
 * had no call that showed its button. The engine seeds no pin, so the
 * server pins the button in the running browser, only on a profile it made:
 * Chromium through its extensions page's own pin toggle, Firefox by moving
 * the button's widget to the navigation bar. Each answer says whether the
 * browser lists the button pinned afterward, never that it asked.
 */
const PIN_WAIT_MS = 10_000;
const PIN_RETRY_MS = 500;
const NOT_LOADED_YET = /no running add-on|made no toolbar button|No extension with ID/;

export async function pinToolbarButton(facts: { projectPath: string; browser: string; extensionId: string | null; cdpPort: number | null; waitMs?: number }): Promise<ToolbarPin | null> {
  const button = declaredToolbarButton(facts.projectPath, facts.browser);
  if (!button || button.key === "page_action") return null;

  const gecko = isGeckoFamily(facts.browser);
  if (!gecko && !isChromiumFamily(facts.browser)) return null;
  if (!gecko && !facts.extensionId) return { pinned: false, reason: "the session did not record the extension's id" };
  if (!gecko && facts.cdpPort === null) return { pinned: false, reason: "the session records no debug port to reach the browser through" };

  const attempt = () => (gecko ? pinGecko(facts.projectPath, facts.browser) : pinChromium(facts.cdpPort as number, facts.extensionId as string));
  const deadline = Date.now() + (facts.waitMs ?? PIN_WAIT_MS);
  let pin = await attempt();

  while (!pin.pinned && NOT_LOADED_YET.test(pin.reason) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, PIN_RETRY_MS));
    pin = await attempt();
  }

  return pin;
}

export function toolbarPinWarning(pin: ToolbarPin | null): string | null {
  if (!pin || pin.pinned) return null;

  return `The extension's toolbar button was not pinned, so it sits under the browser's extensions menu: ${pin.reason}.`;
}

export const NAMED_PROFILE_PIN_REASON = "the session runs on a profile the caller named, which may be the person's own, so this server does not change its toolbar";

export function namedProfileWarning(profilePath: unknown): string {
  const where = typeof profilePath === "string" && profilePath.trim() ? ` (${profilePath})` : "";

  return `The toolbar pin and the simulated toolbar click are off for this session: it runs on a profile the caller named${where}, which may be the person's own, so this server neither changes its toolbar nor clicks as the person there. The button stays under the browser's extensions menu and extension_open {toolbarClick: true} is refused; relaunch with replace: true and no profile for both.`;
}
