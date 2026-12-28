// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { withoutStoreDashboards } from "./docs-dashboards";
import { BULLET_KEYS, LISTING_SECTION, LISTING_TEXT_LIMITS, STORE_SECTIONS, SUBSECTION_KEYS, type ListingField, type ListingStore, type PermissionJustification } from "./store-md-declarations";
import { bulletLine, storeOwnLinesBody } from "./store-md-bullets";
import { listingForStore, parseStoreMdListing } from "./store-md-listing";

export type FirstListingLine = "language" | "matureContent" | "contentRights" | "priceAndAvailability" | "ageRating";

interface LineKey {
  line: string;
  store: ListingStore | null;
  pattern: RegExp;
}

export const FIRST_LISTING_LINES: Record<Exclude<FirstListingLine, "ageRating">, LineKey> = {
  language: { line: "Language", store: null, pattern: /^language$/ },
  matureContent: { line: "Mature content", store: "edge", pattern: /^mature content$/ },
  contentRights: { line: "Content rights", store: "safari", pattern: /^content rights$/ },
  priceAndAvailability: { line: "Price and availability", store: "safari", pattern: /^price and availability$/ },
};

export const AGE_RATING_HEADING = "### Age rating";

type Source = { field: ListingField } | { line: FirstListingLine };

interface FieldRow {
  id: string;
  label: string;
  source: Source;
}

const row = (id: string, label: string, source: ListingField | { line: FirstListingLine }): FieldRow => ({ id, label, source: typeof source === "string" ? { field: source } : source });

export const FIRST_LISTING_FIELDS: Record<ListingStore, FieldRow[]> = {
  chrome: [
    row("chrome.title", "Name", "title"),
    row("chrome.summary", "Summary", "shortDescription"),
    row("chrome.description", "Description", "fullDescription"),
    row("chrome.category", "Category", "categories"),
    row("chrome.language", "Language", { line: "language" }),
    row("chrome.single_purpose", "Single purpose", "singlePurpose"),
    row("chrome.permission_justifications", "Permission justifications", "permissionJustifications"),
    row("chrome.visibility", "Visibility", "visibility"),
    row("chrome.privacy_policy_url", "Privacy policy URL", "privacyPolicyUrl"),
    row("chrome.homepage_url", "Homepage URL", "homepageUrl"),
  ],
  edge: [
    row("edge.name", "Name", "title"),
    row("edge.short_description", "Short description", "shortDescription"),
    row("edge.description", "Description", "fullDescription"),
    row("edge.category", "Category", "categories"),
    row("edge.language", "Language", { line: "language" }),
    row("edge.mature_content", "Mature content", { line: "matureContent" }),
    row("edge.single_purpose", "Single purpose", "singlePurpose"),
    row("edge.permission_justifications", "Permission justifications", "permissionJustifications"),
    row("edge.support_contact", "Support contact", "supportEmail"),
    row("edge.privacy_policy_url", "Privacy policy URL", "privacyPolicyUrl"),
    row("edge.website_url", "Website", "homepageUrl"),
    row("edge.search_terms", "Search terms", "searchTerms"),
    row("edge.certification_notes", "Notes for certification", "certificationNotes"),
  ],
  firefox: [
    row("firefox.name", "Name", "title"),
    row("firefox.summary", "Summary", "shortDescription"),
    row("firefox.description", "Description", "fullDescription"),
    row("firefox.categories", "Categories", "categories"),
    row("firefox.license", "License", "license"),
    row("firefox.support_email", "Support email", "supportEmail"),
    row("firefox.support_website", "Support website", "homepageUrl"),
    row("firefox.privacy_policy", "Privacy policy", "privacyPolicyUrl"),
    row("firefox.reviewer_notes", "Notes to reviewer", "reviewerNotes"),
    row("firefox.release_notes", "Release notes", "releaseNotes"),
  ],
  safari: [
    row("safari.name", "Name", "appStoreName"),
    row("safari.subtitle", "Subtitle", "subtitle"),
    row("safari.primary_language", "Primary language", { line: "language" }),
    row("safari.description", "Description", "fullDescription"),
    row("safari.keywords", "Keywords", "searchTerms"),
    row("safari.primary_category", "Primary category", "categories"),
    row("safari.support_url", "Support URL", "supportUrl"),
    row("safari.marketing_url", "Marketing URL", "homepageUrl"),
    row("safari.privacy_policy_url", "Privacy policy URL", "privacyPolicyUrl"),
    row("safari.copyright", "Copyright", "copyright"),
    row("safari.age_rating", "Age rating", { line: "ageRating" }),
    row("safari.content_rights", "Content rights", { line: "contentRights" }),
    row("safari.pricing_availability", "Price and availability", { line: "priceAndAvailability" }),
    row("safari.review_contact_name", "Review contact name", "reviewContactName"),
    row("safari.review_contact_email", "Review contact email", "reviewContactEmail"),
    row("safari.review_contact_phone", "Review contact phone", "reviewContactPhone"),
    row("safari.reviewer_notes", "Notes for review", "reviewerNotes"),
    row("safari.whats_new", "What's New", "releaseNotes"),
  ],
};

function sectionBody(content: string, heading: string, level: number): string {
  const lines = content.split("\n");
  const start = lines.findIndex((line) => line.trim().toLowerCase() === heading.toLowerCase());
  if (start < 0) return "";

  const end = lines.findIndex((line, index) => index > start && new RegExp(`^#{1,${level}} `).test(line));

  return lines.slice(start + 1, end < 0 ? lines.length : end).join("\n");
}

function lineValue(body: string, pattern: RegExp): string {
  for (const line of body.split("\n")) {
    const bullet = bulletLine(line);
    if (bullet && pattern.test(bullet.key.toLowerCase()) && bullet.value) return bullet.value;
  }

  return "";
}

/* @invariant THE FIRST-LISTING ANSWERS NO STORE API SYNCS LIVE APART FROM THE
 * LISTING. Language, Edge's mature content, Safari's content rights, its
 * price and availability and its age rating are read here and never join
 * ListingText, so a sync-listing body and its approval digest stay as they
 * were. A store section's own "- Language:" line wins over the shared one.
 * An absent line is an absent answer: nothing here supplies a default,
 * because a default is proposed to the person and written only on their
 * yes.
 */
export function readFirstListingLines(content: string, store: ListingStore): Partial<Record<FirstListingLine, string>> {
  const shared = sectionBody(content, LISTING_SECTION, 2);
  const own = storeOwnLinesBody(sectionBody(content, STORE_SECTIONS[store], 2));
  const out: Partial<Record<FirstListingLine, string>> = {};

  for (const [key, spec] of Object.entries(FIRST_LISTING_LINES) as Array<[Exclude<FirstListingLine, "ageRating">, LineKey]>) {
    if (spec.store && spec.store !== store) continue;

    const value = lineValue(own, spec.pattern) || (spec.store ? "" : lineValue(shared, spec.pattern));
    if (value) out[key] = value;
  }

  if (store === "safari") {
    const rating = sectionBody(sectionBody(content, STORE_SECTIONS.safari, 2), AGE_RATING_HEADING, 3)
      .split("\n")
      .map((line) => bulletLine(line))
      .filter((bullet): bullet is NonNullable<typeof bullet> => Boolean(bullet?.value))
      .map((bullet) => `${bullet.key}: ${bullet.value}`);
    if (rating.length) out.ageRating = rating.join("\n");
  }

  return out;
}

function shown(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item : `${(item as PermissionJustification).permission}: ${(item as PermissionJustification).justification}`)).join(typeof value[0] === "string" ? ", " : "\n");
  }

  return typeof value === "string" ? value : "";
}

export type FieldAnswer =
  | { ok: true; id: string; label: string; value: string | null; line: string; limit: number | null; next: string | null }
  | { ok: false; valid: string[] };

function lineName(source: Source): string {
  if (!("field" in source)) return source.line === "ageRating" ? AGE_RATING_HEADING : `- ${FIRST_LISTING_LINES[source.line].line}:`;

  const bullet = BULLET_KEYS.find((key) => key.field === source.field);

  return bullet ? `- ${bullet.line}:` : (SUBSECTION_KEYS.find((key) => key.field === source.field)?.heading ?? "");
}

/* @invariant ONE FIELD, ONE ANSWER. A first listing is guided field by field,
 * so this answers one store's one field from STORE.md as that store reads
 * it (the same merge sync-listing uses), with the store's limit and the id
 * that comes next in the store's own order; never the whole list. A store
 * dashboard address in a value is replaced with words. An id the store does
 * not have is refused with the ids it has.
 */
export function fieldAnswer(content: string, store: ListingStore, id: string): FieldAnswer {
  const rows = FIRST_LISTING_FIELDS[store];
  const at = rows.findIndex((entry) => entry.id === id);
  if (at < 0) return { ok: false, valid: rows.map((entry) => entry.id) };

  const { label, source } = rows[at]!;
  const raw = "field" in source ? shown(listingForStore(parseStoreMdListing(content), store).listing[source.field]) : (readFirstListingLines(content, store)[source.line] ?? "");
  const value = raw ? withoutStoreDashboards(raw) : null;
  const limit = "field" in source && source.field in LISTING_TEXT_LIMITS ? LISTING_TEXT_LIMITS[source.field as keyof typeof LISTING_TEXT_LIMITS] : null;

  return { ok: true, id, label, value, line: lineName(source), limit, next: rows[at + 1]?.id ?? null };
}
