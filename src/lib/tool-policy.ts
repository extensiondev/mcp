// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { PROJECT_PIN_ENV, isProjectRef, pinnedProject, sameProject } from "./credentials";
import { envelope } from "./envelope";
import { sameStoredProject } from "./project-identity";
import { submitShips } from "./submit-action-safety";
import { TOOL_ANNOTATIONS, type ToolAnnotations } from "./tool-annotations";
import { approvalsRequestRefused, requestedArgs } from "./approvals-request";
import { TOOL_RENAMES, TOOL_TWINS, TWIN_ALIASES, twinArgs, twinRefusal } from "./tool-twins";
import { AUDIENCE_DEFAULT_ENGINES, AUDIENCE_ENGINES, AUDIENCE_ROUTES, AUDIENCE_VIEWS, RELEASE_TOOL, SHARE_TOOL, WITHDRAW_TOOL } from "./audience-bodies";
import { AUDIENCE_VIEW_REFUSALS } from "./audience-tools";

export type { ToolAnnotations } from "./tool-annotations";

export type FeatureGroup = "local" | "platform" | "extras" | "hosted";

export const FEATURE_GROUPS: FeatureGroup[] = ["local", "platform", "extras"];

export const HOSTED_FEATURE_GROUP = "hosted" satisfies FeatureGroup;

export const HOSTED_ONLY_TOOL_NAMES = ["extension_source_read", "extension_source_write"] as const;

export const FEATURES_ENV = "EXTENSION_DEV_FEATURES";
export const NO_SHIP_ENV = "EXTENSION_DEV_NO_SHIP";

type Args = Record<string, unknown>;

export interface ToolPolicy {
  group: FeatureGroup;
  platformWhen?: (args: Args) => boolean;
  annotations: ToolAnnotations;
  ships?: "always" | ((args: Args) => boolean);
  untrusted?: true;
  onThisMachine?: true;
  liveSession?: true;
  actsAs?: { tool: string; route?: (args: Args) => string; refuse: (args: Args) => string | null; args?: (args: Args) => Args; askingOnly?: true };
  aliasOf?: string[];
  internal?: true;
}

/* @invariant EVERY TOOL CARRIES A TITLE, THE VERB PHRASE A CLIENT SHOWS IN A
 * CONSENT PROMPT. Without one the person approving a call reads the raw tool
 * name; with one they read what the call does, the same words the approval
 * page uses for the act. Two to five words, a capital verb first.
 */
export const TOOL_TITLES: Record<string, string> = {
  extension_create: "Create an extension",
  extension_templates_read: "List the templates",
  extension_docs_search: "Search the docs",
  extension_feature_plan: "Plan a feature",
  extension_build: "Build the extension locally",
  extension_dev: "Run the dev session",
  extension_start: "Start a browser",
  extension_wait: "Wait for the session",
  extension_stop: "Stop the session",
  extension_manifest_validate: "Validate the manifest",
  extension_theme_verify: "Verify a theme",
  extension_analyze: "Analyze the extension",
  extension_assert: "Assert on a page",
  extension_inspect: "Inspect a live page",
  extension_dom_snapshot: "Snapshot the page",
  extension_element: "Act on an element",
  extension_screenshot: "Take a screenshot",
  extension_try: "Try a published extension",
  extension_installed_read: "List the loaded extensions",
  extension_logs_read: "Read the console",
  extension_doctor: "Diagnose the session",
  extension_eval: "Evaluate code in a context",
  extension_storage: "Read or write storage",
  extension_network: "Stub network responses",
  extension_reload: "Reload the extension",
  extension_open: "Open a surface",
  extension_browsers: "Install and remove browsers",
  extension_auth: "Log in to extension.dev",
  extension_workspace_create: "Create a workspace",
  extension_project_create: "Create a project",
  extension_preview_web: "Preview on the web",
  extension_shares: "Manage share links",
  extension_publish: "Publish a build link",
  extension_release_read: "Read the release status",
  extension_release_destinations: "Release to destinations",
  extension_share: "Make or extend share links",
  extension_release: "Release a build",
  extension_send_to_store: "Send to a store",
  extension_withdraw: "Withdraw a build",
  extension_audience_read: "Read who has which build",
  extension_approvals: "List or revoke approvals",
  extension_builds: "Read and download builds",
  extension_builds_act: "Rebuild and configure builds",
  extension_workspace: "Read or change the workspace",
  extension_release_promote: "Promote a release",
  extension_submit: "Submit to a store",
  extension_approvals_request: "Request an owner's approval",
  extension_source_read: "Read the stored source",
  extension_source_write: "Change the stored source",
};

export function toolTitle(name: string): string {
  return TOOL_TITLES[name] ?? name;
}

/* @invariant CLAUDE CODE LOADS THE ENTRY TOOLS UPFRONT AND ASKS A PERSON
 * BEFORE EVERY ACT THAT SHIPS. Claude Code defers MCP tools behind its tool
 * search and reads two keys from a listed tool's `_meta`:
 * `anthropic/alwaysLoad` keeps a tool in context from the first turn, and
 * `anthropic/requiresUserInteraction` shows the permission prompt on every
 * call, in auto and bypass modes too, with no "don't ask again". The entry
 * tools are the two an agent starts from (a new extension, a running one);
 * each upfront tool costs context, so the list stays this short. The acts
 * that ship are the three that send a build to people (a store submit, a
 * published build link, a release promote); each still asks the owner's
 * approval on extension.dev as well. Other clients ignore both keys. Since
 * 13.0.0 those acts are the audience tools that reach people: a share link,
 * a release, a store send, and a withdraw, which takes a build back from
 * them.
 */
export const ALWAYS_LOAD_TOOLS: readonly string[] = ["extension_create", "extension_dev"];

export const USER_INTERACTION_TOOLS: readonly string[] = ["extension_send_to_store", "extension_share", "extension_release", "extension_withdraw"];

export function toolMeta(name: string): { _meta?: Record<string, true> } {
  const meta: Record<string, true> = {
    ...(ALWAYS_LOAD_TOOLS.includes(name) ? { "anthropic/alwaysLoad": true as const } : {}),
    ...(USER_INTERACTION_TOOLS.includes(name) ? { "anthropic/requiresUserInteraction": true as const } : {}),
  };

  return Object.keys(meta).length ? { _meta: meta } : {};
}

/* @invariant A TOOL THAT ACTS ON OR READS A LIVE SESSION SAYS SO HERE, ONCE.
 * `liveSession` is what the dispatcher reads to answer E_SESSION_STARTING
 * before the handler runs, while the dev session the call names exists and
 * has not compiled yet (session-starting.ts, ledger 922). extension_logs_read is
 * not marked: a log file that exists is read at any time, and the tool
 * answers the same refusal itself when there is none yet. extension_wait,
 * extension_doctor and extension_stop are what an agent calls in that
 * window, so they are never refused for it.
 */
export const TOOL_POLICY: Record<string, ToolPolicy> = {
  extension_create: { group: "local", annotations: TOOL_ANNOTATIONS.extension_create },
  extension_templates_read: { group: "local", annotations: TOOL_ANNOTATIONS.extension_templates_read },
  extension_docs_search: { group: "local", annotations: TOOL_ANNOTATIONS.extension_docs_search },
  extension_feature_plan: { group: "local", annotations: TOOL_ANNOTATIONS.extension_feature_plan },
  extension_build: { group: "local", annotations: TOOL_ANNOTATIONS.extension_build },
  extension_dev: { group: "local", annotations: TOOL_ANNOTATIONS.extension_dev },
  extension_start: { group: "local", annotations: TOOL_ANNOTATIONS.extension_start },
  extension_wait: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_wait,
    untrusted: true,
  },
  extension_stop: { group: "local", annotations: TOOL_ANNOTATIONS.extension_stop },
  extension_manifest_validate: { group: "local", annotations: TOOL_ANNOTATIONS.extension_manifest_validate },
  extension_theme_verify: { group: "extras", annotations: TOOL_ANNOTATIONS.extension_theme_verify, untrusted: true },
  extension_analyze: { group: "local", annotations: TOOL_ANNOTATIONS.extension_analyze },
  extension_assert: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_assert,
    untrusted: true,
    liveSession: true,
  },
  extension_inspect: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_inspect,
    untrusted: true,
    liveSession: true,
  },
  extension_dom_snapshot: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_dom_snapshot,
    untrusted: true,
    liveSession: true,
  },
  extension_element: { group: "local", annotations: TOOL_ANNOTATIONS.extension_element, untrusted: true, liveSession: true },
  extension_screenshot: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_screenshot,
    untrusted: true,
    liveSession: true,
  },
  extension_try: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_try,
    untrusted: true,
    onThisMachine: true,
  },
  extension_installed_read: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_installed_read,
    untrusted: true,
    liveSession: true,
  },
  extension_logs_read: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_logs_read,
    untrusted: true,
  },
  extension_doctor: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_doctor,
    untrusted: true,
  },
  extension_eval: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_eval,
    untrusted: true,
    liveSession: true,
  },
  extension_storage: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_storage,
    untrusted: true,
    liveSession: true,
  },
  extension_reload: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_reload,
    untrusted: true,
    liveSession: true,
  },
  extension_network: {
    group: "extras",
    annotations: TOOL_ANNOTATIONS.extension_network,
    untrusted: true,
    liveSession: true,
  },
  extension_open: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_open,
    untrusted: true,
    liveSession: true,
  },
  extension_browsers: {
    group: "local",
    annotations: TOOL_ANNOTATIONS.extension_browsers,
  },
  extension_auth: { group: "platform", annotations: TOOL_ANNOTATIONS.extension_auth, untrusted: true },
  extension_workspace_create: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_workspace_create,
    untrusted: true,
  },
  extension_project_create: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_project_create,
    untrusted: true,
  },
  extension_preview_web: {
    group: "local",
    platformWhen: (args) => args.share === true,
    annotations: TOOL_ANNOTATIONS.extension_preview_web,
    untrusted: true,
    ships: (args) => args.share === true,
  },
  extension_shares: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_shares,
    untrusted: true,
    ships: (args) => args.action === "revoke" || args.action === "extend" || args.action === "create",
  },
  extension_publish: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_publish,
    untrusted: true,
    ships: "always",
  },
  extension_release_read: { group: "platform", annotations: TOOL_ANNOTATIONS.extension_release_read, untrusted: true },
  extension_approvals: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_approvals,
    untrusted: true,
  },
  extension_builds: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_builds,
    untrusted: true,
  },
  extension_builds_act: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_builds_act,
    untrusted: true,
  },
  extension_workspace: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_workspace,
    untrusted: true,
  },
  extension_release_promote: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_release_promote,
    untrusted: true,
    ships: "always",
  },
  extension_submit: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_submit,
    untrusted: true,
    ships: submitShips,
  },
  extension_release_destinations: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_release_destinations,
    untrusted: true,
    ships: "always",
  },
  extension_approvals_request: {
    group: "platform",
    annotations: TOOL_ANNOTATIONS.extension_approvals_request,
    untrusted: true,
    actsAs: { tool: "extension_submit", route: (args) => String(args.act), refuse: approvalsRequestRefused, args: requestedArgs, askingOnly: true },
  },
  extension_source_read: { group: HOSTED_FEATURE_GROUP, annotations: TOOL_ANNOTATIONS.extension_source_read, untrusted: true },
  extension_source_write: { group: HOSTED_FEATURE_GROUP, annotations: TOOL_ANNOTATIONS.extension_source_write, untrusted: true },
};

for (const name of ["extension_installed_read", "extension_reload", "extension_wait", "extension_analyze", "extension_storage", "extension_browsers"]) {
  TOOL_POLICY[name] = { ...TOOL_POLICY[name]!, group: "extras" };
}

for (const twin of TOOL_TWINS) {
  const base = TOOL_POLICY[twin.of]!;

  TOOL_POLICY[twin.name] = {
    group: twin.group,
    annotations: twin.annotations,
    ...(base.ships && !twin.annotations.readOnlyHint ? { ships: typeof base.ships === "function" ? (args: Args) => (base.ships as (args: Args) => boolean)(twinArgs(twin, args)) : base.ships } : {}),
    ...(base.untrusted ? { untrusted: true as const } : {}),
    ...(base.onThisMachine ? { onThisMachine: true as const } : {}),
    actsAs: { tool: twin.of, refuse: twinRefusal(twin), args: (args) => twinArgs(twin, args) },
  };

  TOOL_TITLES[twin.name] = twin.title;
}

/* @invariant AN AUDIENCE ENGINE IS NEVER A TOOL AN AGENT CALLS (13.0.0).
 * extension_publish, extension_shares, extension_release_promote,
 * extension_release_read, extension_submit and the release engine run the
 * acts the audience tools name, under the names the hosted lane serves, and
 * answer only a call one of those tools routes to them. A view takes the
 * engine's group, trust and shipping rule from the call it routes, and is
 * listed under its own annotations and title. Share, release and withdraw
 * ship on every call, so a no-ship server does not list them.
 */
const ALWAYS_SHIPS: ReadonlySet<string> = new Set([SHARE_TOOL, RELEASE_TOOL, WITHDRAW_TOOL]);

for (const engine of AUDIENCE_ENGINES) {
  TOOL_POLICY[engine] = { ...TOOL_POLICY[engine]!, internal: true };
}

for (const view of AUDIENCE_VIEWS) {
  const route = AUDIENCE_ROUTES[view];

  const engineShips = (args: Args): boolean => {
    const call = route(args);
    const ships = TOOL_POLICY[call.tool]?.ships;

    return ships === "always" || (typeof ships === "function" && ships(call.args));
  };

  TOOL_POLICY[view] = {
    group: "platform",
    annotations: TOOL_ANNOTATIONS[view],
    untrusted: true,
    ...(TOOL_ANNOTATIONS[view].readOnlyHint ? {} : { ships: ALWAYS_SHIPS.has(view) ? "always" : engineShips }),
    actsAs: { tool: AUDIENCE_DEFAULT_ENGINES[view], route: (args) => route(args).tool, args: (args) => route(args).args, refuse: AUDIENCE_VIEW_REFUSALS[view] },
  };
}

for (const [name, twins] of Object.entries(TWIN_ALIASES)) {
  TOOL_POLICY[name] = { ...TOOL_POLICY[name]!, aliasOf: twins };
}

for (const [name, renamed] of Object.entries(TOOL_RENAMES)) {
  const { group, annotations, untrusted, onThisMachine } = TOOL_POLICY[renamed]!;

  TOOL_POLICY[name] = {
    group,
    annotations,
    ...(untrusted ? { untrusted } : {}),
    ...(onThisMachine ? { onThisMachine } : {}),
    actsAs: { tool: renamed, refuse: () => null },
    aliasOf: [renamed],
  };

  TOOL_TITLES[name] = TOOL_TITLES[renamed]!;
}

export function runsOnPlatform(name: string): boolean {
  const policy = TOOL_POLICY[name];

  return (policy?.group === "platform" || policy?.group === HOSTED_FEATURE_GROUP || policy?.platformWhen !== undefined) && policy.onThisMachine !== true;
}

export interface ServerOptions {
  features: FeatureGroup[];
  noShip: boolean;
  project?: string;
  hosted?: boolean;
}

/* @invariant A BARE START LISTS THE PLATFORM TOOLS. Ledger 1733 (Cezar,
 * 2026-12-08): the bare npx entry that templates ship listed the local
 * tools alone, so an agent asked to put a project on extension.dev
 * concluded the platform tools did not exist and stopped for a config edit
 * and a reconnect. extras stays off unless named, and --features=local
 * still lists the local tools alone.
 */
export const DEFAULT_SERVER_OPTIONS: ServerOptions = {
  features: ["local", "platform"],
  noShip: false,
};

const truthy = (raw: string | undefined): boolean => {
  const value = String(raw ?? "").trim().toLowerCase();

  return value !== "" && value !== "0" && value !== "false" && value !== "off";
};

export function isServerFlag(arg: string): boolean {
  return (
    arg === "--no-ship" ||
    arg.startsWith("--no-ship=") ||
    arg === "--features" ||
    arg.startsWith("--features=") ||
    arg === "--project" ||
    arg.startsWith("--project=")
  );
}

export function resolveServerOptions(
  argv: string[],
  env: Record<string, string | undefined>,
): { ok: true; options: ServerOptions } | { ok: false; message: string } {
  let rawFeatures = env[FEATURES_ENV];
  let noShip = truthy(env[NO_SHIP_ENV]);
  let project = String(env[PROJECT_PIN_ENV] || "").trim().toLowerCase();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-ship") noShip = true;
    else if (arg.startsWith("--no-ship=")) {
      const said = arg.slice("--no-ship=".length).trim().toLowerCase();

      if (said === "true" || said === "1") noShip = true;
      else if (said === "false" || said === "0") noShip = false;
      else return { ok: false, message: `--no-ship takes true or false, got "${said}".` };
    }
    else if (arg === "--features") rawFeatures = argv[++i] ?? "";
    else if (arg.startsWith("--features=")) rawFeatures = arg.slice("--features=".length);
    else if (arg === "--project") project = String(argv[++i] ?? "").trim().toLowerCase();
    else if (arg.startsWith("--project=")) project = arg.slice("--project=".length).trim().toLowerCase();
    else return { ok: false, message: `Unknown flag "${arg}".` };
  }

  if (project && !isProjectRef(project)) {
    return {
      ok: false,
      message: `--project takes "<workspace>/<project>", got "${project}".`,
    };
  }

  const pin = project ? { project } : {};

  if (rawFeatures === undefined || rawFeatures.trim() === "") {
    return {
      ok: true,
      options: { features: [...DEFAULT_SERVER_OPTIONS.features], noShip, ...pin },
    };
  }

  const names = rawFeatures
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  const unknown = names.filter(
    (name) => !FEATURE_GROUPS.includes(name as FeatureGroup),
  );

  if (unknown.length) {
    return {
      ok: false,
      message: `Unknown feature group ${unknown.map((n) => `"${n}"`).join(", ")}. Use ${FEATURE_GROUPS.slice(0, -1).join(", ")} or ${FEATURE_GROUPS[FEATURE_GROUPS.length - 1]}, comma-separated.`,
    };
  }

  const features = FEATURE_GROUPS.filter((group) => names.includes(group));

  return { ok: true, options: { features, noShip, ...pin } };
}

export function isToolListed(name: string, options: ServerOptions): boolean {
  const policy = TOOL_POLICY[name];
  if (!policy || policy.aliasOf || policy.internal) return false;
  if (!options.features.includes(policy.group)) return false;

  return !(options.noShip && policy.ships === "always");
}

let activeServerOptions: ServerOptions = DEFAULT_SERVER_OPTIONS;

export function setServerOptions(options: ServerOptions): void {
  activeServerOptions = options;
}

export function serverOptionsInUse(): ServerOptions {
  return activeServerOptions;
}

export function toolListed(name: string): boolean {
  return isToolListed(name, activeServerOptions);
}

export function featuresFlagFor(group: FeatureGroup, options: ServerOptions): string {
  return `--features=${FEATURE_GROUPS.filter((name) => name === group || options.features.includes(name)).join(",")}`;
}

export function featuresFlagWith(group: FeatureGroup): string {
  return featuresFlagFor(group, activeServerOptions);
}

/* @invariant A HINT THAT POINTS AT A FEATURE-GATED TOOL FOLLOWS ONE RULE.
 * A listed tool is named by its name; when a listed tool already does the
 * job (extension_eval reading chrome.storage with allowEval on), that call
 * is named instead; otherwise one sentence gives the exact --features value
 * that lists the tool. A profileReused warning sent the agent to "the extras
 * storage read tool (add extras to --features ...)" while extension_eval
 * could read storage on the same session (ledger 1548).
 */
export function gatedToolPointer(tool: string, said: { listed: string; does: string; instead?: string | null }): string {
  if (toolListed(tool)) return said.listed;
  if (said.instead) return said.instead;

  const group = TOOL_POLICY[tool]?.group ?? "extras";

  return `${tool} ${said.does}, and it is in the ${group} feature group this server was started without: start it with ${featuresFlagWith(group)} (or ${FEATURES_ENV}) to list it.`;
}

export function platformListed(): boolean {
  return isToolListed("extension_share", activeServerOptions);
}

/* @invariant A NO-SHIP SERVER SAYS ITS MODE BEFORE IT SPENDS CALLS. A share
 * ask on a --no-ship server walked into a login read and a build read that
 * answered sign in, and the flag was never named (ledger 1903). The ship
 * refusal names the flag, and a read whose next step is a login or a ship
 * tool says that shipping is off here; what the flag allows does not change.
 */
export const NO_SHIP_STEP = `To ship or share, the person removes --no-ship (or ${NO_SHIP_ENV}) from this server's args in their MCP config and reconnects it (/mcp in Claude Code).`;

export function disabledToolEnvelope(
  name: string,
  args: Args,
  options: ServerOptions,
): string | null {
  const policy = TOOL_POLICY[name];
  if (!policy) return null;

  const needs: FeatureGroup = policy.platformWhen?.(args) ? "platform" : policy.group;

  if (!options.features.includes(needs)) {
    const add = featuresFlagFor(needs, options);

    return envelope({
      ok: false,
      command: name,
      status: "tool-disabled",
      error: {
        code: "E_TOOL_DISABLED",
        message: policy.group === needs ? `${name} is in the "${needs}" feature group, which this server was started without.` : `${name} with these arguments acts on extension.dev, which needs the "${needs}" feature group this server was started without; the local call runs without it.`,
      },
      value: { group: needs, features: options.features, add },
      hint: `Add ${needs} to --features (or ${FEATURES_ENV}) in this server's MCP config, so it reads ${add}, or ask the user to.`,
    });
  }

  const ships =
    policy.ships === "always" ||
    (typeof policy.ships === "function" && policy.ships(args));

  if (options.noShip && ships) {
    return envelope({
      ok: false,
      command: name,
      status: "tool-disabled",
      error: {
        code: "E_TOOL_DISABLED",
        message: `${name} with these arguments reaches people outside this machine, and this server runs with --no-ship, which turns off publishing, sharing and store acts.`,
      },
      value: { noShip: true },
      hint: `Dry runs, preflight, status, previews without share, and reading the share links still work; a listing sync is refused with the other store acts. ${NO_SHIP_STEP}`,
    });
  }

  return null;
}

/* @invariant A PIN KEEPS THE SERVER TO ONE PROJECT'S DATA, NOT OFF PUBLIC
 * BUILDS. extension_try on another workspace's public project was refused
 * as project-pinned, though running a public build reads nothing of any
 * workspace (ledger 1972). The tools named here pass the pin for another
 * project and read it with no stored login, so only what is public to
 * everyone answers; a private project answers not-public naming the pin.
 */
const PUBLIC_UNDER_PIN: ReadonlySet<string> = new Set(["extension_try"]);

/* @invariant A PINNED SERVER'S FIRST REFUSAL OF A LOGIN NAMES THE CALL THAT
 * PASSES. A workspace login on a pinned server had the pin filled in beside
 * it and answered bad-request, then projects: "*" answered project-pinned,
 * and neither named the pinned project's own login (ledger 1973). A
 * workspace on a login or logout is refused before the pin is filled in,
 * with the pinned project and the exact call in hint and value.nextStep.
 */
const AUTH_TOOLS: ReadonlySet<string> = new Set(["extension_auth", "extension_auth_login"]);

export function pinnedElsewhere(project: string): string {
  const pinned = activeServerOptions.project ? pinnedProject() || activeServerOptions.project : "";

  return pinned && !sameProject(project, pinned) ? pinned : "";
}

export function pinProjectArgs(
  name: string,
  args: Args,
  inputSchema: Record<string, unknown>,
  options: ServerOptions,
): { args: Args } | { refused: string } {
  const pinned = options.project ? pinnedProject() || options.project : "";
  if (!pinned) return { args };

  const api = typeof args.api === "string" ? args.api : undefined;
  const isPinned = (entry: string): boolean => sameProject(entry, pinned) || sameStoredProject(api, entry, pinned);
  const auth = AUTH_TOOLS.has(name);
  const action = auth && args.action === "logout" ? "logout" : "login";
  const passing = auth ? `extension_auth_login {action: "${action}", project: "${pinned}"}` : `${name} with project: "${pinned}"`;
  const reading = args.action === "status" || (name === "extension_auth" && args.action === undefined);
  const workspace = auth && !reading && typeof args.workspace === "string" ? args.workspace.trim() : "";

  if (workspace) {
    return {
      refused: envelope({
        ok: false,
        command: name,
        status: "project-pinned",
        error: {
          code: "E_TOOL_DISABLED",
          message: `This server is pinned to ${pinned}, so it signs in to that project only, and was asked to ${action === "logout" ? "clear" : "sign in to"} every project of workspace ${workspace}.`,
        },
        value: { pinned, named: [`${workspace}/*`], nextStep: { tool: "extension_auth_login", args: { action, project: pinned } } },
        hint: `Call ${passing}. Every project of ${workspace} needs an MCP server configured without --project (or ${PROJECT_PIN_ENV}).`,
      }),
    };
  }

  if (args.projects !== undefined && args.projects !== null) {
    const entries = Array.isArray(args.projects) ? args.projects : [args.projects];
    const names = entries.map((entry) =>
      typeof entry === "string"
        ? entry.trim()
        : entry && typeof entry === "object" && !Array.isArray(entry)
          ? String((entry as { project?: unknown }).project ?? "").trim()
          : "",
    );
    const others = names.filter(
      (entry) => !entry.includes("/") || !isPinned(entry),
    );

    if (others.length > 0 || entries.length === 0) {
      const shown = others.map((entry) => entry || "(an unnamed entry)");

      return {
        refused: envelope({
          ok: false,
          command: name,
          status: "project-pinned",
          error: {
            code: "E_TOOL_DISABLED",
            message: `This server is pinned to ${pinned} and was asked to act on a list naming ${
              shown.length ? shown.join(", ") : "no project"
            }.`,
          },
          value: { pinned, named: shown, nextStep: auth ? { tool: "extension_auth_login", args: { action, project: pinned } } : { tool: name, args: { project: pinned } } },
          hint: `A pinned server takes a batch only when every entry is ${pinned}: call ${passing}. Work on other projects through an MCP server configured without --project, or with its own --project (or ${PROJECT_PIN_ENV}).`,
        }),
      };
    }

    return { args };
  }

  const named = typeof args.project === "string" ? args.project : "";

  if (named && !isPinned(named) && PUBLIC_UNDER_PIN.has(name)) return { args };

  if (named && !isPinned(named)) {
    return {
      refused: envelope({
        ok: false,
        command: name,
        status: "project-pinned",
        error: {
          code: "E_TOOL_DISABLED",
          message: `This server is pinned to ${pinned} and was asked to act on ${named}.`,
        },
        value: { pinned, named },
        hint: `Work on ${named} through an MCP server configured with --project ${named}, or change this server's --project (or ${PROJECT_PIN_ENV}).`,
      }),
    };
  }

  const properties = (inputSchema.properties ?? {}) as Record<string, unknown>;
  const statusOnly = name === "extension_auth" && args.action === "status";
  if (named || statusOnly || !("project" in properties)) return { args };

  return { args: { ...args, project: pinned } };
}
