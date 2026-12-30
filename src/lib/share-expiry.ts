// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { NO_TOKEN_MESSAGE } from "./credentials";
import { kernelHook } from "./kernel-hooks";
import { resolveApiBase, safeApiBase } from "./login-flow";
import { withoutRedirects } from "./platform-fetch";
import { platformHoldMessage, sawPlatformHold } from "./platform-hold";
import { resolveToken } from "./publish";
import { bearerHeaders } from "./request-fetch";

import type { ArtifactsOutcome, ListedArtifact } from "./artifacts-api";

export type ExtendedShare = ListedArtifact & { maxExpiresInDays?: number };

/* @invariant A SHARE'S EXPIRY IS SAID AS THE TIME LEFT, NEVER AS A CLOCK
 * (Cezar's ruling of 2026-12-10, "yes, 7 days default with option to
 * extend"; the hosted "See it" link says its hours since 2026-12-30). A new
 * share lives 7 days unless its creator asks otherwise, and a live one may
 * be moved up to maxExpiresInDays from now, which the platform measures from
 * the share's creation under the plan's window. The sentence counts the time
 * left from the answer's own expiresAt, rounded up so it never says a link
 * closes sooner than it does, in hours under two days and in days from there, names that room only from the answer's own fields, and says
 * nothing about extending when the answer carries no room.
 */
function timeLeft(expiresAt: unknown, now: number): string {
  const at = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  if (!Number.isFinite(at)) return "";

  if (at <= now) return "already";
  if (at - now < 3_600_000) return "in under an hour";

  const hours = Math.ceil((at - now) / 3_600_000);
  if (hours < 48) return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;

  return `in ${Math.ceil((at - now) / 86_400_000)} days`;
}

export function shareExpirySentence(expiresAt: unknown, maxExpiresInDays: unknown, now: number = Date.now()): string {
  const left = timeLeft(expiresAt, now);
  if (!left) return "";
  if (left === "already") return "It has already expired.";

  if (typeof maxExpiresInDays !== "number") return `It expires ${left}.`;
  if (maxExpiresInDays < 1) return `It expires ${left} and cannot be extended further on this plan.`;

  return `It expires ${left}; extension_shares_manage {action: "extend", expiresInDays} can move that to at most ${maxExpiresInDays} ${maxExpiresInDays === 1 ? "day" : "days"} from now.`;
}

export async function extendArtifact(options: {
  artifactId: string;
  expiresInDays: number;
  api?: string;
  token?: string;
  ref?: { workspace: string; project: string } | null;
  approvalId?: string;
  fetchImpl?: typeof fetch;
}): Promise<ArtifactsOutcome<ExtendedShare>> {
  const token = options.token ?? resolveToken({ api: options.api });
  if (!token) return { ok: false, error: { name: "SharesAuthError", message: NO_TOKEN_MESSAGE } };

  const apiCheck = safeApiBase(resolveApiBase(options.api), options.api);
  if (!apiCheck.ok) return { ok: false, error: { name: "SharesConfigError", message: apiCheck.message } };

  const url = `${apiCheck.base}/api/artifacts/${encodeURIComponent(options.artifactId)}`;
  const approvalId = String(options.approvalId || "").trim();
  let res: Response;

  try {
    res = await withoutRedirects(options.fetchImpl ?? fetch)(url, {
      method: "PATCH",
      headers: {
        ...bearerHeaders(token, options.ref),
        accept: "application/json",
        "content-type": "application/json",
        ...(approvalId ? { "x-extensiondev-approval": approvalId } : {}),
        ...kernelHook("identityHeaders")("extension_shares"),
      },
      body: JSON.stringify({ expiresInDays: options.expiresInDays }),
    });
  } catch (err: unknown) {
    return { ok: false, error: { name: "SharesNetworkError", message: `Could not reach ${url}: ${err instanceof Error ? err.message : String(err)}` } };
  }

  const text = await res.text();
  let data: Record<string, unknown>;

  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { message: text };
  }

  if (sawPlatformHold(res, data)) {
    return { ok: false, held: true, body: data, error: { name: "SharesHeld", status: res.status, message: platformHoldMessage(data, options.api) } };
  }

  if (!res.ok) {
    const code = typeof data.code === "string" ? data.code : "";

    return {
      ok: false,
      body: data,
      error: {
        name: res.status === 401 ? "SharesAuthError" : "SharesExtendError",
        status: res.status,
        ...(code ? { code } : {}),
        message: `Extending ${options.artifactId} was refused (${code || res.status}): ${typeof data.message === "string" ? data.message : "no message"} The share was not changed.`,
      },
    };
  }

  return { ok: true, data: { ...(data as unknown as ExtendedShare), artifactId: options.artifactId } };
}
