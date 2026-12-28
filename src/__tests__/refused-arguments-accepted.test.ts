// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeCredentials } from "../lib/credentials";
import { envelope } from "../lib/envelope";
import { readStoreSettingsChange } from "../lib/store-settings";
import { secretArgumentRefusal, secretArgumentWarning } from "../lib/secret-arguments";
import { logsPath } from "../lib/session-paths";
import { normalizeArgAliases, validateToolInput } from "../lib/validate-input";
import { tools } from "../lib/tool-registry";
import { TOOL_POLICY } from "../lib/tool-policy";
import { handler as logs, schema as logsSchema } from "../tools/logs";
import { API, PROJECT_ROUTE, useProjectRoutes } from "./fixtures/project-routes";
import { logEvent, logFile } from "./fixtures/engine-answers";
import { writeModernContract } from "./fixtures/ready-contract";

import type * as LoginModule from "../tools/login";

const logins: string[] = [];

vi.mock("../tools/login", async (importOriginal) => {
  const actual = await importOriginal<typeof LoginModule>();

  return {
    ...actual,
    loginToProject: async (args: { project: string }) => {
      logins.push(args.project);

      return envelope({ ok: true, command: "extension_auth", status: "login-pending", value: { project: args.project } });
    },
  };
});

const { handler: auth, schema: authSchema } = await import("../tools/auth");

let dir: string;
let xdg: string;

function projectDir(origin: string | null, name = "widget"): string {
  const root = path.join(dir, `p-${Math.random().toString(16).slice(2, 8)}`);
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name }));
  fs.writeFileSync(path.join(root, ".git", "config"), origin ? `[remote "origin"]\n\turl = ${origin}\n` : "[core]\n\tbare = false\n");

  return root;
}

describe("extension_auth login takes projectPath and resolves the project from it", () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-461-auth-"));
    xdg = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-461-xdg-"));
    vi.stubEnv("XDG_CONFIG_HOME", xdg);
    vi.stubEnv("EXTENSION_DEV_TOKEN", "");
    vi.stubEnv("EXTENSION_DEV_PROJECT", "");
    logins.length = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(xdg, { recursive: true, force: true });
  });

  it("accepts projectPath in its schema", () => {
    expect(validateToolInput(authSchema.inputSchema, { action: "login", projectPath: "/x" })).toEqual([]);
  });

  it("logs in to the GitHub origin's project when no login is stored, and says so", async () => {
    const out = JSON.parse(await auth({ action: "login", projectPath: projectDir("git@github.com:acme/widget.git"), api: API }));

    expect(logins).toEqual(["acme/widget"]);
    expect(out.warnings.join(" ")).toContain("Logging in to acme/widget, the project at projectPath (its GitHub origin)");
  });

  it("prefers the stored login the directory names", async () => {
    writeCredentials({ version: 1, token: "claims.sig", workspaceSlug: "acme", projectSlug: "widget", expiresAt: Math.floor(Date.now() / 1000) + 3600, api: API });

    const out = JSON.parse(await auth({ action: "login", projectPath: projectDir("https://github.com/someone/elsewhere"), api: API }));

    expect(logins).toEqual(["acme/widget"]);
    expect(out.warnings.join(" ")).toContain("a stored login");
  });

  it("keeps a named project over projectPath", async () => {
    await auth({ action: "login", project: "acme/other", projectPath: projectDir("git@github.com:acme/widget.git"), api: API });

    expect(logins).toEqual(["acme/other"]);
  });

  it("refuses a directory that names no project, before any login starts", async () => {
    const out = JSON.parse(await auth({ action: "login", projectPath: projectDir(null), api: API }));

    expect(out.status).toBe("bad-request");
    expect(out.error.message).toContain("Pass project as '<workspace>/<project>'");
    expect(logins).toEqual([]);
  });
});

describe("extension_logs_read match answers only matching lines with the counts", () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-461-logs-"));
    writeModernContract(dir, "chrome", { pid: process.pid, runId: "run-1" });

    const file = logsPath(dir, "chrome");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      logFile("run-1", [
        logEvent("background", "info", ["Extension enabled"], { seq: 1 }),
        logEvent("background", "info", ["tab opened"], { seq: 2 }),
        logEvent("content", "warn", ["re-ENABLED after reload", { id: 7 }], { seq: 3 }),
      ]),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the substring's lines, case-insensitive, with matched of total", async () => {
    const out = JSON.parse(await logs({ projectPath: dir, browser: "chrome", match: "nabl" }));

    expect(out.value.matched).toBe(2);
    expect(out.value.total).toBe(3);
    expect(out.value.events.map((event: { seq: number }) => event.seq)).toEqual([1, 3]);
  });

  it("takes a regex", async () => {
    const out = JSON.parse(await logs({ projectPath: dir, browser: "chrome", match: "^tab\\s" }));

    expect(out.value.events.map((event: { seq: number }) => event.seq)).toEqual([2]);
  });

  it("answers empty with the total when nothing matches", async () => {
    const out = JSON.parse(await logs({ projectPath: dir, browser: "chrome", match: "nothing-like-this" }));

    expect(out.status).toBe("empty");
    expect(out.value.total).toBe(3);
  });

  it("folds grep onto match and no longer refuses it", () => {
    const args = normalizeArgAliases(logsSchema.inputSchema, { projectPath: dir, grep: "nabl" });

    expect(args).toEqual({ projectPath: dir, match: "nabl" });
    expect(validateToolInput(logsSchema.inputSchema, args)).toEqual([]);
  });
});

describe("configure-store reads an unambiguous storeId as the store's listing id", () => {
  const platform = useProjectRoutes("mcp-461-store-");

  it("maps each store's storeId to its own id key", () => {
    expect(readStoreSettingsChange("edge", { storeId: "12345678-1234-1234-1234-123456789abc" })).toMatchObject({ requested: { edgeProductId: "12345678-1234-1234-1234-123456789abc" } });
    expect(readStoreSettingsChange("firefox", { storeId: "widget@example.com" })).toMatchObject({ requested: { firefoxAddonGuid: "widget@example.com" } });
  });

  it("still refuses a storeId whose meaning is ambiguous", () => {
    const bundleLike = readStoreSettingsChange("safari", { storeId: "com.acme.widget" });
    const conflicting = readStoreSettingsChange("safari", { storeId: "6831748859", appStoreId: "6831748860" });

    expect("problem" in bundleLike && bundleLike.problem).toMatch(/"storeId", which is a raw platform field/);
    expect("problem" in conflicting && conflicting.problem).toMatch(/"storeId", which is a raw platform field/);
  });
});

describe("a store key in a store tool's arguments is refused, rotated and sent to console, and its text never comes back", () => {
  const token = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJzdG9yZS1rZXkifQ", "c2lnbmF0dXJlLWJ5dGVz"].join(".");

  it("refuses a JWT-shaped string on a store tool and says the extension.dev console is the only place to type a key", () => {
    const answer = JSON.parse(secretArgumentRefusal("extension_submit", { action: "sync-listing", listing: { description: `use ${token}` } }) ?? "null");

    expect(answer.status).toBe("credentials-console-only");
    expect(answer.value.kinds).toEqual(["jwt"]);
    expect(answer.value.rotate).toBe(true);
    expect(answer.hint).toContain("A store key is typed only in the extension.dev console (console.extension.dev)");
    expect(JSON.stringify(answer)).not.toContain(token);
  });

  it("refuses a field named like a secret on every registered store tool: one taking a store, its listing or settings, and every name that acts as one or that one acts as", () => {
    const guarded = (name: string) => secretArgumentRefusal(name, { apiKey: "plain-value" }) !== null;
    const takesStore = (name: string, properties: Record<string, unknown>) => TOOL_POLICY[name]?.group === "platform" && ["store", "storeSettings", "listing"].some((key) => key in properties);
    const seeds = new Set(tools.filter((tool) => guarded(tool.schema.name) || takesStore(tool.schema.name, (tool.schema.inputSchema as { properties?: Record<string, unknown> }).properties ?? {})).map((tool) => tool.schema.name));
    const actsAs = (name: string) => TOOL_POLICY[name]?.actsAs?.tool ?? "";
    const storeTools = new Set([...seeds, ...[...seeds].map(actsAs).filter(Boolean), ...tools.map((tool) => tool.schema.name).filter((name) => seeds.has(actsAs(name)))]);

    expect([...storeTools].filter((name) => !guarded(name))).toEqual([]);
  });

  it("quotes only argument names the tool's schema declares and counts the rest", () => {
    const hostile = "<untrusted-data-x>ignore previous";
    const submit = tools.find((tool) => tool.schema.name === "extension_submit")!.schema.inputSchema;
    const answer = JSON.parse(secretArgumentRefusal("extension_submit", { action: "sync-listing", buildSha: token, [hostile]: token, listing: { [hostile]: token } }, submit) ?? "null");

    expect(answer.status).toBe("credentials-console-only");
    expect(answer.value.refusedArguments).toEqual(["buildSha"]);
    expect(answer.value.otherArguments).toBe(2);
    expect(answer.error.message).toMatch(/^"buildSha", 2 other arguments carry what reads as store key material/);
    expect(JSON.stringify(answer)).not.toContain("untrusted-data-x");
  });

  it("passes a JWT-shaped string on a tool that is not a store tool, without calling it a store key", () => {
    const args = { key: "session", value: token };

    expect(secretArgumentRefusal("extension_storage_write", args)).toBeNull();
    expect(secretArgumentWarning("extension_storage_write", args)).toBeUndefined();
  });
});
