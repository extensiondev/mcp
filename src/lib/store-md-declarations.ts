// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CHROME_WEB_STORE_FAMILY } from "./browser-family";

export const LISTING_STORES = ["chrome", "firefox", "edge", "safari"] as const;

export type ListingStore = (typeof LISTING_STORES)[number];

export function listingStoreOf(browser: string): ListingStore | null {
  const store = CHROME_WEB_STORE_FAMILY.has(browser) ? "chrome" : browser;

  return (LISTING_STORES as readonly string[]).includes(store) ? (store as ListingStore) : null;
}

export const LISTING_TEXT_LIMITS = {
  title: 100,
  appStoreName: 30,
  subtitle: 30,
  shortDescription: 250,
  fullDescription: 16_000,
  supportEmail: 200,
  privacyPolicyUrl: 2_000,
  homepageUrl: 2_000,
  license: 100,
  singlePurpose: 1_000,
  reviewerNotes: 8_000,
  releaseNotes: 8_000,
  certificationNotes: 8_000,
  reviewContactName: 100,
  reviewContactEmail: 200,
  reviewContactPhone: 20,
  supportUrl: 2_000,
  visibility: 100,
  releaseMode: 100,
  copyright: 200,
} as const;

export type ListingTextField = keyof typeof LISTING_TEXT_LIMITS;

export const SEARCH_TERMS_JOINED_LIMITS: Partial<Record<ListingStore, number>> = { safari: 100 };

export const LISTING_LIST_LIMITS = {
  categories: { items: 5, each: 100 },
  searchTerms: { items: 16, each: 100 },
  permissionJustifications: { items: 50, permission: 200, justification: 1_000 },
} as const;

export const LISTING_TEXT_FIELDS = Object.keys(LISTING_TEXT_LIMITS) as ListingTextField[];

export type PermissionJustification = { permission: string; justification: string };

export type ListingText = Partial<Record<ListingTextField, string>> & {
  categories?: string[];
  searchTerms?: string[];
  permissionJustifications?: PermissionJustification[];
};

export type ListingField = keyof ListingText;

export const LISTING_SECTION = "## Listing";

export const LOCALE_FIELDS = ["title", "shortDescription", "fullDescription"] as const;

export type LocaleField = (typeof LOCALE_FIELDS)[number];

export type LocaleText = Partial<Record<LocaleField, string>>;

export const localeSection = (locale: string): string => `${LISTING_SECTION} (${locale})`;

const LOCALE_TAG = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i;

export function normalizeLocale(raw: string): string | null {
  const tag = raw.trim();
  if (!LOCALE_TAG.test(tag)) return null;

  const [language = "", ...rest] = tag.split(/[-_]/);
  const parts = rest.map((part) => (/^[a-z]{4}$/i.test(part) ? part[0]!.toUpperCase() + part.slice(1).toLowerCase() : /^(?:[a-z]{2}|\d{3})$/i.test(part) ? part.toUpperCase() : part.toLowerCase()));

  return [language.toLowerCase(), ...parts].join("-");
}

export const PRIVACY_SECTION = "## Privacy and data use";

export const STORE_SECTIONS: Record<ListingStore, string> = {
  chrome: "## Chrome Web Store",
  firefox: "## Firefox Add-ons",
  edge: "## Edge Add-ons",
  safari: "## Safari",
};

/* @invariant A STORE.md IN ANOTHER FORMAT IS THE AUTHOR'S OWN FILE. A
 * ported repo can carry its own STORE.md, a release checklist with none of
 * this format's headings. Nothing is read from it and no answer asks to
 * write listing lines into it (ledger 2114).
 */
export function storeMdInOurFormat(content: string): boolean {
  if (/^# +store metadata\s*$/im.test(content)) return true;

  return [...content.matchAll(/^## +(.+)$/gm)].some(([, heading]) => /^(listing|privacy)/i.test(heading!.trim()) || classifyStore(heading!).length > 0);
}

export function classifyStore(text: string): ListingStore[] {
  const lower = text.toLowerCase();
  const found: ListingStore[] = [];

  if (/\bchrome\b|chrome-web-store/.test(lower)) found.push("chrome");
  if (/\bfirefox\b|\bamo\b/.test(lower)) found.push("firefox");
  if (/\bedge\b/.test(lower)) found.push("edge");
  if (/\bsafari\b|app store/.test(lower)) found.push("safari");

  return found;
}

export const STORE_OWN_LINES: Partial<Record<ListingStore, ListingField[]>> = {
  safari: ["appStoreName", "reviewContactName", "reviewContactEmail", "reviewContactPhone", "releaseMode", "copyright"],
  chrome: ["visibility"],
  firefox: ["license"],
};

export const STORE_FIELDS: Record<ListingStore, ListingField[]> = {
  chrome: ["title", "shortDescription", "fullDescription", "categories", "supportEmail", "privacyPolicyUrl", "homepageUrl", "singlePurpose", "permissionJustifications", "visibility"],
  firefox: ["title", "shortDescription", "fullDescription", "categories", "supportEmail", "privacyPolicyUrl", "homepageUrl", "license", "reviewerNotes", "releaseNotes"],
  edge: ["title", "shortDescription", "fullDescription", "categories", "searchTerms", "supportEmail", "privacyPolicyUrl", "homepageUrl", "singlePurpose", "permissionJustifications", "certificationNotes"],
  safari: ["title", "appStoreName", "subtitle", "shortDescription", "fullDescription", "categories", "searchTerms", "supportEmail", "privacyPolicyUrl", "homepageUrl", "reviewerNotes", "reviewContactName", "reviewContactEmail", "reviewContactPhone", "supportUrl", "releaseMode", "copyright"],
};

export const EDGE_FIELDS_READ_FROM_CHROME: ListingField[] = ["singlePurpose", "permissionJustifications"];

export type BulletField = Exclude<ListingField, "permissionJustifications">;

export interface BulletKey {
  field: BulletField;
  line: string;
  pattern: RegExp;
}

export const BULLET_KEYS: BulletKey[] = [
  { field: "title", line: "Name", pattern: /^(name|title)$/ },
  { field: "appStoreName", line: "App Store name", pattern: /^app store name$/ },
  { field: "subtitle", line: "Subtitle", pattern: /^subtitle$/ },
  { field: "shortDescription", line: "Summary", pattern: /^(summary|short description)$/ },
  { field: "fullDescription", line: "Description", pattern: /^(description|long description|full description)$/ },
  { field: "categories", line: "Category", pattern: /^categor(y|ies)$/ },
  { field: "supportEmail", line: "Support email", pattern: /^support email$/ },
  { field: "privacyPolicyUrl", line: "Privacy policy URL", pattern: /^privacy policy( url)?$/ },
  { field: "homepageUrl", line: "Homepage", pattern: /^(homepage|website|homepage url)$/ },
  { field: "supportUrl", line: "Support URL", pattern: /^support (url|page|website)$/ },
  { field: "license", line: "License", pattern: /^license$/ },
  { field: "searchTerms", line: "Search terms", pattern: /^(search terms|keywords|tags)$/ },
  { field: "reviewContactName", line: "Review contact name", pattern: /^(app review contact name|review contact name|contact name)$/ },
  { field: "reviewContactEmail", line: "Review contact email", pattern: /^(app review contact email|review contact email|contact email)$/ },
  { field: "reviewContactPhone", line: "Review contact phone", pattern: /^(app review contact phone|review contact phone|contact phone)$/ },
  { field: "visibility", line: "Visibility", pattern: /^visibility$/ },
  { field: "releaseMode", line: "Release", pattern: /^(release|release type|version release)$/ },
  { field: "copyright", line: "Copyright", pattern: /^copyright$/ },
];

export interface SubsectionKey {
  field: ListingField;
  heading: string;
  prefix: string;
}

export const SUBSECTION_KEYS: SubsectionKey[] = [
  { field: "singlePurpose", heading: "### Single purpose", prefix: "single purpose" },
  { field: "permissionJustifications", heading: "### Permissions justification", prefix: "permission" },
  { field: "reviewerNotes", heading: "### Reviewer notes", prefix: "reviewer notes" },
  { field: "releaseNotes", heading: "### Release notes", prefix: "release notes" },
  { field: "certificationNotes", heading: "### Certification notes", prefix: "certification notes" },
];
