// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { engineManifestView } from "./engine-manifest-view";
import { sourceManifestFiles, sourceManifestLabel } from "./project-manifest-resolver";
import { engineProjectRoot } from "./session-paths";
import { isRow, text } from "./row";
import { dropTrailing } from "./linear-text";
import { ruleCalendarDate } from "./time-rule";

type Row = Record<string, unknown>;

export const ENTERPRISE_CHANNEL_DATE = "2026-12-01";
export const ENTERPRISE_CHANNEL_DAY = "December 1, 2026";
export const ENTERPRISE_POLICIES_POST = "https://blog.mozilla.org/addons/2026/10/28/introducing-enterprise-add-on-policies/";
export const FIREFOX_AGREEMENT_URL = "https://addons.mozilla.org/developers/addon/agreement/";
export const FIREFOX_AGREEMENT_CHECK = "firefox.distribution_agreement";
export const FIREFOX_ENTERPRISE_CHANNEL_CHECK = "firefox.enterprise_channel";
export const ADMIN_INSTALL_ONLY_KEY = "browser_specific_settings.gecko.admin_install_only";

export const ENTERPRISE_CHANNEL_SENTENCE = `${ADMIN_INSTALL_ONLY_KEY} is true, the key Mozilla has enterprise developers self-declare with, so from ${ENTERPRISE_CHANNEL_DAY} this version goes to the Firefox Add-ons enterprise channel, which is neither listed nor unlisted: enterprise versions are only available through that channel, never appear on Firefox Add-ons and are not distributed by Mozilla in any other way, and they follow the enterprise add-on policies. The submission process does not change, and every developer on Firefox Add-ons must accept the updated Firefox Add-on Distribution Agreement. To keep the add-on listed on Firefox Add-ons, submit it the usual way without the key. Until that day Mozilla's linter (addons-linter 10.15.0, measured 2026-11-11) refuses any upload that carries the key as ADMIN_INSTALL_ONLY_PROP_RESERVED. Mozilla's post: ${ENTERPRISE_POLICIES_POST}`;

export const AGREEMENT_SENTENCE = `Every developer on Firefox Add-ons must accept the updated Firefox Add-on Distribution Agreement, which Mozilla adopts on ${ENTERPRISE_CHANNEL_DAY} with the enterprise add-on policies (${ENTERPRISE_POLICIES_POST})`;

export function adminInstallOnlyOf(manifest: Row): unknown {
  const bss = isRow(manifest.browser_specific_settings) ? manifest.browser_specific_settings : null;
  const gecko = bss && isRow(bss.gecko) ? bss.gecko : null;

  return gecko ? gecko.admin_install_only : undefined;
}

export function adminInstallOnlyTypeIssue(value: unknown): string | null {
  if (value === undefined || typeof value === "boolean") return null;

  return `${ADMIN_INSTALL_ONLY_KEY} must be true or false, got ${JSON.stringify(value)}; Mozilla's linter refuses the upload with MANIFEST_FIELD_INVALID ("must be boolean").`;
}

const TEMPLATE_DATA_COLLECTION = JSON.stringify({ required: ["none"] });

export const DATA_COLLECTION_CONFIRM = "It is the owner's declaration to Mozilla, not the agent's: confirm it with the person before submitting, and change it only to what they state.";

const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);

export function dataCollectionDeclared(manifest: Row): string | null {
  const bss = isRow(manifest.browser_specific_settings) ? manifest.browser_specific_settings : null;
  const value = bss && isRow(bss.gecko) ? bss.gecko.data_collection_permissions : undefined;
  if (!isRow(value)) return null;

  const said = JSON.stringify(value);
  const optional = names(value.optional);
  const collected = [...names(value.required).filter((entry) => entry !== "none"), ...optional.map((entry) => `${entry} (optional)`)];
  const claim = collected.length ? `the extension collects ${collected.join(", ")}` : "the extension collects no data";

  return `browser_specific_settings.gecko.data_collection_permissions is ${said}${said === TEMPLATE_DATA_COLLECTION ? ", the value the Extension.js templates write, so a template may have written it and nobody certified it" : ""}. It tells Firefox Add-ons ${claim}.`;
}

export const DATA_COLLECTION_MISSING_LINE =
  'Firefox: no browser_specific_settings.gecko.data_collection_permissions. Firefox Add-ons requires it for new add-ons and the Firefox build warns on every run. What the extension collects is the owner\'s declaration to Mozilla, so ask the person and write the block under firefox:browser_specific_settings.gecko.data_collection_permissions with the categories they state (https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/). Do not add it on their behalf, and do not propose a value for it either. This rule is about the declaration alone.';

/* @invariant ONE READER FOR THE FIREFOX DATA COLLECTION LINES. The
 * validator's storeReadiness and the preflight's local half answer the same
 * missing or declared data_collection_permissions line from the Firefox view
 * of the manifest (ledger 1687). Measured with addons-linter 10.15.0
 * (2026-11-18): a static theme with no data_collection_permissions draws
 * nothing, and the same manifest with a background script draws
 * MISSING_DATA_COLLECTION_PERMISSIONS.
 */
export function dataCollectionLines(manifest: Row): string[] {
  const bss = isRow(manifest.browser_specific_settings) ? manifest.browser_specific_settings : null;
  const value = bss && isRow(bss.gecko) ? bss.gecko.data_collection_permissions : undefined;
  const staticTheme = isRow(manifest.theme);
  const declared = dataCollectionDeclared(manifest);

  return [
    ...(!staticTheme && !isRow(value) ? [DATA_COLLECTION_MISSING_LINE] : []),
    ...(declared ? [`Firefox: ${declared} ${DATA_COLLECTION_CONFIRM}`] : []),
  ];
}

function readJson(file: string): Row | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));

    return isRow(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface FirefoxManifestRead {
  manifest: Row;
  from: string;
}

export function firefoxManifestOf(projectPath: string): FirefoxManifestRead | null {
  const root = engineProjectRoot(projectPath);
  const built = readJson(path.join(root, "dist", "firefox", "manifest.json"));
  if (built) return { manifest: built, from: "the built dist/firefox/manifest.json" };

  const sources: Array<[string, string]> = sourceManifestFiles(root).map((file) => [file, `the source ${sourceManifestLabel(root, file)}`]);

  for (const [file, from] of sources) {
    const manifest = readJson(file);
    if (manifest) return { manifest: engineManifestView(manifest, "firefox"), from };
  }

  return null;
}

export interface EnterpriseChannelView {
  adminInstallOnly: true;
  channel: "enterprise";
  from: string;
  readFrom: string;
  say: string;
}

export function firefoxEnterpriseChannelOf(read: FirefoxManifestRead | null): EnterpriseChannelView | null {
  if (!read || adminInstallOnlyOf(read.manifest) !== true) return null;

  return {
    adminInstallOnly: true,
    channel: "enterprise",
    from: ENTERPRISE_CHANNEL_DATE,
    readFrom: read.from,
    say: `Firefox: ${ENTERPRISE_CHANNEL_SENTENCE} (read from ${read.from}).`,
  };
}

export interface AgreementRead {
  accepted: boolean | "unknown";
  acceptedAt: string;
  detail: string;
}

export function firefoxAgreementOf(dryRun: unknown): AgreementRead | null {
  const firefox = isRow(dryRun) && isRow(dryRun.firefox) ? dryRun.firefox : null;
  if (!firefox) return null;

  const accepted = firefox.agreementAccepted;
  if (accepted !== true && accepted !== false && accepted !== "unknown") return null;

  return { accepted, acceptedAt: text(firefox.agreementAcceptedAt), detail: text(firefox.agreementDetail) };
}

function day(iso: string): string {
  const ms = Date.parse(iso);

  return Number.isFinite(ms) ? ruleCalendarDate(new Date(ms)) : iso;
}

export function firefoxAgreementCheck(read: AgreementRead | null, now = Date.now()): Row | null {
  if (read?.accepted === true) return null;

  const inForce = now >= Date.parse(`${ENTERPRISE_CHANNEL_DATE}T00:00:00Z`);
  const accept = `Accept it at ${FIREFOX_AGREEMENT_URL} with the connected Firefox Add-ons account, then call preflight again`;
  const base = {
    id: FIREFOX_AGREEMENT_CHECK,
    label: "The updated Firefox Add-on Distribution Agreement is accepted",
    stage: "integration",
    owner: "you",
    docsUrl: FIREFOX_AGREEMENT_URL,
    expected: `an acceptance Mozilla dates ${ENTERPRISE_CHANNEL_DATE} or later`,
  };

  if (read?.accepted === false && !read.acceptedAt) {
    return {
      ...base,
      status: "fail",
      severity: "blocking",
      actual: "Mozilla records no acceptance for the connected account",
      message: `Mozilla records no Firefox Add-on Distribution Agreement acceptance for the connected account, and Firefox Add-ons takes no submission without one. ${accept}.`,
    };
  }

  if (read?.accepted === false) {
    const dated = `Mozilla records the agreement accepted on ${day(read.acceptedAt)}, before the updated one`;

    return inForce
      ? {
          ...base,
          status: "fail",
          severity: "blocking",
          actual: dated,
          message: `${dated}. ${AGREEMENT_SENTENCE}, and that day has passed. ${accept}.`,
        }
      : {
          ...base,
          status: "warn",
          severity: "warning",
          actual: dated,
          message: `${dated}. ${AGREEMENT_SENTENCE}; Firefox Add-ons takes this submission today and prompts for the updated agreement from that day. Accept it at ${FIREFOX_AGREEMENT_URL} when Mozilla prompts.`,
        };
  }

  const why = read?.detail ? `: ${dropTrailing(read.detail, ".", { whitespace: true })}` : " (the submit route's dry run did not answer it)";
  const unread = `whether the connected Firefox Add-ons account accepted the updated Firefox Add-on Distribution Agreement could not be read${why}`;

  return {
    ...base,
    status: "warn",
    severity: "warning",
    actual: `acceptance could not be read${why}`,
    message: inForce
      ? `${unread[0]!.toUpperCase()}${unread.slice(1)}, so this submission is not held on it. ${AGREEMENT_SENTENCE}, and that day has passed: Firefox Add-ons takes no submission from an account that has not accepted it. Read and accept it at ${FIREFOX_AGREEMENT_URL} with the connected Firefox Add-ons account.`
      : `${unread[0]!.toUpperCase()}${unread.slice(1)}. ${AGREEMENT_SENTENCE}. Accept it at ${FIREFOX_AGREEMENT_URL} when Mozilla prompts.`,
  };
}
