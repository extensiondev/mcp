import { describe, expect, it } from "vitest";

import { tokenRefusal } from "../lib/project-api";
import { handler as status, schema } from "../tools/release-status";
import { API, PROJECT_ROUTE, useProjectRoutes } from "./fixtures/project-routes";

describe("extension_release_read reads the latest release runs, the Chrome rollout and whether a cut could build", () => {
  const platform = useProjectRoutes("extdev-ship-reads-");

  it("offers runs, rollout and cut as sections", () => {
    expect(schema.inputSchema.properties.include.items.enum).toEqual(["releases", "stores", "history", "runs", "rollout", "cut", "listing", "audience"]);
  });
});

describe("a route closed to logins names the one that is open, or the person who can act", () => {
  it.each([
    ["PROMOTE_THROUGH_CLI_ROUTE", "extension_release_promote"],
    ["SUBMIT_THROUGH_CLI_ROUTE", "extension_submit"],
    ["RELEASE_DELETE_NEEDS_A_PERSON", "console"],
    ["CONNECTED_APP_SCOPE", "console"],
  ])("%s", (code, next) => {
    const known = tokenRefusal(code);

    expect(known?.status).toBe("refused");
    expect(known?.hint).toContain(next);
  });

  it("gives a connected app refused on a store connect the project's store settings page, where the key is typed", () => {
    const page = "https://console.extension.dev/acme/web/project-settings/stores";
    const known = tokenRefusal("CONNECTED_APP_SCOPE", { workspace: "acme", project: "acme/web", storePage: page });

    expect(known?.hint).toContain(`give the person ${page}, the project's store settings, where they connect the store and type its key`);
    expect(known?.hint).toContain("Never ask for a key or take one pasted in the chat: a key is typed only in the extension.dev console.");
  });

  it("names no command, package or terminal when a connected app reads outside its projects", () => {
    const hint = tokenRefusal("CONNECTED_APP_SCOPE")?.hint ?? "";

    expect(hint).toContain("are read in the extension.dev console.");
    expect(hint).not.toMatch(/npx|@extension\.dev\/mcp|terminal|local server/i);
  });
});
