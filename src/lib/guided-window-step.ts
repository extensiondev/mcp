// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CHROME_PRIVATE_LABEL, declaredPrivate } from "./chrome-listing-plan";
import { isEnvelope, reframed } from "./envelope";
import { AGREEMENT_ROW_HOW, isFailedAgreementRow } from "./firefox-agreement-open";
import { dropTrailing } from "./linear-text";
import { isRow, text } from "./row";
import { nextStep, type NextStep } from "./store-connection";
import { folderDriftWhy, folderNeedsReseed } from "./upload-folder";

type Row = Record<string, unknown>;

export type WindowStore = "chrome" | "edge";

export const WINDOW_BUILD_FIRST_STATUS = "first-submission-build-first";

const ITEM_ROWS: Record<string, WindowStore> = { "chrome.item": "chrome", "edge.product": "edge", "edge.first_submission": "edge" };

const WINDOW_WORDS: Record<WindowStore, { name: string; does: string; yours: string[]; after: string }> = {
  chrome: {
    name: "Chrome Web Store",
    does: "creates the item, uploads the platform's verified package of the newest build, fills Store listing and Privacy from the project's listing, sets Distribution to Unlisted, saves each tab as a draft and records the new item on the project",
    yours: ["sign in with the Google account that will hold the item", "pay Google's one-time developer fee if that account never has", "press the panel's one button", "tick the certifications on the Privacy tab, which only the owner can make"],
    after: "Sending it to review is one owner approval afterwards; nothing goes to review before it.",
  },
  edge: {
    name: "Edge Add-ons",
    does: "creates the product, uploads the platform's verified package of the newest build, sets Availability to Hidden, fills Properties, Privacy and Store listings with their images and records the new Product ID on the project",
    yours: ["sign in to Partner Center", "press the panel's one button", "approve the Publish press on extension.dev when the panel names its approval page"],
    after: "",
  },
};

const LIVE_ITEM_WORDS = {
  does: "fills Store listing and Privacy of the item Chrome already serves from the project's listing, leaves Distribution as it is served and saves each tab as a draft",
  yours: ["sign in with the Google account that holds the item", "press the panel's one button", "tick the certifications on the Privacy tab, which only the owner can make"],
};

export interface WindowStepOptions {
  project?: string;
  first?: string;
  live?: boolean;
  replace?: boolean;
  visibility?: unknown;
}

function listed(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : (items[0] ?? "");
}

export function isWindowStore(store: unknown): store is WindowStore {
  return store === "chrome" || store === "edge";
}

export function guidedWindowCall(store: WindowStore, project?: string, replace = false): string {
  return `extension_submit {action: "first-submission", store: "${store}"${text(project) ? `, project: "${text(project)}"` : ""}${replace ? ", replace: true" : ""}}`;
}

export function storeOnCall(store: WindowStore): string {
  return `extension_submit {action: "configure-store", store: "${store}", storeSettings: {enabled: true}}`;
}

/* @invariant A STORE FIRST SUBMISSION HAS ONE PATH: THE GUIDED WINDOW (MCP
 * ledger 1553). On 2026-12-05 the Chrome first submission ended in four
 * dashboard hand steps (create the item, set Unlisted, fill Store listing and
 * Privacy, paste the item address) while this MCP ships the guided window
 * that does every one of them. Every answer that would hand the person those
 * steps names the window call first, says in one list what stays the
 * person's inside it, and puts what must come before it (the store switch,
 * a build of the current source) in the same sentence, in order.
 */
export function guidedWindowSay(store: WindowStore, opts: WindowStepOptions = {}): string {
  const declared = store === "chrome" && !opts.live && declaredPrivate(opts.visibility);
  const base = WINDOW_WORDS[store];
  const words = { ...base, ...(declared ? { does: base.does.replace("sets Distribution to Unlisted", `sets Distribution to ${CHROME_PRIVATE_LABEL} as STORE.md declares`) } : {}), ...(opts.live && store === "chrome" ? LIVE_ITEM_WORDS : {}) };
  const call = guidedWindowCall(store, opts.project, opts.replace);
  const opens = `${call} opens the guided ${words.name} window, which ${words.does}, so nothing is copied or pasted by hand`;
  const lead = opts.first ? `${opts.first}, then ${opens}.` : `Next I open the guided window: ${opens}.`;

  return [lead, `What stays yours inside it: ${listed(words.yours)}.`, words.after].filter(Boolean).join(" ");
}

export function guidedWindowStep(store: WindowStore, opts: WindowStepOptions = {}): NextStep {
  return nextStep("dashboard", guidedWindowSay(store, opts));
}

export function windowRowHow(store: WindowStore, project?: string): string {
  return `${guidedWindowCall(store, project)} opens the guided ${WINDOW_WORDS[store].name} window, which ${WINDOW_WORDS[store].does}.`;
}

export function storeOffClause(store: WindowStore): string {
  return `${WINDOW_WORDS[store].name} is off for this project, so first ${storeOnCall(store)} turns it on (a plain setting under your own token)`;
}

/* @invariant THE WINDOW NEVER UPLOADS A BUILD OLDER THAN THE SOURCE (MCP
 * ledgers 1549 and 1553). The preflight's stores.<store>.packageBuild says
 * when the newest platform build is not the project's HEAD; a docs-only HEAD
 * or a HEAD whose build already completed is not stale. A stale one makes
 * building the current source the first clause of the window step. An
 * uploaded project has no HEAD on the platform (MCP ledger 1600), so only a
 * last upload whose own build has not completed holds the window back.
 */
export function staleBuildClause(packageBuild: unknown): string {
  if (!isRow(packageBuild)) return "";

  const say = text(packageBuild.say);
  if (text(packageBuild.source) === "upload" && isRow(packageBuild.folder) && folderNeedsReseed(packageBuild.folder)) return `First re-seed this folder with extension_project_create and this projectPath, since ${folderDriftWhy(packageBuild.folder)}; once that build completes`;
  if (!say || /changes docs only|has completed build/.test(say)) return "";

  const why = dropTrailing(say.replace(/^[a-z]+:\s*/, ""), ".", { whitespace: true });
  if (text(packageBuild.source) === "upload") return `First get a completed build of the last upload, since ${why}; once that build completes`;

  return `First build the current source, since ${why}; once that build completes`;
}

function stringsWithout(value: string, olds: string[]): string {
  return olds.reduce((said, old) => (old && said.includes(old) ? said.split(old).join(" ") : said), value).replace(/\s{2,}/g, " ").trim();
}

function rewriteRows(value: unknown, project: string, found: Map<string, WindowStore>, agreement: { seen: boolean }): unknown {
  if (Array.isArray(value)) return value.map((entry) => rewriteRows(entry, project, found, agreement));
  if (!isRow(value)) return value;

  const id = text(value.id);
  const store = ITEM_ROWS[id];
  const out: Row = {};

  for (const [key, entry] of Object.entries(value)) out[key] = rewriteRows(entry, project, found, agreement);

  if (isFailedAgreementRow(value)) {
    agreement.seen = true;
    out.how = AGREEMENT_ROW_HOW;
  }

  if (store && text(value.status) !== "have" && typeof value.how === "string") {
    if (value.how.trim()) found.set(value.how.trim(), store);

    out.how = windowRowHow(store, project);
  }

  return out;
}

function pointedRows(value: unknown, full: string, pointer: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => pointedRows(entry, full, pointer));
  if (!isRow(value)) return value;

  const out = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, pointedRows(entry, full, pointer)]));

  return out.how === full ? { ...out, how: pointer } : out;
}

const HANDED_STATUSES: Record<string, WindowStore> = { "store-item-not-linked": "chrome", "first-submission-in-partner-center": "edge" };

function handedStoreOf(status: string, value: Row): { store: WindowStore; whole: boolean } | null {
  const step = isRow(value.nextStep) ? value.nextStep : null;
  const byStatus = HANDED_STATUSES[status];

  if (byStatus) return { store: byStatus, whole: true };
  if (text(step?.kind) === "link-item") return { store: "chrome", whole: false };

  return null;
}

/* @invariant WHAT THE ANSWER SAYS ABOUT A FIRST SUBMISSION IS THE WINDOW,
 * WHOEVER COMPOSED IT. The hosted lane composes the preflight, the submit
 * refusals and the requirement rows for every client, including ones with no
 * guided window, so this MCP, which has the window, rewrites them as they
 * arrive: an answer whose next step is creating and linking the item by hand
 * gets the window as nextStep and as the lead of sayToPerson, and a missing
 * item row reads the window call as its how. A stale build leads the step.
 */
export function withGuidedWindow(body: Row, args: Row): Row {
  if (!isRow(body.value)) return body;

  const value = body.value;
  const project = text(value.project) || text(args.project);
  const found = new Map<string, WindowStore>();
  const agreement = { seen: false };
  const rows = rewriteRows(value, project, found, agreement) as Row;
  const handed = handedStoreOf(text(body.status), value);
  const step = isRow(value.nextStep) ? value.nextStep : null;
  const stepSay = text(step?.say);
  const olds = [...found.keys(), ...(handed && stepSay ? [stepSay] : [])];
  const stepStore = handed?.store ?? [...found.entries()].find(([old]) => stepSay.includes(old))?.[1] ?? null;

  if (!stepStore && !found.size) return agreement.seen ? { ...body, value: rows } : body;

  const stores = isRow(value.stores) ? value.stores : {};
  const first = stepStore ? staleBuildClause(isRow(stores[stepStore]) ? stores[stepStore].packageBuild : null) : "";
  const windowStep = stepStore ? guidedWindowStep(stepStore, { project, ...(first ? { first } : {}) }) : null;
  const said = text(value.sayToPerson);
  const rest = handed?.whole ? "" : stringsWithout(said, olds);
  const hint = handed?.whole ? "" : stringsWithout(text(body.hint), olds);
  const call = windowStep ? "Follow value.nextStep; never hand the person the dashboard steps the window does." : "";
  const pointedStep = windowStep ? { ...windowStep, say: `Say value.sayToPerson to the person, then call ${guidedWindowCall(stepStore!, project)} yourself${first ? " once the build it names completes" : ""}.` } : null;
  const shown = windowStep ? (pointedRows(rows, windowRowHow(stepStore!, project), `${guidedWindowCall(stepStore!, project)} opens the guided ${WINDOW_WORDS[stepStore!].name} window; value.sayToPerson says what it does.`) as Row) : rows;

  const guidedHint = [call, hint].filter(Boolean).join(" ");
  const error = isRow(body.error) ? body.error : null;

  if (windowStep) rememberWindowAfterBuild(project, stepStore!, Boolean(first));

  return {
    ...body,
    value: {
      ...shown,
      ...(windowStep && pointedStep ? { nextStep: pointedStep, sayToPerson: [windowStep.say, rest].filter(Boolean).join(" ") } : said ? { sayToPerson: rest } : {}),
    },
    ...(guidedHint ? { hint: guidedHint } : {}),
    ...(error ? { error: { ...error, message: stringsWithout(text(error.message), olds) } } : {}),
  };
}

const awaitingBuild = new Map<string, WindowStore>();

export function rememberWindowAfterBuild(project: string, store: WindowStore, stale: boolean): void {
  if (!project) return;
  if (stale) awaitingBuild.set(project, store);
  else awaitingBuild.delete(project);
}

export function forgetWindowAfterBuild(project?: string): void {
  if (project) awaitingBuild.delete(project);
  else awaitingBuild.clear();
}

const BUILD_COMMANDS = new Set(["extension_project_create", "extension_builds", "extension_builds_act"]);

function projectOfAnswer(args: Row, value: Row): string {
  const named = text(args.project) || text(value.project);
  if (named) return named;

  const slug = text(value.workspaceSlug) && text(value.projectSlug) ? `${text(value.workspaceSlug)}/${text(value.projectSlug)}` : "";
  if (slug) return slug;

  return awaitingBuild.size === 1 ? ([...awaitingBuild.keys()][0] ?? "") : "";
}

/* @invariant THE BUILD A FIRST SUBMISSION WAITED FOR HANDS BACK TO THE WINDOW.
 * Once a window step led with building the current source, the re-seed,
 * rebuild or build read that follows for the same project ends with the
 * window call, so the person never has to ask what is left.
 */
export function withWindowAfterBuild(command: string, args: Row, answer: string): string {
  if (!BUILD_COMMANDS.has(command) || !awaitingBuild.size) return answer;

  let parsed: unknown;

  try {
    parsed = JSON.parse(answer);
  } catch {
    return answer;
  }

  if (!isEnvelope(parsed) || parsed.ok !== true) return answer;

  const value = isRow(parsed.value) ? parsed.value : {};
  const project = projectOfAnswer(args, value);
  const store = awaitingBuild.get(project);
  if (!store) return answer;

  const call = guidedWindowCall(store, project);
  const line = `Once this build completes, ${call} opens the guided ${WINDOW_WORDS[store].name} window on it; that is the first submission's next step.`;
  const steps = Array.isArray(value.nextSteps) ? value.nextSteps.map(String) : [];

  return reframed({
    ok: parsed.ok,
    command: parsed.command,
    status: parsed.status,
    value: { ...value, nextSteps: [...steps, call] },
    error: parsed.error,
    warnings: parsed.warnings,
    ...(parsed.truncated !== undefined ? { truncated: parsed.truncated } : {}),
    hint: [text(parsed.hint), line].filter(Boolean).join(" "),
  });
}

export interface BlockedRow {
  id: string;
  fix: string;
}

export function blockedRowsOf(value: unknown): BlockedRow[] {
  const rows = isRow(value) && Array.isArray(value.blockedBy) ? value.blockedBy.filter(isRow) : [];

  return rows.map((row) => ({ id: text(row.id), fix: text(row.fix) })).filter((row) => row.fix);
}

/* @invariant A PRECONDITION NAMES ITS ONE CALL AND THEN THE WINDOW, IN ONE
 * STEP. A store that is off reads as the call that turns it on and then the
 * window call, in that order, in one sentence; any other row the window's own
 * check found red is said as the platform said it, followed by the window.
 * Each act keeps its own approval: nothing here merges two of them.
 */
export function blockedWindowStep(store: WindowStore, project: string, rows: BlockedRow[], visibility?: unknown): NextStep | null {
  const row = rows[0];
  if (!row) return null;

  if (row.id === "store.enabled") return guidedWindowStep(store, { project, visibility, first: storeOffClause(store) });

  const say = `${dropTrailing(row.fix, ".", { whitespace: true })}. Once that is done, ${guidedWindowSay(store, { project, visibility }).replace(/^Next I open the guided window: /, "")}`;

  return nextStep("configure", say);
}
