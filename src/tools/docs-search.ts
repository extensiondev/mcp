// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE } from "../lib/common-schema";
import { servedDocsHit } from "../lib/docs-dashboards";
import { docsSection } from "../lib/docs-section";
import { envelope } from "../lib/envelope";
import { optionalKernelHook } from "../lib/kernel-hooks";
import { bearerFetch } from "../lib/platform-fetch";
import { mcpOrigins } from "../lib/origins";
import { dropTrailing } from "../lib/linear-text";
import { ruleDuration } from "../lib/time-rule";
import { STORE_MD_FORMAT_URL, renderStoreMdFormat } from "../lib/docs-store-md-fields";

const COMMAND = "extension_docs_search";
const NAMES_STORE_MD = /\bstore\.md\b/i;

export const schema = {
  name: COMMAND,
  description:
    "Search the Extension.js and extension.dev docs (free) for a WebExtension API, a manifest key, a permission or a browser difference. Answers matching pages with URLs and snippets to cite; extension_templates_read has starter code. An empty answer means the docs hold no match.",
  inputSchema: {
    type: "object" as const,
    properties: {
      query: { type: "string", description: "Words or a question; an API, manifest key or permission name matches best." },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 8,
        default: 5,
        description: "Most pages to answer.",
      },
      api: API_BASE,
    },
    required: ["query"],
  },
};

type Result = { title: string; url: string; snippet: string; score: number };
type SectionResult = Result & { cut?: true };

const NO_MATCH = "No page matched. Try fewer or different words, or browse https://extension.js.org/docs; answer from memory only after that, and say the docs had no page.";
const HOLD_MAY_FILTER = "While the public hold is on, the platform filters its own platform pages out of these results server-side, so an extension.dev topic can be absent for that reason alone.";

function heldBackPlatformPages(heldBack: unknown): number {
  if (!heldBack || typeof heldBack !== "object") return 0;

  const count = (heldBack as { platformPages?: unknown }).platformPages;

  return typeof count === "number" && Number.isInteger(count) && count > 0 ? count : 0;
}

function holdFiltered(count: number): string {
  return `The public hold is on: the platform held back ${count} of its own platform pages from these results server-side, so this list is partial and an extension.dev topic can be absent for that reason alone.`;
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/* @invariant THE HOST'S BEARER GOES TO THE HOST'S OWN API ORIGIN AND NOWHERE
 * ELSE. The hosted server answers every connected person from one address,
 * so www counts docs searches per signed workspace when a bearer comes with
 * the search. The token comes from the host through a kernel hook, never
 * from a tool argument, so a model can neither pass nor read it. It is sent
 * only when the search URL's origin is the origin the host minted it for,
 * which an api argument cannot move, and through bearerFetch, so a 3xx is
 * refused and never a hop that carries the bearer on. The local server
 * registers no such hook and sends exactly what it always sent.
 */
function searchInit(url: string): RequestInit {
  const plain: RequestInit = { headers: { accept: "application/json" } };
  const bearer = optionalKernelHook("docsSearchBearer")?.();
  const token = String(bearer?.token ?? "").trim();
  const allowed = bearer ? originOf(String(bearer.api ?? "")) : null;

  if (!token || !allowed || originOf(url) !== allowed) return plain;

  return { headers: { accept: "application/json", authorization: `Bearer ${token}` } };
}

function retryAfterSeconds(res: Response, body: { retryAfterSeconds?: unknown }): number {
  const fromBody = Number(body.retryAfterSeconds);
  if (Number.isFinite(fromBody) && fromBody > 0) return Math.ceil(fromBody);

  const fromHeader = Number(String(res.headers?.get?.("retry-after") ?? "").trim());

  return Number.isFinite(fromHeader) && fromHeader > 0 ? Math.ceil(fromHeader) : 60;
}

export const CHROME_OWN_CLIENT_LINE = "On extension.dev you don't need your own Google Cloud client: connect the Chrome Web Store from the project's store settings in console.";

const CHROME_CREDENTIALS_PAGE = /(?:^|[/\s>])publishing\/chrome-credentials(?![\w-])/i;

/* @invariant A DOCS ANSWER THAT SERVES THE UPSTREAM CHROME CREDENTIALS PAGE
 * SAYS ONCE THAT EXTENSION.DEV NEEDS NO GOOGLE CLOUD CLIENT. General's
 * ruling of 2026-12-27 (delegated): Extension.js's
 * publishing/chrome-credentials page tells a person to make their own OAuth
 * client, a step extension.dev users no longer take because the Chrome
 * connect runs on the platform's own client. The page is not edited; any
 * served hit whose url, path, title or source names that page, on any host,
 * puts CHROME_OWN_CLIENT_LINE in the answer's hint once, the same rule and
 * text as the hosted server's docs-chrome-client.ts.
 */
export function namesChromeCredentialsPage(row: Record<string, unknown>): boolean {
  return ["url", "path", "title", "source"].some((field) => typeof row[field] === "string" && CHROME_CREDENTIALS_PAGE.test(row[field]));
}

async function withTopSection(results: Result[]): Promise<{ results: Array<Result | SectionResult>; hint: string }> {
  const [top, ...others] = results;
  if (!top) return { results, hint: "" };

  const section = await docsSection(top);

  if (!section) {
    const cut = /^\.\.\. | \.\.\.$/.test(String(top.snippet));

    return { results, hint: cut ? `The snippet from ${top.url} is cut; read the rest there.` : "" };
  }

  return {
    results: [{ ...top, snippet: section.text, ...(section.cut ? { cut: true as const } : {}) }, ...others],
    hint: section.cut ? `The section from ${top.url} is cut; read the rest there.` : "",
  };
}

export async function handler(args: {
  query: string;
  limit?: number;
  api?: string;
}): Promise<string> {
  const query = String(args.query || "").trim();

  if (!query) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-request",
      error: { code: "E_BAD_REQUEST", message: "query is required." },
    });
  }

  if (NAMES_STORE_MD.test(query)) {
    return envelope({
      ok: true,
      command: COMMAND,
      status: "found",
      value: { query, results: [{ title: "STORE.md format", url: STORE_MD_FORMAT_URL, snippet: renderStoreMdFormat() }] },
    });
  }

  const base = dropTrailing(mcpOrigins(args.api).www, "/");
  const limit = Math.floor(args.limit ?? 5);
  const url = `${base}/api/docs/search?q=${encodeURIComponent(query)}&limit=${limit}`;

  let res: Response;

  try {
    res = await bearerFetch(url, searchInit(url));
  } catch (err) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "network-failed",
      error: {
        code: "E_NETWORK",
        message: `Could not reach ${base}: ${err instanceof Error ? err.message : String(err)}`,
      },
    });
  }

  let body: { results?: Result[]; message?: string; retryAfterSeconds?: number; heldBack?: unknown } = {};
  let bodyUnreadable: string | null = null;

  try {
    const parsed = (await res.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");

    body = parsed as typeof body;
  } catch (err) {
    bodyUnreadable = err instanceof Error ? err.message : String(err);
  }

  if (res.status === 429) {
    const wait = retryAfterSeconds(res, body);

    return envelope({
      ok: false,
      command: COMMAND,
      status: "rate-limited",
      error: {
        code: "E_PLATFORM",
        message: `Docs search is rate limited for now; it takes searches again in ${ruleDuration(wait * 1000, { sentence: true })}.`,
      },
      value: { query, retryAfterSeconds: wait },
      hint: `Wait ${ruleDuration(wait * 1000, { sentence: true })}, or read the docs at https://extension.js.org/docs.`,
    });
  }

  if (!res.ok) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "search-failed",
      error: {
        code: "E_PLATFORM",
        message: body.message || `Docs search answered ${res.status}.`,
      },
    });
  }

  if (bodyUnreadable !== null || !Array.isArray(body.results)) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "search-unreadable",
      error: {
        code: "E_PLATFORM",
        message: `Docs search answered ${res.status} but the body could not be read as {results: [...]}${bodyUnreadable !== null ? ` (${bodyUnreadable})` : ` (keys: ${Object.keys(body).join(", ") || "none"})`}. Nothing is known about whether a page matches.`,
      },
      hint: "Retry once; if it persists, read the docs at https://extension.js.org/docs.",
    });
  }

  const listed = body.results.flatMap((hit) => {
    const served = hit && typeof hit === "object" ? servedDocsHit(hit) : null;

    return served ? [served] : [];
  });
  const { results: sectioned, hint: cutHint } = await withTopSection(listed);
  const results = sectioned.flatMap((hit) => {
    const served = servedDocsHit(hit);

    return served ? [served] : [];
  });
  const held = heldBackPlatformPages(body.heldBack);
  const hint = [results.length ? cutHint : NO_MATCH, results.some((hit) => namesChromeCredentialsPage(hit as Record<string, unknown>)) ? CHROME_OWN_CLIENT_LINE : "", held ? holdFiltered(held) : results.length ? "" : HOLD_MAY_FILTER].filter(Boolean).join(" ");

  return envelope({
    ok: true,
    command: COMMAND,
    status: results.length ? "found" : "no-match",
    value: { query, results, ...(held ? { heldBack: { platformPages: held } } : {}) },
    ...(hint ? { hint } : {}),
  });
}
