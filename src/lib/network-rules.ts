// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { joinWildcards } from "./wildcard-join";
import { ruleDuration } from "./time-rule";

export type StubFail = "connection-refused" | "timed-out" | "offline";

export const STUB_FAILS: Readonly<Record<StubFail, string>> = {
  "connection-refused": "ConnectionRefused",
  "timed-out": "TimedOut",
  offline: "InternetDisconnected",
};

export const MAX_DELAY_MS = 30_000;

export interface StubRule {
  id: string;
  method: string;
  url: string;
  status: number;
  body: string;
  contentType: string;
  headers: Record<string, string>;
  delayMs: number;
  passThrough: boolean;
  fail: StubFail | null;
  hits: number;
}

export interface StubRuleInput {
  id?: unknown;
  method?: unknown;
  url?: unknown;
  status?: unknown;
  body?: unknown;
  json?: unknown;
  contentType?: unknown;
  headers?: unknown;
  delayMs?: unknown;
  passThrough?: unknown;
  fail?: unknown;
}

const ANY_METHOD = "ANY";

export function patternMatches(pattern: string, url: string): boolean {
  if (!/[*?]/.test(pattern)) return pattern === url;

  const pieces = pattern.split("*").map((part) =>
    part
      .split("?")
      .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("."),
  );

  return new RegExp(`^${joinWildcards(pieces)}$`).test(url);
}

export function ruleMatches(rule: StubRule, method: string, url: string): boolean {
  return (rule.method === ANY_METHOD || rule.method === method.toUpperCase()) && patternMatches(rule.url, url);
}

export function parseStubRule(
  input: StubRuleInput,
  taken: string[],
  used: string[] = [],
): { rule: StubRule } | { problem: string } {
  const url = typeof input.url === "string" ? input.url.trim() : "";
  if (!url) return { problem: 'url is required: the exact URL to answer, or a glob with * and ? such as "https://api.example.com/*".' };

  const method = input.method === undefined ? ANY_METHOD : String(input.method).trim().toUpperCase();
  if (!/^[A-Z]+$/.test(method)) return { problem: `method must be an HTTP method such as GET or POST, or ANY; got ${JSON.stringify(input.method)}.` };

  const delayMs = input.delayMs === undefined ? 0 : Number(input.delayMs);
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS) return { problem: `delayMs must be an integer from 0 to ${MAX_DELAY_MS} (${ruleDuration(MAX_DELAY_MS)}); got ${JSON.stringify(input.delayMs)}.` };

  const answers = ["status", "body", "json", "contentType", "headers"].filter((field) => input[field as keyof StubRuleInput] !== undefined);
  const passThrough = input.passThrough === true;
  let fail: StubFail | null = null;

  if (input.fail !== undefined) {
    if (typeof input.fail !== "string" || !(input.fail in STUB_FAILS)) return { problem: `fail must be one of ${Object.keys(STUB_FAILS).join(", ")}; got ${JSON.stringify(input.fail)}.` };

    fail = input.fail as StubFail;
  }

  if (fail && (passThrough || answers.length)) return { problem: `fail answers with no response at all, so it takes no ${passThrough ? "passThrough" : answers.join(", ")}; for a failure with a status pass status instead.` };

  if (passThrough && answers.length) return { problem: `passThrough lets the real server answer, so it takes no ${answers.join(", ")}; drop passThrough to answer with a stub instead.` };

  if (passThrough && delayMs === 0) return { problem: "passThrough without delayMs changes nothing; pass delayMs (up to 30000) to slow the real request." };

  const status = input.status === undefined ? 200 : Number(input.status);
  if (!Number.isInteger(status) || status < 100 || status > 599) return { problem: `status must be an integer HTTP status from 100 to 599; got ${JSON.stringify(input.status)}.` };

  if (input.body !== undefined && input.json !== undefined) return { problem: "Pass body (text) or json (a JSON value), not both." };

  if (input.body !== undefined && typeof input.body !== "string") return { problem: "body is the response text; for a JSON value pass json instead." };

  const body = input.json !== undefined ? JSON.stringify(input.json) : (input.body as string | undefined) ?? "";
  const contentType =
    typeof input.contentType === "string" && input.contentType.trim()
      ? input.contentType.trim()
      : input.json !== undefined
        ? "application/json"
        : "text/plain";

  const headers: Record<string, string> = {};

  if (input.headers !== undefined) {
    if (!input.headers || typeof input.headers !== "object" || Array.isArray(input.headers)) return { problem: "headers is an object of header name to string value." };

    for (const [name, value] of Object.entries(input.headers as Record<string, unknown>)) {
      if (typeof value !== "string") return { problem: `headers.${name} must be a string.` };

      headers[name] = value;
    }
  }

  let id = typeof input.id === "string" ? input.id.trim() : "";

  if (id && taken.includes(id)) return { problem: `A rule with id ${JSON.stringify(id)} is already live; clear the rules or pick another id.` };

  if (!id) {
    const avoid = [...taken, ...used];

    for (let n = 1; !id || avoid.includes(id); n += 1) id = `stub-${n}`;
  }

  return { rule: { id, method, url, status, body, contentType, headers, delayMs, passThrough, fail, hits: 0 } };
}

export function describeRule(rule: StubRule): string {
  const wait = rule.delayMs ? `after ${rule.delayMs} ms ` : "";
  const outcome = rule.fail
    ? `fails with no response (${rule.fail})`
    : rule.passThrough
      ? "reaches its real server"
      : `answers ${rule.status} ${rule.contentType}${rule.body ? ` (${rule.body.length} characters)` : " with an empty body"}`;

  return `${rule.id}: ${rule.method === ANY_METHOD ? "any method on" : rule.method} ${rule.url} ${wait}${outcome}`;
}

export interface LostRequest {
  url: string;
  ruleId: string;
  delayed: boolean;
}

export function lostRequestsLine(lost: LostRequest[]): string {
  const named = [...new Set(lost.map((request) => `${request.ruleId}: ${request.url}`))].slice(0, 3).join(", ");
  const delayed = lost.some((request) => request.delayed);
  const why = delayed ? "the page reloaded, navigated or closed while the delay ran" : "the page reloaded, navigated or closed before the rule could answer";
  const advice = delayed ? " The rule still works: wait out delayMs before reloading, or lower delayMs." : "";

  return `${lost.length} ${delayed ? "delayed " : ""}request(s) were lost: ${why}, so the browser dropped the request and the rule never answered it (${named}).${advice}`;
}
