// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { isEnvelope, reframed } from "./envelope";
import { fenceUntrusted } from "./untrusted-fence";

export function appendWarnings(out: string, warnings: string[] | undefined): string {
  if (!warnings?.length) return out;

  let parsed: unknown;

  try {
    parsed = JSON.parse(out);
  } catch {
    return out;
  }

  if (!isEnvelope(parsed)) return out;

  const frame = parsed as typeof parsed & { hint?: string };

  return reframed({
    ok: frame.ok,
    command: frame.command,
    status: frame.status,
    value: frame.value,
    error: frame.error ?? undefined,
    warnings: [...(frame.warnings ?? []), ...warnings],
    ...(frame.truncated !== undefined ? { truncated: frame.truncated } : {}),
    ...(frame.hint ? { hint: frame.hint } : {}),
  });
}

/* @invariant NOTHING IS PRINTED AFTER THE ENVELOPE (ledger 1798). The
 * sentence that names a moved read, a renamed tool or an old alias travels
 * in the envelope's warnings. Until 2026-12-08 a fenced answer was left as
 * it was and the sentence followed it as a second, bare text part, where a
 * reader of the JSON dropped it. A fenced answer is now opened, given the
 * warning and fenced again under a fresh boundary; only an answer that is
 * no envelope at all still gets the sentence as its own part.
 */
export function appendWarningsInFence(out: string, warnings: string[]): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(out);
  } catch {
    return out;
  }

  if (!parsed || typeof parsed !== "object" || !("untrustedEnd" in parsed)) return appendWarnings(out, warnings);

  const { untrusted: _untrusted, untrustedEnd: _untrustedEnd, ...frame } = parsed as Record<string, unknown>;
  const plain = JSON.stringify(frame);
  const noted = appendWarnings(plain, warnings);

  return noted === plain ? out : fenceUntrusted(noted);
}
