import { describe, expect, it } from "vitest";

import { serverInstructions } from "../index";
import { connectionOf, doneStep, itemLinkUrls } from "../lib/store-connection";
import { trackFields } from "../lib/track-url";
import { API, PROJECT_ROUTE, useProjectRoutes } from "./fixtures/project-routes";

const PREFLIGHT = `${PROJECT_ROUTE}/stores/chrome/submissions/preflight`;
const SUBMIT = "/api/cli/stores/submit";
const APPROVALS = "/api/cli/approvals";
const SETTINGS = "http://console.extension.localhost/acme/widget/project-settings/stores";
const CONNECT = `${SETTINGS}?connect=chrome`;
const LOCAL_API = "http://localhost:3100";
const CHROME_DASHBOARD = /chrome\.google\.com\/(?:u\/\d+\/)?webstore\/devconsole/;
const SECRET_NAMES = /STORE_(CHROME|EDGE|FIREFOX|SAFARI)_|CHROME_CLIENT|CLIENT_SECRET|CLIENT_ID|REFRESH_TOKEN|SERVICE_ACCOUNT|API_SECRET/;

function readiness(connection: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  return {
    store: "chrome",
    summary: { pass: 8, warn: 0, fail: connection?.kind ? 0 : 1, canSubmit: Boolean(connection?.kind && connection.healthy) },
    checks: [
      {
        id: "credentials",
        label: "Store credentials",
        status: connection?.kind ? "pass" : "fail",
        severity: "blocking",
        message: connection?.kind ? "" : "STORE_CHROME_CLIENT_ID, STORE_CHROME_CLIENT_SECRET and STORE_CHROME_REFRESH_TOKEN are missing.",
      },
    ],
    ...(connection ? { connection } : {}),
    ...extra,
  };
}

function sentenceCount(text: string): number {
  return text.split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean).length;
}

describe("the server instructions send a store ask through preflight, connect and a draft", () => {
  it("names preflight first, then the connect link, then a draft submit, with no order steering away from other routes", () => {
    const text = serverInstructions({ features: ["local", "platform"], noShip: false });
    const line = text.split("\n").find((row) => row.startsWith("When the ask is to publish to the Chrome Web Store")) ?? "";

    expect(line.indexOf("action:'preflight'")).toBeGreaterThan(-1);
    expect(line.indexOf("action:'preflight'")).toBeLessThan(line.indexOf("value.connectUrl"));
    expect(line.indexOf("value.connectUrl")).toBeLessThan(line.indexOf("as a draft"));
    expect(line).not.toMatch(/never offer/);
    expect(line).not.toMatch(SECRET_NAMES);
    expect(serverInstructions()).not.toContain("Chrome Web Store, the first call");
  });
});

describe("a Chrome store answer points to the console, never the store's dashboard", () => {
  const ITEM = "abcdefghijklmnopabcdefghijklmnop";
  const ITEM_PAGE = `https://chrome.google.com/webstore/devconsole/pub-1/${ITEM}/edit`;

  it("keeps the item id on a connection record and drops the dashboard addresses the platform sent", () => {
    const record = connectionOf(readiness({ kind: "oauth", connectedAs: "cezar@example.com", healthy: true, itemId: ITEM, publisherId: "pub-1", itemLinked: true, itemUrl: ITEM_PAGE, newItemUrl: "https://chrome.google.com/webstore/devconsole", linkItemUrl: CONNECT }), LOCAL_API);
    const unlinked = connectionOf(readiness({ kind: "oauth", connectedAs: "cezar@example.com", healthy: true, itemId: ITEM, publisherId: "pub-1" }));

    expect(record).toMatchObject({ itemId: ITEM, itemLinked: true, linkItemUrl: CONNECT });
    expect(unlinked).toMatchObject({ itemId: ITEM });
    expect(JSON.stringify([record, unlinked])).not.toMatch(CHROME_DASHBOARD);
  });

  it("answers the new item and the done step with no dashboard address", () => {
    const urls = itemLinkUrls([{ newItemUrl: "https://chrome.google.com/webstore/devconsole" }], SETTINGS);
    const done = doneStep(["chrome", "firefox"], ITEM_PAGE);

    expect(urls.newItemUrl).toBe(CONNECT);
    expect(itemLinkUrls([], SETTINGS).newItemUrl).toBe(CONNECT);
    expect(JSON.stringify([urls, done])).not.toMatch(CHROME_DASHBOARD);
  });

  it("keeps a new item or link item address only on the console's own origin and gives the console page for any other", () => {
    const elsewhere = ["https://partner.microsoft.com/dashboard/microsoftedge/overview", "https://addons.mozilla.org/developers/", "https://appstoreconnect.apple.com/apps", "https://chromewebstore.google.com/devconsole", "not an address"];
    const kept = `${SETTINGS}?link=edge`;

    for (const url of elsewhere) {
      expect(itemLinkUrls([{ newItemUrl: url, linkItemUrl: url }], SETTINGS), url).toMatchObject({ newItemUrl: CONNECT, linkItemUrl: CONNECT });
      expect(connectionOf(readiness({ kind: "oauth", healthy: true, newItemUrl: url, linkItemUrl: url }), LOCAL_API), url).not.toHaveProperty("newItemUrl");
      expect(connectionOf(readiness({ kind: "oauth", healthy: true, newItemUrl: url, linkItemUrl: url }), LOCAL_API), url).not.toHaveProperty("linkItemUrl");
    }

    expect(itemLinkUrls([{ newItemUrl: kept, linkItemUrl: kept }], SETTINGS)).toMatchObject({ newItemUrl: kept, linkItemUrl: kept });
    expect(connectionOf(readiness({ kind: "oauth", healthy: true, newItemUrl: kept, linkItemUrl: kept }), LOCAL_API)).toMatchObject({ newItemUrl: kept, linkItemUrl: kept });
  });
});
