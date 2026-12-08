// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { serverOf, targetServer } from "./credential-server";
import { credentialsPath } from "./credentials";
import { requestCredential } from "./credential-scope";
import { devicePageOn, plainUserCode, pollDeviceGrant, requestDeviceCode } from "./device-flow";
import { codeExpiryFromStart, codeExpiresAt, forgetCodeExpiry, localClock, rememberCodeExpiry } from "./device-wait";
import { withFileLock, writePrivateJson } from "./private-file";

/* @invariant A SHARE SIGN-IN IS NOT A PROJECT LOGIN. Any signed-in account
 * may share a dist it already built, with no project, invite or platform
 * build (Cezar, 2026-12-08). Its token is minted on the "share" device
 * intent, www accepts it on /api/artifacts only and refuses it on every
 * other door. It lives in its own file beside the login store, with the
 * same 0600 file and 0700 folder, one entry per server, so the login store,
 * serverLogins, loginForPath and bindCallProject never see it. It is sent
 * only to /api/artifacts on the server it was minted for, with no project
 * header, and no answer, record or log carries it.
 */
export const SHARE_SIGN_IN_FILE = "share-sign-in.json";

export const SHARE_DEVICE_CODE_PATH = "/api/cli/device/code";

export const SHARE_DEVICE_TOKEN_PATH = "/api/cli/device/token";

const FIRST_POLL_MS = 4_000;

const RESUME_POLL_MS = 20_000;

export interface ShareSignIn {
  token: string;
  expiresAt: string;
  login: string | null;
  api: string;
}

interface ShareSignInFile {
  version: 1;
  entries: Record<string, ShareSignIn>;
}

export function shareSignInPath(): string {
  return path.join(path.dirname(credentialsPath()), SHARE_SIGN_IN_FILE);
}

function readFile(): ShareSignInFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(shareSignInPath(), "utf8")) as Partial<ShareSignInFile>;

    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === "object") {
      return { version: 1, entries: parsed.entries as Record<string, ShareSignIn> };
    }
  } catch {
  }

  return { version: 1, entries: {} };
}

function expiryOf(value: unknown, ttlSeconds: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value > 1e12 ? value : value * 1000).toISOString();
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();

  const ttl = typeof ttlSeconds === "number" && ttlSeconds > 0 ? ttlSeconds : 7 * 24 * 3600;

  return new Date(Date.now() + ttl * 1000).toISOString();
}

export function readShareSignIn(api?: string): ShareSignIn | null {
  if (requestCredential()) return null;

  const server = targetServer(api);
  const entry = readFile().entries[server];

  if (!entry || typeof entry.token !== "string" || !entry.token.trim()) return null;
  if (!(Date.parse(entry.expiresAt) > Date.now())) return null;

  return entry;
}

export function writeShareSignIn(apiBase: string, data: Record<string, unknown>): ShareSignIn {
  const token = String(data.token ?? "").trim();
  if (!token) throw new Error("The platform answered the share sign-in without a token.");

  const server = serverOf(apiBase);
  const entry: ShareSignIn = {
    token,
    expiresAt: expiryOf(data.expiresAt, data.ttlSeconds),
    login: typeof data.login === "string" && data.login.trim() ? data.login.trim() : null,
    api: server,
  };
  const file = shareSignInPath();

  withFileLock(file, "share sign-in", () => {
    const current = readFile();
    writePrivateJson(file, { version: 1, entries: { ...current.entries, [server]: entry } });
  });

  return entry;
}

export function clearShareSignIn(api?: string): boolean {
  const server = targetServer(api);
  const file = shareSignInPath();

  return withFileLock(file, "share sign-in", () => {
    const current = readFile();
    if (!current.entries[server]) return false;

    const entries = { ...current.entries };
    delete entries[server];
    writePrivateJson(file, { version: 1, entries });

    return true;
  });
}

export type ShareSignInStep =
  | { state: "signed-in"; signIn: ShareSignIn }
  | { state: "pending"; deviceCode: string; userCode: string | null; approveAt: string | null; expiresAt: string | null }
  | { state: "refused"; message: string; code?: string };

export async function shareSignInStep(args: { apiBase: string; deviceCode?: string; fetchImpl?: typeof fetch }): Promise<ShareSignInStep> {
  let deviceCode = String(args.deviceCode ?? "").trim();
  let userCode: string | null = null;
  let approveAt: string | null = null;
  let interval = 5;
  let expiresAt = deviceCode ? codeExpiresAt(deviceCode) : null;

  if (!deviceCode) {
    try {
      const start = await requestDeviceCode({
        apiBase: args.apiBase,
        path: SHARE_DEVICE_CODE_PATH,
        intent: "share",
        ...(args.fetchImpl ? { fetchImpl: args.fetchImpl } : {}),
      });

      deviceCode = start.deviceCode;
      userCode = plainUserCode(start.userCode);
      approveAt = devicePageOn(args.apiBase, start.verificationUriComplete || start.verificationUri);
      interval = start.interval;
      expiresAt = codeExpiryFromStart(start.expiresIn);
      rememberCodeExpiry(deviceCode, expiresAt);
    } catch (err) {
      const said = err as Error & { serverMessage?: string; serverCode?: string };

      return { state: "refused", message: said.serverMessage ?? said.message, ...(said.serverCode ? { code: said.serverCode } : {}) };
    }
  }

  const poll = await pollDeviceGrant({
    apiBase: args.apiBase,
    path: SHARE_DEVICE_TOKEN_PATH,
    deviceCode,
    interval,
    budgetMs: args.deviceCode ? RESUME_POLL_MS : FIRST_POLL_MS,
    ...(args.fetchImpl ? { fetchImpl: args.fetchImpl } : {}),
  });

  if (poll.ok) {
    forgetCodeExpiry(deviceCode);

    if (poll.data.tokenKind !== "share") {
      return { state: "refused", message: "The platform answered this approval with a token that is not a share sign-in, so it was not stored or used." };
    }

    return { state: "signed-in", signIn: writeShareSignIn(args.apiBase, poll.data) };
  }

  if (poll.reason === "pending") return { state: "pending", deviceCode, userCode, approveAt, expiresAt };

  forgetCodeExpiry(deviceCode);

  return {
    state: "refused",
    message: poll.message ?? (poll.reason === "expired" ? "The approval code expired before anyone approved it." : "The approval was denied."),
    ...(poll.code ? { code: poll.code } : {}),
  };
}

export function sharePendingHint(step: Extract<ShareSignInStep, { state: "pending" }>, again: string): string {
  const page = step.approveAt ? `Open ${step.approveAt}${step.userCode ? ` (code ${step.userCode} is pre-filled)` : ""}` : "Open the device page the platform named";
  const until = step.expiresAt ? `; the code expires at ${localClock(step.expiresAt)}` : "";

  return `Sharing needs a sign-in with any extension.dev account, and no project, invite or platform build. ${page} and approve "Authorize sharing"${until}. Show the person the link, then ${again} with deviceCode: '${step.deviceCode}'. The sign-in lasts 7 days and only shares builds.`;
}
