import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerKernelHooks } from "../lib/kernel-hooks";
import { BULLET_KEYS, LISTING_SECTION, PRIVACY_SECTION, STORE_SECTIONS, SUBSECTION_KEYS } from "../lib/store-md-declarations";
import { frameWithoutUnlistedTools } from "../lib/listed-tools";
import { DEFAULT_SERVER_OPTIONS } from "../lib/tool-policy";
import { handler, schema } from "../tools/docs-search";

const calls: string[] = [];

function respond(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(String(url));

      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("EXTENSION_DEV_API_URL", "https://www.extension.dev");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("extension_docs_search", () => {
  it("keeps its description short so it costs little context", () => {
    expect(schema.description.split(/\s+/).length).toBeLessThan(60);
  });

  it("tells an agent holding only the schema what it searches, what comes back, and what an empty answer means", () => {
    expect(schema.description).toMatch(
      /for a WebExtension API, a manifest key, a permission or a browser difference/,
    );

    expect(schema.description).toMatch(/Answers matching pages with URLs/);
    expect(schema.description).toMatch(/An empty answer means the docs hold no match\.$/);
  });

  it("asks the public route and returns its results", async () => {
    const results = [
      { title: "implementation-guide/html > Side panel", url: "https://extension.js.org/docs/implementation-guide/html", snippet: "x", score: 9 },
    ];
    respond(200, { query: "side panel", results });

    const out = JSON.parse(await handler({ query: "side panel", limit: 8 }));

    expect(out.ok).toBe(true);
    expect(out.status).toBe("found");
    expect(out.value.results).toEqual(results);
    expect(calls[0]).toBe("https://www.extension.dev/api/docs/search?q=side%20panel&limit=8");
  });

  it("921: answers the STORE.md format from the parser's own lists, first and without calling out, when the query names the file", async () => {
    respond(200, { query: "STORE.md", results: [] });

    for (const query of ["STORE.md", "what goes in store.md for Firefox?"]) {
      const out = JSON.parse(await handler({ query }));
      const [first] = out.value.results;

      expect(out.ok).toBe(true);
      expect(out.status).toBe("found");
      expect(out.value.results).toHaveLength(1);
      expect(first.title).toBe("STORE.md format");
      expect(first.url).toBe("https://extension.js.org/docs/workflows/store-metadata");

      for (const section of [LISTING_SECTION, PRIVACY_SECTION, ...Object.values(STORE_SECTIONS)]) {
        expect(first.snippet).toContain(`\n${section}\n`);
      }

      for (const key of SUBSECTION_KEYS) expect(first.snippet).toContain(key.heading);
      for (const key of BULLET_KEYS) expect(first.snippet).toContain(`- ${key.line}:`);

      expect(first.snippet).toContain("### Permissions justification (chrome, edge): one `- <permission>: <reason>` bullet each");
      expect(first.snippet).toContain("- License: (firefox)");
      expect(first.snippet).not.toMatch(/\bnone\b|collects nothing|no data/i);
      expect(first.snippet.length).toBeLessThan(3500);
    }

    expect(calls).toHaveLength(0);
  });

  it("921: still asks the public route for a query that only names a store", async () => {
    respond(200, { query: "chrome web store review", results: [] });
    await handler({ query: "chrome web store review" });

    expect(calls).toHaveLength(1);
  });

  it("says no-match with a hint when nothing ranks", async () => {
    respond(200, { query: "zzz", results: [] });
    const out = JSON.parse(await handler({ query: "zzz" }));

    expect(out.ok).toBe(true);
    expect(out.status).toBe("no-match");
    expect(out.hint).toMatch(/extension\.js\.org\/docs/);
    expect(out.hint).toMatch(/answer from memory only after that, and say the docs had no page/);
  });

  it("reports the rate limit with how long to wait", async () => {
    respond(429, { code: "RATE_LIMITED", message: "Too many searches.", retryAfterSeconds: 42 });
    const out = JSON.parse(await handler({ query: "manifest" }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("rate-limited");
    expect(out.hint).toContain("42");
  });

  it("refuses an empty query without calling out", async () => {
    respond(200, {});
    const out = JSON.parse(await handler({ query: "  " }));

    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(calls).toHaveLength(0);
  });

  it("does not call an unreadable 200 a no-match", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>maintenance</html>", { status: 200, headers: { "content-type": "text/html" } })),
    );

    const out = JSON.parse(await handler({ query: "side panel" }));
    expect(out.ok).toBe(false);
    expect(out.status).toBe("search-unreadable");
    expect(out.error.code).toBe("E_PLATFORM");
  });

  it("does not call a reshaped 200 a no-match", async () => {
    respond(200, { data: [] });
    const out = JSON.parse(await handler({ query: "side panel" }));
    expect(out.ok).toBe(false);
    expect(out.status).toBe("search-unreadable");
    expect(out.error.message).toMatch(/keys: data/);
  });

  it("1452: a docs snippet that quotes an extras tool as code reaches the default server as the page wrote it", async () => {
    const snippet = "- [extension.dev](/tools/mcp) for `extension_theme_verify`, listed with the `extras` group";
    respond(200, { query: "theme", results: [{ title: "platform/themes/index > Next", url: "https://docs.extension.dev/themes", snippet, score: 27 }] });
    const text = await handler({ query: "theme" });

    expect(JSON.parse(frameWithoutUnlistedTools({ content: [{ type: "text", text }] }, "extension_docs_search", DEFAULT_SERVER_OPTIONS).content[0]!.text).value.results[0].snippet).toBe(snippet);
  });

  it("still answers no-match for a readable empty result list", async () => {
    respond(200, { query: "zzz", results: [] });
    const out = JSON.parse(await handler({ query: "zzz" }));
    expect(out.ok).toBe(true);
    expect(out.status).toBe("no-match");
  });

  it("932: says on a found answer that the hold kept platform pages back, and passes the count through", async () => {
    const results = [{ title: "contracts/error-codes", url: "https://extension.js.org/docs/contracts/error-codes", snippet: "x", score: 3 }];
    respond(200, { query: "UNKNOWN_CHANNEL", results, heldBack: { platformPages: 12 } });
    const out = JSON.parse(await handler({ query: "UNKNOWN_CHANNEL" }));

    expect(out.status).toBe("found");
    expect(out.value.results).toEqual(results);
    expect(out.value.heldBack).toEqual({ platformPages: 12 });
    expect(out.hint).toBe(
      "The public hold is on: the platform held back 12 of its own platform pages from these results server-side, so this list is partial and an extension.dev topic can be absent for that reason alone.",
    );
  });

  it("932: says the same on no-match after the no-match guidance when the route sends the count", async () => {
    respond(200, { query: "preview and stable channels", results: [], heldBack: { platformPages: 1 } });
    const out = JSON.parse(await handler({ query: "preview and stable channels" }));

    expect(out.status).toBe("no-match");
    expect(out.value.heldBack).toEqual({ platformPages: 1 });
    expect(out.hint).toBe(
      "No page matched. Try fewer or different words, or browse https://extension.js.org/docs; answer from memory only after that, and say the docs had no page. The public hold is on: the platform held back 1 of its own platform pages from these results server-side, so this list is partial and an extension.dev topic can be absent for that reason alone.",
    );
  });

  it("932: says nothing about the hold on a found answer when the route sends no count, a zero or a value that is not a count", async () => {
    const results = [{ title: "a", url: "https://extension.js.org/docs/a", snippet: "x", score: 3 }];

    for (const heldBack of [undefined, { platformPages: 0 }, { platformPages: "3" }, { platformPages: -1 }, { platformPages: 1.5 }, "yes", null]) {
      respond(200, { query: "a", results, ...(heldBack === undefined ? {} : { heldBack }) });
      const out = JSON.parse(await handler({ query: "a" }));

      expect(out.status).toBe("found");
      expect(out.hint).toBeUndefined();
      expect(out.value).toEqual({ query: "a", results });
    }
  });

  it("932: keeps the conditional hold sentence on no-match against a route that sends no count", async () => {
    respond(200, { query: "zzz", results: [] });
    const out = JSON.parse(await handler({ query: "zzz" }));

    expect(out.value).toEqual({ query: "zzz", results: [] });
    expect(out.hint).toBe(
      "No page matched. Try fewer or different words, or browse https://extension.js.org/docs; answer from memory only after that, and say the docs had no page. While the public hold is on, the platform filters its own platform pages out of these results server-side, so an extension.dev topic can be absent for that reason alone.",
    );
  });
});

describe("1633, 1872: the first result carries its whole section as its snippet", () => {
  const PAGE = "https://extension.js.org/docs/implementation-guide/side-panel";
  const filler = (count: number, word: string) => Array.from({ length: count }, (_, index) => `${word} paragraph ${index} ${"says more about it ".repeat(8)}ends here.`).join("\n\n");
  const second = { title: "implementation-guide/html", url: "https://extension.js.org/docs/implementation-guide/html", snippet: "Use a side panel when ...", score: 2 };

  async function search(top: { title: string; snippet: string; url?: string }, page: () => Response | Promise<Response>) {
    const first = { url: PAGE, score: 9, ...top };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));

        return String(url).includes("/api/docs/search") ? Response.json({ results: [first, second] }) : page();
      }),
    );

    return { first, out: JSON.parse(await handler({ query: "side panel" })) };
  }

  const markdown = (text: string) => () => new Response(text, { headers: { "content-type": "text/markdown; charset=utf-8" } });

  it("from its heading to the next one of its level, in place of the snippet, past # lines in a code block", async () => {
    const section = ["## Declare it", "Add the panel to the manifest.", "```sh\n# install it\n\n## then run it\npnpm dev\n```", "### Permission", "Chrome needs `sidePanel`."].join("\n\n");
    const text = `# Side panel\n\nIntro.\n\n${section}\n\n## Next steps\n\nRead on.\n`;

    for (const [title, page] of [
      ["side-panel > Declare it", text],
      ["side-panel > Declare it", text.replaceAll("\n", "\r\n")],
      ["side-panel > install it", text],
    ] as const) {
      const { out } = await search({ title, snippet: title.endsWith("install it") ? "pnpm dev" : "Add the panel to ..." }, markdown(page));

      expect(out.value.results).toEqual([{ title, url: PAGE, snippet: section, score: 9 }, second]);
      expect(out.hint).toBeUndefined();
    }

    expect(calls[1]).toBe(`${PAGE}.md`);
  });

  it("cut between blocks at 4,000 characters, keeping the matched text, with a hint naming the page", async () => {
    const code = "```js\nopen();\n\nclose();\n```";
    const page = `## Open it\n\n${filler(40, "early")}\n\nThe matched text names sidePanel here.\n\n${code}\n\n${filler(40, "late")}\n\n## Next\n\nRead on.`;
    const { out } = await search({ title: "side-panel > Open it (cont.)", snippet: "The matched text names ..." }, markdown(page));
    const [top] = out.value.results;

    expect(top.snippet.startsWith(`## Open it\n\n...\n\nThe matched text names sidePanel here.\n\n${code}\n\nlate paragraph 0`)).toBe(true);
    expect(top.snippet).toMatch(/ends here\.$/);
    expect(top.snippet.length).toBeGreaterThan(3500);
    expect(top.snippet.length).toBeLessThanOrEqual(4000);
    expect(top.cut).toBe(true);
    expect(out.hint).toBe(`The section from ${PAGE} is cut; read the rest there.`);
  });

  it("closes a code block too long to fit whole", async () => {
    const page = `## Open it\n\n\`\`\`js\nopenPanel();\n${"nextLine();\n".repeat(600)}\`\`\`\n`;
    const { out } = await search({ title: "side-panel > Open it", snippet: "openPanel(); ..." }, markdown(page));

    expect(out.value.results[0].snippet).toMatch(/nextLine\(\);\n```$/);
    expect(out.value.results[0].snippet.length).toBeLessThanOrEqual(4000);
    expect(out.value.results[0].cut).toBe(true);
  });

  it("names no store dashboard address in a section, a snippet or a result, keeping its link words and every docs link", async () => {
    const CREDENTIALS = "https://extension.js.org/docs/publishing/chrome-credentials";
    const page = [
      "## Prerequisites",
      "Register at the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) and read [the publishing guide](https://developer.chrome.com/docs/webstore/publish).",
      "Your item lives at `chrome.google.com/webstore/devconsole/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b`; Edge keys sit at https://partner.microsoft.com/en-us/dashboard/microsoftedge/overview.",
      "Listing: https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop",
      "Older items: https://chrome.google.com/webstore/developer/dashboard. Apple keys: https://developer.apple.com/account/resources/certificates; read https://developer.apple.com/documentation/safariservices first.",
      "## Next",
      "Read on.",
    ].join("\n\n");
    const dashboardHit = { title: "Open the dashboard", url: "https://addons.mozilla.org/en-US/developers/addons", snippet: "Sign in.", score: 5 };
    const mentioning = { title: "publishing/firefox", url: "https://extension.js.org/docs/publishing/firefox", snippet: "Keys at <https://addons.mozilla.org/developers/addon/api/key/> and App Store Connect at appstoreconnect.apple.com.", score: 3 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));

        return String(url).includes("/api/docs/search")
          ? Response.json({ results: [{ title: "publishing/chrome-credentials > Prerequisites", url: CREDENTIALS, snippet: "Register at ...", score: 9 }, dashboardHit, mentioning] })
          : markdown(page)();
      }),
    );

    const out = JSON.parse(await handler({ query: "publish to chrome" }));
    const text = JSON.stringify(out);

    expect(out.value.results.map((hit: { url: string }) => hit.url)).toEqual([CREDENTIALS, mentioning.url]);
    expect(out.value.results[0].snippet).toContain("Register at the Chrome Web Store Developer Dashboard and read [the publishing guide](https://developer.chrome.com/docs/webstore/publish).");
    expect(out.value.results[0].snippet).toContain("Your item lives at the store's own dashboard; Edge keys sit at the store's own dashboard.");
    expect(out.value.results[0].snippet).toContain("https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop");
    expect(out.value.results[0].snippet).toContain("Older items: the store's own dashboard. Apple keys: the store's own dashboard; read https://developer.apple.com/documentation/safariservices first.");
    expect(out.value.results[1].snippet).toBe("Keys at the store's own dashboard and App Store Connect at the store's own dashboard.");
    expect(out.hint).toContain("On extension.dev you don't need your own Google Cloud client: connect the Chrome Web Store from the project's store settings in console.");
    expect(text).not.toMatch(/devconsole|developer\/dashboard|developer\.apple\.com\/account|partner\.microsoft\.com|addons\.mozilla\.org\/[^"]*developers|appstoreconnect/);
  });

  it.each<[string, () => Response | Promise<Response>, string?]>([
    ["cannot be reached", () => Promise.reject(new Error("offline"))],
    ["answers an error", () => new Response("## Open it\n\nOpen the panel.", { status: 503, headers: { "content-type": "text/markdown" } })],
    ["answers HTML", () => new Response("## Open it\n\nOpen the panel.", { headers: { "content-type": "text/html" } })],
    ["is over the size limit", markdown(`## Open it\n\nOpen the panel.\n\n## Next\n\n${"x".repeat(600_000)}`)],
    ["no longer holds the section", markdown("## Something else\n\nNothing.")],
    ["is not on a docs host", markdown("## Open it\n\nOpen the panel."), "https://docs.example.com/side-panel"],
  ])("keeps the snippet and says it is cut when the page %s", async (_why, page, url = PAGE) => {
    const { first, out } = await search({ title: "side-panel > Open it", snippet: "Open the panel ...", url }, page);

    expect(out).toMatchObject({ ok: true, status: "found", hint: `The snippet from ${url} is cut; read the rest there.` });
    expect(out.value.results).toEqual([first, second]);
    expect(calls).toHaveLength(url === PAGE ? 2 : 1);
  });
});

describe("the host's bearer rides the docs search to its own API origin only", () => {
  const TOKEN = "ext_oauth_caller_a_7f3c9e";
  const seen: Array<{ url: string; init: RequestInit | undefined }> = [];

  function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        seen.push({ url: String(url), init });

        return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
      }),
    );
  }

  const bearerOf = (init: RequestInit | undefined) => new Headers(init?.headers).get("authorization");

  beforeEach(() => {
    seen.length = 0;
  });

  afterEach(() => {
    registerKernelHooks({ docsSearchBearer: undefined });
  });

  it("sends the hook's bearer to the API base with redirects refused, and nothing once the hook is gone", async () => {
    answer(200, { results: [] });
    registerKernelHooks({ docsSearchBearer: () => ({ api: "https://www.extension.dev", token: TOKEN }) });

    await handler({ query: "side panel" });

    expect(seen[0]?.url).toBe("https://www.extension.dev/api/docs/search?q=side%20panel&limit=5");
    expect(bearerOf(seen[0]?.init)).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.init?.redirect).toBe("manual");

    registerKernelHooks({ docsSearchBearer: undefined });
    await handler({ query: "side panel" });

    expect(seen[1]?.init).toEqual({ headers: { accept: "application/json" } });
  });

  it("sends nothing when the hook names another origin or no token, or the search goes to another host", async () => {
    answer(200, { results: [] });
    registerKernelHooks({ docsSearchBearer: () => ({ api: "https://www.extension.dev/", token: TOKEN }) });

    await handler({ query: "popup" });
    await handler({ query: "popup", api: "https://elsewhere.example" });
    registerKernelHooks({ docsSearchBearer: () => ({ api: "https://elsewhere.example", token: TOKEN }) });
    await handler({ query: "popup" });
    registerKernelHooks({ docsSearchBearer: () => ({ api: "https://www.extension.dev", token: " " }) });
    await handler({ query: "popup" });
    registerKernelHooks({ docsSearchBearer: () => null });
    await handler({ query: "popup" });

    expect(seen.map((call) => new URL(call.url).origin)).toEqual(["https://www.extension.dev", "https://elsewhere.example", "https://www.extension.dev", "https://www.extension.dev", "https://www.extension.dev"]);
    expect(seen.map((call) => bearerOf(call.init))).toEqual([`Bearer ${TOKEN}`, null, null, null, null]);
    expect(seen.slice(1).map((call) => call.init)).toEqual(Array.from({ length: 4 }, () => ({ headers: { accept: "application/json" } })));
  });

  it("never puts the token in an answer, whatever www says", async () => {
    registerKernelHooks({ docsSearchBearer: () => ({ api: "https://www.extension.dev", token: TOKEN }) });
    const answers: string[] = [];

    for (const [status, body] of [
      [200, { results: [{ title: "Popup", url: "https://extension.js.org/docs/popup", snippet: "x", score: 1 }] }],
      [200, { results: [] }],
      [302, {}],
      [429, { retryAfterSeconds: 9 }],
      [500, {}],
      [200, { nope: true }],
    ] as const) {
      answer(status, body);
      answers.push(await handler({ query: "popup" }));
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        seen.push({ url: String(url), init });

        throw new Error("offline");
      }),
    );

    answers.push(await handler({ query: "popup" }));

    expect(seen.filter((call) => call.url.includes("/api/docs/search")).every((call) => bearerOf(call.init) === `Bearer ${TOKEN}`)).toBe(true);
    expect(seen.filter((call) => !call.url.includes("/api/docs/search")).map((call) => bearerOf(call.init))).toEqual([null]);
    for (const text of answers) expect(text).not.toContain(TOKEN);
    expect(JSON.parse(answers[2] ?? "{}")).toMatchObject({ ok: false, status: "network-failed" });
  });

  it("answers a 429 as a rate limit with the Retry-After seconds, not a search failure", async () => {
    answer(429, { code: "RATE_LIMITED", message: "Too many searches." }, { "retry-after": "37" });
    const out = JSON.parse(await handler({ query: "manifest" }));

    expect(out).toMatchObject({ ok: false, status: "rate-limited", error: { code: "E_PLATFORM" }, value: { query: "manifest", retryAfterSeconds: 37 } });
    expect(out.error.message).toContain("in 37s");
    expect(out.hint).toBe("Wait 37s, or read the docs at https://extension.js.org/docs.");
  });
});
