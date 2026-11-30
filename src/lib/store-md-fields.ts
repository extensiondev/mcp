// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  BULLET_KEYS,
  EDGE_FIELDS_READ_FROM_CHROME,
  LISTING_LIST_LIMITS,
  LISTING_SECTION,
  LISTING_TEXT_LIMITS,
  PRIVACY_SECTION,
  SEARCH_TERMS_JOINED_LIMITS,
  STORE_FIELDS,
  STORE_OWN_LINES,
  STORE_SECTIONS,
  SUBSECTION_KEYS,
  type ListingField,
  type ListingStore,
  type ListingTextField,
} from "./store-md-declarations";
import { HOST_BULLET_EXAMPLE, STORE_OWN_LINES_PLACE } from "./store-md-bullets";

import type { LocalListing } from "./store-listing-local";

export type StoreMdField = ListingField;

export interface StoreMdFieldRow {
  field: StoreMdField;
  line: string;
  section: string;
  alsoRead: string[];
  limit: string;
}

export interface StoreMdFieldHome {
  section: string;
  alsoRead: string[];
}

export function storeMdLineOf(field: StoreMdField): string {
  const bullet = BULLET_KEYS.find((key) => key.field === field);
  if (bullet) return `- ${bullet.line}:`;

  return SUBSECTION_KEYS.find((key) => key.field === field)?.heading ?? `- ${field}:`;
}

/* @invariant THE TABLE IS THE PARSER'S OWN DECLARATION, READ BACK. Every row
 * here is derived from the lists parseStoreMdListing matches against, never
 * typed beside them: the line label from BULLET_KEYS or SUBSECTION_KEYS, the
 * stores from STORE_FIELDS, the limits from LISTING_TEXT_LIMITS and
 * LISTING_LIST_LIMITS, and the section from the same rules the reader
 * applies (a "###" field lives in its store's section, the privacy policy URL
 * in "## Privacy and data use" and is also read under "## Listing" or a
 * store section, the App Store's review contact lines in "## Safari" and
 * also under "## Listing", every other bullet, "- Category:" included, in
 * "## Listing" and also in the store's own section; Edge's single purpose
 * and permission justifications in "## Edge Add-ons" and also under
 * "## Chrome Web Store", since Partner Center asks the same text Chrome
 * takes, ledger 412). A field
 * the reader learns to take appears here the same hour, and the platform's
 * requirements name the same labels in satisfiedBy "store-md: <line>", so
 * both sides read one table. Screenshots have no row: STORE.md carries no
 * image, and the listing record takes them through sync-listing.
 */
export function storeMdSectionOf(field: StoreMdField, store: ListingStore): StoreMdFieldHome {
  if (store === "edge" && EDGE_FIELDS_READ_FROM_CHROME.includes(field)) return { section: STORE_SECTIONS.edge, alsoRead: [STORE_SECTIONS.chrome] };
  if (SUBSECTION_KEYS.some((key) => key.field === field)) return { section: STORE_SECTIONS[store], alsoRead: [] };
  if (field === "privacyPolicyUrl") return { section: PRIVACY_SECTION, alsoRead: [LISTING_SECTION, STORE_SECTIONS[store]] };
  if (field === "categories") return { section: LISTING_SECTION, alsoRead: [STORE_SECTIONS[store]] };
  if (STORE_OWN_LINES[store]?.includes(field)) return { section: STORE_SECTIONS[store], alsoRead: [LISTING_SECTION] };

  return { section: LISTING_SECTION, alsoRead: [STORE_SECTIONS[store]] };
}

const count = (n: number): string => n.toLocaleString("en-US");

function limitOf(field: StoreMdField, store: ListingStore): string {
  if (field === "categories") {
    const limits = LISTING_LIST_LIMITS.categories;

    return `up to ${limits.items} names of ${limits.each} characters each; one name for every store, \`<name> (Chrome), <name> (Firefox)\` per store, \`<name> (Chrome: <name>, Safari: <name>)\` with the stores that differ, or \`- Category: <name>\` under \`${STORE_SECTIONS[store]}\` for that store alone`;
  }

  if (field === "searchTerms") {
    const limits = LISTING_LIST_LIMITS.searchTerms;
    const joined = SEARCH_TERMS_JOINED_LIMITS[store];

    return `a comma list, up to ${limits.items} terms of ${limits.each} characters each${joined ? `, ${joined} characters joined by commas` : ""}`;
  }

  if (field === "permissionJustifications") {
    const limits = LISTING_LIST_LIMITS.permissionJustifications;

    return `one \`- <permission>: <reason>\` bullet each, a host pattern keyed as the manifest spells it (${HOST_BULLET_EXAMPLE}), up to ${limits.items}; a permission up to ${limits.permission} characters, a reason up to ${count(limits.justification)}`;
  }

  if (field === "visibility") return `public, unlisted or private (trusted testers), ${STORE_OWN_LINES_PLACE}; unlisted, the least public, when the line is absent`;

  if (field === "license") return `up to ${count(LISTING_TEXT_LIMITS.license)} characters, asked only when a Firefox version goes to the listed audience, because Firefox Add-ons refuses a listed version without one, and never otherwise`;

  if (field === "releaseMode") return "manual or after approval, under `## Safari`: whether Apple's approval may publish the App Store version at once; manual, the least public, when the line is absent: the review act sets the App Store version to manual release before sending it, or to release automatically after approval when the line says after approval, and the preflight warns on what App Store Connect holds now";

  const chars = `up to ${count(LISTING_TEXT_LIMITS[field as ListingTextField])} characters`;

  if (/Url$/.test(field)) return `an http or https URL, ${chars}`;
  if (field === "supportEmail" || field === "reviewContactEmail") return `an email address, ${chars}`;
  if (field === "reviewContactPhone") return `an E.164 phone number, ${chars}`;
  if (field === "copyright") return `the year and the rights holder, for example 2026 Example, Inc., ${chars}`;
  if (field === "fullDescription") return `paragraphs indented below the bullet, ${chars}`;

  return chars;
}

export function storeMdFieldRows(store: ListingStore): StoreMdFieldRow[] {
  return STORE_FIELDS[store].map((field) => ({
    field,
    line: storeMdLineOf(field),
    ...storeMdSectionOf(field, store),
    limit: limitOf(field, store),
  }));
}

export interface StoreMdLineNotFound {
  field: StoreMdField;
  line: string;
  section: string;
}

/* @invariant A MISS IS NAMED BY THE LINE LOOKED FOR, NEVER BY THE FIELD. The
 * sync answers the exact STORE.md lines it read for and did not find, each
 * with the section the table gives it, so the author adds "- Category:"
 * under "## Listing" instead of guessing what "categories" means. A line that
 * is there and could not be taken is already in skipped with its reason and
 * is not repeated here, and screenshots are never a line here, since STORE.md
 * carries none. "- App Store name:" is
 * missed only when the Name it stands in for is absent or over the App
 * Store's limit, since a Name that fits is the name the record keeps
 * (ledger 158).
 */
function nameFitsTheAppStore(title: unknown): boolean {
  const name = typeof title === "string" ? title.trim() : "";

  return Boolean(name) && name.length <= LISTING_TEXT_LIMITS.appStoreName;
}

export function linesNotFound(local: LocalListing): StoreMdLineNotFound[] {
  const listing = local.patch.listing as Record<string, unknown>;
  const missing: StoreMdLineNotFound[] = [];

  for (const field of STORE_FIELDS[local.store]) {
    if (listing[field] !== undefined || local.unread[field]) continue;
    if (field === "appStoreName" && nameFitsTheAppStore(listing.title)) continue;

    missing.push({ field, line: storeMdLineOf(field), section: storeMdSectionOf(field, local.store).section });
  }

  return missing;
}
