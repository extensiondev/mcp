// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { MEMBER_PROJECT, clearCredentials, isMemberLogin, memberLabel, memberProjects, readCredentialStore, readCredentials, type StoredCredentials } from "../lib/credentials";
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

/* @invariant A REVOKE LINK NEVER CARRIES `*` AS A PROJECT (ledger 1722).
 * A member login is stored under `<workspace>/*`, and no console page lives
 * at that address. The token is listed on the access-tokens page of every
 * project it reads, and revoking it there revokes it under all of them, so
 * the link names the first project it read; with no project on record there
 * is no link and the hint says where to go.
 */
function revokePageOf(entry: StoredCredentials, api?: string): string | null {
  const workspace = entry.workspaceSlug;
  const project = isMemberLogin(entry) || entry.projectSlug === MEMBER_PROJECT ? (memberProjects(entry)[0] ?? "") : entry.projectSlug;

  return workspace && project ? consoleProjectUrl({ workspace, project }, ACCESS_TOKENS_PAGE, api) : null;
}

export async function clearLocalCredentials(project?: string, api?: string): Promise<string> {
  const wanted = String(project ?? "").trim();
  const read = wanted ? readCredentials({ project: wanted, api }) : null;
  const creds = read?.movedFrom ? null : read;
  const gone = await tokenGone(creds, api);
  const stored = readCredentialStore()?.entries ?? {};
  const revokeUrl = !gone && creds ? revokePageOf(creds, api) : null;
  const revokeUrlFor = (key: string): string | null => (stored[key] ? revokePageOf(stored[key], api) : null);
  const memberNote =
    creds && isMemberLogin(creds) && revokeUrl
      ? " A member login is one token listed under every project it reads, so revoking it there ends it for all of them."
      : "";
  const pageToRevoke =
    creds && isMemberLogin(creds)
      ? `revoke it from the access-tokens page of any project in ${creds.workspaceSlug} (Project settings, Access tokens), which ends it for every project`
      : "revoke it from the project's access-tokens page if needed";

  const others = (count: number): string => `${count} other login${count === 1 ? " stays" : "s stay"}`;
  const serverSide = gone
    ? "The server no longer accepts this token (it expired or was revoked, or its project or workspace was deleted), so there is nothing left to revoke."
    : `The token stays valid server-side until it expires; ${revokeUrl ? `revoke it now at ${revokeUrl} (takes 1m to propagate)` : pageToRevoke}.${memberNote}`;

  const result = clearCredentials({ ...(wanted ? { project: wanted } : {}), api });
  const scope = wanted
    ? creds && isMemberLogin(creds)
      ? `the member login for ${creds.workspaceSlug} (${memberLabel(creds)}, which read ${memberProjects(creds).join(", ")})`
      : `the login for ${creds ? `${creds.workspaceSlug}/${creds.projectSlug}` : wanted}`
    : result.removed.length > 1
      ? `all ${result.removed.length} stored logins`
      : "the stored login";

  const names = (list: string[]): string => `${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;
  const aliasNote = result.aliases?.length
    ? `, with ${result.aliases.length === 1 ? "the old name" : `${result.aliases.length} old names`} that led to it (${names(result.aliases)})`
    : "";
  const alias = result.alias;
  const aliasScope = alias
    ? `${alias.name}, an old name of ${alias.to}${aliasNote}; ${alias.stored ? `the login for ${alias.to} stays, and extension_auth_login {action: "logout", project: "${alias.to}"} removes it` : `${alias.to} is no longer stored`}`
    : "";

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
      ...(result.aliases?.length ? { aliases: result.aliases } : {}),
      ...(alias ? { alias } : {}),
      ...(result.cleared && gone ? { tokenGone: true } : {}),
      ...(result.cleared && result.removed.length > 1
        ? { revokeUrls: Object.fromEntries(result.removed.map((key) => [key, revokeUrlFor(key)])) }
        : {}),
    },
    hint: alias
      ? `Removed ${aliasScope}.`
      : result.cleared
        ? `Removed ${scope}${aliasNote} from this machine${result.remaining.length ? `; ${others(result.remaining.length)} (${result.remaining.join(", ")})` : ""}. ${serverSide}`
        : wanted
          ? `No stored login matches ${wanted}. extension_auth_read (action: status) lists the logins on this machine.`
          : "No stored credentials to remove.",
  });
}

export function clearWorkspaceCredentials(workspace: string, api?: string): string {
  const wanted = workspace.trim().toLowerCase();
  const stored = readCredentialStore()?.entries ?? {};
  const result = clearCredentials({ workspace: wanted, api });
  const revokeUrls = Object.fromEntries(result.removed.map((key) => [key, stored[key] ? revokePageOf(stored[key], api) : null]));
  const kept = result.remaining.length
    ? ` Kept ${result.remaining.length} login${result.remaining.length === 1 ? "" : "s"} outside ${wanted}, untouched: ${result.remaining.join(", ")}.`
    : "";

  if (result.failure) {
    return envelope({
      ok: false,
      command: "extension_auth",
      status: "logout-failed",
      error: { code: "E_CONFIG", name: "LogoutFailed", message: `Nothing was removed: ${result.failure}.` },
      value: { cleared: false, workspace: wanted, removed: [], remaining: result.remaining, path: result.path },
      hint: `The logins of ${wanted} are still stored on this machine. Fix what stopped the removal at ${result.path} and log out again.`,
    });
  }

  return envelope({
    ok: true,
    command: "extension_auth",
    status: result.cleared ? "logged-out" : "nothing-to-clear",
    value: { cleared: result.cleared, workspace: wanted, removed: result.removed, remaining: result.remaining, ...(result.cleared ? { revokeUrls } : {}) },
    hint: result.cleared
      ? `Removed every login of ${wanted} from this machine: ${result.removed.join(", ")}.${kept} Each token stays valid server-side until it expires; value.revokeUrls names the access-tokens page that revokes each one.`
      : `No stored login belongs to ${wanted}, so nothing was removed.${kept} extension_auth_read (action: status) lists the logins on this machine.`,
  });
}
