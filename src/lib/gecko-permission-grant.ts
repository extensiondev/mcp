// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { personWindow, unownedSession } from "./active-tab-grant";
import { isGeckoFamily } from "./browser-family";
import { rdpPortMissingReason, resolveRdpPort } from "./cdp-port";
import { envelope, type ErrorCode } from "./envelope";
import { ADDON_UNNAMED, addonPolicyExpression, geckoAddonIdentity, type GeckoAddonIdentity } from "./gecko-sidebar";
import { isMatchPattern, matchPatternSubsumes } from "./match-patterns";
import { readBuiltManifest } from "./project-manifest";
import { rdpEvaluateInParentProcess } from "./rdp";
import { scriptLiteral } from "./script-literal";

export type PermissionSet = { permissions: string[]; origins: string[] };
export type PermissionChange = "grant" | "revoke";

export const PERMISSION_GRANT_VIA = "browser-extension-permissions";

const INPUT = { grant: "grantPermissions", revoke: "revokePermissions" } as const;

export const PERMISSION_SET_PROPERTIES = {
  permissions: { type: "array", items: { type: "string" }, description: "API permission names." },
  origins: { type: "array", items: { type: "string" }, description: "Host match patterns." },
};

function strings(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim()))] : [];
}

export function declaredOptional(manifest: Record<string, unknown>): PermissionSet {
  const isPattern = (entry: string) => entry === "<all_urls>" || entry.includes("://");
  const optional = strings(manifest.optional_permissions);
  const hosts = [...strings(manifest.optional_host_permissions), ...(manifest.manifest_version === 3 ? strings(manifest.host_permissions) : [])];

  return {
    permissions: optional.filter((entry) => !isPattern(entry)),
    origins: [...new Set([...optional.filter(isPattern), ...hosts.filter(isPattern)])],
  };
}

function listed(set: PermissionSet): string {
  const part = (label: string, items: string[]) => `${label}: ${items.length > 0 ? items.join(", ") : "none"}`;

  return `${part("permissions", set.permissions)}; ${part("origins", set.origins)}`;
}

function refused(tool: string, status: string, code: ErrorCode, name: string, message: string, hint: string, value?: Record<string, unknown>): string {
  return envelope({
    ok: false,
    command: tool,
    status,
    error: { code, name, message },
    ...(value ? { value } : {}),
    hint,
  });
}

export function permissionChangeExpression(identity: GeckoAddonIdentity, change: PermissionChange, asked: PermissionSet): string {
  return `(async () => {
  const asked = ${scriptLiteral({ permissions: asked.permissions, origins: asked.origins })};
  const policy = ${addonPolicyExpression(identity)};
  const extension = policy && policy.extension;
  if (!extension) return { outcome: "no-extension" };
  const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
  if (!ExtensionPermissions || typeof ExtensionPermissions.add !== "function" || typeof ExtensionPermissions.remove !== "function") return { outcome: "no-permission-store" };
  const optional = Array.isArray(extension.optionalPermissions) ? extension.optionalPermissions : [];
  const undeclared = {
    permissions: asked.permissions.filter((name) => !optional.includes(name)),
    origins: asked.origins.filter((pattern) => !extension.optionalOrigins.subsumes(new MatchPattern(pattern))),
  };
  if (undeclared.permissions.length > 0 || undeclared.origins.length > 0) return { outcome: "not-declared", undeclared };
  const held = () => ({
    permissions: asked.permissions.filter((name) => extension.hasPermission(name)),
    origins: asked.origins.filter((pattern) => extension.allowedOrigins.subsumes(new MatchPattern(pattern))),
  });
  const before = held();
  const change = { permissions: [...asked.permissions], origins: [...asked.origins], data_collection: [] };
  await ExtensionPermissions.${change === "grant" ? "add" : "remove"}(extension.id, change, extension);
  return { outcome: "changed", before, after: held() };
})()`;
}

const OUTCOME_REASONS: Record<string, string> = {
  "no-extension": "the browser has no running add-on by that id",
  "no-permission-store": "this Firefox build's ExtensionPermissions module has no add and remove to call",
};

/* @invariant A PERMISSION IS GRANTED FROM FIREFOX'S PARENT PROCESS ONLY IN A
 * SESSION THIS SERVER OWNS, ONLY WHEN THE MANIFEST DECLARES IT OPTIONAL, AND
 * THE ANSWER SAYS A PERSON DID NOT GRANT IT. Firefox runs permissions.request
 * only inside a user-input handler and no tool clicks a Firefox popup with
 * user input (ledger 1840), so a permission-gated flow had no route. The
 * grant calls ExtensionPermissions.add, the call Firefox's own
 * permissions.request makes once the person accepts, with the running
 * extension as the emitter, in the parent process over the debugger
 * protocol. It runs no code in the extension or a page, so it does not
 * depend on allowEval. That module checks nothing against the manifest, so
 * the declared check is made twice: against the built manifest before
 * anything is evaluated, and in the expression against the browser's own
 * optionalPermissions and optionalOrigins, the two checks permissions.request
 * makes. It is refused in a browser started outside this server or on a
 * profile the caller named, as the toolbar click is, and on every browser
 * but Firefox. Asked names enter the expression as one JSON literal, never
 * as code. The answer is ok only when a read of what the extension holds
 * after the change shows it; the button's own handler never ran, and the
 * answer says so. The revoke is the same route through
 * ExtensionPermissions.remove, so a test can grant, read and revoke.
 */
export async function changeGeckoPermissions(
  tool: string,
  projectPath: string,
  browser: string,
  change: PermissionChange,
  input: unknown,
  timeout?: number,
): Promise<string> {
  const name = INPUT[change];
  const done = change === "grant" ? "granted" : "revoked";
  const nothing = `Nothing was ${done}.`;
  const clicks = "a person clicks the extension's own button and answers the browser's prompt";
  const where = personWindow(projectPath, browser);
  const person = `${clicks} ${where}`;

  if (!isGeckoFamily(browser)) {
    return refused(tool, "unsupported-browser", "E_UNSUPPORTED_BROWSER", "FirefoxOnly", `${name} is Firefox only: it calls Firefox's own permission store over its debugger protocol, and ${browser} has no such route here. ${nothing}`, `On ${browser} this server neither grants an optional permission nor answers the browser's permission prompt. Instead, ${person}.`);
  }

  const asked: PermissionSet = { permissions: strings((input as PermissionSet | null)?.permissions), origins: strings((input as PermissionSet | null)?.origins) };

  if (asked.permissions.length === 0 && asked.origins.length === 0) {
    return refused(tool, "bad-request", "E_BAD_REQUEST", "NothingAsked", `${name} names no permission and no origin. ${nothing}`, `Pass ${name} with permissions (API permission names) or origins (host match patterns) the manifest declares as optional, or both.`);
  }

  const unowned = unownedSession(projectPath, browser);

  if (unowned === "outside") {
    return refused(tool, "permission-change-refused", "E_NO_SESSION", "SessionNotOwned", `${name} runs only in a session extension_dev or extension_start launched. This browser was started outside this server, so the change would be made as the person in a browser this server does not own. ${nothing}`, `Call extension_dev to launch a session this server owns, then call ${tool} with ${name} again; in the browser as it is, ${clicks} in its window.`);
  }

  if (unowned === "profile-named") {
    return refused(tool, "permission-change-refused", "E_SESSION_NOT_OWNED", "ProfileNotOwned", `${name} runs only on the profile this server makes for a session. This session was launched with a profile the caller named, which may be the person's own, so the change would be made as them there. ${nothing}`, `Relaunch with replace: true and no profile, then call ${tool} with ${name} again; on this profile, ${person}.`);
  }

  const manifest = readBuiltManifest(projectPath, browser)?.manifest;

  if (!manifest) {
    return refused(tool, "permission-change-refused", "E_MANIFEST_NOT_FOUND", "ManifestNotRead", `No built manifest could be read for ${browser}, so what the extension declares as optional is unknown. ${nothing}`, "Build the extension, or pass the projectPath of the running session, then call again.");
  }

  const declared = declaredOptional(manifest);
  const malformed = asked.origins.filter((pattern) => !isMatchPattern(pattern));
  const undeclared: PermissionSet = {
    permissions: asked.permissions.filter((entry) => !declared.permissions.includes(entry)),
    origins: asked.origins.filter((pattern) => !malformed.includes(pattern) && !declared.origins.some((held) => matchPatternSubsumes(held, pattern))),
  };

  if (malformed.length > 0) {
    return refused(tool, "bad-request", "E_BAD_REQUEST", "NotAMatchPattern", `origins takes host match patterns (scheme://host/path, or the all-URLs pattern), and ${malformed.map((entry) => JSON.stringify(entry)).join(", ")} is not one. ${nothing}`, `The built manifest declares as optional: ${listed(declared)}.`, { declared });
  }

  if (undeclared.permissions.length > 0 || undeclared.origins.length > 0) {
    return refused(tool, "bad-request", "E_BAD_REQUEST", "NotDeclaredOptional", `The built manifest does not declare as optional: ${listed(undeclared)}. Only what optional_permissions, optional_host_permissions or (Manifest V3) host_permissions declare can be ${done} here, the same limit Firefox puts on permissions.request. ${nothing}`, `The built manifest declares as optional: ${listed(declared)}. An API permission name goes in permissions and a host match pattern in origins.`, { declared, undeclared });
  }

  const resolved = await resolveRdpPort(projectPath, browser, { waitMs: 3_000, graceMs: 1_000 });
  const viaPort = (why: string) => refused(tool, "permission-change-refused", "E_RDP", "DebuggerUnreachable", `The change is made in Firefox's parent process over its debugger protocol, and ${why}. ${nothing}`, `extension_doctor says whether the browser is still up; if it is, call ${tool} with ${name} again.`);

  if (!resolved?.port) return viaPort(rdpPortMissingReason(resolved));

  const identity = await geckoAddonIdentity(projectPath, browser, timeout);
  if (!identity) return refused(tool, "permission-change-refused", "E_NO_EXTENSION_ID", "AddonUnnamed", `${ADDON_UNNAMED[0]!.toUpperCase()}${ADDON_UNNAMED.slice(1)}. ${nothing}`, "Set browser_specific_settings.gecko.id in the manifest, or wait until the session reports ready, then call again.");

  let outcome: Awaited<ReturnType<typeof rdpEvaluateInParentProcess>>;

  try {
    outcome = await rdpEvaluateInParentProcess(resolved.port, { expression: permissionChangeExpression(identity, change, asked), timeoutMs: timeout ?? 10_000 });
  } catch (err) {
    return viaPort(`the debugger port ${resolved.port} did not answer (${err instanceof Error ? err.message : String(err)})`);
  }

  if (!outcome.ok) return viaPort(`the browser refused it (${outcome.name}: ${outcome.message})`);

  const said = (outcome.value ?? {}) as { outcome?: unknown; undeclared?: PermissionSet; before?: PermissionSet; after?: PermissionSet };

  if (said.outcome === "not-declared") {
    const named: PermissionSet = { permissions: strings(said.undeclared?.permissions), origins: strings(said.undeclared?.origins) };

    return refused(tool, "bad-request", "E_BAD_REQUEST", "NotDeclaredOptional", `Firefox does not hold as optional for this add-on: ${listed(named)}, though the built manifest on disk declares it, so the running extension may be an older build. ${nothing}`, "Reload the session so the browser runs the build on disk (extension_reload), then call again.", { declared, undeclared: named });
  }

  if (said.outcome !== "changed") return viaPort(OUTCOME_REASONS[String(said.outcome)] ?? `the browser answered ${JSON.stringify(outcome.value)}`);

  const before: PermissionSet = { permissions: strings(said.before?.permissions), origins: strings(said.before?.origins) };
  const after: PermissionSet = { permissions: strings(said.after?.permissions), origins: strings(said.after?.origins) };
  const unlike = (set: PermissionSet): PermissionSet => ({
    permissions: asked.permissions.filter((entry) => set.permissions.includes(entry) !== (change === "grant")),
    origins: asked.origins.filter((entry) => set.origins.includes(entry) !== (change === "grant")),
  });
  const missed = unlike(after);

  if (missed.permissions.length > 0 || missed.origins.length > 0) {
    return refused(tool, change === "grant" ? "permission-not-granted" : "permission-not-revoked", "E_RDP", "ChangeNotHeld", `Firefox's permission store took the call without an error, but the extension ${change === "grant" ? "does not hold" : "still holds"} ${listed(missed)} when read back, so nothing here says it was ${done}.`, `Read what the extension holds from its own code (permissions.getAll), or ${person}.`, { asked, held: after });
  }

  const moved = unlike(before);
  const any = moved.permissions.length > 0 || moved.origins.length > 0;
  const event = change === "grant" ? "permissions.onAdded" : "permissions.onRemoved";
  const fired = any
    ? `${event} fires in the extension for what changed (${listed(moved)}).`
    : `Everything asked was already ${change === "grant" ? "held" : "absent"}, so nothing changed and ${event} did not fire.`;

  return envelope({
    ok: true,
    command: tool,
    status: done,
    value: { [done]: asked, changed: moved, via: PERMISSION_GRANT_VIA },
    warnings: [
      `This server ${done} it in Firefox's own permission store, in the parent process over the debugger protocol: no person answered a prompt and no code ran in the extension. The extension's own button handler did not run, so code after its await of permissions.request did not run either. ${fired}`,
    ],
    hint: change === "grant"
      ? `Read the granted state from the extension's own code (permissions.contains) or what its onAdded listener did with extension_logs_read. To exercise the button's handler itself, a person clicks it ${where}. The grant stays in the session's profile; ${tool} with revokePermissions takes it back.`
      : `Read the state from the extension's own code (permissions.contains) or what its onRemoved listener did with extension_logs_read. ${tool} with grantPermissions grants it again.`,
  });
}
