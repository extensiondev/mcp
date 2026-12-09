// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import { describe, it, expect, afterEach, vi } from "vitest";

import { registerSession, removeSession, removeSessionMarker } from "../lib/process-manager";
import { encodeRdpPacket, RdpPacketDecoder } from "../lib/rdp";
import { actFailure, actVerbAnswer } from "./fixtures/engine-answers";
import { askedEvaluateText } from "./fixtures/rdp-evaluate-text";

import type * as ActModule from "../lib/act";
import type * as CdpPortModule from "../lib/cdp-port";

const engineRefusal = () =>
  actVerbAnswer(
    actFailure("open", {
      name: "Unsupported",
      message: "chrome.action not available (engine: firefox)",
      engine: "firefox",
      code: "E_NOT_IMPLEMENTED",
    }),
    "extension_open",
  );

const calls: string[][] = [];
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      calls.push(cli);

      return engineRefusal();
    },
  };
});

let rdpPort: number | null = null;
vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return {
    ...actual,
    resolveCdpPort: async () => null,
    resolveRdpPort: async () =>
      rdpPort === null ? null : { port: rdpPort, source: "contract" as const },
  };
});

const open = await import("../tools/open");

const ADDON_ID = "sidebar@extension.js";
type Packet = Record<string, unknown>;
const servers: net.Server[] = [];
const dirs: string[] = [];

type PermissionSet = { permissions: string[]; origins: string[] };
type StoreCall = { call: "add" | "remove"; id: string; perms: PermissionSet };
type FakeParent = {
  port: number;
  clicks: Array<{ api: string; addon: string }>;
  evaluations: string[];
  store: StoreCall[];
  held: { permissions: Set<string>; origins: Set<string> };
  sandbox: Record<string, unknown>;
};

class MatchPattern {
  constructor(readonly pattern: string) {}
}

function firefoxParent(optional: PermissionSet = { permissions: [], origins: [] }, storeTellsExtension = true): Promise<FakeParent> {
  const clicks: Array<{ api: string; addon: string }> = [];
  const evaluations: string[] = [];
  const store: StoreCall[] = [];
  const held = { permissions: new Set<string>(), origins: new Set<string>() };
  const win = { kind: "navigator:browser" };
  const extension = {
    id: ADDON_ID,
    optionalPermissions: optional.permissions,
    optionalOrigins: { subsumes: (asked: MatchPattern) => optional.origins.includes(asked.pattern) },
    hasPermission: (name: string) => held.permissions.has(name),
    allowedOrigins: { subsumes: (asked: MatchPattern) => held.origins.has(asked.pattern) },
    emit: (event: string, change: PermissionSet) => {
      for (const key of ["permissions", "origins"] as const) {
        for (const entry of change[key]) held[key][event === "add-permissions" ? "add" : "delete"](entry);
      }
    },
  };

  const storeCall = (call: "add" | "remove") => async (id: string, perms: PermissionSet, emitter?: typeof extension) => {
    store.push({ call, id, perms: { permissions: [...perms.permissions], origins: [...perms.origins] } });
    if (storeTellsExtension) emitter?.emit(`${call}-permissions`, perms);
  };

  const actionFor = (api: string) => (ext: { id: string }) => ({
    triggerAction: (w: unknown) => {
      if (w === win) clicks.push({ api, addon: ext.id });
    },
  });
  const context = vm.createContext({
    MatchPattern,
    WebExtensionPolicy: {
      getByID: (id: string) => (id === ADDON_ID ? { extension } : null),
      getByHostname: () => null,
    },
    ChromeUtils: {
      importESModule: (url: string) =>
        url === "resource://gre/modules/ExtensionParent.sys.mjs"
          ? {
              ExtensionParent: {
                apiManager: {
                  global: {
                    browserActionFor: actionFor("browserAction"),
                    pageActionFor: actionFor("pageAction"),
                  },
                },
              },
            }
          : url === "resource://gre/modules/ExtensionPermissions.sys.mjs"
            ? { ExtensionPermissions: { add: storeCall("add"), remove: storeCall("remove") } }
            : {},
    },
    Services: { wm: { getMostRecentWindow: (type: string) => (type === "navigator:browser" ? win : null) } },
  });
  let nextResult = 0;
  const server = net.createServer((socket) => {
    const decoder = new RdpPacketDecoder();
    const send = (packet: Packet) => socket.write(encodeRdpPacket(packet));
    send({ from: "root", applicationType: "browser" });
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      for (const packet of decoder.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))) {
        if (packet.type === "getProcess") {
          send({ from: "root", processDescriptor: { actor: "process0", id: 0, isParent: true } });
        } else if (packet.type === "getTarget") {
          send({ from: packet.to, process: { actor: "parent1", consoleActor: "console0" } });
        } else if (packet.type === "evaluateJSAsync") {
          const resultID = `r${nextResult++}`;
          send({ from: "console0", resultID });
          evaluations.push(String(packet.text));
          const result = vm.runInContext(askedEvaluateText(packet.text), context) as unknown;
          setTimeout(() => send({ from: "console0", type: "evaluationResult", resultID, result }), 0);
        }
      }
    });
  });
  servers.push(server);

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ port: (server.address() as net.AddressInfo).port, clicks, evaluations, store, held, sandbox: context });
    });
  });
}

function project(manifest: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-open-gecko-toolbar-"));
  dirs.push(dir);
  const dist = path.join(dir, "dist", "firefox");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(manifest));

  return dir;
}

const MV2 = {
  manifest_version: 2,
  name: "Sidebar",
  browser_specific_settings: { gecko: { id: ADDON_ID } },
  sidebar_action: { default_panel: "sidebar/index.html" },
  background: { scripts: ["background.js"] },
};

afterEach(async () => {
  calls.length = 0;
  rdpPort = null;

  for (const d of dirs.splice(0)) {
    for (const browser of ["firefox", "chrome"]) {
      removeSession(d, browser);
      removeSessionMarker(d, browser);
    }

    fs.rmSync(d, { recursive: true, force: true });
  }

  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

describe("extension_open surface action on a Firefox MV2 build with a popup-less toolbar button", () => {
  it.each([
    ["browser_action", "browserAction"],
    ["page_action", "pageAction"],
  ])("clicks the %s button through the browser's own toolbar action", async (key, api) => {
    const fake = await firefoxParent();
    rdpPort = fake.port;
    const dir = project({ ...MV2, [key]: { default_title: "Open the sidebar" } });

    const result = JSON.parse(
      await open.handler({ projectPath: dir, browser: "firefox", surface: "action", timeout: 15000 }),
    );

    expect(result.ok).toBe(true);
    expect(result.status).toBe("triggered");
    expect(result.value).toMatchObject({ triggered: "onClicked", manifestKey: key });
    expect(fake.clicks).toEqual([{ api, addon: ADDON_ID }]);
    expect(JSON.stringify(result)).not.toContain("declares no action");
  });

  it("names the button it found and only routes that work when the click cannot be replayed", async () => {
    const dir = project({ ...MV2, browser_action: { default_title: "Open the sidebar" } });

    const result = JSON.parse(
      await open.handler({ projectPath: dir, browser: "firefox", surface: "action", timeout: 15000 }),
    );
    const said = JSON.stringify(result);

    expect(result.ok).toBe(false);
    expect(result.error.message).toContain("browser_action");
    expect(said).not.toContain("declares no action");
    expect(said).not.toContain("how the extension is built");
    expect(result.hint).toContain('surface: "side-panel"');
    expect(result.hint).toContain('context: "background"');
    expect(said).not.toContain("asTab");
    expect(said).not.toContain("headless: false");
  });
});

describe("extension_open grantPermissions on Firefox grants a declared optional permission from the parent process", () => {
  const HOSTILE = 'tabs"]}; globalThis.pwned = true; ({"x":["';
  const SITE = "https://example.com/*";
  const MV3 = {
    manifest_version: 3,
    name: "Site access",
    browser_specific_settings: { gecko: { id: ADDON_ID } },
    action: { default_popup: "popup.html" },
    optional_permissions: ["bookmarks", HOSTILE],
    host_permissions: ["*://*.example.com/*"],
  };
  const OPTIONAL = { permissions: ["bookmarks", HOSTILE], origins: [SITE] };

  async function session(extra: { customProfile?: boolean; headless?: boolean } | null, optional = OPTIONAL, storeTellsExtension = true, browser = "firefox") {
    const fake = await firefoxParent(optional, storeTellsExtension);
    rdpPort = fake.port;
    const dir = project(MV3);
    if (browser !== "firefox") fs.cpSync(path.join(dir, "dist", "firefox"), path.join(dir, "dist", browser), { recursive: true });
    if (extra) registerSession({ pid: process.pid, browser, projectPath: dir, command: "dev", headless: true, ...extra });

    const call = async (args: Record<string, unknown>) => JSON.parse(await open.handler({ projectPath: dir, browser, timeout: 15000, ...args }));

    return { fake, call };
  }

  it("grants a declared origin and permission through ExtensionPermissions.add, reads them back, and revokes them the same way", async () => {
    const { fake, call } = await session({});

    const granted = await call({ grantPermissions: { permissions: ["bookmarks"], origins: [SITE] } });

    expect(granted).toMatchObject({ ok: true, status: "granted", value: { granted: { permissions: ["bookmarks"], origins: [SITE] }, changed: { permissions: ["bookmarks"], origins: [SITE] }, via: "browser-extension-permissions" } });
    expect(fake.store).toEqual([{ call: "add", id: ADDON_ID, perms: { permissions: ["bookmarks"], origins: [SITE] } }]);
    expect(granted.warnings.join(" ")).toMatch(/no person answered a prompt.*button handler did not run.*permissions\.onAdded fires in the extension for what changed \(permissions: bookmarks; origins: https:\/\/example\.com\/\*\)/);
    expect(granted.hint).toContain("a person clicks it in a headed session (extension_dev {headless: false, replace: true}).");
    expect(JSON.stringify(granted).split("headless: false").length).toBe(2);
    expect(calls).toEqual([]);

    const again = await call({ grantPermissions: { permissions: ["bookmarks"] } });

    expect(again.value.changed).toEqual({ permissions: [], origins: [] });
    expect(again.warnings.join(" ")).toContain("already held, so nothing changed and permissions.onAdded did not fire");

    const revoked = await call({ revokePermissions: { permissions: ["bookmarks"], origins: [SITE] } });

    expect(revoked).toMatchObject({ ok: true, status: "revoked", value: { revoked: { permissions: ["bookmarks"], origins: [SITE] } } });
    expect(fake.store[fake.store.length - 1]).toEqual({ call: "remove", id: ADDON_ID, perms: { permissions: ["bookmarks"], origins: [SITE] } });
    expect([...fake.held.permissions, ...fake.held.origins]).toEqual([]);
  });

  it("refuses what the manifest does not declare as optional, names what it declares, and evaluates nothing", async () => {
    const { fake, call } = await session({});

    const result = await call({ grantPermissions: { permissions: ["history"], origins: ["https://example.org/*"] } });

    expect(result).toMatchObject({ ok: false, error: { code: "E_BAD_REQUEST", name: "NotDeclaredOptional" } });
    expect(result.error.message).toContain("does not declare as optional: permissions: history; origins: https://example.org/*");
    expect(result.hint).toContain("origins: *://*.example.com/*");
    expect(result.value.declared.permissions).toEqual(["bookmarks", HOSTILE]);
    expect((await call({ grantPermissions: {} })).error.name).toBe("NothingAsked");
    expect((await call({ grantPermissions: { origins: ["example.com"] } })).error.name).toBe("NotAMatchPattern");
    expect((await call({ grantPermissions: { permissions: ["bookmarks"] }, surface: "popup" })).error.message).toContain("also passed surface");
    expect(fake.evaluations).toEqual([]);
    expect(fake.store).toEqual([]);
  });

  it.each([
    ["a browser this server did not launch", null, "SessionNotOwned", "E_NO_SESSION", "started outside this server"],
    ["a profile the caller named", { customProfile: true }, "ProfileNotOwned", "E_SESSION_NOT_OWNED", "launched with a profile the caller named"],
  ])("refuses in %s, with nothing evaluated", async (_where, extra, name, code, words) => {
    const { fake, call } = await session(extra);

    const result = await call({ grantPermissions: { permissions: ["bookmarks"] } });

    expect(result).toMatchObject({ ok: false, status: "permission-change-refused", error: { code, name } });
    expect(result.error.message).toContain(words);
    expect(fake.evaluations).toEqual([]);
  });

  it("1867: refuses on Chromium as Firefox only, and names the person's click where the session can show one", async () => {
    const { fake, call } = await session({}, OPTIONAL, true, "chrome");

    const result = await call({ grantPermissions: { permissions: ["bookmarks"] } });

    expect(result).toMatchObject({ ok: false, status: "unsupported-browser", error: { code: "E_UNSUPPORTED_BROWSER" } });
    expect(result.error.message).toContain("grantPermissions is Firefox only");
    expect(result.hint).toContain("a person clicks the extension's own button and answers the browser's prompt in a headed session (extension_dev {headless: false, replace: true})");
    expect(result.hint).not.toContain("the session's window");
    const headed = await session({ headless: false }, OPTIONAL, true, "chrome");
    expect((await headed.call({ grantPermissions: { permissions: ["bookmarks"] } })).hint).toContain("answers the browser's prompt in the session's window.");
    expect(fake.evaluations).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("carries a hostile name into the parent process as data, never as code", async () => {
    const { fake, call } = await session({});

    const result = await call({ grantPermissions: { permissions: [HOSTILE] } });

    expect(result.ok).toBe(true);
    expect(fake.store).toEqual([{ call: "add", id: ADDON_ID, perms: { permissions: [HOSTILE], origins: [] } }]);
    expect(fake.sandbox.pwned).toBeUndefined();
    expect(vm.runInContext("typeof pwned", fake.sandbox as vm.Context)).toBe("undefined");
  });

  it("answers not ok when the read after the grant does not show it, and when the browser holds it as not optional", async () => {
    const dropped = await session({}, OPTIONAL, false);
    const unread = await dropped.call({ grantPermissions: { permissions: ["bookmarks"] } });

    expect(dropped.fake.store).toHaveLength(1);
    expect(unread).toMatchObject({ ok: false, status: "permission-not-granted", error: { name: "ChangeNotHeld" }, value: { held: { permissions: [], origins: [] } } });
    expect(unread.error.message).toContain("does not hold permissions: bookmarks; origins: none when read back");

    const older = await session({}, { permissions: [], origins: [] });
    const refused = await older.call({ grantPermissions: { permissions: ["bookmarks"] } });

    expect(refused).toMatchObject({ ok: false, error: { code: "E_BAD_REQUEST", name: "NotDeclaredOptional" } });
    expect(refused.error.message).toContain("Firefox does not hold as optional for this add-on: permissions: bookmarks");
    expect(older.fake.store).toEqual([]);
  });
});
