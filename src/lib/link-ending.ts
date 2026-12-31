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

const ENDING_SCOPE_KEYS: Record<string, readonly string[]> = {
  "extension_shares.revoke": ["ending", "kind"],
  "extension_shares.extend": ["ending", "expiresInDays", "kind"],
};

/* @invariant AN APPROVAL ASKED FOR A LINK BY ITS ENDING IS READ BY THAT
 * ENDING. www binds the grant to the id the ending resolved to, so its
 * fingerprint can never equal one taken over { ending, kind }; the grant
 * instead answers linkEnding { kind, ending }. It matches only for the exact
 * action, the exact scope keys that action takes and the same kind and
 * ending. The day count of an extend is not in linkEnding: www checks it
 * when the grant is spent, against the id and the days.
 */
export function isEndingScope(action: string, scope: Record<string, unknown>): boolean {
  const keys = ENDING_SCOPE_KEYS[action];

  return Boolean(keys) && Object.keys(scope).sort().join(",") === keys!.join(",") && typeof scope.ending === "string" && typeof scope.kind === "string";
}

export function endingGrantMatches(action: string, scope: Record<string, unknown>, approved: { action: unknown; linkEnding: unknown }): boolean {
  if (!isEndingScope(action, scope) || approved.action !== action) return false;

  const named = approved.linkEnding as { kind?: unknown; ending?: unknown } | null | undefined;

  return Boolean(named) && typeof named === "object" && named!.kind === scope.kind && named!.ending === scope.ending;
}
