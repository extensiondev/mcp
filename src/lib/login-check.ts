// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { envToken } from "./credential-scope";
import { readTokenClaims } from "./credential-source";
import { credentialStoreProblem, isMemberLogin, listCredentials } from "./credentials";
import { targetServer } from "./credential-server";
import { localMoment } from "./device-wait";
import { coversProject, defaultProjectRef, serverLogins } from "./path-project";
import { gatedToolPointer } from "./tool-policy";

export interface LoginCheck {
  check: "login";
  status: "info" | "warn";
  detail: string;
  remediation?: string;
}

function signInPointer(): string {
  return gatedToolPointer("extension_auth_login", {
    listed: 'To sign in, call extension_auth_login with action "login" and project "<workspace>/<project>".',
    does: "signs in to extension.dev",
  });
}

export function loginCheck(now = Date.now()): LoginCheck {
  const problem = credentialStoreProblem();

  if (problem) {
    return { check: "login", status: "warn", detail: `The login store at ${problem.path} exists but ${problem.reason}, so the logins on this machine cannot be read.`, remediation: "Fix or move that file; it may still hold logins." };
  }

  const seconds = Math.floor(now / 1000);
  const logins = listCredentials();
  const live = logins.filter((login) => !login.expiresAt || login.expiresAt > seconds);
  const named = (login: (typeof logins)[number]) => (isMemberLogin(login) ? `workspace ${login.workspaceSlug}` : `${login.workspaceSlug}/${login.projectSlug}`);
  const token = envToken();
  const claims = token ? readTokenClaims(token) : null;
  const tokenSentence = token ? ` EXTENSION_DEV_TOKEN is set${claims ? ` and belongs to ${claims.workspace}/${claims.project}` : ", but its claims could not be read"}; platform tools send it.` : "";

  if (live.length) {
    const server = targetServer();
    const here = live.filter((login) => login.server === server);
    const refOf = (login: (typeof logins)[number]) => `${login.workspaceSlug}/${login.projectSlug}`;
    const defaultRef = token ? "" : defaultProjectRef(here.map(refOf), serverLogins().kept);
    const chosen = defaultRef ? here.find((login) => coversProject([refOf(login)], defaultRef)) : undefined;

    if (!token && here.length && !chosen) {
      const rows = new Set(here.map((login) => login.key)).size;
      const covered = rows === here.length ? "" : ` covering ${here.length} projects`;

      return { check: "login", status: "info", detail: `Signed in to extension.dev with ${rows} live login${rows === 1 ? "" : "s"}${covered} on ${server}; none of them is the default there, so a token-scoped tool has to name \`project\`, or a projectPath whose project is one of them, and a call that names neither is refused.` };
    }

    const active = chosen ?? live.find((login) => login.active) ?? live[0]!;
    const others = live.length - 1;

    return {
      check: "login",
      status: "info",
      detail: `Signed in to extension.dev as ${named(active)} on ${active.server}${active.expiresAt ? `, until ${localMoment(new Date(active.expiresAt * 1000).toISOString())}` : ""}.${others ? ` ${others} more live login${others === 1 ? " is" : "s are"} stored.` : ""}${tokenSentence}`,
    };
  }

  const expired = logins.length ? ` ${logins.length === 1 ? `The stored login for ${named(logins[0]!)} has` : `All ${logins.length} stored logins have`} expired.` : "";

  return {
    check: "login",
    status: logins.length ? "warn" : "info",
    detail: `Not signed in to extension.dev.${expired}${tokenSentence} Local tools need no login; platform tools (publish, builds, stores) do.`,
    ...(token && claims ? {} : { remediation: signInPointer() }),
  };
}
