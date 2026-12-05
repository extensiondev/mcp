import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { bulletLine, storeOwnLinesBody } from "../lib/store-md-bullets";
import { listingForStore, parseStoreMdListing } from "../lib/store-md-listing";
import { readLocalListing } from "../lib/submit-facts-local";

import type { LocalListing } from "../lib/store-listing-local";

const HOST_REASON = "Asked for one site at a time when the user allows it; nothing at install.";

const HANDS_FREE = (hostBullet: string, visibility = "### Visibility\n\n- Visibility: unlisted\n") => `# Store metadata

## Listing

- Name: Hands-free
- Summary: Browse with your head and face.

## Chrome Web Store

### Single purpose

Control web pages hands-free with your head and face.

### Permissions justification

- sidePanel: The side panel is the extension's only interface.
- offscreen: Chrome lets a camera run with no window only in an offscreen document.
- storage: Remembers the settings on the device.
- tabs: Finds the tab the user is looking at.
- scripting: Injects the pointer overlay into the page the user is looking at.
${hostBullet}
- No content scripts are declared in the manifest; the overlay is registered at run time.

### Test instructions

1. Click the toolbar button to open the side panel.

${visibility}`;

const chrome = (storeMd: string) => listingForStore(parseStoreMdListing(storeMd), "chrome").listing;

function localOf(storeMd: string): LocalListing {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-host-bullets-"));
  fs.writeFileSync(path.join(root, "STORE.md"), storeMd);

  const local = readLocalListing(root, "chrome");
  if ("problem" in local) throw new Error(local.problem);

  return local;
}

describe("a justification bullet keyed by a host pattern (ledger 302)", () => {
  it("reads the key up to the first colon followed by a space, so a host pattern is a key", () => {
    expect(bulletLine(`- *://*/*: ${HOST_REASON}`)).toEqual({ key: "*://*/*", value: HOST_REASON });
    expect(bulletLine(`- https://*.example.com/*: ${HOST_REASON}`)).toEqual({ key: "https://*.example.com/*", value: HOST_REASON });
    expect(bulletLine("- Description:")).toEqual({ key: "Description", value: "" });
    expect(bulletLine("- Privacy policy URL: https://example.com/privacy")).toEqual({ key: "Privacy policy URL", value: "https://example.com/privacy" });
    expect(bulletLine("- Homepage:https://example.com")).toBeNull();
    expect(bulletLine("plain prose: not a bullet")).toBeNull();
  });

  it("strips the backticks or quotes an author wraps the pattern in", () => {
    expect(bulletLine(`- \`*://*/*\`: ${HOST_REASON}`)).toEqual({ key: "*://*/*", value: HOST_REASON });
    expect(bulletLine(`- "*://*/*": ${HOST_REASON}`)).toEqual({ key: "*://*/*", value: HOST_REASON });
  });
});

describe("the store section's own lines are read under any sub-heading (ledger 303)", () => {
  it("reads `- Visibility:` under a `### Visibility` sub-heading of `## Chrome Web Store`, and at the top of the section", () => {
    expect(chrome(HANDS_FREE(`- *://*/*: ${HOST_REASON}`)).visibility).toBe("unlisted");
    expect(chrome(HANDS_FREE(`- *://*/*: ${HOST_REASON}`, "").replace("## Chrome Web Store\n", "## Chrome Web Store\n\n- Visibility: public\n")).visibility).toBe("public");
    expect(chrome(HANDS_FREE(`- *://*/*: ${HOST_REASON}`, "")).visibility).toBeUndefined();
  });

  it("leaves the `### Permissions justification` bullets out of the store's own lines", () => {
    const body = storeOwnLinesBody("\n- Visibility: unlisted\n\n### Permissions justification\n\n- name: Reads the name.\n\n### Visibility\n\n- Summary: For the store.\n");

    expect(body).toContain("- Visibility: unlisted");
    expect(body).toContain("- Summary: For the store.");
    expect(body).not.toContain("- name: Reads the name.");

    const listing = chrome(HANDS_FREE("- name: Reads the name."));

    expect(listing.title).toBe("Hands-free");
    expect(listing.permissionJustifications!.map((entry) => entry.permission)).toContain("name");
  });
});

const VISIONARIO_MATCH = "https://visionario.cezaraugusto.com/key*";
const CONTENT_SCRIPT_BULLET = `- One content script is declared, on \`${VISIONARIO_MATCH}\` only: it reads the key the user opens and nothing else.`;
const PRO_BULLET = "- Pro: a paid upgrade that unlocks more boards.";

const VISIONARIO = (extra = "") => `# Store metadata

## Listing

- Name: Visionario
- Summary: Boards for your ideas.

## Chrome Web Store

### Permissions justification

- storage: Keeps the boards on the device.
${CONTENT_SCRIPT_BULLET}
${PRO_BULLET}
${extra}
### Visibility

- Visibility: unlisted
`;

describe("a justification is recorded only for what the manifest requests (ledger 1251)", () => {
  it("keys a bullet that names a match mid-sentence by that match, and names the bullet that justifies nothing", () => {
    const read = listingForStore(parseStoreMdListing(VISIONARIO()), "chrome");

    expect(read.listing.permissionJustifications).toEqual([
      { permission: "storage", justification: "Keeps the boards on the device." },
      { permission: VISIONARIO_MATCH, justification: CONTENT_SCRIPT_BULLET.slice(2) },
    ]);

    expect(read.skipped).toEqual([`the permission justification bullet "${PRO_BULLET}" names no permission or host pattern, so it was left out`]);
  });

  it("maps every bullet against the project's manifest, content script matches included, and names each one it could not map", () => {
    const storeMd = VISIONARIO("- tabs: Finds the open board.\n- The side panel shows the boards, which is why sidePanel is asked for.\n");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-justify-"));

    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "STORE.md"), storeMd);
    fs.writeFileSync(
      path.join(root, "src", "manifest.json"),
      JSON.stringify({ permissions: ["storage"], "chromium:permissions": ["storage", "sidePanel"], content_scripts: [{ matches: [VISIONARIO_MATCH], js: ["key.js"] }] }),
    );

    const local = readLocalListing(root, "chrome");
    if ("problem" in local) throw new Error(local.problem);

    expect(local.patch.listing.permissionJustifications!.map((row) => row.permission)).toEqual(["storage", VISIONARIO_MATCH, "sidePanel"]);
    expect(local.skipped).toEqual([
      `the permission justification bullet "${PRO_BULLET}" names no permission or host the manifest requests, so it was left out`,
      'the permission justification bullet "- tabs: Finds the open board." is keyed by tabs, which the manifest does not request, so it was left out',
    ]);
  });

  it("keys a bullet with a store note before the colon by its permission and gives the reason to the stores the note names (ledger 1551)", () => {
    const storeMd = VISIONARIO("- scripting (Chrome and Edge): Draws the board on the page.\n- tabs (Edge only): Finds the open board.\n- activeTab (optional): Reads the tab the user clicks on.\n");
    const parsed = parseStoreMdListing(storeMd);
    const requests = { permissions: ["storage", "scripting", "tabs", "activeTab"], hostPatterns: [VISIONARIO_MATCH] };

    expect(listingForStore(parsed, "chrome").listing.permissionJustifications).toContainEqual({ permission: "scripting", justification: "Draws the board on the page." });
    expect(listingForStore(parsed, "chrome", requests).listing.permissionJustifications!.map((entry) => entry.permission)).toEqual(["storage", "scripting", "activeTab", VISIONARIO_MATCH]);
    expect(listingForStore(parsed, "edge", requests).listing.permissionJustifications!.map((entry) => entry.permission)).toEqual(["storage", "scripting", "tabs", "activeTab", VISIONARIO_MATCH]);
  });
});

const NO_BULLETS = "STORE.md has no `### Permissions justification` bullets";
const REQUESTS = "the Chrome package of build 154767e requests *://*/*, which no bullet under `### Permissions justification` names";
const VISIBILITY_MESSAGE =
  "A new Chrome item defaults to Public in the dashboard, and this project's intent is Unlisted (the least public default, since STORE.md has no `- Visibility:` line). Google's API does not answer visibility, so set and confirm it on the Distribution tab of the item's dashboard.";
const HOST_MESSAGE =
  "the production Chrome package of build 154767e reaches *://*/*, which no bullet under `### Permissions justification` in STORE.md names. Add a reason for each, then paste it on the Privacy tab.";

const row = (id: string, actual: string, status = "missing") => ({
  id,
  label: id,
  required: true,
  format: "",
  status: status as "missing" | "unknown",
  satisfiedBy: "store-dashboard",
  how: "",
  actual,
});
