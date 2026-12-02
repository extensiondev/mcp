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
import { buildSourceArchive, looksLikeExtensionFolder, sourceManifestPath } from "../lib/source-archive";

import type { ProjectCreateLocal, UploadSourceRead } from "./project-create";

function manifestVersionOf(manifest: string): string | null {
  try {
    const version = (JSON.parse(fs.readFileSync(manifest, "utf8")) as { version?: unknown }).version;

    return typeof version === "string" && version.trim() ? version.trim() : null;
  } catch {
    return null;
  }
}

function readUploadSource(root: string): UploadSourceRead {
  let folder = false;

  try {
    folder = fs.statSync(root).isDirectory();
  } catch {
  }

  if (!folder) return { kind: "not-folder" };

  const manifest = sourceManifestPath(root);

  if (!manifest) return { kind: "no-manifest" };
  if (!fs.existsSync(path.join(root, "package.json"))) return { kind: "no-package-json", manifestVersion: manifestVersionOf(manifest) };

  return { kind: "archive", archive: buildSourceArchive(root) };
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
