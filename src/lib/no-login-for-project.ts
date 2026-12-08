// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { composedRefusal } from "./composed-refusal";
import { kernelHook } from "./kernel-hooks";

type Args = Record<string, unknown>;

export const NO_LOGIN_FOR_PROJECT_STATUS = "no-login-for-project";
export const NO_LOGIN_FOR_PROJECT_CODE = "E_NO_LOGIN_FOR_PROJECT";

/* @invariant A SHARE NEEDS A LOGIN, NOT A PROJECT OF ITS OWN. A share of a
 * folder no stored login is for was refused with steps to create that
 * project, while a login this machine already held would have shared it in
 * one call (ledger 1726). A share:true preview refusal names the live
 * logins as that route first, and says whose share list and allowance the
 * link lands in. Every other tool keeps the create or login steps alone.
 */
function shareThroughStoredLogin(name: string, callArgs: Args, api?: string): { logins: string[]; said: string } | null {
  if (name !== "extension_preview_web" || callArgs.share !== true) return null;

  const logins = kernelHook("serverLogins")(api).live;
  if (!logins.length) return null;

  const options = logins.map((login) => `'${login}'`).join(" or ");

  return {
    logins,
    said: `To share this build now, call this again with project: ${options}: a share needs a login, not a project of its own, so the link is made under that login, lists among that project's shares and is metered against its workspace's allowance.`,
  };
}

export function noLoginForProjectRefusal(args: {
  name: string;
  callArgs: Args;
  projectPath: string;
  named: string[];
  defaultLogin: string | null;
  api?: string;
}): string {
  const ref = args.named[0] ?? "";
  const next = kernelHook("unloggedProjectStep")(ref, args.projectPath, args.api);
  const local = kernelHook("localPreflightHalf")(args.name, args.callArgs, args.projectPath);
  const localSaid = "local" in local ? " The local half of the preflight is in value.local (STORE.md lines and the built icon); each store's readiness reads unknown until the project has a login." : "";
  const defaultSaid = args.defaultLogin ? ` The default login here is ${args.defaultLogin}, and it was not used in its place.` : "";
  const shareRoute = shareThroughStoredLogin(args.name, args.callArgs, args.api);

  return composedRefusal({
    ok: false,
    command: args.name,
    status: NO_LOGIN_FOR_PROJECT_STATUS,
    value: {
      projectPath: args.projectPath,
      named: args.named,
      ...next.value,
      ...(args.defaultLogin ? { defaultLogin: args.defaultLogin } : {}),
      ...(shareRoute ? { shareWith: shareRoute.logins } : {}),
      ...local,
    },
    error: {
      code: NO_LOGIN_FOR_PROJECT_CODE,
      name: "NoLoginForProject",
      message: `projectPath ${args.projectPath} is the project ${args.named.join(" or ")}, and no login stored on this machine is for it, so nothing was read or sent.${defaultSaid}`,
    },
    hint: `${shareRoute ? `${shareRoute.said} ` : ""}${next.hint}${localSaid}`,
  });
}
