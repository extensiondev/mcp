// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { autoOpenBlock, openUrl } from "./approval-open";
import { envelope } from "./envelope";
import { FIREFOX_AGREEMENT_CHECK, FIREFOX_AGREEMENT_URL } from "./firefox-enterprise";
import { text } from "./row";
import { nextStep } from "./store-connection";

type Args = Record<string, unknown>;

export const ACCEPT_AGREEMENT_ACTION = "accept-agreement";

export const ACCEPT_AGREEMENT_STATUS = "firefox-agreement-page";

const ALLOWED_KEYS = new Set(["action", "store"]);

const KNOWN_STORES = new Set(["chrome", "edge", "firefox", "safari"]);

const REOPEN_AFTER_MS = 60_000;

let lastOpenedAt: number | null = null;

export function forgetAgreementOpen(): void {
  lastOpenedAt = null;
}

const WHAT = "Mozilla's updated Firefox Add-on Distribution Agreement takes one acceptance, from your own Firefox Add-ons account, on Mozilla's site, and nothing else is done there";

const READ_AGAIN = 'extension_submission_read {action: "preflight", browsers: ["firefox"]}';

export const AGREEMENT_ROW_HOW = `extension_submit {action: "${ACCEPT_AGREEMENT_ACTION}", store: "firefox"} opens Mozilla's agreement page in your own browser; you sign in and accept it there, once, then I read the preflight again.`;

export function isAcceptAgreement(command: string, args: Args): boolean {
  return command === "extension_submit" && text(args.action) === ACCEPT_AGREEMENT_ACTION;
}

export function isFailedAgreementRow(row: Args): boolean {
  return text(row.id) === FIREFOX_AGREEMENT_CHECK && text(row.status) === "fail";
}

/* @invariant THE AGREEMENT PAGE IS THE PERSON'S OWN, IN THEIR OWN BROWSER.
 * Mozilla takes its updated Distribution Agreement only on its own site and
 * only from the account holder, so this action opens one fixed address
 * (FIREFOX_AGREEMENT_URL: https, addons.mozilla.org, a fixed path; nothing
 * from the call, a preflight row or a server answer is joined into it) with
 * the operating system's own opener, in the person's default browser and
 * profile, where their Mozilla session already lives and stays. It is not
 * the guided window: no extension is loaded, no script is injected, no panel
 * attaches, and nothing on the page is read, so no tool of either lane can
 * click, type or navigate there, and the accept is the person's own click by
 * construction. Nothing reaches extension.dev, so no approval is asked. The
 * answer says the page opened and what the person does, never that it was
 * accepted: only the next preflight read knows. The person signs in on that
 * page; nothing asks for a password or a code in chat. The action takes store
 * "firefox" and nothing else; any other argument is refused, never ignored,
 * and the refusal quotes no call text but one of the four store names. A
 * model in a loop opens it at most once a minute per process, and a call
 * made inside another tool's local step opens nothing.
 */
interface OpenContext {
  env: NodeJS.ProcessEnv | Record<string, string | undefined>;
  platform: NodeJS.Platform;
  mayOpen: boolean;
  now?: number;
}

export function acceptAgreementAnswer(command: string, args: Args, context: OpenContext): string {
  const { env, platform, mayOpen, now = Date.now() } = context;
  const extra = Object.keys(args).some((key) => !ALLOWED_KEYS.has(key));
  const store = text(args.store).toLowerCase();

  if (store !== "firefox" || extra) {
    const named = KNOWN_STORES.has(store) ? `, not "${store}"` : "";
    const why = store !== "firefox" ? `${ACCEPT_AGREEMENT_ACTION} is for store "firefox" only${named}` : `${ACCEPT_AGREEMENT_ACTION} takes action and store only`;

    return envelope({ ok: false, command, status: "invalid-arguments", error: { code: "E_INPUT_VALIDATION", message: `${why}.` }, hint: `Call extension_submit {action: "${ACCEPT_AGREEMENT_ACTION}", store: "firefox"}.` });
  }

  const recent = lastOpenedAt !== null && now - lastOpenedAt < REOPEN_AFTER_MS;
  const blocked = !mayOpen ? "this call runs inside another tool's local step" : recent ? "it is already open, opened less than a minute ago" : autoOpenBlock({ noShip: false }, env, platform);
  const opened = !blocked && openUrl(FIREFOX_AGREEMENT_URL);
  if (opened) lastOpenedAt = now;

  const say = opened
    ? `Mozilla's agreement page is open in your browser. Sign in to Firefox Add-ons there if it asks, and accept the updated agreement yourself. ${WHAT}. Tell me once you have, and I'll read the store again.`
    : recent
      ? `Mozilla's agreement page is already open in your browser. ${WHAT}. Accept it there with your own click, then tell me, and I'll read the store again.`
      : `${WHAT}. Accept it there with your own click, then tell me, and I'll read the store again.`;

  return envelope({
    ok: true,
    command,
    status: ACCEPT_AGREEMENT_STATUS,
    value: { store: "firefox", opened, sayToPerson: say, nextStep: nextStep("preflight", `Once the person says it is done, call ${READ_AGAIN}; it alone says whether Mozilla records the acceptance.`) },
    hint: `${opened ? "" : `No page was opened (${blocked || "the system opener did not start"}). `}Tell the person value.sayToPerson. This answer does not know whether they accepted; only ${READ_AGAIN} does.`,
  });
}
