// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { hintedAnswer } from "./envelope";

/* @invariant THE HTML A TOOL ANSWERS FITS THE CLIENT THAT ASKED. The cap was
 * 262144 characters on every path, and on 2026-11-18 (ledger 938) an
 * extension_dom_snapshot answer of 259,473 characters came back under it and
 * the client refused the whole answer as too large, so the call bought
 * nothing; extension_inspect kept the same default (ledger 939). One default
 * for both tools lives here: it is what a client reads in one answer, it is
 * sent to whatever reads the page and applied again to what came back, and a
 * cut answer says so three ways: value.htmlTruncated, the full size in
 * value.summary.htmlLength, and a hint naming what the tool offers to read
 * less and the argument that reads more. Closed shadow roots share one cap
 * between them, since a page can hold any number of them.
 */
export const HTML_DEFAULT_MAX_BYTES = 32_768;

function htmlCutHint(shown: number, full: number, readLess: string): string {
  return `value.html is the first ${shown} ${full > shown ? `of ${full} ` : ""}characters of the page's markup (value.htmlTruncated). To read less, ${readLess}. To read more of the markup in one answer, pass maxBytes${full > shown ? `, up to ${full}` : ""}${full > HTML_DEFAULT_MAX_BYTES ? "; a client may refuse an answer that long" : ""}.`;
}

export function withHtmlCap(raw: string, maxBytes: number, readLess: string): string {
  let frame: Record<string, any> | null;

  try {
    frame = JSON.parse(raw);
  } catch {
    return raw;
  }

  const value = frame?.ok === true ? frame.value : null;
  if (!frame || !value || typeof value !== "object" || typeof value.html !== "string") return raw;

  const cap = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : 0;
  const over = cap > 0 && value.html.length > cap;
  if (!over && value.htmlTruncated !== true) return raw;

  const summary = value.summary && typeof value.summary === "object" ? value.summary : null;
  const reported = Number(summary?.htmlLength);
  const full = Math.max(value.html.length, Number.isFinite(reported) ? reported : 0);

  if (over) value.html = value.html.slice(0, cap);

  value.htmlTruncated = true;

  if (summary) summary.htmlLength = full;

  const hint = htmlCutHint(value.html.length, full, readLess);
  frame.hint = typeof frame.hint === "string" && frame.hint ? `${hint} ${frame.hint}` : hint;

  return hintedAnswer(JSON.stringify(frame));
}

/* @invariant A DOM SNAPSHOT SECTION FITS THE SAME CAP AS THE HTML. inspect
 * with include dom_snapshot and maxBytes: 2000 cut the html to 2000
 * characters and still answered 500 snapshot rows, about 45 KB, more than the
 * rest of the walk together, and the hint called that section the way to
 * read less (ledger 1773). The rows are kept in document order while their
 * JSON fits maxBytes, value.domSnapshotTruncated counts what was listed and
 * what the page holds, and a warning names the reads of one part and the
 * argument that lists more.
 */
export function withSnapshotCap(raw: string, maxBytes: number): string {
  let frame: Record<string, any> | null;

  try {
    frame = JSON.parse(raw);
  } catch {
    return raw;
  }

  const value = frame?.ok === true ? frame.value : null;
  if (!frame || !value || typeof value !== "object" || !Array.isArray(value.domSnapshot)) return raw;

  const rows: unknown[] = value.domSnapshot;
  const walked = value.domSnapshotTruncated && typeof value.domSnapshotTruncated === "object" ? value.domSnapshotTruncated : null;
  const cap = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : 0;
  let kept = rows.length;

  if (cap > 0) {
    let used = 2;
    kept = 0;

    for (const row of rows) {
      used += JSON.stringify(row).length + 1;
      if (used > cap) break;

      kept += 1;
    }
  }

  if (kept === rows.length && !walked) return raw;

  const total = typeof walked?.totalElements === "number" ? walked.totalElements : rows.length;
  const cut = kept < rows.length;

  if (cut) {
    value.domSnapshot = rows.slice(0, kept);
    value.domSnapshotTruncated = { ...(walked ?? {}), listed: kept, totalElements: total, maxBytes: cap };
  }

  const limit = cut ? `cut where its rows reach maxBytes (${cap} characters)` : `the walk's limit of ${String(walked?.maxNodes)} rows, ${String(walked?.maxDepth)} levels deep`;
  const more = cut ? ` To list more rows, pass a larger maxBytes, or 0 for the walk's limit${walked?.maxNodes ? ` of ${String(walked.maxNodes)} rows` : ""}.` : "";
  const warning = `value.domSnapshot lists the first ${kept} of ${total} elements in document order, ${limit} (value.domSnapshotTruncated). To read one part of the page, pass probe with its CSS selectors, or include: ["extension_roots"] for the extension's own roots.${more}`;

  frame.warnings = [...(Array.isArray(frame.warnings) ? frame.warnings : []), warning];

  return hintedAnswer(JSON.stringify(frame));
}

export type ClosedRoot = { host: string; type: string; html: string; truncated?: boolean };

export function withinOneCap(roots: ClosedRoot[], maxBytes: number): ClosedRoot[] {
  let left = Math.max(0, Math.floor(maxBytes));

  return roots.map((root) => {
    const html = root.html.slice(0, left);
    left -= html.length;

    return html.length < root.html.length ? { ...root, html, truncated: true } : root;
  });
}
