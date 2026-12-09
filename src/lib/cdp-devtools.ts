// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { setTimeout as sleep } from "node:timers/promises";

import { CDPClient } from "./cdp";
import { devtoolsTargets } from "./cdp-targets";
import { scriptLiteral } from "./script-literal";
import { ruleDuration } from "./time-rule";

export type DevToolsPanelOutcome =
  | {
      opened: true;
      devtoolsTargetId: string;
      panelId: string;
      panelTitle: string;
      panelTarget: { targetId: string; url: string } | null;
      panelTargetInferred?: boolean;
      panelFrameCandidates?: number;
      panels: string[];
      reloadedInspected: boolean;
      frontendWasOpen?: boolean;
    }
  | {
      opened: false;
      stage: "open" | "frontend" | "panel" | "show";
      reason: string;
      devtoolsTargetId?: string;
      panels?: string[];
      registryUnreadable?: string;
      devtoolsPageLoaded?: boolean;
      frontendWasOpen?: boolean;
    };

type RawTarget = { id: string; type: string; url: string; title: string; parentId?: string };

type EvaluateResponse = {
  result?: { value?: unknown };
  exceptionDetails?: { text?: string; exception?: { description?: string } };
};

const PANEL_IDS_VIA_FRONTEND_MODULE_EXPRESSION =
  "import('./ui/legacy/legacy.js').then((m) => m.InspectorView.InspectorView.instance().tabbedPane.tabIds())";

function showPanelExpression(panelId: string): string {
  return `import('./ui/legacy/legacy.js').then((m) => m.InspectorView.InspectorView.instance().showPanel(${scriptLiteral(panelId)})).then(() => "shown")`;
}

/* @invariant DEVTOOLS RUNS AN EXTENSION'S devtools_page ONLY ON A PAGE IT
 * MAY INSPECT (ledger 1829). Chrome's DevTools front end
 * (front_end/panels/common/ExtensionServer.ts, canInspectURL and
 * isAllowedOnTarget) disables extensions on a privileged scheme other than
 * chrome-extension: and file: (core/common/ParsedURL.ts PRIVILEGED_SCHEMES),
 * on the Chrome Web Store, and on another extension's page. Edge shows its
 * chrome: pages as edge:. open waited out its budget on a chrome:// tab for
 * a panel that could never register; it now refuses before opening.
 */
const NO_EXTENSION_DEVTOOLS_SCHEMES = new Set(["chrome:", "edge:", "chrome-distiller:", "chrome-error:", "chrome-search:", "chrome-untrusted:", "devtools:", "isolated-app:", "externalfile:", "content:", "chrome-native:"]);

const WEB_STORE = /^https?:\/\/(chrome\.google\.com\.?\/webstore|chromewebstore\.google\.com\.?(\/|$))/i;

export function devtoolsPageRunsOn(url: string, extensionId: string): boolean {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (NO_EXTENSION_DEVTOOLS_SCHEMES.has(parsed.protocol) || WEB_STORE.test(url)) return false;

  return parsed.protocol !== "chrome-extension:" || parsed.host === extensionId;
}

export function devtoolsRefusedPage(url: string, extensionId: string): string {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return "a page whose url does not parse";
  }

  if (WEB_STORE.test(url)) return "the Chrome Web Store";
  if (parsed.protocol === "chrome-extension:" && parsed.host !== extensionId) return "another extension's page";

  return `${/^[aeiou]/i.test(parsed.protocol) ? "an" : "a"} ${parsed.protocol}// page`;
}

export function panelIdPrefix(extensionId: string): string {
  return `chrome-extension://${extensionId}`;
}

export function panelTitleFromId(panelId: string, extensionId: string): string {
  return panelId.slice(panelIdPrefix(extensionId).length);
}

function isDevToolsFrontend(target: RawTarget): boolean {
  return target.type === "page" && String(target.url ?? "").startsWith("devtools://");
}

export async function openDevToolsPanel(
  port: number,
  options: {
    inspectedTargetId: string;
    extensionId: string;
    devtoolsPageUrl: string;
    panelTitle?: string;
    budgetMs?: number;
    reloadInspected?: boolean;
  },
): Promise<DevToolsPanelOutcome> {
  let reloadedInspected = false;
  const budgetMs = options.budgetMs ?? 15_000;
  const cdp = new CDPClient();
  const listTargets = async (): Promise<RawTarget[]> =>
    (await CDPClient.discoverTargets(port)) as RawTarget[];
  let reached: "open" | "frontend" | "panel" | "show" = "open";

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));
    const before = new Set(
      (await listTargets().catch(() => [])).filter(isDevToolsFrontend).map((t) => t.id),
    );

    let devtoolsTargetId: string | null = null;

    try {
      const opened = (await cdp.sendCommand("Target.openDevTools", {
        targetId: options.inspectedTargetId,
      })) as { targetId?: string } | undefined;
      if (typeof opened?.targetId === "string") devtoolsTargetId = opened.targetId;
    } catch (error) {
      return {
        opened: false,
        stage: "open",
        reason: error instanceof Error ? error.message : String(error),
      };
    }

    const deadline = Date.now() + budgetMs;

    while (!devtoolsTargetId && Date.now() < deadline) {
      await sleep(200);
      const fresh = (await listTargets().catch(() => [])).find(
        (t) => isDevToolsFrontend(t) && !before.has(t.id),
      );
      if (fresh) devtoolsTargetId = fresh.id;
    }

    if (!devtoolsTargetId) {
      return {
        opened: false,
        stage: "frontend",
        reason: "Target.openDevTools answered but no devtools:// frontend target appeared",
      };
    }

    reached = "frontend";
    const wasOpen = before.has(devtoolsTargetId) ? { frontendWasOpen: true } : {};
    const sessionId = await cdp.attachToTarget(devtoolsTargetId);

    if (options.reloadInspected) {
      const frameDeadline = Date.now() + Math.min(5000, budgetMs / 2);

      while (Date.now() < frameDeadline) {
        if (devtoolsTargets(await listTargets().catch(() => []), options.extensionId, options.devtoolsPageUrl).devtoolsPage) break;

        await sleep(200);
      }

      await sleep(Math.min(2500, budgetMs / 4));

      try {
        const inspectedSession = await cdp.attachToTarget(options.inspectedTargetId);
        await cdp.sendCommand("Page.reload", {}, inspectedSession);
        reloadedInspected = true;
      } catch {
        reloadedInspected = false;
      }
    }

    let lastEvaluateError: string | null = null;
    const evaluate = async (expression: string): Promise<EvaluateResponse | null> =>
      ((await cdp
        .sendCommand(
          "Runtime.evaluate",
          { expression, returnByValue: true, awaitPromise: true },
          sessionId,
        )
        .catch((err: unknown) => {
          lastEvaluateError = err instanceof Error ? err.message : String(err);

          return null;
        })) as EvaluateResponse | null);
    let registryAnswered = false;
    let registryError: string | null = null;
    let devtoolsPageLoaded = false;

    const wantedId =
      typeof options.panelTitle === "string" && options.panelTitle
        ? `${panelIdPrefix(options.extensionId)}${options.panelTitle}`
        : null;
    const prefix = panelIdPrefix(options.extensionId);
    let panels: string[] = [];
    let panelId: string | null = null;
    let nudged = false;
    const nudgeAt = Date.now() + Math.min(4000, budgetMs / 2);

    while (!panelId && Date.now() < deadline) {
      const response = await evaluate(PANEL_IDS_VIA_FRONTEND_MODULE_EXPRESSION);
      const ids = response?.result?.value;

      if (response?.exceptionDetails) {
        registryError = response.exceptionDetails.exception?.description ?? response.exceptionDetails.text ?? "the registry read threw";
      } else if (!response) {
        registryError = lastEvaluateError ?? "the registry read did not answer";
      }

      if (!devtoolsPageLoaded) {
        devtoolsPageLoaded = devtoolsTargets(await listTargets().catch(() => []), options.extensionId, options.devtoolsPageUrl).devtoolsPage !== null;
      }

      if (Array.isArray(ids)) {
        registryAnswered = true;
        panels = ids.map(String);
        panelId =
          panels.find((id) => (wantedId ? id === wantedId : id.startsWith(prefix))) ?? null;
      }

      if (panelId) break;

      if (!nudged && Date.now() >= nudgeAt) {
        nudged = true;
        const frame = devtoolsTargets(await listTargets().catch(() => []), options.extensionId, options.devtoolsPageUrl).devtoolsPage;

        if (frame) {
          try {
            const frameSession = await cdp.attachToTarget(frame.targetId);
            await cdp.sendCommand(
              "Runtime.evaluate",
              { expression: "1", returnByValue: true },
              frameSession,
            );
          } catch {
          }
        }
      }

      await sleep(250);
    }

    if (!panelId) {
      return {
        opened: false,
        stage: "panel",
        devtoolsTargetId,
        ...wasOpen,
        panels,
        devtoolsPageLoaded,
        ...(!registryAnswered && registryError ? { registryUnreadable: registryError } : {}),
        reason: !registryAnswered
          ? `the DevTools panel registry could not be read (${registryError ?? "no answer"}), so whether a panel registered is unknown`
          : !devtoolsPageLoaded
            ? `the devtools page ${options.devtoolsPageUrl} never appeared as a frame within ${ruleDuration(budgetMs, { sentence: true })}, so nothing could register a panel`
            : wantedId
              ? `no panel with id ${wantedId} registered within ${ruleDuration(budgetMs, { sentence: true })}`
              : `no panel from ${prefix} registered within ${ruleDuration(budgetMs, { sentence: true })}`,
      };
    }

    reached = "panel";
    const panelFrames = async () => devtoolsTargets(await listTargets().catch(() => []), options.extensionId, options.devtoolsPageUrl).panels;
    const framesBefore = new Set((await panelFrames()).map((t) => t.targetId));
    const shown = await evaluate(showPanelExpression(panelId));

    if (!shown || shown.exceptionDetails) {
      return {
        opened: false,
        stage: "show",
        devtoolsTargetId,
        ...wasOpen,
        panels,
        reason: `showPanel(${panelId}) ${shown?.exceptionDetails ? `threw: ${shown.exceptionDetails.exception?.description ?? shown.exceptionDetails.text ?? "unknown"}` : "did not answer"}`,
      };
    }

    reached = "show";
    let panelTarget: { targetId: string; url: string } | null = null;
    let panelTargetInferred = false;
    let panelFrameCandidates = 0;
    const showDeadline = Date.now() + 3000;

    for (;;) {
      const frames = await panelFrames();
      panelFrameCandidates = frames.length;
      const fresh = frames.find((t) => !framesBefore.has(t.targetId));

      if (fresh) {
        panelTarget = { targetId: fresh.targetId, url: fresh.url };
        break;
      }

      if (Date.now() >= showDeadline) {
        if (frames.length === 1) {
          panelTarget = { targetId: frames[0]!.targetId, url: frames[0]!.url };
          panelTargetInferred = true;
        }

        break;
      }

      await sleep(200);
    }

    return {
      opened: true,
      devtoolsTargetId,
      ...wasOpen,
      panelId,
      panelTitle: panelTitleFromId(panelId, options.extensionId),
      panelTarget,
      ...(panelTargetInferred ? { panelTargetInferred } : {}),
      panelFrameCandidates,
      panels,
      reloadedInspected,
    };
  } catch (error) {
    return {
      opened: false,
      stage: reached,
      reason: `${error instanceof Error ? error.message : String(error)} (after the ${reached} step)`,
    };
  } finally {
    try {
      cdp.disconnect();
    } catch {
    }
  }
}
