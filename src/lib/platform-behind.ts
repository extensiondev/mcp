// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { composedRefusal } from "./composed-refusal";
import { isRow, text } from "./row";

type Args = Record<string, unknown>;

const SUBMIT_TOOLS = new Set(["extension_submit", "extension_submit_check"]);

function behindIssue(issue: unknown, sent: Args, properties: Args): string | null {
  if (!isRow(issue)) return null;

  const path = text(issue.path);
  const message = text(issue.message);
  const prop = properties[path];
  if (!isRow(prop) || sent[path] === undefined) return null;
  if (/^unknown\b/i.test(message)) return `input ${path}`;

  const known = Array.isArray(prop.enum) && prop.enum.includes(sent[path]);

  return known && /^must be one of\b/i.test(message) ? `${path} "${text(sent[path])}"` : null;
}

/* @invariant A PLATFORM ONE RELEASE BEHIND IS SAID AS ONE, NEVER AS A WRONG
 * INPUT (ledger 1916). This server's schema passed the call before it was
 * forwarded, so a lane refusal that names an action value or an input this
 * schema knows, as unknown or outside its enum, means extension.dev's
 * release does not carry it yet. On 2026-12-09 listing-visibility answered
 * the lane's enum, which lacked the act, and "hidden: unknown". The refusal
 * is restated: the act does not run on the platform yet, no enum, nothing
 * to retry now. Any other lane refusal is relayed as the lane said it.
 * The lane does not say its release, so the sentence names only this
 * server's full version with its commit and never calls the platform's
 * release older: both read 12.2.0 on 2026-12-09 (ledger 1922).
 */
export function platformBehindAnswer(command: string, sent: Args, body: unknown, inputSchema: unknown, version: string): string | null {
  if (!isRow(body) || body.ok !== false || !isRow(body.error) || text(body.error.code) !== "E_INPUT_VALIDATION") return null;

  const issues = isRow(body.value) && Array.isArray(body.value.issues) ? body.value.issues : [];
  const properties = isRow(inputSchema) && isRow(inputSchema.properties) ? inputSchema.properties : {};
  const behind = [...new Set(issues.map((issue) => behindIssue(issue, sent, properties)).filter((said): said is string => said !== null))];
  if (!behind.length) return null;

  const action = text(sent.action);

  return composedRefusal({
    ok: false,
    command,
    status: "not-on-platform",
    value: { ...(action ? { action } : {}), hosted: true, notOnPlatform: behind, serverVersion: version },
    error: {
      code: "E_PLATFORM",
      name: SUBMIT_TOOLS.has(command) ? "StoreActNotOnPlatform" : "NotOnPlatform",
      message: `${command} ${behind.join(" and ")} does not run on the extension.dev platform yet: this server (${version}) carries it ahead of the platform's release, so nothing ran and no approval was asked for.`,
      retry: "no",
    },
    hint: `Nothing to retry now: ${command} with these arguments runs once extension.dev ships a release that carries it.`,
  });
}
