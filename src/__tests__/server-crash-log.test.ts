// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { installCrashGuard, type CrashGuard } from "../lib/server-crash-guard";
import {
  appendServerLog,
  readLastServerExit,
  SERVER_LOG_CAP_BYTES,
  SERVER_LOG_KEPT_BYTES,
  SERVER_LOG_NAME,
  serverLogPath,
  type ServerLogRecord,
} from "../lib/server-crash-log";
import { createToolDispatcher, type ToolModule } from "../lib/tool-dispatch";
import { ENGINE_DIR_ENV } from "../lib/engine-override";
import { handler as doctor } from "../tools/doctor";
import { localMoment } from "../lib/device-wait";
import { versionCheck } from "../lib/version-check";

const saved = { xdg: process.env.XDG_CONFIG_HOME, engine: process.env[ENGINE_DIR_ENV] };
const dirs: string[] = [];
const guards: CrashGuard[] = [];

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);

  return dir;
}

function fakeProcess(pid: number): EventEmitter & { pid: number; uptime: () => number } {
  return Object.assign(new EventEmitter(), { pid, uptime: () => 3600 });
}

function guard(pid: number) {
  const proc = fakeProcess(pid);
  const stdout = new EventEmitter();
  const stdin = new EventEmitter();
  const said: string[] = [];
  const exits: number[] = [];
  const installed = installCrashGuard({
    version: "9.9.9",
    proc,
    stdin,
    stdout,
    stderr: { write: (text: string) => said.push(text) },
    exit: (code) => exits.push(code),
  });
  guards.push(installed);

  return { proc, stdout, stdin, said, exits, installed };
}

const repo = path.resolve(import.meta.dirname, "..", "..");

function newestSource(dir: string): number {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.name !== "__tests__")
    .reduce((newest, entry) => Math.max(newest, entry.isDirectory() ? newestSource(path.join(dir, entry.name)) : fs.statSync(path.join(dir, entry.name)).mtimeMs), 0);
}

function builtServer(): void {
  const built = fs.statSync(path.join(repo, "dist", "module.js"), { throwIfNoEntry: false });
  const state = !built ? "missing" : built.mtimeMs < newestSource(path.join(repo, "src")) ? "older than a file under src" : "";

  if (state) throw new Error(`This test starts the built server and dist/module.js is ${state}. Run pnpm compile, then run the test again.`);
}

function records(): ServerLogRecord[] {
  return fs
    .readFileSync(serverLogPath(), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ServerLogRecord);
}

beforeEach(() => {
  process.env.XDG_CONFIG_HOME = tmp("mcp-crash-log-xdg-");
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const installed of guards.splice(0)) installed.uninstall();

  for (const [key, value] of [
    ["XDG_CONFIG_HOME", saved.xdg],
    [ENGINE_DIR_ENV, saved.engine],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the server records why it failed and keeps serving", () => {
  it("an unhandled rejection during a tool call is logged and the call answers ok:false naming the log", async () => {
    const { proc, said, exits } = guard(4242);
    let entered: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const hanging: ToolModule = {
      schema: { name: "extension_doctor", description: "x", inputSchema: { type: "object", properties: {} } },
      handler: () => {
        entered();

        return new Promise<string>(() => undefined);
      },
    };
    const dispatch = createToolDispatcher({ tools: [hanging], options: { features: ["local"], noShip: false } });

    const call = dispatch({ name: "extension_doctor", arguments: {} });
    await started;
    proc.emit("unhandledRejection", new Error("watcher went away"), Promise.resolve());
    const out = JSON.parse((await call).content[0]?.text ?? "{}");

    expect(out.ok).toBe(false);
    expect(out.error.message).toContain(serverLogPath());
    expect(out.value.serverLog).toBe(serverLogPath());
    expect(exits).toEqual([]);

    const crash = records().find((record) => record.kind === "crash")!;
    expect(crash).toMatchObject({ event: "unhandledRejection", pid: 4242, version: "9.9.9", uptimeSeconds: 3600, inFlight: ["extension_doctor"] });
    expect(crash.error?.message).toBe("watcher went away");
    expect(crash.error?.stack).toContain("watcher went away");
    expect(said.join("")).toContain("unhandledRejection Error: watcher went away");
  });

  it("a stdout EPIPE records the reason and resolves the shutdown with a non-zero code", async () => {
    const { stdout, exits, installed } = guard(4343);
    stdout.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));

    const shutdown = await installed.shutdown;
    expect(shutdown.code).toBe(1);
    expect(shutdown.reason).toContain("EPIPE");
    expect(exits).toEqual([1]);
    expect(records().slice(-1)[0]).toMatchObject({ kind: "exit", code: 1, pid: 4343 });
  });

  it("truncates the log to its newest lines once it passes the cap", () => {
    const file = serverLogPath();
    const filler = { at: "2026-11-08T00:00:00.000Z", kind: "start", reason: "x".repeat(1000), pid: 1, version: "0", uptimeSeconds: 0 } as const;

    let written = 0;

    while (!fs.existsSync(file) || fs.statSync(file).size <= SERVER_LOG_CAP_BYTES) {
      appendServerLog(filler, file);
      written += 1;
    }

    appendServerLog({ ...filler, kind: "exit", reason: "newest" }, file);

    expect(fs.statSync(file).size).toBeLessThanOrEqual(SERVER_LOG_KEPT_BYTES + 2_000);
    expect(records().length).toBeLessThan(written / 3);
    expect(records().slice(-1)[0]?.reason).toBe("newest");
  });

  it("never names a sibling server that is still running, or one that started after this one, as the previous server", () => {
    const file = path.join(tmp("mcp-crash-log-siblings-"), SERVER_LOG_NAME);
    const record = (pid: number, at: string, kind: "start" | "exit" = "start") => appendServerLog({ at, kind, reason: kind === "exit" ? "received SIGTERM" : "started", pid, version: "12.2.0", uptimeSeconds: 0 }, file);

    record(2_000_000_001, "2026-12-07T20:00:00.000Z");
    record(2_000_000_001, "2026-12-07T20:00:05.000Z", "exit");
    record(process.ppid, "2026-12-07T20:59:59.000Z");
    record(4242, "2026-12-07T21:00:00.000Z");
    record(2_000_000_002, "2026-12-07T21:00:01.000Z");

    expect(readLastServerExit(4242, file)).toMatchObject({ pid: 2_000_000_001, recorded: true, reason: "received SIGTERM" });
  });

  it("tells a server that npm has a newer release, with the step that moves an exact pin, and stays quiet when npm cannot be read", async () => {
    const npm = (latest: string | null) => (async () => (latest ? Response.json({ "dist-tags": { latest } }) : new Response("", { status: 503 }))) as unknown as typeof fetch;

    expect(await versionCheck(npm("12.3.0"), "11.3.0")).toMatchObject({
      status: "warn",
      detail: expect.stringContaining("11.3.0, and 12.3.0 is out on npm"),
      remediation: expect.stringContaining("change @extension.dev/mcp@11.3.0 to @extension.dev/mcp@latest"),
    });

    expect(await versionCheck(npm("12.3.0"), "12.10.0")).toMatchObject({ status: "pass" });
    expect(await versionCheck(npm(null), "12.2.0")).toMatchObject({ status: "info", detail: expect.stringContaining("could not be read") });
  });

  it("extension_doctor names the log and the previous server's exit reason", async () => {
    const engine = tmp("mcp-crash-log-engine-");
    fs.mkdirSync(path.join(engine, "bin"), { recursive: true });
    fs.writeFileSync(path.join(engine, "bin", "extension.cjs"), 'console.log("9.9.9");\n');
    fs.writeFileSync(path.join(engine, "package.json"), JSON.stringify({ name: "extension", version: "9.9.9" }));
    process.env[ENGINE_DIR_ENV] = engine;
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    appendServerLog({ at: "2026-11-08T17:15:00.000Z", kind: "exit", reason: "received SIGTERM", code: 143, pid: 77, version: "10.22.0", uptimeSeconds: 9 });

    const out = JSON.parse(await doctor({}));

    expect(out.value.serverLog.path).toBe(serverLogPath());
    expect(out.value.serverLog.lastExit).toMatchObject({ pid: 77, reason: "received SIGTERM", code: 143, recorded: true });
    expect(out.hint).toContain(`ended at ${localMoment("2026-11-08T17:15:00.000Z")}: received SIGTERM. Its record is in`);
    expect(out.hint).not.toContain("2026-11-08T17:15:00.000Z");
  }, 20_000);
});

describe("a script that measures the server runs it under a scratch config directory", () => {
  it("leaves the person's config directory without a server log after measuring the tool list", () => {
    builtServer();

    const person = tmp("mcp-person-config-");
    const run = spawnSync(process.execPath, [path.join(repo, "scripts", "tool-surface-size.mjs"), "--json"], {
      encoding: "utf8",
      env: { ...process.env, XDG_CONFIG_HOME: person, APPDATA: person, LOCALAPPDATA: person },
    });

    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout).rows.length).toBeGreaterThan(10);
    expect(fs.readdirSync(person)).toEqual([]);
  }, 180_000);
});

describe("the built server answers the protocol era its client opens with, from one stdio process", () => {
  const bin = path.join(repo, "bin", "extension-mcp.js");

  beforeAll(builtServer);

  const scratchEnv = (): Record<string, string> => {
    const config = tmp("mcp-era-config-");

    return { ...(process.env as Record<string, string>), XDG_CONFIG_HOME: config, APPDATA: config, LOCALAPPDATA: config };
  };

  it.each([
    { mode: "legacy", era: "legacy", revision: "2025-11-25" },
    { mode: "auto", era: "modern", revision: "2026-07-28" },
  ] as const)("serves a client in $mode mode at revision $revision and lists its tools", async ({ mode, era, revision }) => {
    const client = new Client({ name: "era-probe", version: "0.0.0" }, { versionNegotiation: { mode } });

    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: scratchEnv(), stderr: "ignore" }));

    try {
      expect([client.getProtocolEra(), client.getNegotiatedProtocolVersion()]).toEqual([era, revision]);
      expect((await client.listTools()).tools.map((tool) => tool.name)).toContain("extension_doctor");
    } finally {
      await client.close();
    }
  }, 30_000);

  it("keeps serving a client that probes server/discover and then falls back to the initialize handshake", async () => {
    const child = spawn(process.execPath, [bin], { stdio: ["pipe", "pipe", "ignore"], env: scratchEnv() });
    const answers = new Map<number, (message: { result?: Record<string, unknown> }) => void>();
    let buffer = "";

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();

      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, end)) as { id: number; result?: Record<string, unknown> };
        buffer = buffer.slice(end + 1);
        answers.get(message.id)?.(message);
      }
    });

    const ask = (id: number, method: string, params?: Record<string, unknown>) =>
      new Promise<{ result?: Record<string, unknown> }>((resolve) => {
        answers.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`);
      });
    const envelope = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "fallback-probe", version: "0.0.0" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };

    try {
      const discovered = await ask(1, "server/discover", { _meta: envelope });
      const opened = await ask(2, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fallback-probe", version: "0.0.0" } });
      const listed = await ask(3, "tools/list");

      expect(discovered.result).toMatchObject({ supportedVersions: ["2026-07-28"], resultType: "complete" });
      expect(opened.result?.protocolVersion).toBe("2025-11-25");
      expect((listed.result?.tools as unknown[]).length).toBeGreaterThan(10);
      expect(child.exitCode).toBeNull();
    } finally {
      child.stdin.end();
      await new Promise((resolve) => child.once("exit", resolve));
    }
  }, 30_000);
});
