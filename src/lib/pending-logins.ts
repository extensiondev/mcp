// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { serverOf } from "./credential-server";
import { credentialsPath } from "./credentials";
import { withFileLock, writePrivateJson } from "./private-file";

import type { LoginLifetime } from "./login-lifetime";

export interface PendingLogin {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresAt: string;
  interval: number;
  lifetime: LoginLifetime;
}

type PendingFile = Record<string, Record<string, PendingLogin>>;

function pendingLoginsPath(): string {
  return path.join(path.dirname(credentialsPath()), "pending-logins.json");
}

function readPending(): PendingFile {
  try {
    const data = JSON.parse(fs.readFileSync(pendingLoginsPath(), "utf8"));

    return data && typeof data === "object" && !Array.isArray(data) ? (data as PendingFile) : {};
  } catch {
    return {};
  }
}

function isPending(value: unknown): value is PendingLogin {
  const record = value as Partial<PendingLogin> | null;

  return (
    Boolean(record) &&
    typeof record?.deviceCode === "string" &&
    typeof record.userCode === "string" &&
    typeof record.verificationUri === "string" &&
    typeof record.expiresAt === "string"
  );
}

function live(record: PendingLogin, now: number): boolean {
  const expires = Date.parse(record.expiresAt);

  return Number.isFinite(expires) && expires > now;
}

function rewrite(change: (pending: PendingFile) => void): void {
  const file = pendingLoginsPath();

  withFileLock(file, "pending logins record", () => {
    const pending = readPending();
    change(pending);
    const now = Date.now();

    for (const [server, byRef] of Object.entries(pending)) {
      if (!byRef || typeof byRef !== "object") {
        delete pending[server];
        continue;
      }

      for (const [ref, record] of Object.entries(byRef)) {
        if (!isPending(record) || !live(record, now)) delete byRef[ref];
      }

      if (Object.keys(byRef).length === 0) delete pending[server];
    }

    if (Object.keys(pending).length === 0) {
      fs.rmSync(file, { force: true });

      return;
    }

    writePrivateJson(file, pending);
  });
}

export function rememberPendingLogin(apiBase: string, project: string, record: PendingLogin): void {
  try {
    rewrite((pending) => {
      const server = serverOf(apiBase);
      pending[server] = { ...(pending[server] ?? {}), [project.toLowerCase()]: record };
    });
  } catch {
  }
}

export function forgetPendingLogin(apiBase: string, project: string, deviceCode?: string): void {
  if (!fs.existsSync(pendingLoginsPath())) return;

  try {
    rewrite((pending) => {
      const byRef = pending[serverOf(apiBase)];
      const ref = project.toLowerCase();
      if (byRef?.[ref] && (!deviceCode || byRef[ref].deviceCode === deviceCode)) delete byRef[ref];
    });
  } catch {
  }
}

export function pendingLogin(apiBase: string, project: string, lifetime: LoginLifetime): PendingLogin | null {
  const record = readPending()[serverOf(apiBase)]?.[project.toLowerCase()];

  return record && isPending(record) && live(record, Date.now()) && record.lifetime === lifetime ? record : null;
}
