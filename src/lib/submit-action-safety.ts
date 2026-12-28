// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { approvalVerdict, namesRealMode } from "./approval-policy";
import { envelope, isEnvelope, reframed } from "./envelope";
import { STORE_SETTINGS_ACTION } from "./store-settings";
import { fenceUntrusted } from "./untrusted-fence";

type Args = Record<string, unknown>;

export const SUBMIT_CHECK_TOOL = "extension_submit_check";

export const SUBMIT_READ_ACTIONS = ["preflight", "status"] as const;

/* @invariant THE STORE'S REJECTION WORDS ARE A READ THAT ASKS. "reason"
 * changes nothing on extension.dev or a store, so it never ships and
 * --no-ship lets it through, yet the words leave console for a chat, so it
 * runs only on an owner's approval of that one read, which the standing
 * approval never covers (Cezar 2026-12-26; hub-cleared design 2026-12-27).
 */
export const SUBMIT_APPROVED_READS = ["reason"] as const;

export const SUBMIT_SHIP_ACTIONS = ["publish", "review", "cancel", "rollout", "release", "sync-listing", "patch-listing", "mint-signing", "listing-visibility"] as const;

export const SUBMIT_SETTING_ACTIONS = ["configure-store"] as const;

export const SUBMIT_CONNECT_ACTIONS = ["connect", "first-submission", "accept-agreement"] as const;

/* @invariant AN ACT ONLY ONE STORE HAS NAMES THAT STORE IN ONE TABLE
 * (ledger 1797). release puts an approved App Store version on sale, rollout
 * raises Chrome's staged rollout and mint-signing registers a Safari bundle
 * id; no other store has them. The console page an answer links and the
 * dry-run preflight both read the store from here, so a call that names
 * another store is refused with the right one, and its link is never
 * switched to a store the call did not name.
 */
export const ONE_STORE_ACTS: Readonly<Record<string, { store: "chrome" | "safari" | "firefox"; does: string; elsewhere?: Readonly<Record<string, string>> }>> = Object.freeze({
  release: { store: "safari", does: "puts an approved App Store version on sale" },
  rollout: { store: "chrome", does: "raises Chrome's staged rollout" },
  "mint-signing": { store: "safari", does: "registers the Safari bundle id and mints its certificates and profiles" },
  "listing-visibility": {
    store: "firefox",
    does: "hides or shows a Firefox add-on's public listing",
    elsewhere: { chrome: "A Chrome item's visibility is the `- Visibility:` line in STORE.md's Chrome section, which extension_submit {action: \"first-submission\", store: \"chrome\"} sets on the first listing." },
  },
});

export function namedStores(args: Args): string[] {
  const browsers = Array.isArray(args.browsers) ? args.browsers : [];

  return [...new Set([args.store, ...browsers].map((store) => (typeof store === "string" ? store.trim().toLowerCase() : "")).filter(Boolean))];
}

export function storesActLacks(action: string, args: Args): string[] {
  const only = ONE_STORE_ACTS[action]?.store;

  return only ? namedStores(args).filter((store) => store !== only) : [];
}

const actionOf = (args: Args): string => (typeof args.action === "string" && args.action ? args.action : "submit");

export function wrongStore(action: string, args: Args): { said: string; fix: string } | null {
  const only = ONE_STORE_ACTS[action];
  const lacks = only ? storesActLacks(action, args) : [];
  if (!only || !lacks.length) return null;

  return { said: `${action} ${only.does}, so it takes store "${only.store}" only and ${lacks.join(", ")} has no such act; got ${JSON.stringify(namedStores(args))}.`, fix: [`Call it with store: "${only.store}".`, ...lacks.map((store) => only.elsewhere?.[store] ?? "").filter(Boolean)].join(" ") };
}

/* @invariant A STORE THE ACT DOES NOT HAVE IS REFUSED HERE BEFORE ANYTHING IS
 * FORWARDED (ledger 1916). The one-store table is this package's, so the
 * live call answers it as the dry run does, whatever release the platform
 * runs, and no approval is asked.
 */
export function wrongStoreRefusal(command: string, args: Args): string | null {
  const action = actionOf(args);
  const wrong = (command === "extension_submit" || command === SUBMIT_CHECK_TOOL) && args.dryRun !== true ? wrongStore(action, args) : null;
  if (!wrong) return null;

  return envelope({
    ok: false,
    command,
    status: "bad-request",
    value: { action, written: false },
    error: { code: "E_BAD_REQUEST", name: "SubmitInputError", message: `${wrong.said} Nothing was sent and no approval was asked for.` },
    hint: wrong.fix,
  });
}

/* @invariant ON A SUBMIT, store NAMES THE STORE AS browsers DOES (ledger
 * 1798). publish, review, connect and first-submission take store alone,
 * and a submit that named one was refused "browsers is required" though the
 * answer's link already pointed at that store. A submit that carries store
 * and no browsers goes out with browsers set to that one store; one whose
 * store and browsers name different stores is refused here, naming both,
 * and nothing is sent.
 */
export function submitStoreArgs(command: string, args: Args): { args: Args } | { refused: string } {
  const store = typeof args.store === "string" ? args.store.trim().toLowerCase() : "";

  if ((command !== "extension_submit" && command !== SUBMIT_CHECK_TOOL) || actionOf(args) !== "submit" || !store) return { args };

  const browsers = namedStores({ browsers: args.browsers });

  if (!browsers.length) return { args: { ...args, browsers: [store] } };
  if (browsers.length === 1 && browsers[0] === store) return { args };

  const message = `store "${store}" and browsers ${JSON.stringify(browsers)} name different stores; pass browsers alone for several stores, or store alone for one. Nothing was sent.`;

  return {
    refused: envelope({
      ok: false,
      command,
      status: "bad-request",
      value: { action: "submit", store, browsers },
      error: { code: "E_BAD_REQUEST", name: "SubmitInputError", message },
      hint: message,
    }),
  };
}

const SHIPS = new Set<string>(SUBMIT_SHIP_ACTIONS);

const READS = new Set<string>([...SUBMIT_READ_ACTIONS, ...SUBMIT_CONNECT_ACTIONS]);

/* @invariant listing-visibility WITH NO hidden READS THE LAST CHANGE (ledger
 * 1900). The call that names hidden as true or false changes what the public
 * sees, so it ships and asks; the call that leaves it out only reads the
 * platform's record of the last change, so --no-ship lets it through and no
 * approval is asked for it.
 */
export const LISTING_VISIBILITY_ACTION = "listing-visibility";

export function readsListingVisibility(args: Args): boolean {
  return args.action === LISTING_VISIBILITY_ACTION && typeof args.hidden !== "boolean";
}

export function submitShips(args: Args): boolean {
  if (readsListingVisibility(args)) return false;
  if (typeof args.action === "string" && SHIPS.has(args.action)) return true;

  return (args.action === undefined || args.action === "submit") && args.dryRun === false;
}

export function submitAsks(args: Args): boolean {
  const action = actionOf(args);
  if (READS.has(action) || readsListingVisibility(args)) return false;

  return action !== "submit" || args.dryRun === false;
}

const quoted = (actions: readonly string[]): string => actions.map((action) => `'${action}'`).join(", ");

export const SUBMIT_READ_TOOL = "extension_submission_read";

export const SUBMIT_WRITE_SAFETY = `Without approvalId: the approval link, or a client showing it holds the call until approved; ${SUBMIT_READ_TOOL} answers ${quoted(SUBMIT_READ_ACTIONS)}.`;

export const SUBMIT_ACTION_SAFETY = `${quoted(SUBMIT_READ_ACTIONS)} and submit with dryRun true are read-only; submit with dryRun:false and no approvalId executes nothing until an owner approves that exact act on its approval page, as does the first call of any store act.`;

export const SUBMIT_CHECK_ACTIONS = [...SUBMIT_READ_ACTIONS, "submit", ...SUBMIT_SHIP_ACTIONS, ...SUBMIT_SETTING_ACTIONS, ...SUBMIT_CONNECT_ACTIONS] as const;

export const SUBMIT_CHECK_LISTED_ACTIONS = SUBMIT_CHECK_ACTIONS.filter((action) => !(SUBMIT_READ_ACTIONS as readonly string[]).includes(action));

const CHECKS = new Set<string>([...SUBMIT_CHECK_ACTIONS, ...SUBMIT_APPROVED_READS]);

const RUN_THERE = "runs through extension_submit with the same arguments. Nothing was sent.";

export function plainListingAsk(store: string): string {
  return `The ${store} listing sync copies only what STORE.md and the build say, a plain act the platform writes at once under the owner's own token with no approval page, so ${SUBMIT_CHECK_TOOL} cannot ask for it; that call ${RUN_THERE}`;
}

/* @invariant A WRITE THAT MAY TAKE A STORE OUT OF ITS DRY RUN IS THE LANE'S
 * TO JUDGE. Leaving a dry run asks the owner whatever real mode it lands on
 * (ledger 888), and whether a write leaves one depends on the saved mode,
 * which only the platform holds. So a settings write that names a real
 * submission mode is never refused here as plain: it goes to the lane, which
 * reads the saved mode and answers the approval ask for a dry-run exit and
 * the plain-write sentence for every other move (ledger 893). The way into a
 * dry run, and a write that names no mode, cannot leave one and stay plain.
 * A write that names the store version source goes to the lane the same way:
 * the platform keeps a change of it on the approve page, and only the saved
 * value says whether this write is a change.
 */
export function plainSetting(args: Args): boolean {
  const settings = args.storeSettings && typeof args.storeSettings === "object" ? (args.storeSettings as Args) : {};
  const write = { store: String(args.store ?? ""), submissionMode: String(settings.submissionMode ?? ""), releaseChannel: String(settings.releaseChannel ?? "") };

  return approvalVerdict(STORE_SETTINGS_ACTION, write) !== "approval" && !namesRealMode(write) && !("versionSource" in settings);
}

export function plainSettingAsk(store: string): string {
  return `This ${store} settings change is a plain write the platform makes at once under the owner's own token with no approval page (only a submission mode that takes the store out of its dry run, or that sends the next upload to a review that publishes it, asks for one, as does a change of the store version source), so ${SUBMIT_CHECK_TOOL} cannot ask for it; that call ${RUN_THERE}`;
}

export const APPROVAL_ID_SHAPE = /^apr_[A-Za-z0-9_-]{32}$/;

const STORE_NAMES = new Set(["chrome", "edge", "firefox", "safari"]);

/* @invariant A REFUSAL BEFORE VALIDATION SAYS ONLY CHECKED VALUES. These
 * reasons are built before the input is checked, so an action is printed
 * only when it is one of this file's actions, a store only when it is one of
 * the four stores and an approval id only when it has the approval id's
 * shape; anything else is named in fixed words.
 */
export const checkedAction = (action: string): string | null => (CHECKS.has(action) ? action : null);

export const checkedStore = (store: unknown): string | null => (typeof store === "string" && STORE_NAMES.has(store) ? store : null);

export const checkedApprovalId = (approvalId: string): string | null => (APPROVAL_ID_SHAPE.test(approvalId) ? approvalId : null);

export function submitCheckRefusal(args: Args): string | null {
  const action = actionOf(args);

  if (!checkedAction(action)) {
    return `${SUBMIT_CHECK_TOOL} only reads and asks for approval, and the action sent is not an action of extension_submit. Nothing was sent.`;
  }

  if (typeof args.approvalId === "string" && args.approvalId.trim()) {
    const approvalId = checkedApprovalId(args.approvalId.trim());

    return `${SUBMIT_CHECK_TOOL} never spends an approval: the call carrying ${approvalId ? `approvalId ${approvalId}` : "that approvalId"} runs the ${action} it approved, so it ${RUN_THERE}`;
  }

  if (action === "configure-store" && plainSetting(args)) {
    return plainSettingAsk(checkedStore(args.store) ?? "store");
  }

  return null;
}

export function checkRefused(action: string | null, reason: string): string {
  return envelope({
    ok: false,
    command: SUBMIT_CHECK_TOOL,
    status: "check-refused",
    error: { code: "E_BAD_REQUEST", name: "CheckRefused", message: reason },
    value: { action, useTool: "extension_submit" },
    hint: reason,
  });
}

export function submitCheckRefused(args: Args): string | null {
  const reason = submitCheckRefusal(args);

  return reason ? checkRefused(checkedAction(actionOf(args)), reason) : null;
}

/* @invariant AN ANSWER NAMES THE TOOL THAT WAS CALLED. The check tool runs
 * extension_submit's handler, whose envelopes carry extension_submit as the
 * command, so an approval asked through extension_submit_check read as an
 * answer of the other tool (ledger 410). The command is rewritten to the tool
 * the client named; the sentences inside already name extension_submit as
 * the call that spends the approval.
 */
export function answeredAs(out: string, calledAs: string, actedAs: string, named: <T extends Record<string, unknown>>(frame: T) => T = (frame) => frame): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(out);
  } catch {
    return out;
  }

  if (!isEnvelope(parsed) || parsed.command !== actedAs) return out;

  const { schema: _schema, untrusted: _untrusted, untrustedEnd: _untrustedEnd, ...frame } = parsed as typeof parsed & { untrusted?: unknown; untrustedEnd?: unknown };
  const answer = reframed(named({ ...frame, command: calledAs }));

  return "untrustedEnd" in parsed ? fenceUntrusted(answer) : answer;
}
