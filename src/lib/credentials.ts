// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { loginKey, serverOf, targetServer } from "./credential-server";
import { REQUEST_STORE_REFUSAL, coveredProjects, requestCredential } from "./credential-scope";
import { withFileLock, writePrivateJson } from "./private-file";
import { keepLogin, keptLogin, moveKeptLogin, releaseLogin, releaseStore } from "./session-login";
import { localMoment } from "./device-wait";

/* @invariant A LOGIN IS KEYED BY THE SLUGS IT WAS MINTED UNDER AND BOUND TO
 * THE PROJECT ID THE PLATFORM ANSWERS FOR IT. The platform mints a token for a
 * project id; the slugs are the address the token was asked for. A project
 * renamed in the console keeps its id and its tokens, so the login follows it:
 * the entry is rewritten under the new `<workspace>/<project>` key and the old
 * key stays behind as an alias (`movedTo`) that resolves to the new entry on
 * every call, so a call that still names the old slug completes and is told
 * the new one each time, never refused. The alias stays until a login is made
 * under the old slug again, which is a new project taking the name. On
 * 2026-11-06 the alias answered once and was dropped, so the second read under
 * the old name said no login was stored (ledger 459). `projectId` is recorded
 * when the platform answers it (the token response or whoami) and is how a
 * move is recognized as the same project. `movedFrom` is never stored; it
 * marks a selection that followed an alias.
 */
export interface StoredCredentials {
  version: 1;
  token: string;
  workspaceSlug: string;
  projectSlug: string;
  expiresAt: number;
  api: string;
  provider?: "extensiondev";
  projectId?: string;
  movedTo?: string;
  movedFrom?: string;
  kind?: "member";
  projectSlugs?: string[];
}

export const MEMBER_PROJECT = "*";

export function isMemberLogin(entry: Pick<StoredCredentials, "kind"> | null | undefined): boolean {
  return entry?.kind === "member";
}

export function memberProjects(entry: Pick<StoredCredentials, "kind" | "projectSlugs"> | null | undefined): string[] {
  return isMemberLogin(entry) ? slugList(entry?.projectSlugs) : [];
}

export function memberLabel(entry: Pick<StoredCredentials, "workspaceSlug">): string {
  return `${entry.workspaceSlug}/${MEMBER_PROJECT}`.toLowerCase();
}

function slugList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];

  const out: string[] = [];

  for (const value of raw) {
    const slug = String(value ?? "").trim().toLowerCase();
    if (slug && slug !== MEMBER_PROJECT && !out.includes(slug)) out.push(slug);
  }

  return out;
}

function memberView(entry: StoredCredentials, project: string): StoredCredentials {
  return { ...entry, projectSlug: project };
}

export function liveAt(entry: Pick<StoredCredentials, "expiresAt">, nowSeconds: number = Math.floor(Date.now() / 1000)): boolean {
  return !entry.expiresAt || entry.expiresAt > nowSeconds;
}

export function credentialsPath(): string {
  if (process.platform === "win32") {
    const base =
      process.env.APPDATA ||
      process.env.LOCALAPPDATA ||
      path.join(os.homedir(), "AppData", "Roaming");

    return path.join(base, "extension-dev", "auth.json");
  }

  const xdg = String(process.env.XDG_CONFIG_HOME || "").trim();
  const base = xdg || path.join(os.homedir(), ".config");

  return path.join(base, "extension-dev", "auth.json");
}

export interface CredentialStore {
  version: 2;
  active: string | null;
  entries: Record<string, StoredCredentials>;
}

export interface CredentialSelector {
  project?: string;
  api?: string;
}

export function credentialKey(workspaceSlug: string, projectSlug: string, api?: string): string {
  return loginKey(workspaceSlug, projectSlug, api);
}

export function storeKey(entry: Pick<StoredCredentials, "workspaceSlug" | "projectSlug" | "api" | "kind">): string {
  return credentialKey(entry.workspaceSlug, isMemberLogin(entry) ? MEMBER_PROJECT : entry.projectSlug, entry.api);
}

function keyOf(entry: StoredCredentials, fallback: string): string {
  return entry.workspaceSlug && entry.projectSlug ? storeKey(entry) : fallback.toLowerCase();
}

/* @invariant A MEMBER LOGIN IS STORED ONCE AND READ AS ONE VIEW PER PROJECT
 * IT LISTS. The platform mints it for the person and the workspace with the
 * projects the approver saw signed into it, so the store keeps one entry
 * under `<workspace>/*`, and every reader that picks a login for a project
 * sees it as a login for each listed project, keyed like a login minted for
 * that project alone. A login minted for one project and a member login that
 * lists it are the same key; the one still live wins, then the newer. The
 * views are never written back: a rename, a recorded project id or a logout
 * address the one stored entry, so a member login is never rewritten under
 * one of its projects.
 */
export function loginEntries(
  store: CredentialStore,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Array<[string, StoredCredentials]> {
  const out = new Map<string, StoredCredentials>();

  const place = (key: string, entry: StoredCredentials): void => {
    const held = out.get(key);

    if (held && liveAt(held, nowSeconds) && !liveAt(entry, nowSeconds)) return;

    out.delete(key);
    out.set(key, entry);
  };

  for (const [key, entry] of Object.entries(store.entries)) {
    if (!isMemberLogin(entry)) {
      place(key, entry);
      continue;
    }

    for (const project of memberProjects(entry)) {
      place(credentialKey(entry.workspaceSlug, project, entry.api), memberView(entry, project));
    }
  }

  return [...out];
}

function readEntry(data: unknown): StoredCredentials | null {
  if (!data || typeof data !== "object") return null;

  const entry = data as Partial<StoredCredentials>;
  if (entry.version !== 1) return null;

  const token = String(entry.token || "").trim();
  if (!token) return null;

  const provider = entry.provider === "extensiondev" ? entry.provider : undefined;
  const projectId = String(entry.projectId || "").trim();
  const movedTo = String(entry.movedTo || "").trim();
  const member = isMemberLogin(entry);
  const projectSlugs = member ? slugList(entry.projectSlugs) : [];
  if (member && projectSlugs.length === 0) return null;

  return {
    version: 1,
    token,
    workspaceSlug: String(entry.workspaceSlug || ""),
    projectSlug: member ? MEMBER_PROJECT : String(entry.projectSlug || ""),
    expiresAt: Number(entry.expiresAt || 0),
    api: String(entry.api || ""),
    ...(provider ? { provider } : {}),
    ...(projectId.startsWith("prj_") && !member ? { projectId } : {}),
    ...(movedTo && !member ? { movedTo } : {}),
    ...(member ? { kind: "member" as const, projectSlugs } : {}),
  };
}

function storable(entry: StoredCredentials): StoredCredentials {
  const { movedFrom: _movedFrom, ...rest } = entry;

  return rest;
}

/* @invariant AN ALIAS LIVES AND DIES WITH THE LOGIN IT LEADS TO (ledger
 * 1914). An alias resolves through any chain of renames to the one login at
 * its end, in a bounded number of hops, so a cycle resolves to nothing. A
 * logout of a login removes, in the same write, every alias that leads to
 * it, and names them. A logout that names an alias removes that alias and
 * whatever leads through it, never the login it leads to, which may be
 * signed in under its new name for another task; the answer names that
 * login and the call that removes it. An alias that leads nowhere is not a
 * login: it is never offered as a choice nor counted among the logins that
 * stay, and a read never deletes it.
 */
const ALIAS_HOPS = 16;

export function aliasTarget(entries: Record<string, StoredCredentials>, key: string): string | null {
  let at = key;

  for (let hop = 0; hop <= ALIAS_HOPS; hop += 1) {
    const entry = entries[at];
    if (!entry) return null;
    if (!entry.movedTo) return at;

    at = entry.movedTo;
  }

  return null;
}

function aliasesThrough(entries: Record<string, StoredCredentials>, key: string): string[] {
  return Object.keys(entries).filter((alias) => {
    let at = alias === key ? undefined : entries[alias]?.movedTo;

    for (let hop = 0; at && hop <= ALIAS_HOPS; hop += 1) {
      if (at === key) return true;

      at = entries[at]?.movedTo;
    }

    return false;
  });
}

function storedLogins(entries: Record<string, StoredCredentials>): string[] {
  return Object.keys(entries).filter((key) => !entries[key]?.movedTo);
}

function followAlias(
  store: CredentialStore,
  key: string,
  entry: StoredCredentials | null,
): StoredCredentials | null {
  if (!entry?.movedTo) return entry;

  const to = aliasTarget(store.entries, entry.movedTo);
  const target = to ? store.entries[to] : undefined;
  if (!target) return null;

  return { ...target, movedFrom: `${entry.workspaceSlug}/${entry.projectSlug}`.toLowerCase() };
}

export function loginMoveSentence(from: string, to: string): string {
  return `The project ${from} is now ${to}; its login moved with it, pass project: '${to}' from now on.`;
}

export type CredentialStoreRead =
  | { state: "absent" }
  | { state: "ok"; store: CredentialStore }
  | { state: "unreadable"; path: string; reason: string };

export class CredentialStoreUnreadableError extends Error {
  readonly path: string;
  readonly reason: string;
  constructor(file: string, reason: string) {
    super(
      `The login store at ${file} exists but ${reason}, so it was left untouched and nothing was stored. Fix or move that file and sign in again; extension_auth_login (action: logout) with no project removes it if its logins are not worth recovering.`,
    );

    this.name = "CredentialStoreUnreadableError";
    this.path = file;
    this.reason = reason;
  }
}

function requestScopedStore(): CredentialStoreRead | null {
  const scoped = requestCredential();
  if (!scoped) return null;

  const entries: Record<string, StoredCredentials> = {};

  for (const ref of scoped.projects) {
    entries[credentialKey(ref.workspace, ref.project, scoped.api)] = {
      version: 1,
      token: scoped.token,
      workspaceSlug: ref.workspace,
      projectSlug: ref.project,
      expiresAt: scoped.expiresAt ?? 0,
      api: scoped.api,
    };
  }

  const keys = Object.keys(entries);
  if (!scoped.token || keys.length === 0) return { state: "absent" };

  const [workspace = "", project = ""] = String(scoped.project ?? "").split("/");
  const selected = credentialKey(workspace, project, scoped.api);

  return { state: "ok", store: { version: 2, active: entries[selected] ? selected : (keys[0] ?? null), entries } };
}

export function inspectCredentialStore(): CredentialStoreRead {
  const scoped = requestScopedStore();
  if (scoped) return scoped;

  const file = credentialsPath();
  let text: string;

  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { state: "absent" };

    return {
      state: "unreadable",
      path: file,
      reason: `could not be read (${code || (err as Error)?.message || "unknown error"})`,
    };
  }

  if (!text.trim()) return { state: "absent" };

  let data: unknown;

  try {
    data = JSON.parse(text);
  } catch {
    return {
      state: "unreadable",
      path: file,
      reason: "is not valid JSON (it may have been cut short mid-write)",
    };
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { state: "unreadable", path: file, reason: "does not hold a login store" };
  }

  const record = data as Record<string, unknown>;

  if (record.version === 1) {
    const only = readEntry(record);
    if (!only) return { state: "absent" };

    const key = keyOf(only, credentialKey(only.workspaceSlug, only.projectSlug));

    return {
      state: "ok",
      store: { version: 2, active: key, entries: { [key]: only } },
    };
  }

  if (record.version !== 2) {
    return {
      state: "unreadable",
      path: file,
      reason: `is a version ${JSON.stringify(record.version)} store, which this client does not read (a newer client may have written it)`,
    };
  }

  if (
    !record.entries ||
    typeof record.entries !== "object" ||
    Array.isArray(record.entries)
  ) {
    return { state: "unreadable", path: file, reason: "has no entries map" };
  }

  const entries: Record<string, StoredCredentials> = {};
  const renamed = new Map<string, string>();

  for (const [key, value] of Object.entries(record.entries as Record<string, unknown>)) {
    const entry = readEntry(value);
    if (!entry) continue;

    const canonical = keyOf(entry, key);
    entries[canonical] = entry;
    renamed.set(key.toLowerCase(), canonical);
  }

  const keys = Object.keys(entries);
  if (keys.length === 0) return { state: "absent" };

  const named = typeof record.active === "string" ? renamed.get(record.active.toLowerCase()) : undefined;
  const active = named && entries[named] ? named : (keys[0] ?? null);

  return { state: "ok", store: { version: 2, active, entries } };
}

export function readCredentialStore(): CredentialStore | null {
  const read = inspectCredentialStore();

  return read.state === "ok" ? read.store : null;
}

export function credentialStoreProblem(): { path: string; reason: string } | null {
  const read = inspectCredentialStore();

  return read.state === "unreadable"
    ? { path: read.path, reason: read.reason }
    : null;
}

export const TOKEN_TTL_SECONDS = 7 * 24 * 3600;

export function tokenExpiry(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);

  return Number.isFinite(n) && n > 0 ? n : Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
}

export const PROJECT_PIN_ENV = "EXTENSION_DEV_PROJECT";

export function pinnedProject(): string {
  if (requestCredential()) return "";

  return String(process.env[PROJECT_PIN_ENV] || "").trim().toLowerCase();
}

export function isProjectRef(value: string): boolean {
  return /^[a-z0-9][a-z0-9-_.]*\/[a-z0-9][a-z0-9-_.]*$/i.test(value);
}

export function sameProject(named: string, pinned: string): boolean {
  const a = named.trim().toLowerCase();
  if (!a || !pinned) return true;

  return a.includes("/") ? a === pinned : a === pinned.split("/")[1];
}

function selectEntry(
  store: CredentialStore,
  selector: CredentialSelector | undefined,
): StoredCredentials | null {
  const wanted = (String(selector?.project ?? "").trim() || pinnedProject()).toLowerCase();
  const server = targetServer(selector?.api);
  const stored = Object.entries(store.entries).filter(([, entry]) => serverOf(entry.api) === server);

  if (!wanted) {
    const live = stored.filter(([, entry]) => !entry.movedTo);
    const file = requestCredential() ? "" : credentialsPath();
    const held = file ? keptLogin(file, server) : null;
    const session = held ? live.find(([key]) => key === held) : undefined;
    const unexpired = live.filter(([, entry]) => liveAt(entry));
    const usable = unexpired.length > 0 ? unexpired : live;
    const chosen = session ?? usable.find(([key]) => key === store.active) ?? usable[usable.length - 1];

    if (chosen && file && !session && usable.length === 1) keepLogin(file, server, chosen[0]);

    const entry = chosen?.[1] ?? null;
    const listed = memberProjects(entry);

    return entry && listed.length === 1 ? memberView(entry, listed[0] as string) : entry;
  }

  const onServer = loginEntries(store).filter(([, entry]) => serverOf(entry.api) === server);

  if (wanted.includes("/")) {
    const [workspace = "", project = ""] = wanted.split("/");
    const key = credentialKey(workspace, project, server);
    const rows = project === MEMBER_PROJECT ? stored : onServer;

    return followAlias(store, key, rows.find(([name]) => name === key)?.[1] ?? null);
  }

  const bySlug = onServer.filter(([, entry]) => entry.projectSlug.toLowerCase() === wanted && (!entry.movedTo || aliasTarget(store.entries, entry.movedTo)));
  const [found] = bySlug;

  return bySlug.length === 1 && found ? followAlias(store, found[0], found[1]) : null;
}

export function memberLoginFor(
  workspace: string,
  api?: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): StoredCredentials | null {
  const store = readCredentialStore();
  if (!store) return null;

  const server = targetServer(api);
  const wanted = workspace.trim().toLowerCase();

  return (
    Object.values(store.entries).find(
      (entry) =>
        isMemberLogin(entry) &&
        serverOf(entry.api) === server &&
        entry.workspaceSlug.toLowerCase() === wanted &&
        liveAt(entry, nowSeconds),
    ) ?? null
  );
}

export function readCredentials(selector?: CredentialSelector): StoredCredentials | null {
  const store = readCredentialStore();

  return store ? selectEntry(store, selector) : null;
}

export function listCredentials(): Array<StoredCredentials & { key: string; active: boolean; server: string }> {
  const store = readCredentialStore();
  if (!store) return [];

  const file = requestCredential() ? "" : credentialsPath();

  return loginEntries(store)
    .filter(([, entry]) => !entry.movedTo)
    .map(([, entry]) => {
      const server = serverOf(entry.api);
      const held = file ? keptLogin(file, server) : null;
      const key = storeKey(entry);

      return {
        ...entry,
        key,
        active: key === (held && store.entries[held] ? held : store.active),
        server,
      };
    });
}

export function workspaceLogins(
  workspace: string,
  api?: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string[] {
  const server = targetServer(api);
  const wanted = workspace.trim().toLowerCase();

  return listCredentials()
    .filter(
      (entry) =>
        entry.server === server &&
        entry.workspaceSlug.toLowerCase() === wanted &&
        (!entry.expiresAt || entry.expiresAt > nowSeconds),
    )
    .sort((a, b) => b.expiresAt - a.expiresAt)
    .map((entry) => `${entry.workspaceSlug}/${entry.projectSlug}`.toLowerCase());
}

export function defaultLoginDrift(api?: string): { kept: string; newest: string } | null {
  if (requestCredential()) return null;

  const store = readCredentialStore();
  if (!store?.active) return null;

  const server = targetServer(api);
  const held = keptLogin(credentialsPath(), server);
  const newest = store.entries[store.active];
  if (!held || held === store.active || !newest || newest.movedTo || serverOf(newest.api) !== server) return null;
  if (newest.expiresAt && newest.expiresAt <= Math.floor(Date.now() / 1000)) return null;

  const current = store.entries[held];
  if (!current || current.movedTo || isMemberLogin(current) || isMemberLogin(newest)) return null;

  return {
    kept: `${current.workspaceSlug}/${current.projectSlug}`.toLowerCase(),
    newest: `${newest.workspaceSlug}/${newest.projectSlug}`.toLowerCase(),
  };
}

export function loginDriftSentence(drift: { kept: string; newest: string }): string {
  return `This server keeps using ${drift.kept}, the login it resolved first; ${drift.newest} was signed in later by another process that shares this machine's login store, and a call here with no project does not follow it. Pass project: '${drift.newest}' to act on it, or run extension_auth_login (action: login, project: '${drift.newest}') in this server.`;
}

export function moveLogin(args: {
  workspaceSlug: string;
  fromProjectSlug: string;
  toProjectSlug: string;
  api?: string;
  projectId?: string;
}): { from: string; to: string } | null {
  if (requestCredential()) return null;

  const from = credentialKey(args.workspaceSlug, args.fromProjectSlug, args.api);
  const to = credentialKey(args.workspaceSlug, args.toProjectSlug, args.api);
  if (from === to) return null;

  return withStoreLock(() => {
    const existing = storeForWrite();
    const entry = existing?.entries[from];
    if (!existing || !entry || entry.movedTo) return null;

    const projectId = String(args.projectId || entry.projectId || "").trim();
    const entries = { ...existing.entries };
    entries[to] = storable({
      ...entry,
      projectSlug: args.toProjectSlug,
      ...(projectId ? { projectId } : {}),
    });

    entries[from] = storable({ ...entry, movedTo: to });

    writeStore({
      version: 2,
      active: existing.active === from ? to : existing.active,
      entries,
    });

    moveKeptLogin(credentialsPath(), from, to);

    return {
      from: `${entry.workspaceSlug}/${entry.projectSlug}`.toLowerCase(),
      to: `${entry.workspaceSlug}/${args.toProjectSlug}`.toLowerCase(),
    };
  });
}

export function rememberLoginProjectId(args: {
  workspaceSlug: string;
  projectSlug: string;
  api?: string;
  projectId: string;
}): boolean {
  const projectId = String(args.projectId || "").trim();
  if (!projectId.startsWith("prj_") || requestCredential()) return false;

  const key = credentialKey(args.workspaceSlug, args.projectSlug, args.api);

  return withStoreLock(() => {
    const existing = storeForWrite();
    const entry = existing?.entries[key];
    if (!existing || !entry || entry.movedTo || entry.projectId === projectId) return false;

    writeStore({ ...existing, entries: { ...existing.entries, [key]: { ...entry, projectId } } });

    return true;
  });
}

function writeStore(store: CredentialStore): string {
  return writePrivateJson(credentialsPath(), store);
}

function withStoreLock<T>(change: () => T): T {
  return withFileLock(credentialsPath(), "login store", change);
}

function storeForWrite(): CredentialStore | null {
  const read = inspectCredentialStore();

  if (read.state === "unreadable") {
    throw new CredentialStoreUnreadableError(read.path, read.reason);
  }

  return read.state === "ok" ? read.store : null;
}

export function writeCredentials(creds: StoredCredentials): string {
  if (requestCredential()) throw new Error(REQUEST_STORE_REFUSAL);

  const key = storeKey(creds);

  return withStoreLock(() => {
    const existing = storeForWrite();
    const entries = { ...(existing?.entries ?? {}) };
    delete entries[key];
    entries[key] = storable(creds);
    keepLogin(credentialsPath(), serverOf(creds.api), key);

    return writeStore({ version: 2, active: key, entries });
  });
}

export function writeCredentialBatch(batch: StoredCredentials[]): string | null {
  if (batch.length === 0) return null;
  if (requestCredential()) throw new Error(REQUEST_STORE_REFUSAL);

  return withStoreLock(() => {
    const existing = storeForWrite();
    const entries = { ...(existing?.entries ?? {}) };

    for (const creds of batch) {
      const key = storeKey(creds);
      delete entries[key];
      entries[key] = storable(creds);
    }

    const first = batch[0] as StoredCredentials;
    const active = existing?.active && entries[existing.active] ? existing.active : storeKey(first);
    const chosen = entries[active];
    if (chosen) keepLogin(credentialsPath(), serverOf(chosen.api), active);

    return writeStore({ version: 2, active, entries });
  });
}

function aliasNamed(store: CredentialStore, wanted: string, api?: string): string | null {
  const server = targetServer(api);
  const name = wanted.toLowerCase();
  const [workspace = "", project = ""] = name.split("/");
  const key = name.includes("/") ? credentialKey(workspace, project, server) : "";
  const matching = loginEntries(store).filter(
    ([row, entry]) => serverOf(entry.api) === server && (key ? row === key : entry.projectSlug.toLowerCase() === name),
  );
  const leading = matching.filter(([, entry]) => !entry.movedTo || aliasTarget(store.entries, entry.movedTo));
  const rows = leading.length ? leading : matching;
  const [only] = rows;

  return rows.length === 1 && only?.[1].movedTo ? only[0] : null;
}

export interface RemovedAlias {
  name: string;
  to: string;
  stored: boolean;
}

export function clearCredentials(selector?: CredentialSelector & { workspace?: string }): {
  cleared: boolean;
  path: string;
  removed: string[];
  remaining: string[];
  aliases?: string[];
  alias?: RemovedAlias;
  failure?: string;
} {
  const file = credentialsPath();
  if (requestCredential()) return { cleared: false, path: file, removed: [], remaining: [], failure: REQUEST_STORE_REFUSAL };

  const read = inspectCredentialStore();
  const store = read.state === "ok" ? read.store : null;
  const wanted = String(selector?.project ?? "").trim();
  const workspace = wanted ? "" : String(selector?.workspace ?? "").trim().toLowerCase();
  const describe = (err: unknown): string =>
    String((err as NodeJS.ErrnoException)?.code || (err as Error)?.message || err);
  const stillThere = (): string[] => [...new Set(listCredentials().map((entry) => entry.key))];
  const server = targetServer(selector?.api);
  const serverKeys = store
    ? Object.entries(store.entries)
        .filter(([, entry]) => serverOf(entry.api) === server)
        .map(([key]) => key)
    : [];

  if (!wanted && !workspace && (!store || serverKeys.length === Object.keys(store.entries).length)) {
    try {
      fs.unlinkSync(file);
      releaseStore(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return { cleared: false, path: file, removed: [], remaining: [] };
      }

      return {
        cleared: false,
        path: file,
        removed: [],
        remaining: stillThere(),
        failure: `the store at ${file} could not be deleted (${describe(err)})`,
      };
    }

    return {
      cleared: true,
      path: file,
      removed: store ? Object.keys(store.entries) : [],
      remaining: [],
    };
  }

  if (read.state === "unreadable") {
    return {
      cleared: false,
      path: file,
      removed: [],
      remaining: [],
      failure: `the store at ${file} exists but ${read.reason}, so the login${workspace ? `s of ${workspace}` : ` for ${wanted}`} could not be looked up in it`,
    };
  }

  if (!store) return { cleared: false, path: file, removed: [], remaining: [] };

  const named = wanted ? aliasNamed(store, wanted, selector?.api) : null;
  const entry = wanted && !named ? selectEntry(store, { project: wanted, api: selector?.api }) : null;
  const keys = named
    ? [named]
    : entry
      ? [storeKey(entry)]
      : wanted
        ? []
        : workspace
          ? serverKeys.filter((key) => store.entries[key]?.workspaceSlug.toLowerCase() === workspace)
          : serverKeys;

  if (keys.length === 0) {
    return { cleared: false, path: file, removed: [], remaining: storedLogins(store.entries) };
  }

  const key = keys.join(", ");

  try {
    return withStoreLock(() => {
      const current = storeForWrite() ?? store;
      const entries = { ...current.entries };
      const aliases = wanted ? [...new Set(keys.flatMap((own) => aliasesThrough(current.entries, own)))].filter((alias) => !keys.includes(alias)) : [];
      const leadsTo = named ? current.entries[named]?.movedTo : undefined;
      const end = leadsTo ? aliasTarget(current.entries, leadsTo) : null;
      const alias = named
        ? { name: refOf(current.entries[named], named), to: refOf(end ? current.entries[end] : undefined, end ?? leadsTo ?? ""), stored: Boolean(end) }
        : undefined;
      const extra = { ...(aliases.length ? { aliases: aliases.map((gone) => refOf(current.entries[gone], gone)) } : {}), ...(alias ? { alias } : {}) };
      const removed = named ? [] : keys;
      for (const gone of [...keys, ...aliases]) delete entries[gone];
      const remaining = storedLogins(entries);

      if (Object.keys(entries).length === 0) {
        try {
          fs.unlinkSync(file);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
        }

        releaseStore(file);

        return { cleared: true, path: file, removed, remaining: [], ...extra };
      }

      for (const gone of [...keys, ...aliases]) releaseLogin(file, gone);

      writeStore({
        version: 2,
        active: current.active && entries[current.active] ? current.active : (remaining[0] ?? Object.keys(entries)[0] ?? null),
        entries,
      });

      return { cleared: true, path: file, removed, remaining, ...extra };
    });
  } catch (err) {
    return {
      cleared: false,
      path: file,
      removed: [],
      remaining: stillThere(),
      failure: `the login for ${key} could not be removed from ${file} (${describe(err)})`,
    };
  }
}

function refOf(entry: StoredCredentials | undefined, key: string): string {
  return entry ? `${entry.workspaceSlug}/${entry.projectSlug}`.toLowerCase() : (key.split(" ").pop() ?? key);
}

export function readValidCredentials(
  nowSeconds: number = Math.floor(Date.now() / 1000),
  selector?: CredentialSelector,
): StoredCredentials | null {
  const creds = readCredentials(selector);
  if (!creds) return null;
  if (creds.expiresAt && creds.expiresAt <= nowSeconds) return null;

  return creds;
}

export interface ExpiredLogin {
  project: string;
  expiresAt: string;
  expiredForSeconds: number;
  hosted: boolean;
  member?: true;
}

export function expiredLoginOf(creds: StoredCredentials | null, nowSeconds: number = Math.floor(Date.now() / 1000)): ExpiredLogin | null {
  if (!creds?.expiresAt || creds.expiresAt > nowSeconds) return null;

  return {
    project: `${creds.workspaceSlug}/${creds.projectSlug}`.toLowerCase(),
    expiresAt: new Date(creds.expiresAt * 1000).toISOString(),
    expiredForSeconds: nowSeconds - creds.expiresAt,
    hosted: Boolean(requestCredential()),
    ...(isMemberLogin(creds) ? { member: true as const } : {}),
  };
}

export function expiredStoredLogin(selector?: CredentialSelector, nowSeconds?: number): ExpiredLogin | null {
  return expiredLoginOf(readCredentials(selector), nowSeconds);
}

export function expiredLoginsInWorkspace(project: string, api?: string, nowSeconds: number = Math.floor(Date.now() / 1000)): ExpiredLogin[] {
  const [workspace = ""] = project.trim().toLowerCase().split("/");
  const store = workspace && project.includes("/") ? readCredentialStore() : null;
  if (!store) return [];

  const server = targetServer(api);

  return Object.values(store.entries)
    .filter((entry) => !entry.movedTo && !isMemberLogin(entry) && serverOf(entry.api) === server)
    .filter((entry) => entry.workspaceSlug.toLowerCase() === workspace && !liveAt(entry, nowSeconds))
    .map((entry) => expiredLoginOf(entry, nowSeconds))
    .filter((login): login is ExpiredLogin => Boolean(login) && login?.project !== project.trim().toLowerCase());
}

export const PROJECT_TOKEN_INPUT = {
  type: "string",
  description:
    "Stored '{workspace}/{project}' login, if several.",
} as const;

export const LOGIN_STEPS =
  "Run extension_auth_login (action: login), or set EXTENSION_DEV_TOKEN (create one in the extension.dev dashboard). An extension with no extension.dev project yet starts with extension_project_create, which makes one from its GitHub repository, then extension_auth_login.";

export const NO_TOKEN_MESSAGE = `No token. ${LOGIN_STEPS}`;

/* @invariant A LOGIN STEP NAMES A CALL extension_auth_login ACCEPTS (ledger
 * 1782). A project named by its slug alone was handed back as the login
 * step, and auth_login refuses a project without its workspace, so the agent
 * asked the person for it. A bare slug takes its workspace from this
 * machine's logins: the one workspace where a login carries that slug, else
 * the one workspace with a live login. Otherwise the workspaces known here
 * are the candidates, and the step says to pick one.
 */
export function workspaceOfBareProject(project: string, api?: string, nowSeconds: number = Math.floor(Date.now() / 1000)): { project: string; resolved: boolean; candidates: string[] } {
  const asked = project.trim();
  if (!asked || asked.includes("/")) return { project: asked, resolved: false, candidates: [] };

  const slug = asked.toLowerCase();
  const server = targetServer(api);
  const entries = listCredentials().filter((entry) => entry.server === server);
  const unique = (list: typeof entries) => [...new Set(list.map((entry) => entry.workspaceSlug.toLowerCase()))].sort();
  const matching = unique(entries.filter((entry) => entry.projectSlug.toLowerCase() === slug));
  const live = unique(entries.filter((entry) => liveAt(entry, nowSeconds)));
  const workspace = matching.length === 1 ? matching[0] : matching.length === 0 && live.length === 1 ? live[0] : undefined;

  if (workspace) return { project: `${workspace}/${slug}`, resolved: true, candidates: [workspace] };

  return { project: asked, resolved: false, candidates: matching.length ? matching : unique(entries) };
}

function loginCallWords(project: string, api?: string): string {
  const named = workspaceOfBareProject(project, api);
  if (named.resolved || project.includes("/")) return `extension_auth_login (action: login, project: "${named.project}")`;

  const picks = named.candidates.length ? ` with one of the workspaces this machine has logins for: ${named.candidates.join(", ")}` : ", the workspace being the first name in the project's console address";

  return `extension_auth_login (action: login, project: "<workspace>/${named.project}")${picks}`;
}

export function loginStep(project?: string, api?: string): string {
  return `Run ${project ? loginCallWords(project, api) : "extension_auth_login (action: login)"}.`;
}

/* @invariant A LOGIN REFUSAL NAMES THE LOGIN THIS CALL NEEDS AND ONLY COUNTS
 * THE OTHERS (ledger 1781). Every refusal for one project listed each expired
 * login of its workspace with its time, four of them on every call of a walk
 * on 2026-12-08, none the project asked and none the agent could act on. One
 * expired login is still named, since it may be this project under its old
 * slug (ledger 1183); several are a count, and extension_auth_read lists them.
 */
export function noStoredLoginHint(project: string, expired: ExpiredLogin[] = []): string {
  if (expired.length && !requestCredential()) {
    const [workspace = ""] = project.split("/");
    const others =
      expired.length === 1
        ? `In its workspace the stored login for ${expired[0]!.project} expired at ${localMoment(expired[0]!.expiresAt)}; if ${project} is that project`
        : `${expired.length} other stored logins in ${workspace} are expired; if ${project} is one of them`;

    return `No stored login for ${project}. ${others} under a new name, the same call renews it. Run extension_auth_login {action: "login", project: "${project}"} either way, or extension_auth_login {action: "login", workspace: "${workspace}", projects: "*"} to sign in to every project of ${workspace} at once.`;
  }

  if (requestCredential()) {
    const covered = coveredProjects();

    return `This connection's token does not cover ${project}${covered.length ? `; it covers ${covered.join(", ")}` : ""}. Sign in again from the MCP client and approve ${project} to use it.`;
  }

  return `No stored login for ${project}. extension_auth_read (action: status) lists the logins on this machine; ${loginCallWords(project)} adds one. Logging in to another project no longer replaces this one. If ${project} is a GitHub repository, its project may have another name: pass that project, or projectPath for the repository's folder.`;
}
