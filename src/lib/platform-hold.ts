// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { wwwImportPath } from "@extension.dev/urls/paths";

import { consoleOriginUrl } from "./console-urls";
import { envelope } from "./envelope";
import { effectiveApiBase, mcpOrigins } from "./origins";
import { dropTrailing } from "./linear-text";
import { platformSentence } from "./platform-fetch";

export const PLATFORM_HOLD_CODE = "PLATFORM_NOT_OPEN";

export const PLATFORM_HOLD_HEADER = "x-extensiondev-hold";

export const PLATFORM_HOLD_STATUS = "platform-held";

export const PLATFORM_HOLD_RELAYS_THE_PLATFORM_DATE = false;

const HOLD_CONDITION_FALLBACK = "extension.dev is not open to the public yet.";

const HOLD_STILL_WORKS =
  "This does not stop you building. Creating, developing and packaging an extension run on your own machine, need no account and nothing from the platform, and work right now: extension_create scaffolds a project, extension_dev runs it in a real browser with live reload, extension_build produces the store-ready package for every browser you target, and extension_manifest_validate with extension_doctor check it before you ship. What waits for the launch is the part that runs on extension.dev's machines: publishing a build's page to send testers, promoting a release, submitting to a store, hosting a preview share, requesting an approval, and creating a platform project or workspace. extension.dev does those from one project once it opens, and a share's zip link that was already handed out still downloads.";

export const PLATFORM_HOLD_STILL_WORKS = [
  "extension_create",
  "extension_dev",
  "extension_build",
  "extension_manifest_validate",
  "extension_doctor",
  "extension_templates_read",
];

export function templatesOrigin(apiHint?: string): string {
  return dropTrailing(mcpOrigins(apiHint).templates, "/");
}

function holdWayBack(apiHint?: string): string {
  return `Templates stay open while the rest is held: browse ${templatesOrigin(
    apiHint,
  )}, or run extension_templates_read here to list and start from the same set without leaving this session.`;
}

function asRecord(body: unknown): Record<string, unknown> | null {
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

export function readPlatformCode(body: unknown): string {
  const record = asRecord(body);
  const code = record?.code;

  return typeof code === "string" ? code.trim() : "";
}

function messageOf(body: unknown): string {
  const record = asRecord(body);
  const message = record?.message;

  return typeof message === "string" ? message.trim() : "";
}

export const ALLOWANCE_REFUSAL_CODE = "monthly_cap";

export const CREDIT_REFUSAL_CODE = "CREDIT_EXHAUSTED";

const SPENT_MONTH_CODES = new Set([ALLOWANCE_REFUSAL_CODE, "BUILD_QUOTA_EXHAUSTED", CREDIT_REFUSAL_CODE]);

const PLAN_BOUNDARY_CODES: Record<string, string> = {
  MACOS_RUNNER_NOT_INCLUDED: "Safari builds and App Store submissions are not included on this workspace's plan",
  MACOS_NOTARIZATION_NOT_INCLUDED: "notarizing macOS launchers is not included on this workspace's plan",
};

export const PRICED_REFUSAL_CODES = new Set(["BUILD_ENV_MISMATCH", "UNSTAMPED_BUILD_BLOCKED"]);

export interface AllowanceRefusal {
  message: string;
  limitReached: string;
  resetsAt: string;
  billingUrl: string;
}

const PRICE_OR_PITCH = /[$€£]\s?\d|\d\s?(?:reais|real|BRL|USD|EUR|GBP)\b|\b(?:BRL|USD|EUR|GBP)\s?\d|\bupgrade\b|\/pricing\b/i;

function httpUrl(value: unknown): string {
  const url = typeof value === "string" ? value.trim() : "";

  return /^https?:\/\//i.test(url) && !PRICE_OR_PITCH.test(url) ? url : "";
}

function instantOf(value: unknown): string {
  const stamp = typeof value === "string" ? value.trim() : "";

  return stamp && Number.isFinite(Date.parse(stamp)) ? stamp : "";
}

function plainText(value: unknown): string {
  const said = typeof value === "string" ? value.trim() : "";

  return said && !PRICE_OR_PITCH.test(said) ? said : "";
}

/* @invariant A SPENT MONTHLY ALLOWANCE IS ANSWERED WITH THE LIMIT, ITS RESET
 * AND THE BILLING PAGE, AND NEVER A PRICE (owner ruling 2026-11-14, ledger
 * 525). The console keeps the platform's full sentence and its upgrade link;
 * a tool answer relays the neutral fields the platform sends beside them
 * (limitReached, resetsAt, billingUrl, neutralMessage) and composes the same
 * three facts itself when an older platform sends none. Anything that names
 * a price, an upgrade or the pricing page is dropped rather than relayed, so
 * no tool answer can carry a pitch whatever the platform says.
 *
 * A PLAN BOUNDARY IS ANSWERED THE SAME WAY (ledger 748). The macOS runner
 * and notarization refusals end in an upgrade sentence for the console; here
 * they are said as what the plan does not include plus the billing page, and
 * they carry no reset because a plan boundary does not clear with the month.
 *
 * THE SPENT MONTH HAS TWO NAMES ON THE WIRE. The build dispatch lane sends
 * `monthly_cap`; every lane behind the platform's guard (submit, release,
 * rollback, publish, rollout, cancel, the release PR) sends
 * `BUILD_QUOTA_EXHAUSTED` with the same neutral fields. Reading one name
 * alone relayed the priced sentence for all the others. Under the credit
 * plan the same refusal arrives as `CREDIT_EXHAUSTED` (HTTP 402), whose
 * message names prices, so it is composed here: not enough credit left, the
 * reset only when the platform sent one. A billing page from an answer is
 * said only when it is an https address on the console's own origin;
 * otherwise the one the kernel built from the workspace stands.
 */
export function allowanceRefusal(body: unknown, billingUrl = ""): AllowanceRefusal | null {
  const record = asRecord(body);
  const code = record ? readPlatformCode(record) : "";
  const boundary = PLAN_BOUNDARY_CODES[code] ?? "";

  if (!record || (!SPENT_MONTH_CODES.has(code) && !boundary)) return null;

  const limitReached = plainText(record.limitReached) || boundary || (code === CREDIT_REFUSAL_CODE ? "monthly credit" : "monthly build limit");
  const resetsAt = boundary ? "" : instantOf(record.resetsAt);
  const sent = consoleOriginUrl(record.billingUrl);
  const billing = (PRICE_OR_PITCH.test(sent) ? "" : sent) || httpUrl(billingUrl);
  const composed = boundary
    ? `${limitReached.charAt(0).toUpperCase()}${limitReached.slice(1)}, so this was refused and nothing ran.`
    : code === CREDIT_REFUSAL_CODE
      ? `This workspace does not have enough credit left for this, so it was refused and nothing ran.${resetsAt ? ` The credit resets at ${resetsAt}.` : ""}`
      : `This workspace reached its ${limitReached}, so this was refused and nothing ran. ${resetsAt ? `The limit resets at ${resetsAt}.` : "The limit resets at the start of next month (UTC)."}`;
  const said = plainText(record.neutralMessage) || composed;
  const message = billing && !said.includes(billing) ? `${said} Manage the plan at ${billing}.` : said;

  return { message, limitReached, resetsAt, billingUrl: billing };
}

export function allowanceValue(refusal: AllowanceRefusal | null): Record<string, string> {
  if (!refusal) return {};

  return {
    limitReached: refusal.limitReached,
    ...(refusal.resetsAt ? { resetsAt: refusal.resetsAt } : {}),
    ...(refusal.billingUrl ? { billingUrl: refusal.billingUrl } : {}),
  };
}

export function readPlatformMessage(body: unknown): string {
  return platformSentence(allowanceRefusal(body)?.message ?? messageOf(body));
}

export function pricedRefusal(code: string, body: unknown): { hint: string } | null {
  if (!PRICED_REFUSAL_CODES.has(code)) return null;

  const hint = messageOf(body);

  return hint ? { hint } : null;
}

export function sawPlatformHold(
  res?: { headers?: { get?: (name: string) => string | null } } | null,
  body?: unknown,
): boolean {
  if (readPlatformCode(body) === PLATFORM_HOLD_CODE) return true;

  const marker = res?.headers?.get?.(PLATFORM_HOLD_HEADER);

  return typeof marker === "string" && marker.trim() === "held";
}

function relayedDate(body: unknown): string {
  if (!PLATFORM_HOLD_RELAYS_THE_PLATFORM_DATE) return "";

  const record = asRecord(body);
  const opensAt = record?.opensAt;

  return typeof opensAt === "string" && opensAt.trim() ? opensAt.trim() : "";
}

export function platformHoldMessage(body?: unknown, apiHint?: string): string {
  const condition = readPlatformMessage(body) || HOLD_CONDITION_FALLBACK;
  const date = relayedDate(body);

  return [
    condition,
    date ? `The platform reports it opens on ${date}.` : "",
    HOLD_STILL_WORKS,
    holdWayBack(apiHint),
  ]
    .filter(Boolean)
    .join(" ");
}

export function platformHoldEnvelope(options: {
  command: string;
  name: string;
  body?: unknown;
  api?: string;
  value?: Record<string, unknown>;
}): string {
  return envelope({
    ok: false,
    command: options.command,
    status: PLATFORM_HOLD_STATUS,
    value: {
      ...(options.value ?? {}),
      stillWorks: PLATFORM_HOLD_STILL_WORKS,
      openSurface: templatesOrigin(options.api),
    },
    error: {
      code: "E_PLATFORM",
      platformCode: PLATFORM_HOLD_CODE,
      name: options.name,
      message: platformHoldMessage(options.body, options.api),
    },
    hint: holdWayBack(options.api),
  });
}

const HOLD_MARKER_TEXT = "is not open to the public yet";

export type LaneSubject = "project" | "projects" | "workspace";

export interface CreatePrefill {
  project: string;
  repo?: string;
}

export interface LaneClosedFacts {
  api: string;
  publicHold: boolean;
  allowlistNamed: false;
  consoleUrl?: string;
  createUrl?: string;
  prefilled?: string[];
  askedOnTheForm?: string[];
}

export const CREATE_FORM_SETTINGS_LATER =
  "the install command, build command and output directory are set after creation with extension_builds_act (action: configure)";

function createForm(www: string, prefill: CreatePrefill): Required<Pick<LaneClosedFacts, "createUrl" | "prefilled" | "askedOnTheForm">> {
  const [workspace = "", name = ""] = prefill.project.split("/");
  const repo = String(prefill.repo ?? "").trim();
  const query = {
    ...(repo ? { repository: repo } : {}),
    name,
    workspace,
  };

  return {
    createUrl: `${dropTrailing(www, "/")}${wwwImportPath(query)}`,
    prefilled: Object.keys(query),
    askedOnTheForm: [...(repo ? [] : ["repository"]), "browsers"],
  };
}

const REVIEW_ACCOUNT_MARKER = "is the review account";

const ACCOUNT_REFUSAL_MARKERS = ["open only to invited accounts", REVIEW_ACCOUNT_MARKER];

const OWN_WORKSPACE = /only in its own workspace, ([a-z0-9][a-z0-9-]*)\./i;

type LaneClosedRead = { api?: string; message?: string; closedFor?: unknown; prefill?: CreatePrefill; atApproval?: boolean; subject?: LaneSubject };

export function closedForOf(body: unknown): unknown {
  return body && typeof body === "object" ? (body as { closedFor?: unknown }).closedFor : undefined;
}

export function refusedAtApproval(body: unknown): boolean {
  return Boolean(body && typeof body === "object" && (body as { refusedAt?: unknown }).refusedAt === "approval");
}

function closedForReviewAccount(options: LaneClosedRead): boolean {
  return options.closedFor === "review-account" || String(options.message ?? "").includes(REVIEW_ACCOUNT_MARKER);
}

function closedForAccount(options: LaneClosedRead): boolean {
  if (options.closedFor === "account" || options.closedFor === "review-account") return true;

  const text = String(options.message ?? "");

  return ACCOUNT_REFUSAL_MARKERS.some((marker) => text.includes(marker));
}

export function closedForThisAccount(message: unknown, closedFor: unknown): boolean {
  return closedFor !== "review-account" && closedForAccount({ message: String(message ?? ""), closedFor }) && !closedForReviewAccount({ message: String(message ?? ""), closedFor });
}

function consoleCreatesForAccount(options: LaneClosedRead): boolean {
  return (options.subject === "project" || options.subject === "projects") && closedForAccount(options) && !closedForReviewAccount(options);
}

export function laneClosedFacts(options: LaneClosedRead): LaneClosedFacts {
  const origins = mcpOrigins(options.api);
  const publicHold = String(options.message ?? "").includes(HOLD_MARKER_TEXT);
  const noConsole = publicHold || (closedForAccount(options) && !consoleCreatesForAccount(options));

  return {
    api: effectiveApiBase(options.api) || origins.www,
    publicHold,
    allowlistNamed: false,
    ...(noConsole ? {} : { consoleUrl: origins.console }),
    ...(noConsole || !options.prefill ? {} : createForm(origins.www, options.prefill)),
  };
}

function prefilledFormSentence(facts: LaneClosedFacts, prefill: CreatePrefill): string {
  const [workspace = "", name = ""] = prefill.project.split("/");
  const repo = String(prefill.repo ?? "").trim();
  const carried = repo
    ? `repository ${repo}, name ${name} and workspace ${workspace}`
    : `name ${name} and workspace ${workspace}`;
  const asks = repo
    ? "The form asks which browsers to build"
    : "The form still asks for the GitHub repository the platform reads the source from, never writes to, because the console's create form takes a repository only (extension_project_create with projectPath uploads a folder instead once the lane opens), and which browsers to build";

  return `Create the project in the console: open ${facts.createUrl}, the create form with ${carried} prefilled. ${asks}; ${CREATE_FORM_SETTINGS_LATER}. Then run extension_auth_login (action: login) against it.`;
}

function accountFormSentence(facts: LaneClosedFacts, prefill: CreatePrefill): string {
  const [workspace = "", name = ""] = prefill.project.split("/");
  const repo = String(prefill.repo ?? "").trim();
  const carried = repo ? `repository ${repo}, name ${name} and workspace ${workspace}` : `name ${name} and workspace ${workspace}`;
  const asks = repo ? "It asks which browsers to build" : "It reads the source from a GitHub repository, so push the folder to one first; it also asks which browsers to build";

  return `Open ${facts.createUrl}, the create form with ${carried} prefilled. ${asks}; ${CREATE_FORM_SETTINGS_LATER}.`;
}

export function laneClosedHint(options: LaneClosedRead & { subject: LaneSubject; workspace?: string }): string {
  const facts = laneClosedFacts(options);
  const noun = options.subject === "workspace" ? "workspace" : "project";

  if (facts.publicHold) {
    return `This is the platform's public hold on ${facts.api}: headless ${noun} creation there is open only to workspaces on the platform's allowlist, and it refused this one. Its answer names no allowlisted workspace and no opening date, so nothing on this machine opens it, and the console answers its gate page during the hold, so creating it there is no route either. Building, running and packaging still work with no account: extension_create, extension_dev and extension_build.`;
  }

  if (closedForReviewAccount(options)) {
    const own = OWN_WORKSPACE.exec(String(options.message ?? ""))?.[1]?.toLowerCase() ?? "";
    const under = own ? `${own}/` : "its own workspace (the one named after the review login)";
    const name = options.prefill?.project.split("/")[1] ?? "";
    const step =
      options.subject === "workspace"
        ? `Call extension_project_create with a project under ${under} instead.`
        : options.subject === "project" && own && name
          ? `Call extension_project_create again with project "${own}/${name}".`
          : options.subject === "projects"
            ? `Run the list again with every project under ${under}.`
            : `Run the create again with the project under ${under}.`;

    return `The platform at ${facts.api} closed headless ${noun} creation here for the review account, which creates projects only in its own workspace; its own message above says so. ${step}`;
  }

  if (closedForAccount(options) && options.subject === "workspace") {
    if (options.atApproval) {
      return `The platform at ${facts.api} refused this code at extension.dev/device because the account that answered it there may not create workspaces; its own message above says why, and the code is closed. Call extension_workspace_create again without the deviceCode and have an invited account approve the new code.`;
    }

    return `The platform at ${facts.api} closed headless workspace creation for this account; its own message above says why. Only an invited account can create it, so ask one to run this create; nothing on this machine changes who is invited. Building, running and packaging still work with no account: extension_create, extension_dev and extension_build.`;
  }

  if (closedForAccount(options)) {
    const refused = options.atApproval
      ? `The account that signed in at extension.dev/device may not create projects from a terminal, so the page refused this code and closed it; the platform's own message above says why.`
      : `The platform at ${facts.api} does not let this account create projects from a terminal; its own message above says why.`;
    const route =
      options.subject === "project" && options.prefill
        ? accountFormSentence(facts, options.prefill)
        : `Create ${options.subject === "projects" ? "them" : "it"} in the console at ${facts.consoleUrl} (workspace page, New project), then run extension_auth_login (action: login) against ${options.subject === "projects" ? "them" : "it"}.`;

    return `${refused} Nothing on this machine changes that, and the console's create form is not behind this gate. ${route}`;
  }

  const target =
    options.subject === "workspace"
      ? `Create the workspace in the console at ${facts.consoleUrl} (workspace switcher, New workspace), then run extension_project_create against it.`
      : options.subject === "project" && options.prefill
        ? prefilledFormSentence(facts, options.prefill)
        : `Create the ${options.subject === "projects" ? "projects" : "project"} in the console at ${facts.consoleUrl} (workspace page, New project), then run extension_auth_login (action: login) against ${options.subject === "projects" ? "them" : "it"}.`;

  return `The platform at ${facts.api} closed headless ${noun} creation for this call; its own message above says why. ${target}`;
}
