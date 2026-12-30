// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { consoleProjectPath, consoleWorkspacePath } from "@extension.dev/urls/paths";

import { mcpOrigins } from "./origins";

import type { ProjectRef } from "./registry";

export function consoleBase(apiHint?: string): string {
  return mcpOrigins(apiHint).console;
}

export function billingUrl(workspace: string | null | undefined, apiHint?: string): string {
  const slug = String(workspace ?? "").trim();

  return slug ? `${consoleBase(apiHint)}${consoleWorkspacePath(slug, "settings/plan")}` : "";
}

export function consoleProjectUrl(
  ref: ProjectRef | null,
  page: string,
  apiHint?: string,
): string {
  const base = consoleBase(apiHint);
  if (!ref) return base;

  return `${base}${consoleProjectPath(ref, page)}`;
}

/* @invariant THE ADD-PROJECT LINK NAMES NO PROJECT. A connection asked about a
 * project it does not cover gets one fixed console page and one fixed
 * sentence, the same whether the project exists, is private or is nobody's,
 * so the answer never tells which; the page reads the signed-in person and
 * lists what they hold. The sentence never says the project was added. Its
 * first segment is a reserved slug, so no workspace can own that address.
 */
export const ADD_PROJECT_PATH = "/new/connection-project";

export const ADD_PROJECT_SENTENCE = "This connection does not cover that project yet. To add it, open this page signed in to extension.dev, pick the project and approve it, then ask me again.";

export function addProjectLink(apiHint?: string): string {
  return `${consoleBase(apiHint)}${ADD_PROJECT_PATH}`;
}

export function consoleOriginUrl(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "";

  try {
    const url = new URL(text);

    return url.protocol === "https:" && url.origin === new URL(mcpOrigins().console).origin ? url.href : "";
  } catch {
    return "";
  }
}
