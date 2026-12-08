// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

export type SurfacePresence = {
  manifest: Record<string, unknown>;
  files: Array<{ path: string; exists: boolean }>;
};

const SURFACE_FIELDS: Record<string, Array<[string, string[]]>> = {
  sidebar: [["side_panel", ["default_path"]], ["sidebar_action", ["default_panel"]]],
  popup: [["action", ["default_popup"]], ["browser_action", ["default_popup"]], ["page_action", ["default_popup"]]],
  options: [["options_ui", ["page"]], ["options_page", []]],
  newtab: [["chrome_url_overrides", ["newtab"]]],
  devtools: [["devtools_page", []]],
  background: [["background", ["service_worker", "scripts", "page"]]],
  "content-script": [["content_scripts", []]],
};

export const bareManifestKey = (key: string): string =>
  key.replace(/^(chromium|chrome|firefox|gecko|safari|edge|opera|brave):/, "");

function fieldsOf(value: unknown, wanted: string[]): unknown[] {
  if (!wanted.length) return [value];
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];

  return Object.entries(value).filter(([key]) => wanted.includes(bareManifestKey(key))).map(([, v]) => v);
}

function referencedPaths(feature: string, value: unknown): string[] {
  const strings = (v: unknown): string[] =>
    typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

  if (feature !== "content-script") return strings(value);
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry) =>
    entry && typeof entry === "object" ? [...strings((entry as { js?: unknown }).js), ...strings((entry as { css?: unknown }).css)] : [],
  );
}

export function surfacePresence(
  feature: string,
  manifest: Record<string, unknown>,
  manifestDir: string,
  projectPath: string,
): SurfacePresence | null {
  const declared: Record<string, unknown> = {};
  const refs: string[] = [];

  for (const [field, inner] of SURFACE_FIELDS[feature] ?? []) {
    for (const [key, value] of Object.entries(manifest)) {
      if (bareManifestKey(key) !== field) continue;

      const found = fieldsOf(value, inner).flatMap((v) => referencedPaths(feature, v));
      if (!found.length) continue;

      declared[key] = value;
      refs.push(...found);
    }
  }

  if (!Object.keys(declared).length) return null;

  const files = [...new Set(refs)].map((ref) => {
    const abs = path.join(manifestDir, ref.replace(/^\.?\//, ""));

    return { path: path.relative(projectPath, abs).split(path.sep).join("/"), exists: fs.existsSync(abs) };
  });

  return { manifest: declared, files };
}
