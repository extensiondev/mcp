// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { envelope } from "./envelope";
import { isRow, text } from "./row";
import { storeNames } from "./store-connection";

export const VERSION_NOT_HIGHER = "VERSION_NOT_HIGHER";

export interface VersionNotHigher {
  code: typeof VERSION_NOT_HIGHER;
  store: string;
  liveVersion: string | null;
  triedVersion: string | null;
}

const VERSION = /^v?([0-9]+(?:\.[0-9]+){0,3})$/i;

function nextPatch(version: string): string | null {
  const match = VERSION.exec(version.trim());

  if (!match) return null;

  const [major = 0, minor = 0, patch = 0] = match[1]!.split(".").map(Number);

  return `${major}.${minor}.${patch + 1}`;
}

function subject(store: string): string {
  const name = storeNames([store]);

  return name.charAt(0).toUpperCase() + name.slice(1);
}

/* @invariant A STORE THAT HOLDS THE VERSION OR A HIGHER ONE IS ANSWERED WITH
 * THE VERSION TO RAISE TO AND THE CALL THAT RAISES IT. Since console's
 * raise-version-in-place (90e55c2c6d) the platform reads the version a store
 * holds before it asks anyone to approve a submit, and the audience read
 * answers nextStep "raise-version" for a store whose live version is above
 * the newest release build's. Every answer that carries that verdict words
 * one step: the next patch above the live version, or "above" it when it is
 * not a version this server can count from, and extension_release_promote
 * action "cut" with that exact version, since a level would bump the
 * source's own version, which is the one the store already refused.
 */
export function raiseVersionStep(store: string, live: string | null, tried: string | null = null): string {
  const held = live || "";
  const next = held ? nextPatch(held) : null;
  const above = held || tried || "";
  const target = next ?? (above ? `above ${above}` : "above the one it has");
  const version = next ?? (above ? `<a version above ${above}>` : "<a higher version>");
  const lead = held ? `${subject(store)} already has ${held}.` : `${subject(store)} already has this version or a higher one.`;

  return `${lead} Raise the version ${next ? "to " : ""}${target}, then build again. extension_release_promote {action: "cut", version: "${version}"} raises it.`;
}

export function versionNotHigherOf(raw: unknown): VersionNotHigher | null {
  if (!isRow(raw) || text(raw.code) !== VERSION_NOT_HIGHER || !text(raw.store)) return null;

  return {
    code: VERSION_NOT_HIGHER,
    store: text(raw.store).toLowerCase(),
    liveVersion: text(raw.liveVersion) || null,
    triedVersion: text(raw.triedVersion) || null,
  };
}

export function versionNotHigherHint(refusal: VersionNotHigher): string {
  const tried = refusal.triedVersion ? `; this build carries ${refusal.triedVersion}` : "";

  return `No approval was asked for or spent, and nothing was sent${tried}. ${raiseVersionStep(refusal.store, refusal.liveVersion, refusal.triedVersion)}`;
}

export function versionNotHigherAnswer(body: unknown, args: { command?: string; value?: Record<string, unknown> } = {}): string | null {
  const refusal = versionNotHigherOf(body);

  if (!refusal) return null;

  const said = isRow(body) ? text(body.message) : "";

  return envelope({
    ok: false,
    command: args.command ?? "extension_submit",
    status: "version-not-higher",
    value: { ...args.value, ...refusal, refusedBeforeApproval: true, approvalSpent: false },
    error: {
      code: "E_PLATFORM",
      name: "VersionNotHigher",
      platformCode: VERSION_NOT_HIGHER,
      message: said || `${subject(refusal.store)} already has ${refusal.liveVersion ?? "this version or a higher one"}, so nothing was sent.`,
    },
    hint: versionNotHigherHint(refusal),
  });
}
