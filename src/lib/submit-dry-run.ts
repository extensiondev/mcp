// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { envelope } from "./envelope";
import { openProjectApi, projectApiGet } from "./project-api";
import { isRow, text } from "./row";
import { screenshotRefusal, type ListingImage } from "./store-listing-media";
import { LISTING_STORES, LISTING_TEXT_LIMITS, type ListingStore } from "./store-md-declarations";
import { localListingOf } from "./store-listing-local";
import { factOf } from "./submit-facts";
import { clientProjectPathNote, noClientStoreMdNote, readSubmitFacts, type SubmitFactsArgs } from "./submit-facts-local";

type Args = Record<string, unknown>;

const COMMAND = "extension_submit";
const LISTING_ACT = "sync-listing";
const NOTHING_SENT = "Dry run: nothing was written, sent to extension.dev or a store, and no image was staged.";

export const DRY_RUN_HELD_ACTIONS = ["sync-listing", "publish", "review", "cancel", "rollout", "release", "configure-store", "mint-signing"] as const;

const HELD = new Set<string>(DRY_RUN_HELD_ACTIONS);

export const SUBMIT_DRY_RUN_TEXT =
  "Omitted: submit dry runs, other actions run. true sends nothing (sync-listing answers what it would write). false submits once approved and stops at the draft under the default modes.";

function imageRow(image: ListingImage): Args {
  return { name: image.source, width: image.width, height: image.height, bytes: image.size };
}

function storesOf(args: Args): string[] {
  const named = Array.isArray(args.browsers) && args.browsers.length ? args.browsers : [text(args.store) || "chrome"];

  return [...new Set(named.map((entry) => text(entry).toLowerCase()))];
}

function refused(message: string): string {
  return envelope({
    ok: false,
    command: COMMAND,
    status: "bad-request",
    value: { action: LISTING_ACT, dryRun: true, written: false },
    error: { code: "E_BAD_REQUEST", name: "ListingInputError", message: `${message} ${NOTHING_SENT}` },
    hint: "Fix what the message names, then call sync-listing with dryRun: true again to see the listing it would write.",
  });
}

export interface ListingApproval {
  asks: boolean | null;
  why: string;
  approver?: string;
}

const OWNER = "a workspace owner";

function derivedSubtitle(listing: Args): string {
  if (text(listing.subtitle)) return "";

  const summary = text(listing.shortDescription);

  return summary && summary.length <= LISTING_TEXT_LIMITS.subtitle ? summary : "";
}

export function listingApproval(store: string, listing: Args, stored: Args | { unread: string } | null): ListingApproval {
  const plain = "every value is STORE.md's own text, which syncs under your token with no approval";

  if (store !== "safari") return { asks: false, why: plain };
  if (text(listing.subtitle)) return { asks: false, why: `${plain}; the App Store subtitle is STORE.md's own \`- Subtitle:\` line` };

  const after = text(listing.shortDescription) ? derivedSubtitle(listing) : "";
  if (!after) return { asks: false, why: `${plain}; the Summary is not copied to the App Store subtitle, since it is missing or over ${LISTING_TEXT_LIMITS.subtitle} characters` };

  const derived = `the App Store subtitle would be copied from the Summary ("${after}"), a value no STORE.md line wrote as a subtitle; a \`- Subtitle:\` line under the Safari section keeps the sync plain`;

  if (!stored || "unread" in stored) return { asks: null, why: `${derived}; this holds unless the stored Safari listing already has a subtitle or this same one, and it could not be read here${stored ? ` (${stored.unread})` : ""}`, approver: OWNER };

  const before = derivedSubtitle(stored);
  const merged = derivedSubtitle({ ...stored, ...listing });

  if (!merged || merged === before) return { asks: false, why: `${plain}; the stored Safari listing already holds ${text(stored.subtitle) ? "a subtitle of its own" : "this subtitle"}` };

  return { asks: true, why: derived, approver: OWNER };
}

async function storedSafariListing(args: Args): Promise<Args | { unread: string }> {
  const opened = await openProjectApi({ command: COMMAND, ...(text(args.project) ? { project: text(args.project) } : {}), ...(text(args.api) ? { api: text(args.api) } : {}) });
  if (!opened.ok) return { unread: opened.message };

  const read = await projectApiGet<Args>(opened.api, "stores/safari/listing");
  if (!read.ok) return { unread: read.message };

  return isRow(read.json?.listing) ? read.json.listing : {};
}

function approvalSentence(approvals: Record<string, ListingApproval>): string {
  const rows = Object.entries(approvals);
  const asking = rows.filter(([, row]) => row.asks !== false);

  if (!asking.length) return "The real call asks no approval: every value is STORE.md's own text.";

  return asking
    .map(([store, row]) => `The real call asks ${row.approver} to approve the ${store} listing: ${row.why}.`)
    .join(" ");
}

async function listingPreview(args: Args): Promise<string> {
  const asked = storesOf(args);
  const unknown = asked.filter((store) => !(LISTING_STORES as readonly string[]).includes(store));

  if (unknown.length) return refused(`${unknown.join(", ")} is not a store; use ${LISTING_STORES.join(", ")}.`);

  const facts = readSubmitFacts(args as SubmitFactsArgs).project;

  if (!facts.projectPath || !facts.exists || !facts.shots) return refused(`sync-listing needs projectPath, the extension project root that holds STORE.md and the built dist; a local server reads the client's directory in its place when that directory holds STORE.md.${text(args.projectPath) ? "" : noClientStoreMdNote(args)}`);

  const given = args.screenshots !== undefined ? facts.shots.given : null;

  if (given && "problem" in given) return refused(`${given.problem}.`);

  const stores: Args = {};
  const approvals: Record<string, ListingApproval> = {};

  for (const store of asked as ListingStore[]) {
    const folder = factOf(facts.shots.folders, store)?.read ?? null;
    const read = given ?? folder;

    if (read && "problem" in read) return refused(`${read.problem}.`);

    const screenshots = read?.screenshots ?? [];
    const shotProblem = screenshotRefusal(store, screenshots);
    const local = localListingOf(facts, store, screenshots);

    if ("problem" in local) return refused(local.problem);

    const listing = local.patch.listing as Args;
    const needsStored = store === "safari" && !text(listing.subtitle) && Boolean(derivedSubtitle(listing));

    approvals[store] = listingApproval(store, listing, needsStored ? await storedSafariListing(args) : null);

    stores[store] = {
      listing: local.patch.listing,
      ownerApproval: approvals[store],
      icon: local.patch.icons?.[0] ? { ...imageRow(local.patch.icons[0]), ...(local.icon ? { from: local.icon.from, file: local.icon.file } : {}) } : null,
      ...(local.iconMissing ? { iconMissing: local.iconMissing } : {}),
      screenshots: screenshots.map(imageRow),
      ...(local.overLimit.length ? { overLimit: local.overLimit } : {}),
      ...(shotProblem ? { screenshotsRefused: shotProblem.message } : {}),
      ...(Object.keys(local.unread).length ? { unread: Object.keys(local.unread) } : {}),
    };
  }

  const said = Object.entries(stores).map(([store, row]) => {
    const view = row as { listing: Args; icon: unknown; screenshots: unknown[] };
    const fields = [...Object.keys(view.listing), ...(view.icon ? ["icon"] : []), ...(view.screenshots.length ? [`${view.screenshots.length} screenshots`] : [])];

    return `${store}: ${fields.length ? fields.join(", ") : "nothing"}`;
  });
  const from = clientProjectPathNote(args);
  const build = text(args.useBuild) ? ` The write would also take the icon of build ${text(args.useBuild)}, which only extension.dev reads.` : "";

  return envelope({
    ok: true,
    command: COMMAND,
    status: "sync-listing-preview",
    value: { action: LISTING_ACT, dryRun: true, written: false, stores },
    hint: `${from ? `${from} ` : ""}${NOTHING_SENT} sync-listing would write, read from STORE.md and the local images: ${said.join("; ")}.${build} ${approvalSentence(approvals)} The platform may still refuse a value. To write it, call extension_submit with the same arguments and dryRun omitted.`,
  });
}

function heldAct(action: string): string {
  return envelope({
    ok: true,
    command: COMMAND,
    status: "dry-run-held",
    value: { action, dryRun: true, written: false },
    hint: `${NOTHING_SENT} ${action} with dryRun: true runs nothing. extension_approvals_request {act: "extension_submit", args} with the same arguments asks a workspace owner's approval of it, and extension_submit with dryRun omitted runs it.`,
  });
}

/* @invariant A RELEASE DRY RUN SENDS NOTHING AND SAYS WHAT WOULD BE SENT
 * (ledger 1779). extension_release_promote and extension_publish took no
 * dryRun, so a release check could not rehearse cut, promote, notes,
 * rollback or a publish without doing them. With dryRun true this process
 * answers dry-run-held, the shape a held submit act answers, with the
 * arguments the real call would send, and asks nothing of extension.dev.
 * sync-captures reads its files on this machine and answers them instead.
 */
const RELEASE_DEFAULT_ACTIONS: Readonly<Record<string, string>> = { extension_release_promote: "promote", extension_publish: "publish" };
const LOCAL_RELEASE_ACTIONS = new Set(["sync-captures"]);
const NOT_SENT_KEYS = new Set(["dryRun", "approvalId", "api", "waitSeconds", "projectPath"]);
const NOTHING_RELEASED = "Dry run: nothing was written or sent to extension.dev, and no approval was asked.";

export function heldRelease(command: string, args: Args): string | null {
  const fallback = RELEASE_DEFAULT_ACTIONS[command];
  const action = text(args.action) || fallback;
  if (!fallback || !action || LOCAL_RELEASE_ACTIONS.has(action)) return null;

  const wouldSend = Object.fromEntries(Object.entries(args).filter(([key, value]) => !NOT_SENT_KEYS.has(key) && value !== undefined));
  const approval = command === "extension_release_promote" ? ` extension_approvals_request {act: "${command}", args} with the same arguments asks a workspace owner's approval of it, and` : "";

  return envelope({
    ok: true,
    command,
    status: "dry-run-held",
    value: { action, dryRun: true, written: false, wouldSend: { action, ...wouldSend } },
    hint: `${NOTHING_RELEASED} value.wouldSend is what ${action} would send; extension.dev settles what it leaves out (the build's version, the channel's current build) only on the real call, and extension_release_read answers the channels as they are now.${approval} ${command} with dryRun omitted runs it.`,
  });
}

export function withoutHeldDryRun(command: string, args: Args): Args {
  const fallback = RELEASE_DEFAULT_ACTIONS[command];
  if (!fallback || !("dryRun" in args) || LOCAL_RELEASE_ACTIONS.has(text(args.action) || fallback)) return args;

  const { dryRun: _dropped, ...sent } = args;

  return sent;
}

export async function submitDryRunAnswer(command: string, args: Args): Promise<string | null> {
  if (args.dryRun === true && command in RELEASE_DEFAULT_ACTIONS) return heldRelease(command, args);
  if (command !== COMMAND || args.dryRun !== true) return null;

  const action = text(args.action) || "submit";
  if (!HELD.has(action)) return null;

  return action === LISTING_ACT ? listingPreview(args) : heldAct(action);
}
