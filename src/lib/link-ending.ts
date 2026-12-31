// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

const SHORT_ID_LENGTH = 20;

const SHARE_ENDING = /^[A-Za-z0-9-]{6}$/;

const ROW_FIELDS = ["kind", "name", "slug", "version", "browser", "live", "revoked", "createdAt", "sharedAt", "expiresAt", "revokedAt", "sizeBytes", "maxExpiresInDays"] as const;

/* @invariant AN EXISTING LINK IS NAMED ONLY BY ITS ENDING (ledger 2295, hub
 * ruling 2026-12-30). Its id opens it for anyone holding it, so after the
 * answer that made it, no answer field, sentence or refusal carries the id
 * or an address with it: the link is "the share link ending" its last six
 * characters (four for an id under twenty), the same tail www's idTail and
 * the approval page show, and a person names it back by that ending.
 */
export function linkEnding(id: unknown): string {
  const value = String(id ?? "");

  return value.slice(value.length < SHORT_ID_LENGTH ? -4 : -6);
}

export function shareNamed(id: unknown): string {
  return `the share link ending ${linkEnding(id)}`;
}

export function isShareEnding(value: unknown): value is string {
  return typeof value === "string" && SHARE_ENDING.test(value);
}

export function rowByEnding(input: object): Record<string, unknown> {
  const row = input as Record<string, unknown>;
  const id = row.artifactId ?? row.id ?? row.tokenId;
  const kept = ROW_FIELDS.filter((key) => key in row && (row[key] === null || typeof row[key] !== "object")).map((key) => [key, row[key]]);

  return { ...(id ? { ending: linkEnding(id) } : {}), ...Object.fromEntries(kept) };
}

export function pickByEnding(ids: readonly string[], ending: string, truncated = false): { ok: true; id: string } | { ok: false; code: string; message: string } {
  const found = [...new Set(ids.filter((id) => linkEnding(id) === ending))];

  if (found.length === 1 && truncated) return { ok: false, code: "LINK_ENDING_UNREADABLE", message: "You have more live links than one read lists, so another link could end the same way; nothing was changed." };

  if (found.length === 1) return { ok: true, id: found[0] as string };

  return found.length
    ? { ok: false, code: "LINK_ENDING_AMBIGUOUS", message: "More than one of your links ends that way, so nothing was changed." }
    : { ok: false, code: "LINK_ENDING_NOT_FOUND", message: "None of your live links ends that way, so nothing was changed." };
}
