// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { targetServer } from "./credential-server";

export type CreatedWorkspace = { workspace: string; owner: string | null };

const created = new Map<string, CreatedWorkspace>();

function keyOf(workspace: string, api?: string | null): string {
  return `${targetServer(api)} ${workspace.toLowerCase()}`;
}

export function rememberCreatedWorkspace(workspace: string, owner: string | null, api?: string | null): void {
  created.set(keyOf(workspace, api), { workspace: workspace.toLowerCase(), owner: owner || null });
}

export function createdWorkspace(workspace: string, api?: string | null): CreatedWorkspace | null {
  return created.get(keyOf(workspace, api)) ?? null;
}

export function forgetCreatedWorkspaces(): void {
  created.clear();
}
