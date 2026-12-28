// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { composedDashboardUrl } from "./dashboard-url-meter";
import { isRow, text } from "./row";
import { connectionOf, failedCheckSentence, fallbackConnectUrl, type CheckFailed } from "./store-connection";

import type { ProjectRef } from "./registry";

type Row = Record<string, unknown>;

export const AMO_API_KEY_PAGE = composedDashboardUrl("https://addons.mozilla.org/developers/addon/api/key/");

const CREDENTIALS_CHECK = "store.credentials_present";

function checkOf(json: Row, id: string): Row | null {
  const checks = Array.isArray(json.checks) ? json.checks : [];

  return checks.filter(isRow).find((check) => text(check.id) === id) ?? null;
}

/* @invariant A MISSING AMO CREDENTIAL IS "NOT CONNECTED", NOT THREE FAILED
 * CHECKS. The platform answers a Firefox store with no saved secrets as three
 * blocking checks (store.enabled, store.config_present and
 * store.credentials_present) whose docs link says nothing about Firefox, and
 * on 2026-10-22 the maintainer had to learn from the agent which values to
 * paste where. The credentials check reads fail only when the platform
 * verified the secret names and found them absent, so that one fact is the
 * connection state; the two values are named by the console form's labels,
 * never by the platform's secret names.
 */
export function firefoxNotConnected(json: Row): boolean {
  const check = checkOf(json, CREDENTIALS_CHECK);

  return check !== null && text(check.status) === "fail" && !text(connectionOf(json)?.kind);
}

export type FirefoxKeyPairState = "failed" | "unverified" | null;

/* @invariant A SAVED AMO KEY PAIR IS NOT A VERIFIED ONE. On 2026-10-23 a
 * pasted issuer and secret passed every preflight check, the owner approved
 * the upload, and AMO answered 401 "Error decoding signature": the approval
 * was spent to learn the two values did not match. The platform now answers
 * the Firefox connection the way it answers Chrome's: the record its connect
 * route wrote or the mirror's probe, whichever answered last. A refusal is
 * store-connection-failed with AMO's words and the one fix there is; a pair
 * no store has answered for is store-connection-unverified, with the console
 * connect page that checks the pair before it saves it. Only the platform or
 * the runner ever holds the pair; this server reads the verdict.
 */
export function firefoxKeyPairState(json: Row): FirefoxKeyPairState {
  const connection = connectionOf(json);
  if (!connection || !text(connection.kind)) return null;
  if (connection.healthy === false) return "failed";

  return connection.healthy === true ? null : "unverified";
}

function keyPairCause(cause: string | undefined): string {
  return cause === "issuer-unknown" ? "Mozilla no longer knows the issuer on file, so the key was revoked or regenerated" : "the issuer and secret do not match";
}

function keyPairFix(cause: string | undefined): string {
  return cause === "issuer-unknown"
    ? "Mozilla no longer knows the issuer on file, so the key was revoked or regenerated; take the current pair (or generate one) where the console's Firefox form says Mozilla shows it,"
    : "The issuer and secret do not match; copy both again from where the console's Firefox form says Mozilla shows them,";
}

export function firefoxKeyPairFailedSentences(reason: string, connectUrl: string, cause?: string): CheckFailed {
  const check = failedCheckSentence(reason, "firefox");

  return {
    value: check.value,
    say: `${check.say} ${keyPairFix(cause)} and connect Firefox Add-ons again at ${connectUrl}, replacing the pair on file, where the console checks the pair against Mozilla before it saves it; then say preflight again. Nothing is submitted to Firefox until Mozilla answers that check.`,
  };
}

export function firefoxWorkspaceKeyPairSentences(state: "failed" | "unverified", reason: string, accountsUrl: string, cause?: string): CheckFailed {
  const check = failedCheckSentence(reason, "firefox", "workspace");

  return state === "failed"
    ? {
        value: check.value,
        say: `${check.say} That pair is the workspace's Firefox Add-ons account, which every project without its own key uses; ${keyPairCause(cause)}. Call extension_submit {action: "connect", store: "firefox", replace: true}: its guided window makes a new pair on Firefox Add-ons and the console checks it against Mozilla before it replaces the one on file, so no key is copied by hand; the workspace's Store accounts page at ${accountsUrl} shows the result. Then say preflight again.`,
      }
    : {
        value: {},
        say: `The workspace's Firefox Add-ons account has not been checked against Mozilla yet; connect it again on the workspace's Store accounts page at ${accountsUrl}, where the console checks the pair against Mozilla before it saves it, then say preflight again.`,
      };
}

export function firefoxKeyPairUnverifiedSentences(connectUrl: string, refused: boolean): string {
  const consequence = refused
    ? "so the platform refuses the upload until it is"
    : "so an upload can fail at Firefox Add-ons after the owner's approval is spent";

  return `The Firefox Add-ons key pair saved for this project has not been checked against Mozilla, ${consequence}. Connect Firefox Add-ons once at ${connectUrl}: the console checks the issuer and secret against Mozilla before it saves them. Then say preflight again.`;
}

export function firefoxConnectUrl(ref: ProjectRef | null, api?: string): string {
  return fallbackConnectUrl(ref, "firefox", api);
}

export function firefoxConnectSentences(connectUrl: string): string {
  return `Firefox Add-ons is not connected to this project yet. Call extension_submit {action: "connect", store: "firefox"}: its guided window opens the Firefox Add-ons API credentials page, where the extension.dev panel creates the key pair and sends it to the console, which checks it with Mozilla, so no key is copied by hand; the person only logs in to Firefox Add-ons. The add-on id is the GUID in the manifest; a project with none on file sets it with extension_submit action:"configure-store" store:"firefox" storeSettings:{firefoxAddonGuid:"<guid>"}. Store publishing is turned on in the Firefox store settings at ${connectUrl} or with extension_submit action:"configure-store" store:"firefox" storeSettings:{enabled:true} (one owner approval); then say preflight again. I upload to the unlisted channel unless the project saved a release channel, and sign it for self distribution.`;
}

const SOURCE_ARCHIVE_CHECK = "store.firefox_source_archive";

export const SOURCE_ARCHIVE_FIX = 'turn on Source archive with extension_submit action:"configure-store" store:"firefox" storeSettings:{sourceArchive:"repository"}, or sourceArchive:"project" for the project folder plus its workspace packages (a plain call under your own token)';

export type SourceArchiveOrigin = "upload" | "repository";

export interface SourceArchiveRead {
  attached: boolean;
  setting: string;
  origin?: SourceArchiveOrigin;
}

function originOf(value: unknown): SourceArchiveOrigin | undefined {
  const origin = text(value);

  return origin === "upload" || origin === "repository" ? origin : undefined;
}

export function sourceArchiveOf(json: Row): SourceArchiveRead | null {
  const check = checkOf(json, SOURCE_ARCHIVE_CHECK);
  if (!check) return null;

  const attached = text(check.status) === "pass";

  const origin = originOf(check.source);

  return { attached, setting: text(check.actual) || (attached ? "repository" : "none"), ...(origin ? { origin } : {}) };
}

const ATTACHED_FROM: Record<SourceArchiveOrigin | "unstated", string> = {
  upload: "this project was created from an uploaded folder and has no repository, so the platform will attach the stored source of the build being submitted",
  repository: "the platform will attach the source repository at the built commit",
  unstated: "the platform will attach the source of the build being submitted (the repository at the built commit, or the stored upload of a project created from a folder)",
};

const PROJECT_ATTACHED = "the platform will attach the project folder plus the workspace packages it uses, at the built commit,";

export function sourceArchiveSentence(read: SourceArchiveRead, connectUrl: string): string {
  return read.attached
    ? `Firefox source archive: ${read.setting === "project" ? PROJECT_ATTACHED : ATTACHED_FROM[read.origin ?? "unstated"]} to the upload for Mozilla's reviewers.`
    : `Firefox source archive: no source archive is configured; Mozilla requires matching sources for a bundled build, and every platform build is bundled; ${SOURCE_ARCHIVE_FIX} or in the console's Firefox store settings at ${connectUrl}.`;
}

const SOURCE_ARCHIVE_SWITCH_SENTENCE =
  "The Firefox store settings also hold the Source archive switch, which Mozilla's review needs for a bundled build; every platform build is bundled, so the same configure-store call can carry sourceArchive:\"repository\", or sourceArchive:\"project\" for the project folder plus its workspace packages.";

/* @invariant THE SOURCE ARCHIVE IS NAMED BEFORE THE STORE IS CONNECTED. The
 * platform's store.firefox_source_archive check appears only once the
 * Firefox store is connected, so on 2026-10-23 the owner met the setting
 * after the credentials and the switch, as a third trip to the same page.
 * A not-connected answer reads the check when www sends it and otherwise
 * names the switch in one sentence, so the trip to the settings page is one.
 */
export function firefoxSourceArchiveLine(json: Row, connectUrl: string): string {
  const read = sourceArchiveOf(json);

  return read ? sourceArchiveSentence(read, connectUrl) : SOURCE_ARCHIVE_SWITCH_SENTENCE;
}

export function firefoxSourceArchiveView(json: Row, connectUrl: string): Row {
  const read = sourceArchiveOf(json);

  return read ? { sourceArchive: { ...read, say: sourceArchiveSentence(read, connectUrl) } } : {};
}

export interface SourcesOutcome {
  attached: boolean | null;
  source: "platform-record" | "store-setting" | null;
  say: string;
}

/* @invariant THE SOURCES SENTENCE IS READ, NEVER GUESSED. The store run
 * packages the source, the repository at the built commit or the stored
 * upload of a project created from a folder (ledger 701), only when the project's Firefox store
 * setting reads "repository" or "project" at run time and stops before the upload when
 * that fetch fails, so the setting the platform answered at submit time is a
 * fact about the upload; a `sourceArchive` field on the platform's own
 * submission record wins over it. With neither, the answer says the record
 * does not carry it and where the setting is read, instead of a verdict.
 */
export function firefoxSourcesOutcome(
  record: { sourceArchive?: string } | undefined,
  settingAtSubmit: string | undefined,
  connectUrl: string,
): SourcesOutcome {
  const recorded = text(record?.sourceArchive);
  const setting = recorded || text(settingAtSubmit);

  if (!setting) {
    return {
      attached: null,
      source: null,
      say: `Whether a source archive went with the Firefox upload is not in the platform's record; the Firefox store settings at ${connectUrl} say whether Source archive is on.`,
    };
  }

  const source = recorded ? "platform-record" : "store-setting";

  if (setting === "repository" || setting === "project") {
    const what = setting === "project" ? "the project folder plus its workspace packages at the built commit" : "the source of the built commit";

    return {
      attached: true,
      source,
      say: recorded
        ? `Firefox: sources attached; the platform's record says ${what} went with the upload.`
        : `Firefox: sources attached; the Firefox store setting read at submit time attaches ${what} to the upload.`,
    };
  }

  return {
    attached: false,
    source,
    say: `Firefox: no sources attached; the upload went without a source archive, and Mozilla requires matching sources for a bundled build; ${SOURCE_ARCHIVE_FIX} or in the console's Firefox store settings at ${connectUrl} before the next submit.`,
  };
}
