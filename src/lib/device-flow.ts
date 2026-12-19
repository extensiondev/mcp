// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { requestCredential } from "./credential-scope";
import { persistTokenResponse } from "./login-flow";
import { bearerFetch } from "./platform-fetch";
import { dropTrailing } from "./linear-text";
import { ruleDuration } from "./time-rule";

import type { StoredCredentials } from "./credentials";

type FetchImpl = typeof fetch;

export interface DeviceCodeStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  interval: number;
  expiresIn: number;
  lifetime?: DeviceLifetime;
  createOpenTo?: string;
  source?: PublicCopySource;
}

export interface PublicCopySource {
  kind: "public-copy";
  repo: string;
  commit: string;
}

export function readPublicCopySource(value: unknown): PublicCopySource | null {
  if (!value || typeof value !== "object") return null;

  const { kind, repo, commit } = value as Record<string, unknown>;

  return kind === "public-copy" && typeof repo === "string" && /^[^/\s]+\/[^/\s]+$/.test(repo) && typeof commit === "string" && /^[0-9a-f]{40}$/i.test(commit)
    ? { kind, repo, commit: commit.toLowerCase() }
    : null;
}

export type DeviceIntent = "login" | "create" | "create-workspace" | "create-workspace-and-project" | "share";

export const WORKSPACE_AND_PROJECT_KIND = "workspace-and-project-provisioning";

/* @invariant A SIGN-IN ASKS FOR NO LONGER THAN ITS WORK NEEDS. The platform
 * takes `lifetime: "hour" | "day"` on a login start and on a create start,
 * mints for that long and says so on the approval page. A create asks for a
 * day (CREATE_LOGIN_LIFETIME): the token a create hands back is the stored
 * login the first build read and every later call use, an expired login
 * costs one more approval and never the project. A plain login asks for
 * nothing by default and gets the platform's seven days (ledger 1656), so
 * one sign-in a week covers the person. A workspace start signs nothing in and never carries
 * the field. A platform that predates the field on a create refuses it
 * (DEVICE_LIFETIME_INVALID), so that one refusal is answered by starting
 * again without it; a platform that predates it on a login ignores it and
 * mints seven days. Every answer therefore reads the end from the token it
 * was handed and never from what was asked (ledger 1078).
 */
export type DeviceLifetime = "hour" | "day";

export const CREATE_LOGIN_LIFETIME: DeviceLifetime = "day";

const LIFETIME_REFUSED = "DEVICE_LIFETIME_INVALID";

/* @invariant A PENDING CREATE STATES THE SIGN-IN THE PLATFORM ACCEPTED, NOT
 * THE ONE THAT WAS ASKED. The start answers with the lifetime the accepted
 * request carried, and with none when the platform refused the field and the
 * start was made again without it, which is the platform's seven days.
 */
export function createSignInWords(start: Pick<DeviceCodeStart, "lifetime">): string {
  if (start.lifetime === "hour") return "1 hour";
  if (start.lifetime === "day") return "1 day";

  return "7 days, since this platform takes no shorter lifetime on a create";
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const DEVICE_PAGE_PATH = /^\/[A-Za-z0-9/_-]{0,64}(\?code=[A-Za-z0-9-]{1,40})?$/;
const USER_CODE = /^[A-Za-z0-9]{1,20}(-[A-Za-z0-9]{1,20}){0,3}$/;
const DEVICE_CODE = /^[A-Za-z0-9_-]{1,128}$/;

export function devicePageOn(apiBase: string, url: string): string | null {
  const api = originOf(apiBase);
  let page: URL;

  try {
    page = new URL(url);
  } catch {
    return null;
  }

  if (!api || page.origin !== api || page.username || page.password || page.hash) return null;

  return DEVICE_PAGE_PATH.test(`${page.pathname}${page.search}`) ? page.href : null;
}

export function plainUserCode(code: string): string | null {
  return USER_CODE.test(code) ? code : null;
}

export function plainDeviceCode(code: string): string | null {
  return DEVICE_CODE.test(code) ? code : null;
}

/* @invariant A DEVICE START MADE FOR A CALLER NAMES THAT CALLER. The hosted
 * server starts and polls approvals for every connected app from one
 * address, and the platform counts device starts per address when nobody is
 * named, so one caller could spend the start for all of them. Inside a
 * request credential's scope the start and its polls carry that caller's
 * own bearer, to the credential's own platform only and never through a
 * redirect, and the platform counts them under that caller. The local
 * server has no request credential, sends none, and is counted by the
 * person's own address as before.
 */
export function deviceCallerHeaders(apiBase: string): Record<string, string> {
  const caller = requestCredential();
  const origin = originOf(apiBase);

  return caller?.token && origin && origin === originOf(caller.api) ? { authorization: `Bearer ${caller.token}` } : {};
}

function deviceFetch(impl: FetchImpl): FetchImpl {
  return ((input: Parameters<FetchImpl>[0], init?: RequestInit) => bearerFetch(input, init, impl)) as FetchImpl;
}

export interface DeviceCreatePlan {
  source?: Record<string, unknown>;
  then?: { share: Record<string, unknown> };
}

export async function requestDeviceCode(args: {
  apiBase: string;
  path: string;
  project?: string;
  projects?: string[] | "*";
  workspace?: string;
  workspaceName?: string;
  clientName?: string;
  intent?: DeviceIntent;
  lifetime?: DeviceLifetime;
  plan?: DeviceCreatePlan;
  template?: string;
  repo?: string;
  ref?: string;
  boundRepo?: string;
  upload?: { digest: string; files: number; bytes: number; name?: string; version?: string; root?: string };
  sources?: Record<string, unknown>;
  fetchImpl?: FetchImpl;
}): Promise<DeviceCodeStart> {
  const doFetch = deviceFetch(args.fetchImpl ?? fetch);
  const sentLifetime = args.lifetime && args.intent !== "create-workspace" ? args.lifetime : undefined;
  const batch =
    args.projects === "*" || (Array.isArray(args.projects) && args.projects.length > 0);
  const res = await doFetch(`${args.apiBase}${args.path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...deviceCallerHeaders(args.apiBase) },
    body: JSON.stringify({
      ...(batch ? { projects: args.projects } : {}),
      ...(!batch && args.project ? { project: args.project } : {}),
      ...(args.workspace ? { workspace: args.workspace } : {}),
      ...(args.workspaceName ? { workspaceName: args.workspaceName } : {}),
      clientName: args.clientName ?? "extension-mcp",
      ...(args.intent ? { intent: args.intent } : {}),
      ...(sentLifetime ? { lifetime: sentLifetime } : {}),
      ...(args.plan?.source ? { source: args.plan.source } : {}),
      ...(args.plan?.then ? { then: args.plan.then } : {}),
      ...(args.template ? { template: args.template } : {}),
      ...(args.repo ? { repo: args.repo } : {}),
      ...(args.repo && args.ref ? { ref: args.ref } : {}),
      ...(args.boundRepo ? { boundRepo: args.boundRepo } : {}),
      ...(args.upload ? { upload: args.upload } : {}),
      ...(args.sources ? { sources: args.sources } : {}),
    }),
  });
  const text = await res.text();
  let data: Record<string, unknown>;

  try {
    data = JSON.parse(text);
  } catch {
    data = { message: text };
  }

  if (res.status === 400 && data.code === LIFETIME_REFUSED && sentLifetime && args.intent === "create") {
    return requestDeviceCode({ ...args, lifetime: undefined });
  }

  if (!res.ok) {
    const error = new Error(
      `Device code request failed (${res.status}): ${data.message || "unknown error"}`,
    ) as Error & {
      serverMessage?: string;
      serverCode?: string;
      serverClosedFor?: string;
      httpStatus?: number;
    };

    if (typeof data.message === "string" && data.message.trim()) {
      error.serverMessage = data.message.trim();
    }

    if (typeof data.code === "string" && data.code.trim()) {
      error.serverCode = data.code.trim();
    }

    if (typeof data.closedFor === "string" && data.closedFor.trim()) {
      error.serverClosedFor = data.closedFor.trim();
    }

    error.httpStatus = res.status;

    throw error;
  }

  const deviceCode = String(data.device_code || "").trim();
  const userCode = String(data.user_code || "").trim();

  if (!deviceCode || !userCode) {
    throw new Error("Device code response missing device_code/user_code.");
  }

  const copy = readPublicCopySource(data.source);

  return {
    deviceCode,
    userCode,
    verificationUri: String(
      data.verification_uri || `${dropTrailing(String(args.apiBase ?? "https://www.extension.dev"), "/")}/device`,
    ),
    verificationUriComplete: String(
      data.verification_uri_complete || data.verification_uri || "",
    ),
    interval: positiveNumber(data.interval, 5),
    expiresIn: positiveNumber(data.expires_in, 900),
    ...(sentLifetime ? { lifetime: sentLifetime } : {}),
    ...(typeof data.createOpenTo === "string" && data.createOpenTo.trim() ? { createOpenTo: data.createOpenTo.trim() } : {}),
    ...(copy ? { source: copy } : {}),
  };
}

export type DevicePollResult =
  | { ok: true; creds: StoredCredentials }
  | {
      ok: false;
      reason: "pending" | "denied" | "expired" | "error";
      message?: string;
      code?: string;
      body?: Record<string, unknown>;
      status?: number;
    };

export type DeviceGrantPollResult =
  | { ok: true; data: Record<string, unknown> }
  | {
      ok: false;
      reason: "pending" | "denied" | "expired" | "error";
      message?: string;
      code?: string;
      body?: Record<string, unknown>;
      status?: number;
    };

export async function pollDeviceGrant(args: {
  apiBase: string;
  path: string;
  project?: string;
  projects?: string[] | "*";
  workspace?: string;
  deviceCode: string;
  interval: number;
  budgetMs: number;
  fetchImpl?: FetchImpl;
}): Promise<DeviceGrantPollResult> {
  const doFetch = deviceFetch(args.fetchImpl ?? fetch);
  const deadline = Date.now() + args.budgetMs;
  let interval = Math.max(1, args.interval);
  const batch =
    args.projects === "*" || (Array.isArray(args.projects) && args.projects.length > 0);

  for (;;) {
    const res = await doFetch(`${args.apiBase}${args.path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...deviceCallerHeaders(args.apiBase) },
      body: JSON.stringify({
        device_code: args.deviceCode,
        ...(batch ? { projects: args.projects } : {}),
        ...(!batch && args.project ? { project: args.project } : {}),
        ...(args.workspace ? { workspace: args.workspace } : {}),
      }),
    });
    const text = await res.text();
    let data: Record<string, unknown>;

    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }

    if (res.ok && (data.token || bothGrants(data))) {
      return { ok: true, data };
    }

    const error = String(data.error || "");

    if (res.ok && !error) {
      return {
        ok: false,
        reason: "error",
        message: `The device token endpoint answered ${res.status} without a token and without an OAuth error${
          text ? ` (${clipAtWord(text, 200)})` : ""
        }; the approval may have been consumed by an answer this client cannot read.`,
      };
    }

    const code = String(data.code || "").trim();
    const refusal = code ? { code, body: data } : {};

    if (error === "access_denied") {
      return {
        ok: false,
        reason: "denied",
        ...(data.message ? { message: String(data.message) } : {}),
        ...refusal,
      };
    }

    if (error === "expired_token") {
      const said = String(data.error_description || data.message || "").trim();

      return { ok: false, reason: "expired", ...(said ? { message: said } : {}) };
    }

    if (error === "slow_down") {
      interval += 5;
    } else if (error && error !== "authorization_pending") {
      return {
        ok: false,
        reason: "error",
        message: String(data.message || error),
        ...refusal,
      };
    } else if (!error && !res.ok) {
      const retryAfter = String(res.headers?.get?.("retry-after") ?? "").trim();

      return {
        ok: false,
        reason: "error",
        status: res.status,
        message: `Device token poll failed (${res.status}): ${
          typeof data.message === "string" && data.message !== text ? data.message : clipAtWord(text || "no response body", 200)
        }${res.status === 429 ? ` The platform rate-limited this poll${retryAfter ? ` and asks to wait ${/^\d+$/.test(retryAfter) ? ruleDuration(Number(retryAfter) * 1000, { sentence: true }) : `until ${retryAfter}`} before the next one` : ""}; the device code is still pending.` : ""}`,
        ...refusal,
      };
    }

    if (Date.now() + interval * 1000 >= deadline) {
      return { ok: false, reason: "pending" };
    }

    const waitMs = interval * 1000;

    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

export async function pollDeviceToken(args: {
  apiBase: string;
  path: string;
  project: string;
  deviceCode: string;
  interval: number;
  budgetMs: number;
  fetchImpl?: FetchImpl;
}): Promise<DevicePollResult> {
  const polled = await pollDeviceGrant(args);
  if (!polled.ok) return polled;

  try {
    const creds = persistTokenResponse({
      apiBase: args.apiBase,
      project: args.project,
      data: polled.data,
    });

    return { ok: true, creds };
  } catch (err: any) {
    return {
      ok: false,
      reason: "error",
      message: err?.message ? String(err.message) : String(err),
    };
  }
}

function grantToken(value: unknown): string {
  return value && typeof value === "object" ? String((value as { token?: unknown }).token || "").trim() : "";
}

export function bothGrants(data: Record<string, unknown>): boolean {
  return data.tokenKind === WORKSPACE_AND_PROJECT_KIND && Boolean(grantToken(data.workspaceGrant) && grantToken(data.projectGrant));
}

function clipAtWord(value: string, max: number): string {
  if (value.length <= max) return value;

  const space = value.lastIndexOf(" ", max);

  return `${value.slice(0, space > 0 ? space : max)} (cut)`;
}

function positiveNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);

  return Number.isFinite(n) && n > 0 ? n : fallback;
}
