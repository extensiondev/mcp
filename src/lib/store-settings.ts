// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import crypto from "node:crypto";

import { composedDashboardUrl } from "./dashboard-url-meter";
import { edgeListingUrlOf } from "./edge-listing";
import { AMO_API_KEY_PAGE } from "./firefox-store";
import { isRow, text } from "./row";

type Row = Record<string, unknown>;

export const STORE_SETTINGS_ACTION = "extension_settings.store";

export const STORE_SETTINGS_STORES = ["chrome", "firefox", "edge", "safari"] as const;

export type StoreSettingsStore = (typeof STORE_SETTINGS_STORES)[number];

export const SUBMISSION_MODE_IDS: Record<StoreSettingsStore, readonly string[]> = {
  chrome: ["draft-until-public", "draft", "public", "staged", "dry-run"],
  edge: ["draft", "review", "dry-run"],
  firefox: ["unlisted", "listed", "dry-run"],
  safari: ["draft", "review", "dry-run"],
};

export const SAFARI_RELEASE_LINE_SENTENCE =
  "The Safari release mode is not a store setting: it is the `- Release:` line under `## Safari` in STORE.md, which sync-listing carries to App Store Connect. Manual is the default, so Apple's approval holds the version until extension_submit {action: \"release\"} puts it on sale; `- Release: after approval` lets Apple's approval put it on sale at once, and the review act sets the App Store version to release automatically after approval before sending it.";

const SAFARI_RELEASE_KEYS = new Set(["releasetype", "release", "releasemode"]);

export const STORE_SETTING_KEYS = ["enabled", "submissionMode", "sourceArchive", "releaseChannel", "chromeItemId", "edgeProductId", "firefoxAddonGuid", "appStoreId", "bundleId", "firstSubmitted", "storeUrl", "publisherId", "dashboardPasted", "versionSource", "betaReviewContactName", "betaReviewContactEmail", "betaReviewContactPhone"] as const;

export const BETA_REVIEW_CONTACT_KEYS = ["betaReviewContactName", "betaReviewContactEmail", "betaReviewContactPhone"] as const;

const BETA_REVIEW_CONTACT_LIMITS: Record<(typeof BETA_REVIEW_CONTACT_KEYS)[number], number> = { betaReviewContactName: 100, betaReviewContactEmail: 200, betaReviewContactPhone: 20 };

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_PHONE = /^\+[1-9]\d{1,14}$/;

const FIREFOX_ONLY_KEYS = new Set(["sourceArchive", "releaseChannel"]);

export const SOURCE_ARCHIVE_KINDS: readonly string[] = ["repository", "project", "none"];

export const ID_KEYS: Record<string, StoreSettingsStore> = { chromeItemId: "chrome", edgeProductId: "edge", firefoxAddonGuid: "firefox", appStoreId: "safari" };

/* @invariant THE CHROME IDS ARE READ BY THE PLATFORM'S ONE RULE. The rule
 * lives in the platform's contracts (registry/stores/chrome-ids.ts), which
 * this public package cannot import, so it is mirrored here to the letter
 * and a change there is a change here. An item id is 32 letters a to p. A
 * publisher id is the dashboard's token and never an item id: both sit side
 * by side in the dashboard address, and the item id in the publisher field
 * sends every upload to a publisher that does not exist. The address is read
 * only on chrome.google.com, with or without the scheme and the /u/<n>/
 * account segment, as the two segments after /devconsole/. An item id typed
 * in capitals is lowered first, so what is sent is always the platform's
 * shape, and what the platform refuses is refused here, before anything is
 * sent (ledger 810).
 */
const CHROME_ITEM_ID = /^[a-p]{32}$/;
const CHROME_PUBLISHER_ID = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?$/;
const CHROME_DASHBOARD_ADDRESS = /^(?:https?:\/\/)?chrome\.google\.com\/(?:u\/\d+\/)?webstore\/devconsole\/([^/?#\s]+)(?:\/([^/?#\s]+))?(?:[/?#].*)?$/i;

const isChromePublisherId = (value: string): boolean => CHROME_PUBLISHER_ID.test(value) && !CHROME_ITEM_ID.test(value);

function readChromeDashboardAddress(value: string): { publisherId: string; itemId: string } | null {
  const match = CHROME_DASHBOARD_ADDRESS.exec(value.trim());

  return match ? { publisherId: match[1] ?? "", itemId: match[2] ?? "" } : null;
}

const CHROME_DASHBOARD_FORM = composedDashboardUrl("https://chrome.google.com/webstore/devconsole/<publisherId>/<itemId>/edit");
const EDGE_PRODUCT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AMO_GUID = /^(?:\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}|[a-z0-9._-]*@[a-z0-9._-]+)$/i;
const APP_STORE_ID = /^[1-9]\d{5,14}$/;
const BUNDLE_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const AMO_GUID_RULING = "A Firefox Add-ons slug or numeric id does not identify the add-on to Mozilla's blocklist.";

const CONSOLE_ONLY_KEYS = new Set([
  "storeId",
  "storeUrl",
  "appAppleId",
  "deployPercentage",
  "reviewExemption",
  "dryRun",
  "skipPublish",
  "stagedPublish",
  "publishAfter",
]);

const CREDENTIAL_KEY = /secret|token|password|credential|issuer|key|client|json|p8|pem|cert|account|oauth|refresh/i;

export const PATCH_KEYS = ["enabled", "dryRun", "skipPublish", "stagedPublish", "publishAfter", "releaseChannel", "sourceArchive", "storeId", "bundleId", "firstSubmitted", "storeUrl", "publisherId", "dashboardPasted", "versionSource", ...BETA_REVIEW_CONTACT_KEYS] as const;

export type StoreSettingsPatch = Partial<Record<(typeof PATCH_KEYS)[number], boolean | string | null>>;

export const CREDENTIAL_LABELS: Record<StoreSettingsStore, string> = {
  chrome: "the Chrome Web Store connection (Connect Chrome Web Store; Google asks for one click)",
  firefox: `the JWT issuer and the JWT secret, as the console form labels them, issued once at ${AMO_API_KEY_PAGE}`,
  edge: "the Publish API Client ID, the Publish API key and the Product ID (GUID) from Partner Center, as the console form labels them",
  safari: "the App Store Connect issuer ID, the App Store Connect key ID and the App Store Connect private key (.p8), as the console form labels them",
};

export function isStoreSettingsStore(value: string): value is StoreSettingsStore {
  return (STORE_SETTINGS_STORES as readonly string[]).includes(value);
}

/* @invariant A MODE ID IS WRITTEN AS THE FIELDS THE PLATFORM READS IT FROM.
 * The platform derives a store's submission mode from saved booleans (Chrome
 * dryRun, skipPublish and stagedPublish; Edge and Safari publishAfter;
 * Firefox releaseChannel), in a fixed order of precedence, and never stores
 * the mode id itself. Each id here writes every field that order consults, so
 * the id the preflight answers afterwards is the id that was asked for and no
 * leftover boolean from an earlier mode changes the reading. Safari review
 * (ledger 324) is the saved publishAfter: the version approval of a submit
 * then also carries the line that sends the TestFlight build to App Review,
 * which is why the platform keeps that write on the approve page.
 */
export function modeToPatch(store: StoreSettingsStore, mode: string): StoreSettingsPatch {
  if (mode === "dry-run") return { dryRun: true };

  if (store === "chrome") {
    if (mode === "draft") return { dryRun: false, skipPublish: true, stagedPublish: false };
    if (mode === "public") return { dryRun: false, skipPublish: false, stagedPublish: false };
    if (mode === "staged") return { dryRun: false, skipPublish: null, stagedPublish: true };

    return { dryRun: false, skipPublish: null, stagedPublish: false };
  }

  if (store === "edge" || store === "safari") return { dryRun: false, publishAfter: mode === "review" };

  return { dryRun: false, releaseChannel: mode };
}

export type StoreSettingsRead =
  | { patch: StoreSettingsPatch; requested: Row; warnings?: string[] }
  | { problem: string }
  | { credential: string[] };

function nativeIdKey(store: StoreSettingsStore): string {
  return Object.keys(ID_KEYS).find((name) => ID_KEYS[name] === store) ?? "";
}

function aliasStoreId(store: StoreSettingsStore, raw: Row): { raw: Row; warning?: string } {
  if (!("storeId" in raw)) return { raw };

  const key = nativeIdKey(store);
  const value = text(raw.storeId);
  const read = readStoreId(store, { [key]: value });

  if (!value || !read || "problem" in read) return { raw };
  if (key in raw && text(raw[key]) !== value) return { raw };

  const rest: Row = { ...raw, [key]: raw[key] ?? value };
  delete rest.storeId;

  return {
    raw: rest,
    warning: `storeSettings.storeId was read as ${key}, the ${store} listing id; pass ${key} next time.`,
  };
}

export function readStoreSettingsChange(store: StoreSettingsStore, given: unknown): StoreSettingsRead {
  if (!isRow(given) || Object.keys(given).length === 0) {
    return { problem: `storeSettings must name at least one of ${STORE_SETTING_KEYS.join(", ")}, such as { "enabled": true }.` };
  }

  const { raw, warning } = aliasStoreId(store, given);
  const read = readStoreSettingsRow(store, raw);

  return warning && "patch" in read ? { ...read, warnings: [warning] } : read;
}

function readStoreSettingsRow(store: StoreSettingsStore, raw: Row): StoreSettingsRead {

  const credential = Object.keys(raw).filter((key) => !(STORE_SETTING_KEYS as readonly string[]).includes(key) && CREDENTIAL_KEY.test(key));
  if (credential.length) return { credential };

  const consoleOnly = Object.keys(raw).filter((key) => CONSOLE_ONLY_KEYS.has(key) && !(key === "storeUrl" && (store === "edge" || store === "chrome")));

  if (consoleOnly.length) {
    return {
      problem: `storeSettings has ${consoleOnly.map((k) => `"${k}"`).join(", ")}, which is a raw platform field; a listing id goes in as chromeItemId, edgeProductId, firefoxAddonGuid or appStoreId, the Safari bundle id as bundleId, the Edge Add-ons listing as storeUrl on edge, the Chrome publisher id as publisherId or the item's dashboard address as storeUrl on chrome, and other store URLs and the rest stay a person at a keyboard in the console store settings. Use ${STORE_SETTING_KEYS.join(", ")}.`,
    };
  }

  const unknown = Object.keys(raw).filter((key) => !(STORE_SETTING_KEYS as readonly string[]).includes(key));
  const releaseKey = store === "safari" ? unknown.find((key) => SAFARI_RELEASE_KEYS.has(key.toLowerCase())) : undefined;

  if (releaseKey) {
    return { problem: `storeSettings has "${releaseKey}", which is not a store setting. ${SAFARI_RELEASE_LINE_SENTENCE} Use ${STORE_SETTING_KEYS.join(", ")}.` };
  }

  if (unknown.length) {
    return { problem: `storeSettings has ${unknown.map((k) => `"${k}"`).join(", ")}, which is not a store setting; use ${STORE_SETTING_KEYS.join(", ")}.` };
  }

  const firefoxOnly = Object.keys(raw).filter((key) => FIREFOX_ONLY_KEYS.has(key));

  if (store !== "firefox" && firefoxOnly.length) {
    return { problem: `${firefoxOnly.map((k) => `"${k}"`).join(", ")} is a Firefox store setting; ${store} does not have it.` };
  }

  if (store !== "safari" && "bundleId" in raw) {
    return { problem: `"bundleId" is a safari store setting; ${store} does not have it.` };
  }

  if (store !== "edge" && store !== "chrome" && "firstSubmitted" in raw) {
    return { problem: `"firstSubmitted" is an edge or chrome store setting; ${store} does not have it.` };
  }

  if (store !== "chrome" && "dashboardPasted" in raw) {
    return { problem: `"dashboardPasted" is a chrome store setting; ${store} does not have it.` };
  }

  if (store !== "chrome" && "publisherId" in raw) {
    return { problem: `"publisherId" is a chrome store setting; ${store} does not have it.` };
  }

  const foreignId = Object.keys(raw).filter((key) => key in ID_KEYS && ID_KEYS[key] !== store);

  if (foreignId.length) {
    return { problem: `${foreignId.map((k) => `"${k}"`).join(", ")} is a store setting for ${ID_KEYS[foreignId[0]!]}; ${store} does not have it.` };
  }

  const patch: StoreSettingsPatch = {};
  const requested: Row = {};
  const id = readStoreId(store, raw);

  if (id && "problem" in id) return id;

  if (id) {
    patch.storeId = id.storeId;
    requested[id.key] = id.storeId;
  }

  if ("publisherId" in raw) {
    const publisherId = readChromePublisherId(raw.publisherId);

    if (!publisherId) {
      return { problem: `publisherId must be the Chrome Web Store publisher id, the token after /devconsole/ in the item's dashboard address (${CHROME_DASHBOARD_FORM}), or that address itself; got "${text(raw.publisherId)}".` };
    }

    patch.publisherId = publisherId;
    requested.publisherId = publisherId;
  }

  if (store === "chrome" && "storeUrl" in raw) {
    const address = readChromeDashboardAddress(text(raw.storeUrl));
    const publisherId = address && isChromePublisherId(address.publisherId) ? address.publisherId : "";
    const itemId = address?.itemId.toLowerCase() ?? "";

    if (!address || !publisherId || !CHROME_ITEM_ID.test(itemId)) {
      return { problem: `storeSettings.storeUrl for chrome must be the item's address (${CHROME_DASHBOARD_FORM}), which names the publisher id and the item id together; got "${text(raw.storeUrl)}". ${savedBy("chrome", "the item")}` };
    }

    if (patch.storeId && patch.storeId !== itemId) {
      return { problem: `storeSettings.storeUrl names item ${itemId} and chromeItemId names ${patch.storeId}; pass one of them.` };
    }

    if (patch.publisherId && patch.publisherId !== publisherId) {
      return { problem: `storeSettings.storeUrl names publisher ${publisherId} and publisherId names ${patch.publisherId}; pass one of them.` };
    }

    patch.storeId = itemId;
    patch.publisherId = publisherId;
    requested.chromeItemId = patch.storeId;
    requested.publisherId = publisherId;
  }

  if ("bundleId" in raw) {
    const bundleId = text(raw.bundleId);

    if (!BUNDLE_ID.test(bundleId)) {
      return { problem: `bundleId must be a reverse-DNS identifier with two or more labels of letters, digits and hyphens, under a domain your Apple team controls, such as com.yourcompany.yourextension, never dev.extension.*, dev.extensionjs.*, js.extension.*, land.extension.* or center.extension.* (only the extensiondev workspace may use dev.extension.*); got "${bundleId}".` };
    }

    patch.bundleId = bundleId;
    requested.bundleId = bundleId;
  }

  /* @invariant THE TESTFLIGHT BETA REVIEW CONTACT IS A SAFARI SETTING, CHECKED
   * BY THE PLATFORM'S RULE AND NEVER REPEATED (ledger 1756). The name, email
   * and phone Apple asks for before an external beta review live in the
   * Safari store settings, so saving them pushes nothing to the App Store
   * listing. Each is one line, the email has an email's shape and the phone
   * is E.164, the form App Store Connect takes; "" clears a field. A refusal
   * names the field and the rule, never the value, and the answer's
   * storeSettings echo says "saved" or "cleared" in place of the value.
   */
  for (const key of BETA_REVIEW_CONTACT_KEYS) {
    if (!(key in raw)) continue;

    if (store !== "safari") return { problem: `"${key}" is a safari store setting; ${store} does not have it.` };
    if (typeof raw[key] !== "string") return { problem: `storeSettings.${key} must be a string.` };

    const value = text(raw[key]);

    if (/[\r\n]/.test(value) || value.length > BETA_REVIEW_CONTACT_LIMITS[key]) {
      return { problem: `storeSettings.${key} must be one line of at most ${BETA_REVIEW_CONTACT_LIMITS[key]} characters.` };
    }

    if (value && key === "betaReviewContactEmail" && !EMAIL_SHAPE.test(value)) return { problem: "storeSettings.betaReviewContactEmail must be an email address." };

    if (value && key === "betaReviewContactPhone" && !E164_PHONE.test(value)) {
      return { problem: "storeSettings.betaReviewContactPhone must be an E.164 phone number: a plus, the country code and the digits, for example +5511999999999." };
    }

    patch[key] = value;
    requested[key] = value ? "saved" : "cleared";
  }

  if ("enabled" in raw) {
    if (typeof raw.enabled !== "boolean") return { problem: "storeSettings.enabled must be true or false." };

    patch.enabled = raw.enabled;
    requested.enabled = raw.enabled;
  }

  /* @invariant THE FIRST-SUBMISSION WORD IS THE OWNER'S, SENT AS IS.
   * `firstSubmitted: true` says the Edge or Chrome item was first submitted
   * by hand in its dashboard (ledger 1933 for Chrome); the platform stamps
   * the time itself and `false` withdraws it. A plain owner write through
   * the same store config route, never a date from here.
   */
  if ("firstSubmitted" in raw) {
    if (typeof raw.firstSubmitted !== "boolean") return { problem: "storeSettings.firstSubmitted must be true or false." };

    patch.firstSubmitted = raw.firstSubmitted;
    requested.firstSubmitted = raw.firstSubmitted;
  }

  /* @invariant THE CHROME DASHBOARD PASTE WORD IS THE OWNER'S, SENT AS IS.
   * `dashboardPasted: true` says every field only the item's dashboard takes
   * was pasted there (the console card's "Pasted in the Chrome dashboard"
   * switch), which lifts the platform's one refusal of a first Chrome review;
   * the platform stamps the time and `false` withdraws it.
   */
  if ("dashboardPasted" in raw) {
    if (typeof raw.dashboardPasted !== "boolean") return { problem: "storeSettings.dashboardPasted must be true or false." };

    patch.dashboardPasted = raw.dashboardPasted;
    requested.dashboardPasted = raw.dashboardPasted;
  }

  /* @invariant THE EDGE LISTING URL IS SENT AS THE CRX ID LINK OR NOT AT ALL.
   * Edge Add-ons search may not list a new product for days, so the owner's
   * listing URL is how the platform learns the crx id; it goes as the
   * canonical `/addons/detail/<crxId>` link (the platform keys it the same
   * way), an empty string clears it, and a link without a crx id (the
   * Partner Center product id answers 404 there) is refused before anything
   * is sent.
   */
  if (store === "edge" && "storeUrl" in raw) {
    const value = text(raw.storeUrl);
    const listing = edgeListingUrlOf(value);

    if (typeof raw.storeUrl !== "string" || (value && !listing)) {
      return { problem: `storeSettings.storeUrl must be the Edge Add-ons listing URL that ends in the 32-letter crx id (https://microsoftedge.microsoft.com/addons/detail/<slug>/<crxId> or .../detail/<crxId>), or "" to clear it; got "${value}".` };
    }

    patch.storeUrl = listing;
    requested.storeUrl = listing;
  }

  const mode = "submissionMode" in raw ? text(raw.submissionMode).toLowerCase() : "";

  if ("submissionMode" in raw) {
    if (!SUBMISSION_MODE_IDS[store].includes(mode)) {
      return { problem: `storeSettings.submissionMode for ${store} must be one of ${SUBMISSION_MODE_IDS[store].join(", ")}; got "${text(raw.submissionMode)}".` };
    }

    Object.assign(patch, modeToPatch(store, mode));
    requested.submissionMode = mode;
  }

  if ("releaseChannel" in raw) {
    const channel = text(raw.releaseChannel).toLowerCase();

    if (channel !== "listed" && channel !== "unlisted") {
      return { problem: `storeSettings.releaseChannel must be listed or unlisted; got "${text(raw.releaseChannel)}".` };
    }

    if (mode && mode !== "dry-run" && mode !== channel) {
      return { problem: `storeSettings.releaseChannel "${channel}" and submissionMode "${mode}" name different Firefox channels; pass one of them.` };
    }

    patch.releaseChannel = channel;
    requested.releaseChannel = channel;
  }

  if ("sourceArchive" in raw) {
    const archive = text(raw.sourceArchive).toLowerCase();

    if (!SOURCE_ARCHIVE_KINDS.includes(archive)) {
      return { problem: `storeSettings.sourceArchive must be repository, project or none; got "${text(raw.sourceArchive)}".` };
    }

    patch.sourceArchive = archive;
    requested.sourceArchive = archive;
  }

  /* @invariant THE VERSION SOURCE IS THE PROJECT'S, WHICHEVER STORE CARRIES
   * IT. "platform" adds the platform's build number to the manifest version
   * each store receives and "repo" sends the manifest version as built; the
   * platform keeps one value for every store of the project, takes it inside
   * the patch of the store this call names, and keeps a change to it on the
   * approve page.
   */
  if ("versionSource" in raw) {
    const source = text(raw.versionSource).toLowerCase();

    if (source !== "platform" && source !== "repo") {
      return { problem: `storeSettings.versionSource must be platform or repo; got "${text(raw.versionSource)}".` };
    }

    patch.versionSource = source;
    requested.versionSource = source;
  }

  return { patch, requested };
}

/* @invariant A LISTING ID IS CHECKED IN THE STORE'S OWN TERMS BEFORE IT IS
 * SENT, AND A FIREFOX SLUG IS REFUSED BY RULING. Chrome takes the 32-letter
 * item id or the dashboard address the console's own field parses it from;
 * Edge takes the Product ID GUID Partner Center shows; Firefox takes only an
 * add-on GUID (name@example.com or {uuid}), never an AMO slug or numeric id,
 * which does not identify the add-on to Mozilla's blocklist; Safari takes the
 * app record's numeric App Store id (ledger 159). Each goes to the platform
 * as that store's storeId, a plain write under an owner's token, beside the
 * Safari bundleId, the project's own identifier (ledger 155). The Chrome
 * publisher id sits in the same dashboard address as the item id and the
 * preflight blocks on it, so chrome takes it as publisherId, or both ids at
 * once from the address as storeUrl (ledger 317); other store URLs stay in
 * the console.
 */
function readChromePublisherId(value: unknown): string {
  const given = text(value);
  if (isChromePublisherId(given)) return given;

  const fromAddress = readChromeDashboardAddress(given)?.publisherId ?? "";

  return isChromePublisherId(fromAddress) ? fromAddress : "";
}

function savedBy(store: string, what: string): string {
  return `extension_submit {action: "first-submission", store: "${store}"} saves ${what} on the project by itself.`;
}

function readStoreId(store: StoreSettingsStore, raw: Row): { key: string; storeId: string } | { problem: string } | null {
  const key = Object.keys(ID_KEYS).find((name) => name in raw && ID_KEYS[name] === store);
  if (!key) return null;

  const value = text(raw[key]);

  if (store === "chrome") {
    const bare = (readChromeDashboardAddress(value)?.itemId ?? value).toLowerCase();

    return CHROME_ITEM_ID.test(bare)
      ? { key, storeId: bare }
      : { problem: `chromeItemId must be the item's 32-letter id, or the item's address (chrome.google.com/webstore/devconsole/<publisher>/<item>); got "${value}". ${savedBy("chrome", "the item")}` };
  }

  if (store === "edge") {
    return EDGE_PRODUCT_ID.test(value)
      ? { key, storeId: value.toLowerCase() }
      : { problem: `edgeProductId must be the Product ID GUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx); got "${value}". ${savedBy("edge", "the Product ID")}` };
  }

  if (store === "safari") {
    return APP_STORE_ID.test(value)
      ? { key, storeId: value }
      : { problem: `appStoreId must be the App Store id of the app record, its 6 to 15 digit Apple ID; got "${value}". ${savedBy("safari", "the Apple ID")}` };
  }

  return value.length <= 255 && AMO_GUID.test(value)
    ? { key, storeId: value }
    : { problem: `firefoxAddonGuid "${value}" is not a Firefox add-on GUID. Enter the GUID from your manifest's browser_specific_settings.gecko.id, in the form name@example.com or {xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}. ${AMO_GUID_RULING}` };
}

/* @invariant THE CLIENT HASHES THE BYTES THE SERVER HASHES. The approval is
 * a sha256 over {store, settings} with the settings keys in the order
 * enabled, dryRun, skipPublish, stagedPublish, publishAfter, releaseChannel,
 * sourceArchive, storeId, bundleId, firstSubmitted, storeUrl, publisherId,
 * dashboardPasted, versionSource, betaReviewContactName,
 * betaReviewContactEmail, betaReviewContactPhone, only the keys the patch carries, rendered with JSON.stringify. A digest that differs from the platform's asks a human to
 * approve a change that can never run, so it is refused instead.
 */
export function storeSettingsDigest(store: StoreSettingsStore, patch: StoreSettingsPatch): string {
  const settings: Row = {};

  for (const key of PATCH_KEYS) {
    if (key in patch) settings[key] = patch[key];
  }

  return crypto.createHash("sha256").update(JSON.stringify({ store, settings })).digest("hex");
}

export function requestedLines(store: StoreSettingsStore, requested: Row): string[] {
  return Object.entries(requested).map(([key, value]) => `${key === "versionSource" ? "stores" : store}.${key}: ${JSON.stringify(value)}`);
}
