// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createHash } from "node:crypto";

import { serverOf } from "./credential-server";
import { liveAt, readCredentials, type StoredCredentials } from "./credentials";

/* @invariant A DEVICE CODE THIS SERVER REDEEMED ANSWERS THE SAME LOGIN
 * AGAIN, AND NOTHING MORE (ledger 1788). The platform spends a code the
 * moment it mints, so a second poll with it reads "expired", and an agent
 * that believes it starts a new login the person approves for nothing.
 * This process keeps, for at most REDEEMED_CAP codes and DEVICE_CODE_LIFE
 * after each redemption, a sha256 of the server and the code beside the
 * scope it was asked for and the login refs it stored: never the code, never
 * a token. A replay with the same scope answers from the store as it stands
 * (the stored expiry, not a new one, and only while every login it named is
 * still there and live); any other replay goes to the platform as before.
 */
const REDEEMED_CAP = 16;
const DEVICE_CODE_LIFE_MS = 900_000;

export interface RedeemedLogin {
  scope: string;
  refs: string[];
}

interface Redeemed extends RedeemedLogin {
  at: number;
}

const redeemed = new Map<string, Redeemed>();

function keyOf(apiBase: string, deviceCode: string): string {
  return createHash("sha256").update(`${serverOf(apiBase)}\n${deviceCode}`).digest("hex");
}

function prune(now: number): void {
  for (const [key, record] of redeemed) {
    if (now - record.at >= DEVICE_CODE_LIFE_MS) redeemed.delete(key);
  }

  while (redeemed.size > REDEEMED_CAP) {
    const oldest = redeemed.keys().next().value;
    if (oldest === undefined) break;

    redeemed.delete(oldest);
  }
}

export function rememberRedeemedCode(apiBase: string, deviceCode: string, login: RedeemedLogin, now = Date.now()): void {
  const code = String(deviceCode || "").trim();
  if (!code || login.refs.length === 0) return;

  const key = keyOf(apiBase, code);
  redeemed.delete(key);
  redeemed.set(key, { scope: login.scope, refs: [...login.refs], at: now });
  prune(now);
}

export function redeemedLogins(
  apiBase: string,
  deviceCode: string,
  scope: string,
  now = Date.now(),
): { at: string; logins: StoredCredentials[] } | null {
  prune(now);
  const record = redeemed.get(keyOf(apiBase, String(deviceCode || "").trim()));
  if (!record || record.scope !== scope) return null;

  const logins = record.refs.map((ref) => readCredentials({ project: ref, api: apiBase }));
  const nowSeconds = Math.floor(now / 1000);

  if (logins.some((login) => !login?.token || !liveAt(login, nowSeconds))) return null;

  return { at: new Date(record.at).toISOString(), logins: logins as StoredCredentials[] };
}
