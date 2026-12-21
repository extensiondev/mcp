// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { listBridgeTabs } from "./bridge-tab-list";
import { evaluateOnExtensionPage } from "./cdp-extension-page";
import { listPageTargets, type PageTarget } from "./cdp-targets";
import { cutAt } from "./linear-text";

export const CHROMIUM_NO_SCRIPTING = /manifest has no "scripting" permission|chrome\.scripting is missing/;

export function chromiumNoScriptingReason(browser: string): string {
  return `this ${browser} session runs the build with its own permissions, and its MV3 manifest grants no "scripting" permission, so nothing can be injected into the tab`;
}

export async function pickChromiumWebPage(
  port: number,
  args: { projectPath: string; url?: string; tab?: number; timeout?: number },
  browser: string,
  tool: string,
): Promise<PageTarget | { why: string }> {
  let pages: PageTarget[];

  try {
    pages = (await listPageTargets(port)).filter((target) => /^https?:/i.test(target.url));
  } catch {
    return { why: "the debug port did not list the tabs" };
  }

  let wanted = args.url;

  if (!wanted && typeof args.tab === "number") {
    const listed = await listBridgeTabs(args.projectPath, browser, args.timeout, tool).catch(() => null);
    wanted = listed && !("error" in listed) ? listed.tabs.find((tab) => tab.tabId === args.tab)?.url : undefined;
    if (!wanted) return { why: `tab ${args.tab}'s url could not be read` };
  }

  let picked: PageTarget[];

  if (wanted) {
    const url = wanted;
    const exact = pages.filter((target) => cutAt(target.url, "#") === cutAt(url, "#"));
    picked = exact.length ? exact : pages.filter((target) => target.url.toLowerCase().includes(url.toLowerCase()));
  } else {
    const visible = await Promise.all(
      pages.map(async (target) => {
        const seen = await evaluateOnExtensionPage(port, target.targetId, "document.visibilityState", args.timeout);

        return seen.ok && seen.value === "visible" ? target : null;
      }),
    );
    picked = visible.filter((target): target is PageTarget => target !== null);
  }

  if (picked.length === 1) return picked[0];

  return { why: picked.length ? `${picked.length} tabs match, so the read would have to guess` : wanted ? `no tab shows ${wanted}` : "no single visible web tab was found" };
}
