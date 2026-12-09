// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CDPClient, normalizeDomSnapshot } from "../lib/cdp";
import { envelope } from "../lib/envelope";
import { evalReachable } from "../lib/eval-reach";
import { noSessionEnvelope } from "../lib/production-receipt";
import { isEngineCompanionUrl } from "../lib/guest-load-oracle";
import { isChromiumFamily, isGeckoFamily } from "../lib/browser-family";
import { resolveCdpPort, CDP_PORT_MISSING_HINT } from "../lib/cdp-port";
import {
  restoredTabWarning,
  sessionProfileReused,
} from "../lib/profile-carryover";
import {
  ambiguousSessionRefusal,
  resolveSessionBrowser,
} from "../lib/session-browser";
import { HTML_DEFAULT_MAX_BYTES, withHtmlCap, withinOneCap, withSnapshotCap } from "../lib/html-cap";
import { cutAt } from "../lib/linear-text";
import {
  extensionPageAt,
  OPENABLE_SURFACES,
  OPENABLE_URL,
  readOpeningIfClosed,
  readOpeningUrl,
  readsCopy,
  unshownUrlRefusal,
  type ExtensionPage,
  type OpenRequest,
  type UrlOpening,
} from "../lib/open-if-closed";
import { resolveExtensionId } from "./open";
import { inspectViaBridge } from "./inspect-gecko";
import { filterDocumentTargets } from "../lib/cdp-targets";
import { devtoolsFrontEndRefusal, identicalPickWarning, pickTarget, targetNotFound } from "../lib/target-pick";
import { schema } from "./inspect-schema";

export { schema };

type InspectArgs = {
  projectPath: string;
  url?: string;
  targetId?: string;
  probe?: string[];
  include?: string[];
  browser?: string;
  maxBytes?: number;
  deepDom?: boolean;
};

const READ_LESS = 'pass probe with the CSS selectors you look for, which counts and samples their elements, or include: ["extension_roots"] for the extension\'s own roots';

export async function handler(args: InspectArgs): Promise<string> {
  const maxBytes = args.maxBytes ?? HTML_DEFAULT_MAX_BYTES;
  const { browser } = resolveSessionBrowser(args.projectPath, args.browser, "chrome");
  const asked = args.targetId ? undefined : args.url;
  const found = asked && isChromiumFamily(browser) ? extensionPageAt(args.projectPath, browser, asked) : null;
  const surface = found?.surface && OPENABLE_SURFACES.includes(found.surface) ? found.surface : null;
  const id = found && !surface ? await resolveExtensionId(args.projectPath, browser) : null;
  const url = found ? (id ? `chrome-extension://${id}/${found.document}` : found.document) : asked;
  const page = id ? null : found;
  const read = () => inspect({ ...args, url }, page);
  const surfaceRequest: OpenRequest | null = surface ? { command: schema.name, projectPath: args.projectPath, browser, surface, ...(readsCopy(surface, browser) ? { asTab: true } : {}) } : null;
  const urlRequest: UrlOpening | null = url && !page && OPENABLE_URL.test(url) && (isChromiumFamily(browser) || isGeckoFamily(browser)) ? { projectPath: args.projectPath, browser, url, before: "inspecting it" } : null;
  const loading = (frame: Record<string, any>) => frame.value?.meta?.readyState === "loading";
  const answer = await readOpeningIfClosed(() => readOpeningUrl(urlRequest, read, (frame) => frame.error?.code === "E_NO_MATCHING_TARGET", loading), surfaceRequest, loading);

  return withSnapshotCap(withHtmlCap(answer, maxBytes, READ_LESS), maxBytes);
}

async function inspect(args: InspectArgs, page: ExtensionPage | null): Promise<string> {
  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const { browser } = resolveSessionBrowser(
    args.projectPath,
    args.browser,
    "chrome",
  );
  const include = new Set(args.include ?? ["summary", "meta", "console"]);
  const maxBytes = args.maxBytes ?? HTML_DEFAULT_MAX_BYTES;

  if (!isChromiumFamily(browser)) {
    return inspectViaBridge(args.targetId ? { ...args, url: undefined } : args, browser, include, maxBytes);
  }

  const url = args.targetId ? undefined : args.url;

  const resolved = await resolveCdpPort(args.projectPath, browser);

  if (!resolved) {
    return noSessionEnvelope({
      command: schema.name,
      projectPath: args.projectPath,
      browser,
      need: "so there is no page to inspect",
      dev: {
        message: "No active dev session found. Cannot connect to Chrome DevTools Protocol.",
        hint: `Start a dev session first with extension_dev, then use extension_wait to confirm it is ready. ${CDP_PORT_MISSING_HINT}`,
      },
    });
  }

  const cdpPort = resolved.port;

  const cdp = new CDPClient();

  try {
    const allTargets = await CDPClient.discoverTargets(cdpPort);
    const OVERRIDE_PAGES = [
      "chrome://newtab/",
      "chrome://new-tab-page/",
      "chrome://bookmarks/",
      "chrome://history/",
    ];
    const isOverridePage = (pageUrl: string): boolean =>
      OVERRIDE_PAGES.some((p) => pageUrl.startsWith(p));
    const pageTargets = allTargets.filter(
      (t) =>
        t.type === "page" &&
        !t.url.startsWith("devtools://") &&
        (!t.url.startsWith("chrome://") || isOverridePage(t.url)),
    );

    if (pageTargets.length === 0) {
      const chromeOnly = allTargets.some(
        (t) => t.type === "page" && t.url.startsWith("chrome://"),
      );

      return envelope({
        ok: false,
        command: schema.name,
        status: "no-inspectable-target",
        error: {
          code: "E_NO_TARGET",
          message: chromeOnly
            ? "No inspectable page targets found. Only internal chrome:// pages are open; open the extension's surface (or pass a full url to open it in a tab) first."
            : "No inspectable page targets found. The extension may not have opened a page yet.",
        },
        value: {
          cdpPort,
          browser,
          allTargets: allTargets.map((t) => ({
            type: t.type,
            url: t.url?.slice(0, 100),
          })),
        },
      });
    }

    const isExtensionSurface = (u: string): boolean =>
      u.startsWith("chrome-extension://") || u.startsWith("moz-extension://");

    const defaultRank = (u: string): number => {
      if (isEngineCompanionUrl(u)) return 3;
      if (isOverridePage(u)) return 2;
      if (isExtensionSurface(u)) return 0;

      return 1;
    };

    /* @invariant EVERY TARGET THIS TOOL LISTS NAMES ITS ID targetId, THE
     * INPUT'S NAME (ledger 1912). The read answered `id` and the refusal
     * `targetId` for the same value in value.targets. */
    const ref = (t: { id: string; url: string }) => ({ targetId: String(t.id), url: t.url });
    let pickWarning: string | null = null;

    /* @invariant INSPECT TAKES BY targetId THE SAME DOCUMENT TARGETS THE OTHER
     * READERS TAKE (ledger 1825). Its frames were limited to an extension
     * origin, so a cross-site iframe listTargets listed and eval, element,
     * dom_snapshot and screenshot read answered target not found here. Every
     * part reads through the frame's own session, as those readers do. The
     * DevTools front end stays out (ledgers 1791, 1813). */
    const documentIds = new Set(filterDocumentTargets(allTargets).map((t) => t.targetId));
    const frameTargets = allTargets.filter((t) => t.type === "iframe" && documentIds.has(String(t.id)));
    const byId = args.targetId ? allTargets.find((t) => String(t.id) === args.targetId && documentIds.has(String(t.id))) : undefined;
    if (args.targetId && !byId) return devtoolsFrontEndRefusal(schema.name, args.targetId, allTargets) ?? targetNotFound(schema.name, args.targetId, [...pageTargets, ...frameTargets].map(ref), { projectPath: args.projectPath, browser });

    const holder = byId?.type === "iframe" ? allTargets.find((t) => String(t.id) === String((byId as { parentId?: unknown }).parentId ?? "")) : undefined;
    const frameNote = byId?.type === "iframe"
      ? `targetId ${byId.id} is a frame, not a tab: ${holder && String(holder.url).startsWith("devtools://") ? "a DevTools panel inside the DevTools window" : `${isExtensionSurface(String(byId.url ?? "")) ? "an extension page" : "a cross-site frame"} inside ${holder?.url ?? "another page"}`}. This read is of that frame's own document and console.`
      : null;

    const urlMatches = url
      ? pageTargets.filter((t) => (page ? isExtensionSurface(t.url) && `/${cutAt(t.url, "?#")}`.endsWith(`/${page.document}`) : t.url.includes(url)))
      : [];

    if (url && !byId && urlMatches.length === 0) return unshownUrlRefusal(schema.name, url, page, { cdpPort, browser, targets: pageTargets.map(ref) });

    const pick = pickTarget(urlMatches, ref);

    if (pick.kind === "one") {
      pickWarning = identicalPickWarning(ref(pick.target), pick.others.map(ref), "chromium");
    } else if (pick.kind === "different") {
      pickWarning = `${urlMatches.length} open pages match ${url}; this read targetId ${urlMatches[0].id} (${urlMatches[0].url}). The others: ${urlMatches
        .slice(1)
        .map((t) => `${t.id} (${t.url})`)
        .join(", ")}. Pass targetId to pick another.`;
    }

    const target = byId ?? (url
      ? urlMatches[0]
      : pageTargets
          .map((t, index) => ({ t, index, rank: defaultRank(t.url) }))
          .sort((a, b) => a.rank - b.rank || a.index - b.index)[0].t);

    const browserWsUrl = await CDPClient.discoverBrowserWsUrl(cdpPort);
    await cdp.connect(browserWsUrl);

    const sessionId = await cdp.attachToTarget(target.id);
    await cdp.enableDomains(sessionId);

    const failedSections: Array<{ section: string; reason: string }> = [];

    const section = async <T>(name: string, read: () => Promise<T>): Promise<T | null> => {
      try {
        return await read();
      } catch (err) {
        failedSections.push({ section: name, reason: err instanceof Error ? err.message : String(err) });

        return null;
      }
    };

    let documentUrl = "";
    let toolchainWarning: string | null = null;

    if (!url && !args.targetId && defaultRank(target.url) >= 2) {
      try {
        const href = await cdp.evaluate(sessionId, "location.href");
        documentUrl = typeof href === "string" ? href : "";
      } catch {
        documentUrl = "";
      }

      toolchainWarning =
        isEngineCompanionUrl(documentUrl) || isEngineCompanionUrl(target.url)
          ? `Inspected ${target.url}, which is rendered by the Extension.js toolchain's own companion extension, not by this project. Pass url, or open one of the extension's surfaces first (extension_open), then inspect again.`
          : `No url was given and only override pages were open, so this inspected ${target.url}. Unless this extension provides that override itself, this is the toolchain's welcome surface, not your extension: pass url or open a surface with extension_open.`;
    }

    const profileReused =
      !url && !args.targetId && sessionProfileReused(args.projectPath, browser);

    const result: Record<string, unknown> = {
      cdpPort,
      browser,
      ...(profileReused ? { profileReused: true } : {}),
      target: {
        ...ref(target),
        title: target.title,
        ...(documentUrl && documentUrl !== target.url ? { documentUrl } : {}),
      },
      targets: pageTargets.map((t) => ({ ...ref(t), title: t.title })),
    };

    let fullHtmlLength: number | null = null;

    if (include.has("html")) {
      let html = await section("html", () => cdp.getPageHTML(sessionId));

      if (html !== null && maxBytes > 0 && html.length > maxBytes) {
        fullHtmlLength = html.length;
        result.summary = { htmlLength: fullHtmlLength };
        html = html.slice(0, maxBytes);
        result.htmlTruncated = true;
      }

      result.html = html;
    }

    if (include.has("summary")) {
      const summary = await section("summary", () => cdp.evaluate(
        sessionId,
        `(() => {
          try {
            const roots = document.querySelectorAll('#extension-root,[data-extension-root]:not([data-extension-root="extension-js-devtools"])');
            return {
              htmlLength: document.documentElement.outerHTML.length,
              scriptCount: document.querySelectorAll('script').length,
              styleCount: document.querySelectorAll('style,link[rel="stylesheet"]').length,
              extensionRootCount: roots.length,
              bodyChildCount: document.body ? document.body.children.length : 0
            };
          } catch { return {}; }
        })()`,
      ));
      result.summary = summary !== null && fullHtmlLength !== null && typeof summary === "object" ? { ...summary, htmlLength: fullHtmlLength } : summary;
    }

    if (include.has("meta")) {
      result.meta = await section("meta", () => cdp.getPageMeta(sessionId));
      const documentTitle = (result.meta as { title?: unknown } | null)?.title;
      if (byId?.type === "iframe" && typeof documentTitle === "string" && documentTitle) (result.target as { title?: string }).title = documentTitle;
    }

    if (include.has("dom_snapshot")) {
      const snap = await section("dom_snapshot", () => cdp.getDomSnapshot(sessionId));

      if (snap === null) {
        result.domSnapshot = null;
      } else {
        const normalized = normalizeDomSnapshot(snap, 500);
        result.domSnapshot = Array.isArray(snap) ? snap : normalized.nodes;

        if (normalized.truncated) {
          result.domSnapshotTruncated = {
            listed: normalized.nodes.length,
            totalElements: normalized.totalElements,
            maxNodes: normalized.maxNodes,
            maxDepth: normalized.maxDepth,
          };
        }
      }
    }

    if (include.has("console")) {
      result.console = cdp.getConsoleSummary();
    }

    if (include.has("extension_roots")) {
      result.extensionRoots = await section("extension_roots", () => cdp.getExtensionRootMeta(sessionId));
    }

    if (args.probe?.length) {
      result.probes = await section("probes", () => cdp.probeSelectors(sessionId, args.probe as string[]));
      const jsLooking = args.probe.filter((p) =>
        /^typeof\s|^(chrome|browser|window|document)\.|\(\)|=>|===/.test(p),
      );

      if (jsLooking.length) {
        result.probeWarning =
          `Probes are CSS selectors run through querySelectorAll against the live page, NOT JavaScript expressions. ` +
          `${jsLooking.map((s) => `"${s}"`).join(", ")} parsed as selectors and will match nothing. ${evalReachable(args.projectPath, browser) ? "To evaluate JS, use extension_eval." : "Evaluating JS needs a session started with allowEval: true."}`;
      }
    }

    if (args.deepDom) {
      const rootsCap = maxBytes > 0 ? maxBytes : 65536;
      const closed = await section("closed_shadow_roots", () => cdp.getClosedShadowRoots(sessionId, rootsCap));
      result.closedShadowRoots = closed === null ? null : withinOneCap(closed, rootsCap);
      result.deepDom = true;
    }

    const probeWarning = result.probeWarning;
    delete result.probeWarning;
    if (failedSections.length) result.failedSections = failedSections;

    return envelope({
      ok: true,
      command: schema.name,
      status: failedSections.length ? "inspected-partially" : "inspected",
      value: result,
      warnings: [
        typeof probeWarning === "string" ? probeWarning : null,
        pickWarning,
        frameNote,
        ...failedSections.map(
          (f) => `${f.section} could not be read: ${f.reason}. Its value is null, not empty.`,
        ),
        toolchainWarning,
        profileReused ? restoredTabWarning(documentUrl || target.url) : null,
      ],
    });
  } catch (err) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "cdp-failed",
      error: {
        code: "E_CDP",
        message: `CDP inspection failed: ${err instanceof Error ? err.message : err}`,
      },
      value: { cdpPort },
      hint: "Ensure a dev session is running. The browser may have closed or the CDP port may have changed.",
    });
  } finally {
    cdp.disconnect();
  }
}
