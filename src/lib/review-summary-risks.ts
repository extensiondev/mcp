// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { engineBrowserName } from "./browser-family";
import { readBuildType } from "./build-type";
import { dropTrailing } from "./linear-text";
import { isRow, text } from "./row";
import { listFiles, reviewDistReport } from "./store-review";

/* @invariant THE PRE-SUBMIT SUMMARY CARRIES THE REVIEW RISKS THIS MACHINE'S
 * DIST HOLDS, BETWEEN THE STORE'S REVIEW WAIT AND ITS PREFLIGHT. The platform
 * answers each target store's dated review wait and preflight under
 * value.reviewSummary and leads its hint with them; it cannot read the
 * project's dist. When projectPath holds a production dist for a store, the
 * findings the build and analyze answers already report join that store's
 * row and the hint's lead. A store with no dist, or only a development
 * build, gets no line, never a clean bill.
 */
export function reviewRiskSentence(root: string, store: string): string | null {
  const folder = engineBrowserName(store);
  const distPath = path.join(root, "dist", folder);

  if (!fs.existsSync(path.join(distPath, "manifest.json"))) return null;

  const files = listFiles(distPath);

  if (readBuildType(distPath, files).buildType === "development") return null;

  const report = reviewDistReport(distPath, store);

  if (report.manifestUnreadable) return null;
  if (!report.risks.length) return `The local dist/${folder} shows no review risk.`;

  return `Review risks in the local dist/${folder}: ${report.risks.map((risk) => dropTrailing(risk.message, ".")).join("; ")}.`;
}

export function withReviewRisks(body: unknown, root: string): unknown {
  if (!root || !isRow(body) || !isRow(body.value) || !Array.isArray(body.value.reviewSummary)) return body;

  const rows = body.value.reviewSummary.filter(isRow);
  let added = false;
  const next = rows.map((row) => {
    const wait = text(row.reviewWait);
    const say = text(row.say);
    const sentence = text(row.store) && wait && say.startsWith(wait) ? reviewRiskSentence(root, text(row.store)) : null;

    if (!sentence) return row;

    added = true;

    return { ...row, risks: sentence, say: `${wait} ${sentence}${say.slice(wait.length)}` };
  });

  if (!added) return body;

  const before = rows.map((row) => text(row.say)).join(" ");
  const after = next.map((row) => text(row.say)).join(" ");
  const hint = typeof body.hint === "string" && before && body.hint.startsWith(before) ? `${after}${body.hint.slice(before.length)}` : body.hint;

  return { ...body, value: { ...body.value, reviewSummary: next }, hint };
}
