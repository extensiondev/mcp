// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE, PROJECT_PATH } from "../lib/common-schema";
import { workspaceOfBareProject } from "../lib/credentials";
import { appendWarnings } from "../lib/envelope-warnings";
import { DEVICE_WAIT_MAX_SECONDS, deviceWaitDescription } from "../lib/device-wait";
import { envelope } from "../lib/envelope";
import { resolveApiBase, safeApiBase } from "../lib/login-flow";
import { clearShareSignIn, readShareSignIn, sharePendingHint, shareSignInStep } from "../lib/share-sign-in";
import { loginToProject, loginToProjects, loginToWorkspace } from "./login";
import { LOGIN_LIFETIMES, readLoginLifetime } from "../lib/login-lifetime";
import { WORKSPACE_WILDCARD } from "../lib/project-batch";
import { readIdentity } from "./whoami";
import { clearLocalCredentials, clearWorkspaceCredentials } from "./logout";
import { projectAtPath } from "./auth-local";

export const schema = {
  name: "extension_auth",
  description:
    "Sign in to an extension.dev project (a code on the linked device page, then deviceCode), list stored logins, or clear them. Answers the login; identity is the stored token, not the working directory, and value.tokenCheck.verdict is confirmed, refused or unavailable. A login lasts 7 days, or what lifetime says (CI: Access tokens).",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: {
        type: "string",
        enum: ["status", "login", "logout"],
        default: "status",
        description: "logout deletes only the local login.",
      },
      project: {
        type: "string",
        description: "'{workspace}/{project}', the slugs the console shows for the project.",
      },
      projectPath: {
        ...PROJECT_PATH,
        description: "login: the directory whose GitHub origin names the project.",
      },
      projects: {
        type: ["array", "string"],
        items: { type: "string" },
        description: "login: 1 to 20 existing projects of one workspace, at most 48 characters each, or \"*\" with workspace.",
      },
      workspace: {
        type: "string",
        description: "login: every project of this workspace, as projects: \"*\"; logout: every login of it, no other.",
      },
      deviceCode: {
        type: "string",
        description: "login: resume token.",
      },
      share: {
        type: "boolean",
        description: "login: a share sign-in, any account and no project, that only shares built dists; logout: clear it.",
      },
      lifetime: {
        type: "string",
        enum: [...LOGIN_LIFETIMES],
        default: "week",
        description: "login: how long it lasts.",
      },
      waitSeconds: {
        type: "number",
        minimum: 0,
        maximum: DEVICE_WAIT_MAX_SECONDS,
        description: deviceWaitDescription(),
      },
      api: API_BASE,
    },
    required: [],
  },
};

async function shareSignIn(action: string, deviceCode: string | undefined, api: string | undefined): Promise<string> {
  if (action === "logout") {
    const cleared = clearShareSignIn(api);

    return envelope({ ok: true, command: "extension_auth", status: cleared ? "logged-out" : "not-logged-in", value: { signIn: "share", cleared } });
  }

  const held = readShareSignIn(api);

  if (held && !deviceCode) {
    return envelope({ ok: true, command: "extension_auth", status: "logged-in", value: { signIn: "share", login: held.login, expiresAt: held.expiresAt } });
  }

  const apiCheck = safeApiBase(resolveApiBase(api), api);

  if (!apiCheck.ok) {
    return envelope({ ok: false, command: "extension_auth", status: "login-failed", error: { code: "E_AUTH_FAILED", message: apiCheck.message } });
  }

  const step = await shareSignInStep({ apiBase: apiCheck.base, ...(deviceCode ? { deviceCode } : {}) });

  if (step.state === "signed-in") {
    return envelope({
      ok: true,
      command: "extension_auth",
      status: "logged-in",
      value: { signIn: "share", login: step.signIn.login, expiresAt: step.signIn.expiresAt },
      hint: "extension_preview_web share:true with a distPath now shares a built extension with no project.",
    });
  }

  if (step.state === "pending") {
    return envelope({
      ok: true,
      command: "extension_auth",
      status: "authorization-pending",
      value: { signIn: "share", deviceCode: step.deviceCode, ...(step.userCode ? { userCode: step.userCode } : {}), ...(step.approveAt ? { verificationUriComplete: step.approveAt } : {}), ...(step.expiresAt ? { expiresAt: step.expiresAt } : {}) },
      hint: sharePendingHint(step, "call extension_auth_login (action: login, share: true) again"),
    });
  }

  return envelope({ ok: false, command: "extension_auth", status: "login-failed", error: { code: "E_AUTH_FAILED", message: `The share sign-in did not complete: ${step.message}` }, value: { signIn: "share" } });
}

function listMisuse(message: string): string {
  return envelope({
    ok: false,
    command: "extension_auth",
    status: "bad-request",
    error: { code: "E_BAD_REQUEST", name: "BadRequest", message },
  });
}

export async function handler(args: {
  action?: string;
  project?: string;
  projectPath?: string;
  projects?: unknown;
  workspace?: string;
  deviceCode?: string;
  waitSeconds?: unknown;
  lifetime?: unknown;
  share?: boolean;
  api?: string;
}): Promise<string> {
  const action = args.action ?? "status";
  const lifetime = readLoginLifetime(args.lifetime);

  if (action === "login" && !lifetime) {
    return listMisuse(`lifetime must be one of ${LOGIN_LIFETIMES.map((name) => `"${name}"`).join(", ")}; got ${JSON.stringify(args.lifetime)}. Leave it out for a login that lasts 7 days.`);
  }

  const workspace = String(args.workspace ?? "").trim();
  const hasWorkspace = workspace !== "";
  const named = String(args.project ?? "").trim();
  const impliedWildcard = action === "login" && hasWorkspace && (args.projects === undefined || args.projects === null) && !named;
  const projects = impliedWildcard ? WORKSPACE_WILDCARD : args.projects;
  const hasList = projects !== undefined && projects !== null;
  const wildcard = projects === WORKSPACE_WILDCARD;

  if (action === "logout" && args.share !== true && (hasWorkspace || hasList)) {
    if (hasWorkspace && !named && (!hasList || wildcard)) return clearWorkspaceCredentials(workspace, args.api);

    return listMisuse(
      `logout does not take a list: it removes one login or every login of one workspace. One login: extension_auth_login {action: "logout", project: "<workspace>/<project>"}. A workspace: extension_auth_login {action: "logout", workspace: "${workspace || "<workspace>"}"}.`,
    );
  }

  if (hasWorkspace && action === "login" && (Array.isArray(projects) || named)) {
    return listMisuse(
      `Pass workspace or ${named ? "project" : "a projects list"}, not both. Every project of ${workspace}: extension_auth_login {action: "login", workspace: "${workspace}", projects: "*"}. Only some: extension_auth_login {action: "login", projects: ["${workspace}/<project>", ...]}.`,
    );
  }

  if (hasWorkspace && !wildcard) {
    return listMisuse(
      'workspace is a login input that means projects: "*" (every project of that workspace). To sign in to some of its projects, name them in projects instead.',
    );
  }

  if (typeof projects === "string" && !wildcard) {
    return listMisuse(
      `projects must be an array of '<workspace>/<project>' names, or the string "*" with workspace; got ${JSON.stringify(args.projects)}.`,
    );
  }

  if (hasList && action !== "login") {
    return listMisuse(
      `projects is a login input: action '${action}' does not take a list. Use project to name one login, or call once per project.`,
    );
  }

  if (args.share === true && (action === "login" || action === "logout")) return shareSignIn(action, args.deviceCode, args.api);

  if (action === "logout") return clearLocalCredentials(args.project, args.api);

  if (action === "login" && hasList) {
    if (named) {
      return listMisuse(
        "Pass either project (one login) or projects (one approval for several), not both.",
      );
    }

    if (wildcard) {
      const out = await loginToWorkspace({
        workspace: args.workspace,
        deviceCode: args.deviceCode,
        waitSeconds: args.waitSeconds,
        lifetime: lifetime ?? undefined,
        api: args.api,
      });

      return impliedWildcard ? appendWarnings(out, [`workspace alone means projects: "*", so this login covers every project of ${workspace}.`]) : out;
    }

    return loginToProjects({
      projects,
      deviceCode: args.deviceCode,
      waitSeconds: args.waitSeconds,
      lifetime: lifetime ?? undefined,
      api: args.api,
    });
  }

  if (action === "login") {
    const projectPath = String(args.projectPath ?? "").trim();
    const atPath = !named && projectPath ? projectAtPath(projectPath, args.api) : null;

    if (!named && projectPath && !atPath) {
      return listMisuse(
        `projectPath ${projectPath} names no project: no stored login matches its package.json name or GitHub origin, and it has no github.com origin. Pass project as '<workspace>/<project>'.`,
      );
    }

    const bare = named && !named.includes("/") ? workspaceOfBareProject(named, args.api) : null;
    const out = await loginToProject({
      project: atPath?.project ?? (bare?.resolved ? bare.project : named),
      deviceCode: args.deviceCode,
      waitSeconds: args.waitSeconds,
      lifetime: lifetime ?? undefined,
      api: args.api,
    });

    if (bare?.resolved) return appendWarnings(out, [`Logging in to ${bare.project}: project named no workspace, and ${bare.candidates[0]} is the one workspace this machine's logins name for it.`]);

    return atPath ? appendWarnings(out, [`Logging in to ${atPath.project}, the project at projectPath (${atPath.via}).`]) : out;
  }

  return readIdentity(undefined, args.api, args.project);
}
