// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { approvalLogin } from "./approval-scope";
import { envToken, requestCredential } from "./credential-scope";
import { resolveCredential } from "./credential-source";
import { pinnedProject, readCredentials } from "./credentials";
import { composedRefusal } from "./composed-refusal";
import { createdWorkspace } from "./created-workspaces";
import { isEnvelope, reframed } from "./envelope";
import { kernelHook, registeredKernelHooks } from "./kernel-hooks";
import { noLoginForProjectRefusal } from "./no-login-for-project";
import { clientProjectDir } from "./client-roots";
import { workspaceConnectAnswer } from "./store-connection";
import { inputValidationError } from "./validate-input";
import { runsOnPlatform, type ServerOptions } from "./tool-policy";

type Args = Record<string, unknown>;

const UNBOUND = new Set(["extension_auth", "extension_workspace_create", "extension_project_create"]);
const WORKSPACE_READS = new Set(["info", "projects", "usage"]);
const WORKSPACE_SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function takesProject(name: string, args: Args, inputSchema: Record<string, unknown>): boolean {
  if (!runsOnPlatform(name) || UNBOUND.has(name)) return false;

  const properties = inputSchema.properties;
  if (!properties || typeof properties !== "object" || !("project" in properties)) return false;
  if (name === "extension_preview_web" && args.share !== true) return false;
  if (name === "extension_workspace" && WORKSPACE_READS.has(text(args.action) || "info")) return false;

  return true;
}

function isConnect(name: string, args: Args): boolean {
  return (name === "extension_submit" || name === "extension_submit_check") && text(args.action) === "connect";
}

function takesPath(inputSchema: Record<string, unknown>): boolean {
  const properties = inputSchema.properties;

  return Boolean(properties && typeof properties === "object" && "projectPath" in properties);
}

function refOf(entry: { workspaceSlug: string; projectSlug: string }): string {
  return `${entry.workspaceSlug}/${entry.projectSlug}`.toLowerCase();
}

function namedRef(named: string, workspace: string, api?: string): string {
  if (!named.includes("/") && workspace) return `${workspace}/${named}`.toLowerCase();

  const stored = readCredentials({ project: named, api });

  return stored ? refOf(stored) : named.toLowerCase();
}

function resolvedRef(api?: string): string | null {
  const ref = resolveCredential({ api }).ref;

  return ref ? `${ref.workspace}/${ref.project}`.toLowerCase() : null;
}

function quoted(list: string[]): string {
  return list.map((entry) => `'${entry}'`).join(", ");
}

function refusal(name: string, status: string, message: string, hint: string, value: Args): string {
  return composedRefusal({
    ok: false,
    command: name,
    status,
    value,
    error: { code: "E_PROJECT_AMBIGUOUS", name: "ProjectAmbiguous", message },
    hint,
  });
}

function repositoryProject(named: string, args: Args, inputSchema: Record<string, unknown>, api?: string): { project: string; dir: string } | null {
  if (!named.includes("/") || requestCredential() || envToken() || readCredentials({ project: named, api })) return null;
  if (!registeredKernelHooks().includes("loginForRepository")) return null;

  const dir = (takesPath(inputSchema) ? text(args.projectPath) : "") || clientProjectDir();

  return dir ? (kernelHook("loginForRepository")?.(named, dir, api) ?? null) : null;
}

export type CallProject = { args: Args; answeredFor: string | null; note?: string } | { refused: string };

/* @invariant A PLATFORM CALL KNOWS WHICH PROJECT IT ANSWERS FOR BEFORE IT IS
 * SENT. A named project, a pin, the connection's own token,
 * EXTENSION_DEV_TOKEN and the login an approval was minted under each settle
 * it. Otherwise a project directory settles it (path-project.ts), and with
 * neither, the one stored login on the server, or the one this server chose
 * by signing in through it. With several logins, the client's one directory
 * (projectPath, its single root, or the working directory) settles it only
 * when its GitHub origin is exactly one stored login's '<workspace>/<project>'
 * (ledger 391), and the answer says so. Several stored logins and no way to tell them
 * apart is a refusal that lists them, never the newest one. A directory
 * whose project no stored login is for is a no-login-for-project refusal
 * that names the create or the login to finish, never another project's
 * login (ledger 287). The project an answer was made for leads its value as
 * answeredFor.
 */
/* @invariant A SHARE OF A BUILT DIST NEVER WAITS ON A PROJECT LOGIN. A
 * stranger with a dist learned on the fourth call that a share needed a
 * project, a platform build and an invite (ledger 1727). extension_preview_web
 * with share:true and a distPath whose folder no stored login is for goes
 * through with no project and rides the share sign-in, never another
 * project's login.
 */
function sharesBuiltDist(name: string, args: Args): boolean {
  return name === "extension_preview_web" && args.share === true && text(args.distPath) !== "";
}

/* @invariant A WORKSPACE READ IS BOUND BY THE WORKSPACE IT NAMES. Right
 * after extension_workspace_create, a read of the new workspace was refused
 * as ambiguous with every stored login listed, then sent with another
 * workspace's login and refused as "log in to that project" for a workspace
 * with no project (ledger 1755). A read naming workspace and no project goes
 * with a login on that workspace, the default first; settings, which reads
 * one project, asks among that workspace's logins only. With no login on
 * it nothing is sent: a workspace this server created answers
 * E_NO_PROJECT_YET with the project create as the one next call, any other
 * names the workspace login and the create, never the stored catalog.
 */
const WORKSPACE_TOOL = "extension_workspace";
const ANY_LOGIN_READS = new Set(["info", "projects", "usage"]);

function askedWorkspace(name: string, args: Args): string | null {
  if (name !== WORKSPACE_TOOL || text(args.project)) return null;

  const action = text(args.action) || "info";
  if (!ANY_LOGIN_READS.has(action) && action !== "settings") return null;

  const workspace = text(args.workspace).toLowerCase();

  return WORKSPACE_SLUG.test(workspace) ? workspace : null;
}

function workspacesOf(refs: string[]): string[] {
  return [...new Set(refs.map((ref) => ref.split("/")[0] ?? "").filter(Boolean))];
}

function noLoginOnWorkspace(name: string, workspace: string, live: string[], api?: string): string {
  const create = `extension_project_create {project: "${workspace}/<project>"}`;
  const others = workspacesOf(live);
  const signedIn = others.length ? `Signed in on this server, with logins on ${others.join(", ")}` : "No login is stored for this server yet";
  const made = createdWorkspace(workspace, api);

  if (made) {
    return composedRefusal({
      ok: false,
      command: name,
      status: "no-project-yet",
      value: { workspace, signedIn: others.length > 0, createdHere: true, projectCount: 0, nextStep: { tool: "extension_project_create", args: { project: `${workspace}/<project>` } } },
      error: {
        code: "E_NO_PROJECT_YET",
        name: "NoProjectYet",
        message: `Workspace ${workspace} exists${made.owner ? `, owned by ${made.owner}` : ""}: this server created it. It has no project yet, and a login is minted for a project, so no login can read it and nothing was sent. ${signedIn}.`,
      },
      hint: `Create its first project with ${create}; that approval leaves a login on ${workspace}, then call ${name} again.`,
    });
  }

  return composedRefusal({
    ok: false,
    command: name,
    status: "auth-required",
    value: { workspace, signedIn: others.length > 0, nextStep: { tool: "extension_auth_login", args: { action: "login", workspace, projects: "*" } } },
    error: {
      code: "E_AUTH_REQUIRED",
      name: "WorkspaceLoginMissing",
      message: `No login stored on this machine is on workspace ${workspace}, so nothing was sent. ${signedIn}.`,
    },
    hint: `Sign in to every project of ${workspace} with extension_auth_login {action: "login", workspace: "${workspace}", projects: "*"}, then call ${name} again. If ${workspace} has no project yet there is no login to give: ${create} creates the first and leaves its login.`,
  });
}

function bindWorkspaceRead(name: string, args: Args, workspace: string, api?: string): CallProject {
  const logins = kernelHook("serverLogins")(api);
  const own = logins.live.filter((ref) => ref.startsWith(`${workspace}/`));
  const kept = logins.kept && own.includes(logins.kept) ? logins.kept : null;
  const settings = (text(args.action) || "info") === "settings";
  const chosen = kept ?? (own.length === 1 || (own.length > 1 && !settings) ? (own[0] ?? null) : null);

  if (chosen) {
    return {
      args: { ...args, project: chosen },
      answeredFor: chosen,
      ...(own.length > 1 && !settings ? { note: `Read ${workspace} with the login for ${chosen}; every login on ${workspace} reads the same workspace.` } : {}),
    };
  }

  if (own.length) {
    return {
      refused: refusal(
        name,
        "project-ambiguous",
        `This machine holds ${own.length} logins on workspace ${workspace} (${own.join(", ")}), and settings reads one project's settings, so it was not sent.`,
        `Pass project: one of ${quoted(own)}.`,
        { workspace, logins: own },
      ),
    };
  }

  return { refused: noLoginOnWorkspace(name, workspace, logins.live, api) };
}

export function bindCallProject(
  name: string,
  args: Args,
  inputSchema: Record<string, unknown>,
  options: ServerOptions,
): CallProject {
  const api = text(args.api) || undefined;
  const held = approvalLogin();
  const readWorkspace = held || options.project || pinnedProject() || requestCredential() || envToken() ? null : askedWorkspace(name, args);

  if (readWorkspace) return bindWorkspaceRead(name, args, readWorkspace, api);
  if (!takesProject(name, args, inputSchema)) return { args, answeredFor: null };

  const named = text(args.project);

  if (held) return { args, answeredFor: refOf(held) };

  const viaRepository = named ? repositoryProject(named, args, inputSchema, api) : null;

  if (viaRepository) {
    return {
      args: { ...args, project: viaRepository.project },
      answeredFor: viaRepository.project,
      note: `Answered for ${viaRepository.project}: ${named.toLowerCase()} is the GitHub repository of ${viaRepository.dir}, and that folder builds ${viaRepository.project}.`,
    };
  }

  if (named) return { args, answeredFor: namedRef(named, text(args.workspace), api) };

  if (isConnect(name, args) && args.workspace !== undefined && args.workspace !== "") {
    const workspace = typeof args.workspace === "string" ? args.workspace : "";

    if (!WORKSPACE_SLUG.test(workspace)) {
      return {
        refused: inputValidationError(
          name,
          [{ path: "workspace", message: "a workspace slug is lowercase letters, digits and dashes, at most 100" }],
          undefined,
          "Pass workspace as the slug in the workspace's console address, such as 'acme'.",
        ),
      };
    }

    const stores = Array.isArray(args.browsers) ? args.browsers.map(text).filter(Boolean) : [];

    return { refused: workspaceConnectAnswer(name, workspace, stores, api) };
  }

  const sessionProject = name === "extension_submit" ? kernelHook("connectSessionProject")(args.connectSession) : null;
  if (sessionProject) return { args: { ...args, project: sessionProject }, answeredFor: sessionProject };
  if (options.project || pinnedProject() || requestCredential() || envToken()) return { args, answeredFor: resolvedRef(api) };

  const logins = kernelHook("serverLogins")(api);
  const projectPath = takesPath(inputSchema) ? text(args.projectPath) : "";
  const fallback = logins.kept ?? (logins.live.length === 1 ? (logins.live[0] ?? null) : null);

  if (projectPath) {
    const found = kernelHook("loginForPath")(projectPath, api);

    if (found.state === "match") {
      const other = fallback && fallback !== found.project ? fallback : null;
      const said = other || logins.live.length > 1;

      return {
        args: { ...args, project: found.project },
        answeredFor: found.project,
        ...(said
          ? { note: `Answered for ${found.project}, the project at projectPath (its ${found.via})${other ? `, not ${other}, this server's default login` : ""}.` }
          : {}),
      };
    }

    if (found.state === "unmatched") {
      if (sharesBuiltDist(name, args)) return { args: { ...args, shareSignInLane: true }, answeredFor: null };

      return {
        refused: noLoginForProjectRefusal({ name, callArgs: args, projectPath, named: found.named, defaultLogin: fallback, api }),
      };
    }
  }

  if (!fallback && logins.live.length > 1) {
    const dir = text(args.projectPath) || clientProjectDir();
    const origin = dir ? kernelHook("loginForOrigin")(dir, api) : null;

    if (dir && origin) {
      return {
        args: { ...args, project: origin.project },
        answeredFor: origin.project,
        note: `Answered for ${origin.project}, from the origin remote of ${dir} (github.com/${origin.owner}/${origin.repo}); ${logins.live.length} logins are stored, so pass project to answer for another.`,
      };
    }

    if (sharesBuiltDist(name, args)) return { args: { ...args, shareSignInLane: true }, answeredFor: null };

    const expired = logins.expired ?? [];
    const expiredSaid = expired.length
      ? ` ${quoted(expired)} ${expired.length === 1 ? "is stored too but has expired, so it is not a choice" : "are stored too but have expired, so they are not choices"}; extension_auth_login (action: login, project: "${expired[0]}") signs in again.`
      : "";
    const unbound = text(args.projectPath) ? "the folder at projectPath names no project this server could bind" : "the call named neither project nor projectPath";

    return {
      refused: refusal(
        name,
        "project-ambiguous",
        `This machine holds ${logins.live.length} logins for this server (${logins.live.join(", ")}) and ${unbound}, so it was not sent: the newest login could be another agent's project.`,
        isConnect(name, args)
          ? `Pass project: one of ${quoted(logins.live)}, or workspace: '<workspace>' for an account every project of that workspace uses.${expiredSaid}`
          : `Pass project: one of ${quoted(logins.live)}${takesPath(inputSchema) ? ", or projectPath for the extension's directory" : ""}.${expiredSaid}`,
        { logins: logins.live },
      ),
    };
  }

  return { args, answeredFor: fallback };
}

export function stampAnsweredFor(answer: string, answeredFor: string | null): string {
  if (!answeredFor) return answer;

  let parsed: unknown;

  try {
    parsed = JSON.parse(answer);
  } catch {
    return answer;
  }

  if (!isEnvelope(parsed)) return answer;

  const value = parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value) ? (parsed.value as Args) : null;
  if (parsed.value !== null && parsed.value !== undefined && !value) return answer;
  if (value && typeof value.answeredFor === "string") return answer;

  const frame = parsed as typeof parsed & { hint?: string };

  return reframed({
    ok: frame.ok,
    command: frame.command,
    status: frame.status,
    value: { answeredFor, ...(value ?? {}) },
    error: frame.error ?? undefined,
    warnings: frame.warnings,
    ...(frame.truncated !== undefined ? { truncated: frame.truncated } : {}),
    ...(frame.hint ? { hint: frame.hint } : {}),
  });
}
