// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import crypto from "node:crypto";
import fs from "node:fs";

import { CARRIER_EXTENSION_ID } from "./carrier";
import { manifestKeyExtensionId } from "./manifest-key";
import { readyContractPath } from "./session-paths";

const STATIC_COMPANION_IDS = new Set<string>([
  "kgdaecdpfkikjncaalnmmnjjfpofkcbl",
  CARRIER_EXTENSION_ID,
]);

function chromiumPathBytes(distPath: string): Buffer {
  if (process.platform !== "win32") return Buffer.from(distPath, "utf8");

  const normalized = /^[a-z]:/.test(distPath) ? distPath[0]!.toUpperCase() + distPath.slice(1) : distPath;

  return Buffer.from(normalized, "utf16le");
}

export function unpackedExtensionId(distPath: string): string {
  const digest = crypto.createHash("sha256").update(chromiumPathBytes(distPath)).digest();
  let id = "";

  for (let i = 0; i < 16; i++) {
    id += String.fromCharCode(97 + (digest[i]! >> 4));
    id += String.fromCharCode(97 + (digest[i]! & 0x0f));
  }

  return id;
}

export function loadedExtensionIds(distPath: string): string[] {
  const keyed = manifestKeyExtensionId(distPath);
  if (keyed) return [keyed];

  const ids = [unpackedExtensionId(distPath)];

  try {
    const real = fs.realpathSync(distPath);
    if (real !== distPath) ids.push(unpackedExtensionId(real));
  } catch {
  }

  return ids;
}

const ANSWERED_SOURCES = new Set(["browser", "packager"]);

export function idSourceAnswered(source: unknown): boolean {
  return ANSWERED_SOURCES.has(String(source ?? "").trim().toLowerCase());
}

export function answeredExtensionId(projectPath: string, browser: string): string | null {
  try {
    const contract = JSON.parse(fs.readFileSync(readyContractPath(projectPath, browser), "utf8"));
    const id = String(contract?.extensionId ?? "").trim().toLowerCase();

    return idSourceAnswered(contract?.extensionIdSource) && /^[a-p]{32}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export interface GuestIdentity {
  expectedIds: string[];
  companionIds: Set<string>;
  source: "contract" | "dist-path" | "none";
}

export function sessionGuestIdentity(projectPath: string, browser: string): GuestIdentity {
  const companionIds = new Set(STATIC_COMPANION_IDS);
  let contract: Record<string, unknown> | null;

  try {
    contract = JSON.parse(fs.readFileSync(readyContractPath(projectPath, browser), "utf8"));
  } catch {
    contract = null;
  }

  for (const record of Array.isArray(contract?.managedExtensions) ? contract.managedExtensions : []) {
    const id = String((record as { id?: unknown })?.id ?? "").trim().toLowerCase();
    if (/^[a-p]{32}$/.test(id)) companionIds.add(id);
  }

  const stamped = String(contract?.extensionId ?? "").trim().toLowerCase();

  if (/^[a-p]{32}$/.test(stamped)) {
    return { expectedIds: [stamped], companionIds, source: "contract" };
  }

  const distPath = typeof contract?.distPath === "string" ? contract.distPath : "";

  if (distPath) {
    return { expectedIds: loadedExtensionIds(distPath), companionIds, source: "dist-path" };
  }

  return { expectedIds: [], companionIds, source: "none" };
}
