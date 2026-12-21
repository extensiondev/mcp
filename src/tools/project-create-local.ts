// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { readWorkspaceBuildAllowance, readWorkspaceProjectRoom } from "../lib/build-allowance";
import { firstSeenCreating } from "../lib/create-ceiling";
import { readCreateLogin } from "../lib/create-login";
import { findProjectByStoredLogin } from "../lib/created-project-read";
import { rememberCreatedProject } from "../lib/created-projects";
import { writeCredentialBatch } from "../lib/credentials";
import { requestDeviceCode } from "../lib/device-flow";
import { heldCreateGrant, holdCreateGrant, releaseCreateGrant } from "../lib/held-create-grant";
import { persistTokenResponse } from "../lib/login-flow";
import { openProjectApi } from "../lib/project-api";
import { identityHeaders } from "../lib/session-identity";
import { generatedManifestOf, resolveProjectManifest, workspaceGlobs } from "../lib/project-manifest-resolver";
import { buildSourceArchive, looksLikeExtensionFolder } from "../lib/source-archive";

import type { ProjectCreateLocal, UploadSourceRead } from "./project-create";

function readUploadSource(root: string, rootDirectory = ""): UploadSourceRead {
  let folder = false;

  try {
    folder = fs.statSync(root).isDirectory();
  } catch {
  }

  if (!folder) return { kind: "not-folder" };

  const resolved = resolveProjectManifest(root, { rootFirst: true });
  const below = resolved.ok && resolved.via === "subfolder" ? [path.relative(root, path.resolve(resolved.extensionRoot)).split(path.sep).join("/")] : [];
  const candidates = !resolved.ok && resolved.reason === "several-members" ? resolved.candidates : below;

  if (rootDirectory) {
    const member = resolveProjectManifest(path.join(root, rootDirectory), { rootFirst: true });
    if (!member.ok || member.via === "workspace-member" || member.via === "subfolder") return { kind: "no-manifest", rootDirectory, ...(candidates.length ? { candidates } : {}) };

    return { kind: "archive", archive: buildSourceArchive(root), rootDirectory };
  }

  const generated = !resolved.ok && !candidates.length ? generatedManifestOf(root) : null;
  if (generated) return { kind: "archive", archive: buildSourceArchive(root), rootDirectory: "", generated };

  if (!resolved.ok || below.length) return candidates.length ? { kind: "no-manifest", candidates, ...(workspaceGlobs(root) ? {} : { notWorkspace: true }) } : { kind: "no-manifest" };

  const member = resolved.via === "workspace-member" && resolved.workspaceRoot ? path.relative(resolved.workspaceRoot, path.resolve(resolved.extensionRoot)).split(path.sep).join("/") : "";

  return { kind: "archive", archive: buildSourceArchive(root), rootDirectory: member };
}

function uploadRoot(projectPath: string): string {
  if (projectPath) return path.resolve(projectPath);

  return looksLikeExtensionFolder(process.cwd()) ? process.cwd() : "";
}

export const PROJECT_CREATE_LOCAL: ProjectCreateLocal = {
  cwd: () => process.cwd(),
  uploadRoot,
  readUploadSource,
  requestDeviceCode: (args) => requestDeviceCode(args),
  identityHeaders: (tool) => identityHeaders(tool),
  heldCreateGrant: (apiBase, deviceCode, ref) => heldCreateGrant(apiBase, deviceCode, ref),
  holdCreateGrant: (apiBase, deviceCode, target, held) => holdCreateGrant(apiBase, deviceCode, target, held),
  releaseCreateGrant: (apiBase, deviceCode) => releaseCreateGrant(apiBase, deviceCode),
  firstSeenCreating: (apiBase, deviceCode, now, kept) => firstSeenCreating(apiBase, deviceCode, now, kept),
  rememberCreatedProject: (apiBase, project) => rememberCreatedProject(apiBase, project),
  persistTokenResponse: (args) => persistTokenResponse(args),
  writeCredentialBatch: (batch) => writeCredentialBatch(batch),
  findProjectByStoredLogin: (args) => findProjectByStoredLogin(args),
  readWorkspaceBuildAllowance: (args) => readWorkspaceBuildAllowance(args),
  readWorkspaceProjectRoom: (args) => readWorkspaceProjectRoom(args),
  readCreateLogin: (args) => readCreateLogin(args),
  openStoredLogin: (args) => openProjectApi(args),
};
