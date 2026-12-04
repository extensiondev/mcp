// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { withQuery } from "@extension.dev/urls/paths";

import { dropTrailing } from "./linear-text";
import { mcpOrigins } from "./origins";

export const THEME_EDITOR_SOURCE = "mcp";

export const THEME_EDITOR_NOTE =
  "themeEditorUrl opens this theme in the theme editor in a browser, where a person can change its colors and images.";

export function carriesTheme(manifest: unknown): boolean {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return false;

  return Object.entries(manifest).some(
    ([key, theme]) => (key === "theme" || key.endsWith(":theme")) && Boolean(theme) && typeof theme === "object" && !Array.isArray(theme),
  );
}

export function themeEditorUrl(artifactId: string, apiHint?: string): string {
  return `${dropTrailing(mcpOrigins(apiHint).themes, "/")}${withQuery("/", { artifact: artifactId, source: THEME_EDITOR_SOURCE })}`;
}

export function readThemeEditorLink(raw: unknown): { ok: true; url: string | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, url: null };
  if (typeof raw !== "string") return { ok: false };

  try {
    const url = new URL(raw.trim());

    return (url.protocol === "https:" || url.protocol === "http:") && url.searchParams.get("artifact")
      ? { ok: true, url: url.toString() }
      : { ok: false };
  } catch {
    return { ok: false };
  }
}
