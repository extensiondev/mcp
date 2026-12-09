// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { engineManifestView } from "./engine-manifest-view";
import { engineBrowserName } from "./browser-family";
import { sourceManifestFiles } from "./project-manifest-resolver";
import { engineProjectRoot } from "./session-paths";
import { readReadyContract } from "./stop-ended";

function devSessionManifest(projectPath: string, browser: string): string | null {
  const contract = readReadyContract(projectPath, browser);

  return contract?.command === "dev" && contract.status !== "stopped" && typeof contract.distPath === "string" && contract.distPath
    ? path.join(contract.distPath, "manifest.json")
    : null;
}

function sourceManifests(projectPath: string): string[] {
  return sourceManifestFiles(projectPath);
}

export function manifestCandidates(
  projectPath: string,
  browser: string,
): string[] {
  const root = engineProjectRoot(projectPath);
  const loaded = devSessionManifest(projectPath, browser);
  browser = engineBrowserName(browser);
  const built = [
    ...(loaded ? [loaded] : []),
    path.join(root, "dist", browser, "manifest.json"),
    path.join(root, "dist", "manifest.json"),
  ];

  return [...new Set([...built, ...sourceManifests(projectPath)])];
}

export function isSourceManifest(file: string, projectPath: string): boolean {
  return sourceManifests(projectPath).includes(file);
}

export interface ReadManifest {
  file: string;
  manifest: Record<string, unknown>;
}

export function readBuiltManifest(
  projectPath: string,
  browser: string,
): ReadManifest | null {
  for (const file of manifestCandidates(projectPath, browser)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"));

      if (manifest && typeof manifest === "object") {
        const folded = isSourceManifest(file, projectPath)
          ? (engineManifestView(manifest, browser) as Record<string, unknown>)
          : (manifest as Record<string, unknown>);

        return { file, manifest: folded };
      }
    } catch {
      continue;
    }
  }

  return null;
}

export type BackgroundKind = "service_worker" | "scripts" | "page" | "none";

export interface DeclaredBackground {
  kind: BackgroundKind;
  ref?: string;
}

export function declaredBackground(
  manifest: Record<string, unknown>,
): DeclaredBackground {
  const background = manifest.background;
  if (!background || typeof background !== "object") return { kind: "none" };

  const block = background as Record<string, unknown>;

  if (typeof block.service_worker === "string" && block.service_worker) {
    return { kind: "service_worker", ref: block.service_worker };
  }

  if (Array.isArray(block.scripts) && block.scripts.length > 0) {
    return { kind: "scripts", ref: block.scripts.map(String).join(", ") };
  }

  if (typeof block.page === "string" && block.page) {
    return { kind: "page", ref: block.page };
  }

  return { kind: "none" };
}

export interface DeclaredContentScript {
  index: number;
  matches: string[];
  js: string[];
}

export function declaredContentScripts(
  manifest: Record<string, unknown>,
): DeclaredContentScript[] {
  const raw = manifest.content_scripts;
  if (!Array.isArray(raw)) return [];

  const out: DeclaredContentScript[] = [];
  raw.forEach((entry, index) => {
    if (!entry || typeof entry !== "object") return;

    const block = entry as Record<string, unknown>;
    out.push({
      index,
      matches: Array.isArray(block.matches) ? block.matches.map(String) : [],
      js: Array.isArray(block.js) ? block.js.map(String) : [],
    });
  });

  return out;
}

export type PermissionSet = { permissions: string[]; origins: string[] };

export function strings(value: unknown): string[] {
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

/* @invariant The engine passes --silent-debugger-extension-api to every headed Chromium launch, and the bar it hides comes
 * only from an extension holding chrome.debugger.attach, never from this server's own debug port, so the hint names it
 * only when the manifest declares debugger; an unread manifest leaves it out (ledgers 536, 1906). */
export function declaresDebugger(projectPath: string, browser: string): boolean {
  const manifest = readBuiltManifest(projectPath, browser)?.manifest;

  return Boolean(manifest) && [...strings(manifest?.permissions), ...strings(manifest?.optional_permissions)].includes("debugger");
}
