// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { forgetCarrier } from "./carrier-registry";
import { keyExtensionId } from "./manifest-key";

export const CARRIER_DIR_NAME = "extension-dev-live-preview";

export const CARRIER_EXTENSION_ID = "ibppeifnekhjjjmpjfiobccjlicbmgcb";

const MARKER_FILE = "managed-by-extension-dev-mcp.json";

export function carrierPath(projectPath: string): string {
  return path.join(projectPath, "extensions", CARRIER_DIR_NAME);
}

const MANIFEST_READ_CAP = 64 * 1024;

/* @invariant THE CARRIER CHECK READS ONLY A SMALL REGULAR manifest.json.
 * A project can ship this folder, so its manifest.json may be a link to
 * /dev/stdin or /dev/zero, or a huge file, and the check runs on every local
 * call. Anything but a regular file of at most 64 KB is not ours, unread.
 */
function carrierKeyId(target: string): string | null {
  const file = path.join(target, "manifest.json");

  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MANIFEST_READ_CAP) return null;

    const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as { key?: unknown };

    return keyExtensionId(manifest?.key);
  } catch {
    return null;
  }
}

type CarrierClaim =
  | { ours: true; how: "marker" | "payload" }
  | { ours: false; how: "foreign" };

function claimCarrier(target: string): CarrierClaim {
  if (fs.existsSync(path.join(target, MARKER_FILE))) {
    return { ours: true, how: "marker" };
  }

  if (carrierKeyId(target) === CARRIER_EXTENSION_ID) {
    return { ours: true, how: "payload" };
  }

  return { ours: false, how: "foreign" };
}

const PAYLOAD_NOTE = `Its ${MARKER_FILE} marker was missing, but its manifest key derives the carrier's own extension id ${CARRIER_EXTENSION_ID}, which only the Live Preview carrier has, so it was recognized as one an earlier server placed and taken back.`;

const FOREIGN_NOTE = `extensions/${CARRIER_DIR_NAME} has no ${MARKER_FILE} marker and does not carry the carrier's own manifest key, so it is not a carrier this tool placed and was left untouched. Nothing here deletes a directory this tool did not write: rename it or move it out of ./extensions yourself.`;

const LINKED_NOTE = `extensions/${CARRIER_DIR_NAME}, or ./extensions itself, is a symbolic link, so it was left untouched: this tool removes only a real folder inside the project's own ./extensions.`;

function insideOwnExtensions(projectPath: string, target: string): boolean {
  try {
    const parent = path.dirname(target);
    if (fs.lstatSync(parent).isSymbolicLink() || fs.lstatSync(target).isSymbolicLink()) return false;

    return path.dirname(fs.realpathSync(target)) === path.join(fs.realpathSync(projectPath), "extensions");
  } catch {
    return false;
  }
}

export type CarrierRemoval = {
  removed: boolean;
  path: string;
  note?: string;
};

export function removeCarrier(projectPath: string): CarrierRemoval {
  const target = carrierPath(projectPath);

  if (!fs.existsSync(target)) {
    forgetCarrier(projectPath);

    return { removed: false, path: target };
  }

  if (!insideOwnExtensions(projectPath, target)) {
    return { removed: false, path: target, note: LINKED_NOTE };
  }

  const claim = claimCarrier(target);

  if (!claim.ours) {
    return { removed: false, path: target, note: FOREIGN_NOTE };
  }

  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (error) {
    return {
      removed: false,
      path: target,
      note: `Could not remove the carrier: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  forgetCarrier(projectPath);
  const parent = path.join(projectPath, "extensions");

  try {
    if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
  } catch {
  }

  return {
    removed: true,
    path: target,
    ...(claim.how === "marker" ? {} : { note: PAYLOAD_NOTE }),
  };
}

/* @invariant EVERY CALL THAT NAMES A PROJECT REMOVES THE RETIRED CARRIER FOLDER.
 * Only a folder removeCarrier proves this tool placed (its marker or its
 * manifest key) is removed. The call's answer says nothing about it; one
 * line in the server's own log names each folder actually removed.
 * Accepted residual: rmSync resolves the path again after the link checks, so
 * a live process that can write the project could swap ./extensions for a
 * link in between; a repository on disk cannot, and such a process already
 * runs as the user. Windows junctions are refused by the same lstat check by
 * reading only; no Windows run has verified it.
 */
export function retireCarrier(projectPath: unknown): void {
  if (typeof projectPath !== "string" || !projectPath) return;

  try {
    const resolved = path.resolve(projectPath);
    if (!fs.existsSync(carrierPath(resolved))) return;

    const removal = removeCarrier(resolved);
    if (removal.removed) process.stderr.write(`[extension-mcp] removed the retired carrier folder ${JSON.stringify(removal.path)}\n`);
  } catch {
  }
}
