import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createServer, tools } from "../index";
import { writeCredentials } from "../lib/credentials";
import { ENVELOPE_SCHEMA } from "../lib/envelope";
import { scriptLiteral } from "../lib/script-literal";
import { adoptHandover, listRebuilt, type BuildImporter } from "../lib/server-reload";
import { createServerStamp, listStaleSentence, reloadedWarning } from "../lib/server-stamp";
import { describedForListed } from "../lib/listed-tools";
import { SUBMIT_ACTIONS } from "../tools/submit";
import { ERAS, connectEra, toolListChanges, type Era } from "./fixtures/era-client";

import type { ServerOptions } from "../lib/tool-policy";

const API = "http://localhost:3100";
const OPTIONS: ServerOptions = { features: ["local", "platform"], noShip: false };
const BUILT = "2026-10-30T12:00:00.000Z";
const REBUILT = "2026-10-30T16:25:11.000Z";
const REBUILT_AGAIN = "2026-10-30T17:08:44.000Z";

const REBUILT_SUBMIT = {
  name: "extension_send_to_store",
  description: "rebuilt extension_send_to_store",
  inputSchema: { type: "object", properties: { action: { type: "string", enum: ["submit", "release"] }, buildNumber: { type: "integer" } } },
};

const REBUILT_DEV = { name: "extension_dev", description: "rebuilt extension_dev", inputSchema: { type: "object", properties: {} } };

const ADDED_TOOL = { name: "extension_added_by_the_rebuild", description: "a tool the rebuild added", inputSchema: { type: "object", properties: {} } };

function fixtureBuild(withList: boolean, carriesLocal = true): string {
  return [
    "let adopted = null;",
    "export function adoptHandover(state) { adopted = state; }",
    carriesLocal ? "export function handoverState() { return adopted; }" : "export function handoverState() { const { local, ...rest } = adopted; return rest; }",
    "export async function dispatchRebuilt(call) {",
    `  const text = JSON.stringify({ schema: ${scriptLiteral(ENVELOPE_SCHEMA)}, ok: true, command: call.name, status: "read", value: {}, error: null, warnings: [] });`,
    '  return { content: [{ type: "text", text }] };',
    "}",
    withList ? `export function listRebuilt() { return ${scriptLiteral([REBUILT_SUBMIT, REBUILT_DEV, ADDED_TOOL])}; }` : "",
    "",
  ].join("\n");
}

function writeBuild(file: string, source: string, at: string): void {
  fs.writeFileSync(file, source);
  fs.utimesSync(file, new Date(at), new Date(at));
}

async function connect(file: string, era: Era, listens = true) {
  const importer = vi.fn<BuildImporter>((specifier) => import(specifier));
  const { client, wrote } = await connectEra(era, { server: () => createServer(OPTIONS, { stamp: createServerStamp(file), importBuild: importer }) });
  const changed = listens ? await toolListChanges({ client }) : [];

  const listed = async (name: string) => (await client.listTools()).tools.find((tool) => tool.name === name);
  const listedNames = async () => (await client.listTools()).tools.map((tool) => tool.name);

  const call = async () => {
    const result = await client.callTool({ name: "extension_builds_read", arguments: { action: "list", api: API } });

    return JSON.parse((result.content as Array<{ text: string }>)[0].text);
  };

  return { client, wrote, changed, listed, listedNames, call };
}

describe.each(ERAS)("the tool schema a $era client lists is the one the answering build validates against, and a list change reaches it $listChanged", ({ era, listChanged }) => {
  let tmp: string;
  let prevXdg: string | undefined;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-listed-schema-"));
    prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = tmp;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404, headers: { get: () => null }, text: async () => "{}" })));
    writeCredentials({
      version: 1,
      token: "claims.sig",
      workspaceSlug: "acme",
      projectSlug: "widget",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      api: API,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("answers a call from the rebuilt build before the client re-lists, flags the stale list once per build, and lists the rebuilt schema after", async () => {
    if (process.platform === "win32") return;

    const file = path.join(tmp, "module.js");
    writeBuild(file, fixtureBuild(true), BUILT);
    const { changed, listed, call } = await connect(file, era);

    const loadedSubmit = await listed("extension_send_to_store");
    expect((loadedSubmit?.inputSchema.properties as Record<string, { enum?: string[] }>).action.enum).toEqual(SUBMIT_ACTIONS.filter((action) => !["preflight", "status", "cancel"].includes(action)));

    writeBuild(file, fixtureBuild(true), REBUILT);

    const early = await call();
    expect(early.ok).toBe(true);
    expect(early.value.server).toEqual({ builtAt: REBUILT, listStale: true, listedAt: BUILT });
    expect(early.hint).toBe(listStaleSentence(BUILT, REBUILT));
    expect(early.warnings).toEqual([reloadedWarning(REBUILT)]);
    await vi.waitFor(() => expect(changed).toEqual(["tools/list_changed"]));

    const second = await call();
    expect(second.value.server).toEqual({ builtAt: REBUILT, listStale: true, listedAt: BUILT });
    expect(second.warnings).toEqual([]);
    expect(second.hint).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changed).toEqual(["tools/list_changed"]);

    const rebuiltSubmit = await listed("extension_send_to_store");
    expect(rebuiltSubmit?.description).toBe(REBUILT_SUBMIT.description);
    expect(rebuiltSubmit?.inputSchema).toEqual(REBUILT_SUBMIT.inputSchema);
    expect((await listed("extension_dev"))?.description).toBe(REBUILT_DEV.description);
    expect((await listed(ADDED_TOOL.name))?.description).toBe(ADDED_TOOL.description);

    const fresh = await call();
    expect(fresh.value.server).toBeUndefined();
    expect(fresh.hint).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changed).toEqual(["tools/list_changed"]);

    writeBuild(file, fixtureBuild(true), REBUILT_AGAIN);

    const again = await call();
    expect(again.value.server).toEqual({ builtAt: REBUILT_AGAIN, listStale: true, listedAt: REBUILT });
    expect(again.hint).toBe(listStaleSentence(REBUILT, REBUILT_AGAIN));
    await vi.waitFor(() => expect(changed).toEqual(["tools/list_changed", "tools/list_changed"]));
  });

  it("flags nothing and sends no list change when the client listed the rebuilt build first", async () => {
    if (process.platform === "win32") return;

    const file = path.join(tmp, "module.js");
    writeBuild(file, fixtureBuild(true), BUILT);
    const { changed, listed, call } = await connect(file, era);
    writeBuild(file, fixtureBuild(true), REBUILT);

    expect((await listed("extension_send_to_store"))?.description).toBe(REBUILT_SUBMIT.description);

    const out = await call();
    expect(out.value.server).toBeUndefined();
    expect(out.hint).toBeUndefined();
    expect(out.warnings).toEqual([reloadedWarning(REBUILT)]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changed).toEqual([]);
  });

  it("lists local tools from the loaded code, and no added tool, when the rebuilt build cannot adopt this process's sessions", async () => {
    if (process.platform === "win32") return;

    const file = path.join(tmp, "module.js");
    writeBuild(file, fixtureBuild(true, false), BUILT);
    const { listed, listedNames } = await connect(file, era);
    writeBuild(file, fixtureBuild(true, false), REBUILT);

    expect((await listed("extension_send_to_store"))?.description).toBe(REBUILT_SUBMIT.description);
    expect((await listed("extension_dev"))?.description).toBe(describedForListed(tools.find((tool) => tool.schema.name === "extension_dev")!.schema.description, OPTIONS));
    expect(await listedNames()).not.toContain(ADDED_TOOL.name);
  });

  it("keeps the loaded list when the rebuilt build answers no list", async () => {
    if (process.platform === "win32") return;

    const file = path.join(tmp, "module.js");
    writeBuild(file, fixtureBuild(false), BUILT);
    const { listed } = await connect(file, era);
    writeBuild(file, fixtureBuild(false), REBUILT);

    expect((await listed("extension_send_to_store"))?.description).toBe(tools.find((tool) => tool.schema.name === "extension_send_to_store")?.schema.description);
  });

  it(listChanged === "unsolicited" ? "sends a list change unsolicited, and has no listen stream to open" : "sends no list change until the client opens a subscriptions/listen stream, and the next rebuild's change on that stream", async () => {
    if (process.platform === "win32") return;

    const file = path.join(tmp, "module.js");
    writeBuild(file, fixtureBuild(true), BUILT);
    const { client, wrote, call } = await connect(file, era, false);
    const sent = () => wrote.filter((message) => message.method === "notifications/tools/list_changed");

    await client.listTools();
    writeBuild(file, fixtureBuild(true), REBUILT);
    expect((await call()).value.server.listStale).toBe(true);
    await call();

    if (listChanged === "unsolicited") {
      await vi.waitFor(() => expect(sent()).toHaveLength(1));
      await expect(client.listen({ toolsListChanged: true })).rejects.toThrow(/requires a 2026-07-28-era connection/);

      return;
    }

    expect(sent()).toEqual([]);

    const changed = await toolListChanges({ client });

    await client.listTools();
    writeBuild(file, fixtureBuild(true), REBUILT_AGAIN);
    await call();
    await vi.waitFor(() => expect(changed).toEqual(["tools/list_changed"]));
    expect(sent()).toHaveLength(1);
  });
});

describe("a rebuilt build hands its own list to the process that loaded an older one", () => {
  it("exports this build's own list for the process that loaded an older one", () => {
    adoptHandover({ options: OPTIONS, keptLogins: [] });

    const submit = listRebuilt().find((tool) => tool.name === "extension_send_to_store");
    const props = submit?.inputSchema.properties as Record<string, { enum?: string[] }>;

    expect(props.action.enum).toContain("release");
    expect(props.action.enum).toContain("sync-listing");
    expect(props.buildNumber).toBeDefined();
    expect(props.action.enum).toContain("publish");
  });
});
