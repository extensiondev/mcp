// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { createHash } from "node:crypto";
import fs from "node:fs";

import { mapJustifications, type ManifestRequests } from "./store-md-justifications";
import { STORE_FIELDS, SUBSECTION_KEYS, listingForStore, type ListingStore, type StoreMdListing } from "./store-md-listing";

import bundledSnapshot from "./templates-meta.snapshot.json";

/* @invariant A STORE.md STILL HOLDING THE TEMPLATE'S WORDS IS A REVIEW RISK.
 * On 2026-12-05 (ledger 1543) a local preflight and storeReadiness passed an
 * action-template project that requested activeTab and scripting while its
 * STORE.md still said "This template requests no permissions", its single
 * purpose was the template's "Adds a toolbar popup to the browser." and its
 * icon was the template's logo: every one is a rejection on the Chrome Web
 * Store and Edge Add-ons, and the agent found them by reading the files. The
 * template texts and icon digests below are read from the Summary and Single
 * purpose of every examples/STORE.md and the manifest's 128 icon of every
 * example in extension-js/templates at f3ed94a (2026-11-27); the catalog
 * snapshot's descriptions are the manifests' own words and count as well. A
 * template that changes its words or its icon needs its line here the same
 * day, or a fresh project's leftover goes unflagged again.
 */
const TEMPLATE_TEXTS = [
  "A minimal extension ready to build on.",
  "Adds a React devtools panel to the browser that reads the inspected page.",
  "Adds a Svelte devtools panel to the browser that reads the inspected page.",
  "Adds a devtools panel built with Vue that reads the inspected page.",
  "Adds a devtools panel to the browser that reads the inspected page.",
  "Adds a devtools panel written in Preact that reads the inspected page.",
  "Adds a sidebar panel and a small page overlay.",
  "Adds a sidebar panel built with Ant Design.",
  "Adds a sidebar panel built with shadcn/ui.",
  "Adds a sidebar panel covered by Playwright tests.",
  "Adds a sidebar panel for chatting with ChatGPT.",
  "Adds a sidebar panel for chatting with Claude.",
  "Adds a sidebar panel for chatting with Gemini.",
  "Adds a sidebar panel for chatting with Perplexity.",
  "Adds a sidebar panel to the browser.",
  "Adds a toolbar popup in your browser's language.",
  "Adds a toolbar popup to the browser with a simple Preact page.",
  "Adds a toolbar popup to the browser with a simple Svelte page.",
  "Adds a toolbar popup to the browser with a simple Vue page.",
  "Adds a toolbar popup to the browser.",
  "Classifies pages and selections with on-device AI.",
  "Injects a badge with a custom font into web pages, with an options page that turns that font on and off.",
  "Injects a panel with the extension's environment values.",
  "Injects a small UI from the page's own JavaScript world, with an options page that moves it to either edge.",
  "Injects a small badge into web pages, with an options page that moves it to either edge.",
  "Injects a small styled badge into web pages, with a Less modules options page that moves it to either edge.",
  "Injects a small styled badge into web pages, with a Less options page that moves it to either edge.",
  "Injects a small styled badge into web pages, with an options page that moves it to either edge.",
  "Injects a small styled badge into web pages.",
  "Injects four small elements into web pages.",
  "Opens a welcome page when the extension loads.",
  "Reads the QR codes on the page you are looking at and lists what each one says.",
  "Records the inspected page's network requests in SQLite and lets you query them.",
  "Replaces your new tab page and adds a sidebar panel.",
  "Replaces your new tab page with a multi-route Preact app.",
  "Replaces your new tab page with a multi-route Vue app.",
  "Replaces your new tab page with a multi-route app.",
  "Replaces your new tab page with a simple Preact page.",
  "Replaces your new tab page with a simple React page.",
  "Replaces your new tab page with a simple Svelte page.",
  "Replaces your new tab page with a simple Vue page.",
  "Replaces your new tab page with a simple page.",
  "Replaces your new tab page with a simple styled page.",
  "Replaces your new tab page with a small Svelte app you can navigate across routes.",
  "Replaces your new tab page with a text-hashing page.",
  "Replaces your new tab page with the extension's environment values.",
  "Runs bundled scripts from a toolbar popup.",
  "Shows a Svelte overlay on web pages, with an options page that moves it from right to left.",
  "Shows a small overlay UI on web pages, with an options page that moves it from right to left.",
  "Shows an overlay UI on web pages, with an options page that moves it from right to left.",
  "Shows the QR codes on the page the user is viewing, decoded in the sidebar.",
];

export const TEMPLATE_ICON_SHA256 = new Set([
  "574407e1617ae440de920f5ea5eee6c042a35b83295880e08c034e3ec5a44b71",
  "020586016d1bf2c37b750fff5321e0723c6cd6cb28e6efc09ec3107b12787e74",
  "d72d04e7165094e486a1f68e4f808da57ce5cdf37cb2719f00c094067d8e2b51",
  "e562f3fd66728ff0a2a5404c63578e73d7d9de46b79dfd6f7d6ba53bb0bd41ef",
  "b3ca59e8d5ab32b57cb855d95f1ee801834ceecd19311b49b0d1609b34655674",
  "96769b9a866854896c560b9c3f8754ce5671dcab6194b8242296cffc73c0f00b",
  "6a7ec6b3be3448eaa2267de884121c15980c2b8e51dbbe045c3d363250ce5ce8",
  "0e0959df646193c918fca34190ac3914fc9a646d054c6af29162bcbd21879dbd",
  "57935d2011594820668a1af5898b486e3301fa0bef2138cb8749fbe5fcb42558",
  "fd5d5c0f22e7295544316266fba7db38d2a8dff9ec8b5c6d3e320f2d95f97f77",
  "4336c0aad251ffdae9df904af8112f06d9ae073192279ed8a2de700e8660b40e",
  "6e974c34553979c23d79a6799c90ceeb404210720f452fff19765be56474f62b",
  "83ad4fb49924adc206b6b112a86bf101fb351f918707f74a5ec0752268db7455",
  "e01b7a10ad41ed1fd07515ba5fef0eddb594d34b0a1965bf94b523974141eb90",
  "84a7856cd99a35a495d072a511a707f5d56fc0d7419afd93593965773edbb1db",
  "d33b72e321f368bcf5b369ad5a0281504c724895ce7dccdb2048f2e6f96be37d",
  "649ec762c8189d4729e02e0b365c8041c162b171ab6156a38021071b5f167846",
  "545722890bd0da414b66864b294b0cda597a8a95c6aaf6669a53327e2c2a9a3c",
  "3871a198ff99c3c7c94914f3124ddc857a4c64031c44cb36ba36af25c11f4499",
  "49c5431c269fd2c59dc6fb7e59f6ec17b8f008c80de9e4ceeea4b71204b8a55a",
  "248685aef2f62ff17458bb3b54af12a54829f98219f6480603abb2887af3e1a6",
  "e8fd81cf492f8d7d029e96f71dc2142ce42a11f55c0cc6a09fefb8cc80b27a6a",
  "9c930a76498963c1ac07ec054067e487d245f58e6d53a716a5892743dbd54bc9",
  "0617613f53f415f59ce4a934291af2e087e03f89eb1391d3347bc6f84ec81512",
  "c688f72de8bb8a14d9b9bd60782a67d4b70cfa150b147dc4857589b44a1a121d",
  "22ca2640ec11d04b16487c95c10a500e32e3dcf2a58f0e478696bf6f3d1882bb",
  "bbf519ad6ccc919b226749473b10755f1f2f7300e8581c68f9c376a57b22732b",
  "686db3805fd9288170817c57552ed3fb23c756eb95b199cceb66c94d603d70e9",
  "966d201fa1df2ebadfa1a108ad1d851be8c9daeaa1a79c1425bcda859f5f190f",
  "9fe89bd0b36eae7310f532b492f8ad8a2b19cd93919b5c53ae3207240127c309",
  "16052fe214e874f5355c89e950df94adc74f70dc81cc4552cee5757a2a074136",
  "4c886b4d1cda418a6f9737ab374efb5afdf38da290ce4c7e6b0b1e88fb6bb77e",
  "e24783bacb07aa8020b7e82787047fd7575ee4177c91f595f2d514e433c08f65",
  "e99cc03f469f4489d5a15f25fcfb4d5409578f2e21268090d993f282ecce9f34",
]);

const STORE_NAMES: Record<ListingStore, string> = {
  chrome: "Chrome Web Store",
  firefox: "Firefox Add-ons",
  edge: "Edge Add-ons",
  safari: "App Store",
};

const NO_PERMISSIONS_CLAIM = /\b(?:requests?|needs?|uses?|asks? for|declares?|has)\s+no\s+(?:permissions?|host access)\b|\bno permissions\b|\bnothing to justify\b/i;

const JUSTIFICATION_HEADING = SUBSECTION_KEYS.find((key) => key.field === "permissionJustifications")!.heading;
const SINGLE_PURPOSE_HEADING = SUBSECTION_KEYS.find((key) => key.field === "singlePurpose")!.heading;

const normalized = (value: string): string => value.replace(/\s+/g, " ").trim().replace(/\.$/, "").toLowerCase();

function snapshotDescriptions(): string[] {
  const templates = (bundledSnapshot as { templates?: Array<{ description?: unknown }> }).templates ?? [];

  return templates.flatMap((template) => (typeof template.description === "string" ? [template.description] : []));
}

let templateTexts: Set<string> | null = null;

export function isTemplateText(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return false;

  templateTexts ??= new Set([...TEMPLATE_TEXTS, ...snapshotDescriptions()].map(normalized));

  return templateTexts.has(normalized(value));
}

export function fileSha256(file: string): string | null {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

export interface LeftoverIcon {
  sha256: string;
  file: string;
}

function justificationLeftover(parsed: StoreMdListing, store: ListingStore, requests: ManifestRequests): string | null {
  const declared = [...requests.permissions, ...requests.hostPatterns];
  if (!declared.length) return null;

  const own = store === "edge" && parsed.justificationProse?.edge === undefined && !parsed.justificationBullets?.edge ? "chrome" : store;
  const prose = parsed.justificationProse?.[own] ?? "";
  const rows = mapJustifications(parsed.justificationBullets?.[own] ?? [], requests, store).rows;
  const justified = new Set(rows.map((row) => row.permission.toLowerCase()));
  const missing = declared.filter((name) => !justified.has(name.toLowerCase()));
  const where = `"${JUSTIFICATION_HEADING}" in STORE.md`;
  const fix = `Write one "- <permission>: <reason>" bullet there for each, saying what the extension does with it.`;
  const manifest = requests.from ? `the manifest (read from ${requests.from})` : "the manifest";

  if (NO_PERMISSIONS_CLAIM.test(prose)) {
    return `${STORE_NAMES[store]}: ${where} says the extension requests no permissions, and ${manifest} declares ${declared.join(", ")}; a justification that contradicts the manifest is rejected in review. ${fix}`;
  }

  if (!missing.length) return null;

  return `${STORE_NAMES[store]}: ${where} gives no reason for ${missing.join(", ")}, and the store asks one for each permission ${manifest} declares. ${fix}`;
}

/* @invariant ONE READER FOR THE LOCAL PREFLIGHT AND storeReadiness. Both
 * answer the same three rejection risks from the same facts: a permission
 * justification that misses a declared permission or claims none, a single
 * purpose or summary still in the template's words, and the template's
 * placeholder icon. Only the stores that ask a justification or a single
 * purpose (Chrome and Edge) are asked for them.
 */
export function storeMdLeftovers(parsed: StoreMdListing, store: ListingStore, requests: ManifestRequests | null, icon?: LeftoverIcon | null): string[] {
  const out: string[] = [];
  const fields = STORE_FIELDS[store];
  const { listing } = listingForStore(parsed, store, requests);

  if (requests && !parsed.foreign && fields.includes("permissionJustifications")) {
    const line = justificationLeftover(parsed, store, requests);
    if (line) out.push(line);
  }

  if (fields.includes("singlePurpose") && isTemplateText(listing.singlePurpose)) {
    out.push(`${STORE_NAMES[store]}: "${SINGLE_PURPOSE_HEADING}" in STORE.md is still the template's text ("${listing.singlePurpose}"); reviewers reject a single purpose that does not say what this extension does. Rewrite it from the code.`);
  }

  if (fields.includes("shortDescription") && isTemplateText(listing.shortDescription)) {
    out.push(`${STORE_NAMES[store]}: "- Summary:" in STORE.md is still the template's text ("${listing.shortDescription}"). Rewrite it from what this extension does.`);
  }

  if (icon && TEMPLATE_ICON_SHA256.has(icon.sha256)) {
    out.push(`${STORE_NAMES[store]}: the listing icon ${icon.file} is the template's placeholder icon, and stores reject a listing whose icon is a generic starter logo. Replace the icon files with the extension's own.`);
  }

  return out;
}

export function storeMdLeftoversAcross(parsed: StoreMdListing, stores: ListingStore[], requests: ManifestRequests | null, icon?: LeftoverIcon | null | ((store: ListingStore) => LeftoverIcon | null)): string[] {
  const byText = new Map<string, string[]>();

  for (const store of stores) {
    const prefix = `${STORE_NAMES[store]}: `;

    for (const line of storeMdLeftovers(parsed, store, requests, typeof icon === "function" ? icon(store) : icon)) {
      const text = line.slice(prefix.length);
      byText.set(text, [...(byText.get(text) ?? []), STORE_NAMES[store]]);
    }
  }

  return [...byText].map(([text, names]) => `${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]}: ${text}`);
}
