// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  userlandUrl,
} from "@extension.dev/urls/userland";

import {
  defaultRegistryAccessTokens,
  accessTokenInit,
  type RegistryAccessTokens,
} from "./registry-access";
import { readCredentials } from "./credentials";
import { expiredLoginDetail, expiredLoginFor, loginNeededDetail } from "./login-expired";
import { mcpOrigins } from "./origins";
import {
  platformHoldMessage,
  readPlatformCode,
  readPlatformMessage,
  sawPlatformHold,
} from "./platform-hold";

export { mcpOrigins };

export { consoleBase, consoleProjectUrl } from "./console-urls";

export function registryBase(apiHint?: string): string {
  return mcpOrigins(apiHint).registry;
}

export interface ProjectRef {
  workspace: string;
  project: string;
}

function splitProjectName(name: string): ProjectRef | null {
  const parts = name.split("/");
  const workspace = String(parts[0] ?? "").trim();
  const project = String(parts[1] ?? "").trim();
  if (parts.length !== 2 || !workspace || !project) return null;

  return { workspace, project };
}

export function resolveProjectRef(overrides?: {
  workspace?: string;
  project?: string;
  api?: string;
}): ProjectRef | null {
  let workspace = String(overrides?.workspace || "").trim();
  let project = String(overrides?.project || "").trim();

  if (project.includes("/")) {
    const named = splitProjectName(project);
    if (!named) return null;

    if (workspace && workspace.toLowerCase() !== named.workspace.toLowerCase()) {
      return null;
    }

    workspace = named.workspace;
    project = named.project;
  }

  if (workspace && project) return { workspace, project };

  const creds =
    (project ? readCredentials({ project, api: overrides?.api }) : null) ??
    readCredentials({ api: overrides?.api });
  const ws = workspace || String(creds?.workspaceSlug || "").trim();
  const proj = project || String(creds?.projectSlug || "").trim();
  if (!ws || !proj) return null;

  return { workspace: ws, project: proj };
}


export function registryFileUrl(ref: ProjectRef, file: string, apiHint?: string): string {
  return `${registryBase(apiHint)}/${encodeURIComponent(ref.workspace)}/${encodeURIComponent(
    ref.project,
  )}/_extension-dev/${file}`;
}

export function userlandProjectUrl(
  ref: ProjectRef | null,
  page = "",
  apiHint?: string,
): string {
  if (!ref) return "";

  try {
    return userlandUrl(ref, page, { base: mcpOrigins(apiHint).userland });
  } catch {
    return "";
  }
}

export interface RegistryFetchRefusal {
  ok: false;
  status?: number;
  message: string;
  code?: string;
  held?: boolean;
  body?: unknown;
  loginNeeded?: string;
}

export type RegistryFetchResult<T> = { ok: true; json: T } | RegistryFetchRefusal;

export function channelsShapeProblem(json: unknown): string | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return "the body is not a channels map";

  const bad = Object.entries(json as Record<string, unknown>).find(([, row]) => !row || typeof row !== "object");

  return bad ? `channel ${bad[0]} is not an object` : null;
}

export function buildIndexShapeProblem(json: unknown): string | null {
  const items = (json as { items?: unknown } | null)?.items;

  return Array.isArray(items) ? null : "the body has no items list";
}

export function requireShape<T>(
  read: RegistryFetchResult<T>,
  problem: (json: unknown) => string | null,
): RegistryFetchResult<T> {
  if (!read.ok) return read;

  const why = problem(read.json);

  return why ? { ok: false, message: `answered 200 but ${why}` } : read;
}

async function readJson<T>(
  url: string,
  res: Response,
): Promise<RegistryFetchResult<T>> {
  try {
    const text = await res.text();

    return { ok: true, json: JSON.parse(text) as T };
  } catch {
    return { ok: false, message: `${url} did not return valid JSON` };
  }
}

async function readRefusal(
  res: Response,
): Promise<{ body: unknown; message: string; code: string }> {
  let text: string;

  try {
    text = await res.text();
  } catch {
    return { body: null, message: "", code: "" };
  }

  let body: unknown;

  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }

  const message = readPlatformMessage(body) || text.trim().slice(0, 500);

  return { body, message, code: readPlatformCode(body) };
}

function refusalResult(
  url: string,
  res: Response,
  refusal: { body: unknown; message: string; code: string },
  suffix = "",
): RegistryFetchRefusal {
  const held = sawPlatformHold(res, refusal.body);
  const base = `${url} returned ${res.status}${suffix}`;

  return {
    ok: false,
    status: res.status,
    ...(refusal.code ? { code: refusal.code } : {}),
    ...(held ? { held: true } : {}),
    body: refusal.body,
    message: held
      ? platformHoldMessage(refusal.body)
      : refusal.message
        ? `${base}: ${refusal.message}`
        : base,
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const REGISTRY_REDIRECT_HOPS = 3;

function underRegistry(url: URL, api?: string): boolean {
  try {
    const base = new URL(registryBase(api));
    const under = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;

    return base.origin === url.origin && (url.pathname === base.pathname || url.pathname.startsWith(under));
  } catch {
    return false;
  }
}

/* @invariant A REGISTRY GRANT NEVER FOLLOWS A REDIRECT OFF THE REGISTRY. A
 * runtime that follows a redirect by itself decides by itself whether the
 * authorization header goes along, so a read that carries a grant is sent
 * with redirects off and each hop is taken here by hand: a hop that stays
 * under the registry's own address keeps the grant, a hop to anywhere else
 * is asked with no authorization header at all, and after three hops the
 * redirect is handed back as the answer, which the reader reports as a
 * refused read. The hosted server's fetch wrapper holds the same rule.
 */
async function grantedRead(fetchImpl: typeof fetch, url: string, token: string, api?: string): Promise<Response> {
  let target = new URL(url);
  let href = url;

  for (let hop = 0; ; hop += 1) {
    const res = await fetchImpl(href, { ...(underRegistry(target, api) ? accessTokenInit(token) : {}), redirect: "manual" });
    const location = REDIRECT_STATUSES.has(res.status) ? res.headers.get("location") : null;

    if (!location || hop >= REGISTRY_REDIRECT_HOPS) return res;

    let next: URL;

    try {
      next = new URL(location, target);
    } catch {
      return res;
    }

    if (next.protocol !== "https:" && next.protocol !== target.protocol) return res;

    await res.body?.cancel().catch(() => undefined);
    target = next;
    href = next.toString();
  }
}

async function fetchRegistry(
  url: string,
  fetchImpl: typeof fetch,
  options?: { ref?: ProjectRef | null; api?: string; tokens?: RegistryAccessTokens },
): Promise<{ ok: true; res: Response } | RegistryFetchRefusal> {
  const tokens = options?.tokens ?? defaultRegistryAccessTokens;
  const ref = options?.ref ?? null;

  const cached = ref ? tokens.peek(ref, options?.api) : "";
  const probe = ref && !cached ? await tokens.visibilityOf(ref, options?.api) : null;
  const early = ref && probe?.known === "private" ? await tokens.get(ref, options?.api) : null;

  if (ref && early?.status === "public") tokens.noteVisibility(ref, options?.api, "public");

  const granted = cached || (early?.status === "ok" ? early.token : "");

  let res: Response;

  try {
    res = granted ? await grantedRead(fetchImpl, url, granted, options?.api) : await fetchImpl(url);
  } catch (err: any) {
    probe?.settle?.(null);

    return { ok: false, message: `Could not reach ${url}: ${err?.message || err}` };
  }

  if (res.ok) {
    probe?.settle?.("public");

    return { ok: true, res };
  }

  const refusal = await readRefusal(res);
  const held = sawPlatformHold(res, refusal.body);
  const authFailed = res.status === 401 || res.status === 403;

  probe?.settle?.(held ? null : authFailed ? "private" : "public");

  if (held || !authFailed || !ref) {
    return refusalResult(url, res, refusal);
  }

  if (early?.status === "ok") return refusalResult(url, res, refusal, " even with an access token");

  const grant = early ?? (await tokens.get(ref, options?.api));

  if (grant.status === "ok") tokens.noteVisibility(ref, options?.api, "private");
  if (grant.status === "public") tokens.noteVisibility(ref, options?.api, "public");

  if (grant.status !== "ok") {
    const expired = grant.status === "no-credential" ? expiredLoginFor(ref, options?.api) : null;
    const loginNeeded = grant.status === "no-credential" && !expired ? loginNeededDetail(ref, options?.api) : "";
    const detail =
      grant.status === "no-credential"
        ? expired
          ? expiredLoginDetail(expired)
          : loginNeeded
        : grant.status === "public"
          ? "The platform reports this project is public, but the registry refused the read."
          : grant.message;
    const carried = refusalResult(url, res, refusal);

    return { ...carried, message: `${carried.message} ${detail}`, ...(loginNeeded ? { loginNeeded } : {}) };
  }

  let retried: Response;

  try {
    retried = await grantedRead(fetchImpl, url, grant.token, options?.api);
  } catch (err: any) {
    return { ok: false, message: `Could not reach ${url}: ${err?.message || err}` };
  }

  if (!retried.ok) {
    const retriedRefusal = await readRefusal(retried);

    return refusalResult(
      url,
      retried,
      retriedRefusal,
      " even with an access token",
    );
  }

  return { ok: true, res: retried };
}

export async function fetchRegistryJson<T = unknown>(
  url: string,
  fetchImpl: typeof fetch = fetch,
  options?: { ref?: ProjectRef | null; api?: string; tokens?: RegistryAccessTokens },
): Promise<RegistryFetchResult<T>> {
  const read = await fetchRegistry(url, fetchImpl, options);

  return read.ok ? readJson<T>(url, read.res) : read;
}

export async function fetchRegistryBytes(
  url: string,
  options: { ref: ProjectRef | null; api?: string; maxBytes: number; fetchImpl?: typeof fetch },
): Promise<{ ok: true; bytes: Buffer } | RegistryFetchRefusal> {
  const read = await fetchRegistry(url, options.fetchImpl ?? fetch, options);
  if (!read.ok) return read;

  const declared = Number(read.res.headers?.get?.("content-length") ?? 0);

  if (declared > options.maxBytes) {
    return { ok: false, message: `${url} is ${declared} bytes, over the ${options.maxBytes} this tool downloads.` };
  }

  let bytes: Buffer;

  try {
    bytes = Buffer.from(await read.res.arrayBuffer());
  } catch (err: any) {
    return { ok: false, message: `Could not read ${url}: ${err?.message || err}` };
  }

  if (bytes.length > options.maxBytes) {
    return { ok: false, message: `${url} is ${bytes.length} bytes, over the ${options.maxBytes} this tool downloads.` };
  }

  return { ok: true, bytes };
}

export interface ChannelEntry {
  channel: string;
  sha: string;
  buildId?: string;
  version?: string;
  promotedAt?: string;
  description?: string;
  audience?: "public" | "private";
  notes?: string;
}

export function parseChannels(json: unknown): ChannelEntry[] {
  if (!json || typeof json !== "object" || Array.isArray(json)) return [];

  const out: ChannelEntry[] = [];

  for (const [channel, raw] of Object.entries(json as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;

    const row = raw as Record<string, unknown>;
    const description = typeof row.description === "string" ? row.description : undefined;
    const promotedAtField =
      typeof row.promotedAt === "string" && row.promotedAt ? row.promotedAt : undefined;
    const fromDescription = description?.match(
      /\bon (\d{4}-\d{2}-\d{2}T[0-9:.]+Z?)/,
    )?.[1];
    const entry: ChannelEntry = {
      channel,
      sha: String(row.sha ?? ""),
    };
    if (row.buildId) entry.buildId = String(row.buildId);
    if (row.version) entry.version = String(row.version);
    if (row.audience === "public" || row.audience === "private") entry.audience = row.audience;

    const promotedAt = promotedAtField || fromDescription;
    if (promotedAt) entry.promotedAt = promotedAt;
    if (description) entry.description = description;
    if (typeof row.notes === "string" && row.notes.trim()) entry.notes = row.notes;

    out.push(entry);
  }

  return out;
}

export interface BuildIndexItem {
  sha: string;
  buildNumber?: number;
  commit?: string;
  buildEnv?: string;
  status?: string;
  summaryStatus?: string;
  version?: string;
  message?: string;
  timestamp?: string;
  browsers?: string[];
}

export function isSuccessfulBuild(item: Pick<BuildIndexItem, "status" | "summaryStatus">): boolean {
  const status = String(item?.status ?? "")
    .trim()
    .toLowerCase();

  return (status === "success" || status === "ready") && !isPartialBuild(item);
}

export function isPartialBuild(item: Pick<BuildIndexItem, "summaryStatus">): boolean {
  return String(item?.summaryStatus ?? "").trim().toLowerCase() === "partial";
}

export function parseBuildIndex(json: unknown): BuildIndexItem[] {
  const items = (json as { items?: unknown[] } | null)?.items;
  if (!Array.isArray(items)) return [];

  const out: BuildIndexItem[] = [];

  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;

    const row = raw as Record<string, unknown>;
    const sha = String(row.shortSha ?? row.sha ?? row.id ?? row.buildId ?? "").trim();
    if (!sha) continue;

    const entry: BuildIndexItem = { sha };
    if (typeof row.buildNumber === "number" && Number.isInteger(row.buildNumber) && row.buildNumber > 0) entry.buildNumber = row.buildNumber;
    if (row.commit) entry.commit = String(row.commit);
    if (row.buildEnv) entry.buildEnv = String(row.buildEnv);
    if (row.status) entry.status = String(row.status);
    if (row.summaryStatus) entry.summaryStatus = String(row.summaryStatus);
    if (row.version) entry.version = String(row.version);

    if (typeof row.message === "string") {
      entry.message = row.message.split("\n", 1)[0];
    }

    if (row.timestamp) entry.timestamp = String(row.timestamp);

    if (Array.isArray(row.browsers)) {
      entry.browsers = row.browsers.map((b) => String(b)).filter(Boolean);
    }

    out.push(entry);
  }

  return out;
}

