// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { clientProjectDir } from "./client-roots";
import { envelope } from "./envelope";
import { namedStores } from "./submit-action-safety";
import { STORE_MD_FILENAME } from "./store-md";
import { listingStoreOf } from "./store-md-declarations";
import { fieldAnswer } from "./store-md-first-listing";
import { text } from "./row";

type Args = Record<string, unknown>;

export const FIELD_READ_STATUS = "store-field";

export function asksOneField(command: string, args: Args): boolean {
  return command === "extension_submit" && text(args.field) !== "";
}

function refused(command: string, message: string, hint: string): string {
  return envelope({ ok: false, command, status: "invalid-arguments", error: { code: "E_INPUT_VALIDATION", message }, hint });
}

/* @invariant A ONE-FIELD READ ON THIS MACHINE READS THE FOLDER'S STORE.md.
 * field rides only with action preflight and exactly one store; the answer
 * is that store's one field from the project folder's STORE.md (projectPath,
 * or the folder the client opened), never the whole list. With no STORE.md
 * here the call goes on to the platform, which reads the project's stored
 * copy the same way. Nothing is sent or written.
 */
export function oneFieldAnswer(command: string, args: Args, readFile: (file: string) => string | null = readStoreMd): string | null {
  if (text(args.action) !== "preflight") return refused(command, "field is read only with action preflight.", 'Call extension_submission_read {action: "preflight", browsers: [<one store>], field: <id>}.');

  const browsers = namedStores({ browsers: args.browsers });
  const store = browsers.length === 1 ? listingStoreOf(browsers[0]!) : null;
  if (!store) return refused(command, "field reads one store at a time.", 'Name exactly one store, as browsers: ["chrome"].');

  const dir = text(args.projectPath) || clientProjectDir() || "";
  const content = dir ? readFile(path.join(path.resolve(dir), STORE_MD_FILENAME)) : null;
  if (content === null) return null;

  const answer = fieldAnswer(content, store, text(args.field));
  if (!answer.ok) return refused(command, `${store} has no field with that id.`, `Its fields: ${answer.valid.join(", ")}.`);

  const { ok: _ok, ...row } = answer;
  const next = row.next ? ` The next field is ${row.next}.` : " That was the last field.";
  const say = row.value === null ? `STORE.md has no ${row.label} for ${store} yet; draft the ${row.line} line with the person and write it only on their yes.` : `Give the person this ${row.label} to paste.`;

  return envelope({ ok: true, command, status: FIELD_READ_STATUS, value: { store, ...row }, hint: `${say}${next}` });
}

function readStoreMd(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
