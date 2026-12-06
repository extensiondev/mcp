// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { isGeckoFamily } from "./browser-family";
import { evaluateOnExtensionPage } from "./cdp-extension-page";
import { resolveCdpPort, resolveRdpPort } from "./cdp-port";
import { sessionGuestIdentity } from "./extension-identity";
import { ADDON_UNNAMED, geckoAddonIdentity } from "./gecko-sidebar";
import { rdpEvaluateInAddon } from "./rdp";
import { tabsWorkers } from "./tab-switch-worker";

/* @invariant A REMOVE OR CLEAR RUNS ONLY CODE THIS SERVER WROTE, IN THE
 * GUEST'S OWN BACKGROUND. Before Extension.js 4.4.4 the engine's control channel
 * carries storage.get and storage.set only, so a key could not be removed without allowEval and
 * hand-written code (ledger 1557). The server sends one fixed call,
 * storage.<area>.remove(keys), through the debug port the session already
 * holds: Chromium's worker target of the guest's own id (never a companion
 * the session also loads), Firefox's add-on descriptor. A clear is a remove
 * of the keys a whole-area read named, so the engine's own __extjs keys in
 * the same area survive it.
 */
export function storageRemoveExpression(area: string, keys: string[]): string {
  const a = JSON.stringify(area);
  const k = JSON.stringify(keys);

  return `(async () => { const b = globalThis.browser && globalThis.browser.storage; const ns = b || (globalThis.chrome && globalThis.chrome.storage); const s = ns && ns[${a}]; if (!s || typeof s.remove !== "function") return { reason: "storage." + ${a} + " is not available in the background" }; if (b) await s.remove(${k}); else await new Promise((ok, no) => { const r = s.remove(${k}, () => { const e = chrome.runtime && chrome.runtime.lastError; if (e) no(new Error(e.message)); else ok(); }); if (r && typeof r.then === "function") r.then(ok, no); }); return { removed: ${k} }; })()`;
}

export type StorageErase = { ok: true } | { ok: false; reason: string };

function settled(value: unknown): StorageErase {
  const answer = (value ?? {}) as { removed?: unknown; reason?: unknown };

  return Array.isArray(answer.removed) ? { ok: true } : { ok: false, reason: String(answer.reason ?? `the background answered ${JSON.stringify(value)}`) };
}

export async function removeStorageKeys(
  projectPath: string,
  browser: string,
  area: string,
  keys: string[],
  timeout?: number,
): Promise<StorageErase> {
  const expression = storageRemoveExpression(area, keys);
  const timeoutMs = Math.max(timeout ?? 10_000, 5_000);

  if (isGeckoFamily(browser)) {
    const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 2_000, graceMs: 500 });
    if (!resolved?.port) return { ok: false, reason: "the session records no debugger port to reach the add-on through" };

    const identity = await geckoAddonIdentity(projectPath, browser, timeout);
    if (!identity) return { ok: false, reason: ADDON_UNNAMED };

    try {
      const out = await rdpEvaluateInAddon(resolved.port, {
        select: (addons) =>
          addons.find((addon) =>
            identity.addonId ? addon.id === identity.addonId : String(addon.manifestURL ?? addon.url ?? "").startsWith(`moz-extension://${identity.host}/`),
          ),
        expression,
        timeoutMs,
      });

      return out.ok ? settled(out.value) : { ok: false, reason: `${out.name}: ${out.message}` };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  const resolved = await resolveCdpPort(projectPath, browser, { waitMs: 2_000 }).catch(() => null);
  if (!resolved?.port) return { ok: false, reason: "the session records no debug port to reach the browser through" };

  const found = await tabsWorkers(resolved.port, projectPath, browser);
  if ("reason" in found) return { ok: false, reason: found.reason };

  const own = sessionGuestIdentity(projectPath, browser).expectedIds;
  const worker = found.workers.find((candidate) => own.some((id) => candidate.url.toLowerCase().startsWith(`chrome-extension://${id}/`)));
  if (!worker) return { ok: false, reason: "no background of this extension is running in the browser" };

  const out = await evaluateOnExtensionPage(resolved.port, worker.targetId, expression, timeoutMs);

  return out.ok ? settled(out.value) : { ok: false, reason: out.message };
}
