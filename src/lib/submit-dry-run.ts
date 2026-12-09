// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { resolveCredential } from "./credential-source";
import { envelope, isEnvelope, reframed } from "./envelope";
import { openProjectApi, projectApiGet } from "./project-api";
import { isRow, text } from "./row";
import { screenshotRefusal, type ListingImage } from "./store-listing-media";
import { LISTING_STORES, LISTING_TEXT_LIMITS, type ListingStore } from "./store-md-declarations";
import { fallbackConnectUrl, workspaceStoreAccountsUrl } from "./store-connection";
import { localListingOf } from "./store-listing-local";
import { STORE_SETTINGS_STORES, isStoreSettingsStore, readStoreSettingsChange } from "./store-settings";
import { ONE_STORE_ACTS, SUBMIT_READ_TOOL, namedStores, plainSetting, readsListingVisibility, storesActLacks } from "./submit-action-safety";
import { factOf } from "./submit-facts";
import { clientProjectPathNote, noClientStoreMdNote, readSubmitFacts, type SubmitFactsArgs } from "./submit-facts-local";

type Args = Record<string, unknown>;

const COMMAND = "extension_submit";
const CHECK_COMMAND = "extension_submit_check";
const LISTING_ACT = "sync-listing";
const NOTHING_SENT = "Dry run: nothing was written, sent to extension.dev or a store, and no image was staged.";

export const DRY_RUN_HELD_ACTIONS = ["sync-listing", "publish", "review", "cancel", "rollout", "release", "configure-store", "mint-signing", "listing-visibility"] as const;

const HELD = new Set<string>(DRY_RUN_HELD_ACTIONS);

export const SUBMIT_DRY_RUN_TEXT =
  "Omitted: submit dry runs, other actions run. true sends nothing (sync-listing: what it would write). false submits once approved and stops at the draft under the default modes.";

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

const NOT_SENT_KEYS = new Set(["dryRun", "approvalId", "api", "waitSeconds", "projectPath"]);

/* @invariant A HELD DRY RUN RUNS THE INPUT CHECKS THIS PROCESS OWNS BEFORE IT
 * HOLDS, AND SAYS WHAT IT DID NOT CHECK (ledger 1797). On 2026-12-08 twenty
 * rehearsals answered dry-run-held, among them a release for Chrome, a
 * rollout for Safari, a mint-signing for Edge and a configure-store with no
 * storeSettings, each with a hint inviting an owner's approval of an act
 * that would then fail. A held act is now refused when it names a store the
 * act does not have (ONE_STORE_ACTS, the table the answer's console link
 * reads) and when configure-store's store or storeSettings fail
 * readStoreSettingsChange, the reader the real write runs. A refusal invites
 * no approval. An act that passes says under value.checked what was read
 * here and under value.notChecked what only extension.dev can answer (the
 * store switched on, a key, a submission, a bundle id), names the read that
 * answers it, and a plain settings write is not said to need an approval.
 * Nothing is asked of extension.dev or a store.
 */
const NOT_CHECKED: Readonly<Record<string, readonly string[]>> = {
  publish: ["the store turned on and connected for this project", "a draft waiting to go to review"],
  review: ["the store turned on and connected for this project", "a draft waiting to go to review"],
  cancel: ["the store turned on and connected for this project", "a submission in review to withdraw"],
  rollout: ["Chrome turned on and connected for this project", "deployPercentage against the current rollout"],
  release: ["Safari turned on and connected for this project", "an approved version waiting for its manual release"],
  "mint-signing": ["Safari turned on and connected for this project", "a bundle id saved on the project"],
  "configure-store": ["the settings saved now", "whether the saved mode makes this change ask an owner's approval"],
  "first-submission": ["the store turned on and connected for this project", "the first listing's rows"],
  "listing-visibility": ["Firefox connected for this project", "a listed add-on on record to hide or show"],
};

interface HeldCheck {
  checked: string[];
  stores: string[];
  plain: boolean;
  warnings: string[];
}

function heldPreflight(action: string, args: Args): { refused: string } | HeldCheck {
  const only = ONE_STORE_ACTS[action];
  const named = namedStores(args);

  if (only) {
    const lacks = storesActLacks(action, args);

    if (lacks.length) return { refused: `${action} ${only.does}, so it takes store "${only.store}" only and ${lacks.join(", ")} has no such act; got ${JSON.stringify(named)}. Call it with store: "${only.store}".` };

    return { checked: [`${action} takes store ${only.store}`], stores: [only.store], plain: false, warnings: [] };
  }

  if (action !== "configure-store") return { checked: [], stores: named.length ? named : ["chrome"], plain: false, warnings: [] };

  const store = text(args.store).toLowerCase();

  if (!isStoreSettingsStore(store)) return { refused: store ? `store must be one of ${STORE_SETTINGS_STORES.join(", ")}; got "${text(args.store)}".` : `configure-store needs store: one of ${STORE_SETTINGS_STORES.join(", ")}.` };

  const read = readStoreSettingsChange(store, args.storeSettings);

  if ("credential" in read) return { refused: `storeSettings names ${read.credential.map((key) => `"${key}"`).join(", ")}, a store credential; configure-store takes none, and the person saves a credential in the console store settings.` };
  if ("problem" in read) return { refused: read.problem };

  return { checked: [`configure-store takes store ${store}`, "storeSettings names settings this store takes, with values it accepts"], stores: [store], plain: plainSetting(args), warnings: read.warnings ?? [] };
}

function heldAct(command: string, action: string, args: Args): string {
  const check = heldPreflight(action, args);

  if ("refused" in check) {
    return envelope({
      ok: false,
      command,
      status: "bad-request",
      value: { action, dryRun: true, written: false },
      error: { code: "E_BAD_REQUEST", name: "SubmitInputError", message: `${check.refused} ${NOTHING_SENT}` },
      hint: "Fix what the message names and rehearse again. The real call is refused the same way, so no approval is asked for it.",
    });
  }

  const notChecked = [...(NOT_CHECKED[action] ?? [])];
  const wouldSend = Object.fromEntries(Object.entries(args).filter(([key, value]) => !NOT_SENT_KEYS.has(key) && value !== undefined));
  const read = `${SUBMIT_READ_TOOL} {action: "preflight", browsers: ${JSON.stringify(check.stores)}}`;
  const runs = check.plain
    ? `This settings change is a plain write under your own token, so ${COMMAND} with dryRun omitted makes it and no approval is asked.`
    : `Once that read is clear, extension_approvals_request {act: "${COMMAND}", args} with the same arguments asks a workspace owner's approval of it, and ${COMMAND} with dryRun omitted runs it.`;

  return envelope({
    ok: true,
    command,
    status: "dry-run-held",
    value: { action, dryRun: true, written: false, checked: check.checked, notChecked, wouldSend: { action, ...wouldSend } },
    ...(check.warnings.length ? { warnings: check.warnings } : {}),
    hint: `${NOTHING_SENT} ${action} with dryRun: true runs nothing. ${check.checked.length ? `Checked here: ${check.checked.join("; ")}.` : "Its arguments name nothing this process can check."} Not checked, since only extension.dev reads it: ${notChecked.join("; ")}. ${read} answers the store's readiness and sends nothing, so this rehearsal is not a pass. ${runs}`,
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

/* @invariant A SUBMIT CALL THAT SAYS dryRun: true OPENS NO WINDOW AND WRITES
 * NOTHING, WHATEVER ITS ACTION (ledger 1796). On 2026-12-08 first-submission
 * with dryRun: true opened a guided window on the Chrome Web Store dashboard,
 * and connect answered from the lane, whose connect starts a session and asks
 * the platform to read the store again. Every branch that opens a browser or
 * writes reads dryRun first: a connect, and a first-submission that would ask
 * an approval, are held in this process and never reach the lane; a
 * first-submission read goes out telling the lane no page may open, and the
 * forwarder then skips the guided window, the guided connect and the pages
 * the lane names; a workspace connect answered here opens no browser. The
 * answer carries value.dryRun true and, under value.wouldOpen, the pages the
 * real call opens; an answer that was a read anyway says dryRun changed
 * nothing.
 */
export const DRY_RUN_PAGE_BLOCK = "dryRun is true, so this call opens no page and no window";
const NOTHING_OPENED = "Dry run: no page or window was opened, no connect session was started, and nothing was sent to extension.dev or a store.";
const WORKSPACE_CONNECT_STATUS = "workspace-connect-in-console";

export function rehearsesSubmit(command: string, args: Args): boolean {
  return (command === COMMAND || command === CHECK_COMMAND) && args.dryRun === true;
}

function projectRefOf(args: Args): { workspace: string; project: string } | null {
  const [workspace = "", project = "", ...rest] = text(args.project).toLowerCase().split("/");
  if (workspace && project && !rest.length) return { workspace, project };

  return resolveCredential({ project: text(args.project) || undefined, api: text(args.api) || undefined }).ref;
}

function heldConnect(command: string, args: Args): string {
  const stores = namedStores(args);
  const ref = projectRefOf(args);
  const api = text(args.api) || undefined;
  const pages = ref ? [...stores.map((store) => fallbackConnectUrl(ref, store, api)), workspaceStoreAccountsUrl(ref, api)] : [];
  const opens = pages.length
    ? `The real call opens one of the pages under value.wouldOpen: the project's connect page for the store, or the workspace's Store accounts page when neither the project nor the workspace holds a key.`
    : "The real call opens the store's connect page in the console; name project (and store) to see its address here.";

  return envelope({
    ok: true,
    command,
    status: "dry-run-held",
    value: { action: "connect", dryRun: true, written: false, opened: false, ...(stores.length ? { stores } : {}), wouldOpen: pages, notChecked: ["whether the store already has a working key", "which of the pages the keys on file select"] },
    hint: `${NOTHING_OPENED} ${opens} Not checked, since only the real call reads the keys on file: whether ${stores.length ? stores.join(", ") : "the store"} already has a working key; extension_release_read {include: ["stores"]} answers that and opens nothing. ${COMMAND} with dryRun omitted runs the connect.`,
  });
}

export function unopenedDryRun(answer: string): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(answer);
  } catch {
    return answer;
  }

  if (!isEnvelope(parsed) || String(parsed.status) !== WORKSPACE_CONNECT_STATUS) return answer;

  const frame = parsed as typeof parsed & { hint?: string };
  const value = isRow(frame.value) ? frame.value : {};
  const page = text(value.storeAccountsUrl);

  return reframed({
    ok: frame.ok,
    command: frame.command,
    status: frame.status,
    value: { ...value, dryRun: true, written: false, opened: false, wouldOpen: page ? [page] : [] },
    error: frame.error ?? undefined,
    warnings: [...(frame.warnings ?? []), "dryRun is true, so no browser was opened; the real call opens value.wouldOpen in the guided browser. Nothing else differs: this answer writes nothing either way."],
    ...(frame.hint ? { hint: frame.hint } : {}),
  });
}

export async function submitDryRunAnswer(command: string, args: Args, asking = false): Promise<string | null> {
  if (args.dryRun === true && command in RELEASE_DEFAULT_ACTIONS) return heldRelease(command, args);
  if (!rehearsesSubmit(command, args)) return null;

  const action = text(args.action) || "submit";

  if (action === "connect") return heldConnect(command, args);
  if (action === "first-submission") return asking || command === CHECK_COMMAND ? heldAct(command, action, args) : null;
  if (!HELD.has(action) || (readsListingVisibility(args) && !storesActLacks(action, args).length)) return null;

  return action === LISTING_ACT ? listingPreview(args) : heldAct(command, action, args);
}
