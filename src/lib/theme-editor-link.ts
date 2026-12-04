// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { withQuery } from "@extension.dev/urls/paths";

import { parseArtifactRef } from "./artifacts-api";
import { dropTrailing } from "./linear-text";
import { resolveApiBase, safeApiBase } from "./login-flow";
import { mcpOrigins } from "./origins";
import { readZipFiles } from "./zip-entries";

export const THEME_EDITOR_SOURCE = "mcp";

export const THEME_SEND_BACK_SOURCE = "themes";

export const THEME_SEND_BACK_LIMITS = { maxEntries: 200, maxBytes: 8 * 1024 * 1024 };

export const THEME_EDITOR_NOTE =
  "themeEditorUrl opens this theme in the theme editor in a browser, where a person can change its colors and images.";

export function carriesTheme(manifest: unknown): boolean {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return false;

  return Object.entries(manifest).some(
    ([key, theme]) => (key === "theme" || key.endsWith(":theme")) && Boolean(theme) && typeof theme === "object" && !Array.isArray(theme),
  );
}

export function themeEditorUrl(artifactId: string, apiHint?: string): string {
  return `${dropTrailing(mcpOrigins(apiHint).themes, "/")}${withQuery("/chromium", { artifact: artifactId, source: THEME_EDITOR_SOURCE })}`;
}

export function readThemeEditorLink(raw: unknown): { ok: true; url: string | null; sentBack: string | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, url: null, sentBack: null };
  if (typeof raw !== "string") return { ok: false };

  try {
    const url = new URL(raw.trim());

    if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.searchParams.get("artifact")) return { ok: false };

    return {
      ok: true,
      url: url.toString(),
      sentBack: url.searchParams.get("source") === THEME_SEND_BACK_SOURCE ? parseArtifactRef(url.toString()) : null,
    };
  } catch {
    return { ok: false };
  }
}

export interface SentBackFile {
  path: string;
  encoding: "utf8" | "base64";
  content: string;
}

export type ThemeSendBack =
  | { ok: true; artifactId: string; manifest: Record<string, unknown>; images: SentBackFile[]; icons: SentBackFile[]; skipped: string[] }
  | { ok: false; status: "bad-request" | "not-found" | "unreachable" | "unreadable"; message: string };

function sentBackPath(name: string): string | null {
  const clean = name.replace(/^\.?\/+/, "");

  if (!clean || clean.includes("\\") || clean.split("/").some((segment) => !segment || segment === "." || segment === "..")) return null;

  return clean;
}

export async function readThemeSendBack(ref: string, apiHint?: string): Promise<ThemeSendBack> {
  const artifactId = parseArtifactRef(ref);

  if (!artifactId) {
    return { ok: false, status: "bad-request", message: "sendBack is not a link the theme editor sent back or a gen_ share id." };
  }

  const api = safeApiBase(resolveApiBase(apiHint), apiHint);
  if (!api.ok) return { ok: false, status: "bad-request", message: api.message };

  const url = `${api.base}/api/artifacts/${encodeURIComponent(artifactId)}/source.zip`;
  let res: Response;

  try {
    res = await fetch(url, { redirect: "follow" });
  } catch (err: any) {
    return { ok: false, status: "unreachable", message: `Could not reach ${url}: ${err?.message || err}` };
  }

  if (res.status === 404) {
    return { ok: false, status: "not-found", message: `No live share ${artifactId}: it was revoked, it expired, or the id is wrong. Ask the person to send the theme back from the theme editor again.` };
  }

  if (!res.ok) return { ok: false, status: "unreachable", message: `Reading the sent-back theme ${artifactId} answered ${res.status}. Nothing was read.` };

  const read = readZipFiles(Buffer.from(await res.arrayBuffer()), THEME_SEND_BACK_LIMITS);
  if (!read.ok) return { ok: false, status: "unreadable", message: `The sent-back theme ${artifactId} could not be read: ${read.message}.` };

  const images: SentBackFile[] = [];
  const icons: SentBackFile[] = [];
  const skipped: string[] = [];
  let manifest: Record<string, unknown> | null = null;

  for (const file of read.files) {
    const path = sentBackPath(file.name);

    if (path === "manifest.json") {
      try {
        const parsed = JSON.parse(file.data.toString("utf8"));
        manifest = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
      } catch {
        manifest = null;
      }
    } else if (path?.startsWith("images/")) {
      images.push({ path, encoding: "base64", content: file.data.toString("base64") });
    } else if (path?.startsWith("icons/")) {
      icons.push({ path, encoding: "base64", content: file.data.toString("base64") });
    } else {
      skipped.push(file.name);
    }
  }

  if (!manifest) return { ok: false, status: "unreadable", message: `The sent-back theme ${artifactId} holds no readable manifest.json.` };

  return { ok: true, artifactId, manifest, images, icons, skipped };
}

function unwrapManifest(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const inner = (raw as { manifest?: unknown }).manifest;

  return inner && typeof inner === "object" && !Array.isArray(inner) ? (inner as Record<string, unknown>) : (raw as Record<string, unknown>);
}

export function mergeSentBackTheme(
  project: unknown,
  sent: Record<string, unknown>,
  takeIcons: boolean,
): { manifest: Record<string, unknown>; kept: { name?: unknown; version?: unknown }; iconsFrom: "project" | "theme"; hadProject: boolean } {
  const base = unwrapManifest(project);

  if (!base) return { manifest: sent, kept: {}, iconsFrom: "theme", hadProject: false };

  const manifest: Record<string, unknown> = { ...base, ...sent };
  const kept: { name?: unknown; version?: unknown } = {};

  for (const key of ["name", "version"] as const) {
    if (base[key] !== undefined && base[key] !== sent[key]) {
      manifest[key] = base[key];
      kept[key] = base[key];
    }
  }

  const iconsFrom = takeIcons || base.icons === undefined ? "theme" : "project";

  if (iconsFrom === "project") manifest.icons = base.icons;

  return { manifest, kept, iconsFrom, hadProject: true };
}
