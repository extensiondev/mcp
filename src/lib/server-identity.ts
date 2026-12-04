// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { bearerHeaders } from "./request-fetch";
import { withoutRedirects } from "./platform-fetch";
import { dropTrailing } from "./linear-text";

export type ServerIdentityAnswer =
  | { kind: "confirmed"; login: string; live: boolean; user?: string }
  | { kind: "refused" }
  | { kind: "unavailable"; detail: string };

const DEFAULT_TIMEOUT_MS = 5000;

export async function askServerIdentity(args: {
  apiBase: string;
  token: string;
  ref?: { workspace: string; project: string } | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ServerIdentityAnswer> {
  const fetchImpl = withoutRedirects(args.fetchImpl ?? fetch);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    args.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );

  try {
    const res = await fetchImpl(
      `${dropTrailing(args.apiBase, "/")}/api/cli/whoami`,
      {
        headers: {
          ...bearerHeaders(args.token, args.ref),
          accept: "application/json",
        },
        signal: controller.signal,
      },
    );

    if (res.status === 200) {
      const data = (await res.json().catch(() => null)) as {
        login?: unknown;
        live?: unknown;
        user?: unknown;
      } | null;
      const login = String(data?.login || "").trim();

      if (!login) {
        return {
          kind: "unavailable",
          detail: "the server answered 200 without a login",
        };
      }

      const user = typeof data?.user === "string" ? data.user.trim() : "";

      return { kind: "confirmed", login, live: data?.live === true, ...(user ? { user } : {}) };
    }

    if (res.status === 401) return { kind: "refused" };

    return {
      kind: "unavailable",
      detail: `the server answered ${res.status}, which is not a verdict on this credential`,
    };
  } catch (error: unknown) {
    return {
      kind: "unavailable",
      detail: (error as Error)?.message || "network error",
    };
  } finally {
    clearTimeout(timer);
  }
}
