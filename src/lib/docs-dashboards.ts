// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export const STORE_DASHBOARD_WORDS = "the store's own dashboard";

const DASHBOARD = String.raw`(?:https?:\/\/)?(?<![\w.@-])(?:chrome\.google\.com\/(?:u\/\d+\/)?webstore\/(?:devconsole|developer\/dashboard)|partner\.microsoft\.com\/(?:[a-z]{2}(?:-[a-z]{2,4})?\/)?dashboard|addons\.mozilla\.org\/(?:[a-z]{2,3}(?:-[a-z]{2,4})?\/)?developers|appstoreconnect\.apple\.com|developer\.apple\.com\/account)(?![\w-]|\.\w)(?:[\/?#][^\s()[\]<>\x60'"]*)?`;

const WHOLE_ADDRESS = new RegExp(String.raw`^${DASHBOARD}$`, "i");
const CODE_SPAN = new RegExp(String.raw`\x60[^\x60\n]*${DASHBOARD}[^\x60\n]*\x60`, "gi");
const LINK = new RegExp(String.raw`\[([^\]\n]*)\]\(\s*<?${DASHBOARD}>?(?:\s+"[^"\n]*")?\s*\)`, "gi");
const AUTOLINK = new RegExp(String.raw`<${DASHBOARD}>`, "gi");
const BARE = new RegExp(DASHBOARD, "gi");
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

type DocsHit = { url?: unknown; title?: unknown; snippet?: unknown; section?: unknown };

export function isStoreDashboardAddress(value: unknown): boolean {
  return typeof value === "string" && WHOLE_ADDRESS.test(value.trim());
}

/* @invariant A STORE DASHBOARD ADDRESS NEVER REACHES A DOCS ANSWER; THE DOCS
 * LINKS AROUND IT STAY. Cezar's ruling of 2026-12-27, "Keep docs, drop
 * dashboards": extension.dev keeps and submits extensions itself, so a docs
 * answer that hands a person the Chrome developer dashboard (either path),
 * Partner Center, the Firefox Add-ons developer hub, App Store Connect or an
 * Apple developer account page sends them around the product. The upstream docs pages carry such links and are not edited,
 * and this server reads a top hit's whole section from the live page, after
 * www's own scrub, so every docs text is scrubbed again on its way out with
 * the same patterns as packages/contracts dashboard-addresses.ts: a Markdown
 * link to a dashboard keeps its words, a code span or bare address holding
 * one becomes the store's own dashboard in words, and a hit whose own address
 * is a dashboard is dropped. Only those hosts and their management paths
 * match, so a public store listing, a store's API host and every
 * documentation page, developer.apple.com's own included, are left as
 * written.
 */
export function withoutStoreDashboards(text: string): string {
  return text
    .replace(CODE_SPAN, STORE_DASHBOARD_WORDS)
    .replace(LINK, (_link, words: string) => words)
    .replace(AUTOLINK, STORE_DASHBOARD_WORDS)
    .replace(BARE, (address) => `${STORE_DASHBOARD_WORDS}${TRAILING_PUNCTUATION.exec(address)?.[0] ?? ""}`);
}

export function servedDocsHit<T extends DocsHit>(hit: T): T | null {
  if (isStoreDashboardAddress(hit.url)) return null;

  const served = { ...hit };

  for (const field of ["title", "snippet", "section"] as const) {
    const value = hit[field];

    if (typeof value === "string") served[field] = withoutStoreDashboards(value) as T[typeof field];
  }

  return served;
}
