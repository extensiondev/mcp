import fs from "node:fs";
import os from "node:os";
import path from "node:path";


import { describe, it, expect, vi, beforeEach } from "vitest";

import { envelope } from "../lib/envelope";

import type * as ActModule from "../lib/act";
import type * as ObserveModule from "../lib/observe-surface";

const act = vi.hoisted(() => ({
  calls: [] as string[][],
  stored: {} as Record<string, unknown>,
  getFails: false,
  writeThrough: false,
  eraseRefused: false,
  browser: "chrome",
}));
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[]) => {
      act.calls.push(cli);
      const key = cli[cli.indexOf("--key") + 1];

      if (cli[1] === "set") {
        if (act.writeThrough) act.stored[key!] = JSON.parse(cli[cli.indexOf("--value") + 1]!);

        return envelope({ ok: true, command: "extension_storage", status: "ok", value: { set: [key] } });
      }

      if (cli[1] === "remove" || cli[1] === "clear") {
        const keys = cli[1] === "clear" ? Object.keys(act.stored) : cli.filter((arg) => arg.startsWith("--key=")).map((arg) => arg.slice(6));
        if (act.eraseRefused) return envelope({ ok: false, command: "extension_storage", status: "failed", error: { code: "E_CONTROL_CHANNEL", name: "BadRequest", message: "unknown op: storage.remove" } });

        for (const gone of keys) delete act.stored[gone];

        return envelope({ ok: true, command: "extension_storage", status: "ok", value: { removed: keys } });
      }

      if (act.getFails) {
        return envelope({ ok: false, command: "extension_storage", status: "failed", error: { code: "E_CONTROL_CHANNEL", name: "StorageError", message: "storage.local unavailable" } });
      }

      if (!cli.includes("--key")) return envelope({ ok: true, command: "extension_storage", status: "ok", value: { ...act.stored } });

      return envelope({ ok: true, command: "extension_storage", status: "ok", value: key in act.stored ? { [key]: act.stored[key] } : {} });
    },
  };
});

vi.mock("../lib/session-browser", () => ({
  ambiguousSessionRefusal: () => null,
  resolveSessionBrowser: () => ({ browser: act.browser }),
}));

const observe = vi.hoisted(() => ({
  picks: [] as Array<Record<string, unknown>>,
  answer: { elements: [], elementCount: 0, elementsTruncated: false, settled: true, url: "chrome-extension://x/popup.html", title: "Popup", scope: "interactive" as const, text: "" },
}));
vi.mock("../lib/observe-surface", async (importOriginal) => {
  const actual = await importOriginal<typeof ObserveModule>();

  return {
    ...actual,
    observeAfterAct: async (frame: Record<string, any>, ask: { on: boolean; context?: string }, pick: Record<string, unknown>) => {
      if (!ask.on || frame.ok !== true) return;

      observe.picks.push(ask.context ? { ...pick, context: ask.context } : pick);
      actual.attachObservation(
        frame,
        { observation: observe.answer, waitedMs: 1_500, target: { kind: "cdp", port: 9222, targetId: "pop", url: observe.answer.url, label: "the popup" } },
        ask.context ?? (pick.context as string | undefined),
      );
    },
  };
});

const erase = vi.hoisted(() => ({ calls: [] as Array<{ area: string; keys: string[] }>, ignored: false }));
vi.mock("../lib/storage-erase", () => ({
  removeStorageKeys: async (_project: string, _browser: string, area: string, keys: string[]) => {
    erase.calls.push({ area, keys });
    if (!erase.ignored) for (const key of keys) delete act.stored[key];

    return { ok: true };
  },
}));

const storage = await import("../tools/storage");

beforeEach(() => {
  act.calls.length = 0;
  observe.picks.length = 0;
  act.stored = {};
  act.getFails = false;
  act.writeThrough = false;
  act.eraseRefused = false;
  act.browser = "chrome";
  erase.calls.length = 0;
  erase.ignored = false;
  vi.stubGlobal("fetch", () => {
    throw new Error("extension_storage specs never reach the network");
  });
});

describe("extension_storage reads a set back before calling it set", () => {
  it("offers no context, since the engine honors none", () => {
    expect((storage.schema.inputSchema.properties as Record<string, unknown>).context).toBeUndefined();
    expect(storage.schema.description).toMatch(/background/);
  });

  it("reads a set back and says it matches", async () => {
    act.stored = { theme: "dark" };
    const out = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "theme", value: "dark" }));
    expect(out.ok).toBe(true);
    expect(out.status).toBe("set");
    expect(out.value.readBack).toEqual({ key: "theme", value: "dark", present: true, type: "string", sentType: "string", matches: true });
    expect(act.calls.map((c) => c[1])).toEqual(["set", "get"]);
  });

  it("does not call a set set when the read-back differs", async () => {
    act.stored = { theme: "light" };
    const out = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "theme", value: "dark" }));
    expect(out.ok).toBe(false);
    expect(out.status).toBe("set-unconfirmed");
    expect(out.error.message).toMatch(/answered "light" \(string\), not the value sent \("dark", string\)/);
  });

  it("does not call a set set when the key is absent afterwards or the read-back failed", async () => {
    const absent = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "theme", value: "dark" }));
    expect(absent.status).toBe("set-unconfirmed");
    expect(absent.error.message).toMatch(/no such key/);
    act.getFails = true;
    const failed = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "theme", value: "dark" }));
    expect(failed.status).toBe("set-unconfirmed");
    expect(failed.value.readBack.unreadable).toMatch(/storage.local unavailable/);
  });

  it("names a passed context as not honored and never forwards it", async () => {
    act.stored = { k: 1 };
    const out = JSON.parse(await storage.handler({ projectPath: "/p", action: "get", key: "k", context: "content" } as never));
    expect(out.warnings.join("\n")).toMatch(/context: "content" is not honored/);
    expect(act.calls[0]).not.toContain("--context");
  });

  it("1692: a whole-area read names the area and its items, {} when empty", async () => {
    const empty = JSON.parse(await storage.handler({ projectPath: "/p", action: "get" }));
    act.stored = { theme: "dark", server: 1 };
    const full = JSON.parse(await storage.handler({ projectPath: "/p", action: "get", area: "local" }));

    expect(empty.value).toEqual({ area: "local", items: {} });
    expect(full.value.items).toEqual({ theme: "dark", server: 1 });
    expect(full.value).toEqual({ area: "local", items: { theme: "dark", server: 1 } });
  });

  it("1777: a keyed read names the area and key and says whether it was found", async () => {
    act.stored = { theme: "dark" };
    const hit = JSON.parse(await storage.handler({ projectPath: "/p", action: "get", key: "theme", area: "session" }));
    const miss = JSON.parse(await storage.handler({ projectPath: "/p", action: "get", key: "zz" }));
    const engineKey = JSON.parse(await storage.handler({ projectPath: "/p", action: "get", key: "__extjsPendingErrors" }));

    expect(hit.value).toEqual({ area: "session", key: "theme", found: true, value: "dark" });
    expect(miss.value).toEqual({ area: "local", key: "zz", found: false, value: null });
    expect(miss.warnings ?? []).toEqual([]);
    expect(engineKey.value.found).toBe(false);
    expect(engineKey.warnings.join(" ")).toMatch(/dev runtime's own keys.*nothing filtered it/);
  });
});

describe("extension_storage keeps every JSON value's type from the call to the store and back", () => {
  const sentValue = (cli: string[]) => cli[cli.indexOf("--value") + 1];

  it.each([
    ["null", null, "null"],
    ["an empty string", "", "string"],
    ["zero", 0, "number"],
    ["false", false, "boolean"],
    ["a nested object", { a: { b: [1, null, ""] }, c: false }, "object"],
    ["an array", [0, "", null, { x: [] }], "array"],
  ] as const)("round-trips %s sent as value, and the read-back names its type", async (_label, value, type) => {
    act.writeThrough = true;
    const out = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", value }));

    expect(out.ok).toBe(true);
    expect(out.status).toBe("set");
    expect(JSON.parse(sentValue(act.calls[0]!)!)).toEqual(value);
    expect(out.value.readBack).toEqual({ key: "k", value, present: true, type, sentType: type, matches: true });
  });

  it.each([
    ["null", "null", null],
    ["an empty string", '""', ""],
    ["zero", "0", 0],
    ["false", "false", false],
    ["a nested object", '{"a":{"b":[1,null,""]},"c":false}', { a: { b: [1, null, ""] }, c: false }],
    ["an array", '[0,"",null]', [0, "", null]],
  ] as const)("parses valueJson for %s into its own type before the engine sees it", async (_label, valueJson, value) => {
    act.writeThrough = true;
    const out = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", valueJson }));

    expect(out.status).toBe("set");
    expect(act.stored.k).toEqual(value);
    expect(out.value.readBack.matches).toBe(true);
    expect(out.value.readBack.value).toEqual(value);
  });

  it("refuses null and an empty string that arrived as their JSON text, the Rebeccat walk's two values, and never writes them", async () => {
    act.writeThrough = true;

    for (const value of ["null", '""']) {
      const out = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "rebeccatLicense", value }));

      expect(out.ok).toBe(false);
      expect(out.error.code).toBe("E_BAD_REQUEST");
      expect(out.error.message).toContain(`valueJson: ${JSON.stringify(value)}`);
    }

    expect(act.calls).toEqual([]);
    expect(act.stored).toEqual({});
  });

  it("reads matches:false when the store answers the text of a value instead of the value, and names both types", async () => {
    act.stored = { k: "null" };
    const nulled = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", value: null }));

    expect(nulled.status).toBe("set-unconfirmed");
    expect(nulled.value.readBack).toMatchObject({ value: "null", type: "string", sentType: "null", matches: false });
    expect(nulled.error.message).toContain('answered "null" (string), not the value sent (null, null)');

    act.stored = { k: "0" };
    const zero = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", value: 0 }));
    expect(zero.value.readBack).toMatchObject({ type: "string", sentType: "number", matches: false });

    act.stored = { k: { a: 1, b: [2] } };
    const reordered = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", value: { b: [2], a: 1 } }));
    expect(reordered.value.readBack.matches).toBe(true);

    act.stored = { k: [1, 2] };
    const shorter = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", value: [1, 2, 3] }));
    expect(shorter.value.readBack.matches).toBe(false);
  });

  it("stores a string that reads as JSON as the string it is, and says how to send the typed value", async () => {
    act.writeThrough = true;
    const out = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", value: "false" }));

    expect(out.status).toBe("set");
    expect(act.stored.k).toBe("false");
    expect(out.value.readBack).toMatchObject({ type: "string", sentType: "string", matches: true });
    expect(out.warnings.join(" ")).toContain('valueJson: "false"');
  });

  it("refuses value and valueJson together, and valueJson that is not JSON", async () => {
    const both = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", value: 1, valueJson: "1" }));
    expect(both.error.message).toMatch(/not both/);

    const broken = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "k", valueJson: "{a:1}" }));
    expect(broken.error.message).toMatch(/valueJson is not JSON text/);
    expect(act.calls).toEqual([]);
  });
});

describe("extension_storage says when the source manifest does not declare storage", () => {
  function projectWith(manifest: Record<string, unknown>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-storage-perm-"));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "manifest.json"), JSON.stringify(manifest));

    return dir;
  }

  it("warns and marks manifestDeclaresStorage false when the permission is missing", async () => {
    act.stored = { theme: "dark" };
    const dir = projectWith({ manifest_version: 3, permissions: ["tabs"] });
    const out = JSON.parse(await storage.handler({ projectPath: dir, action: "set", key: "theme", value: "dark" }));
    expect(out.ok).toBe(true);
    expect(out.value.manifestDeclaresStorage).toBe(false);
    expect(out.warnings.join(" ")).toMatch(/src\/manifest\.json does not declare the "storage" permission/);
  });

  it("stays quiet when the manifest declares storage, including a browser-prefixed list", async () => {
    act.stored = { theme: "dark" };
    const dir = projectWith({ manifest_version: 3, "chromium:permissions": ["storage"] });
    const out = JSON.parse(await storage.handler({ projectPath: dir, action: "set", key: "theme", value: "dark" }));
    expect(out.value.manifestDeclaresStorage).toBeUndefined();
    expect((out.warnings ?? []).join(" ")).not.toMatch(/does not declare/);
  });
});

describe("extension_storage observe", () => {
  it("reads the popup after a confirmed set only when asked, and never after a get", async () => {
    act.stored = { theme: "dark" };

    const plain = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "theme", value: "dark" }));
    expect(plain.value.observation).toBeUndefined();

    const observed = JSON.parse(await storage.handler({ projectPath: "/p", action: "set", key: "theme", value: "dark", observe: true }));
    expect(observed.status).toBe("set");
    expect(observed.value.readBack.matches).toBe(true);
    expect(observed.value.observation).toEqual(observe.answer);
    expect(observe.picks).toEqual([{ projectPath: "/p", browser: "chrome", context: "popup", timeout: undefined }]);

    await storage.handler({ projectPath: "/p", action: "set", key: "theme", value: "dark", observe: "options" });
    expect(observe.picks[1]).toMatchObject({ context: "options" });

    const read = JSON.parse(await storage.handler({ projectPath: "/p", action: "get", key: "theme", observe: true }));
    expect(read.value.observation).toBeUndefined();
    expect(observe.picks).toHaveLength(2);
    expect(storage.schema.inputSchema.properties.observe.type).toEqual(["boolean", "string"]);
  });
});

describe("extension_storage removes keys and clears an area with no eval (ledger 1557)", () => {
  const run = (args: Record<string, unknown>) => storage.handler({ projectPath: "/p", ...args } as Parameters<typeof storage.handler>[0]).then((raw) => JSON.parse(raw));

  it("removes the keys asked, names the ones that were not there, and reads them back absent", async () => {
    act.stored = { a: 1, b: 2 };

    const frame = await run({ action: "remove", key: ["a", "zz"] });

    expect(frame).toMatchObject({ ok: true, status: "removed", value: { area: "local", removed: ["a"], notFound: ["zz"], readBack: { present: [], matches: true } } });
    expect(erase.calls).toEqual([{ area: "local", keys: ["a", "zz"] }]);
    expect(act.stored).toEqual({ b: 2 });
  });

  it("clears only with confirm, removing every key the area read named and answering what remains", async () => {
    act.stored = { a: 1, b: 2 };

    expect(await run({ action: "clear", area: "sync" })).toMatchObject({ ok: false, status: "bad-request" });
    expect(act.calls).toEqual([]);

    const frame = await run({ action: "clear", area: "sync", confirm: true });

    expect(frame).toMatchObject({ ok: true, status: "cleared", value: { area: "sync", removed: ["a", "b"], readBack: { present: [], remaining: {}, matches: true } } });
    expect(erase.calls).toEqual([{ area: "sync", keys: ["a", "b"] }]);
  });

  it("does not call a remove done when the key is still there afterwards", async () => {
    act.stored = { a: 1 };
    erase.ignored = true;

    expect(await run({ action: "remove", key: "a" })).toMatchObject({ ok: false, status: "remove-unconfirmed", value: { readBack: { present: ["a"], matches: false } } });
  });

  it("refuses the managed area, a remove with no key, and a list of keys on set, before anything runs", async () => {
    expect(await run({ action: "clear", area: "managed", confirm: true })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/policy and is read-only/) } });
    expect(await run({ action: "remove" })).toMatchObject({ ok: false, status: "bad-request" });
    expect(await run({ action: "set", key: ["a"], value: 1 })).toMatchObject({ ok: false, status: "bad-request" });
    expect(act.calls).toEqual([]);
    expect(erase.calls).toEqual([]);
  });

  it("refuses the dev runtime's own __extjs keys before anything runs", async () => {
    expect(await run({ action: "remove", key: ["a", "__extjsReload"] })).toMatchObject({ ok: false, status: "bad-request", error: { message: expect.stringContaining("__extjsReload") } });
    expect(act.calls).toEqual([]);
    expect(erase.calls).toEqual([]);
  });

  it("erases through the engine on a 4.4.4 session, Safari included, and through the debug port when the engine refuses", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-storage-444-"));

    for (const browser of ["chrome", "safari"]) {
      const contract = path.join(dir, "dist", "extension-js", browser);
      fs.mkdirSync(contract, { recursive: true });
      fs.writeFileSync(path.join(contract, "ready.json"), JSON.stringify({ command: "dev", status: "ready", toolchainVersion: "4.4.4" }));
      act.browser = browser;
      act.stored = { "--a": 1, b: 2, c: 3 };

      expect(await run({ projectPath: dir, action: "remove", key: ["--a", "b"] })).toMatchObject({ ok: true, value: { removed: ["--a", "b"] } });
      expect(await run({ projectPath: dir, action: "clear", confirm: true })).toMatchObject({ ok: true, value: { removed: ["c"] } });
    }

    expect(erase.calls).toEqual([]);
    act.browser = "chrome";
    act.eraseRefused = true;
    act.stored = { a: 1 };

    expect(await run({ projectPath: dir, action: "remove", key: "a" })).toMatchObject({ ok: true, status: "removed" });
    expect(erase.calls).toEqual([{ area: "local", keys: ["a"] }]);
    fs.rmSync(dir, { recursive: true, force: true });

    act.browser = "safari";
    expect(await run({ action: "remove", key: "a" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("Before Extension.js 4.4.4") } });
  });
});
