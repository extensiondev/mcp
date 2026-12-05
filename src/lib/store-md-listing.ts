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
  LISTING_TEXT_LIMITS,
  STORE_FIELDS,
  STORE_SECTIONS,
  SUBSECTION_KEYS,
  type ListingField,
  type ListingStore,
  type ListingText,
} from "./store-md-declarations";
import { chromeCategoryRefusal, resolveStoreCategories, storesNamingACategory, type CategoryRead } from "./store-categories";
import { bounded, type OverLimitMeasure } from "./store-md-bounded";
import { bulletLine, storeOwnLinesBody } from "./store-md-bullets";
import { justificationBullets, justifyInto, type JustificationBullet, type ManifestRequests } from "./store-md-justifications";
import { safariTitle } from "./store-md-safari-title";
import { screenshotFilesListed } from "./store-md-screenshots";
import { stripHtmlComments } from "./html-comments";
import { isLocaleHeading, localeSections, type LocaleSections } from "./store-md-locale-sections";

export * from "./store-md-declarations";

export interface StoreMdPrivacy {
  section: string;
  attested: boolean | null;
}

export interface StoreMdListing {
  shared: ListingText;
  categoriesByStore: Partial<Record<ListingStore, string[]>>;
  categoryOverrides: Partial<Record<ListingStore, string[]>>;
  overrides: Partial<Record<ListingStore, ListingText>>;
  stores: Partial<Record<ListingStore, ListingText>>;
  privacy: StoreMdPrivacy;
  lines: Partial<Record<ListingField, string>>;
  locales: LocaleSections;
  placeholders?: Partial<Record<ListingField, string>>;
  screenshotsLine?: string;
  screenshotFiles?: number;
  screenshotPaths?: string[];
  justificationBullets?: Partial<Record<ListingStore, JustificationBullet[]>>;
  justificationProse?: Partial<Record<ListingStore, string>>;
}

export interface UnreadLine {
  line: string;
  reason: string;
}

export interface FieldOverLimit extends OverLimitMeasure {
  field: ListingField;
}

export interface StoreListingRead {
  listing: ListingText;
  skipped: string[];
  unread: Partial<Record<ListingField, UnreadLine>>;
  overLimit: FieldOverLimit[];
  borrowed?: Partial<Record<ListingField, string>>;
  categories?: CategoryRead;
}

const NOTED_FIELDS: ListingField[] = ["license", "supportEmail", "homepageUrl", "supportUrl"];

const SINGLE_LINE_FIELDS: ListingField[] = [
  "title",
  "appStoreName",
  "subtitle",
  "shortDescription",
  "license",
  "supportEmail",
  "homepageUrl",
  "supportUrl",
  "reviewContactName",
  "reviewContactEmail",
  "reviewContactPhone",
  "releaseMode",
  "copyright",
];

const SCREENSHOTS_KEY = /^screenshots(\s*\([^()]*\))?$/;
const URL_IN_TEXT = /https?:\/\/[^\s)>"]+/;

interface Section {
  heading: string;
  body: string;
}

function splitSections(content: string, level: number): Section[] {
  const pattern = new RegExp(`^${"#".repeat(level)} +(.+)$`, "gm");
  const sections: Section[] = [];
  let match = pattern.exec(content);

  while (match) {
    const start = pattern.lastIndex;
    const next = pattern.exec(content);
    sections.push({ heading: match[1]!.trim(), body: content.slice(start, next ? next.index : content.length) });
    match = next;
  }

  return sections;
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

function dedent(lines: string[]): string {
  const indents = lines.filter((line) => line.trim()).map((line) => line.match(/^ */)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;

  return lines.map((line) => line.slice(cut)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function bullets(body: string): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = [];
  let current: { key: string; lines: string[] } | null = null;

  const flush = () => {
    if (current) {
      const [first, ...rest] = current.lines;
      out.push({ key: current.key, value: [first, dedent(rest)].filter(Boolean).join("\n") });
    }

    current = null;
  };

  for (const line of stripHtmlComments(body).split("\n")) {
    const bullet = bulletLine(line);

    if (bullet) {
      flush();
      current = { key: bullet.key, lines: [bullet.value] };
    } else if (/^\S/.test(line) && !(current && /^\d+[.)]\s/.test(line))) {
      flush();
    } else if (current) {
      current.lines.push(line);
    }
  }

  flush();

  return out;
}

const PLACEHOLDER = /^(?:TODO|TBD)(?![\p{L}\p{N}])/u;

export const PLACEHOLDER_REASON = "starts with the placeholder word TODO or TBD";

const isPlaceholder = (value: string): boolean => PLACEHOLDER.test(value.trim());

const usable = (value: string): string => {
  const text = value.trim();

  return !text || isPlaceholder(text) ? "" : text;
};

const unwrap = (value: string): string =>
  value
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");

const policyUrl = (value: string): string | undefined => {
  const url = URL_IN_TEXT.exec(value)?.[0];

  return url ? url.replace(/[.,;]$/, "") : undefined;
};

const TRAILING_NOTE = /^(.*?)\s*\(([^()]*)\)$/;

interface StoreNote {
  base: string;
  stores: ListingStore[];
  perStore: Partial<Record<ListingStore, string>>;
  remark: boolean;
}

/* @invariant A LINE IS READ UP TO ITS STORE NOTE, AND THE NOTE IS READ TOO.
 * A trailing parenthetical on a single-value line is one of three things: a
 * remark ("MIT (see LICENSE)"), a list of the stores the value is for
 * ("Productivity (Chrome Web Store)"), or per-store values ("Productivity
 * (Chrome: Tools, Safari: Utilities)"), told apart by whether its
 * comma items name a store and carry a colon. The text before the note is
 * the value every store takes; a "Store: value" pair inside it is that
 * store's own value and wins over the text before the note for that store
 * alone. A remark is kept out of the structured lines (license, support
 * email, homepage) and left in the prose lines, since "(beta)" on a Summary
 * is the author's copy and this server never rewrites copy.
 */
function storeNote(value: string): StoreNote | null {
  const noted = TRAILING_NOTE.exec(value);
  if (!noted || !noted[1]!.trim()) return null;

  const perStore: Partial<Record<ListingStore, string>> = {};
  const stores: ListingStore[] = [];

  for (const item of noted[2]!.split(",")) {
    const colon = item.indexOf(":");
    const pair = colon > 0 && colon < item.length - 1 ? { name: item.slice(0, colon).trim() || " ", value: item.slice(colon + 1).trim() || " " } : null;
    const named = classifyStore(pair ? pair.name : item);

    if (pair && named.length) {
      for (const store of named) perStore[store] = pair.value;
    } else stores.push(...named);
  }

  return { base: noted[1]!.trim(), stores, perStore, remark: !stores.length && !Object.keys(perStore).length };
}

function splitOutsideNotes(text: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let current = "";

  for (const char of text) {
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);

    if (char === "," && depth === 0) {
      items.push(current);
      current = "";
    } else current += char;
  }

  items.push(current);

  return items.map((item) => item.replace(/^\s*(and\s+)?/i, "").trim()).filter(Boolean);
}

interface ParsedCategories {
  all: string[];
  byStore: Partial<Record<ListingStore, string[]>>;
  overrides: Partial<Record<ListingStore, string[]>>;
}

/* @invariant A STORE NOTE ON ONE CATEGORY IS A REMARK. A single category
 * applies to every store whatever its parenthetical says, since the
 * template's wording invites a note like "(Chrome Web Store)" beside the
 * one category the author chose. Only a line that lists several categories
 * reads a parenthetical naming stores as the stores that category is for;
 * a category without a store note on such a line applies to every store,
 * and a store that none of the notes name is answered with the line shape
 * the reader takes, never guessed. A "Store: name" pair inside the note is
 * different: it is that store's category in place of the one before the
 * note, on a line of one category or of several.
 */
function parseCategories(raw: string): ParsedCategories {
  const items = splitOutsideNotes(unwrap(raw).replace(/\.$/, "")).map((item) => {
    const note = storeNote(item);

    return note ? { name: note.base, stores: note.stores, perStore: note.perStore } : { name: item, stores: [] as ListingStore[], perStore: {} };
  });
  const all: string[] = [];
  const byStore: Partial<Record<ListingStore, string[]>> = {};
  const overrides: Partial<Record<ListingStore, string[]>> = {};

  for (const { name, stores, perStore } of items) {
    if (!name) continue;

    for (const [store, own] of Object.entries(perStore) as Array<[ListingStore, string]>) overrides[store] = [own];

    if (items.length === 1 || !stores.length) {
      all.push(name);
      continue;
    }

    for (const store of stores) byStore[store] = [...(byStore[store] ?? []), name];
  }

  return { all, byStore, overrides };
}

function fieldText(body: string, prefix: string): string {
  for (const sub of splitSections(body, 3)) {
    if (sub.heading.toLowerCase().startsWith(prefix)) return usable(stripHtmlComments(sub.body).trim());
  }

  return "";
}

const POLICY_ROW = /^- +privacy policy( url| attested)?:/i;

function privacyProse(body: string): string {
  const kept: string[] = [];
  let skipping = false;

  for (const line of stripHtmlComments(body).split("\n")) {
    if (POLICY_ROW.test(line)) {
      skipping = true;
      continue;
    }

    if (skipping && /^\s+\S/.test(line)) continue;

    skipping = false;
    kept.push(line);
  }

  return usable(kept.join("\n").trim());
}

const justificationBody = (body: string, prefix: string): string | undefined => splitSections(body, 3).find((sub) => sub.heading.toLowerCase().startsWith(prefix))?.body;

/* @invariant STORE.md CARRIES NO SCREENSHOT. A "- Screenshots:" line, in
 * the bare form or with a note, is recorded by its key and read for no
 * file: images live in the extension.dev listing record, written by
 * sync-listing from the screenshots argument (a path extension_screenshot
 * wrote), so the file stays text and a screenshot never chains to the
 * commit STORE.md is read at. The line is kept only so the sync can say it
 * was seen and not taken, instead of a silent skip.
 */
function readSingleLine(result: StoreMdListing, field: ListingField, flat: string, into: ListingText, ownSection: boolean): void {
  const note = storeNote(flat);

  if (!note || (note.remark && !NOTED_FIELDS.includes(field))) {
    (into as Record<string, string>)[field] = flat;

    return;
  }

  (into as Record<string, string>)[field] = note.base;
  if (ownSection) return;

  for (const [store, own] of Object.entries(note.perStore) as Array<[ListingStore, string]>) {
    result.overrides[store] = { ...(result.overrides[store] ?? {}), [field]: own };
  }
}

function readBullets(result: StoreMdListing, body: string, into: ListingText, ownSection: boolean): void {
  for (const { key, value } of bullets(body)) {
    if (!ownSection && SCREENSHOTS_KEY.test(key.toLowerCase())) {
      result.screenshotsLine = key;
      result.screenshotPaths = screenshotFilesListed(value);
      result.screenshotFiles = result.screenshotPaths.length;

      continue;
    }

    const field = BULLET_KEYS.find(({ pattern }) => pattern.test(key.toLowerCase()))?.field;
    const text = usable(value);

    if (field && !text && isPlaceholder(value)) result.placeholders = { ...result.placeholders, [field]: key };
    if (!field || !text) continue;

    result.lines[field] = key;

    if (field === "categories" && ownSection) {
      const parsed = parseCategories(text);
      const names = [...parsed.all, ...Object.values(parsed.byStore).flat()];
      if (names.length) into.categories = names;
    } else if (field === "categories") {
      const parsed = parseCategories(text);
      if (parsed.all.length) into.categories = parsed.all;

      result.categoriesByStore = parsed.byStore;
      result.categoryOverrides = parsed.overrides;
    } else if (field === "searchTerms") {
      into.searchTerms = unwrap(text).split(",").map((item) => item.trim()).filter(Boolean);
    } else if (field === "privacyPolicyUrl") {
      const url = policyUrl(text);
      if (url) into.privacyPolicyUrl = url;
    } else if (SINGLE_LINE_FIELDS.includes(field)) {
      readSingleLine(result, field, unwrap(text), into, ownSection);
    } else {
      into[field] = unwrap(text);
    }
  }
}

/* @invariant A STORE SECTION'S OWN LINES OVERRIDE THE SHARED LISTING. The
 * lines above a store section's first "###" subsection are read with the
 * same keys as "## Listing" and win for that store alone, so the App Store's
 * subtitle, keywords and review contact phone can sit under "## Safari" as
 * the owed message asks, and a "- Category:" line there is that store's
 * category in place of the shared line's (ledger 312). The privacy policy
 * URL's home is "## Privacy and data
 * use", and a "- Privacy policy URL:" line under "## Listing" or a store
 * section is read as well, since the template's header once said "under
 * Listing"; the privacy section wins when both carry one.
 */
export function parseStoreMdListing(content: string): StoreMdListing {
  const result: StoreMdListing = {
    shared: {},
    categoriesByStore: {},
    categoryOverrides: {},
    overrides: {},
    stores: {},
    privacy: { section: "", attested: null },
    lines: {},
    locales: localeSections(content, parseStoreMdListing),
  };

  for (const section of splitSections(content, 2)) {
    const heading = section.heading.toLowerCase();

    if (isLocaleHeading(section.heading)) continue;

    if (heading.startsWith("listing")) {
      readBullets(result, section.body, result.shared, false);
    } else if (heading.startsWith("privacy")) {
      const rows = bullets(section.body);
      const policy = rows.find(({ key }) => /privacy policy/i.test(key) && !/attested/i.test(key));
      const attested = rows.find(({ key }) => /^privacy policy attested$/i.test(key));
      const url = policy ? policyUrl(policy.value) : undefined;

      if (url) {
        result.shared.privacyPolicyUrl = url;
        result.lines.privacyPolicyUrl = policy!.key;
      }

      result.privacy = { section: privacyProse(section.body), attested: attested ? /^yes\b/i.test(attested.value.trim()) : null };
    } else {
      const [store] = classifyStore(section.heading);
      if (!store || result.stores[store]) continue;

      const text: ListingText = {};

      for (const { field, prefix } of SUBSECTION_KEYS) {
        if (field === "permissionJustifications") {
          const prose = justificationBody(section.body, prefix);
          const read = justificationBullets(prose ?? "");

          if (read.length) result.justificationBullets = { ...result.justificationBullets, [store]: read };
          if (prose !== undefined) result.justificationProse = { ...result.justificationProse, [store]: stripHtmlComments(prose).trim() };

          justifyInto(text, read, null);

          continue;
        }

        const value = fieldText(section.body, prefix);
        if (value) (text as Record<string, string>)[field] = value;
      }

      readBullets(result, storeOwnLinesBody(section.body), text, true);
      result.stores[store] = text;
    }
  }

  return result;
}

export interface DerivedListingField {
  field: "subtitle";
  from: "shortDescription";
  line: string;
  value: string;
}

/* @invariant THIS SERVER COPIES STORE.md; IT NEVER WRITES A LISTING LINE.
 * Every field the sync sends is the owner's own text from a STORE.md line,
 * bounded and cleaned, never composed. The one value a store receives
 * without a line is derived downstream, by the platform's Safari push: the
 * App Store subtitle, copied from the Summary when STORE.md has no
 * `- Subtitle:` line and the Summary is 30 characters or fewer. This names
 * that value from the same two facts before the sync is sent, so the answer
 * can say which value the owner did not write and why the platform asked an
 * owner to approve it (the listing-derived row of the approval table), and
 * the owner learns the line to add. Nothing here puts the value into the
 * patch: the listing the platform stores holds only what STORE.md says.
 */
export function derivedListingFields(store: ListingStore, listing: ListingText): DerivedListingField[] {
  if (store !== "safari" || listing.subtitle) return [];

  const summary = listing.shortDescription ?? "";

  return summary && summary.length <= LISTING_TEXT_LIMITS.subtitle
    ? [{ field: "subtitle", from: "shortDescription", line: "Summary", value: summary }]
    : [];
}

const storeList = (stores: string[]): string =>
  stores.length > 1 ? `${stores.slice(0, -1).join(", ")} and ${stores[stores.length - 1]}` : stores[0] ?? "";

const lineOf = (parsed: StoreMdListing, field: ListingField): string =>
  SUBSECTION_KEYS.find((key) => key.field === field)?.heading ?? `- ${parsed.lines[field] ?? field}:`;

/* @invariant EDGE READS THE CHROME SUBSECTIONS IT HAS NONE OF ITS OWN FOR.
 * Partner Center's Privacy page asks the same single purpose statement and
 * the same per-permission reasons the Chrome Web Store takes, and the
 * platform's Edge rows say so; so when "## Edge Add-ons" carries no
 * "### Single purpose" or "### Permissions justification", the sync sends
 * the Chrome section's and names the section it read, instead of leaving
 * Edge's rows missing after a sync that said it filled them (ledger 412).
 * An Edge section with its own subsection wins, as every store's does.
 */
function borrowedFromChrome(parsed: StoreMdListing, store: ListingStore, merged: ListingText): Partial<Record<ListingField, string>> {
  if (store !== "edge") return {};

  const chrome = parsed.stores.chrome ?? {};
  const borrowed: Partial<Record<ListingField, string>> = {};

  for (const field of EDGE_FIELDS_READ_FROM_CHROME) {
    if (merged[field] !== undefined || chrome[field] === undefined) continue;

    (merged as Record<string, unknown>)[field] = chrome[field];
    borrowed[field] = STORE_SECTIONS.chrome;
  }

  return borrowed;
}

/* @invariant A VALUE OVER A LIMIT IS NOT LEFT OUT QUIETLY; IT IS MEASURED
 * AND REFUSED. A line the reader cannot take for its shape (an email that is
 * not one, a phone that is not E.164) is skipped with its reason and the rest
 * of the listing goes; a line over the listing's limit or the store's own
 * limit is recorded in overLimit with its length, the limit and the unit, so
 * sync-listing refuses that store before sending anything and the preflight
 * names it, with the heading the owner wrote (ledger 413). The field stays
 * in unread so it is never reported as a line not found.
 */
export function listingForStore(parsed: StoreMdListing, store: ListingStore, requests: ManifestRequests | null = null): StoreListingRead {
  const merged: ListingText = { ...parsed.shared, ...(parsed.overrides[store] ?? {}), ...(parsed.stores[store] ?? {}) };
  const borrowed = borrowedFromChrome(parsed, store, merged);
  const categories = resolveStoreCategories(parsed, store);
  if (categories) merged.categories = categories.categories;
  else delete merged.categories;

  const listing: ListingText = {};
  const skipped: string[] = [];
  const justified = STORE_FIELDS[store].includes("permissionJustifications") ? parsed.justificationBullets?.[borrowed.permissionJustifications ? "chrome" : store] : undefined;

  if (justified) skipped.push(...justifyInto(merged, justified, requests));

  const unread: Partial<Record<ListingField, UnreadLine>> = {};
  const overLimit: FieldOverLimit[] = [];

  for (const field of STORE_FIELDS[store]) {
    if (merged[field] === undefined) continue;

    const read = bounded(field, merged[field], skipped, store);

    if ("reason" in read) {
      if (read.over) overLimit.push({ field, ...read.over });
      else skipped.push(`${field} in STORE.md ${read.reason}, so it was left out`);

      unread[field] = { line: lineOf(parsed, field), reason: read.reason };
    } else if (read.value !== undefined) {
      (listing as Record<string, unknown>)[field] = read.value;
    }
  }

  const wrongChrome = store === "chrome" && Array.isArray(listing.categories) ? chromeCategoryRefusal(listing.categories as string[]) : null;

  if (wrongChrome) {
    delete listing.categories;
    skipped.push(`categories in STORE.md: ${wrongChrome}, so it was left out`);
    unread.categories = { line: lineOf(parsed, "categories"), reason: wrongChrome };
  }

  for (const [field, key] of Object.entries(parsed.placeholders ?? {}) as Array<[ListingField, string]>) {
    if (!STORE_FIELDS[store].includes(field) || merged[field] !== undefined || unread[field]) continue;

    skipped.push(`${field} in STORE.md ${PLACEHOLDER_REASON}, so it was left out`);
    unread[field] = { line: `- ${key}:`, reason: PLACEHOLDER_REASON };
  }

  if (store === "safari") safariTitle(listing, skipped, unread, parsed.lines.title);

  if (listing.categories === undefined && parsed.lines.categories && !unread.categories) {
    const named = storesNamingACategory(parsed);

    unread.categories = {
      line: `- ${parsed.lines.categories}:`,
      reason: named.length ? `names ${storeList(named)} only` : "carries no category the reader takes",
    };
  }

  return {
    listing,
    skipped,
    unread,
    overLimit,
    ...(Object.keys(borrowed).length ? { borrowed } : {}),
    ...(categories && listing.categories ? { categories } : {}),
  };
}
