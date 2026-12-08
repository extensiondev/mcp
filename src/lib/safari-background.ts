// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { WEBKIT_FAMILY } from "./browser-family";
import { matchPatternCovers } from "./match-patterns";
import { declaredContentScripts, readBuiltManifest } from "./project-manifest";
import { readyContractPath } from "./session-paths";
import { requestSafariWebDriverSession, SAFARI_SESSION_REQUEST_WAIT_MS } from "./safari-webdriver-request";
import {
  readWebDriverSession,
  readWebDriverUnavailableReason,
  WebDriverClient,
  webdriverSessionEnded,
} from "./webdriver";
import { cutAt } from "./linear-text";
import { ruleDuration, ruleIsRelative, ruleMoment, ruleRelative } from "./time-rule";

import type { ReadyContract } from "./types";

export const SAFARI_WAKE_WAIT_MS = 8_000;

export const SAFARI_BACKGROUND_UNLOAD =
  "Safari unloads an idle background page 30s after its last event, and it comes back on the next extension event, not on its own";

export interface SafariWakeOutcome {
  woke: boolean;
  attempted: boolean;
  how: string;
  waitedMs: number;
}

export type WakePlan = { action: "refresh" | "navigate"; url: string };

const WEB_PAGE = /^https?:\/\//i;

export function safariExecutorUnavailable(frame: any, browser: string | undefined): boolean {
  if (!browser || !WEBKIT_FAMILY.has(browser) || !frame || frame.ok !== false) return false;

  const code = typeof frame.error?.code === "string" ? frame.error.code : "";

  return code === "E_CONTROL_UNAVAILABLE" || /no executor connected/i.test(String(frame.error?.message ?? ""));
}

export function wakeUrlFromMatchPattern(pattern: string): string | null {
  const found = /^(\*|https?):\/\/([^/]+)(\/.*)?$/.exec(pattern.trim());
  if (!found) return null;

  const host = found[2] === "*" ? null : found[2].replace(/^\*\./, "");
  if (!host || host.includes("*")) return null;

  const scheme = found[1] === "*" ? "https" : found[1];
  const path = cutAt(found[3] ?? "/", "*");

  return `${scheme}://${host}${path || "/"}`;
}

export function wakePlan(patterns: string[], current: string | null): WakePlan | null {
  const onWebPage = current !== null && WEB_PAGE.test(current);

  if (onWebPage && patterns.some((p) => p === "<all_urls>" || matchPatternCovers(p, current))) {
    return { action: "refresh", url: current };
  }

  for (const pattern of patterns) {
    const url = wakeUrlFromMatchPattern(pattern);
    if (url) return { action: "navigate", url };
  }

  return patterns.includes("<all_urls>") ? { action: "navigate", url: "https://example.com/" } : null;
}

function readContract(projectPath: string, browser: string): ReadyContract | null {
  try {
    return JSON.parse(fs.readFileSync(readyContractPath(projectPath, browser), "utf8")) as ReadyContract;
  } catch {
    return null;
  }
}

function executorAttached(contract: ReadyContract | null): boolean {
  if (!contract) return false;
  if (contract.runtime === "attached") return true;
  if (typeof contract.executorAttachedAt !== "string") return false;

  return typeof contract.executorDetachedAt !== "string" || contract.executorAttachedAt > contract.executorDetachedAt;
}

function everAttached(contract: ReadyContract | null): boolean {
  return contract?.runtime === "attached" || typeof contract?.executorAttachedAt === "string";
}

function contentScriptPatterns(projectPath: string, browser: string): string[] {
  const built = readBuiltManifest(projectPath, browser);

  return built ? declaredContentScripts(built.manifest).flatMap((script) => script.matches) : [];
}

async function liveSession(
  projectPath: string,
  browser: string,
  sessionWaitMs: number,
): Promise<{ client: WebDriverClient; current: string | null; renewed: string | null } | { client: null; how: string }> {
  let info = readWebDriverSession(projectPath, browser);
  let renewed: string | null = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (info) {
      const client = new WebDriverClient(info);

      try {
        return { client, current: await client.currentUrl(), renewed };
      } catch (error) {
        if (!webdriverSessionEnded(error)) return { client, current: null, renewed };
      }
    }

    if (attempt === 1) break;

    const gone = info
      ? `the dev session's WebDriver session ${info.sessionId} has ended`
      : "ready.json records no safaridriver session for this run";
    const asked = await requestSafariWebDriverSession(projectPath, browser, info, sessionWaitMs);

    if (!asked.info) return { client: null, how: `${gone}, so this server has no window to send the extension an event through; it ${asked.how}` };

    info = asked.info;
    renewed = asked.how;
  }

  return { client: null, how: "the new WebDriver session ended as soon as it opened, so the automation window cannot be driven" };
}

export async function wakeSafariBackground(
  projectPath: string,
  browser: string,
  waitMs: number,
  sessionWaitMs: number = SAFARI_SESSION_REQUEST_WAIT_MS,
): Promise<SafariWakeOutcome> {
  const before = readContract(projectPath, browser);

  if (executorAttached(before)) {
    return { woke: true, attempted: false, how: "the executor attached again on its own before this server sent an event", waitedMs: 0 };
  }

  const session = await liveSession(projectPath, browser, sessionWaitMs);

  if (!session.client) return { woke: false, attempted: false, how: session.how, waitedMs: 0 };

  const { client, current } = session;

  const plan = wakePlan(contentScriptPatterns(projectPath, browser), current);

  if (!plan) {
    return {
      woke: false,
      attempted: false,
      how: "the built manifest declares no content script match this server can send the automation window to, and the extension's own Safari page address is not recorded",
      waitedMs: 0,
    };
  }

  const did = (session.renewed ? `${session.renewed}, then ` : "") + (plan.action === "refresh"
    ? `reloaded ${plan.url} in the automation window so its content script runs again`
    : `sent the automation window to ${plan.url}, a page its content script matches`);

  try {
    if (plan.action === "refresh") await client.refresh();
    else await client.navigate(plan.url);
  } catch (error) {
    return {
      woke: false,
      attempted: true,
      how: `the automation window could not be sent to ${plan.url} (${error instanceof Error ? error.message : String(error)})`,
      waitedMs: 0,
    };
  }

  const started = Date.now();

  while (Date.now() - started < waitMs) {
    if (executorAttached(readContract(projectPath, browser))) {
      return { woke: true, attempted: true, how: did, waitedMs: Date.now() - started };
    }

    await sleep(250);
  }

  return {
    woke: false,
    attempted: true,
    how: `${did}, and the executor had not attached${everAttached(before) ? " again" : ""} ${ruleDuration(waitMs, { sentence: true })} later`,
    waitedMs: Date.now() - started,
  };
}

export function safariBackgroundUnavailableMessage(
  contract: ReadyContract | null,
  wake: SafariWakeOutcome,
): string {
  const tried = wake.attempted
    ? `This call tried once to wake it: it ${wake.how}, so it answers unavailable (woke: ${wake.woke}).`
    : `This call could not wake it: ${wake.how} (woke: false).`;

  if (!everAttached(contract)) return `No executor connected: the extension's background has not attached yet in this session. ${tried}`;

  const detachedAt = typeof contract?.executorDetachedAt === "string" ? contract.executorDetachedAt : null;
  const at = detachedAt ? new Date(detachedAt) : null;
  const known = at && !Number.isNaN(at.getTime()) ? at : null;
  const ago = known && ruleIsRelative(known) ? `, ${ruleRelative(known, new Date(), { sentence: true })}` : "";
  const when = known ? ` (its executor detached at ${ruleMoment(known)}${ago})` : detachedAt ? ` (its executor detached at ${detachedAt})` : "";

  return `No executor connected: the extension's background page is unloaded${when}. ${SAFARI_BACKGROUND_UNLOAD}. ${tried}`;
}

export function safariNoWindowWakeHint(reason: string | null): string {
  const why = reason
    ? `This run has no WebDriver window (${reason})`
    : "ready.json names no safaridriver session for this run";

  return `${why}, so no tool can send the automation window anywhere: extension_open url and extension_eval context "page" drive that same window and refuse the same way. Wake the extension by hand and read within 30s of it: click its toolbar button, or open a page its content script matches in Safari yourself; extension_wait answers ready once it connects. Restart with extension_dev and replace: true to get a WebDriver window back, since the session asks for one only at launch.`;
}

export const SAFARI_NEVER_ATTACHED_HINT =
  'Call extension_wait until it answers ready, then call this tool again; if it stays unattached, the extension_wait answer names what blocks it. extension_eval context "page" with a url needs no background on Safari.';

export function safariBackgroundWakeHint(): string {
  return 'Wake the extension with an event it listens to and read within 30s of it: extension_open url with a page its content script matches (the automation window navigates there and the content script\'s first message brings the background back), a page you open in Safari yourself, or a click on its toolbar button. When it connects, ready.json stamps executorAttachedAt again and extension_wait answers ready. extension_eval context "page" with a url needs no background on Safari: it runs over the automation window\'s WebDriver session.';
}

function wokeWarning(wake: SafariWakeOutcome): string {
  return `The extension's background page was unloaded (${SAFARI_BACKGROUND_UNLOAD}); this call ${wake.how}${wake.attempted ? ` and the executor attached again ${ruleDuration(wake.waitedMs, { sentence: true })} later` : ""}, then ran again (woke: true).`;
}

export async function answerAfterSafariWake(
  frame: any,
  projectPath: string,
  browser: string,
  rerun: () => Promise<any>,
  waitMs: number,
): Promise<any> {
  const wake = await wakeSafariBackground(projectPath, browser, waitMs);
  let answer = frame;

  if (wake.woke) {
    const again = await rerun();

    if (again && typeof again === "object" && again.ok !== false) {
      if (!Array.isArray(again.warnings)) again.warnings = [];

      again.warnings.push(wokeWarning(wake));

      if (again.value && typeof again.value === "object" && !Array.isArray(again.value)) {
        again.value = { ...again.value, woke: true };
      }

      return again;
    }

    if (again && typeof again === "object" && again.error) answer = again;
  }

  const value = answer.value && typeof answer.value === "object" && !Array.isArray(answer.value) ? answer.value : {};

  const contract = readContract(projectPath, browser);

  answer.error = { ...answer.error, message: safariBackgroundUnavailableMessage(contract, wake) };
  answer.value = { ...value, browser, woke: wake.woke, wake: wake.how };
  answer.hint = !readWebDriverSession(projectPath, browser)
    ? safariNoWindowWakeHint(readWebDriverUnavailableReason(projectPath, browser))
    : everAttached(contract)
      ? safariBackgroundWakeHint()
      : SAFARI_NEVER_ATTACHED_HINT;

  return answer;
}
