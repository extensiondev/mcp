// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { LIVE_SESSION_CLAUSE } from "./live-session-words";
import { BUILDS_ACT_TOOL, movedActHint } from "./builds-split";
import { oneItemPerCall } from "./bulk-delete";
import { PROJECT_PATH, START_UNLISTED_BROWSERS } from "./common-schema";
import { envelope } from "./envelope";
import { SUBMIT_ACTIONS } from "../tools/submit";

import type { FeatureGroup } from "./tool-policy";
import type { ToolAnnotations } from "./tool-annotations";

/* @invariant A TOOL THAT BOTH READS AND WRITES IS LISTED AS TWO TOOLS.
 * Cezar ruled on 2026-11-24 (ledger 1108) that every tool whose action enum
 * mixed reads and writes becomes a read-only twin and a write twin, as
 * extension_builds and extension_builds_act already were, since a directory
 * review rejects one tool that accepts both. A twin is a narrowed view of
 * the module that serves it: it lists only its own actions, refuses any
 * other before anything runs, and is answered by that module under its own
 * name. The old name stays callable and unlisted, and each of its answers
 * names the twins in warnings, so a saved prompt keeps working.
 */
export interface ToolTwin {
  name: string;
  of: string;
  actions: string[];
  group: FeatureGroup;
  title: string;
  annotations: ToolAnnotations;
  description: string;
  drop?: string[];
  rewrites?: Record<string, Record<string, unknown>>;
  defaultWhen?: Record<string, string>;
  params: Record<string, Record<string, unknown>>;
  adds?: Record<string, Record<string, unknown>>;
}

const reads = (openWorldHint = false): ToolAnnotations => ({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint });
const writes = (over: Partial<ToolAnnotations> = {}): ToolAnnotations => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...over });

export const TOOL_TWINS: ToolTwin[] = [
  {
    name: "extension_storage_read",
    drop: ["value", "valueJson", "confirm"],
    of: "extension_storage",
    actions: ["get"],
    group: "extras",
    title: "Read extension storage",
    annotations: reads(true),
    description: `Read extension storage without eval. Answers a key's value, or the whole area as value.items beside value.area; extension_storage_write sets, removes or clears. Needs the control channel (on by default). ${LIVE_SESSION_CLAUSE}`,
    params: { action: { description: "get: a key, or the whole area with no key." }, key: { type: "string", description: "Key to read." } },
  },
  {
    name: "extension_storage_write",
    of: "extension_storage",
    actions: ["set", "remove", "clear"],
    group: "extras",
    title: "Write extension storage",
    annotations: writes({ destructiveHint: true, openWorldHint: true }),
    description: `Write extension storage without eval. Answers the area read back; extension_storage_read reads. Needs the control channel (on by default). ${LIVE_SESSION_CLAUSE}`,
    params: { action: { description: "set: one key; remove: key(s); clear: all." }, key: { description: "Key, or keys to remove." }, area: { enum: ["local", "sync", "session"], description: "local (this device), sync (the browser account) or session (until restart)." } },
  },
  {
    name: "extension_network_read",
    drop: ["method", "status", "body", "json", "contentType", "delayMs", "passThrough", "fail", "ruleId", "confirm"],
    of: "extension_network",
    actions: ["list", "requests"],
    group: "extras",
    title: "Read network requests",
    annotations: reads(true),
    description: `Read a Chromium session's requests (status, type, timing) or its stub rules. Answers the requests seen; extension_network_stub adds rules. Firefox: list only. ${LIVE_SESSION_CLAUSE}`,
    params: { action: { description: "list: the rules; requests: the requests seen." }, url: { description: "requests: only URLs containing this." } },
  },
  {
    name: "extension_network_stub",
    drop: ["offset"],
    of: "extension_network",
    actions: ["add", "clear"],
    group: "extras",
    title: "Stub or fail network requests",
    annotations: writes({ destructiveHint: true, openWorldHint: true }),
    description: `Stub, delay or fail requests, or clear the rules. Answers the rules in force; extension_network_read lists requests. add: Chromium only. ${LIVE_SESSION_CLAUSE}`,
    params: { action: { description: "add: install a rule; clear: remove rules." } },
  },
  {
    name: "extension_shares_read",
    drop: ["tokenId", "links", "artifactId", "url", "approvalId", "buildId", "browser", "expiresInDays"],
    of: "extension_shares",
    actions: ["list"],
    group: "platform",
    title: "List share links",
    annotations: reads(),
    description: "List a project's emulator preview links and build links on extension.dev. Answers each link and its status; extension_shares_manage creates and revokes, extension_publish makes build links.",
    params: { action: { description: "list: the project's links and their status." } },
  },
  {
    name: "extension_shares_manage",
    drop: ["status", "limit"],
    of: "extension_shares",
    actions: ["create", "extend", "revoke"],
    group: "platform",
    title: "Manage share links",
    annotations: writes({ destructiveHint: true, openWorldHint: true }),
    description: "Create or extend an emulator preview link, or revoke a preview or build link; extension_shares_read lists them, extension_publish and extension_preview_web make them. Hosted acts may need approval (extension_approvals_request).",
    params: { action: { description: "create: share a build; extend: add days; revoke: for good." }, kind: { description: "revoke: build-link, preview or both." } },
  },
  {
    name: "extension_approvals_read",
    of: "extension_approvals",
    actions: ["list", "status"],
    defaultWhen: { approvalId: "status" },
    group: "platform",
    title: "List approvals",
    annotations: reads(),
    description: "List the open approvals this login asked for on extension.dev, or read one. Answers each approval with its id and status; extension_approvals_revoke revokes one.",
    params: { action: { description: "list: the open approvals (the default with no approvalId); status: one approval." }, approvalId: { description: "The apr_ id; status needs it." } },
  },
  {
    name: "extension_approvals_revoke",
    of: "extension_approvals",
    actions: ["revoke"],
    group: "platform",
    title: "Revoke an approval",
    annotations: writes({ destructiveHint: true, openWorldHint: true }),
    description: "Revoke an approval granted by mistake on extension.dev (owner token). Answers the revoked approval; extension_approvals_read lists them.",
    params: { action: { description: "revoke: one approval." }, approvalId: { description: "The apr_ id to revoke." } },
  },
  {
    name: "extension_workspace_read",
    drop: ["visibility", "settings", "repo", "slug", "variables", "remove", "confirm", "approvalId"],
    of: "extension_workspace",
    actions: ["info", "projects", "usage", "settings"],
    group: "platform",
    title: "Read the workspace",
    annotations: reads(),
    description: "Read the extension.dev workspace. Answers the sections asked; extension_workspace_configure changes settings, visibility and environment.",
    params: { action: { description: "The section to answer." } },
  },
  {
    name: "extension_workspace_configure",
    drop: ["include"],
    of: "extension_workspace",
    actions: ["set-visibility", "configure-project", "rename-slug", "set-environment", "delete-project"],
    group: "platform",
    title: "Configure a project",
    annotations: writes({ destructiveHint: true, openWorldHint: true }),
    description: "Change or delete a project: settings, visibility, environment. configure-project sets displayName; rename-slug renames, old URLs redirect; workspace slugs are fixed. Approval: delete-project, rename-slug, public visibility or liveChannel. extension_workspace_read reads.",
    params: { action: { description: "The change to make." }, confirm: { description: "true deletes several items or writes a repo." }, project: { description: "The project to change." } },
  },
  {
    name: "extension_auth_read",
    drop: ["projectPath", "projects", "workspace", "deviceCode", "lifetime", "waitSeconds", "share"],
    of: "extension_auth",
    actions: ["status"],
    group: "platform",
    title: "Read the stored logins",
    annotations: reads(),
    description: "List the extension.dev logins stored on this machine. Answers each login; value.tokenCheck.verdict is confirmed, refused or unavailable. extension_auth_login signs in or clears logins.",
    params: { action: { description: "status: the stored logins." }, project: { description: "'{workspace}/{project}': that login only." } },
  },
  {
    name: "extension_auth_login",
    of: "extension_auth",
    actions: ["login", "logout"],
    group: "platform",
    title: "Log in to extension.dev",
    annotations: writes({ destructiveHint: true, openWorldHint: true }),
    description: "Sign in to an extension.dev project (a code on the linked device page, then deviceCode), or clear stored logins. Answers the login; extension_auth_read lists them. A login lasts 7 days, or what lifetime says (CI: Access tokens).",
    params: { action: { description: "login signs in; logout deletes only the local login." } },
  },
  {
    name: "extension_browsers_read",
    drop: ["browser", "all", "confirm"],
    of: "extension_browsers",
    actions: ["detect", "list"],
    group: "extras",
    title: "Find the browsers",
    annotations: reads(),
    description: "Find the browsers Extension.js launches, system and managed. Answers each browser with its path and version; extension_browsers_install installs or removes managed ones.",
    params: { action: { description: "detect scans system and managed browsers; list reads the managed cache." } },
  },
  {
    name: "extension_browsers_install",
    drop: ["browsers"],
    of: "extension_browsers",
    actions: ["install", "uninstall"],
    group: "extras",
    title: "Install and remove browsers",
    annotations: writes({ destructiveHint: true, openWorldHint: true }),
    description: "Install or remove a managed browser Extension.js launches; install downloads hundreds of MB in one blocking call, and uninstall never touches a system install. Answers the binary installed or removed; extension_browsers_read finds them.",
    params: { action: { description: "install downloads a managed browser; uninstall removes one." }, browser: { description: "The managed binary." } },
  },
  {
    name: "extension_submission_read",
    drop: ["dryRun", "approvalId", "screenshots", "storeSettings", "buildNumber", "deployPercentage", "connectSession", "replace", "waitSeconds", "workspace", "useBuild", "listing", "store", "submissionId", "hidden"],
    of: "extension_submit",
    actions: ["preflight", "status", "dry-run"],
    rewrites: { "dry-run": { action: "submit", dryRun: true } },
    group: "platform",
    title: "Read a store submission",
    annotations: reads(),
    description: "Read store state. Answers preflight, status or a dry run; extension_approvals_request asks approvals; extension_submit runs them.",
    params: { action: { description: "preflight: what each store still needs; status: each store's word on the submissions; dry-run: buildSha's store send rehearsed." }, browsers: { description: "The stores to read; without it, Chrome alone, and no other store is in the answer." }, projectPath: PROJECT_PATH },
    adds: { field: { type: "string", description: "preflight, one store: one STORE.md field, as chrome.summary." } },
  },
  {
    name: "extension_builds_read",
    drop: ["to"],
    of: "extension_builds",
    actions: ["list", "get", "logs"],
    defaultWhen: { buildId: "get" },
    group: "platform",
    title: "Read the builds",
    annotations: reads(),
    description: "Read builds made on extension.dev. Answers rows with env and the channels holding each, or a build's logs; extension_builds_download saves a verified package, extension_builds_act rebuilds, extension_build and extension_analyze work on this machine.",
    params: { action: { description: "list: recent builds, lastPush (default without buildId); get: one build (default with buildId); logs: its log lines." }, buildId: { description: "Commit sha, never the build number; required for get and logs." }, browser: { description: "chrome, edge, firefox or safari." } },
  },
  {
    name: "extension_builds_download",
    drop: ["limit", "waitSeconds"],
    of: "extension_builds",
    actions: ["download"],
    group: "platform",
    title: "Download a build",
    annotations: writes({ idempotentHint: true, openWorldHint: true }),
    description: "Download a verified package of an extension.dev build to this machine. Answers the saved path; extension_builds_read lists and reads builds.",
    params: { action: { description: "download: a verified package." }, buildId: { description: "Commit sha, never the build number." }, browser: { description: "chrome, edge, firefox, safari, or source; required." } },
  },
  {
    name: "extension_element_read",
    drop: ["value", "x", "y", "points", "button", "text", "key", "modifiers", "deltaX", "deltaY", "handle"],
    of: "extension_element",
    actions: ["text", "wait"],
    group: "local",
    title: "Read an element",
    annotations: reads(true),
    description: `Read one element's text by CSS selector, or wait until it is visible, in a surface or page. Answers the text or the wait's outcome; extension_element_act clicks, fills and types. Chromium, Firefox. ${LIVE_SESSION_CLAUSE}`,
    params: { action: { description: "text: the element's text; wait: until it is visible." }, selector: { description: "CSS selector of exactly one element." } },
  },
  {
    name: "extension_element_act",
    of: "extension_element",
    actions: ["click", "fill", "move", "press", "release", "type", "key", "scroll"],
    group: "local",
    title: "Act on an element",
    annotations: writes({ destructiveHint: true, openWorldHint: true }),
    description: `Click or fill one element by CSS selector, or send trusted mouse and key input to a surface or page, without code or allowEval. Answers the element's state after; extension_element_read, extension_dom_snapshot, extension_inspect and extension_logs_read read, extension_eval runs code. Chromium only. ${LIVE_SESSION_CLAUSE}`,
    params: { action: { description: "click (a real mouse press) and fill; move, press, release, type, key and scroll send trusted input." }, timeout: { description: "Timeout ms (default 10000, max 30000)." } },
  },
];

export const TWIN_ALIASES: Record<string, string[]> = TOOL_TWINS.reduce<Record<string, string[]>>((aliases, twin) => {
  if (twin.of === "extension_submit") return aliases;

  return { ...aliases, [twin.of]: [...(aliases[twin.of] ?? []), twin.name] };
}, {});

function twinDefaultAction(twin: ToolTwin, args: Record<string, unknown>): string {
  const implied = Object.entries(twin.defaultWhen ?? {}).find(([param]) => typeof args[param] === "string" && (args[param] as string).trim());

  return implied ? implied[1] : twin.actions[0]!;
}

const LISTED_OF_ACTIONS: Record<string, readonly string[]> = { extension_submit: SUBMIT_ACTIONS };

function ofTakes(twin: ToolTwin, action: string): boolean {
  return LISTED_OF_ACTIONS[twin.of]?.includes(action) ?? false;
}

function unknownAction(twin: ToolTwin, action: string): string {
  const siblings = TOOL_TWINS.filter((candidate) => candidate.of === twin.of);
  const listedOf = LISTED_OF_ACTIONS[twin.of]?.filter((name) => !siblings.some((sibling) => sibling.actions.includes(name)));
  const actions: Record<string, string[]> = Object.fromEntries([
    ...siblings.map((sibling): [string, string[]] => [sibling.name, sibling.actions]),
    ...(listedOf?.length ? [[twin.of, listedOf] as [string, string[]]] : []),
  ]);
  const own = twin.params.action?.description;

  return envelope({
    ok: false,
    command: twin.name,
    status: "unknown-action",
    error: {
      code: "E_INPUT_VALIDATION",
      message: `No tool takes action ${action}: ${twin.name} takes ${twin.actions.join(", ")}, and nothing ran.`,
    },
    hint: [typeof own === "string" ? `${twin.name} ${own}` : "", ...Object.entries(actions).filter(([name]) => name !== twin.name).map(([name, names]) => `${name} takes ${names.join(", ")}.`)].filter(Boolean).join(" "),
    value: { actions },
  });
}

export function twinRefusal(twin: ToolTwin): (args: Record<string, unknown>) => string | null {
  return (args) => {
    const action = args.action !== undefined ? args.action : twinDefaultAction(twin, args);

    if (twin.actions.includes(action as string)) return null;

    const other = TOOL_TWINS.find((candidate) => candidate.of === twin.of && candidate.actions.includes(action as string));
    const moved = twin.of === "extension_builds" ? movedActHint(String(action)) : undefined;

    if (!other && !moved && !ofTakes(twin, String(action))) return unknownAction(twin, String(action));

    return envelope({
      ok: false,
      command: twin.name,
      status: "action-not-here",
      error: {
        code: "E_INPUT_VALIDATION",
        message: `${twin.name} takes action ${twin.actions.join(", ")}, not ${String(action)}.`,
      },
      hint: other ? `Call ${other.name} with the same arguments.` : (moved ?? `Call ${twin.of} with the same arguments.`),
      value: { useTool: other?.name ?? (moved ? BUILDS_ACT_TOOL : twin.of) },
    });
  };
}

export function twinArgs(twin: ToolTwin, args: Record<string, unknown>): Record<string, unknown> {
  const named = args.action !== undefined ? args : { ...args, action: twinDefaultAction(twin, args) };
  const rewrite = twin.rewrites?.[named.action as string];

  return rewrite ? { ...named, ...rewrite } : named;
}

export function twinSchema(twin: ToolTwin, of: { inputSchema: Record<string, unknown> }): { name: string; description: string; inputSchema: Record<string, unknown> } {
  const input = of.inputSchema as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
  const properties = Object.fromEntries(Object.entries(input.properties ?? {}).filter(([name]) => !twin.drop?.includes(name)));

  for (const [name, over] of Object.entries(twin.params)) {
    if (properties[name]) properties[name] = { ...properties[name], ...over };
  }

  for (const [name, added] of Object.entries(twin.adds ?? {})) properties[name] = added;

  properties.action = { ...properties.action, enum: twin.actions, default: twin.actions[0] };
  const required = (input.required ?? []).filter((name) => name !== "action" && !twin.drop?.includes(name));

  return {
    name: twin.name,
    description: twin.description,
    inputSchema: { ...of.inputSchema, properties, ...(required.length ? { required } : { required: [] }) },
  };
}

/* @invariant A LISTED WRITE TOOL NEVER ADVERTISES A READ ITS TWIN OWNS.
 * extension_submit stays listed, so it cannot become an unlisted alias, yet
 * its reads moved to extension_submission_read (ledger 1139), the dry run with
 * them once extension_approvals_request took the asks (ledger 1193). Their listed
 * schemas name only acts; a saved call that still sends a moved read keeps
 * its answer, validated against the action enum widened here, and every
 * such answer names the tool that owns the read now, as an old name's does.
 */
export interface MovedRead {
  actions: string[];
  to: string;
  dryRun?: true;
}

export const MOVED_READS: Record<string, MovedRead[]> = {
  extension_submit: [
    { actions: ["preflight", "status"], to: "extension_submission_read" },
    { actions: ["submit"], to: "extension_submission_read", dryRun: true },
  ],
  extension_submit_check: [{ actions: ["preflight", "status"], to: "extension_submission_read" }],
};

const defaultAction = (schema: Record<string, unknown>): string | undefined => {
  const action = (schema.properties as Record<string, { default?: unknown }> | undefined)?.action?.default;

  return typeof action === "string" ? action : undefined;
};

export function movedReadSentence(name: string, args: Record<string, unknown>, schema: Record<string, unknown>): { sentence: string; to: string } | null {
  const action = typeof args.action === "string" && args.action ? args.action : defaultAction(schema);
  const moved = (MOVED_READS[name] ?? []).find((read) => read.actions.includes(String(action)) && (!read.dryRun || args.dryRun !== false));

  if (!moved) return null;

  const what = moved.dryRun ? `${name} with dryRun true` : `${name} action ${String(action)}`;

  return { sentence: `${what} is now ${moved.to}; it still answers here.`, to: moved.to };
}

export function acceptedSchema(name: string, schema: Record<string, unknown>): Record<string, unknown> {
  const moved = (MOVED_READS[name] ?? []).flatMap((read) => (read.dryRun ? [] : read.actions));
  const properties = schema.properties as Record<string, { enum?: unknown[] }> | undefined;
  const action = properties?.action;

  const added = Object.assign({}, ...TOOL_TWINS.filter((twin) => twin.of === name).map((twin) => twin.adds ?? {})) as Record<string, unknown>;
  const widened = Object.keys(added).length ? { ...schema, properties: { ...added, ...properties } } : schema;

  if (!moved.length || !action?.enum) return widened;

  return { ...widened, properties: { ...(widened.properties as Record<string, unknown>), action: { ...action, enum: [...action.enum, ...moved.filter((read) => !action.enum!.includes(read))] } } };
}

/* @invariant A TOOL LISTS ONLY THE ACTS IT CAN RUN, AND STILL ANSWERS THE
 * ONES IT ONCE LISTED (ledger 1783). extension_builds_act listed
 * delete-channel, which the lane refuses E_CONSOLE_ONLY on every call
 * because a delete stays in the console (ruling 2026-10-23), so an agent
 * planned around an act that could never run. The enum no longer carries it
 * and the action's description says where a channel is deleted; a caller
 * that still sends it passes validation, so it gets the lane's console page,
 * and no refusal lists it among the values to pass. extension_start listed
 * safari and webkit-based the same way, which its start and preview verbs
 * refuse on every call (ledger 1799); a caller that still sends one gets the
 * refusal naming extension_dev as the Safari run.
 */
const UNLISTED_VALUES: Record<string, Record<string, readonly string[]>> = {
  extension_builds_act: { action: ["delete-channel"] },
  extension_start: { browser: START_UNLISTED_BROWSERS },
};

export function answersUnlistedValue(name: string, key: string, args: Record<string, unknown>): boolean {
  const value = args[key];

  return typeof value === "string" && (UNLISTED_VALUES[name]?.[key] ?? []).includes(value);
}

/* @invariant AN ANSWER NAMES ONLY TOOLS ITS READER SERVES. The hosted lane
 * runs the newest kernel, so its answers name the read and write twins, but
 * a forwarder released before the split (11.3.0 and older) lists none of
 * them, and an agent told to call extension_approvals_read met "Unknown
 * tool" (ledger 1198). Every twin is a narrowed view of the tool it splits,
 * taking the same arguments, so an answer bound for such a forwarder names
 * that tool in each twin's place, in every string it carries. A forwarder
 * built from source after the split still reports 11.3.0 until the next
 * release, so it sends x-extensiondev-forwarder-twins: 1 and the lane names
 * the twins it lists (ledger 1270).
 */
export const LAST_VERSION_WITHOUT_TWINS = [11, 3, 0] as const;

function newerThan(version: string | null | undefined, last: readonly [number, number, number]): boolean {
  const parts = String(version ?? "").split(/[.+-]/).slice(0, 3).map(Number);
  if (parts.length < 3 || parts.some((part) => !Number.isInteger(part))) return true;

  for (let index = 0; index < 3; index++) {
    if (parts[index]! !== last[index]) return parts[index]! > last[index]!;
  }

  return false;
}

export function servesTwins(version: string | null | undefined): boolean {
  return newerThan(version, LAST_VERSION_WITHOUT_TWINS);
}

/* @invariant A RENAMED TOOL STILL ANSWERS UNDER ITS OLD NAME, UNLISTED.
 * Cezar ruled on 2026-11-29 (ledger 1106) that six tools take names that
 * say what they do. Each old name stays callable for two minor releases
 * after the one that renames it, hidden from tools/list, answered by the
 * new tool with the same arguments, and every such answer carries one
 * warning naming the new tool. A forwarder released before the renames
 * (11.3.0 and older) lists only the old names, so an answer bound for it
 * names the old tool in each new one's place and drops that warning; one
 * built from source after the renames still reports 11.3.0 until the next
 * release, so it sends x-extensiondev-forwarder-renames: 1 and the lane
 * names the new tools.
 */
export const TOOL_RENAMES: Readonly<Record<string, string>> = Object.freeze({
  extension_logs: "extension_logs_read",
  extension_templates: "extension_templates_read",
  extension_list_extensions: "extension_installed_read",
  extension_add_feature: "extension_feature_plan",
  extension_release_status: "extension_release_read",
  extension_submit_read: "extension_submission_read",
});

export const LAST_VERSION_WITHOUT_RENAMES = [11, 3, 0] as const;

export function servesRenames(version: string | null | undefined): boolean {
  return newerThan(version, LAST_VERSION_WITHOUT_RENAMES);
}

export function renamedSentence(name: string): string | null {
  const renamed = TOOL_RENAMES[name];

  return renamed ? `${name} is now ${renamed}; it still answers here.` : null;
}

const RENAMED_SENTENCES = new Set(Object.keys(TOOL_RENAMES).map((name) => renamedSentence(name)));
const RENAMED_NAME = new RegExp(`\\b(${Object.values(TOOL_RENAMES).join("|")})\\b`, "g");
const RENAMED_FROM = new Map(Object.entries(TOOL_RENAMES).map(([name, renamed]) => [renamed, name]));

function unrenamed(value: unknown): unknown {
  if (typeof value === "string") return value.replace(RENAMED_NAME, (name) => RENAMED_FROM.get(name) ?? name);
  if (Array.isArray(value)) return value.filter((item) => typeof item !== "string" || !RENAMED_SENTENCES.has(item)).map(unrenamed);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, unrenamed(inner)]));

  return value;
}

const TWIN_OF = new Map([
  ...TOOL_TWINS.map((twin): [string, string] => [twin.name, twin.of]),
  ...TOOL_TWINS.filter((twin) => RENAMED_FROM.has(twin.name)).map((twin): [string, string] => [RENAMED_FROM.get(twin.name)!, twin.of]),
]);
const TWIN_NAME = new RegExp(`\\b(${[...TWIN_OF.keys()].join("|")})\\b`, "g");

function untwinned(value: unknown): unknown {
  if (typeof value === "string") return value.replace(TWIN_NAME, (name) => TWIN_OF.get(name) ?? name);
  if (Array.isArray(value)) return value.map(untwinned);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, untwinned(inner)]));

  return value;
}

export interface ForwarderNames {
  twins?: boolean;
  renames?: boolean;
}

export function namedForForwarder<T>(answer: T, forwarderVersion: string | null | undefined, sent: ForwarderNames = {}): T {
  const twins = sent.twins === true || servesTwins(forwarderVersion);
  const renames = sent.renames === true || servesRenames(forwarderVersion);
  const named = renames ? answer : unrenamed(answer);

  return (twins ? named : oneItemPerCall(untwinned(named))) as T;
}
