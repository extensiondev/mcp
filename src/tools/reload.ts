// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";

import {
  CALL_TIMEOUT,
  SESSION_BROWSER,
  SESSION_PROJECT_PATH,
} from "../lib/common-schema";
import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { actFrameJson, runActVerb, commonFlags, type ActArgs } from "../lib/act";
import { listBridgeTabs } from "../lib/bridge-tab-list";
import { parseFrameObject } from "../lib/frame-json";
import { observeAfterAct, observeAsked, OBSERVE_PROPERTY } from "../lib/observe-surface";
import { resolveExtensionId, surfaceDocument } from "./open";
import { withSplitWorkerWarning } from "../lib/split-worker";
import { readExecutorStamp, watchExecutorReattach } from "../lib/executor-stamp";
import { readyContractPath } from "../lib/session-paths";
import { COPY_IS_FIXED_LINE } from "../lib/start-answer";
import {
  ambiguousSessionRefusal,
  resolveSessionBrowser,
} from "../lib/session-browser";
import { ruleDuration } from "../lib/time-rule";

export const schema = {
  name: "extension_reload",
  description:
    `Reload a running session's background or one tab over the control channel (allowControl); answers once it is back. extension_wait waits for the rebuild after an edit; extension_dev and extension_start launch, extension_open opens a surface, extension_stop ends the session. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      context: {
        type: "string",
        enum: ["background", "content", "page"],
        default: "background",
        description: "Background, or a content or page tab.",
      },
      tab: { type: "number", description: "content/page: the tab id." },
      observe: OBSERVE_PROPERTY,
      browser: SESSION_BROWSER,
      timeout: CALL_TIMEOUT,
    },
    required: ["projectPath"],
  },
};

const REATTACH_BUDGET_CEILING_MS = 5_000;

function productionCopy(projectPath: string, browser: string): string | null {
  try {
    const contract = JSON.parse(fs.readFileSync(readyContractPath(projectPath, browser), "utf8")) as { command?: unknown; distPath?: unknown };
    if (contract.command !== "start" && contract.command !== "preview") return null;

    return typeof contract.distPath === "string" && contract.distPath ? contract.distPath : `dist/extension-js/${browser}/controlled`;
  } catch {
    return null;
  }
}

type ReloadArgs = ActArgs & { observe?: boolean | string };

export async function handler(args: ReloadArgs): Promise<string> {
  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const reloaded = await reloadOnce(args, browser);
  const raw = (args.context ?? "background") === "background" ? await withSplitWorkerWarning(reloaded, args.projectPath, browser) : reloaded;
  const ask = observeAsked(args.observe);
  if (!ask.on) return raw;

  const frame = parseFrameObject(raw);
  if (!frame || frame.ok !== true) return raw;

  const background = (args.context ?? "background") === "background";

  await observeAfterAct(
    frame,
    ask,
    {
      projectPath: args.projectPath,
      browser,
      context: background ? "popup" : undefined,
      tab: background ? undefined : args.tab ?? (typeof frame.value?.reloaded === "number" ? frame.value.reloaded : undefined),
      timeout: args.timeout,
    },
    { surfaceDocument, resolveExtensionId },
  );

  return actFrameJson(frame);
}

async function namePickedTab(raw: string, args: ReloadArgs, browser: string): Promise<string> {
  const frame = parseFrameObject(raw);
  const id = frame?.ok === true ? (frame.value as { reloaded?: unknown } | null)?.reloaded : undefined;
  if (!frame || typeof id !== "number") return raw;

  const listed = await listBridgeTabs(args.projectPath, browser, args.timeout, schema.name);
  const tab = "tabs" in listed ? listed.tabs.find((t) => t.tabId === id) : undefined;
  if (!tab) return raw;

  frame.value = { ...(frame.value as object), url: tab.url, title: tab.title };
  const said = `No tab was given, so ${tab.active === false ? "tab" : "the active tab"} ${id} was reloaded: ${tab.url}.`;
  frame.hint = typeof frame.hint === "string" && frame.hint ? `${said} ${frame.hint}` : said;

  return actFrameJson(frame);
}

async function reloadOnce(args: ReloadArgs, browser: string): Promise<string> {
  const before = readExecutorStamp(args.projectPath, browser);
  const raw = await runActVerb(
    ["reload", args.projectPath, ...commonFlags({ ...args, browser })],
    args.projectPath,
    args.timeout,
    schema.name,
  );

  if ((args.context ?? "background") !== "background") return args.tab == null ? await namePickedTab(raw, args, browser) : raw;

  let frame: any;

  try {
    frame = JSON.parse(raw);
  } catch {
    return raw;
  }

  if (!frame || frame.ok !== true || frame.value?.reloading !== true) return raw;

  const budgetMs = Math.min(args.timeout ?? REATTACH_BUDGET_CEILING_MS, REATTACH_BUDGET_CEILING_MS);
  const watch = await watchExecutorReattach(args.projectPath, browser, before, budgetMs);
  const warnings: string[] = Array.isArray(frame.warnings) ? frame.warnings : [];
  const value = { ...frame.value, reattached: watch.outcome === "reattached", reattachWatch: watch.outcome, reattachedMs: watch.waitedMs };

  if (watch.outcome === "reattached") {
    frame.value = { ...value, ...(watch.detachedAt ? { detachedAt: watch.detachedAt } : {}), reattachedAt: watch.reattachedAt };
    frame.hint = `ready.json stamped the executor ${watch.detachedAt ? `detached at ${watch.detachedAt} and ` : ""}attached again ${ruleDuration(watch.waitedMs, { sentence: true })} after the engine answered reloading, so the new background is connected to the dev server and the next read meets it.`;
  } else if (watch.outcome === "still-detached") {
    frame.status = "reloading";
    frame.value = { ...value, detachedAt: watch.detachedAt };
    warnings.push(
      `The engine answered reloading and ready.json stamped the executor detached at ${watch.detachedAt}, but it had not attached again ${ruleDuration(watch.waitedMs, { sentence: true })} later: the new background has not connected to the dev server. Until ready.json reads runtime "attached", extension_assert answers inconclusive and reads refuse; extension_logs_read (context: ["background"]) shows what the new background wrote meanwhile.`,
    );
  } else if (watch.outcome === "unobserved") {
    frame.value = { ...value, reattached: null };
    warnings.push(
      `The engine answered reloading, but ready.json did not change in the ${ruleDuration(watch.waitedMs, { sentence: true })} this server watched it (runtime still "${before?.runtime ?? "unstated"}", ts unchanged): no detach or reattach was stamped, so whether the background restarted is unknown. The old background may still be running.`,
    );
  } else {
    frame.value = { ...value, reattached: null };
    warnings.push(
      `The engine answered reloading, but this server could not read ready.json for ${browser} before the call, so the reattach was not watched; the next read may meet the gap between the old background and the new one.`,
    );
  }

  const copy = productionCopy(args.projectPath, browser);

  if (copy) {
    frame.value = { ...frame.value, reloadedCopy: copy, copyRefreshed: false };
    warnings.push(`This is an extension_start session, so the reload ran the copy at ${copy}. ${COPY_IS_FIXED_LINE} For UI iteration with a person watching, extension_dev rebuilds and reloads in place without closing the window.`);
  }

  frame.warnings = warnings;

  return actFrameJson(frame);
}
