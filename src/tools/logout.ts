// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { MEMBER_PROJECT, clearCredentials, isMemberLogin, memberLabel, memberProjects, readCredentials, type StoredCredentials } from "../lib/credentials";
import { envelope } from "../lib/envelope";
import { resolveApiBase, safeApiBase } from "../lib/login-flow";
import { consoleProjectUrl } from "../lib/registry";
import { askServerIdentity } from "../lib/server-identity";

const ACCESS_TOKENS_PAGE = "project-settings/access-tokens";

async function tokenGone(creds: StoredCredentials | null, api?: string): Promise<boolean> {
  if (!creds?.token) return false;
  if (creds.expiresAt && creds.expiresAt <= Math.floor(Date.now() / 1000)) return true;

  const safe = safeApiBase(String(creds.api || "").trim() || resolveApiBase(api));
  if (!safe.ok) return false;

  const project = creds.projectSlug !== MEMBER_PROJECT ? creds.projectSlug : (memberProjects(creds)[0] ?? "");
  const answer = await askServerIdentity({ apiBase: safe.base, token: creds.token, ref: project ? { workspace: creds.workspaceSlug, project } : null });

  return answer.kind === "refused";
}

export async function clearLocalCredentials(project?: string, api?: string): Promise<string> {
  const wanted = String(project ?? "").trim();
  const creds = wanted ? readCredentials({ project: wanted, api }) : null;
  const gone = await tokenGone(creds, api);
  const revokeUrl =
    !gone && creds?.workspaceSlug && creds?.projectSlug
      ? consoleProjectUrl(
          { workspace: creds.workspaceSlug, project: creds.projectSlug },
          ACCESS_TOKENS_PAGE,
          api,
        )
      : null;

  const revokeUrlFor = (key: string): string | null => {
    const [workspaceSlug, projectSlug] = (key.split(" ").pop() ?? "").split("/");

    return workspaceSlug && projectSlug
      ? consoleProjectUrl({ workspace: workspaceSlug, project: projectSlug }, ACCESS_TOKENS_PAGE, api)
      : null;
  };

  const others = (count: number): string => `${count} other login${count === 1 ? " stays" : "s stay"}`;
  const serverSide = gone
    ? "The server no longer accepts this token (it expired or was revoked, or its project or workspace was deleted), so there is nothing left to revoke."
    : `The token stays valid server-side until it expires; ${revokeUrl ? `revoke it now at ${revokeUrl} (takes about a minute to propagate)` : "revoke it from the project's access-tokens page if needed"}.`;

  const result = clearCredentials({ ...(wanted ? { project: wanted } : {}), api });
  const scope = wanted
    ? creds && isMemberLogin(creds)
      ? `the member login for ${creds.workspaceSlug} (${memberLabel(creds)}, which read ${memberProjects(creds).join(", ")})`
      : `the login for ${creds ? `${creds.workspaceSlug}/${creds.projectSlug}` : wanted}`
    : result.removed.length > 1
      ? `all ${result.removed.length} stored logins`
      : "the stored login";

  if (result.failure) {
    return envelope({
      ok: false,
      command: "extension_auth",
      status: "logout-failed",
      error: {
        code: "E_CONFIG",
        name: "LogoutFailed",
        message: `Nothing was removed: ${result.failure}.`,
      },
      value: {
        cleared: false,
        removed: [],
        remaining: result.remaining,
        path: result.path,
      },
      hint: `The token is still stored on this machine and token-scoped tools still use it. Fix what stopped the removal at ${result.path} and log out again${revokeUrl ? `, or revoke the token itself at ${revokeUrl}, which ends it wherever it is stored` : gone ? "" : ", or revoke the token from the project's access-tokens page, which ends it wherever it is stored"}.`,
    });
  }

  return envelope({
    ok: true,
    command: "extension_auth",
    status: result.cleared ? "logged-out" : "nothing-to-clear",
    value: {
      cleared: result.cleared,
      removed: result.removed,
      remaining: result.remaining,
      revokeUrl: result.cleared && revokeUrl ? revokeUrl : null,
      ...(result.cleared && gone ? { tokenGone: true } : {}),
      ...(result.cleared && result.removed.length > 1
        ? { revokeUrls: Object.fromEntries(result.removed.map((key) => [key, revokeUrlFor(key)])) }
        : {}),
    },
    hint: result.cleared
      ? `Removed ${scope} from this machine${result.remaining.length ? `; ${others(result.remaining.length)} (${result.remaining.join(", ")})` : ""}. ${serverSide}`
      : wanted
        ? `No stored login matches ${wanted}. extension_auth_read (action: status) lists the logins on this machine.`
        : "No stored credentials to remove.",
  });
}
