// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { isChromiumFamily, isGeckoFamily } from "../lib/browser-family";
import { CDP_PORT_MISSING_HINT, resolveCdpPort } from "../lib/cdp-port";
import { SESSION_BROWSER, SESSION_PROJECT_PATH } from "../lib/common-schema";
import { CONFIRM_INPUT, confirmRequired } from "../lib/bulk-delete";
import { envelope } from "../lib/envelope";
import { evalReachable } from "../lib/eval-reach";
import {
  describeRule,
  dropNetworkStubs,
  liveNetworkStubs,
  lostRequestsLine,
  MAX_DELAY_MS,
  MAX_REQUESTS,
  openNetworkStubs,
  parseStubRule,
  STUB_FAILS,
  type InterceptionRefusal,
  type StubRequest,
  type StubRule,
  type StubSession,
} from "../lib/network-stubs";
import { ambiguousSessionRefusal, resolveSessionBrowser } from "../lib/session-browser";

export const schema = {
  name: "extension_network",
  description:
    `Stub, slow or fail requests in a Chromium session, list or clear the rules, or read the requests seen. Answers the rules and requests with status and timing. Rules last until extension_stop. Firefox: list, clear only. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      action: {
        type: "string",
        enum: ["add", "list", "clear", "requests"],
        description: "add a rule, list or clear the rules, or requests: the requests seen.",
      },
      method: { type: "string", description: "add: default ANY." },
      url: { type: "string", description: "add: URL or glob (* ?)." },
      status: { type: "number", default: 200, description: "add: status." },
      body: { type: "string", description: "add: response text." },
      json: { type: ["string", "number", "boolean", "object", "array", "null"], description: "add: JSON answer; not with body." },
      contentType: { type: "string", description: "add: default by body or json." },
      delayMs: { type: "integer", maximum: MAX_DELAY_MS, description: "add: ms to wait first." },
      passThrough: { type: "boolean", description: "add: delay, then the real server." },
      fail: { type: "string", enum: Object.keys(STUB_FAILS), description: 'add: no response; url "*" is offline.' },
      ruleId: { type: "string", description: "clear: one rule; without it, all." },
      confirm: { ...CONFIRM_INPUT, description: "clear without ruleId: true clears all." },
      offset: { type: "integer", minimum: 0, description: "requests: first row, oldest first." },
      browser: SESSION_BROWSER,
    },
    required: ["projectPath", "action"],
  },
};

type Action = "add" | "list" | "clear" | "requests";

const RULES_SHOWN = 50;

function ruleRow(rule: StubRule): Record<string, unknown> {
  return {
    id: rule.id,
    method: rule.method,
    url: rule.url,
    ...(rule.fail || rule.passThrough ? {} : { status: rule.status, contentType: rule.contentType, bodyLength: rule.body.length }),
    ...(Object.keys(rule.headers).length && !rule.fail && !rule.passThrough ? { headers: rule.headers } : {}),
    ...(rule.delayMs ? { delayMs: rule.delayMs } : {}),
    ...(rule.passThrough ? { passThrough: true } : {}),
    ...(rule.fail ? { fail: rule.fail } : {}),
    hits: rule.hits,
  };
}

function requestRow(request: StubRequest): Record<string, unknown> {
  return {
    method: request.method,
    url: request.url,
    ...(request.type ? { type: request.type } : {}),
    ...(request.status !== undefined ? { status: request.status } : {}),
    ...(request.durationMs !== undefined ? { durationMs: request.durationMs } : {}),
    ...(request.failed ? { failed: request.failed } : {}),
    ...(request.lost ? { lost: true } : {}),
    ...(request.held ? { held: true } : {}),
    target: request.target,
    ...(request.ruleId ? { ruleId: request.ruleId } : request.checked ? { missed: true } : {}),
    atMs: request.at,
  };
}

function refusal(status: string, code: string, message: string, hint: string, value: Record<string, unknown> = {}): string {
  return envelope({ ok: false, command: schema.name, status, error: { code, message }, value, hint });
}

const CHROMIUM_RELAUNCH = "Run the same project with extension_dev on chrome, chromium or edge";

function engineRefusal(browser: string, reading = false): string {
  const engine = isGeckoFamily(browser) ? "Firefox bridge" : "Safari bridge";

  return refusal(
    "not-supported",
    "E_UNSUPPORTED_BROWSER",
    reading
      ? `The request recorder rides the Chrome DevTools Protocol's Network domain, and the engine's ${engine} does not carry it yet, so no request can be recorded on a session running ${browser}.`
      : `Network stubs ride the Chrome DevTools Protocol's Fetch domain, and the engine's ${engine} does not carry request interception yet, so no rule can be installed on a session running ${browser}.`,
    `${CHROMIUM_RELAUNCH}, then call this tool again; on this browser, read the real traffic in its own network panel.`,
    { browser },
  );
}

function lostWarning(session: StubSession): string | null {
  return session.lost.length ? lostRequestsLine(session.lost) : null;
}

const REFUSAL_EFFECT: Record<InterceptionRefusal["affects"], string> = {
  extension: "it is an extension page or worker, so its requests are neither stubbed nor listed; reopen it (extension_open, or extension_reload for a background) to attach again",
  "web-page": "it is a web page, so its requests, a content script's included, are neither stubbed nor listed; reload the tab to attach again",
  none: "it is no tab, extension page or worker, so no request of the extension or of a web page is affected; this is said once",
};

function refusalLine(entry: InterceptionRefusal): string {
  const named = `${entry.type || "target"} ${entry.url || "with no url"}${entry.title && entry.title !== entry.url ? ` ("${entry.title}")` : ""}${entry.targetId ? ` (targetId ${entry.targetId})` : ""}`;

  return `${named} refused interception (${entry.message}): ${REFUSAL_EFFECT[entry.affects]}`;
}

function enableWarning(session: StubSession): string | null {
  const refusals = session.refusalsToSay();
  const unanswered = session.unansweredToSay();
  const lines = refusals.slice(0, 3).map(refusalLine);

  if (refusals.length > 3) lines.push(`${refusals.length - 3} more target(s) refused the same way`);
  if (unanswered.length) lines.push(`the browser refused the rule's answer for ${unanswered.length} request(s) (${unanswered.slice(0, 3).map((entry) => `${entry.url}: ${entry.message}`).join("; ")})`);

  return lines.length ? `${lines.join(". ")}.` : null;
}

function rulesValue(session: StubSession | null): Record<string, unknown> {
  const rules = session ? session.rules : [];

  return {
    rules: rules.slice(0, RULES_SHOWN).map(ruleRow),
    ...(rules.length > RULES_SHOWN ? { rulesTruncated: rules.length - RULES_SHOWN } : {}),
    live: session !== null && session.live && rules.length > 0,
    requestsSeen: session ? session.requests.length : 0,
  };
}

async function attachSession(projectPath: string, browser: string, doing: string): Promise<StubSession | string> {
  const resolved = await resolveCdpPort(projectPath, browser);

  if (!resolved) {
    return refusal(
      "no-session",
      "E_NO_SESSION",
      `No ${browser} session with a debugging port was found for this project, so there is no browser to ${doing}. ${CDP_PORT_MISSING_HINT}`,
      "Start the session with extension_dev (or extension_start with allowControl: true), wait for extension_wait to answer ready, then call this tool again.",
      { browser },
    );
  }

  try {
    return await openNetworkStubs(projectPath, browser, resolved.port);
  } catch (error) {
    return refusal(
      "cdp-unreachable",
      "E_CDP",
      `The ${browser} session lists debug port ${resolved.port}, but this server could not attach to it (${error instanceof Error ? error.message : String(error)}), so nothing was attached.`,
      "Call extension_doctor to read what the debug port is doing, then call this tool again.",
      { browser, port: resolved.port },
    );
  }
}

export async function handler(args: {
  projectPath: string;
  action: Action;
  method?: string;
  url?: string;
  status?: number;
  body?: string;
  json?: unknown;
  contentType?: string;
  delayMs?: number;
  passThrough?: boolean;
  fail?: string;
  ruleId?: string;
  confirm?: boolean;
  offset?: number;
  browser?: string;
}): Promise<string> {
  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  const [current] = liveNetworkStubs(args.projectPath, browser);
  const session = current ?? null;

  if (args.action === "list") {
    const rules = session ? session.rules : [];

    return envelope({
      ok: true,
      command: schema.name,
      status: "rules-listed",
      value: { browser, ...rulesValue(session) },
      warnings: [session ? enableWarning(session) : null, session ? lostWarning(session) : null],
      hint: rules.length
        ? `${rules.length} rule(s) are live on the ${browser} session: ${rules.slice(0, 5).map(describeRule).join("; ")}. extension_network_read {action: "requests"} says which requests hit one; {action: "clear", ruleId} takes one down.`
        : isChromiumFamily(browser)
          ? `No network stub is live on the ${browser} session, so every request reaches its real server. extension_network_stub {action: "add", url, status, json} installs one.`
          : `No network stub is live on the ${browser} session, so every request reaches its real server. Stubs and the request recorder are refused on ${browser}. ${CHROMIUM_RELAUNCH} to use them.`,
    });
  }

  if (args.action === "requests") {
    if (!session) {
      if (!isChromiumFamily(browser)) return engineRefusal(browser, true);

      const opened = await attachSession(args.projectPath, browser, "record requests from");
      if (typeof opened === "string") return opened;

      return envelope({
        ok: true,
        command: schema.name,
        status: "recording-started",
        value: { browser, counts: { total: 0, hit: 0, missed: 0 }, requests: [], keeps: MAX_REQUESTS, rules: [] },
        hint: `The request recorder attached to the ${browser} session with this call, so requests made before it are not listed. Reload the page (extension_reload, or extension_open to reopen a surface), then read again: every request from now on is recorded with its status, type and timing, no rule needed, newest ${MAX_REQUESTS} kept, until extension_stop.`,
      });
    }

    const hit = session.requests.filter((request) => request.ruleId !== null && !request.held && !request.lost).length;
    const held = session.requests.filter((request) => request.held).length;
    const missed = session.requests.filter((request) => request.ruleId === null && request.checked).length;
    const total = session.requests.length;
    const filter = args.url ?? "";
    const matching = filter ? session.requests.filter((request) => request.url.includes(filter)) : session.requests;
    const paged = typeof args.offset === "number" && Number.isFinite(args.offset);
    const from = paged ? Math.max(0, Math.floor(args.offset as number)) : Math.max(0, matching.length - RULES_SHOWN);
    const shown = matching.slice(from, from + RULES_SHOWN);
    const after = Math.max(0, matching.length - from - shown.length);
    const cut = shown.length < matching.length;
    const filterLine = filter ? ` ${matching.length} of them have a URL containing "${filter}".` : "";
    const pageLine = !cut
      ? ""
      : shown.length === 0
        ? ` Offset ${from} is past the last of ${matching.length} row(s); offset: ${Math.max(0, matching.length - RULES_SHOWN)} reads the newest.`
        : paged
          ? ` Showing rows ${from} to ${from + shown.length - 1} of ${matching.length}, oldest first; ${after ? `offset: ${from + shown.length} reads the next ${after}.` : "these are the newest."}`
          : ` Showing the newest ${shown.length}; the ${from} older row(s) are left out: call again with offset: 0 to read from the oldest, ${RULES_SHOWN} a call${filter ? "" : ", or url to keep URLs containing a text"}.`;
    const unhit = session.rules.filter((rule) => rule.hits === 0);
    const kept = session.dropped ? ` The ${session.dropped} oldest were dropped to keep the newest ${MAX_REQUESTS}.` : "";
    const ruleLine =
      hit + missed === 0 && session.rules.length === 0
        ? "No stub rule was live while they were made, so each reached its real server."
        : `${hit} were answered by a rule${held ? `, ${held} are held by a delay rule (marked held)` : ""} and ${missed} reached their real server while a rule was live (marked missed). ${
            unhit.length
              ? `Rule(s) ${unhit.map((rule) => rule.id).join(", ")} answered nothing yet: a request made before the rule, startup included, was not covered (extension_reload replays the background's startup under the rules), and a missed row with a near URL means the pattern does not match it.`
              : session.rules.length
                ? "Every rule answered at least once."
                : ""
          }`;

    return envelope({
      ok: true,
      command: schema.name,
      status: "requests-read",
      value: {
        browser,
        counts: { total, hit, ...(held ? { held } : {}), missed, ...(session.dropped ? { dropped: session.dropped } : {}) },
        requests: shown.map(requestRow),
        ...(filter ? { matched: matching.length } : {}),
        ...(cut ? { offset: from, leftOut: matching.length - shown.length } : {}),
        ...(after ? { nextOffset: from + shown.length } : {}),
        keeps: MAX_REQUESTS,
        rules: session.rules.map(ruleRow),
      },
      warnings: [enableWarning(session), lostWarning(session)],
      hint: `${total} request(s) recorded on the ${browser} session since the recorder attached.${kept}${filterLine}${pageLine} ${ruleLine} A row carries status, type and durationMs once its response is in, and failed when it never completed. Read what the page did with them through extension_dom_snapshot${evalReachable(args.projectPath, browser) ? " or extension_eval" : ""}.`,
    });
  }

  if (args.action === "clear" && args.ruleId) {
    const removed = session ? await session.remove(args.ruleId) : false;

    if (!removed) {
      return refusal("rule-not-found", "E_BAD_REQUEST", `No rule ${args.ruleId} is live on the ${browser} session, so nothing changed.`, 'extension_network_read {action: "list"} answers the live rules and their ids.', { browser, ruleId: args.ruleId });
    }

    return envelope({
      ok: true,
      command: schema.name,
      status: "rule-cleared",
      value: { browser, ruleId: args.ruleId, ...rulesValue(session) },
      hint: `Rule ${args.ruleId} was taken down; the other rules stay in force.`,
    });
  }

  if (args.action === "clear" && session && session.rules.length > 1 && args.confirm !== true) {
    return confirmRequired(
      schema.name,
      `clear takes down all ${session.rules.length} rules on the ${browser} session`,
      "Call again with confirm: true to take them all down, or pass ruleId to take down one, which needs no confirm.",
      { browser, ...rulesValue(session) },
    );
  }

  if (args.action === "clear") {
    const cleared = session && session.rules.length ? dropNetworkStubs(args.projectPath, browser) : 0;

    return envelope({
      ok: true,
      command: schema.name,
      status: cleared ? "rules-cleared" : "nothing-to-clear",
      value: { browser, cleared, rules: [], live: false },
      hint: cleared
        ? `${cleared} rule(s) were taken down and the request record was dropped; from now on every request from the ${browser} session reaches its real server. Reads no longer carry the stub warning.`
        : `No network stub was live on the ${browser} session, so nothing changed.`,
    });
  }

  if (!isChromiumFamily(browser)) return engineRefusal(browser);

  const parsed = parseStubRule(args, session ? session.rules.map((rule) => rule.id) : [], session?.ids);

  if ("problem" in parsed) {
    return refusal("bad-request", "E_BAD_REQUEST", parsed.problem, 'Call extension_network_stub {action: "add", url, status, json} again with the field fixed.', { browser });
  }

  let stubs = session;

  if (!stubs) {
    const opened = await attachSession(args.projectPath, browser, "install the rule on");
    if (typeof opened === "string") return opened;

    stubs = opened;
  }

  await stubs.add(parsed.rule);

  return envelope({
    ok: true,
    command: schema.name,
    status: "rule-added",
    value: {
      browser,
      rule: ruleRow(parsed.rule),
      ...rulesValue(stubs),
      covers: "requests every web page tab, extension page and background of the session makes from now on, other extensions included; requests already made, startup included, were not covered",
      until: "extension_stop, or extension_network_stub {action: \"clear\"}",
    },
    warnings: [enableWarning(stubs), lostWarning(stubs)],
    hint: `${describeRule(parsed.rule)}, from now on, on every web page, extension page and background of the ${browser} session, until extension_stop. A request made before this call was not covered: extension_reload replays the background's startup under the rule, and extension_open reopens a surface so its first fetch meets it. Then read the outcome with extension_dom_snapshot${evalReachable(args.projectPath, browser) ? " or extension_eval" : ""}; extension_network_read {action: "requests"} says which requests hit the rule and which missed it.`,
  });
}
