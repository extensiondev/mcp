// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  CALL_TIMEOUT,
  SESSION_BROWSER,
  SESSION_PROJECT_PATH,
} from "../lib/common-schema";
import {
  RELAY_MARK,
  readRelayFrame,
  relayPollExpression,
  relaySafeExpression,
} from "../lib/relay-eval";
import {
  runActVerb,
  commonFlags,
  actFrameJson,
  addWarning,
  type ActArgs,
} from "../lib/act";
import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { envelope } from "../lib/envelope";
import { noSessionEnvelope, readSessionReceipt } from "../lib/production-receipt";
import { EVAL_UNTIL_PROPERTY, evalUntilTruthy, pollTimeoutWithin, type EvalUntil } from "../lib/eval-until";
import { parseFrameObject } from "../lib/frame-json";
import { findSessionInfo } from "../lib/process-manager";
import { pidState, sessionStart } from "../lib/process-identity";
import { sessionStartingEnvelope, startingSession } from "../lib/session-starting";
import { awaitsAtTopLevel, isOneExpression, isSingleExpression, protocolExpression } from "../lib/one-expression";
import {
  ambiguousSessionRefusal,
  knownSessionBrowsers,
  resolveSessionBrowser,
} from "../lib/session-browser";
import { evalTokenPresent } from "../lib/session-paths";
import {
  isChromiumFamily,
  isGeckoFamily,
  WEBKIT_FAMILY,
} from "../lib/browser-family";
import {
  navigableUrl,
  pageMatchesUrl,
  readWebDriverSession,
  WebDriverClient,
  webdriverSessionEnded,
  webdriverSessionEndedHint,
  webdriverSessionEndedMessage,
  type WebDriverSessionInfo,
} from "../lib/webdriver";
import { manifestCandidates, readBuiltManifest } from "../lib/project-manifest";
import {
  resolveCdpPort,
  resolveRdpPort,
  rdpPortMissingHint,
  CDP_PORT_MISSING_HINT,
} from "../lib/cdp-port";
import { rdpEvaluateInTab, rdpListTabs, type RdpSettled, type RdpTab } from "../lib/rdp";
import { evaluateInToolbarPopup, geckoPopupWithoutCopies, geckoSurfaceCopies, geckoTabCopiesNow, type GeckoSurfaceCopies } from "../lib/gecko-surface-copies";
import { observeAfterAct, observeAsked, OBSERVE_PROPERTY } from "../lib/observe-surface";
import { matchPatternCovers } from "../lib/match-patterns";
import {
  evaluateOnExtensionPage,
  readExtensionPageTargets,
  readExtensionWorkerTargets,
  wakeExtensionWorker,
  BACKGROUND_TARGET_TYPES,
} from "../lib/cdp-extension-page";
import { listPageTargets, matchTargetsByUrl } from "../lib/cdp-targets";
import { CHROMIUM_NO_SCRIPTING, chromiumNoScriptingReason, pickChromiumWebPage } from "../lib/chromium-page-pick";
import { CDPClient } from "../lib/cdp";
import { panelPairOf, readSurfaceTargets, wantedWords } from "../lib/surface-targets";
import { PAUSED_PAGE_HINT, pausedSentence, type PausedDiagnosis } from "../lib/cdp-paused";
import {
  AMBIGUOUS_TARGET_HINT,
  findGeckoTab,
  geckoRecency,
  geckoTabRef,
  identicalPickWarning,
  pickTarget,
  TARGET_ID_PROPERTY,
  targetNotFound,
  type TargetRef,
  devtoolsFrontEndRefusal,
} from "../lib/target-pick";
import {
  activeTabWithoutClick,
  declaredSurfaces,
  devtoolsPageUrlOf,
  resolveExtensionId,
  surfaceDocument,
  SURFACE_MANIFEST_KEYS,
} from "./open";
import {
  bareExtensionDocument,
  EXTENSION_PAGE_CONTEXTS,
  extensionPageUnreachable,
  distinctUrls,
  geckoDocumentTab,
  geckoExtensionTabByUrl,
  geckoExtensionTabsByUrl,
  isExtensionUrl,
  mayNameExtensionTab,
  namesExtensionDocument,
  productionSessionCommand,
  surfaceForExtensionUrl,
  urlKey,
} from "../lib/extension-surfaces";
import { executeScriptExpression } from "./inspect-gecko";
import { resolveBridgeBaseUrl } from "../lib/bridge-tabs";
import {
  contentWorldUnreachable,
  geckoManifestVersion,
  geckoTabPick,
  lacksScriptingOnMv3,
  NO_SCRIPTING_API,
  noDebuggerForTab,
  noScriptingReason,
  overProtocolNote,
} from "../lib/gecko-no-scripting";
import { safariContextAskedOutOfReach, safariContextRefusal, type SafariPageRoute } from "../lib/safari-eval";
import { readOpeningIfClosed, surfaceOpening } from "../lib/open-if-closed";
import { cutAt } from "../lib/linear-text";
import { contextWords, hostAccess, hostAccessCause, HOST_ACCESS_REFUSED, popupPermissionClause } from "../lib/active-tab-grant";
import { lastWarnings } from "../lib/local-state";
import { withSplitWorkerWarning } from "../lib/split-worker";
import { readReadyContract } from "../lib/stop-ended";
import { evalWatchingGeckoDebugger } from "../lib/gecko-eval-stall";
import { ruleDuration } from "../lib/time-rule";

import type { RdpPortRead } from "../lib/rdp-port-notes";

const pageRef = (t: { targetId: string; url: string }): TargetRef => ({ targetId: t.targetId, url: t.url });

export const schema = {
  name: "extension_eval",
  description:
    `Evaluate JavaScript in a background, surface, content script, page or targetId. Answers the value; extension_element_act acts, extension_dom_snapshot and extension_inspect only read. Needs allowEval:true (by hand: --allow-eval), the debug port included; a user gesture on Chromium only. Safari: pages only; extension_logs_read reads the background. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      expression: {
        type: "string",
        description: "JavaScript expression; its value is the answer.",
      },
      context: {
        type: "string",
        enum: ["background", "popup", "options", "side-panel", "devtools", "newtab", "history", "bookmarks", "content", "page"],
        description:
          "Default page on a Chromium MV3 session or with url/tab, else background; closed surfaces open.",
      },
      url: { type: "string", description: "content/page: the tab by url." },
      tab: { type: "number", description: "chrome.tabs id to break a url tie." },
      targetId: TARGET_ID_PROPERTY,
      observe: OBSERVE_PROPERTY,
      browser: SESSION_BROWSER,
      timeout: CALL_TIMEOUT,
      until: EVAL_UNTIL_PROPERTY,
    },
    required: ["projectPath", "expression"],
  },
};

export function chromiumManifestVersion(
  projectPath: string,
  browser: string,
): 2 | 3 | null {
  for (const file of manifestCandidates(projectPath, browser)) {
    let manifest: Record<string, any>;

    try {
      manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }

    const version =
      manifest["chromium:manifest_version"] ?? manifest.manifest_version;
    if (version === 3) return 3;
    if (version === 2) return 2;
  }

  return null;
}

export function declaredBackgroundTargetType(
  projectPath: string,
  browser: string,
): "service_worker" | "background_page" | null {
  const version = chromiumManifestVersion(projectPath, browser);

  return version === 3 ? "service_worker" : version === 2 ? "background_page" : null;
}

export { geckoManifestVersion };

export function resolveDefaultEvalContext(
  projectPath: string,
  browser: string,
): "background" | "page" {
  if (!isChromiumFamily(browser)) return "background";

  return chromiumManifestVersion(projectPath, browser) === 3
    ? "page"
    : "background";
}

export { EXTENSION_PAGE_CONTEXTS };

export function wantsExtensionPageOverCdp(
  projectPath: string,
  browser: string,
  context: string | undefined,
  url: string | undefined,
): boolean {
  if (!isChromiumFamily(browser) || !context) return false;
  if (context === "background") return true;
  if (context === "page") return typeof url === "string" && url.length > 0;
  if (context === "content") return typeof url === "string" && url.length > 0 && !isExtensionUrl(url);

  return (
    EXTENSION_PAGE_CONTEXTS.includes(context) &&
    chromiumManifestVersion(projectPath, browser) === 3
  );
}

function targetsUnreadable(why: string): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "targets-unreadable",
    error: {
      code: "E_CDP",
      name: "TargetsUnreadable",
      message: `Could not list the session's CDP targets: ${why}. Whether the page or worker is open is unknown.`,
      retry: "safe",
    },
    hint: "The session's debug port did not answer. extension_doctor says whether the browser is still up; if it is, retry.",
  });
}

async function evaluateOnChromiumExtensionPage(
  args: ActArgs & { expression: string },
  browser: string,
  context: string,
  resolved: { port: number },
): Promise<string> {
  let wanted: string;

  if (context === "background") {
    const extensionId = await resolveExtensionId(args.projectPath, browser);

    if (!extensionId) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "no-extension-id",
        error: {
          code: "E_NO_EXTENSION_ID",
          name: "NoExtensionId",
          message:
            "Could not resolve the extension id from the live session's CDP targets.",
        },
        hint: `Confirm the session is ready (extension_wait). ${CDP_PORT_MISSING_HINT}`,
      });
    }

    const workersRead = await readExtensionWorkerTargets(resolved.port, extensionId);
    if ("unreadable" in workersRead) return targetsUnreadable(workersRead.unreadable);

    const declaredType = declaredBackgroundTargetType(args.projectPath, browser);
    const backgroundTargets = <T extends { type: string }>(targets: T[]): T[] =>
      targets.filter((t) => BACKGROUND_TARGET_TYPES.has(t.type) && (declaredType === null || t.type === declaredType));
    let workers = backgroundTargets(workersRead.targets);
    const offscreenDocuments =
      declaredType === "service_worker" ? workersRead.targets.filter((t) => t.type === "background_page") : [];
    const wakeWarnings: string[] = offscreenDocuments.map(
      (doc) =>
        `An offscreen document is also open at ${doc.url}. It is not the background: it lacks chrome.storage and most extension APIs, so it was not evaluated in. To evaluate in it, pass context: "page", url: "${doc.url}".`,
    );

    if (workers.length === 0) {
      const wake = await wakeExtensionWorker(resolved.port, extensionId);
      const woken = wake.woken ? backgroundTargets(wake.targets) : [];

      if (wake.woken && woken.length > 0) {
        workers = woken;
        wakeWarnings.push(
          "No running background worker was listed, so it was started through ServiceWorker.startWorker before evaluating. Chrome stops an idle MV3 service worker after 30s without events, but a worker that never started looks the same here, so this does not say it idled; any in-memory state from an earlier run of it is gone unless it was persisted.",
        );
      } else {
        return envelope({
          ok: false,
          command: schema.name,
          status: "no-target",
          error: {
            code: "E_NO_TARGET",
            name: "NoTarget",
            message: `No running background for chrome-extension://${extensionId}/: Chrome stops an idle MV3 service worker and lists no target for it, and starting it through ServiceWorker.startWorker did not bring one back: ${wake.woken ? "no service worker was listed, only targets that are not the background" : wake.reason}.`,
          },
          warnings: wakeWarnings,
          hint: "Check the extension declares a background (extension_manifest_validate), then wake it with an event it listens to (extension_reload, open a surface with extension_open, navigate a matching tab) and retry. extension_logs_read (context: ['background']) holds what it wrote before it idled.",
        });
      }
    }

    const target = workers[0];
    const outcome = await evaluateOnExtensionPage(
      resolved.port,
      target.targetId,
      args.expression,
      args.timeout,
    );

    if (!outcome.ok && outcome.paused) return pausedPageRefusal(outcome.paused);

    if (!outcome.ok) {
      return envelope({
        ok: false,
        command: schema.name,
        status: outcome.thrown ? "eval-failed" : outcome.timedOut ? "eval-timeout" : "cdp-failed",
        error: {
          code: outcome.thrown ? "E_EVAL" : "E_CDP",
          name: outcome.thrown ? "EvalError" : "CdpError",
          message: outcome.message,
        },
        hint: outcome.thrown
          ? `The expression threw inside the ${target.type} at ${target.url}; it ran over CDP with the extension APIs available and a returned promise awaited.`
          : "The session's debug port refused the call or the worker went away mid-call. extension_doctor names which.",
      });
    }

    return envelope({
      ok: true,
      command: schema.name,
      status: "evaluated",
      value: outcome.value,
      warnings: [
        outcome.note ?? null,
        ...wakeWarnings,
        ...(workers.length > 1
          ? [
              `${workers.length} background targets match the extension; evaluated in ${target.type} ${target.targetId}.`,
            ]
          : []),
      ],
      hint: `Evaluated over CDP in the extension's ${target.type} (${target.url}), the inspector path the extension CSP does not govern; a returned promise is awaited.`,
    });
  }

  if (context === "page" && !isExtensionUrl(args.url)) {
    const url = args.url as string;
    const matches = matchTargetsByUrl(await listPageTargets(resolved.port), url);
    if (matches.length === 0) return RELAY_INSTEAD;

    return evaluateOnWebTarget(args, matches, url, browser);
  }

  if (context === "content") {
    const url = args.url as string;
    const matches = matchTargetsByUrl(await listPageTargets(resolved.port), url).filter((t) => !isBrowserErrorPage(t.url));
    if (matches.length === 0) return RELAY_INSTEAD;

    const extensionId = await resolveExtensionId(args.projectPath, browser);
    if (!extensionId) return RELAY_INSTEAD;

    return evaluateInContentWorld(args, matches, url, extensionId, resolved.port);
  }

  if (context === "page") {
    wanted = args.url as string;
  } else {
    const doc = surfaceDocument(args.projectPath, browser, context);

    if (!doc) {
      const key = SURFACE_MANIFEST_KEYS[context] ?? context;

      return envelope({
        ok: false,
        command: schema.name,
        status: "no-surface",
        error: {
          code: "E_NO_SURFACE_DOCUMENT",
          name: "NoSurfaceDocument",
          message: `This extension declares no ${context}: nothing in its manifest sets ${key}, so there is no ${context} page to evaluate in.`,
        },
        hint: `To add one, set ${key} in the manifest and rebuild.`,
      });
    }

    const extensionId = await resolveExtensionId(args.projectPath, browser);

    if (!extensionId) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "no-extension-id",
        error: {
          code: "E_NO_EXTENSION_ID",
          name: "NoExtensionId",
          message:
            "Could not resolve the extension id from the live session's CDP targets.",
        },
        hint: `Confirm the session is ready (extension_wait). ${CDP_PORT_MISSING_HINT}`,
      });
    }

    wanted = `chrome-extension://${extensionId}/${doc}`;
  }

  const surfaceRead = context === "page" ? null : await readSurfaceTargets(resolved.port, { projectPath: args.projectPath, browser, surface: context }, wanted);
  const pagesRead = surfaceRead ?? (await readExtensionPageTargets(resolved.port, wanted));
  if ("unreadable" in pagesRead) return targetsUnreadable(pagesRead.unreadable);

  const looked = surfaceRead?.wanted ?? [wanted];
  const targets = pagesRead.targets.filter((t) => !isBrowserErrorPage(t.url));
  if (context === "page" && distinctUrls(targets).length > 1) return ambiguousUrl(wanted, targets.map(pageRef));

  if (targets.length === 0) {
    const origin = /^(chrome-extension:\/\/[^/]+\/)/.exec(wanted)?.[1] ?? null;
    const originRead = origin ? await readExtensionPageTargets(resolved.port, origin) : null;
    const openPages = originRead && "targets" in originRead ? originRead.targets.filter((t) => !isBrowserErrorPage(t.url)).map(pageRef) : [];
    const openWords = openPages.length
      ? ` The extension's open pages right now: ${openPages.map((t) => `${t.url} (targetId ${t.targetId})`).join(", ")}; none is ${wantedWords(looked)}.`
      : origin
        ? " The extension has no page open at all right now."
        : "";
    const sidebarWords =
      context === "side-panel" && openPages.length
        ? " A side panel that the extension points at another document per tab (chrome.sidePanel.setOptions with a path other than side_panel.default_path) is one of those pages: pass context: \"page\" with its url."
        : "";

    return envelope({
      ok: false,
      command: schema.name,
      status: "no-target",
      error: {
        code: "E_NO_TARGET",
        name: "NoTarget",
        message: `No open page at ${wantedWords(looked)}, so there is nothing to evaluate in. An extension page evaluates over CDP on its own target, which exists only while the page is open.${openWords}`,
      },
      value: { wanted: context === "page" ? wanted : looked, openExtensionPages: openPages },
      hint:
        context === "page"
          ? "Open it first with extension_open (url: this address), then retry. extension_dom_snapshot with listTargets: true lists what is open."
          : surfaceRead && "noTargetHint" in surfaceRead && surfaceRead.noTargetHint
            ? surfaceRead.noTargetHint
            : `This call opens a closed ${context} before evaluating; if it closed again first, open it as a tab (extension_open surface: "${context}", asTab: true) and pass its targetId.${sidebarWords} extension_dom_snapshot with listTargets: true lists what is open.`,
    });
  }

  const target = targets[0];
  const outcome = await evaluateOnExtensionPage(
    resolved.port,
    target.targetId,
    args.expression,
    args.timeout,
  );
  const warnings = [surfaceRead && "note" in surfaceRead ? surfaceRead.note : identicalPickWarning(pageRef(target), targets.slice(1).map(pageRef), "chromium")];

  if (!outcome.ok && outcome.paused) return pausedPageRefusal(outcome.paused);

  if (!outcome.ok) {
    return envelope({
      ok: false,
      command: schema.name,
      status: outcome.thrown ? "eval-failed" : outcome.timedOut ? "eval-timeout" : "cdp-failed",
      error: {
        code: outcome.thrown ? "E_EVAL" : "E_CDP",
        name: outcome.thrown ? "EvalError" : "CdpError",
        message: outcome.message,
      },
      warnings: outcome.thrown && surfaceRead && "pairSentence" in surfaceRead && surfaceRead.pairSentence ? [surfaceRead.pairSentence] : warnings,
      hint: outcome.thrown
        ? `The expression threw inside ${target.url}. It ran over CDP in the page's main world with extension APIs available; a promise is awaited, so an async expression can be returned directly.`
        : "The session's debug port refused the call or the target went away. extension_doctor names which; a session that ended needs extension_dev again.",
    });
  }

  return envelope({
    ok: true,
    command: schema.name,
    status: "evaluated",
    value: outcome.value,
    warnings: [...warnings, outcome.note ?? null],
    hint: `Evaluated over CDP in ${target.url} (target ${target.targetId}), the inspector path the extension page CSP does not govern. The result is serialized by value, so return plain data rather than DOM nodes; a promise is awaited before returning.`,
  });
}

function webdriverSessionEndedFrame(browser: string, info: WebDriverSessionInfo): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "webdriver-session-ended",
    error: {
      code: "E_WEBDRIVER_SESSION_ENDED",
      message: webdriverSessionEndedMessage(info, browser),
    },
    value: { browser, webdriverPort: info.port, webdriverSessionId: info.sessionId },
    hint: webdriverSessionEndedHint(browser),
  });
}

const SAFARI_PAGE_DEFAULT_NOTE =
  'No context given: on Safari this tool reaches page contexts only, so it evaluated in the automation window\'s page over the dev session\'s WebDriver session, not in the background. Pass context: "page" with a url to pick the page.';

async function evaluateOnWebKitPage(
  args: ActArgs & { expression: string },
  browser: string,
  info: WebDriverSessionInfo,
  defaulted = false,
): Promise<string> {
  const client = new WebDriverClient(info);
  const warnings: string[] = defaulted ? [SAFARI_PAGE_DEFAULT_NOTE] : [];

  try {
    if (args.url) {
      const current = await client.currentUrl().catch((error: unknown) => {
        if (webdriverSessionEnded(error)) throw error;

        return null;
      });

      if (!pageMatchesUrl(current, args.url)) {
        const destination = navigableUrl(args.url);

        if (!destination) {
          return envelope({
            ok: false,
            command: schema.name,
            status: "no-matching-target",
            error: {
              code: "E_NO_MATCHING_TARGET",
              message: `The Safari automation window shows ${current ?? "an unreadable url"}, which ${args.url} does not match (as a document, a match pattern or a substring), and ${args.url} is not an address the window can be sent to.`,
            },
            value: { browser, url: current },
            hint: "Pass a full url or a host and port (such as 127.0.0.1:8765) to navigate the window there, or open the page first with extension_open url and retry.",
          });
        }

        if (destination !== args.url.trim()) {
          warnings.push(`${args.url} names no scheme, so the window was sent to ${destination}, the address Chromium and Firefox would match it against.`);
        }

        await client.navigate(destination);
      }
    }

    const value = await client.execute(`return (${args.expression});`);

    return envelope({
      ok: true,
      command: schema.name,
      status: "evaluated",
      value: {
        context: "page",
        browser,
        url: await client.currentUrl().catch(() => null),
        result: value,
      },
      warnings,
      hint: "Evaluated in the Safari automation window's main world over the dev session's WebDriver connection.",
    });
  } catch (error) {
    if (webdriverSessionEnded(error)) return webdriverSessionEndedFrame(browser, info);

    return envelope({
      ok: false,
      command: schema.name,
      status: "eval-failed",
      error: {
        code: "E_EVAL",
        name: "EvalError",
        message: error instanceof Error ? error.message : String(error),
      },
      hint: "The expression threw, the window could not load the url, or the automation window is gone. extension_doctor names which; a session that ended needs extension_dev again.",
    });
  }
}

const RELAY_INSTEAD = "__relay_instead__";

export function isBrowserErrorPage(url: string): boolean {
  return /^(chrome|edge)-error:\/\//.test(url);
}

async function evaluateOnWebTarget(
  args: ActArgs & { expression: string },
  matches: Array<{ targetId: string; url: string; title: string }>,
  url: string,
  browser: string,
): Promise<string> {
  const resolved = await resolveCdpPort(args.projectPath, browser, { timeoutMs: args.timeout });
  if (!resolved) return RELAY_INSTEAD;

  const live = matches.filter((t) => !isBrowserErrorPage(t.url));

  if (live.length === 0) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "no-target",
      error: {
        code: "E_NO_TARGET",
        name: "NoTarget",
        message: `The tab matching ${url} shows the browser's own error page (${matches[0].title || matches[0].url}), so there is no document to evaluate in.`,
      },
      hint: "The page was blocked or failed to load; open it again with extension_open and read the browser's reason in the tab title.",
    });
  }

  const target = live[0];
  const pick = pickTarget(live, pageRef);
  const pickWarning =
    pick.kind === "one"
      ? identicalPickWarning(pageRef(target), pick.others.map(pageRef), "chromium")
      : `${live.length} tabs match ${url}; evaluated in ${target.url} (targetId ${target.targetId}). The others: ${live
          .slice(1)
          .map((t) => `${t.targetId} (${t.url})`)
          .join(", ")}. Pass targetId to pick another.`;
  const outcome = await evaluateOnExtensionPage(resolved.port, target.targetId, args.expression, args.timeout);

  if (!outcome.ok && outcome.paused) return pausedPageRefusal(outcome.paused);

  if (!outcome.ok) {
    return envelope({
      ok: false,
      command: schema.name,
      status: outcome.thrown ? "eval-failed" : outcome.timedOut ? "eval-timeout" : "cdp-failed",
      error: {
        code: outcome.thrown ? "E_EVAL" : "E_CDP",
        name: outcome.thrown ? "EvalError" : "CdpError",
        message: outcome.message,
      },
      hint: outcome.thrown
        ? `The expression threw inside ${target.url}; it ran over CDP in the page's main world.`
        : "The session's debug port refused the call or the tab went away. extension_doctor names which.",
    });
  }

  return envelope({
    ok: true,
    command: schema.name,
    status: "evaluated",
    value: outcome.value,
    warnings: [pickWarning, outcome.note ?? null],
    hint: `Evaluated over CDP in ${target.url} (target ${target.targetId}), the page's main world through the inspector, which the site's CSP and Trusted Types do not govern. Pass context: "content" for the extension's isolated world instead.`,
  });
}

function pausedPageRefusal(paused: PausedDiagnosis): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "page-paused",
    error: {
      code: "E_PAGE_PAUSED",
      name: "PagePaused",
      message: pausedSentence(paused),
    },
    value: { paused },
    hint: PAUSED_PAGE_HINT,
  });
}

export const CONTENT_WORLD_OVER_CDP =
  "Evaluated over CDP in the extension's isolated world, the one its content scripts share in that tab, through the inspector, which the extension's content_security_policy does not govern: chrome.runtime and the globals and DOM the content script set are visible, while variables a bundled content script keeps inside its own module scope are not";

async function evaluateInContentWorld(
  args: ActArgs & { expression: string },
  matches: Array<{ targetId: string; url: string; title: string }>,
  url: string,
  extensionId: string,
  port: number,
): Promise<string> {
  const target = matches[0];
  const pick = pickTarget(matches, pageRef);
  const pickWarning =
    pick.kind === "one"
      ? identicalPickWarning(pageRef(target), pick.others.map(pageRef), "chromium")
      : `${matches.length} tabs match ${url}; evaluated in ${target.url} (targetId ${target.targetId}). The others: ${matches
          .slice(1)
          .map((t) => `${t.targetId} (${t.url})`)
          .join(", ")}. Pass targetId to pick another.`;
  const outcome = await evaluateOnExtensionPage(port, target.targetId, args.expression, args.timeout, extensionId);

  if (!outcome.ok && outcome.noIsolatedWorld) return RELAY_INSTEAD;

  if (!outcome.ok && outcome.paused) return pausedPageRefusal(outcome.paused);

  if (!outcome.ok && outcome.orphanedWorld) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "content-world-orphaned",
      error: {
        code: "E_CONTENT_WORLD_ORPHANED",
        name: "ContentWorldOrphaned",
        message: outcome.message,
      },
      value: { targetId: target.targetId, url: target.url, orphanedContextIds: outcome.orphanedWorld.contextIds },
      hint: `Nothing was evaluated: the only isolated world of this extension in ${target.url} lost its extension when it reloaded, so its chrome APIs and the globals of the content script that runs now are not there. Reload the tab (extension_eval with context page, the same url and location.reload()) so the content script runs again, then retry.`,
    });
  }

  if (!outcome.ok) {
    return envelope({
      ok: false,
      command: schema.name,
      status: outcome.thrown ? "eval-failed" : outcome.timedOut ? "eval-timeout" : "cdp-failed",
      error: {
        code: outcome.thrown ? "E_EVAL" : "E_CDP",
        name: outcome.thrown ? "EvalError" : "CdpError",
        message: outcome.message,
      },
      hint: outcome.thrown
        ? `The expression threw inside ${target.url}; it ran over CDP in the extension's isolated world, where its content scripts run.`
        : "The session's debug port refused the call or the tab went away. extension_doctor names which.",
    });
  }

  return envelope({
    ok: true,
    command: schema.name,
    status: "evaluated",
    value: outcome.value,
    warnings: [pickWarning, outcome.note ?? null],
    hint: `${CONTENT_WORLD_OVER_CDP} in ${target.url} (target ${target.targetId}).`,
  });
}

const TRUSTED_TYPES_REFUSAL = /Trusted Type/i;

const RELAY_POLL_MS = 300;
const RELAY_DEFAULT_BUDGET_MS = 30_000;

type EngineRun = (expression: string) => Promise<string>;

function engineEvalRun(
  args: ActArgs & { expression: string },
  browser: string,
  context: string | undefined,
): EngineRun {
  const route = {
    projectPath: args.projectPath,
    browser,
    context: context ?? resolveDefaultEvalContext(args.projectPath, browser),
    budgetMs: args.timeout,
  };

  return (expression) =>
    evalWatchingGeckoDebugger(route, (signal) =>
      runActVerb(
        [
          "eval",
          ...commonFlags({ ...args, context, browser }),
          "--",
          expression,
          args.projectPath,
        ],
        args.projectPath,
        args.timeout,
        schema.name,
        { signal },
      ));
}

async function settleThroughEngine(
  args: ActArgs & { expression: string },
  where: string,
  run: EngineRun,
): Promise<{ settled: boolean; answer: string }> {
  const token = crypto.randomUUID();
  const budgetMs = args.timeout ?? RELAY_DEFAULT_BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  let raw = await run(relaySafeExpression(protocolExpression(args.expression), token));
  let parsed = parseFrameObject(raw);

  if (!parsed || parsed.ok !== true) return { settled: false, answer: raw };

  let frame = readRelayFrame(parsed.value);
  if (!frame) return { settled: false, answer: raw };

  let polls = 0;

  while (!frame.done) {
    if (Date.now() >= deadline) {
      return {
        settled: true,
        answer: envelope({
          ok: false,
          command: schema.name,
          status: "eval-pending",
          error: {
            code: "E_WAIT_TIMEOUT",
            name: "EvalPending",
            message: `The expression returned a promise that had not settled after ${ruleDuration(budgetMs, { sentence: true })}; it is still running in ${where}.`,
          },
          value: { context: args.context ?? null, token, polls },
          hint: `Its outcome lands in globalThis.${RELAY_MARK}[${JSON.stringify(token)}] inside ${where} when it settles ({done, ok, value}): read it with extension_eval in the same context, or pass a larger timeout to wait here.`,
        }),
      };
    }

    await sleep(RELAY_POLL_MS);
    polls += 1;
    raw = await run(relayPollExpression(token));
    parsed = parseFrameObject(raw);
    if (!parsed || parsed.ok !== true) return { settled: true, answer: raw };

    const next = readRelayFrame(parsed.value);
    if (!next) return { settled: true, answer: raw };

    frame = next;
  }

  if (frame.ok === false) {
    return {
      settled: true,
      answer: envelope({
        ok: false,
        command: schema.name,
        status: "eval-failed",
        error: {
          code: "E_EVAL",
          name: frame.name || "EvalError",
          message: frame.message || "the expression rejected",
        },
        hint: `The expression threw, or the promise it returned rejected, inside ${where}.`,
      }),
    };
  }

  parsed.value = frame.value === undefined ? null : frame.value;

  if (polls > 0) {
    parsed.hint =
      `The expression returned a promise; ${where} settled it and this call polled ${polls} time${polls === 1 ? "" : "s"} for the result. ${
      typeof parsed.hint === "string" ? parsed.hint : ""}`;
  }

  return { settled: true, answer: actFrameJson(parsed) };
}

async function evaluateThroughRelay(
  args: ActArgs & { expression: string },
  browser: string,
  context: string,
): Promise<string> {
  const run = engineEvalRun(args, browser, context);
  const outcome = await settleThroughEngine(
    { ...args, context },
    `the ${context} page`,
    run,
  );

  if (!outcome.settled && isGeckoFamily(browser) && cspRefusedFrame(parseFrameObject(outcome.answer))) {
    return evaluatePastSurfaceCsp(args, context, run, browser);
  }

  return outcome.answer;
}

const NOT_CLONEABLE = /non-structured-clon|could not be cloned|DataCloneError/i;

function notCloneableRefusal(raw: string): string | null {
  const parsed = parseFrameObject(raw);
  if (!parsed || parsed.ok !== false) return null;
  if (!NOT_CLONEABLE.test(String(parsed.error?.message ?? ""))) return null;

  return envelope({
    ok: false,
    command: schema.name,
    status: "eval-result-not-cloneable",
    error: {
      code: "E_EVAL_NOT_CLONEABLE",
      name: "ResultNotCloneable",
      message: String(parsed.error.message),
      ...(typeof parsed.error?.engine === "string" ? { engine: parsed.error.engine } : {}),
    },
    hint: "The tab was found and the expression ran, but the browser could not copy its result back: a promise, a DOM node or a function is not cloneable. Return a synchronous, cloneable value (plain data, or JSON.stringify of it), or use context: \"background\", which awaits a returned promise.",
  });
}

const CSP_EVAL_REFUSAL = /blocked by CSP|call to eval|unsafe-eval|Content Security Policy/i;

function cspRefusedFrame(parsed: Record<string, any> | null): boolean {
  if (!parsed || parsed.ok !== false) return false;

  const code = typeof parsed.error?.code === "string" ? parsed.error.code : "";
  if (code === "E_CSP_BLOCKS_EVAL") return true;

  return code === "E_EVAL" && CSP_EVAL_REFUSAL.test(String(parsed.error?.message ?? ""));
}

/* @invariant A CONTENT-WORLD EVAL REFUSAL NAMES THE POLICY THE BUILD
 * CARRIES (ledger 1988). The engine evaluates a content eval with eval()
 * inside scripting.executeScript in the ISOLATED world, which the extension's
 * own policy governs, and its refusal says "by the extension's
 * content_security_policy" whether or not the manifest sets one. On
 * 2026-12-14 a Firefox MV3 build with no content_security_policy key read as
 * if its author had locked eval out. MV3 accepts no policy that allows eval
 * of a string, so on Firefox, which has no debug-port route into the content
 * world, every MV3 content eval is refused. The answer names the manifest's
 * policy when the built manifest the session loaded sets one, and the
 * browser's MV3 default when it does not.
 */
const ENGINE_BLAMES_THE_EXTENSION = /by the extension's content_security_policy/;

function declaredPolicy(projectPath: string, browser: string): string | null {
  const policy = readBuiltManifest(projectPath, browser)?.manifest.content_security_policy;

  if (typeof policy === "string") return policy.trim() || null;
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) return null;

  const set = Object.entries(policy as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "")
    .map(([key, value]) => `${key}: ${value.trim()}`);

  return set.length ? set.join("; ") : null;
}

function contentWorldPolicy(projectPath: string, browser: string): { phrase: string; sentence: string } {
  const declared = declaredPolicy(projectPath, browser);
  if (declared) return { phrase: `by the extension's content_security_policy (${declared})`, sentence: `The extension's content_security_policy (${declared})` };

  const engine = isGeckoFamily(browser) ? "Firefox" : "Chromium";
  const version = isGeckoFamily(browser) ? geckoManifestVersion(projectPath, browser) : chromiumManifestVersion(projectPath, browser);
  const named = version === 3 ? `${engine}'s default Manifest V3 policy` : `${engine}'s default extension policy`;

  return {
    phrase: `by ${named} (the manifest sets no content_security_policy)`,
    sentence: `${named[0].toUpperCase()}${named.slice(1)}, since the manifest sets no content_security_policy,`,
  };
}

function cspRefusalHint(context: string | undefined, browser: string, projectPath: string): string {
  if (context === "page") {
    return (
      "This page's own Content-Security-Policy forbids eval, so the in-page executor cannot run any expression in it; this is the site's policy, not a fault in the expression. " +
      "Pass url so the tab is evaluated through the browser's debugger, which the policy does not govern (CDP on Chromium, the debugger protocol on Firefox), or read the page with extension_dom_snapshot or extension_inspect."
    );
  }

  if (context === "content") {
    const policy = contentWorldPolicy(projectPath, browser);
    const firefoxMv3 = isGeckoFamily(browser) && geckoManifestVersion(projectPath, browser) === 3;

    return (
      `${policy.sentence} forbids eval of a string in the extension's content-script world, so the in-page executor runs no expression there; this is not a fault in the expression. ${
        firefoxMv3
          ? `On Firefox MV3 no manifest policy can allow it, so context: "content" is refused on every Firefox MV3 session. `
          : ""
      }${
      isChromiumFamily(browser)
        ? "On Chromium, pass url naming a tab where the content script has run: that tab's isolated world is then evaluated over the debug port, which the policy does not govern. With a url, this answer means no tab matching it holds this extension's isolated world yet (the content script has not run there, or the session has no debug port); open or reload a matching page with extension_open and retry. "
        : ""
      }Call extension_eval with context: "page" and the same url instead: it reads the same DOM the content script sees, in the page's own world, without the content script's globals. extension_dom_snapshot and extension_inspect read that DOM with no eval.`
    );
  }

  return (
    `The extension's content_security_policy (or the MV3 default) forbids eval in its own ${context ?? "background"} context, so the in-page executor cannot run any expression there; this is the extension's policy, not a fault in the expression. ` +
    "Read the page instead with extension_dom_snapshot or extension_inspect, evaluate a web page with context: \"page\" and a url, or read the extension's console with extension_logs_read. On a Chromium MV3 session the extension's own pages evaluate over CDP, which the page policy does not govern. " +
    "On Firefox, Extension.js 4.1.31 and later evaluate them over the debugger protocol instead: if this session runs an older engine, upgrade the project's extension dependency and restart it."
  );
}

function explainCspRefusal(raw: string, context: string | undefined, browser: string, projectPath: string): string | null {
  const parsed = parseFrameObject(raw);
  if (!parsed || !cspRefusedFrame(parsed)) return null;

  parsed.error.name = "CspBlocksEval";
  parsed.hint = cspRefusalHint(context, browser, projectPath);

  if (context === "content" && typeof parsed.error.message === "string") {
    parsed.error.message = parsed.error.message.replace(ENGINE_BLAMES_THE_EXTENSION, contentWorldPolicy(projectPath, browser).phrase);
  }

  return actFrameJson(parsed);
}

function pageEvalRefusedByCsp(parsed: Record<string, any>): boolean {
  return cspRefusedFrame(parsed);
}

function notOneExpression(
  why = "This document's content security policy forbids eval, so Firefox evaluates it over the debugger protocol",
  source = "",
): string {
  if (awaitsAtTopLevel(source)) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        name: "TopLevelAwait",
        message: `${why}, which runs the input as plain script, and this expression uses await outside an async function.`,
      },
      hint: "Wrap it in an async function, for example (async () => (await fetch(location.href)).status)(); a returned promise is awaited.",
    });
  }

  return envelope({
    ok: false,
    command: schema.name,
    status: "bad-request",
    error: {
      code: "E_BAD_REQUEST",
      name: "NotOneExpression",
      message: `${why}, which takes one expression, and this input is a statement list.`,
    },
    hint: "Pass one expression. Wrap statements in a function that returns the value, for example (() => { const a = 20; return a + 1; })().",
  });
}

async function evaluatePastSurfaceCsp(
  args: ActArgs & { expression: string },
  context: string,
  run: (expression: string) => Promise<string>,
  browser: string,
): Promise<string> {
  if (!isOneExpression(args.expression)) return notOneExpression();

  const direct = await run(protocolExpression(args.expression));
  const frame = parseFrameObject(direct);
  if (!frame) return direct;
  if (cspRefusedFrame(frame)) return explainCspRefusal(direct, context, browser, args.projectPath) ?? direct;

  if (frame.ok === true && frame.value === undefined) {
    frame.value = null;

    return actFrameJson(frame);
  }

  return direct;
}

const sameDocumentUrl = (a: unknown, b: string): boolean => urlKey(String(a ?? ""), b) === urlKey(b, b);

function ambiguousUrl(url: string, candidates: TargetRef[]): string {
  const urls = distinctUrls(candidates);

  return envelope({
    ok: false,
    command: schema.name,
    status: "ambiguous-target",
    error: {
      code: "E_AMBIGUOUS_TARGET",
      name: "AmbiguousTabUrl",
      message: `url: ${url} matches ${urls.length} open tabs that show different pages (${urls.join(", ")}); refusing to guess which one you mean, so nothing was evaluated.`,
    },
    value: { matchingUrls: urls, matchingTargets: candidates },
    hint: AMBIGUOUS_TARGET_HINT,
  });
}

type TabsSeen = { matched: number; refs?: TargetRef[] };

function tabByUrl(tabs: RdpTab[], url: string, seen?: TabsSeen): RdpTab | undefined {
  const exact = tabs.filter((tab) => sameDocumentUrl(tab.url, url));
  const covered = exact.length
    ? exact
    : tabs.filter((tab) => matchPatternCovers(url, String(tab.url ?? "")));
  const candidates = covered.length
    ? covered
    : tabs.filter((tab) => String(tab.url ?? "").includes(url));
  const ordered = [...candidates].sort(geckoRecency);

  if (seen) {
    seen.matched = ordered.length;
    seen.refs = ordered.map(geckoTabRef);
  }

  return ordered[0];
}

function manyTabsWarning(seen: TabsSeen): string {
  const [picked, ...others] = seen.refs ?? [];
  if (picked && distinctUrls([picked, ...others]).length === 1) return identicalPickWarning(picked, others, "gecko") ?? "";

  return `${seen.matched} open tabs matched the url; the selected one, else the most recently created, was used${picked ? ` (targetId ${picked.targetId})` : ""}. Narrow the url or pass targetId to pick another.`;
}

function sameTabsSeen(matching: RdpTab[]): TabsSeen | undefined {
  return matching.length > 1 ? { matched: matching.length, refs: [...matching].sort(geckoRecency).map(geckoTabRef) } : undefined;
}

function rdpFailed(browser: string, port: number, err: unknown): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "rdp-failed",
    error: {
      code: "E_RDP",
      name: "RdpFailed",
      message: `The ${browser} remote-debugging port ${port} did not answer: ${err instanceof Error ? err.message : String(err)}. The tab's documents were not read.`,
      retry: "safe",
    },
    hint: "extension_doctor says whether the browser is still up; if it is, retry.",
  });
}

async function evaluateInGeckoTab(
  args: ActArgs & { expression: string },
  browser: string,
  select: (tabs: RdpTab[]) => RdpTab | null | undefined,
  missing: string,
  seen?: TabsSeen,
): Promise<string | null> {
  const resolved = await resolveRdpPort(args.projectPath, browser, {
    waitMs: 3_000,
    graceMs: 1_000,
  });
  if (!resolved?.port) return resolved ? noRdpPort(browser, resolved) : null;

  let outcome: Awaited<ReturnType<typeof rdpEvaluateInTab>>;

  try {
    outcome = await rdpEvaluateInTab(resolved.port, {
      select,
      expression: protocolExpression(args.expression),
      timeoutMs: args.timeout ?? 10_000,
    });
  } catch (err) {
    return rdpFailed(browser, resolved.port, err);
  }

  return protocolAnswer(
    outcome,
    outcome.ok
      ? [
          `Evaluated in the tab showing ${outcome.tab.url || "an unknown url"}${outcome.tab.title ? ` ("${outcome.tab.title}")` : ""}.`,
          seen && seen.matched > 1 ? manyTabsWarning(seen) : null,
        ]
      : [],
    missing,
  );
}

function protocolAnswer(outcome: RdpSettled, warnings: Array<string | null>, missing: string): string {
  if (outcome.ok) {
    return envelope({
      ok: true,
      command: schema.name,
      status: "evaluated",
      value: outcome.value === undefined ? null : outcome.value,
      warnings,
    });
  }

  if (outcome.name === "TargetNotFound") {
    return envelope({
      ok: false,
      command: schema.name,
      status: "no-matching-target",
      error: { code: "E_NO_MATCHING_TARGET", name: "NoMatchingTarget", message: missing },
      hint: "Open the page first with extension_open and its url, then retry; extension_dom_snapshot with listTabs: true lists what is open.",
    });
  }

  if (outcome.name === "Timeout") {
    return envelope({
      ok: false,
      command: schema.name,
      status: "eval-pending",
      error: { code: "E_WAIT_TIMEOUT", name: "EvalPending", message: outcome.message },
      hint: "The expression returned a promise that is still pending; pass a larger timeout to wait for it.",
    });
  }

  const lost = outcome.name === "EvalLost";
  const unsupported = outcome.name === "Unsupported";

  return envelope({
    ok: false,
    command: schema.name,
    status: lost ? "eval-lost" : unsupported ? "eval-unsupported" : "eval-failed",
    error: { code: "E_EVAL", name: outcome.name, message: outcome.message, retry: lost ? "after-read" : "no" },
    hint: lost
      ? "The document navigated or closed before the expression answered, so it may have run in part; read the page's state before repeating it."
      : unsupported
        ? "The debugger protocol could not evaluate in that tab, so the expression never ran. extension_dom_snapshot reads the page without eval."
        : "The expression threw inside the document. It ran over the debugger protocol, which the document's content security policy does not govern, so this is the expression's own error.",
  });
}

/* @invariant
 * The engine answers E_TARGET_NOT_FOUND (or, since it names a refused injection, the E_PAGE_NOT_SCRIPTABLE or
 * E_EXTENSION_PAGE_UNREACHABLE this server maps it to) for an extension page it could not reach: a surface whose page carries no relay (a
 * production build gets the control producer in its background only) or a moz-extension:// tab that script injection
 * cannot enter. Neither ran the expression, so the tab is evaluated over the debugger protocol only when it exists there,
 * and a missing tab keeps the engine's own answer.
 */
const UNREACHED_TAB_CODES = new Set(["E_TARGET_NOT_FOUND", "E_PAGE_NOT_SCRIPTABLE", "E_EXTENSION_PAGE_UNREACHABLE"]);

async function evaluateExtensionPageOverProtocol(
  args: ActArgs & { expression: string },
  browser: string,
  select: (tabs: RdpTab[]) => RdpTab | undefined,
  target: string,
  raw: string,
  extensionDocument = true,
  candidates?: (tabs: RdpTab[]) => RdpTab[],
): Promise<string> {
  if (!isGeckoFamily(browser)) return raw;

  const refused = parseFrameObject(raw);
  if (!refused || refused.ok !== false || !UNREACHED_TAB_CODES.has(String(refused.error?.code))) return raw;

  const resolved = await resolveRdpPort(args.projectPath, browser, { waitMs: 1_000, graceMs: 500 });

  if (!resolved?.port) {
    const production = extensionDocument ? productionSessionCommand(args.projectPath, browser) : null;

    return production ? extensionPageUnreachable(schema.name, browser, production, target) : raw;
  }

  let tabs: RdpTab[];

  try {
    tabs = await rdpListTabs(resolved.port);
  } catch {
    return raw;
  }

  const matching = candidates ? candidates(tabs) : [];
  if (distinctUrls(matching).length > 1) return ambiguousUrl(target, matching.map(geckoTabRef));

  if (!select(tabs)) {
    const production = extensionDocument ? productionSessionCommand(args.projectPath, browser) : null;

    return production ? extensionPageUnreachable(schema.name, browser, production, target, "no-tab") : raw;
  }

  if (!isOneExpression(args.expression)) return notOneExpression();

  return (
    (await evaluateInGeckoTab(args, browser, select, `No open tab shows ${target}.`, sameTabsSeen(matching))) ?? raw
  );
}

function backgroundRouteRefusedStatements(
  args: ActArgs & { expression: string },
  browser: string,
  context: string | undefined,
  raw: string,
): boolean {
  if (!isGeckoFamily(browser) || (context ?? "background") !== "background") return false;

  const failed = parseFrameObject(raw);
  if (!failed || failed.ok !== false) return false;
  if (failed.error?.name !== "Unavailable") return false;
  if (!/SyntaxError/.test(String(failed.error?.message ?? ""))) return false;

  return !isSingleExpression(args.expression);
}

async function evaluatePagePastSiteCsp(
  args: ActArgs & { expression: string },
  browser: string,
  context: string | undefined,
  raw: string,
): Promise<string | null> {
  if (context !== "page" || !isGeckoFamily(browser)) return null;
  if (!cspRefusedFrame(parseFrameObject(raw))) return null;
  if (!args.url && args.tab != null) return null;
  if (!isOneExpression(args.expression)) return notOneExpression();

  const url = args.url;
  const seen: TabsSeen = { matched: 0 };

  return evaluateInGeckoTab(
    args,
    browser,
    url
      ? (tabs) => tabByUrl(tabs, url, seen)
      : (tabs) => tabs.find((tab) => tab.selected === true),
    url ? `No open tab matches url: ${url}` : "No tab is selected in the dev browser.",
    seen,
  );
}

const WEB_DOCUMENT = /^(?:https?|file):/i;

const NAMES_OTHER_SCHEME = /^(?!(?:https?|file|\*):)[a-z][a-z0-9+.-]*:/i;

async function evaluatePagePastHostAccess(
  args: ActArgs & { expression: string },
  browser: string,
  context: string | undefined,
  raw: string,
): Promise<string | null> {
  if (context !== "page" || !isGeckoFamily(browser)) return null;
  if (!args.url && args.tab != null) return null;
  if (args.url && NAMES_OTHER_SCHEME.test(args.url.trim())) return null;

  const refused = parseFrameObject(raw);
  if (!refused || refused.ok !== false || refused.error?.code !== "E_PAGE_NOT_SCRIPTABLE") return null;
  if (!HOST_ACCESS_REFUSED.test(String(refused.error?.message ?? ""))) return null;

  const resolved = await resolveRdpPort(args.projectPath, browser, { waitMs: 1_000, graceMs: 500 });
  if (!resolved?.port) return null;

  let tabs: RdpTab[];

  try {
    tabs = await rdpListTabs(resolved.port);
  } catch (err) {
    return rdpFailed(browser, resolved.port, err);
  }

  const url = args.url;
  const seen: TabsSeen = { matched: 0 };
  const webTabs = (list: RdpTab[]) => list.filter((tab) => WEB_DOCUMENT.test(String(tab.url ?? "")));
  const select = url
    ? (list: RdpTab[]) => tabByUrl(webTabs(list), url, seen)
    : (list: RdpTab[]) => webTabs(list).find((tab) => tab.selected === true);

  if (!select(tabs)) return null;
  if (url && seen.refs && distinctUrls(seen.refs).length > 1) return ambiguousUrl(url, seen.refs);

  if (!isOneExpression(args.expression)) {
    return notOneExpression(`The extension holds no host access to this page, so ${browser} evaluates it over the debugger protocol`, args.expression);
  }

  const answer = await evaluateInGeckoTab(args, browser, select, url ? `No open tab matches url: ${url}` : "No web page is selected in the dev browser.", seen);
  const parsed = answer === null ? null : parseFrameObject(answer);
  if (!parsed || parsed.status === "no-matching-target") return null;
  if (parsed.ok !== true) return actFrameJson(parsed);

  addWarning(
    parsed,
    `The extension holds no host access to ${url ?? "the selected tab"}, so ${browser} refused to inject; this read went over the debugger protocol instead, as Chromium reads it over CDP, and the manifest needs no change for it.`,
  );

  return actFrameJson(parsed);
}

const INJECTION_REFUSED = /missing host permission|cannot access|cannot be scripted/i;

const MOZ_EXTENSION_TAB = /^moz-extension:\/\/[^/]+\//;

function extensionPageRoutes(projectPath: string, browser: string): string {
  const declared = declaredSurfaces(projectPath, browser) ?? [];

  return ` If the tab shows a page inside the extension, pass url with that page's path (for example "${surfaceDocument(projectPath, browser, declared[0] ?? "") ?? "pages/panel.html"}"), which is read over the debugger protocol when the session records a debugger port${declared.length ? `, or evaluate the declared surface with context: "${declared[0]}"` : ""}.`;
}

async function evaluateExtensionTabBeforeInjection(
  args: ActArgs & { expression: string },
  browser: string,
  context: string | undefined,
  raw: string,
): Promise<string | null> {
  if (context !== "page" || !isGeckoFamily(browser) || args.tab != null) return null;
  if (args.url && !mayNameExtensionTab(args.url)) return null;

  const refused = parseFrameObject(raw);
  if (!refused || refused.ok !== false) return null;

  const message = String(refused.error?.message ?? "");

  if (
    !NO_SCRIPTING_API.test(message) &&
    refused.error?.code !== "E_TARGET_NOT_FOUND" &&
    !INJECTION_REFUSED.test(message)
  ) {
    return null;
  }

  const resolved = await resolveRdpPort(args.projectPath, browser, { waitMs: 1_000, graceMs: 500 });
  if (!resolved?.port) return null;

  let tabs: RdpTab[];

  try {
    tabs = await rdpListTabs(resolved.port);
  } catch {
    return null;
  }

  const url = args.url;
  const matching = url ? geckoExtensionTabsByUrl(tabs, url) : [];
  if (url && distinctUrls(matching).length > 1) return ambiguousUrl(url, matching.map(geckoTabRef));

  const select = url
    ? (list: RdpTab[]) => geckoExtensionTabByUrl(list, url)
    : (list: RdpTab[]) =>
        list.find((tab) => tab.selected === true && MOZ_EXTENSION_TAB.test(String(tab.url ?? "")));
  const tab = select(tabs);
  if (!tab) return null;

  if (!isOneExpression(args.expression)) return notOneExpression();

  const answer = await evaluateInGeckoTab(args, browser, select, `No open tab shows ${url ?? String(tab.url)}.`, sameTabsSeen(matching));
  if (answer === null || url) return answer;

  const parsed = parseFrameObject(answer);
  if (!parsed) return answer;

  const document = cutAt(String(tab.url).replace(MOZ_EXTENSION_TAB, ""), "?#");
  const surface = surfaceForExtensionUrl(args.projectPath, browser, String(tab.url));
  addWarning(
    parsed,
    `No url was given and the active tab shows the extension's own page ${document}, which script injection cannot reach, so this evaluated in that tab over the debugger protocol. Pass url: "${document}"${surface ? ` or context: "${surface.context}"` : ""} to name it next time.`,
  );

  return actFrameJson(parsed);
}

function pagePolicyThatRefusedEval(refused: Record<string, any>): string | null {
  if (TRUSTED_TYPES_REFUSAL.test(String(refused.error?.message ?? ""))) return "Trusted Types policy";

  return pageEvalRefusedByCsp(refused) ? "Content-Security-Policy" : null;
}

/* @invariant A PAGE'S OWN POLICY NEVER ENDS A CHROMIUM PAGE READ (ledger
 * 2136). The engine evaluates a string inside the page, which a strict CSP or
 * Trusted Types refuses, and the debug port is governed by neither. When the
 * tab to read is not certain, the refusal stands and asks for the url.
 */
async function evaluateChromiumPageOverDebugPort(
  args: ActArgs & { expression: string },
  browser: string,
  context: string | undefined,
  raw: string,
): Promise<string | null> {
  if (!isChromiumFamily(browser) || context !== "page") return null;

  const refused = parseFrameObject(raw);
  if (refused?.ok !== false) return null;

  const noScripting = CHROMIUM_NO_SCRIPTING.test(String(refused.error?.message ?? ""));
  const policy = noScripting ? null : pagePolicyThatRefusedEval(refused);
  if (!noScripting && !policy) return null;

  const reason = policy ? `the page's own ${policy} refuses a string evaluated inside it` : chromiumNoScriptingReason(browser);
  const resolved = await resolveCdpPort(args.projectPath, browser, { timeoutMs: args.timeout });
  const picked = resolved ? await pickChromiumWebPage(resolved.port, args, browser, schema.name) : { why: "the session records no debug port to read it over" };

  if ("why" in picked) {
    if (policy) return null;

    return envelope({
      ok: false,
      command: schema.name,
      status: "page-unreachable",
      error: { code: "E_PAGE_NOT_SCRIPTABLE", name: "PageUnreachable", message: `Nothing was evaluated: ${reason}, and ${picked.why}.` },
      hint: "Pass the page's url as url, which is evaluated over the debug port with no permission. The build's manifest needs no change for this.",
    });
  }

  const parsed = parseFrameObject(await evaluateByTargetId(args, browser, picked.targetId));
  if (!parsed) return null;

  addWarning(parsed, `Because ${reason}, this evaluated in ${picked.url} over the debug port (CDP), in the page's own world. ${policy ? "The site's policy does not govern that route" : "The build's manifest needs no change for this"}.`);

  return actFrameJson(parsed);
}

async function evaluateThroughExecuteScript(
  args: ActArgs & { expression: string },
  browser: string,
  context: string | undefined,
  raw: string,
): Promise<string | null> {
  if (context !== "page" && context !== "content") return null;
  if (isChromiumFamily(browser)) return null;

  const parsed = parseFrameObject(raw);
  if (!parsed || parsed.ok !== false) return null;

  if (lacksScriptingOnMv3(args.projectPath, browser, parsed)) return evaluateWithoutScripting(args, browser, context);

  const noScriptingApi = NO_SCRIPTING_API.test(String(parsed.error?.message ?? ""));
  const cspRefused =
    !noScriptingApi &&
    pageEvalRefusedByCsp(parsed) &&
    geckoManifestVersion(args.projectPath, browser) === 2;
  if (!noScriptingApi && !cspRefused) return null;

  const why = cspRefused
    ? "the page's content security policy refused the in-page eval"
    : `${browser} MV2 has no scripting API`;
  const code = isSingleExpression(args.expression)
    ? `(function () { try { return { __extensionDevExec: 1, ok: true, value: (${args.expression}\n) }; } catch (e) { return { __extensionDevExec: 1, ok: false, name: (e && e.name) || "EvalError", message: (e && e.message) || String(e) }; } })()`
    : args.expression;
  const wrapped = await runActVerb(
    [
      "eval",
      ...commonFlags({ ...args, context: "background", url: undefined, tab: undefined, browser }),
      "--",
      executeScriptExpression(args.url, code, typeof args.tab === "number" ? args.tab : undefined),
      args.projectPath,
    ],
    args.projectPath,
    args.timeout,
    schema.name,
  );
  const frame = parseFrameObject(wrapped);
  if (!frame || frame.ok !== true) return wrapped ?? raw;

  const value = frame.value;

  if (value && typeof value === "object" && typeof value.error === "string") {
    if (NOT_CLONEABLE.test(value.error)) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "eval-result-not-cloneable",
        error: { code: "E_EVAL_NOT_CLONEABLE", name: "ResultNotCloneable", message: value.error },
        hint: `Because ${why}, the expression went through tabs.executeScript from the background, which does not await a returned promise and could not copy the result back: the expression returned a value tabs.executeScript cannot clone, usually a promise on ${browser} MV2, or a DOM node or a function. Return a synchronous, cloneable value (plain data, or JSON.stringify of it) and pass until: {} to wait for a condition instead of returning a promise.`,
      });
    }

    const hostRefused = HOST_ACCESS_REFUSED.test(value.error);

    if (hostRefused) {
      const refusal = envelope({
        ok: false,
        command: schema.name,
        status: "page-not-scriptable",
        error: { code: "E_PAGE_NOT_SCRIPTABLE", name: "InjectionRefused", message: value.error },
      });
      const overProtocol = await evaluatePagePastHostAccess(args, browser, context, refusal);
      if (overProtocol !== null) return overProtocol;
    }

    return envelope({
      ok: false,
      command: schema.name,
      status: "eval-failed",
      error: { code: "E_EVAL", name: "EvalError", message: value.error },
      hint: hostRefused
        ? `Because ${why}, the expression went through tabs.executeScript from the background, and ${hostAccessCause(browser)}${extensionPageRoutes(args.projectPath, browser)}${popupPermissionClause(args.projectPath, browser)}`
        : `Because ${why}, the expression went through tabs.executeScript from the background and that call failed. The tab must be a web page the extension holds host permissions for; extension pages cannot be injected into.${INJECTION_REFUSED.test(value.error) ? extensionPageRoutes(args.projectPath, browser) : ""}`,
    });
  }

  const first = Array.isArray(value?.frames) ? value.frames[0] : undefined;
  const result =
    first && typeof first === "object" && first.__extensionDevExec === 1
      ? first
      : { ok: true, value: first === undefined ? null : first };

  if (result.ok === false) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "eval-failed",
      error: {
        code: "E_EVAL",
        name: result.name || "EvalError",
        message: result.message || "the expression threw",
      },
      hint: "The expression threw inside the tab (run through tabs.executeScript in the content world).",
    });
  }

  return envelope({
    ok: true,
    command: schema.name,
    status: "evaluated",
    value: result.value === undefined ? null : result.value,
    warnings: [
      `Because ${why}, this ran through tabs.executeScript from the background${
        typeof args.tab === "number" ? ` in tab ${args.tab}` : args.url ? ` in the first tab whose url contains ${JSON.stringify(args.url)}` : " in the active tab"
      }: the content script world of the tab, not the page's MAIN world, so globals the page defines are not visible${context === "page" ? ' even though context: "page" was asked' : ""}. An empty string or null here is the content world's reading at call time; if the element renders late, wait and retry.`,
    ],
    hint: "Pass url to pick the tab; the extension needs host permissions for it.",
  });
}

async function evaluateWithoutScripting(
  args: ActArgs & { expression: string },
  browser: string,
  context: string,
): Promise<string> {
  if (context === "content") return contentWorldUnreachable(schema.name, args.projectPath, browser);

  if (!isOneExpression(args.expression)) {
    return notOneExpression(`Because ${noScriptingReason(args.projectPath, browser)}, Firefox evaluates the tab over the debugger protocol`);
  }

  const pick = await geckoTabPick(
    args.projectPath,
    browser,
    { url: args.url, tab: typeof args.tab === "number" ? args.tab : undefined },
    args.timeout,
    schema.name,
  );
  if ("error" in pick) return pick.error;

  const answer = await evaluateInGeckoTab(args, browser, pick.select, `No open tab matches ${pick.label}.`);
  if (answer === null) return noDebuggerForTab(schema.name, args.projectPath, browser, `The expression for ${pick.label}`);

  const parsed = parseFrameObject(answer);
  if (!parsed) return answer;

  addWarning(parsed, overProtocolNote(args.projectPath, browser, pick.label));

  return actFrameJson(parsed);
}

function evalDisabled(): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "eval-disabled",
    error: {
      code: "E_EVAL_DISABLED",
      name: "EvalDisabled",
      message:
        "eval is disabled for this session: it was started without allowEval: true, so no session token exists, and this tool evaluates nothing without one, over the debug port or the relay.",
    },
    hint: "Call extension_dev again with allowEval: true and replace: true (it stops this session first), then extension_eval again. Reads that need no eval still work: extension_dom_snapshot, extension_inspect, extension_logs_read, extension_assert.",
  });
}

/* @invariant WHETHER EVAL IS ALLOWED IS READ FROM WHAT THE SESSION WAS
 * STARTED WITH, NOT FROM A CONTROL CHANNEL THAT IS NOT UP YET. The session
 * token is written once the control channel opens, so a session started
 * with allowEval: true has none while it installs or compiles, and on
 * 2026-11-18 that window answered E_EVAL_DISABLED with a hint to restart
 * with replace: true, which throws away the session about to be ready
 * (ledger 922). A missing token on a session that is still starting is
 * E_SESSION_STARTING; on a live session this server started with
 * allowEval: true it is E_CONTROL_UNAVAILABLE, and both say to wait.
 * E_EVAL_DISABLED is left for a session started without it.
 *
 * "STARTED WITHOUT allowEval" IS SAID ONLY OF A SESSION THAT EXISTS AND
 * WHOSE RECORD LACKS THE GRANT (ledger 945). The sentence was also the
 * answer when no token was found for any other reason: a session started
 * with allowEval: true whose process title could not be told from a
 * stranger's (npm rewrites it, and a starting URL in it read as the binary
 * name), a session that had ended, and a project with no session at all.
 * A record that carries the grant is believed unless its process is gone:
 * a process that cannot be identified is told to wait, a session that
 * ended and a project with none answer E_NO_SESSION, and none of the three
 * is told to replace a session.
 */
function evalNotAllowed(projectPath: string, browser: string): string {
  const starting = startingSession(projectPath, browser);
  if (starting) return sessionStartingEnvelope(schema.name, projectPath, starting);

  const started = findSessionInfo(projectPath, browser);
  const ended = started !== undefined && pidState(started.pid, sessionStart(started)) === "dead";

  if (ended || (!started && !knownSessionBrowsers(projectPath).includes(browser))) {
    return noSessionEnvelope({
      command: schema.name,
      projectPath,
      browser,
      name: "NoSession",
      need: "so there is nothing to evaluate in",
      dev: {
        message: ended
          ? `The ${browser} session this server recorded for this project has ended (pid ${started.pid} is gone), so there is nothing to evaluate in.`
          : `No ${browser} session is known for this project, so there is nothing to evaluate in.`,
        hint: "Call extension_dev with allowEval: true, then extension_wait until it is ready, then extension_eval again.",
      },
    });
  }

  if (started?.allowEval !== true) return evalDisabled();

  return envelope({
    ok: false,
    command: schema.name,
    status: "control-unavailable",
    error: {
      code: "E_CONTROL_UNAVAILABLE",
      name: "EvalTokenPending",
      message: `Nothing was evaluated: this ${browser} session was started with allowEval: true, but its control channel has not written the session token yet, so eval is allowed and not reachable right now.`,
      retry: "safe",
    },
    hint: "Call extension_wait until the session is ready, then extension_eval again; extension_doctor names the leg that is down. The session allows eval: do not replace it.",
  });
}

function noRdpPort(browser: string, miss: RdpPortRead): string {
  return envelope({
    ok: false,
    command: schema.name,
    status: "no-session",
    error: { code: "E_NO_SESSION", name: "NoSession", message: `Nothing was evaluated: this ${browser} session has no debugger (RDP) port to run the expression over.` },
    hint: rdpPortMissingHint(miss),
  });
}

function noDebugPort(projectPath: string, browser: string, protocol: string): string {
  return noSessionEnvelope({
    command: schema.name,
    projectPath,
    browser,
    name: "NoSession",
    need: "so targetId has no browser to ask",
    dev: {
      message: `No live ${browser} session with a debug port (${protocol}) for this project, so targetId has no browser to ask. Start extension_dev and extension_wait for ready.`,
    },
  });
}

/* @invariant A TARGET THAT WENT AWAY ANSWERS THE SAME WAY EVERYWHERE. The
 * screenshot tool promises E_TARGET_NOT_FOUND with the live targets for a
 * targetId that is gone, and the debug port says "Inspected target navigated
 * or closed" for both a closed tab and a tab that merely navigated. Re-listing
 * the targets tells the two apart: gone is the shared refusal, navigated is one
 * retry on the same target with the new url named (ledger 399).
 */
const TARGET_WENT_AWAY = /navigated or closed|No target with given id|Target closed|not attached to an active page|Session with given id not found/i;

/* @invariant AN OVERRIDDEN BROWSER PAGE IS THE EXTENSION'S DOCUMENT. The
 * debug port lists a tab showing a chrome_url_overrides page under the browser
 * url (chrome://bookmarks/), while the document in it is the extension's own
 * page; the hint names the document, read from location.href (ledger 1704).
 */
async function overrideDocumentOf(port: number, targetId: string, shownUrl: string): Promise<string | null> {
  if (!/^chrome:\/\/(newtab|history|bookmarks)\b/.test(shownUrl)) return null;

  const read = await evaluateOnExtensionPage(port, targetId, "location.href", 2_000);

  return read.ok && typeof read.value === "string" && read.value.startsWith("chrome-extension://") ? read.value : null;
}

async function evaluateByTargetId(
  args: ActArgs & { expression: string },
  browser: string,
  targetId: string,
): Promise<string> {
  if (!isChromiumFamily(browser) && !isGeckoFamily(browser)) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        name: "BadRequest",
        message: `${browser} lists no debug-port targets, so targetId cannot pick a page there.`,
      },
      hint: "Pass url instead.",
    });
  }

  if (!evalTokenPresent(args.projectPath, browser)) return evalNotAllowed(args.projectPath, browser);

  if (isGeckoFamily(browser)) {
    if (!isOneExpression(args.expression)) return notOneExpression();

    const resolved = await resolveRdpPort(args.projectPath, browser, { waitMs: 3_000, graceMs: 1_000 });
    if (!resolved?.port) return resolved ? noRdpPort(browser, resolved) : noDebugPort(args.projectPath, browser, "RDP");

    let tabs: RdpTab[];

    try {
      tabs = await rdpListTabs(resolved.port);
    } catch (err) {
      return targetsUnreadable(err instanceof Error ? err.message : String(err));
    }

    if (!findGeckoTab(tabs, targetId)) return targetNotFound(schema.name, targetId, tabs.map(geckoTabRef));

    return (
      (await evaluateInGeckoTab(args, browser, (live) => findGeckoTab(live, targetId), `The tab with targetId ${targetId} closed before the expression ran.`)) ??
      noDebugPort(args.projectPath, browser, "RDP")
    );
  }

  const resolved = await resolveCdpPort(args.projectPath, browser, { timeoutMs: args.timeout });
  if (!resolved) return noDebugPort(args.projectPath, browser, "CDP");

  const discover = async (): Promise<TargetRef[] | { unreadable: string }> => {
    try {
      return (await CDPClient.discoverTargets(resolved.port))
        .filter((t) => !String(t.url ?? "").startsWith("devtools://"))
        .map((t) => ({ targetId: String(t.id), url: String(t.url ?? "") }));
    } catch (err) {
      return { unreadable: err instanceof Error ? err.message : String(err) };
    }
  };

  const live = await discover();
  if ("unreadable" in live) return targetsUnreadable(live.unreadable);

  const target = live.find((t) => t.targetId === targetId);
  if (!target) return devtoolsFrontEndRefusal(schema.name, targetId, await CDPClient.discoverTargets(resolved.port).catch(() => [])) ?? targetNotFound(schema.name, targetId, live, { projectPath: args.projectPath, browser });

  let outcome = await evaluateOnExtensionPage(resolved.port, targetId, args.expression, args.timeout);
  let navigatedTo: string | null = null;

  if (!outcome.ok && !outcome.thrown && !outcome.timedOut && !outcome.paused && TARGET_WENT_AWAY.test(outcome.message)) {
    const again = await discover();
    const still = "unreadable" in again ? undefined : again.find((t) => t.targetId === targetId);

    if (!("unreadable" in again) && !still) return targetNotFound(schema.name, targetId, again, { projectPath: args.projectPath, browser });

    if (still) {
      navigatedTo = still.url;
      outcome = await evaluateOnExtensionPage(resolved.port, targetId, args.expression, args.timeout);
    }
  }

  if (!outcome.ok && outcome.paused) return pausedPageRefusal(outcome.paused);

  const shownUrl = navigatedTo ?? target.url;
  const overrideDocument = outcome.ok || outcome.thrown ? await overrideDocumentOf(resolved.port, targetId, shownUrl) : null;
  const ranIn = overrideDocument
    ? `${shownUrl} (targetId ${targetId}), whose document is the extension's override page ${overrideDocument}: it ran in that extension document, with its chrome.* APIs, through the inspector, which the extension page CSP does not govern`
    : null;

  if (!outcome.ok) {
    return envelope({
      ok: false,
      command: schema.name,
      status: outcome.thrown ? "eval-failed" : outcome.timedOut ? "eval-timeout" : "cdp-failed",
      error: {
        code: outcome.thrown ? "E_EVAL" : "E_CDP",
        name: outcome.thrown ? "EvalError" : "CdpError",
        message: outcome.message,
      },
      ...(navigatedTo !== null ? { value: { targetId, url: navigatedTo, navigated: true } } : {}),
      hint: outcome.thrown
        ? ranIn
          ? `The expression threw inside ${ranIn}.`
          : `The expression threw inside ${navigatedTo ?? target.url} (targetId ${targetId}); it ran over CDP in that target's main world.`
        : navigatedTo !== null
          ? `The tab with targetId ${targetId} navigated while the expression ran (it now shows ${navigatedTo}) and a second attempt after the navigation failed the same way; retry once the page settles, or pass url: "${navigatedTo}".`
          : "The session's debug port refused the call. extension_doctor names why; a target that had gone would have answered E_TARGET_NOT_FOUND with the live targets.",
    });
  }

  return envelope({
    ok: true,
    command: schema.name,
    status: "evaluated",
    value: outcome.value,
    warnings: [
      (await panelPairOf(resolved.port, targetId, () => devtoolsPageUrlOf(args.projectPath, browser)))?.note ?? null,
      outcome.note ?? null,
      navigatedTo !== null
        ? `The tab with targetId ${targetId} navigated while the first attempt ran (it now shows ${navigatedTo}), so the expression was run again after the navigation; this value is from that second run.`
        : null,
    ],
    hint: ranIn
      ? `Evaluated over CDP in ${ranIn}; a promise is awaited before returning.`
      : `Evaluated over CDP in ${navigatedTo ?? target.url} (targetId ${targetId}), the target's main world through the inspector, which neither the page's CSP nor the extension's governs; a promise is awaited before returning.`,
  });
}

function safariPageRoute(projectPath: string, browser: string): SafariPageRoute {
  if (readWebDriverSession(projectPath, browser) !== null) return "window";

  const kind = readSessionReceipt(projectPath, browser).kind;

  return kind === "none" || kind === "build" ? "no-session" : kind === "dev" ? "no-window" : "window";
}

type EvalArgs = ActArgs & { expression: string; until?: EvalUntil; targetId?: string; observe?: boolean | string };

/* @invariant A CALL THAT NAMES A TAB NEVER RUNS IN THE BACKGROUND. url and
 * tab pick a page or content tab, and on Firefox a call with one of them and
 * no context fell to the background default: it evaluated in the generated
 * background page and answered its empty title with no warning. Such a call
 * is a page read on every browser.
 */
export async function handler(asked: EvalArgs): Promise<string> {
  const args: EvalArgs = asked.context || asked.targetId || (!asked.url && asked.tab == null) ? asked : { ...asked, context: "page" };
  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const evaluated = await evaluateAndObserve(args);
  const inBackground = !args.targetId && (args.context ?? resolveDefaultEvalContext(args.projectPath, browser)) === "background";
  const raw = inBackground ? await withSplitWorkerWarning(evaluated, args.projectPath, browser) : evaluated;

  return withoutRepeatedWarnings(withActivationNote(raw, args, browser), args.projectPath, browser);
}

/* @invariant A FIREFOX EVAL NEVER PASSES FOR A PERSON'S INPUT. The CDP
 * evaluations this server runs on Chromium carry userGesture: true; a
 * Firefox evaluation carries no user activation, so a click from eval whose
 * handler wrote to the clipboard was refused with NotAllowedError while the
 * answer said ok and the description promised a user gesture (ledger 1582).
 * On a Gecko session, an expression that clicks, dispatches an event or
 * calls an API that needs activation, or an answer that names a missing
 * activation, says what Firefox refuses without it and that a refusal there
 * is a limit of the test, not an extension bug.
 */
const NEEDS_ACTIVATION = /\.click\s*\(|dispatchEvent\s*\(|clipboard|requestFullscreen|permissions\.request|openPopup|\bwindow\.open\s*\(/;
const ACTIVATION_REFUSED = /user activation|user input handler|NotAllowedError/i;

function withActivationNote(raw: string, args: EvalArgs, browser: string): string {
  if (!isGeckoFamily(browser)) return raw;

  const frame = parseFrameObject(raw);
  if (!frame) return raw;

  const said = `${String(frame.error?.message ?? "")} ${JSON.stringify(frame.value ?? null).slice(0, 4_000)}`;
  if (!NEEDS_ACTIVATION.test(args.expression) && !ACTIVATION_REFUSED.test(said)) return raw;

  addWarning(
    frame,
    `${browser} runs extension_eval with no user activation, so what needs the person's input is refused here: clipboard writes (NotAllowedError), permissions.request, action.openPopup, window.open popups and fullscreen. A click from eval reaches the handler, but such a call inside it fails; that is a limit of this test, not an extension bug, and the person's own press in the browser window shows it working.${popupPermissionClause(args.projectPath, browser)}`,
  );

  return actFrameJson(frame);
}

/* @invariant A WARNING SET IS SAID ONCE, NOT ON EVERY CALL THAT REPEATS IT.
 * Two back-to-back Firefox popup evals answered the same five warnings,
 * about 2.5k characters each time (ledger 1584). When a call's two or more
 * warnings are exactly those of the previous extension_eval call on the same
 * session, they are replaced by one line that says so.
 */
function withoutRepeatedWarnings(raw: string, projectPath: string, browser: string): string {
  const frame = parseFrameObject(raw);
  const warnings = frame && Array.isArray(frame.warnings) ? frame.warnings.filter((w: unknown) => typeof w === "string") : [];
  const key = `${path.resolve(projectPath)}|${browser}|${String(readReadyContract(projectPath, browser)?.runId ?? "")}`;
  const set = warnings.length > 1 ? JSON.stringify(warnings) : "";
  const previous = lastWarnings().get(key);

  lastWarnings().set(key, set);
  if (!frame || !set || previous !== set) return raw;

  frame.warnings = [`The ${warnings.length} warnings are unchanged from the previous extension_eval call on this session, so they are not repeated here.`];

  return actFrameJson(frame);
}

async function evaluateAndObserve(args: EvalArgs): Promise<string> {
  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const outOfReach = args.targetId
    ? null
    : safariContextAskedOutOfReach(schema.name, resolveSessionBrowser(args.projectPath, args.browser).browser, args.context, (browser) =>
        safariPageRoute(args.projectPath, browser),
      );
  if (outOfReach) return outOfReach;

  const raw = withGrantNote(await evaluateAsAsked(args), args);
  const ask = observeAsked(args.observe);
  if (!ask.on) return raw;

  const frame = parseFrameObject(raw);
  if (!frame || frame.ok !== true) return raw;

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const context = args.context ?? resolveDefaultEvalContext(args.projectPath, browser);
  const inTab = (context === "page" || context === "content") && (args.url || args.tab != null);
  const surface = EXTENSION_PAGE_CONTEXTS.includes(context) ? context : undefined;

  await observeAfterAct(
    frame,
    ask,
    {
      projectPath: args.projectPath,
      browser,
      targetId: args.targetId,
      context: args.targetId || inTab ? undefined : (surface ?? "popup"),
      url: inTab ? args.url : undefined,
      tab: inTab ? args.tab : undefined,
      timeout: args.timeout,
    },
    { surfaceDocument, resolveExtensionId },
  );

  return actFrameJson(frame);
}

const WINDOW_GATED = /could not find an active browser window|cannot show popup for an inactive window/i;

const HOST_GATED = /cannot access contents of (?:the page|url)|must request permission to access (?:this|the respective) host/i;

function withGrantNote(raw: string, args: EvalArgs): string {
  const frame = parseFrameObject(raw);
  if (!frame) return raw;

  const said = frame.ok === false ? String(frame.error?.message ?? "") : JSON.stringify(frame.value ?? null).slice(0, 4_000);
  const windowGated = WINDOW_GATED.test(said);
  if (!windowGated && !HOST_GATED.test(said)) return raw;

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const access = hostAccess(args.projectPath, browser);
  const grant = activeTabWithoutClick(args.projectPath, browser, "eval", HOST_GATED.test(said) ? { ...access, covered: false } : access);
  const focus = windowGated
    ? 'chrome.action.openPopup opens only in a focused browser window, and none had the focus: extension_open surface: "popup" opens it without that call.'
    : null;
  const grantSaid = (Array.isArray(frame.warnings) ? frame.warnings : []).some((w: unknown) => /activeTab grant/.test(String(w)));
  if ((!grant || grantSaid) && !focus) return raw;

  if (focus) addWarning(frame, focus);
  if (grant && !grantSaid) addWarning(frame, grant);

  return actFrameJson(frame);
}

async function evaluateAsAsked(args: EvalArgs): Promise<string> {
  const { until, observe: _observe, ...once } = args;
  if (!until) return evaluateOnce(once);

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);

  return evalUntilTruthy(
    schema.name,
    (pollTimeoutMs) => evaluateOnce({ ...once, timeout: pollTimeoutWithin(once.timeout, pollTimeoutMs) }),
    browser,
    args.context,
    until,
    () => {
      const known = findSessionInfo(args.projectPath, browser);

      return known !== undefined && pidState(known.pid, sessionStart(known)) !== "dead";
    },
  );
}

async function evaluateOnce(
  args: ActArgs & { expression: string; targetId?: string },
): Promise<string> {
  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const untokened = geckoSurfaceEvalNotAllowed(args, browser);
  if (untokened !== null) return untokened;

  const ran: RanIn = { copies: await surfaceCopiesOf(args, browser), popupUrl: null };
  const read = await readOpeningIfClosed(
    async () => withResultField((await evaluateInOpenToolbarPopup(args, ran)) ?? (await evaluateRouted(args, browser)), browser),
    surfaceOpening(schema.name, { ...args, browser }),
  );
  const raw = withDocumentRanIn(await viewClosedUnderEval(read, args, browser, ran), ran);
  const named = nameThrowingContext(raw, args.context ?? resolveDefaultEvalContext(args.projectPath, browser), browser);

  return safariContextRefusal(schema.name, named, browser, args.context, safariPageRoute(args.projectPath, browser)) ?? asEvaluated(named);
}

/* @invariant A VIEW THAT CLOSES UNDER ITS OWN EVAL IS NOT A DOWN CONTROL
 * CHANNEL. On Firefox, a popup that ran window.close() took its console
 * actor with it, and the engine's "No such actor for ID: ...consoleActor37"
 * came back as E_CONTROL_UNAVAILABLE with a hint to wait and run the doctor,
 * while the channel was up the whole time (ledger 1846). When the actor gone
 * is the evaluated view's own console or target actor and the extension's
 * background, asked once, counts no such view open, the eval answers that the
 * view closed and no result came back. Any other missing actor, a failed
 * count or a view still counted keeps the engine's answer. From Extension.js
 * 4.4.6 the engine detects the close itself and answers E_TARGET_CLOSED,
 * which answers the same closed view with no count.
 */
const OWN_ACTOR_GONE = /\bNo such actor for ID: ?\S*?\b(?:consoleActor|windowGlobalTarget|frameTarget|browsingContextTarget)\d+\b/;

function openViewsExpression(context: string, document: string): string {
  const api = "(globalThis.browser || globalThis.chrome).extension";
  if (context === "popup") return `${api}.getViews({ type: "popup" }).length`;

  return `${api}.getViews().filter((view) => { try { return view.location.pathname === ${JSON.stringify(`/${document.replace(/^\//, "")}`)}; } catch (error) { return false; } }).length`;
}

function closedUnderEval(what: string, evidence: string, ranIn?: Record<string, string>): string {
  return envelope({
    ok: true,
    command: schema.name,
    status: "evaluated",
    value: { result: null, closed: true, ...(ranIn ? { ranIn } : {}) },
    hint: `The ${what} closed while the expression ran (its console actor went away and ${evidence}), so no result came back: value.result is unknown, not the expression's value. Nothing is wrong with the session; no wait or restart is needed.`,
  });
}

/* @invariant THE CLOSE IS READ FOR THE VIEW THE EXPRESSION RAN IN (ledger
 * 1848). With a tab copy of the surface document open, the eval can run in
 * the copy while the toolbar popup stays open, so a popup count of one says
 * nothing about it. When the tab list read before the eval held copies, a
 * copy gone from the list after the actor vanished is the close. An eval
 * that ran in a tab copy because no popup was open is never answered closed
 * by the popup count, which was zero before it ran.
 */
async function viewClosedUnderEval(raw: string, args: ActArgs & { expression: string; targetId?: string }, browser: string, ran: RanIn): Promise<string> {
  const context = args.context;
  if (!context || args.targetId || args.url || !isGeckoFamily(browser) || !EXTENSION_PAGE_CONTEXTS.includes(context)) return raw;

  const frame = parseFrameObject(raw);
  if (frame?.ok !== false) return raw;

  const view = context.replace("-", " ");
  const copies = ran.copies;

  if (frame.error?.code === "E_TARGET_CLOSED") {
    if (copies && ran.popupUrl === null) {
      const what = context === "popup" ? "tab copy of the popup document" : `tab showing the ${view} document`;
      const url: Record<string, string> = copies.tabs.length === 1 ? { url: String(copies.tabs[0].url ?? "") } : {};

      return closedUnderEval(what, "the engine reports the document gone", { kind: "tab", ...url });
    }

    return closedUnderEval(view, "the engine reports the document gone", ran.popupUrl ? { kind: "popup", url: ran.popupUrl } : undefined);
  }

  if (!OWN_ACTOR_GONE.test(String(frame.error?.message ?? ""))) return raw;

  const document = surfaceDocument(args.projectPath, browser, context);
  if (!document) return raw;

  if (copies && ran.popupUrl === null) {
    const left = await geckoTabCopiesNow(copies);
    const what = context === "popup" ? "tab copy of the popup document" : `tab showing the ${view} document`;
    const url: Record<string, string> = copies.tabs.length === 1 ? { url: String(copies.tabs[0].url ?? "") } : {};

    if (left !== null && left < copies.tabs.length) return closedUnderEval(what, "that tab is gone from the tab list", { kind: "tab", ...url });
    if (context === "popup" && copies.popupViews === 0) return raw;
  }

  const views = parseFrameObject(await engineEvalRun({ ...args, url: undefined, tab: undefined }, browser, "background")(openViewsExpression(context, document)));
  if (views?.ok !== true || views.value !== 0) return raw;

  return closedUnderEval(view, `the extension's background counts no ${view} open`, ran.popupUrl ? { kind: "popup", url: ran.popupUrl } : undefined);
}

type RanIn = { copies: GeckoSurfaceCopies | null; popupUrl: string | null };

/* @invariant A FIREFOX EXTENSION-PAGE EVAL WITH NO EVAL TOKEN IS REFUSED
 * BY THIS SERVER BEFORE ANYTHING IS READ OR SENT (ledger 1851). The surface
 * contexts went to the engine relay unchecked, so a session started without
 * allowEval answered the engine's E_EVAL_REFUSED with a doctor hint instead
 * of E_EVAL_DISABLED and its restart hint, after a tab list and a popup view
 * count it could not use. The check is the one the CDP and targetId routes
 * make, and it reads no engine answer, so no other engine refusal is renamed.
 */
function geckoSurfaceEvalNotAllowed(args: ActArgs & { targetId?: string }, browser: string): string | null {
  const context = args.context;
  if (!context || args.targetId || !isGeckoFamily(browser) || !EXTENSION_PAGE_CONTEXTS.includes(context)) return null;

  return evalTokenPresent(args.projectPath, browser) ? null : evalNotAllowed(args.projectPath, browser);
}

async function surfaceCopiesOf(args: ActArgs & { targetId?: string }, browser: string): Promise<GeckoSurfaceCopies | null> {
  const context = args.context;
  if (!context || args.targetId || args.url || !isGeckoFamily(browser) || !EXTENSION_PAGE_CONTEXTS.includes(context)) return null;

  const document = surfaceDocument(args.projectPath, browser, context);

  return document ? geckoSurfaceCopies(args.projectPath, browser, context, document) : null;
}

/* @invariant A PRODUCTION FIREFOX SESSION READS ITS TOOLBAR POPUP. The
 * build carries no page relay, and the answer called the popup window
 * unreachable, while the add-on's own debugger target announces that
 * document. It is evaluated there, and a popup that is not open answers
 * no-target, so the read opens it as it does on a dev session.
 */
async function evaluateInPopupWithoutRelay(
  args: ActArgs & { expression: string },
  browser: string,
  document: string,
  raw: string,
): Promise<string | null> {
  if (!isGeckoFamily(browser) || !productionSessionCommand(args.projectPath, browser)) return null;
  if (parseFrameObject(raw)?.error?.code !== "E_EXTENSION_PAGE_UNREACHABLE") return null;

  const popup = await geckoPopupWithoutCopies(args.projectPath, browser, document);
  if (!popup) return null;
  if (!isOneExpression(args.expression)) return notOneExpression();

  const routed = await evaluateInToolbarPopup(popup, protocolExpression(args.expression), args.timeout ?? 10_000);
  if ("thrown" in routed) return null;

  if (!routed.outcome.ok && !routed.url) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "no-target",
      error: { code: "E_NO_TARGET", name: "NoTarget", message: `The popup (${document}) is not open.` },
      hint: 'Open it with extension_open surface: "popup", then repeat this call.',
    });
  }

  return protocolAnswer(routed.outcome, [], "No toolbar popup is open.");
}

async function evaluateInOpenToolbarPopup(args: ActArgs & { expression: string }, ran: RanIn): Promise<string | null> {
  const copies = ran.copies;
  if (!copies || copies.context !== "popup" || !copies.popupViews || !isOneExpression(args.expression)) return null;
  if (!evalTokenPresent(args.projectPath, resolveSessionBrowser(args.projectPath, args.browser).browser)) return null;

  const routed = await evaluateInToolbarPopup(copies, protocolExpression(args.expression), args.timeout ?? 10_000);

  if ("thrown" in routed) {
    ran.popupUrl = routed.url;

    return envelope({
      ok: false,
      command: schema.name,
      status: "rdp-failed",
      error: {
        code: "E_RDP",
        name: "RdpFailed",
        message: `The Firefox debugger stopped answering while evaluating in the toolbar popup: ${routed.thrown}`,
        retry: "after-read",
      },
      hint: "The expression may have run in part; read the popup's state before repeating it. extension_doctor says whether the browser is still up.",
    });
  }

  if (!routed.outcome.ok && (routed.outcome.name === "TargetNotFound" || routed.outcome.name === "Unsupported")) return null;

  ran.popupUrl = routed.url;

  return protocolAnswer(routed.outcome, [], "No toolbar popup is open.");
}

function tabCopies(count: number, capital = false): string {
  return count === 1 ? `${capital ? "A" : "a"} tab copy` : `${count} tab copies`;
}

/* @invariant value.ranIn IS NAMED WHATEVER THE RESULT'S TYPE (ledger 1850).
 * A scalar or a list result is still the bare value here, put under
 * value.result only by the server stamp, so ranIn was set on objects alone
 * and 1+1 lost it. Such a value is put under value.result beside ranIn here.
 */
function withDocumentRanIn(raw: string, ran: RanIn): string {
  const copies = ran.copies;
  if (!copies) return raw;

  const frame = parseFrameObject(raw);
  if (!frame || frame.value?.closed === true || (frame.ok !== true && frame.error?.code !== "E_EVAL")) return raw;

  const count = copies.tabs.length;
  const one = count === 1 ? String(copies.tabs[0].url ?? "") : null;

  const named = (ranIn: Record<string, string>) => {
    if (frame.ok !== true) return;

    const value = frame.value;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) value.ranIn = ranIn;
    else frame.value = { result: value ?? null, ranIn };
  };

  if (copies.context !== "popup") {
    if (count < 2) return raw;

    addWarning(frame, `${count} tabs show ${copies.document}; the engine evaluated in one of them and does not say which.`);
  } else if (ran.popupUrl !== null) {
    named({ kind: "popup", url: ran.popupUrl });
    addWarning(frame, `${tabCopies(count, true)} of the popup document ${count === 1 ? "is" : "are"} also open; context: "popup" ran in the toolbar popup.`);
  } else if (copies.popupViews === 0) {
    named({ kind: "tab", ...(one ? { url: one } : {}) });
    addWarning(frame, `No toolbar popup is open, so this ran in ${count === 1 ? "the tab copy" : `one of ${count} tab copies`} of the popup document; window.close() there closes that tab.`);
  } else {
    const shown = copies.popupViews
      ? `The toolbar popup and ${tabCopies(count)} show ${copies.document}`
      : `${tabCopies(count, true)} of ${copies.document} ${count === 1 ? "is" : "are"} open and the toolbar popup could not be counted`;

    addWarning(frame, `${shown}; the engine evaluated in one of these documents and does not say which. Close the tab copy to evaluate in the toolbar popup.`);
  }

  return actFrameJson(frame);
}

/* @invariant ONE EVALUATION ANSWERS ONE SUCCESS STATUS, "evaluated",
 * WHATEVER ROUTE RAN IT (ledger 1828). The CDP routes answered "evaluated"
 * while the engine relay and the Firefox tab route answered "ok", so an
 * agent branching on status had to know the transport. until keeps its own
 * "condition-met", which answers a poll, not one evaluation.
 */
function asEvaluated(raw: string): string {
  const frame = parseFrameObject(raw);
  if (!frame || frame.ok !== true || frame.status === "evaluated") return raw;

  frame.status = "evaluated";

  return actFrameJson(frame);
}

/* @invariant AN EVAL ANSWER CARRIES WHAT THE EXPRESSION RETURNED AS
 * value.result, WHATEVER ITS TYPE. A string or a number moved under
 * value.result beside the server stamp, while an object's keys were spread
 * beside value.server, so a returned { server: 1 } hid the stamp and an agent
 * had to guess which shape it got (ledger 1695). An object or a null result
 * is put under value.result here; a scalar or a list is put there by the
 * stamp. Nothing else of the result is copied beside it.
 */
function withResultField(raw: string, browser: string): string {
  const frame = parseFrameObject(raw);
  if (!frame || frame.ok !== true) return raw;

  const value = frame.value;
  const plainObject = value !== null && typeof value === "object" && !Array.isArray(value);
  if (value !== null && value !== undefined && !plainObject) return raw;
  if (plainObject && WEBKIT_FAMILY.has(browser) && value.context === "page" && value.browser === browser && "result" in value) return raw;

  if (!plainObject) {
    frame.value = { result: null };

    return actFrameJson(frame);
  }

  frame.value = { result: value };

  return actFrameJson(frame);
}

const BLAMES_THE_PAGE = /threw inside the page/i;

/* @invariant AN EXPRESSION THAT THREW IS BLAMED ON THE CONTEXT IT RAN IN.
 * The engine's E_EVAL hint says "threw inside the page" whatever the
 * context, so a background eval whose tabs.executeScript call Firefox
 * refused for want of host access read as a page error and as the
 * expression's own fault (ledger 1540). Outside the page and content
 * contexts the hint names the context that threw, and a host-access refusal
 * is named as that, with the activeTab grant's lifetime.
 */
function nameThrowingContext(raw: string, context: string, browser: string): string {
  if (context === "page" || context === "content") return raw;

  const frame = parseFrameObject(raw);
  if (!frame || frame.ok !== false || frame.error?.code !== "E_EVAL") return raw;
  if (typeof frame.hint === "string" && !BLAMES_THE_PAGE.test(frame.hint)) return raw;

  const where = contextWords(context);
  const message = String(frame.error?.message ?? "");

  frame.hint = HOST_ACCESS_REFUSED.test(message)
    ? `The expression ran in ${where}, not in a page, and a browser API call in it was refused: ${hostAccessCause(browser)}`
    : `The expression threw in ${where}, not in a page. Check the expression itself.`;

  return actFrameJson(frame);
}

function declaresNoBackground(projectPath: string, browser: string): boolean {
  const read = readBuiltManifest(projectPath, browser);
  if (!read) return false;

  const background = read.manifest.background as Record<string, unknown> | undefined;
  if (!background || typeof background !== "object") return true;

  const scripts = background.scripts;

  return !background.service_worker && !background.page && !(Array.isArray(scripts) && scripts.length > 0);
}

function noBackground(projectPath: string, browser: string): string {
  const declared = declaredSurfaces(projectPath, browser) ?? [];
  const read = readBuiltManifest(projectPath, browser);
  const contentScripts = Array.isArray(read?.manifest.content_scripts) && read.manifest.content_scripts.length > 0;
  const steps = [
    ...declared.map((surface) => `context: "${surface}"`),
    ...(contentScripts ? ['context: "content" with the url of a page its content scripts match'] : []),
    'context: "page" with a url',
  ];

  return envelope({
    ok: false,
    command: schema.name,
    status: "no-surface",
    error: {
      code: "E_NO_SURFACE_DOCUMENT",
      name: "NoSurfaceDocument",
      message: "This extension declares no background: nothing in its manifest sets background.service_worker, background.scripts or background.page, so there is no background to evaluate in.",
    },
    hint: `Evaluate where the extension runs instead: ${steps.join(", or ")}. To add a background, set background.service_worker in the manifest and rebuild.`,
  });
}

async function evaluateRouted(
  args: ActArgs & { expression: string; targetId?: string },
  browser: string,
): Promise<string> {
  if (args.targetId) return evaluateByTargetId(args, browser, args.targetId);

  if (WEBKIT_FAMILY.has(browser) && (args.context === "page" || !args.context)) {
    const info = readWebDriverSession(args.projectPath, browser);
    if (info) return evaluateOnWebKitPage(args, browser, info, !args.context);
  }

  const defaulted =
    !args.context &&
    resolveDefaultEvalContext(args.projectPath, browser) === "page";
  const context = defaulted ? "page" : args.context;

  if (context === "background" && declaresNoBackground(args.projectPath, browser)) return noBackground(args.projectPath, browser);

  const tokenPresent = evalTokenPresent(args.projectPath, browser);

  if (wantsExtensionPageOverCdp(args.projectPath, browser, context, args.url) && (tokenPresent || context !== "content")) {
    if (!tokenPresent) return evalNotAllowed(args.projectPath, browser);

    const resolved = await resolveCdpPort(args.projectPath, browser, { timeoutMs: args.timeout });

    if (resolved) {
      const overCdp = await evaluateOnChromiumExtensionPage(
        args,
        browser,
        context as string,
        resolved,
      );
      if (overCdp !== RELAY_INSTEAD) return overCdp;
    }
  }

  if (context === "page" && isExtensionUrl(args.url)) {
    const surface = surfaceForExtensionUrl(
      args.projectPath,
      browser,
      args.url as string,
    );

    if (surface) {
      const raw = await evaluateExtensionPageOverProtocol(
        args,
        browser,
        (tabs) => geckoDocumentTab(tabs, surface.document),
        args.url as string,
        await evaluateThroughRelay(
          { ...args, url: undefined, tab: undefined },
          browser,
          surface.context,
        ),
      );
      const parsed = parseFrameObject(raw);

      if (parsed) {
        addWarning(
          parsed,
          `${args.url} is the extension's own ${surface.context} document (${surface.document}), which script injection cannot reach on any engine, so this evaluated through the ${surface.context} surface relay. Pass context: "${surface.context}" directly next time.`,
        );

        return actFrameJson(parsed);
      }

      return raw;
    }

    if (isGeckoFamily(browser)) {
      if (!isOneExpression(args.expression)) return notOneExpression();

      const url = args.url as string;
      const overProtocol = await evaluateInGeckoTab(
        args,
        browser,
        (tabs) => tabs.find((tab) => sameDocumentUrl(tab.url, url)),
        `No open tab shows ${url}.`,
      );
      if (overProtocol !== null) return overProtocol;
    }

    const declared = declaredSurfaces(args.projectPath, browser) ?? [];

    return envelope({
      ok: false,
      command: schema.name,
      status: "no-surface",
      error: {
        code: "E_NO_SURFACE_DOCUMENT",
        name: "NoSurfaceDocument",
        message: `${args.url} is a page inside the extension, which script injection cannot reach, and it matches none of the surface documents the manifest declares${declared.length ? ` (${declared.join(", ")})` : ""}.`,
      },
      hint: declared.length
        ? `Evaluate in a declared surface with context: "${declared[0]}" (a closed one is opened first), or read a web page by url.`
        : "Declare the page as a surface in the manifest (action.default_popup, options_ui.page, sidebar_action.default_panel or chrome_url_overrides) and rebuild.",
    });
  }

  if (context && EXTENSION_PAGE_CONTEXTS.includes(context)) {
    const document = surfaceDocument(args.projectPath, browser, context);
    const relayed = await evaluateThroughRelay(args, browser, context);
    if (!document) return relayed;

    const overProtocol = await evaluateExtensionPageOverProtocol(
      args,
      browser,
      (tabs) => geckoDocumentTab(tabs, document),
      `the ${context} document (${document})`,
      relayed,
    );

    return context === "popup" ? ((await evaluateInPopupWithoutRelay(args, browser, document, overProtocol)) ?? overProtocol) : overProtocol;
  }

  const run = engineEvalRun(args, browser, context);
  const inTab = context === "page" || context === "content";
  const engine = inTab
    ? await settleThroughEngine(
        { ...args, context },
        context === "page" ? "the tab's page world" : "the tab's content-script world",
        run,
      )
    : { settled: false, answer: await run(protocolExpression(args.expression)) };
  const raw = engine.answer;

  if (!engine.settled) {
    const extensionTab = await evaluateExtensionTabBeforeInjection(args, browser, context, raw);
    if (extensionTab !== null) return extensionTab;

    const overDebugPort = await evaluateChromiumPageOverDebugPort(args, browser, context, raw);
    if (overDebugPort !== null) return overDebugPort;

    const mv2Fallback = await evaluateThroughExecuteScript(args, browser, context, raw);
    if (mv2Fallback !== null) return mv2Fallback;

    const pastSiteCsp = await evaluatePagePastSiteCsp(args, browser, context, raw);
    if (pastSiteCsp !== null) return pastSiteCsp;

    const pastHostAccess = await evaluatePagePastHostAccess(args, browser, context, raw);
    if (pastHostAccess !== null) return pastHostAccess;

    if (backgroundRouteRefusedStatements(args, browser, context, raw)) {
      return notOneExpression(undefined, args.expression);
    }

    const cspRefusal = explainCspRefusal(raw, context, browser, args.projectPath);
    if (cspRefusal !== null) return cspRefusal;

    const trustedTypes = parseFrameObject(raw);

    if (
      trustedTypes?.ok === false &&
      TRUSTED_TYPES_REFUSAL.test(String(trustedTypes.error?.message ?? ""))
    ) {
      trustedTypes.hint =
        "This site enforces Trusted Types, which refuse a string evaluated inside the page. Pass url so the tab is evaluated over CDP (the inspector path the policy does not govern), or use context: \"content\" for a DOM read from the extension's isolated world.";

      return actFrameJson(trustedTypes);
    }

    const notCloneable = notCloneableRefusal(raw);
    if (notCloneable !== null) return notCloneable;

    if (context === "page" && args.url && mayNameExtensionTab(args.url)) {
      const url = args.url;
      const overProtocol = await evaluateExtensionPageOverProtocol(
        args,
        browser,
        (tabs) => geckoExtensionTabByUrl(tabs, url),
        url,
        raw,
        namesExtensionDocument(args.projectPath, browser, url),
        (tabs) => geckoExtensionTabsByUrl(tabs, url),
      );
      if (overProtocol !== raw) return overProtocol;

      const bareDocument = bareExtensionDocument(args.projectPath, browser, url);
      const base = bareDocument && isGeckoFamily(browser) ? await resolveBridgeBaseUrl(args.projectPath, browser, args.timeout) : null;
      if (base) return evaluateRouted({ ...args, context, url: `${base}${bareDocument}` }, browser);
    }
  }

  if (args.context === "content") {
    try {
      const parsed = JSON.parse(raw);

      if (parsed?.ok === true && (parsed.value === null || parsed.value === undefined)) {
        addWarning(
          parsed,
          "On Extension.js >= 4.0.14 a failed injection errors explicitly, so this null is the expression's real result. On OLDER engines (bug 61) it could mean the injection never ran; if this result looks wrong, check the engine version with extension_doctor, or verify with extension_logs_read or context:'page'.",
        );

        return actFrameJson(parsed);
      }
    } catch {
    }
  }

  if (defaulted) {
    try {
      const parsed = JSON.parse(raw);

      if (parsed && typeof parsed === "object") {
        addWarning(
          parsed,
          'No context given: defaulted to "page" (the active tab). Pass context: "background" to evaluate in the service worker, which this tool reaches over the debug port.',
        );

        const code =
          typeof parsed.error?.code === "string" ? parsed.error.code : "";
        const named = code === "E_PAGE_NOT_SCRIPTABLE" || code === "E_EXTENSION_PAGE_UNREACHABLE";
        const unreachable =
          !named &&
          (code === "E_TARGET_NOT_FOUND" ||
            /cannot access|chrome-extension:\/\/|chrome:\/\/|no active tab|missing host permission/i.test(
              JSON.stringify(parsed.error ?? ""),
            ));

        if (parsed.ok === false && unreachable) {
          parsed.hint =
            "The active tab could not be reached: it is a browser or extension page, a site outside the extension's host permissions, or there is no active tab. Navigate the dev browser to a page the extension may script, or pass url (match pattern) or tab to pick one; extension_dom_snapshot with listTabs: true lists open tabs.";
        }

        return actFrameJson(parsed);
      }
    } catch {
    }
  }

  return raw;
}
