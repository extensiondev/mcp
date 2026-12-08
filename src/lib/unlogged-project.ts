// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createdOnServer } from "./created-projects";
import { dataCollectionLines, firefoxManifestOf } from "./firefox-enterprise";
import { devicePageOn, plainUserCode } from "./device-flow";
import { localClock } from "./device-wait";
import { heldBatchForRef } from "./held-batches";
import { resolveApiBase } from "./login-flow";
import { pathIdentity, serverLogins } from "./path-project";
import { pendingCreate } from "./pending-creates";
import { LISTING_STORES, type ListingStore } from "./store-md-declarations";
import { linesNotFound } from "./store-md-fields";
import { readLocalListing } from "./submit-facts-local";

import type { UnloggedProjectStep } from "./kernel-hooks";

type Args = Record<string, unknown>;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function loginStep(ref: string): string {
  return `extension_auth_login (action: login, project: '${ref}')`;
}

function fullRef(ref: string, api?: string): string {
  if (!ref || ref.includes("/")) return ref;

  const logins = serverLogins(api);
  const workspaces = [...new Set([...logins.live, ...logins.expired].map((login) => login.split("/")[0]).filter(Boolean))];

  return workspaces.length === 1 ? `${workspaces[0]}/${ref}` : ref;
}

const CREATE_STORES_LOGIN = "it stores the project's login on this machine too (login defaults to true), so extension_auth_login is needed only when its answer names it";

/* @invariant A PATH THAT NAMES A PROJECT WITH NO LOGIN IS NOT AMBIGUOUS. On
 * 2026-10-30 a preflight on a directory whose project was still being
 * created answered project-mismatch and offered the logins of two other
 * projects, which invites a submit of the wrong one. The next step is read
 * from this machine's own records: a create waiting for the owner's approval
 * (its code and deadline), a create whose grant is held (resume it with its
 * deviceCode), a project this machine created (sign in to it), or neither
 * (create it, which stores its login). No other project's login is ever
 * offered. A directory with no GitHub origin names only its project slug,
 * so when every stored login on the server is in one workspace the steps
 * name '<workspace>/<project>', the form both tools take (ledger 1708).
 */
export function nextStepForUnloggedProject(named: string, projectPath: string, api?: string): UnloggedProjectStep {
  const apiBase = resolveApiBase(api);
  const ref = fullRef(named, api);
  const pending = pendingCreate(apiBase, ref);

  const approveAt = pending ? devicePageOn(apiBase, pending.verificationUriComplete || pending.verificationUri) : null;
  const userCode = pending ? plainUserCode(pending.userCode) : null;
  const expiresAt = pending && Number.isFinite(Date.parse(pending.expiresAt)) ? new Date(pending.expiresAt).toISOString() : null;
  const project = ref === named ? {} : { project: ref };

  if (approveAt && userCode && expiresAt) {
    return {
      hint: `A create of ${ref} is waiting for approval on this machine: approve it at ${approveAt} (code ${userCode}; it expires at ${localClock(expiresAt)}), then call extension_project_create again with the deviceCode its first call answered and the same arguments. Once it answers created, ${CREATE_STORES_LOGIN} (${loginStep(ref)}); then call this again.`,
      value: { ...project, pendingCreate: { project: ref, userCode, verificationUri: approveAt, expiresAt } },
    };
  }

  if (pending) {
    return {
      hint: `A create of ${ref} is waiting for approval on this machine: call extension_project_create again with the deviceCode its first call answered and the same arguments, and approve on the page that answer names. Once it answers created, ${CREATE_STORES_LOGIN} (${loginStep(ref)}); then call this again.`,
      value: { ...project, pendingCreate: { project: ref } },
    };
  }

  const held = heldBatchForRef(apiBase, ref);

  if (held) {
    const until = new Date(held.grantExpiresAt * 1000).toISOString();

    return {
      hint: `extension_project_create for ${ref} holds a provisioning grant on this machine until ${until}: call it again with the same deviceCode and arguments to read the outcome (created, still creating, or refused); ${CREATE_STORES_LOGIN} (${loginStep(ref)}). Then call this again.`,
      value: { ...project, createGrantHeldUntil: until },
    };
  }

  if (createdOnServer(apiBase, ref)) {
    return {
      hint: `${ref} exists on this server (this machine created it) and only its login is missing: sign in with ${loginStep(ref)}, then call this again.`,
      value: { ...project, createdHere: true },
    };
  }

  const { owner, repo } = pathIdentity(projectPath);
  const repoSaid = owner && repo ? `, repo: '${owner}/${repo}'` : "";

  return {
    hint: `If ${ref} does not exist on extension.dev yet, create it with extension_project_create (project: '${ref}'${repoSaid}): ${CREATE_STORES_LOGIN}. If it already exists, only the login is missing and ${loginStep(ref)} is the step. Then call this again.`,
    value: project,
  };
}

const PREFLIGHT_DEFAULT_STORES = ["chrome", "firefox", "edge"];

function askedStores(args: Args): ListingStore[] {
  const named = Array.isArray(args.browsers) && args.browsers.length ? args.browsers : text(args.store) ? [text(args.store)] : PREFLIGHT_DEFAULT_STORES;
  const stores = named.map((entry) => text(entry).toLowerCase()).filter((entry): entry is ListingStore => (LISTING_STORES as readonly string[]).includes(entry));

  return [...new Set(stores)];
}

function localStoreRead(projectPath: string, store: ListingStore): Args {
  const local = readLocalListing(projectPath, store);
  const firefox = store === "firefox" ? firefoxManifestOf(projectPath) : null;
  const manifest = firefox ? dataCollectionLines(firefox.manifest) : [];
  const withManifest = manifest.length ? { manifest } : {};

  if ("problem" in local) return { storeMd: { missing: local.problem }, ...withManifest };

  return {
    ...withManifest,
    storeMd: {
      file: local.file,
      found: Object.keys(local.patch.listing),
      notFound: linesNotFound(local).map((miss) => ({ line: miss.line, section: miss.section })),
      ...(local.skipped.length ? { skipped: local.skipped } : {}),
    },
    ...(local.reviewRisks ? { reviewRisks: local.reviewRisks } : {}),
    icon: local.icon ?? { missing: local.iconMissing ?? "no icon found" },
  };
}

/* @invariant THE LOCAL HALF OF A PREFLIGHT NEEDS NO LOGIN. STORE.md lines and
 * the built icon are read from projectPath and answered beside the refusal,
 * and every store's readiness reads unknown until the project has a login.
 * With no browsers or store named it reads Chrome, Firefox and Edge, the
 * stores extension_manifest_validate's storeReadiness reads by default, and
 * Firefox also answers its data_collection_permissions line (ledger 1687).
 */
export function localPreflightHalf(name: string, args: Args, projectPath: string): Args {
  if (name !== "extension_submit" || text(args.action) !== "preflight") return {};

  const stores = askedStores(args);
  if (stores.length === 0) return {};

  return {
    local: Object.fromEntries(stores.map((store) => [store, localStoreRead(projectPath, store)])),
    stores: Object.fromEntries(stores.map((store) => [store, { readiness: "unknown", why: "the store half reads through the project's login, which this machine does not hold yet" }])),
  };
}
