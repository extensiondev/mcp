// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { isChromiumFamily, WEBKIT_FAMILY } from "./browser-family";
import { CDPClient } from "./cdp";
import { envelope } from "./envelope";
import { evalReachable } from "./eval-reach";
import { executorAttached, RECOVERY_WATCH_MS, reloadUnattachedWorker } from "./executor-recovery";
import { readBuiltManifest } from "./project-manifest";
import { readyContractPath } from "./session-paths";
import { SOURCE_SKIPPED_FOLDERS } from "./source-archive-words";
import { ruleDuration } from "./time-rule";

import type { ReadyContract } from "./types";

export const WAIT_MODE_PROPERTIES = {
  for: {
    type: "string",
    enum: ["ready", "rebuild"],
    default: "ready",
    description:
      "rebuild: the next compile and reload after an edit.",
  },
  since: {
    type: "string",
    description:
      "rebuild: ISO time a compile must follow.",
  },
};

const REBUILD_POLL_MS = 200;
const SOURCE_SCAN_ENTRY_CAP = 4_000;
const SOURCE_SCAN_DEPTH = 8;
const RELOAD_GRACE_MS = 5_000;
const WEBKIT_RELOAD_GRACE_MS = 15_000;
const PAGE_TARGET_READ_MS = 500;
const at = (m: unknown, ...keys: string[]): unknown => keys.reduce((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), m);
const PAGE_SURFACES: Record<string, [string, (m: unknown) => unknown]> = {
  "sidebar page": ["side-panel", (m) => at(m, "side_panel", "default_path") ?? at(m, "sidebar_action", "default_panel")],
  "popup page": ["popup", (m) => at(m, "action", "default_popup") ?? at(m, "browser_action", "default_popup") ?? at(m, "page_action", "default_popup")],
  "options page": ["options", (m) => at(m, "options_ui", "page") ?? at(m, "options_page")],
  "new tab page": ["newtab", (m) => at(m, "chrome_url_overrides", "newtab")],
};

export function contractErrorList(
  contract: Pick<ReadyContract, "errors" | "message">,
): string[] {
  if (Array.isArray(contract.errors) && contract.errors.length) return contract.errors;

  return typeof contract.message === "string" && contract.message.trim()
    ? [contract.message]
    : [];
}

const NO_TAILING =
  "Do not sleep or tail the session log in a shell to wait: extension_wait with for: \"rebuild\" waits for the compile after an edit, and extension_eval with until waits for a page or extension condition.";

function readContract(projectPath: string, browser: string): ReadyContract | null {
  try {
    return JSON.parse(fs.readFileSync(readyContractPath(projectPath, browser), "utf8")) as ReadyContract;
  } catch {
    return null;
  }
}

function stampMs(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;

  const ms = Date.parse(value);

  return Number.isFinite(ms) ? ms : null;
}

interface ReloadReading {
  outcome: "reloaded" | "reattached" | "still-detached" | "not-stamped" | "not-reached";
  waitedMs: number;
  detachedAt?: string;
  reloadedAt?: string;
  reloadKind?: string;
  reloadLabel?: string;
  note: string;
}

/* @invariant A RELOAD STAMP COUNTS FOR THE COMPILE IT FOLLOWS (ledger 1911).
 * A stamp at or after compiledAt counts, landed before the call or during it,
 * with since or without: since only picks the compile and never exceeds it.
 * The stamp seen at call time is refused only for a compile that landed later,
 * so a reload stamped for an older compile is never claimed. */
function stampedReload(contract: ReadyContract | null, compiledAt: string, staleReloadMs: number, waitedMs: number): ReloadReading | null {
  const reloadedMs = stampMs(contract?.reloadedAt);
  if (!contract || reloadedMs === null || reloadedMs < (stampMs(compiledAt) ?? Number.NEGATIVE_INFINITY) || reloadedMs <= staleReloadMs) return null;

  const kind = typeof contract.reloadKind === "string" ? contract.reloadKind : "full";
  const label = typeof contract.reloadLabel === "string" ? contract.reloadLabel : undefined;

  return {
    outcome: "reloaded",
    waitedMs,
    reloadedAt: contract.reloadedAt as string,
    reloadKind: kind,
    ...(label ? { reloadLabel: label } : {}),
    note: `ready.json stamped a ${kind} reload${label ? ` (${label})` : ""} at ${contract.reloadedAt}, after this compile, so the change reached the browser.`,
  };
}

async function watchReload(
  projectPath: string,
  browser: string,
  compiledAt: string,
  compileWriteTs: unknown,
  graceMs: number,
  staleReloadMs: number,
  stampsReloads: boolean,
): Promise<ReloadReading> {
  const started = Date.now();
  const compileWriteMs = Math.max(stampMs(compileWriteTs) ?? 0, stampMs(compiledAt) ?? 0);
  let detachedAt: string | undefined;

  for (;;) {
    const contract = readContract(projectPath, browser);
    const waitedMs = Date.now() - started;
    const tsMs = stampMs(contract?.ts);

    const reloaded = contract?.compiledAt === compiledAt ? stampedReload(contract, compiledAt, staleReloadMs, waitedMs) : null;
    if (reloaded) return reloaded;

    if (contract?.runtime === "detached") detachedAt = contract.executorDetachedAt ?? detachedAt;

    if (!stampsReloads && contract?.runtime === "attached" && tsMs !== null && tsMs > compileWriteMs && contract.compiledAt === compiledAt) {
      return {
        outcome: "reattached",
        waitedMs,
        ...(detachedAt ? { detachedAt } : {}),
        note: `ready.json stamped the extension's executor connected again at ${contract.ts}, after this compile, so the reloaded background is up.`,
      };
    }

    if (waitedMs >= graceMs) {
      return detachedAt
        ? {
            outcome: "still-detached",
            waitedMs,
            detachedAt,
            note: `ready.json stamped the executor detached at ${detachedAt} after this compile and not connected again within ${ruleDuration(waitedMs, { sentence: true })}: the reloaded background has not come up yet, or it went idle. Call extension_wait (no for) to read which.`,
          }
        : {
            outcome: "not-stamped",
            waitedMs,
            note: `ready.json stamped no executor reconnect within ${ruleDuration(waitedMs, { sentence: true })} of this compile. It stamps one only when the background reloads; a content-script or page reload${WEBKIT_FAMILY.has(browser) ? ", and the Safari app re-sync that follows a compile," : ""} leaves no stamp, so confirm the change itself with ${WEBKIT_FAMILY.has(browser) || evalReachable(projectPath, browser) ? "extension_eval and until" : "a read such as extension_dom_snapshot or extension_logs_read"}.`,
          };
    }

    await sleep(REBUILD_POLL_MS);
  }
}

async function reloadOverDebugPort(
  projectPath: string,
  browser: string,
  contract: ReadyContract,
  remainingMs: number,
): Promise<ReloadReading | null> {
  if (!isChromiumFamily(browser) || contract.command !== "dev" || executorAttached(contract)) return null;

  const recovery = await reloadUnattachedWorker({ projectPath, browser, contract, watchMs: Math.max(0, Math.min(remainingMs, RECOVERY_WATCH_MS)) });
  const notConnected = "The extension's background was not connected to the dev server when this compile landed, so the dev server could not apply its reload.";

  if (recovery.outcome === "attached") {
    return {
      outcome: "reattached",
      waitedMs: recovery.waitedMs,
      reloadedAt: recovery.reloadedAt,
      reloadKind: "debug-port",
      note: `${notConnected} ${recovery.say}`,
    };
  }

  return {
    outcome: "not-reached",
    waitedMs: "waitedMs" in recovery ? recovery.waitedMs : 0,
    note: `${notConnected} ${recovery.say} The browser still runs the build it loaded before; extension_dev with replace: true relaunches the session.`,
  };
}

async function pageOpenOnDebugPort(port: unknown, document: string): Promise<boolean | null> {
  if (typeof port !== "number") return null;

  const targets = await Promise.race([CDPClient.discoverTargets(port).catch(() => null), sleep(PAGE_TARGET_READ_MS, null)]);
  if (!targets) return null;

  return targets.some((t) => {
    try {
      const url = new URL(String(t.url ?? ""));

      return url.protocol === "chrome-extension:" && url.pathname === `/${document}`;
    } catch {
      return false;
    }
  });
}

async function pageReloadNote(projectPath: string, browser: string, contract: ReadyContract, reload: ReloadReading): Promise<string> {
  const stamped = `ready.json stamped a page reload${reload.reloadLabel ? ` (${reload.reloadLabel})` : ""} at ${reload.reloadedAt}, after this compile`;
  const context = String(reload.reloadLabel ?? "").replace(/ \(.*$/, "");
  const row = PAGE_SURFACES[context] as (typeof PAGE_SURFACES)[string] | undefined;
  const ref = row && isChromiumFamily(browser) ? row[1](readBuiltManifest(projectPath, browser)?.manifest) : null;
  const open = typeof ref === "string" && ref ? await pageOpenOnDebugPort(contract.cdpPort, ref.replace(/^\.?\//, "")) : null;

  if (open) return reload.note;
  if (open === false) return `${stamped}, but no ${context} is open, so it shows the edit on its next open (extension_open with surface: "${row?.[0]}").`;

  return `${stamped}, so the build is live for that page: an open copy was refreshed, and a closed one shows the edit on its next open.`;
}

function newestSourceEditMs(projectPath: string): number | null {
  const skipped = new Set(SOURCE_SKIPPED_FOLDERS);
  const pending: Array<{ dir: string; depth: number }> = [{ dir: projectPath, depth: 0 }];
  let newest: number | null = null;
  let seen = 0;

  while (pending.length) {
    const { dir, depth } = pending.pop() as { dir: string; depth: number };
    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (++seen > SOURCE_SCAN_ENTRY_CAP) return null;
      if (entry.name.startsWith(".") || skipped.has(entry.name)) continue;

      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (depth < SOURCE_SCAN_DEPTH) pending.push({ dir: full, depth: depth + 1 });

        continue;
      }

      if (!entry.isFile()) continue;

      try {
        const mtime = fs.statSync(full).mtimeMs;
        if (newest === null || mtime > newest) newest = mtime;
      } catch {
        continue;
      }
    }
  }

  return newest;
}

/* @invariant A MISSING RELOAD STAMP IS NOT AN UNAPPLIED EDIT (ledger 1901).
 * ready.json names no changed files, and the engine stamps a page reload only
 * when a connected background acknowledges it, yet a popup or options page
 * loads its files fresh on the next open. The not-stamped note names both
 * cases; previousCompiledAt is left out when the compile predates the call.
 * A stamped page reload only asks the background to acknowledge: livereload
 * refreshes an open page, so the note says "reached the browser" only when a
 * debug-port target shows the page's document, and names the next open
 * otherwise. */
export async function waitForRebuild(
  command: string,
  projectPath: string,
  browser: string,
  since: string | undefined,
  budgetMs: number,
): Promise<string> {
  const start = Date.now();
  const atCall = readContract(projectPath, browser);

  if (!atCall) {
    return envelope({
      ok: false,
      command,
      status: "no-session",
      error: { code: "E_NO_SESSION", message: `No ready.json for a session on ${browser} at ${projectPath}, so there is no compile stamp to wait past.` },
      value: { budgetMs, elapsedMs: 0 },
      hint: "Start a session with extension_dev, then call extension_wait with for: \"rebuild\" after an edit.",
    });
  }

  const sinceValid = since !== undefined && stampMs(since) !== null;
  const previousCompiledAt = typeof atCall.compiledAt === "string" ? atCall.compiledAt : null;
  const sourceEditMs = sinceValid ? null : newestSourceEditMs(projectPath);
  const sourceEditedAt = sourceEditMs === null ? null : new Date(sourceEditMs).toISOString();
  const baseline = sinceValid ? (since as string) : sourceEditedAt ?? previousCompiledAt;
  const compiledFloor = sourceEditMs ?? stampMs(baseline) ?? Number.NEGATIVE_INFINITY;
  const errorFloor = sinceValid ? (stampMs(since) as number) : sourceEditMs ?? start;
  const stampsReloads = typeof atCall.reloadedAt === "string";
  let last: ReadyContract = atCall;

  while (Date.now() - start < budgetMs) {
    const contract = readContract(projectPath, browser);

    if (contract) {
      last = contract;
      const compiledMs = stampMs(contract.compiledAt);

      if (contract.status === "stopped") {
        return envelope({
          ok: false,
          command,
          status: "stopped",
          error: { code: "E_SESSION_EXITED", message: "ready.json records status: stopped; the session ended, so no rebuild will land." },
          value: { since: baseline, budgetMs, elapsedMs: Date.now() - start },
          hint: "Start a session with extension_dev.",
        });
      }

      if (contract.status === "error" && (stampMs(contract.ts) ?? 0) > errorFloor) {
        return envelope({
          ok: false,
          command,
          status: "compile-error",
          error: { code: "E_COMPILE", message: contract.message ?? "The rebuild failed.", contractCode: contract.code },
          value: { errors: contractErrorList(contract), failedAt: contract.ts, since: baseline, budgetMs, elapsedMs: Date.now() - start },
          hint: `Fix the errors, then call extension_wait with for: "rebuild" again. ${NO_TAILING}`,
        });
      }

      if (contract.status === "ready" && compiledMs !== null && compiledMs > compiledFloor) {
        const compiledAt = contract.compiledAt as string;
        const remaining = budgetMs - (Date.now() - start);
        const landedBeforeCall = compiledAt === previousCompiledAt;
        const staleReloadMs = landedBeforeCall ? Number.NEGATIVE_INFINITY : stampMs(atCall.reloadedAt) ?? Number.NEGATIVE_INFINITY;
        const engineGrace = WEBKIT_FAMILY.has(browser) ? WEBKIT_RELOAD_GRACE_MS : RELOAD_GRACE_MS;
        const graceCap = landedBeforeCall ? engineGrace - Math.max(0, start - (compiledMs as number)) : stampsReloads ? remaining : engineGrace;
        const grace = Math.max(0, Math.min(remaining, graceCap));
        const unreached = await reloadOverDebugPort(projectPath, browser, contract, remaining);
        const watched = unreached ?? await watchReload(projectPath, browser, compiledAt, contract.ts, grace, staleReloadMs, stampsReloads);
        const reload: ReloadReading =
          stampsReloads && watched.outcome === "not-stamped"
            ? { ...watched, note: `ready.json stamped no reload within ${ruleDuration(Date.now() - (compiledMs as number), { sentence: true })} of this compile. A popup, options or side panel page shows the edit on its next open; a background or content-script edit is live only once a reload is stamped (extension_doctor shows if the executor is connected).` }
            : watched.outcome === "reloaded" && watched.reloadKind === "page"
              ? { ...watched, note: await pageReloadNote(projectPath, browser, contract, watched) }
              : watched;

        return envelope({
          ok: true,
          command,
          status: "rebuilt",
          value: {
            compiledAt,
            ...(landedBeforeCall ? {} : { previousCompiledAt }),
            ...(sinceValid ? { since } : {}),
            ...(sourceEditedAt ? { sourceEditedAt } : {}),
            errors: contract.errors ?? [],
            reload,
            browser,
            budgetMs,
            elapsedMs: Date.now() - start,
          },
          hint: `The rebuild landed at ${compiledAt}.${landedBeforeCall ? ` It landed before this call${sourceEditedAt ? ` and after the newest source edit (${sourceEditedAt}), so it already holds that edit` : ""}.` : ""} ${reload.note} To wait for the next edit's rebuild, pass since: "${compiledAt}".`,
        });
      }
    }

    await sleep(REBUILD_POLL_MS);
  }

  return envelope({
    ok: false,
    command,
    status: "timeout",
    error: {
      code: "E_WAIT_TIMEOUT",
      message: `No compile stamped after ${baseline ?? "the session start"} within ${ruleDuration(budgetMs, { sentence: true })} (ready.json compiledAt is ${last.compiledAt ?? "unset"}, status ${last.status}).`,
    },
    value: { since: baseline, compiledAt: last.compiledAt ?? null, lastStatus: last.status, budgetMs, elapsedMs: Date.now() - start },
    hint: `Call extension_wait again with for: "rebuild" and since: "${baseline ?? new Date(start).toISOString()}" so a compile that lands between calls still counts. If the edit was saved and nothing compiles, check that the file is part of the build. ${NO_TAILING}`,
  });
}

export async function waitModeFrame(
  command: string,
  args: { projectPath: string; for?: string; since?: string; until?: unknown },
  browser: string,
  budgetMs: number,
): Promise<string | null> {
  if (args.until !== undefined) {
    return envelope({
      ok: false,
      command,
      status: "bad-request",
      error: { code: "E_BAD_REQUEST", message: "extension_wait only reads the session contract and takes no until: waiting on a condition runs code, which is extension_eval's job." },
      hint: "Call extension_eval with the expression, its context and url, and until: {} (or {timeoutMs, intervalMs}); it repeats the eval until the value is truthy.",
    });
  }

  if (args.for === "rebuild") return waitForRebuild(command, args.projectPath, browser, args.since, budgetMs);

  return null;
}
