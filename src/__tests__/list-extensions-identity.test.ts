import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { readyContract } from "./fixtures/engine-answers";
import { unpackedExtensionId } from "../lib/extension-identity";

import type * as CdpPortModule from "../lib/cdp-port";

let cdpTargets: Array<{ type: string; url: string }> = [];
let domainInfo: Record<string, { name: string; version: string }> = {};
let loadedExtensions: Array<{ id: string; name: string; version: string; path: string }> | null = null;

vi.mock("../lib/cdp-port", async (importOriginal) => {
  const actual = await importOriginal<typeof CdpPortModule>();

  return { ...actual, resolveCdpPort: async () => ({ port: 9222, source: "contract" as const }) };
});

vi.mock("../lib/cdp", () => {
  class CDPClient {
    static async discoverBrowserWsUrl() {
      return "ws://127.0.0.1:9222/devtools/browser/x";
    }
    async connect() {}
    async getTargets() {
      return cdpTargets;
    }
    async sendCommand(method: string, params?: Record<string, unknown>) {
      if (method === "Extensions.getExtensions") {
        if (!loadedExtensions) throw new Error("'Extensions.getExtensions' wasn't found");

        return { extensions: loadedExtensions };
      }

      if (method === "Extensions.getExtensionInfo") {
        const info = domainInfo[String(params?.extensionId)];
        if (!info) throw new Error("Extension not found");

        return { extensionInfo: info };
      }

      return {};
    }
    disconnect() {}
  }

  return { CDPClient };
});

const listExtensions = await import("../tools/list-extensions");

const MANAGER_ID = "kgdaecdpfkikjncaalnmmnjjfpofkcbl";

function swTarget(id: string): { type: string; url: string } {
  return {
    type: "service_worker",
    url: `chrome-extension://${id}/background/service_worker.js`,
  };
}

const tmpDirs: string[] = [];

function project(
  contract: Record<string, unknown> = {},
  opts: { distManifest?: Record<string, unknown> | null } = {},
): { dir: string; distPath: string; id: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-list-ext-"));
  tmpDirs.push(dir);
  const distPath = path.join(dir, "dist", "chrome");
  const readyDir = path.join(dir, "dist", "extension-js", "chrome");
  fs.mkdirSync(readyDir, { recursive: true });
  fs.writeFileSync(
    path.join(readyDir, "ready.json"),
    JSON.stringify(readyContract("dev", "chrome", {
      cdpPort: 9222,
      distPath,
      extensionId: undefined,
      extensionName: undefined,
      extensionVersion: undefined,
      ...contract,
    })),
  );

  if (opts.distManifest !== undefined && opts.distManifest !== null) {
    fs.mkdirSync(distPath, { recursive: true });
    fs.writeFileSync(
      path.join(distPath, "manifest.json"),
      JSON.stringify(opts.distManifest),
    );
  }

  return { dir, distPath, id: unpackedExtensionId(distPath) };
}

afterEach(() => {
  cdpTargets = [];
  domainInfo = {};
  loadedExtensions = null;

  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("ownExtension is the contract's identity", () => {
  it("marks the id the contract stamps, not the dist path hash, as own", async () => {
    const stamped = "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz".replace(/z/g, "p");
    const p = project({ extensionId: stamped });
    cdpTargets = [swTarget(stamped), swTarget(p.id)];
    domainInfo = {};
    const out = JSON.parse(await listExtensions.handler({ projectPath: p.dir }));
    const rows = out.value.extensions as Array<{ id: string; ownExtension?: boolean }>;
    expect(rows.find((r) => r.id === stamped)?.ownExtension).toBe(true);
    expect(rows.find((r) => r.id === p.id)?.ownExtension).not.toBe(true);
    expect(out.value.ownExtensionId).toBe(stamped);
  });

  it("never marks a companion the contract lists under managedExtensions as own", async () => {
    const companion = "abcdabcdabcdabcdabcdabcdabcdabcd";
    const p = project({ managedExtensions: [{ id: companion, name: "Extension.js DevTools" }] });
    cdpTargets = [swTarget(companion)];
    domainInfo = {};
    const out = JSON.parse(await listExtensions.handler({ projectPath: p.dir }));
    const rows = out.value.extensions as Array<{ id: string; ownExtension?: boolean }>;
    expect(rows.find((r) => r.id === companion)?.ownExtension).not.toBe(true);
  });
});

describe("an extension_start session read before Chrome writes its profile file", () => {
  const COPY = "ahfnlcgcepomkbjegepcaiikekghihnp";
  const STALE = "abcdabcdabcdabcdabcdabcdabcdabcd";

  function started(extra: Record<string, unknown> = {}) {
    const p = project({ command: "preview", extensionName: "word-count", extensionVersion: "1.0.0", extensionId: COPY, extensionIdSource: "browser", ...extra });
    const profilePath = path.join(p.dir, "profile");
    const ready = path.join(p.dir, "dist", "extension-js", "chrome", "ready.json");
    fs.writeFileSync(ready, JSON.stringify({ ...JSON.parse(fs.readFileSync(ready, "utf8")), profilePath }));

    return {
      ...p,
      profile(ids: string[]) {
        fs.mkdirSync(path.join(profilePath, "Default"), { recursive: true });
        const settings = Object.fromEntries(ids.map((id) => [id, { location: 4, manifest: { name: "word-count", version: "1.0.0" } }]));
        fs.writeFileSync(path.join(profilePath, "Default", "Secure Preferences"), JSON.stringify({ extensions: { settings } }));
      },
    };
  }

  it("1604: marks the running copy, notes the old dist copy Chrome also loaded and drops a leftover it did not load", async () => {
    const p = started();
    p.profile([p.id, STALE]);
    loadedExtensions = [
      { id: p.id, name: "word-count", version: "1.0.0", path: p.distPath },
      { id: COPY, name: "word-count", version: "1.0.0", path: path.join(p.dir, "controlled") },
    ];

    const { value } = JSON.parse(await listExtensions.handler({ projectPath: p.dir }));

    expect(value.ownExtensionId).toBe(COPY);
    expect(value.extensions.map((e: { id: string }) => e.id)).toEqual([COPY, p.id]);
    expect(value.extensions[1].ownExtension).toBeUndefined();
    expect(value.extensions[1].note).toContain(`loaded from ${p.distPath}`);
  });

  it("1604, 1607: on a browser with no loaded list, lists the id it answered at load and says the rest may be missing", async () => {
    const p = started();
    p.profile([p.id]);

    const out = JSON.parse(await listExtensions.handler({ projectPath: p.dir }));

    expect(out.value.ownExtensionId).toBe(COPY);
    expect(out.value.extensions.find((e: { id: string }) => e.id === p.id).ownExtension).toBeUndefined();
    expect(out.warnings.join(" ")).toContain("This list may not be complete yet");
  });

  it("1607: warns instead of answering a bare empty list when nothing names the extension yet", async () => {
    const p = started({ extensionIdSource: undefined });

    const out = JSON.parse(await listExtensions.handler({ projectPath: p.dir }));

    expect(out.value.count).toBe(0);
    expect(out.warnings.join(" ")).toContain("This list may not be complete yet");
  });
});

describe("list-extensions own-extension identity", () => {
  it("flags the session's extension and names it from the ready contract", async () => {
    const p = project({ extensionName: "My Ext", extensionVersion: "2.1.0" });
    cdpTargets = [swTarget(MANAGER_ID), swTarget(p.id)];

    const result = JSON.parse(
      await listExtensions.handler({ projectPath: p.dir }),
    );

    expect(result.value.ownExtensionId).toBe(p.id);
    const own = result.value.extensions.find(
      (e: Record<string, unknown>) => e.id === p.id,
    );
    expect(own).toMatchObject({
      ownExtension: true,
      name: "My Ext",
      version: "2.1.0",
      source: "session-contract",
    });

    expect(own.note).toBeUndefined();
  });

  it("sorts the own extension first", async () => {
    const p = project({ extensionName: "Zzz Last Alphabetically" });
    cdpTargets = [swTarget(MANAGER_ID), swTarget(p.id)];
    domainInfo[MANAGER_ID] = { name: "AAA Manager", version: "1.0" };

    const result = JSON.parse(
      await listExtensions.handler({ projectPath: p.dir }),
    );

    expect(result.value.extensions[0].id).toBe(p.id);
    expect(result.value.extensions[0].ownExtension).toBe(true);
  });

  it("keeps the Extensions-domain identity when the browser provides one", async () => {
    const p = project({ extensionName: "Contract Name" });
    cdpTargets = [swTarget(p.id)];
    domainInfo[p.id] = { name: "Browser Name", version: "3.0.0" };

    const result = JSON.parse(
      await listExtensions.handler({ projectPath: p.dir }),
    );

    expect(result.value.extensions[0]).toMatchObject({
      ownExtension: true,
      name: "Browser Name",
      version: "3.0.0",
      source: "extensions-domain",
    });
  });

  it("falls back to the built manifest when the contract predates the identity stamp", async () => {
    const p = project(
      {},
      { distManifest: { name: "Dist Manifest Ext", version: "0.9.0" } },
    );
    cdpTargets = [swTarget(p.id)];

    const result = JSON.parse(
      await listExtensions.handler({ projectPath: p.dir }),
    );

    expect(result.value.extensions[0]).toMatchObject({
      ownExtension: true,
      name: "Dist Manifest Ext",
      version: "0.9.0",
      source: "session-contract",
    });
  });

  it("does not surface a raw __MSG_ placeholder as the name", async () => {
    const p = project(
      {},
      { distManifest: { name: "__MSG_appName__", version: "0.9.0" } },
    );
    cdpTargets = [swTarget(p.id)];

    const result = JSON.parse(
      await listExtensions.handler({ projectPath: p.dir }),
    );

    const own = result.value.extensions[0];
    expect(own.ownExtension).toBe(true);
    expect(own.name).toBeUndefined();
    expect(own.note).toContain("unresolved");
  });

  it("marks the own extension by contract-name match when the path-derived id misses", async () => {
    const p = project({
      distPath: "/somewhere/else/entirely",
      extensionName: "Renamed Load",
      extensionVersion: "1.2.3",
    });
    const liveId = "abcdefghijklmnopabcdefghijklmnop";
    cdpTargets = [swTarget(liveId), swTarget(MANAGER_ID)];
    domainInfo[liveId] = { name: "Renamed Load", version: "1.2.3" };

    const result = JSON.parse(
      await listExtensions.handler({ projectPath: p.dir }),
    );

    expect(result.value.ownExtensionId).toBe(liveId);
    const own = result.value.extensions.find(
      (e: Record<string, unknown>) => e.id === liveId,
    );
    expect(own.ownExtension).toBe(true);
  });

  it("explains WHY another extension stays id-only instead of listing a bare id", async () => {
    const p = project({ extensionName: "Mine" });
    cdpTargets = [swTarget(p.id), swTarget(MANAGER_ID)];

    const result = JSON.parse(
      await listExtensions.handler({ projectPath: p.dir }),
    );

    const other = result.value.extensions.find(
      (e: Record<string, unknown>) => e.id === MANAGER_ID,
    );
    expect(other.ownExtension).toBeUndefined();
    expect(other.name).toBeUndefined();
    expect(other.source).toBe("target-only");
    expect(other.note).toContain("never attached to");
  });

  it("flags nothing when no ready contract identifies the session", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-list-ext-"));
    tmpDirs.push(dir);
    cdpTargets = [swTarget(MANAGER_ID)];

    const result = JSON.parse(
      await listExtensions.handler({ projectPath: dir, browser: "chrome" }),
    );

    expect(result.value.ownExtensionId).toBeNull();
    expect(
      result.value.extensions.every(
        (e: Record<string, unknown>) => e.ownExtension === undefined,
      ),
    ).toBe(true);
  });
});

describe("an installed extension with nothing running is still listed", () => {
  function withProfile(p: { dir: string; distPath: string; id: string }, settings: Record<string, unknown>): void {
    const profilePath = path.join(p.dir, "dist", "extension-profile-chrome");
    fs.mkdirSync(path.join(profilePath, "Default"), { recursive: true });
    fs.writeFileSync(
      path.join(profilePath, "Default", "Secure Preferences"),
      JSON.stringify({ extensions: { settings } }),
    );

    const readyFile = path.join(p.dir, "dist", "extension-js", "chrome", "ready.json");
    const ready = JSON.parse(fs.readFileSync(readyFile, "utf8"));
    fs.writeFileSync(readyFile, JSON.stringify({ ...ready, profilePath }));
  }

  it("lists the session's own extension with running false when its worker is dormant", async () => {
    const p = project({}, { distManifest: { name: "My Extension", version: "1.2.3" } });
    withProfile(p, { [p.id]: { location: 8, path: p.distPath } });
    cdpTargets = [];
    const out = JSON.parse(await listExtensions.handler({ projectPath: p.dir }));
    const rows = out.value.extensions as Array<{ id: string; name?: string; running?: boolean; ownExtension?: boolean; source: string }>;
    expect(out.value.count).toBe(1);
    expect(rows[0]).toMatchObject({ id: p.id, name: "My Extension", running: false, ownExtension: true, source: "profile" });
  });

  it("keeps a live extension as running and never lists a component extension", async () => {
    const p = project({}, { distManifest: { name: "My Extension", version: "1.2.3" } });
    withProfile(p, {
      [p.id]: { location: 8, path: p.distPath },
      mhjfbmdgcfjbbpaeojofohoefgiehjai: { location: 5, manifest: { name: "Chromium PDF Viewer", version: "1" } },
    });

    cdpTargets = [swTarget(p.id)];
    const out = JSON.parse(await listExtensions.handler({ projectPath: p.dir }));
    const rows = out.value.extensions as Array<{ id: string; running?: boolean }>;
    expect(rows.map((r) => r.id)).toEqual([p.id]);
    expect(rows[0].running).toBe(true);
  });
});
