import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createProject, handler, schema, type ProjectCreateLocal } from "../tools/project-create";
import { readCredentials } from "../lib/credentials";
import { registerKernelHooks } from "../lib/kernel-hooks";
import { PLATFORM_KERNEL_HOOKS } from "../lib/platform-kernel-hooks";
import { installLocalKernelHooks } from "../lib/local-kernel-hooks";
import { pendingCreate } from "../lib/pending-creates";
import { actionFingerprint } from "../lib/approval-gate";
import { collectSourceFiles } from "../lib/source-archive";
import { sourcePlanOf } from "../lib/inline-source";
import { attachTrack } from "../lib/track-url";
import { readZipEntry, readZipEntryNames } from "../lib/zip-entries";
import { projectLimitAnswer, workspaceFullAtApprovalAnswer, workspacePlanAnswer } from "./fixtures/platform-answers";

const API = "https://api.test";
const FUTURE = Math.floor(Date.now() / 1000) + 900;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(
    typeof body === "string" ? body : JSON.stringify(body),
    { status },
  );
}

type Route = { status: number; body: unknown };

function createFetch(routes: {
  code?: Route;
  token: Route[];
  source?: Route;
  create?: Route;
  workspace?: Route;
}) {
  let tokenCalls = 0;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = vi.fn(async (url: any, init?: RequestInit) => {
    const href = String(url);
    calls.push({ url: href, init });

    if (href.endsWith("/api/cli/login/config")) {
      return jsonResponse({
        deviceCodeUrl: "/api/cli/device/code",
        deviceTokenUrl: "/api/cli/device/token",
        verificationUri: "https://extension.dev/device",
      });
    }

    if (href.endsWith("/api/cli/device/code")) {
      const route = routes.code ?? {
        status: 200,
        body: {
          device_code: "dev-code",
          user_code: "ABCD-1234",
          verification_uri: "https://extension.dev/device",
          verification_uri_complete:
            "https://extension.dev/device?code=ABCD-1234",
          interval: 30,
          expires_in: 900,
        },
      };

      return jsonResponse(route.body, route.status);
    }

    if (href.endsWith("/api/cli/device/token")) {
      const next =
        routes.token[Math.min(tokenCalls, routes.token.length - 1)] ?? {
          status: 400,
          body: { error: "authorization_pending" },
        };
      tokenCalls += 1;

      return jsonResponse(next.body, next.status);
    }

    if (href.endsWith("/api/cli/projects/source") && routes.source) {
      return jsonResponse(routes.source.body, routes.source.status);
    }

    if (href.endsWith("/api/cli/workspaces/create") && routes.workspace) {
      return jsonResponse(routes.workspace.body, routes.workspace.status);
    }

    if (href.endsWith("/api/cli/projects/create")) {
      const route = routes.create ?? { status: 500, body: { message: "no" } };

      return jsonResponse(route.body, route.status);
    }

    throw new Error(`Unexpected fetch: ${href}`);
  });

  return { fn, calls };
}

const UPLOADED = {
  status: 200,
  body: { uploadId: "upl_1", bytes: 1234, files: 4, manifest: { name: "Ghost", version: "1.0.0" }, expiresAt: "2026-11-11T12:00:00.000Z" },
};

const CREATED = {
  status: 200,
  body: { success: true, projectId: "prj_new", projectSlug: "ghost-app", workspaceSlug: "acme", idempotencyKey: "idem-1", initialBuild: { dispatched: true } },
};

const grantBody = {
  token: "provision-token",
  expiresAt: FUTURE,
  ttlSeconds: 900,
  workspaceSlug: "acme",
  projectSlug: "ghost-app",
  tokenKind: "provisioning",
};

const baseArgs = {
  project: "acme/ghost-app",
  repo: "acme/ghost-app-src",
};

let tmp: string;
let prevXdg: string | undefined;
let prevApi: string | undefined;

function extensionFolder(name: string, extra: Record<string, string | Buffer> = {}): string {
  const dir = path.join(tmp, name);

  const write = (rel: string, data: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  };

  write("manifest.json", JSON.stringify({ name: "Ghost", version: "1.0.0", manifest_version: 3 }));
  write("package.json", JSON.stringify({ name: "ghost-app" }));
  write("src/content.js", "console.log(1)");
  write("node_modules/dep/index.js", "x");
  write("dist/chrome/manifest.json", "{}");
  write(".git/HEAD", "ref: refs/heads/main");
  write(".extension-dev/state.json", "{}");
  write("ghost.zip", "zip");
  write(".gitignore", "secret.txt\nlogs/\n*.bak\n");
  write("secret.txt", "s");
  write("logs/a.log", "l");
  write("src/old.bak", "b");
  write(".env", "TOKEN=1");
  write(".env.example", "TOKEN=");
  write("config/.env.local", "TOKEN=2");
  write("certs/key.pem", "-----BEGIN");

  for (const [rel, data] of Object.entries(extra)) write(rel, data);

  return dir;
}

function workspaceFolder(name: string, runner: "nx.json" | "turbo.json"): string {
  const dir = path.join(tmp, name);

  const write = (rel: string, data: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  };

  write("package.json", JSON.stringify({ name, private: true, workspaces: ["packages/*", "clients/*"] }));
  write("pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n");
  write(runner, "{}");
  write("STORE.md", "# Store\n");
  write("extension.config.js", "export default {}\n");
  write("packages/extension/package.json", JSON.stringify({ name: `${name}-packages-extension` }));
  write("packages/extension/src/manifest.json", JSON.stringify({ name: "Ghost", version: "1.0.0", manifest_version: 3 }));
  write("packages/analytics/package.json", JSON.stringify({ name: "analytics" }));
  write("packages/analytics/src/index.js", "export {}\n");

  return dir;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-projcreate-"));
  prevXdg = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = tmp;
  prevApi = process.env.EXTENSION_DEV_API_URL;
  process.env.EXTENSION_DEV_API_URL = API;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = prevXdg;
  if (prevApi === undefined) delete process.env.EXTENSION_DEV_API_URL;
  else process.env.EXTENSION_DEV_API_URL = prevApi;

  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("extension_project_create", () => {
  it("declares itself for the moment before extension_auth", () => {
    expect(schema.name).toBe("extension_project_create");
    expect(schema.description).toContain("BEFORE extension_auth");
    expect(schema.inputSchema.required).toEqual([]);
  });

  it("still refuses a single call that names no project before any network call", async () => {
    const { fn } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);

    for (const args of [{}, { repo: "acme/src" }]) {
      const out = JSON.parse(await handler(args as never));
      expect(out.ok).toBe(false);
      expect(out.error.code).toBe("E_BAD_REQUEST");
    }

    expect(fn).not.toHaveBeenCalled();
  });

  it("489: asks for a source only once the platform has opened the lane, naming projectPath first and repo second", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(tmp);
    const { fn, calls } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app" }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("bad-request");
    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(out.error.message).toContain("projectPath");
    expect(out.error.message).toContain("repo '<owner>/<repo>'");
    expect(out.error.message).toContain(tmp);
    expect(out.error.message).not.toContain("GitHub only");
    expect(out.hint).toContain("projectPath");
    expect(out.hint).toContain("nothing has to be pushed");
    expect(out.hint).not.toContain("repository only");
    expect(out.value).toMatchObject({ needs: "source", createUrl: expect.stringMatching(/\/new$/), importUrl: expect.stringMatching(/\/import$/) });
    expect(out.hint).toContain(`new project page at ${out.value.createUrl} makes a project from a template or a blank one with no repository`);
    expect(out.hint).toContain(`import page at ${out.value.importUrl} takes a repository`);
    expect(calls.some((c) => c.url.endsWith("/api/cli/device/code"))).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/api/cli/device/token"))).toBe(false);

    const resumed = JSON.parse(await handler({ project: "acme/ghost-app", deviceCode: "dev-resume-1" }));

    expect(resumed).toMatchObject({ ok: false, status: "bad-request", error: { name: "SourceNotKept" }, value: { needs: "source", deviceCode: "dev-resume-1" } });
    expect(resumed.error.message).not.toContain("Neither was given");
    expect(resumed.hint).toContain("the same project and source as the first call");
  });

  it("489: refuses a projectPath with no manifest.json before any network call, naming the path", async () => {
    const { fn } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);
    const bare = path.join(tmp, "bare");
    fs.mkdirSync(bare);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: bare }));

    expect(out.ok).toBe(false);
    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(out.error.message).toContain(bare);
    expect(out.error.message).toContain("manifest.json");
    expect(fn).not.toHaveBeenCalled();
  });

  it("1643: uploads a turborepo workspace root whole, sends its one member as deployment.rootDirectory and reads the stored root back", async () => {
    const workspace = workspaceFolder("sidebar-monorepo-turborepo", "turbo.json");
    const create = { status: 200, body: { ...CREATED.body, stored: { rootDirectory: "packages/extension" } } };
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create });
    vi.stubGlobal("fetch", fn);

    const created = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: workspace, deviceCode: "dev-code" }));

    expect(created.status).toBe("created");
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/projects/create"))!.init!.body)).deployment.rootDirectory).toBe("packages/extension");
    const zipFile = path.join(tmp, "workspace.zip");
    fs.writeFileSync(zipFile, Buffer.from(calls.find((c) => c.url.endsWith("/api/cli/projects/source"))!.init!.body as Uint8Array));
    expect(readZipEntryNames(zipFile).names.sort()).toEqual([
      "STORE.md",
      "extension.config.js",
      "package.json",
      "packages/analytics/package.json",
      "packages/analytics/src/index.js",
      "packages/extension/package.json",
      "packages/extension/src/manifest.json",
      "pnpm-workspace.yaml",
      "turbo.json",
    ]);
  });

  it("1643: refuses plainly when the platform's answer does not store the member as the root directory, naming the setting to fix", async () => {
    const workspace = workspaceFolder("sidebar-monorepo-nx", "nx.json");
    const { fn } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: workspace, deviceCode: "dev-code" }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("created-cannot-build");
    expect(out.error.message).toBe(`Project acme/ghost-app exists, created from the upload of ${workspace}, but it cannot build: its manifest is in the workspace member 'packages/extension', and the platform stored no root directory for it, so every build looks for the manifest in the wrong folder.`);
    expect(out.hint).toBe(`Set Root directory to 'packages/extension' in the project's Settings, Deployment, at ${out.value.settingsUrl}, then start a build.`);
    expect(out.value.settingsUrl).toMatch(/\/acme\/ghost-app\/settings\/deployment$/);
  });

  it("1643: picks the member rootDirectory names in a workspace of several, refuses a rootDirectory with no manifest, and names rootDirectory when none is given, all before any fetch", async () => {
    const workspace = workspaceFolder("sidebar-monorepo-nx", "nx.json");
    fs.mkdirSync(path.join(workspace, "packages", "options"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "packages", "options", "manifest.json"), JSON.stringify({ name: "Options", version: "1.0.0", manifest_version: 3 }));
    const create = { status: 200, body: { ...CREATED.body, stored: { rootDirectory: "packages/options" } } };
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create });
    vi.stubGlobal("fetch", fn);

    const unnamed = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: workspace }));
    const empty = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: workspace, rootDirectory: "packages/analytics" }));

    expect(fn).not.toHaveBeenCalled();
    expect(unnamed.error.message).toBe(`${workspace} is a workspace root with no manifest.json of its own, and 2 of its members hold one (packages/extension, packages/options), so which extension to build is not clear and nothing was uploaded. Call again with rootDirectory set to one of them, such as rootDirectory: 'packages/extension', to upload the whole workspace and build that member. Passing the member's folder as projectPath instead uploads that folder alone, which builds only when it imports nothing from its sibling packages.`);
    expect(empty.error.name).toBe("RootDirectoryNoManifest");
    expect(empty.error.message).toContain("The members that hold one are packages/extension, packages/options.");

    const picked = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: workspace, rootDirectory: "packages/options", deviceCode: "dev-code" }));

    expect(picked.status).toBe("created");
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/projects/create"))!.init!.body)).deployment.rootDirectory).toBe("packages/options");
  });

  it("uploads a manifest-only theme folder as it is, since the platform stages its package.json", async () => {
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", fn);
    const theme = path.join(tmp, "moss-lantern");
    fs.mkdirSync(theme);
    fs.writeFileSync(path.join(theme, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Moss Lantern", version: "1.2.0", theme: { colors: { frame: "#2f3b2a" } } }));

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: theme, displayName: "Moss Lantern", browsers: ["chrome", "edge"], deviceCode: "dev-code" }));

    const upload = calls.find((c) => c.url.endsWith("/api/cli/projects/source"));
    const zipFile = path.join(tmp, "theme.zip");
    fs.writeFileSync(zipFile, Buffer.from(upload!.init!.body as Uint8Array));
    expect(readZipEntryNames(zipFile).names).toEqual(["manifest.json"]);
    expect(out).toMatchObject({ ok: true, status: "created", value: { source: "upload", projectPath: theme } });
    expect(fs.existsSync(path.join(theme, "package.json"))).toBe(false);
  });

  it("sends the slug as info.name and a displayName only when the call named the project, for a folder or a repo create", async () => {
    const sent = async (from: "folder" | "repo", named: Record<string, string>) => {
      const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
      vi.stubGlobal("fetch", fn);
      const source = from === "repo" ? { repo: baseArgs.repo } : { projectPath: extensionFolder(`named-${Object.keys(named).length}`) };
      await handler({ project: "acme/ghost-app", ...source, deviceCode: "dev-code", ...named });

      const { info, displayNameGiven } = JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/projects/create"))!.init!.body));

      return { ...info, displayNameGiven };
    };

    for (const from of ["folder", "repo"] as const) {
      const unnamed = await sent(from, {});
      expect(unnamed.name).toBe("ghost-app");
      expect(unnamed).not.toHaveProperty("displayName");
      expect(unnamed.displayNameGiven).toBeUndefined();

      for (const displayName of ["Moss Lantern", "ghost-app"]) {
        expect(await sent(from, { displayName })).toMatchObject({ name: "ghost-app", displayName, displayNameGiven: true });
      }
    }
  });

  it("489: refuses repo and projectPath together before any network call", async () => {
    const { fn } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ ...baseArgs, projectPath: extensionFolder("ext") }));

    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(out.error.message).toContain("not both");
    expect(fn).not.toHaveBeenCalled();
  });

  it("489: refuses before any network call when the zip would pass 4 MB, naming the biggest three entries", async () => {
    const { fn } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);
    const dir = extensionFolder("heavy", {
      "media/a.bin": crypto.randomBytes(1_700_000),
      "media/b.bin": crypto.randomBytes(1_600_000),
      "media/c.bin": crypto.randomBytes(1_500_000),
      "media/d.bin": crypto.randomBytes(100_000),
    });

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("source-too-large");
    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(out.error.message).toContain(dir);
    expect(out.error.message).toContain("4 MB");
    expect(out.error.message).toContain("media/a.bin (1.6 MB), media/b.bin (1.5 MB), media/c.bin (1.4 MB)");
    expect(out.value.biggest.map((entry: { path: string }) => entry.path)).toEqual(["media/a.bin", "media/b.bin", "media/c.bin"]);
    expect(out.value.maxBytes).toBe(4 * 1024 * 1024);
    expect(out.hint).toContain(".gitignore");
    expect(fn).not.toHaveBeenCalled();
  });

  it("489: uploads the folder as a zip with the provisioning grant, leaving out node_modules, dist, .git, archives, .gitignore entries and secrets, then creates from the uploadId", async () => {
    const dir = extensionFolder("ext");
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, deviceCode: "dev-code" }));

    const sourceAt = calls.findIndex((c) => c.url.endsWith("/api/cli/projects/source"));
    const createAt = calls.findIndex((c) => c.url.endsWith("/api/cli/projects/create"));
    expect(sourceAt).toBeGreaterThanOrEqual(0);
    expect(sourceAt).toBeLessThan(createAt);

    const upload = calls[sourceAt]!.init!;
    const headers = upload.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer provision-token");
    expect(headers["content-type"]).toBe("application/zip");
    const zip = Buffer.from(upload.body as Uint8Array);
    const zipFile = path.join(tmp, "sent.zip");
    fs.writeFileSync(zipFile, zip);
    const listing = readZipEntryNames(zipFile);
    expect(listing.readable).toBe(true);
    expect(listing.names.sort()).toEqual([".env.example", ".gitignore", "manifest.json", "package.json", "src/content.js"]);
    const manifest = readZipEntry(zip, "manifest.json", { maxEntries: 100, maxBytes: 1_000_000 });
    expect(manifest.ok && JSON.parse(manifest.data.toString("utf8")).name).toBe("Ghost");

    const body = JSON.parse(String(calls[createAt]!.init?.body));
    expect(body.source).toEqual({ uploadId: "upl_1" });
    expect(body.github).toBeUndefined();
    expect(body.createdFrom).toEqual({ kind: "upload", ref: "upl_1" });
    expect(body.workspaceSlug).toBe("acme");
    expect(body.info.name).toBe("ghost-app");

    expect(out.ok).toBe(true);
    expect(out.status).toBe("created");
    expect(out.value.projectId).toBe("prj_new");
    expect(out.value.source).toBe("upload");
    expect(out.value.uploaded).toEqual({ bytes: 1234, files: 4 });
    expect(out.value.leftOut).toEqual({ secrets: [".env", "certs/key.pem", "config/.env.local"] });
    expect(out.value.projectPath).toBe(dir);
    expect(out.value.sourceRepo).toBeUndefined();
    expect(out.value.firstBuild).toEqual({ dispatched: true, spent: 1 });
    expect(out.value.nextSteps.join(" ")).toContain("extension_builds_read (action: list, project: 'acme/ghost-app', waitSeconds: 600)");
    expect(out.hint).toContain("nothing was pushed");
    expect(out.hint).toContain("extension_builds_read (action: list");
    expect(out.warnings ?? []).toEqual([]);
  });

  it("952: sends a repo's rootDirectory inside deployment, normalized, and refuses one outside the repository or beside an upload before any network call", async () => {
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], create: CREATED });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ ...baseArgs, rootDirectory: "./examples/action-preact/", deviceCode: "dev-code" }));
    const sent = JSON.parse(String(calls.find((call) => call.url.endsWith("/api/cli/projects/create"))?.init?.body));

    expect(out.status).toBe("created");
    expect(sent.deployment.rootDirectory).toBe("examples/action-preact");
    expect(schema.inputSchema.properties.rootDirectory.description).toContain("Folder inside repo or projectPath");

    fn.mockClear();

    for (const rootDirectory of ["../outside", "/etc", "\\share", "C:/src", "examples/../../x"]) {
      const refused = JSON.parse(await handler({ ...baseArgs, rootDirectory }));

      expect(refused.error.code, rootDirectory).toBe("E_BAD_REQUEST");
      expect(refused.error.message, rootDirectory).toContain("rootDirectory must be a relative path inside the repository");
    }

    const beside = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: extensionFolder("ext"), rootDirectory: "examples/x" }));

    expect(beside.error.name).toBe("RootDirectoryNoManifest");
    expect(beside.error.message).toContain("rootDirectory 'examples/x' holds no manifest.json");
    expect(fn).not.toHaveBeenCalled();
  });

  it("1080: sends a repo's workspaceRoot inside deployment and names the directory the build installs in, with a warning when a subfolder installs alone", async () => {
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], create: CREATED });
    vi.stubGlobal("fetch", fn);
    const sentBodies = () => calls.filter((call) => call.url.endsWith("/api/cli/projects/create")).map((call) => JSON.parse(String(call.init?.body)));

    const named = JSON.parse(await handler({ ...baseArgs, rootDirectory: "apps/extensions/tools", workspaceRoot: "./", deviceCode: "dev-code" }));

    expect(named.status).toBe("created");
    expect(sentBodies()[0].deployment).toMatchObject({ rootDirectory: "apps/extensions/tools", workspaceRoot: "." });
    expect(named.value.installDirectory).toBe(".");
    expect(named.hint).toContain("install dependencies in the repository root");
    expect(named.warnings ?? []).toEqual([]);

    const alone = JSON.parse(await handler({ ...baseArgs, rootDirectory: "apps/extensions/tools", deviceCode: "dev-code" }));

    expect(sentBodies()[1].deployment.workspaceRoot).toBeUndefined();
    expect(alone.value.installDirectory).toBe("apps/extensions/tools");
    expect(alone.hint).toContain("install dependencies in 'apps/extensions/tools'");
    expect(alone.warnings.join(" ")).toContain("name that folder in workspaceRoot, '.' for the repository root");

    const above = JSON.parse(await handler({ ...baseArgs, rootDirectory: "apps/extensions/tools", workspaceRoot: "apps", deviceCode: "dev-code" }));

    expect(sentBodies()[2].deployment.workspaceRoot).toBe("apps");
    expect(above.value.installDirectory).toBe("apps");

    fn.mockClear();

    for (const workspaceRoot of ["packages", "apps/extensions/tools/src", "../up", "/etc", 7]) {
      const refused = JSON.parse(await handler({ ...baseArgs, rootDirectory: "apps/extensions/tools", workspaceRoot: workspaceRoot as string }));

      expect(refused.error?.name, String(workspaceRoot)).toBe("WorkspaceRootInvalid");
    }

    const beside = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: extensionFolder("ext"), workspaceRoot: "." }));

    expect(beside.error.name).toBe("WorkspaceRootWithUpload");
    expect(fn).not.toHaveBeenCalled();
  });

  it("958: sends a repo's ref as deployment.branch, names it in the pending answer and the created one, and refuses one beside an upload", async () => {
    const ref = { requested: "v1.2.0", branch: "v1.2.0", sha: "603fc8a6b1e2d3c4f5a6b7c8d9e0f1a2b3c4d5e6" };
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], create: { status: 200, body: { ...CREATED.body, ref } } });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ ...baseArgs, ref: " v1.2.0 ", deviceCode: "dev-code" }));
    const sent = JSON.parse(String(calls.find((call) => call.url.endsWith("/api/cli/projects/create"))?.init?.body));

    expect(sent.deployment.branch).toBe("v1.2.0");
    expect(out.value.ref).toEqual(ref);

    const pending = createFetch({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
    vi.stubGlobal("fetch", pending.fn);
    const asked = JSON.parse(await handler({ ...baseArgs, ref: "release/next" }));

    expect(asked.status).toBe("authorization-pending");
    expect(asked.value.ref).toBe("release/next");
    expect(asked.hint).toContain("It builds release/next of the repo");

    fn.mockClear();
    const beside = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: extensionFolder("ext"), ref: "main" }));
    const spaced = JSON.parse(await handler({ ...baseArgs, ref: "two words" }));

    expect([beside.error.name, spaced.error.name]).toEqual(["RefWithUpload", "RefInvalid"]);
    expect(schema.inputSchema.properties.ref.description).toContain("With repo");
  });

  it("refuses a root directory or ref the platform would refuse before any approval is asked, and sends a root directory the way the platform stores it", async () => {
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], create: CREATED });
    vi.stubGlobal("fetch", fn);

    for (const rootDirectory of ["a/./b", "a/.", "a\nb", "a\rextension-path=/etc", 'a"b', "a\u0000b", "a\u007fb", `${"a/".repeat(256)}b`]) {
      const refused = JSON.parse(await handler({ ...baseArgs, rootDirectory }));

      expect(refused.error?.name, JSON.stringify(rootDirectory.slice(0, 24))).toBe("RootDirectoryInvalid");
    }

    for (const ref of ["a..b", "main~1", "main^", "a:b", "a?b", "a*b", "a[b", "a\\b", "a//b", "a/", "a.", "/a", ".a", "a/.b", "a.lock", "@", "@{-1}", "a\u0000b", "a\u007fb", 'a"b', "a$b", "a`b", "main;id", "a&b", "a(b)", "x".repeat(251)]) {
      const refused = JSON.parse(await handler({ ...baseArgs, ref }));

      expect(refused.error?.name, JSON.stringify(ref.slice(0, 24))).toBe("RefInvalid");
    }

    expect(fn).not.toHaveBeenCalled();

    for (const [typed, stored] of [["a//b", "a/b"], ["a\\b\\", "a/b"], [".\\a/", "a"], [`${"a/".repeat(255)}b`, `${"a/".repeat(255)}b`]]) {
      calls.length = 0;
      await handler({ ...baseArgs, rootDirectory: typed, deviceCode: "dev-code" });

      expect(JSON.parse(String(calls.find((call) => call.url.endsWith("/api/cli/projects/create"))?.init?.body)).deployment.rootDirectory, typed.slice(0, 24)).toBe(stored);
    }

    for (const ref of ["v1.0+build.1", "release@2", "feat#12", "über", "refs/pull/5/head", "x".repeat(250)]) {
      calls.length = 0;
      await handler({ ...baseArgs, ref, deviceCode: "dev-code" });

      expect(JSON.parse(String(calls.find((call) => call.url.endsWith("/api/cli/projects/create"))?.init?.body)).deployment.branch).toBe(ref);
    }
  });

  it("489: keeps the GitHub path's answer shape and names its source", async () => {
    const { fn } = createFetch({ token: [{ status: 200, body: grantBody }], create: CREATED });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(out.value.source).toBe("github");
    expect(out.value.sourceRepo).toBe("acme/ghost-app-src");
    expect(out.value.uploaded).toBeUndefined();
    expect(fn.mock.calls.some(([url]) => String(url).endsWith("/api/cli/projects/source"))).toBe(false);
  });

  it("1993: starts a project as the files sent, uploading only them with no template, and refuses files beside another source or with no manifest before any network call", async () => {
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", fn);
    const manifest = JSON.stringify({ manifest_version: 3, name: "Solar Dark", version: "1.0.0", theme: { colors: { frame: "#101010" } } });
    const files = [{ path: "manifest.json", content: manifest }, { path: "images/a.png", content: Buffer.from([137, 80, 78, 71]).toString("base64"), encoding: "base64" }];

    const out = JSON.parse(await handler({ project: "acme/ghost-app", files, deviceCode: "dev-code" }));

    const zipFile = path.join(tmp, "inline.zip");
    fs.writeFileSync(zipFile, Buffer.from(calls.find((c) => c.url.endsWith("/api/cli/projects/source"))!.init!.body as Uint8Array));
    const body = JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/projects/create"))!.init!.body));

    expect(readZipEntryNames(zipFile).names.sort()).toEqual(["images/a.png", "manifest.json"]);
    expect(body.source).toMatchObject({ uploadId: "upl_1" });
    expect(body.template).toBeUndefined();
    expect(out).toMatchObject({ ok: true, status: "created", value: { source: "upload" } });
    expect(out.value.projectPath).toBeUndefined();
    expect(out.hint).toContain("created from the upload of the files sent");

    fn.mockClear();

    for (const refused of [
      { files, template: "javascript" },
      { files, rootDirectory: "src" },
      { files: [{ path: "README.md", content: "x" }] },
      { files: [{ path: "../manifest.json", content: manifest }] },
      { files: [] },
    ]) {
      expect(JSON.parse(await handler({ project: "acme/ghost-app", ...refused })).error.code).toBe("E_BAD_REQUEST");
    }

    expect(fn).not.toHaveBeenCalled();
  });

  it("1993: names the files and the preview link on the one approval start, with www's digest, and answers the call that spends the link", async () => {
    const manifest = JSON.stringify({ manifest_version: 3, name: "__MSG_appName__", default_locale: "en", version: "1.0.0", permissions: ["storage", "firefox:tabs"], host_permissions: ["https://*/*"], "chromium:theme": { colors: { frame: "#101010" } }, "firefox:theme": { colors: { frame: "#101010" } }, "chromium:host_permissions": ["<all_urls>"], optional_permissions: ["tabs"], content_scripts: [{ matches: ["https://example.com/*"], js: ["c.js"] }], externally_connectable: { matches: ["https://app.example.com/*"], ids: ["abc"] }, web_accessible_resources: [{ resources: ["a.png"], matches: ["*://*/*"], extension_ids: ["def"] }], chrome_url_overrides: { newtab: "n.html" }, chrome_settings_overrides: { homepage: "https://h.example" }, devtools_page: "d.html", content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval' https://cdn.example.com" }, declarative_net_request: { rule_resources: [{ id: "r", enabled: true, path: "rules.json" }] } });
    const files = [{ path: "manifest.json", content: manifest }, { path: "_locales/en/messages.json", content: JSON.stringify({ appName: { message: "Solar Dark" } }) }, { path: "images/a.png", content: Buffer.from([137, 80, 78, 71]).toString("base64"), encoding: "base64" }];
    const sentence = "A preview link to this project's preview channel: it opens this first build now, and any later build sent to preview after it. Anyone with the link can open it until no later than December 22, 2026 at 12:25 UTC, and the project stays private.";
    const share = { made: true, approvalId: "apr_shared", channel: "preview", ttlHours: 168, openUntil: "2026-12-22T12:25:00.000Z", sentence };
    const { fn, calls } = createFetch({ token: [{ status: 400, body: { error: "authorization_pending" } }], source: UPLOADED, create: { status: 200, body: { ...CREATED.body, share, shareApprovalId: "apr_shared" } } });
    vi.stubGlobal("fetch", fn);

    await handler({ project: "acme/ghost-app", files, shareLink: true, waitSeconds: 0 });
    const start = JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/device/code"))!.init!.body));

    expect(start.then).toEqual({ share: {} });
    expect([start.source.tree, start.source.name, start.source.nameKey, start.source.digest]).toEqual(["d2860f5edc8dc2fc2e70855f27d9beca99845d23", "Solar Dark", "__MSG_appName__", "db3298683db22002b3fee1e58c393a487997933b684a170a5dfc7816cd435c79"]);

    const made = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: { status: 200, body: { ...CREATED.body, share, shareApprovalId: "apr_shared" } } });
    vi.stubGlobal("fetch", made.fn);
    const out = JSON.parse(await handler({ project: "acme/ghost-app", files, shareLink: true, deviceCode: "dev-code" }));

    expect(out.value.share).toEqual(share);
    expect(out.value.nextSteps).toContain("extension_publish (project: 'acme/ghost-app', channel: 'preview', ttlHours: 168, approvalId: 'apr_shared') once the first build succeeds");
    expect(out.hint).toContain(`The same approval covered this: ${sentence}`);
    const bare = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: { status: 200, body: { ...CREATED.body, share: { made: true, approvalId: "apr_shared", channel: "preview", ttlHours: 24, openUntil: "2026-12-31T15:28:00.000Z" }, shareApprovalId: "apr_shared" } } });
    vi.stubGlobal("fetch", bare.fn);
    const bareHint = JSON.parse(await handler({ project: "acme/ghost-app", files, shareLink: true, deviceCode: "dev-code" })).hint;
    expect(bareHint).toContain("A preview link to the Testers channel (preview) of this project, open for 24 hours.");
    expect(bareHint).not.toContain("2026-12-31");

    const odd = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: { status: 200, body: { ...CREATED.body, share: { ...share, channel: "x', ttlHours: 9999" }, shareApprovalId: "apr_shared" } } });
    vi.stubGlobal("fetch", odd.fn);
    expect(JSON.parse(await handler({ project: "acme/ghost-app", files, shareLink: true, deviceCode: "dev-code" })).value.nextSteps).toContain("extension_publish (project: 'acme/ghost-app', channel: 'preview', ttlHours: 168, approvalId: 'apr_shared') once the first build succeeds");

    for (const [unmade, hours] of [[{ made: false, code: "SHARE_NOT_RECORDED", message: "The platform recorded no approval for the link", channel: "preview", ttlHours: 24 }, 24], [{ made: false, code: "SHARE_NOT_RECORDED" }, 24], [{ made: false, channel: "preview", ttlHours: 168 }, 24], [{ made: false, channel: "x', approvalId: 'y", ttlHours: 2.5 }, 2], [{ made: false, ttlHours: 0.4 }, 24]] as const) {
      const refused = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: { status: 200, body: { ...CREATED.body, share: unmade } } });
      vi.stubGlobal("fetch", refused.fn);
      const hint = JSON.parse(await handler({ project: "acme/ghost-app", files, shareLink: true, deviceCode: "dev-code" })).hint;
      expect(hint).toContain(`ask for it with its own approval and the same ${hours} hours: extension_publish (project: 'acme/ghost-app', channel: 'preview', ttlHours: ${hours}).`);
    }

    expect(JSON.parse(await handler({ project: "acme/ghost-app", template: "javascript", shareLink: true, newWorkspace: true })).error.code).toBe("E_BAD_REQUEST");
  });

  it("2184: plans a first project whose icons are drawn as renders, and nothing else under the render folder", () => {
    const manifest = { manifest_version: 3, name: "Tab Counter", version: "1.0.0", icons: { 16: "icons/icon-16.png", 48: "icons/icon-48.png" }, browser_specific_settings: { gecko: { id: "tab-counter@example.dev" } } };
    const svg = (png: string) => `.extension-dev/render/${png}.svg`;
    const row = (png: string, side: number) => ({ path: png, svg: svg(png), width: side, height: side });
    const recipe = (rows: unknown) => ({ path: ".extension-dev/render.json", data: Buffer.from(JSON.stringify(rows)) });
    const tree = (extra: Array<{ path: string; data: Buffer }>) => sourcePlanOf([
      { path: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
      { path: "background.js", data: Buffer.from("chrome.tabs.query({}, () => {});") },
      ...extra,
    ]);
    const drawn = [{ path: svg("icons/icon-16.png"), data: Buffer.from("<svg/>") }, { path: svg("icons/icon-48.png"), data: Buffer.from("<svg/>") }];
    const rows = [row("icons/icon-16.png", 16), row("icons/icon-48.png", 48)];

    expect(tree([...drawn, recipe({ png: rows })])!.paths).toContain(".extension-dev/render.json");
    expect(tree([...drawn, recipe({ png: rows }), { path: ".extension-dev/run.js", data: Buffer.from("x") }])).toBeNull();
    expect(tree([...drawn, recipe({ png: rows, run: "x" })])).toBeNull();
    expect(tree([...drawn, recipe({ png: [rows[0]] })])).toBeNull();
    expect(tree([drawn[0]!, recipe({ png: rows })])).toBeNull();
    expect(tree([...drawn, recipe({ png: [{ ...rows[0], svg: svg("icons/other.png") }, rows[1]] })])).toBeNull();
    expect(tree([...drawn, recipe({ png: [{ ...rows[0], width: 9000 }, rows[1]] })])).toBeNull();
    expect(tree([...drawn, recipe({ png: [{ ...rows[0], extra: 1 }, rows[1]] })])).toBeNull();
    expect(tree([...drawn, { path: "icons/icon-16.png", data: Buffer.from("png") }, recipe({ png: rows })])).toBeNull();
    expect(tree(drawn)).toBeNull();
  });

  it("1993: carries every host a manifest declares into the plan, never cut to fit a page", () => {
    const hosts = [...Array.from({ length: 50 }, (_, i) => `*://a${String(i).padStart(2, "0")}.example.com/*`), "https://*/*"];
    const plan = sourcePlanOf([{ path: "manifest.json", data: Buffer.from(JSON.stringify({ manifest_version: 3, name: "Solar", version: "1.0.0", host_permissions: hosts })) }]);

    expect(plan!.grants).toEqual([{ label: "Host permissions", values: [...hosts].sort() }]);
  });

  it.each([
    ["a theme under each browser prefix, which grants nothing", { "chromium:theme": { colors: {} }, "firefox:theme": { colors: {} } }, []],
    ["a host list under a browser prefix", { "chromium:host_permissions": ["<all_urls>"] }, [{ label: "Chromium host permissions", values: ["<all_urls>"] }]],
    ["optional permissions", { optional_permissions: ["tabs"] }, [{ label: "Optional permissions", values: ["tabs"] }]],
    ["optional host permissions", { optional_host_permissions: ["*://*/*"] }, [{ label: "Optional host permissions", values: ["*://*/*"] }]],
    ["content scripts", { content_scripts: [{ matches: ["https://a.example/*"], js: ["c.js"] }] }, [{ label: "Content scripts run on", values: ["https://a.example/*"] }]],
    ["externally connectable pages", { externally_connectable: { matches: ["https://b.example/*"] } }, [{ label: "Externally connectable from", values: ["https://b.example/*"] }]],
    ["web accessible resources", { web_accessible_resources: [{ resources: ["x.png"], matches: ["https://c.example/*"] }] }, [{ label: "Web accessible resources reachable from", values: ["https://c.example/*"] }]],
    ["a browser-prefixed list item", { permissions: ["chromium:debugger"] }, [{ label: "Chromium permissions", values: ["debugger"] }]],
    ["the extensions allowed to connect", { externally_connectable: { ids: ["abc"] } }, [{ label: "Externally connectable from extensions", values: ["abc"] }]],
    ["page and settings overrides", { chrome_url_overrides: { history: "h.html" }, chrome_settings_overrides: { homepage: "x" } }, [{ label: "Replaces", values: ["the history page"] }, { label: "Changes", values: ["the homepage"] }]],
    ["a devtools page, a loosened policy and rule files", { devtools_page: "d.html", content_security_policy: "script-src 'self' 'unsafe-eval'", declarative_net_request: { rule_resources: [{ path: "r.json" }] } }, [{ label: "Adds a devtools page", values: ["d.html"] }, { label: "Loosens script rules", values: ["'unsafe-eval'"] }, { label: "Blocks or rewrites requests with rule files", values: ["r.json"] }]],
  ])("1993: reads %s into the plan as www does", (_name, extra, grants) => {
    const plan = sourcePlanOf([{ path: "manifest.json", data: Buffer.from(JSON.stringify({ manifest_version: 3, name: "Solar", version: "1.0.0", ...extra })) }]);

    expect(plan!.grants).toEqual(grants);
  });

  it("1993: sends a plan's files with no build settings, and refuses one asked for before anything is sent", async () => {
    const files = [{ path: "manifest.json", content: JSON.stringify({ manifest_version: 3, name: "Solar", version: "1.0.0" }) }];
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", fn);

    await handler({ project: "acme/ghost-app", files, outputDirectory: "dist/<browser>", deviceCode: "dev-code" });
    const body = JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/projects/create"))!.init!.body));

    expect(body.build.chrome).toMatchObject({ installCommand: "", buildCommand: "", outputDirectory: "" });

    fn.mockClear();

    for (const asked of [{ installCommand: "npm i" }, { buildCommand: "node gen.js" }, { outputDirectory: "out" }, { outputDirectories: { chrome: "out" } }]) {
      expect(JSON.parse(await handler({ project: "acme/ghost-app", files, ...asked })).error.code).toBe("E_BAD_REQUEST");
    }

    expect(fn).not.toHaveBeenCalled();
  });

  it("1993: sends no plan and no link for files the page cannot print, still creating under the plain approval and saying the link asks for its own", async () => {
    const ok = { manifest_version: 3, name: "Solar", version: "1.0.0" };
    const cases: Array<Record<string, string>> = [
      { "manifest.json": JSON.stringify({ ...ok, "safari:permissions": ["tabs"] }) },
      { "manifest.json": JSON.stringify({ ...ok, host_permissions: ["chrome:<all_urls>"] }) },
      { "manifest.json": JSON.stringify({ ...ok, content_scripts: [{ matches: ["https://a.example/*"], "chromium:matches": ["<all_urls>"] }] }) },
      { "manifest.json": JSON.stringify(ok), "package.json": JSON.stringify({ scripts: { build: "node gen.js && extension build" } }) },
      { "manifest.json": JSON.stringify(ok), "sub/manifest.json": JSON.stringify(ok) },
      { "manifest.json": JSON.stringify({ name: "Solar", version: "1.0.0" }) },
      { "manifest.json": JSON.stringify({ ...ok, host_permissions: ["$EXTENSION_PUBLIC_H"] }) },
      { "manifest.json": JSON.stringify(ok), "postcss.config.js": "x" },
      { "manifest.json": JSON.stringify(ok), ".babelrc": "{}" },
      { "manifest.json": JSON.stringify(ok), "vite.config.ts": "x" },
      { "manifest.json": JSON.stringify({ ...ok, key: "MIIB" }) },
      { "manifest.json": JSON.stringify({ ...ok, browser_specific_settings: { gecko: { update_url: "https://u.example/x.json" } } }) },
      { "manifest.json": JSON.stringify({ ...ok, name: "__MSG_n__", default_locale: "en" }) },
      { "manifest.json": JSON.stringify({ ...ok, name: "__MSG_n__", default_locale: "en" }), "_locales/en/messages.json": JSON.stringify({ other: { message: "x" } }) },
      { "manifest.json": JSON.stringify(ok), "app.ts": "x" },
      { "manifest.json": JSON.stringify(ok), "babel.config.json": "{}" },
      { "manifest.json": JSON.stringify(ok), "lib/.x/a.js": "x" },
      { "manifest.json": JSON.stringify({ ...ok, update_url: "https://u.example/x.xml" }) },
      { "manifest.json": '{"manifest_version":3,"name":"Solar","version":"1.0.0","host_permissions":["\\u0024EXTENSION_PUBLIC_H"]}' },
      { "manifest.json": JSON.stringify({ ...ok, name: "__MSG_n__", default_locale: "en" }), "_locales/en/messages.json": JSON.stringify({ n: { message: "Solar $ADMIN$" } }) },
      { "manifest.json": JSON.stringify({ ...ok, name: "__MSG_a-b__", default_locale: "en" }), "_locales/en/messages.json": JSON.stringify({ n: { message: "Solar" } }) },
      { "manifest.json": JSON.stringify({ ...ok, "chromium:name": "Other" }) },
      { "manifest.json": JSON.stringify({ ...ok, applications: { gecko: { update_url: "https://u.example/x.json" } } }) },
    ];

    for (const tree of cases) {
      const files = Object.entries(tree).map(([file, content]) => ({ path: file, content }));
      const { fn, calls } = createFetch({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
      vi.stubGlobal("fetch", fn);

      expect(JSON.parse(await handler({ project: "acme/ghost-app", files, shareLink: true, waitSeconds: 0 })).ok).toBe(true);

      const start = JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/device/code"))!.init!.body));

      expect(start).not.toHaveProperty("source");
      expect(start).not.toHaveProperty("then");
    }

    const made = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", made.fn);
    const out = JSON.parse(await handler({ project: "acme/ghost-app", files: [{ path: "manifest.json", content: JSON.stringify(ok) }, { path: "package.json", content: "{}" }], shareLink: true, deviceCode: "dev-code" }));

    expect(out).toMatchObject({ ok: true, status: "created", value: { share: { planned: false, code: "SHARE_NEEDS_ITS_OWN_APPROVAL" } } });
  });

  it("creates from a template with no upload and no repository, leaving the description to the template, and refuses a template beside another source", async () => {
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], create: CREATED });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", template: "JavaScript", deviceCode: "dev-code" }));
    const body = JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/projects/create"))!.init!.body));

    expect(out).toMatchObject({ ok: true, status: "created", value: { source: "template", template: "javascript" } });
    expect(out.hint).toContain("created from the javascript template, kept on extension.dev with no GitHub repository");
    expect(body).toMatchObject({ template: "javascript", info: { name: "ghost-app" } });
    expect(body.github).toBeUndefined();
    expect(body.source).toBeUndefined();
    expect(body.info).not.toHaveProperty("description");
    expect(fn.mock.calls.some(([url]) => String(url).endsWith("/api/cli/projects/source"))).toBe(false);

    fn.mockClear();

    for (const other of [{ repo: baseArgs.repo }, { projectPath: extensionFolder("beside-template") }]) {
      const refused = JSON.parse(await handler({ project: "acme/ghost-app", template: "javascript", ...other }));

      expect(refused).toMatchObject({ ok: false, error: { code: "E_BAD_REQUEST" } });
    }

    expect(JSON.parse(await handler({ project: "acme/ghost-app", template: "../etc" })).error.code).toBe("E_BAD_REQUEST");
    expect(fn).not.toHaveBeenCalled();
  });

  it("489: uploads the server's cwd when neither repo nor projectPath is given and the cwd holds a manifest, and says so", async () => {
    const dir = extensionFolder("ext");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", deviceCode: "dev-code" }));

    expect(out.status).toBe("created");
    expect(out.value.source).toBe("upload");
    expect(out.value.projectPath).toBe(dir);
    expect(calls.some((c) => c.url.endsWith("/api/cli/projects/source"))).toBe(true);
    expect(out.warnings).toContainEqual(expect.stringContaining(`server's cwd ${dir}`));
  });

  it.each([
    [413, { code: "SOURCE_TOO_LARGE", message: "The upload is 5 MB; 4 MB is the most." }, "SOURCE_TOO_LARGE"],
    [400, { message: "The archive holds node_modules/dep/index.js, which must stay out." }, "node_modules/dep/index.js"],
  ])("489: relays a %s refusal of the upload, sends no create and keeps the grant for the retry", async (status, body, words) => {
    const dir = extensionFolder("ext");
    const { fn, calls } = createFetch({ token: [{ status: 200, body: grantBody }], source: { status, body } });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, deviceCode: "dev-code" }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("source-refused");
    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(out.error.message).toContain(words);
    expect(out.error.message).toContain("Nothing was created");
    expect(out.value.deviceCode).toBe("dev-code");
    expect(out.hint).toContain("same deviceCode");
    expect(calls.some((c) => c.url.endsWith("/api/cli/projects/create"))).toBe(false);
  });

  it("1883: uploads a framework folder whose build writes the manifest, names the framework, and on the platform's manifest refusal names the built folder's call", async () => {
    const wxt = path.join(tmp, "wxt-app");
    fs.mkdirSync(path.join(wxt, "entrypoints"), { recursive: true });
    fs.writeFileSync(path.join(wxt, "wxt.config.ts"), "export default {}");
    fs.writeFileSync(path.join(wxt, "package.json"), JSON.stringify({ name: "wxt-app", scripts: { build: "wxt build" } }));
    fs.writeFileSync(path.join(wxt, "entrypoints", "background.ts"), "export default {}");
    const plasmo = path.join(tmp, "plasmo-app");
    fs.mkdirSync(plasmo, { recursive: true });
    fs.writeFileSync(path.join(plasmo, "package.json"), JSON.stringify({ name: "plasmo-app", manifest: { permissions: [] } }));
    const bare = path.join(tmp, "bare-app");
    fs.mkdirSync(bare, { recursive: true });
    fs.writeFileSync(path.join(bare, "package.json"), JSON.stringify({ name: "bare-app" }));

    const accepted = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", accepted.fn);
    const created = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: wxt, deviceCode: "dev-code" }));

    expect(created.status).toBe("created");
    expect(created.hint).toContain("WXT (wxt.config.ts) was recognized, and its build generates the manifest.json");

    const missing = { code: "SOURCE_MANIFEST_MISSING", message: "The archive must hold a manifest.json at its root or under src/, directly or under one top-level folder." };
    const refusing = createFetch({ token: [{ status: 200, body: grantBody }], source: { status: 400, body: missing } });
    vi.stubGlobal("fetch", refusing.fn);
    const refused = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: plasmo, deviceCode: "dev-code" }));
    const next = `extension_project_create (project: 'acme/ghost-app', projectPath: '${path.join(plasmo, "build/chrome-mv3-prod")}', deviceCode: 'dev-code')`;

    expect(refused).toMatchObject({ status: "source-refused", value: { code: "SOURCE_MANIFEST_MISSING", framework: "Plasmo", nextSteps: [next], deviceCode: "dev-code" } });
    expect(refused.error.message).toContain(`${plasmo} is a Plasmo project (package.json's manifest field) whose build writes its manifest.json`);
    expect(refused.hint).toContain(`then call ${next}`);
    expect(refused.hint).not.toContain("leave the entry out");
    expect(refusing.calls.some((c) => c.url.endsWith("/api/cli/projects/create"))).toBe(false);

    const kept = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: bare, deviceCode: "dev-code" }));

    expect(kept.error.message).toContain("holds no manifest.json");
  });

  it("keeps the key files a project folder holds on the machine and names each, with no .gitignore listing them", () => {
    const fromEnvironment = ["$", "{NPM_TOKEN}"].join("");
    const dir = extensionFolder("keys", {
      ".gitignore": "",
      ".npmrc": "//registry.npmjs.org/:_authToken=npm_abcdef0123456789\n",
      "packages/ui/.npmrc": `auto-install-peers=true\n# _authToken=old\n//registry.npmjs.org/:_authToken=${fromEnvironment}\n`,
      ".yarnrc.yml": 'npmScopes:\n  acme:\n    npmAuthToken: "ffff-0000"\n',
      ".netrc": "machine github.com login x password y",
      "safari/AuthKey_TEST.p8": "-----BEGIN PRIVATE KEY-----",
      "certs/developer.p12": "binary",
      "certs/server.key": "binary",
      "android/release.keystore": "binary",
      "android/upload.jks": "binary",
      "keys/id_rsa": "-----BEGIN OPENSSH PRIVATE KEY-----",
      "keys/id_rsa.pub": "ssh-rsa AAAA",
      "id_ed25519": "-----BEGIN OPENSSH PRIVATE KEY-----",
      "client_secret_1234-abc.apps.googleusercontent.com.json": "{}",
      "acme-firebase-adminsdk-x1y2z-0123456789.json": "{}",
      "config/acme-prod-1a2b3c4d5e6f.json": '{ "type": "service_account", "private_key": "-----BEGIN PRIVATE KEY-----\\nMIIE" }',
      "src/keyboard.json": '{ "private_key": "see the build env" }',
      "src/key.ts": "export const key = 1;",
      ".pypirc": "[pypi]",
      ".aws/credentials": "[default]",
      "credentials.json": "{}",
      "keys/id_deploy": "-----BEGIN OPENSSH PRIVATE KEY-----",
      "ios/embedded.mobileprovision": "binary",
    });

    const listing = collectSourceFiles(dir);

    expect(listing.leftOut.secrets).toEqual([
      ".aws/",
      ".env",
      ".netrc",
      ".npmrc",
      ".pypirc",
      ".yarnrc.yml",
      "acme-firebase-adminsdk-x1y2z-0123456789.json",
      "android/release.keystore",
      "android/upload.jks",
      "certs/developer.p12",
      "certs/key.pem",
      "certs/server.key",
      "client_secret_1234-abc.apps.googleusercontent.com.json",
      "config/.env.local",
      "config/acme-prod-1a2b3c4d5e6f.json",
      "credentials.json",
      "id_ed25519",
      "ios/embedded.mobileprovision",
      "keys/id_deploy",
      "keys/id_rsa",
      "safari/AuthKey_TEST.p8",
    ]);

    expect(listing.files.map((file) => file.path)).toEqual([
      ".env.example",
      ".gitignore",
      "keys/id_rsa.pub",
      "logs/a.log",
      "manifest.json",
      "package.json",
      "packages/ui/.npmrc",
      "secret.txt",
      "src/content.js",
      "src/key.ts",
      "src/keyboard.json",
      "src/old.bak",
    ]);
  });

  it("489: calls a 409 SOURCE_UPLOAD_CONSUMED create unconfirmed, never created and never failed", async () => {
    const dir = extensionFolder("ext");
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      source: UPLOADED,
      create: { status: 409, body: { code: "SOURCE_UPLOAD_CONSUMED", message: "Upload upl_1 was already used." } },
    });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, deviceCode: "dev-code" }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("create-unconfirmed");
    expect(out.error.message).toContain("already consumed");
    expect(out.error.message).toContain("is unknown");
    expect(out.hint).toContain("again with this same deviceCode");
  });

  it("says the lane is closed before it asks for a repo", async () => {
    const { fn } = createFetch({
      code: {
        status: 403,
        body: {
          error: "access_denied",
          message: "Headless project creation is not open on this host yet.",
          code: "CLI_PROJECT_CREATE_DISABLED",
        },
      },
      token: [],
    });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app" }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("lane-closed");
    expect(out.error.code).toBe("E_PLATFORM");
    expect(out.value.createUrl).toBe(`${API}/import?name=ghost-app&workspace=acme`);
    expect(out.value.prefilled).toEqual(["name", "workspace"]);
    expect(out.value.askedOnTheForm).toEqual(["repository", "browsers"]);
    expect(out.hint).toContain(out.value.createUrl);
    expect(out.hint).toContain("GitHub repository the platform reads the source from, never writes to");
    expect(out.hint).not.toContain("pushed to");
  });

  it.each([
    ["the device code start", { code: { status: 403, body: { error: "access_denied", message: "reworded", code: "CLI_PROJECT_CREATE_DISABLED", closedFor: "account" } }, token: [] }, false],
    ["the create door", { token: [{ status: 200, body: grantBody }], create: { status: 403, body: { message: "reworded", code: "CLI_PROJECT_CREATE_DISABLED", closedFor: "account" } } }, false],
    ["the upload door", { token: [{ status: 200, body: grantBody }], source: { status: 403, body: { message: "reworded", code: "CLI_PROJECT_CREATE_DISABLED", closedFor: "account" } } }, true],
  ])("1042: reads closedFor at %s", async (_door, routes, upload) => {
    const { fn } = createFetch(routes as Parameters<typeof createFetch>[0]);
    vi.stubGlobal("fetch", fn);
    const args = upload
      ? { project: "acme/ghost-app", projectPath: extensionFolder("ext"), deviceCode: "dev-code" }
      : { ...baseArgs, ...("code" in routes ? {} : { deviceCode: "dev-code" }) };

    const out = JSON.parse(await handler(args));

    expect(out.status).toBe("lane-closed");
    expect(out.hint).toMatch(/does not let this account create projects from a terminal/);
    expect(out.value).toHaveProperty("consoleUrl");
  });

  it("1447: answers an approver the platform refused by closedFor with the console's create form", async () => {
    const { fn } = createFetch({
      token: [{ status: 403, body: { error: "access_denied", message: "reworded", code: "CLI_PROJECT_CREATE_DISABLED", closedFor: "account" } }],
    });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(out.status).toBe("lane-closed");
    expect(out.hint).toMatch(/does not let this account create projects from a terminal/);
    expect(out.value.createUrl).toMatch(/name=ghost-app/);
    expect(out.value).toHaveProperty("consoleUrl");
  });

  it("1447: stops on a code /device refused for the approver and gives the console as the one way forward, never an invited member", async () => {
    const { fn } = createFetch({
      token: [{ status: 403, body: { error: "access_denied", message: "reworded", code: "CLI_PROJECT_CREATE_DISABLED", closedFor: "account", refusedAt: "approval" } }],
    });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(out.status).toBe("lane-closed");
    expect(out.hint).toMatch(/^The account that signed in at extension\.dev\/device may not create projects from a terminal, so the page refused this code and closed it; .* Open \S+, the create form with /);
    expect(out.hint).not.toMatch(/invited member|call extension_project_create again/i);
    expect(out.error.retry).toBe("no");
    expect(fn.mock.calls.filter((call) => String(call[0]).endsWith("/token"))).toHaveLength(1);
  });

  it("carries a prefilled create form link when the lane is closed", async () => {
    const { fn } = createFetch({
      code: {
        status: 403,
        body: {
          error: "access_denied",
          message: "Headless project creation is not open on this host yet.",
          code: "CLI_PROJECT_CREATE_DISABLED",
        },
      },
      token: [],
    });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler(baseArgs));

    expect(out.status).toBe("lane-closed");
    expect(out.error.retry).toBe("no");
    expect(out.value.createUrl).toBe(`${API}/import?repository=acme%2Fghost-app-src&name=ghost-app&workspace=acme`);
    expect(out.value.prefilled).toEqual(["repository", "name", "workspace"]);
    expect(out.value.askedOnTheForm).toEqual(["browsers"]);
    expect(out.value.consoleUrl).toBeDefined();
    expect(out.hint).toContain("Create the project in the console");
    expect(out.hint).toContain(out.value.createUrl);
    expect(out.hint).toContain("repository acme/ghost-app-src, name ghost-app and workspace acme prefilled");
    expect(out.hint).toContain("extension_builds_act (action: configure)");
    expect(out.hint).toContain("extension_auth_login (action: login)");
  });

  it("489: says in its description that the platform takes the source from the folder or from a GitHub repository", () => {
    expect(schema.description).toContain("projectPath");
    expect(schema.description).toContain("GitHub repo");
    expect(schema.description).not.toContain("GitHub only");
    expect(schema.description).not.toContain("no call uploads");
    expect(schema.inputSchema.properties.projectPath.description).toContain("manifest.json");
    expect(schema.inputSchema.properties.projectPath.description).toContain("default: the cwd");
    expect(schema.inputSchema.properties.repo.description).not.toContain("required");
    expect(schema.inputSchema.properties.repo.description).toContain("instead of projectPath");
  });

  it("asks for no installation id, because the platform resolves it", () => {
    expect(schema.inputSchema.required).not.toContain("installationId");
    expect(schema.inputSchema.properties.installationId.description).toContain(
      "connect link",
    );
  });

  it("refuses a malformed project before any network call", async () => {
    const { fn } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, project: "no-slash" }),
    );
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(fn).not.toHaveBeenCalled();
  });

  it("refuses to send the grant to a hostile api argument", async () => {
    const { fn } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, api: "https://evil.example" }),
    );
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain("Refusing to send the access token");
    expect(fn).not.toHaveBeenCalled();
  });

  it("returns the device code and approval link when authorization is pending", async () => {
    const { fn } = createFetch({
      token: [{ status: 400, body: { error: "authorization_pending" } }],
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler(baseArgs));
    expect(out.ok).toBe(true);
    expect(out.status).toBe("authorization-pending");
    expect(out.error).toBeNull();
    expect(out.value.deviceCode).toBe("dev-code");
    expect(out.value.verificationUriComplete).toContain("ABCD-1234");
    expect(out.value.expiresInSeconds).toBe(900);
    expect(Date.parse(out.value.expiresAt) - Date.now()).toBeGreaterThan(890_000);
    expect(out.hint).toContain("The code expires at");
    expect(out.hint).toContain("It reads acme/ghost-app-src from GitHub, so it is approved by a member with a GitHub account connected, and only once the extension.dev GitHub App covers acme/ghost-app-src; a member with no GitHub connected cannot approve it.");
    expect(out.hint).toContain("waitSeconds: 60, and repeat that call while it answers pending");
    expect(out.hint).toContain("many clients end a tool call at 2m");
    expect(out.hint).not.toContain("waitSeconds: 900");
    expect(out.hint).toMatch(/If the page says project creation is off for the signed-in account, that account cannot approve this code; pressing Cancel this request there ends the wait at once with the platform's reason\.$/);
    expect(pendingCreate(API, "acme/ghost-app")).toEqual({
      userCode: "ABCD-1234",
      verificationUri: "https://extension.dev/device",
      verificationUriComplete: "https://extension.dev/device?code=ABCD-1234",
      expiresAt: out.value.expiresAt,
    });

    expect(out.hint).not.toContain("invited");
  });

  it("leads the pending answer with the invited-only fact when the platform opens terminal creates to invited accounts only", async () => {
    const { fn } = createFetch({
      code: {
        status: 200,
        body: {
          device_code: "dev-code",
          user_code: "ABCD-1234",
          verification_uri: "https://extension.dev/device",
          verification_uri_complete: "https://extension.dev/device?code=ABCD-1234",
          interval: 30,
          expires_in: 900,
          createOpenTo: "invited",
        },
      },
      token: [{ status: 400, body: { error: "authorization_pending" } }],
    });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler(baseArgs));

    expect(out.status).toBe("authorization-pending");
    expect(out.value.createOpenTo).toBe("invited");
    expect(out.hint).toMatch(/^Creating a project from a terminal is open to invited accounts only on this platform, so tell the person before they open the page: an account that is not invited cannot approve this code\. Open /);
  });

  it("drops the pending create record once the code is spent", async () => {
    const pending = createFetch({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
    vi.stubGlobal("fetch", pending.fn);
    await handler(baseArgs);
    expect(pendingCreate(API, "acme/ghost-app")).not.toBeNull();

    const denied = createFetch({ token: [{ status: 403, body: { error: "access_denied", message: "Denied." } }] });
    vi.stubGlobal("fetch", denied.fn);
    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));
    expect(out.status).toBe("create-denied");
    expect(pendingCreate(API, "acme/ghost-app")).toBeNull();
  });

  it("answers a fresh approval link for the same create and plan when the code it resumes has lapsed", async () => {
    const manifest = JSON.stringify({ manifest_version: 3, name: "Solar Dark", version: "1.0.0", permissions: ["storage"] });
    const files = [{ path: "manifest.json", content: manifest }];
    const first = createFetch({ token: [{ status: 400, body: { error: "authorization_pending" } }] });
    vi.stubGlobal("fetch", first.fn);
    await handler({ project: "acme/ghost-app", files, shareLink: true, waitSeconds: 0 });
    const startOf = (calls: typeof first.calls) => calls.filter((c) => c.url.endsWith("/api/cli/device/code")).map((c) => JSON.parse(String(c.init!.body)));

    const renewed = createFetch({
      code: { status: 200, body: { device_code: "fresh-code", user_code: "WXYZ-9876", verification_uri: "https://extension.dev/device", verification_uri_complete: "https://extension.dev/device?code=WXYZ-9876", interval: 30, expires_in: 900 } },
      token: [{ status: 400, body: { error: "expired_token", error_description: "This device code was already redeemed. Start the flow again." } }, { status: 400, body: { error: "authorization_pending" } }],
    });
    vi.stubGlobal("fetch", renewed.fn);
    const out = JSON.parse(await handler({ project: "acme/ghost-app", files, shareLink: true, deviceCode: "dev-code" }));

    expect(startOf(renewed.calls)).toEqual(startOf(first.calls));
    expect(startOf(renewed.calls)[0]).toMatchObject({ project: "acme/ghost-app", intent: "create", then: { share: {} }, source: { name: "Solar Dark", files: 1 } });
    expect(out).toMatchObject({ ok: true, status: "authorization-pending", error: null, value: { deviceCode: "fresh-code", userCode: "WXYZ-9876", verificationUriComplete: "https://extension.dev/device?code=WXYZ-9876", expiresInSeconds: 900, replacedExpiredCode: true } });
    expect(out.hint).toMatch(/^Open https:\/\/extension\.dev\/device\?code=WXYZ-9876 /);
    expect(out.hint).toContain("The code expires at");
    expect(out.hint).not.toMatch(/extension_auth_login|without deviceCode/);
    expect(pendingCreate(API, "acme/ghost-app")?.userCode).toBe("WXYZ-9876");
  });

  it("answers created with no new code when the code it resumes was spent and the project reads as existing", async () => {
    const { writeCredentials } = await import("../lib/credentials");
    writeCredentials({ version: 1, token: "ghost.sig", workspaceSlug: "acme", projectSlug: "ghost-app", expiresAt: FUTURE + 3600, api: API });
    const { fn, calls } = createFetch({ token: [{ status: 400, body: { error: "expired_token", error_description: "This device code was already redeemed." } }] });
    vi.stubGlobal("fetch", vi.fn(async (url: any, init?: RequestInit) => (String(url).endsWith("/api/cli/whoami") ? jsonResponse({ login: "acme/ghost-app", projectId: "prj_ghost", workspaceSlug: "acme", projectSlug: "ghost-app" }) : fn(url, init))));

    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(calls.filter((c) => c.url.endsWith("/api/cli/device/code"))).toEqual([]);
    expect(out).toMatchObject({ ok: true, status: "created", value: { workspaceSlug: "acme", projectSlug: "ghost-app", projectId: "prj_ghost", confirmedBy: "project-read" } });
    expect(out.hint).toContain("Project acme/ghost-app exists: the code this call was sent was already spent by its approval");
  });

  it("relays the server's closed-lane message verbatim", async () => {
    const serverSentence =
      "extension.dev is not open to the public yet. Project creation will be available when the platform opens.";
    const { fn } = createFetch({
      code: {
        status: 403,
        body: {
          error: "access_denied",
          message: serverSentence,
          code: "CLI_PROJECT_CREATE_DISABLED",
        },
      },
      token: [],
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler(baseArgs));
    expect(out.ok).toBe(false);
    expect(out.status).toBe("lane-closed");
    expect(out.error.message).toBe(serverSentence);
    expect(out.error.message.toLowerCase()).not.toContain("console");
    expect(out.hint).toContain("public hold");
    expect(out.hint).toContain("console answers its gate page");
    expect(out.hint).not.toContain("Create the project in the console");
    expect(out.hint).not.toContain("every workspace");
  });

  it("falls back to the console pointer only when the server sends no message", async () => {
    const { fn } = createFetch({
      code: {
        status: 403,
        body: {
          error: "access_denied",
          code: "CLI_PROJECT_CREATE_DISABLED",
        },
      },
      token: [],
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler(baseArgs));
    expect(out.ok).toBe(false);
    expect(out.status).toBe("lane-closed");
    expect(out.error.message).toContain("Headless project creation is not open on");
    expect(out.hint).toContain("Create the project in the console");
    expect(out.hint).toContain("extension_auth");
  });

  it("a first build with a page tells the person where a member runs it, with no share or approval", async () => {
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 200,
        body: { success: true, projectId: "prj_new", projectSlug: "ghost-app", workspaceSlug: "acme", initialBuild: { dispatched: true, buildUrl: "https://console.test/acme/ghost-app/builds/abc1234", buildId: "abc1234", buildNumber: 7 } },
      },
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(out.status).toBe("created");
    expect(out.hint).toContain('Its first build was dispatched. Once it succeeds, extension_preview_web makes a See it link that runs it in a practice browser on extension.dev with nothing to install, for the person or anyone they send it to; a member approves it once. https://console.test/acme/ghost-app/builds/7 shows the build; only if the person asks to keep it in a browser of their own, its Download gives the folder to load unpacked.');
  });

  it("creates the project with the provisioning grant and stores nothing locally", async () => {
    const { fn, calls } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 200,
        body: {
          success: true,
          message: "Repository created successfully",
          projectId: "prj_new",
          projectSlug: "ghost-app",
          workspaceSlug: "acme",
          idempotencyKey: "idem-1",
          initialBuild: { dispatched: true },
        },
      },
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, deviceCode: "dev-code" }),
    );
    expect(out.ok).toBe(true);
    expect(out.status).toBe("created");
    expect(out.value.projectId).toBe("prj_new");
    expect(out.value.firstBuild).toEqual({ dispatched: true, spent: 1 });
    expect(out.hint).toContain("Its first build was dispatched.");
    expect(out.value.allowance.spent).toContain("including its first build");
    expect(out.warnings ?? []).toEqual([]);
    expect(out.value.nextSteps[0]).toContain("extension_auth");

    const createCall = calls.find((c) =>
      c.url.endsWith("/api/cli/projects/create"),
    );
    expect(createCall).toBeDefined();
    const headers = (createCall!.init?.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe("Bearer provision-token");
    const body = JSON.parse(String(createCall!.init?.body));
    expect(body.github).toMatchObject({
      owner: "acme",
      repo: "ghost-app-src",
    });

    expect(body.github.installationId).toBeUndefined();
    expect(body.origin).toBeUndefined();
    expect(body.createdFrom).toEqual({
      kind: "repository",
      ref: "acme/ghost-app-src",
    });

    expect(readCredentials()).toBeNull();
  });

  async function createBodyFor(extra: Record<string, unknown>) {
    const { fn, calls } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 200,
        body: {
          success: true,
          projectId: "prj_new",
          projectSlug: "ghost-app",
          workspaceSlug: "acme",
        },
      },
    });
    vi.stubGlobal("fetch", fn);
    await handler({ ...baseArgs, deviceCode: "dev-code", ...extra });
    const createCall = calls.find((c) =>
      c.url.endsWith("/api/cli/projects/create"),
    );

    return JSON.parse(String(createCall!.init?.body));
  }

  it("keeps the Chrome-only default when no browsers are named, and leaves an unsaid command off the wire for the platform to read from the project", async () => {
    const body = await createBodyFor({});
    expect(body.build.chrome).toEqual({
      enabled: true,
      installCommand: "",
      buildCommand: "",
      outputDirectory: "dist/chrome",
    });

    expect(body.build.edge.enabled).toBe(false);
    expect(body.build.firefox.enabled).toBe(false);
  });

  it("leaves the browser choice to the platform on a template create with no browsers, and keeps a narrowed choice", async () => {
    const open = await createBodyFor({ repo: undefined, template: "javascript" });

    for (const name of ["chrome", "edge", "firefox"]) expect(open.build[name]).not.toHaveProperty("enabled");

    const narrowed = await createBodyFor({ repo: undefined, template: "javascript", browsers: ["firefox"] });

    expect([narrowed.build.chrome.enabled, narrowed.build.edge.enabled, narrowed.build.firefox.enabled]).toEqual([false, false, true]);
  });

  it("names each enabled browser's own output and still no command the caller did not say", async () => {
    const body = await createBodyFor({ browsers: ["chrome", "edge", "firefox"] });

    for (const name of ["chrome", "edge", "firefox"]) {
      expect(body.build[name]).toEqual({
        enabled: true,
        installCommand: "",
        buildCommand: "",
        outputDirectory: `dist/${name}`,
      });
    }

    expect(schema.inputSchema.properties.installCommand).not.toHaveProperty("default");
    expect(schema.inputSchema.properties.buildCommand).not.toHaveProperty("default");
  });

  it("960: enables every named browser with its own Extension.js output, the dist/<browser> its schema names", async () => {
    const body = await createBodyFor({
      browsers: ["chrome", "edge", "firefox"],
      installCommand: "pnpm install",
      buildCommand: "pnpm build",
    });

    expect(schema.inputSchema.properties.outputDirectory.default).toBe("dist/<browser>");

    for (const name of ["chrome", "edge", "firefox"]) {
      expect(body.build[name]).toEqual({
        enabled: true,
        installCommand: "pnpm install",
        buildCommand: "pnpm build",
        outputDirectory: `dist/${name}`,
      });
    }
  });

  it("fills a <browser> placeholder and lets a per-browser override win", async () => {
    const body = await createBodyFor({
      browsers: ["chrome", "edge", "firefox"],
      buildCommand: "pnpm build -- --browser <browser>",
      outputDirectory: "packages/ext/dist/<browser>",
      outputDirectories: { edge: "build/manifestv3" },
    });
    expect(body.build.firefox.buildCommand).toBe("pnpm build -- --browser firefox");
    expect(body.build.chrome.outputDirectory).toBe("packages/ext/dist/chrome");
    expect(body.build.edge.outputDirectory).toBe("build/manifestv3");
    expect(body.build.firefox.outputDirectory).toBe(
      "packages/ext/dist/firefox",
    );
  });

  it("sends intent create when starting the device flow", async () => {
    const { fn, calls } = createFetch({
      token: [{ status: 400, body: { error: "authorization_pending" } }],
    });
    vi.stubGlobal("fetch", fn);
    await handler(baseArgs);
    const codeCall = calls.find((c) => c.url.endsWith("/api/cli/device/code"));
    expect(codeCall).toBeDefined();
    expect(JSON.parse(String(codeCall!.init?.body)).intent).toBe("create");
    expect(JSON.parse(String(codeCall!.init?.body)).lifetime).toBe("day");
  });

  it("1078: starts the create again without a lifetime only when the platform refuses the field on a create, once, and the pending hint states the sign-in the platform accepted", async () => {
    const started = async (refusal: { status: number; body: Record<string, unknown> } | null) => {
      const { fn, calls } = createFetch({
        token: [{ status: 400, body: { error: "authorization_pending" } }],
      });
      const platform = vi.fn(async (url: any, init?: RequestInit) => {
        if (refusal && String(url).endsWith("/api/cli/device/code") && JSON.parse(String(init?.body)).lifetime) {
          calls.push({ url: String(url), init });

          return jsonResponse(refusal.body, refusal.status);
        }

        return fn(url, init);
      });
      vi.stubGlobal("fetch", platform);

      const out = JSON.parse(await handler(baseArgs));
      const starts = calls.filter((c) => c.url.endsWith("/api/cli/device/code")).map((c) => JSON.parse(String(c.init?.body)));

      return { out, starts: starts.map((body) => [body.intent, body.lifetime]) };
    };

    const taken = await started(null);

    expect(taken.starts).toEqual([["create", "day"]]);
    expect(taken.out.hint).toContain("Approving also signs this machine in to the project for 1 day.");

    const older = await started({ status: 400, body: { code: "DEVICE_LIFETIME_INVALID", message: "Field 'lifetime' is 'hour' or 'day', and only a login takes it." } });

    expect(older.starts).toEqual([["create", "day"], ["create", undefined]]);
    expect(older.out.status).toBe("authorization-pending");
    expect(older.out.value.userCode).toBe("ABCD-1234");
    expect(older.out.hint).toContain("Approving also signs this machine in to the project for 7 days, since this platform takes no shorter lifetime on a create.");
    expect(older.out.hint).not.toContain("1 day");

    for (const refusal of [
      { status: 400, body: { code: "DEVICE_BATCH_INVALID", message: "Bad list." } },
      { status: 400, body: { message: "DEVICE_LIFETIME_INVALID" } },
      { status: 429, body: { code: "DEVICE_LIFETIME_INVALID", message: "Slow down." } },
      { status: 500, body: { code: "DEVICE_LIFETIME_INVALID", message: "Down." } },
    ]) {
      const refused = await started(refusal);

      expect(refused.starts, JSON.stringify(refusal)).toEqual([["create", "day"]]);
      expect(refused.out.ok).toBe(false);
    }
  });

  it("keeps the login the platform minted when the project already exists, so no second approval is asked", async () => {
    const { fn } = createFetch({
      token: [
        {
          status: 200,
          body: { ...grantBody, token: "login-token", tokenKind: undefined },
        },
      ],
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, deviceCode: "dev-code" }),
    );
    expect(out.ok).toBe(true);
    expect(out.status).toBe("project-exists-logged-in");
    expect(out.value).toMatchObject({ workspaceSlug: "acme", projectSlug: "ghost-app", stored: true });
    expect(out.hint).toMatch(/no second approval is needed/);
    const { readCredentials } = await import("../lib/credentials");
    expect(readCredentials({ project: "acme/ghost-app" })?.token).toBe("login-token");
  });

  it("answers lane-closed with the platform's code when the lane shut between approval and poll", async () => {
    const { fn } = createFetch({
      token: [
        {
          status: 403,
          body: { error: "access_denied", code: "CLI_PROJECT_CREATE_DISABLED", message: "Headless project creation is closed on this host." },
        },
      ],
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));
    expect(out.status).toBe("lane-closed");
    expect(out.error.message).toMatch(/closed on this host/);
    expect(out.hint).not.toMatch(/this workspace is not on it/);
  });

  it("refuses a grant scoped to a different project and creates nothing", async () => {
    const { fn, calls } = createFetch({
      token: [
        {
          status: 200,
          body: { ...grantBody, projectSlug: "other-app" },
        },
      ],
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, deviceCode: "dev-code" }),
    );
    expect(out.ok).toBe(false);
    expect(out.error.message).toContain("Nothing was created");
    expect(
      calls.some((c) => c.url.endsWith("/api/cli/projects/create")),
    ).toBe(false);
  });

  it.each([
    ["a refused account, with the page's code and sentence", { error: "access_denied", code: "DEVICE_NOT_A_MEMBER", message: "intruder is not a member of a workspace named acme on extension.dev, so this request cannot be approved here." }, "Creating the project was denied at extension.dev/device (DEVICE_NOT_A_MEMBER): intruder is not a member of a workspace named acme on extension.dev, so this request cannot be approved here."],
    ["a plain cancel, with the generic sentence", { error: "access_denied", message: "The authorization was denied." }, "Creating the project was denied at extension.dev/device: The authorization was denied."],
  ])("surfaces a denial from the device page for %s and hints at workspace membership", async (_case, body, message) => {
    const { fn } = createFetch({ token: [{ status: 400, body }] });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(out).toMatchObject({ ok: false, status: "create-denied", error: { code: "E_AUTH_DENIED", message } });
    expect(out.hint).toContain("Only a member of acme who may create projects there can approve this code");
    expect(out.hint).toContain("log in to it with extension_auth_login (action: login, project: 'acme/ghost-app')");
    expect(out.hint).not.toContain("logins on this machine");
  });

  it("carries an explicit installationId through when an operator names one", async () => {
    const { fn, calls } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 200,
        body: { success: true, projectId: "prj_new" },
      },
    });
    vi.stubGlobal("fetch", fn);
    await handler({
      ...baseArgs,
      deviceCode: "dev-code",
      installationId: "99999999",
    });

    const createCall = calls.find((c) =>
      c.url.endsWith("/api/cli/projects/create"),
    );
    const body = JSON.parse(String(createCall!.init?.body));
    expect(body.github.installationId).toBe("99999999");
  });

  it("refuses a malformed installationId override without a network call", async () => {
    const { fn } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, installationId: "not-a-number" }),
    );
    expect(out.ok).toBe(false);
    expect(out.error.code).toBe("E_BAD_REQUEST");
    expect(fn).not.toHaveBeenCalled();
  });

  it("echoes the platform's connect link and never builds one", async () => {
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 403,
        body: {
          message: "The extension.dev GitHub App is not installed on octocat.",
          code: "INSTALLATION_ABSENT",
          connectUrl:
            "https://www.extension.dev/connect/github?next=project-create",
        },
      },
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, deviceCode: "dev-code" }),
    );
    expect(out.ok).toBe(false);
    expect(out.status).toBe("installation-required");
    expect(out.value.connectUrl).toBe(
      "https://www.extension.dev/connect/github?next=project-create",
    );

    expect(out.hint).toContain("Nothing was created");
    expect(out.hint).toContain("A public repository is copied at the start instead, read-only at one commit and with no GitHub App, so if this one is public, a new extension_project_create call with the same repo binds that copy. For a private repository you do not own, fork it");
  });

  it("2093: sends the ref at the start and names a public copy plainly, without the GitHub App sentence", async () => {
    const commit = "07f5884797ba9b9079946ab43dd5b2732fc20640";
    const { fn, calls } = createFetch({
      code: { status: 200, body: { device_code: "dev-code", user_code: "ABCD-1234", verification_uri: "https://extension.dev/device", interval: 30, expires_in: 900, source: { kind: "public-copy", repo: "acme/ghost-app-src", commit } } },
      token: [{ status: 400, body: { error: "authorization_pending" } }],
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler({ ...baseArgs, ref: "main" }));
    const started = JSON.parse(String(calls.find((c) => c.url.endsWith("/api/cli/device/code"))!.init?.body));

    expect(started).toMatchObject({ repo: "acme/ghost-app-src", ref: "main" });
    expect(out.value.publicCopy).toEqual({ repo: "acme/ghost-app-src", commit });
    expect(out.hint).toContain("This creates a read-only copy of acme/ghost-app-src at commit 07f5884, kept on extension.dev; later pushes to acme/ghost-app-src do not reach it, and approving it needs no GitHub account.");
    expect(out.hint).not.toContain("GitHub App covers");
    expect(out.hint).not.toContain("tell the owner which ref");
  });

  it("2093: answers a created public copy as a copy at its commit with no GitHub link", async () => {
    const commit = "07f5884797ba9b9079946ab43dd5b2732fc20640";
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: { status: 200, body: { ...CREATED.body, installDirectory: ".", source: { kind: "public-copy", repo: "acme/ghost-app-src", commit } } },
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(out.status).toBe("created");
    expect([out.value.source, out.value.publicCopy]).toEqual(["public-copy", { repo: "acme/ghost-app-src", commit }]);
    expect(out.hint).toContain("Project acme/ghost-app exists, created from a read-only copy of acme/ghost-app-src at commit 07f5884, kept on extension.dev with no GitHub link, so pushes to acme/ghost-app-src do not rebuild it; to change its code use extension_source_write or the console.");
  });

  it("says what to do when the platform sends no connect link", async () => {
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 409,
        body: {
          message: "octocat holds 2 installations.",
          code: "INSTALLATION_AMBIGUOUS",
        },
      },
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, deviceCode: "dev-code" }),
    );
    expect(out.ok).toBe(false);
    expect(out.status).toBe("installation-required");
    expect(out.value).toBeNull();
    expect(out.hint).toContain("Nothing was created");
  });

  it("surfaces a server refusal of the create call honestly", async () => {
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 403,
        body: {
          message: "That GitHub App installation is not on the account that approved this grant.",
          code: "INSTALLATION_NOT_HELD",
        },
      },
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(
      await handler({ ...baseArgs, deviceCode: "dev-code" }),
    );
    expect(out.ok).toBe(false);
    expect(out.status).toBe("create-failed");
    expect(out.error.message).toContain("403");
    expect(out.error.message).toContain(
      "installation is not on the account that approved",
    );
  });

  it("relays a closed grant's whole platform message and points the create at a fresh approval, not a login", async () => {
    const platformMessage =
      "Project 'acme/ghost-app' was not found, so this device authorization was closed. Start the login again with an existing '<workspace>/<project>'. New projects are created by importing a repo in the console at https://console.extension.dev/new.";
    const { fn } = createFetch({
      token: [
        {
          status: 404,
          body: { message: platformMessage, code: "PROJECT_NOT_FOUND", authorizationValid: false, consoleImportUrl: "https://console.extension.dev/new" },
        },
      ],
    });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));
    expect(out.status).toBe("create-failed");
    expect(out.error.message).toContain(platformMessage);
    expect(out.hint).not.toContain("extension_auth_login");
    expect(out.hint).toContain("extension_project_create again with the same arguments and no deviceCode");
  });

  it("keeps a rate-limited create poll on the same device code", async () => {
    const { fn } = createFetch({ token: [{ status: 429, body: { message: "Too many polls." } }] });
    vi.stubGlobal("fetch", fn);
    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));
    expect(out.status).toBe("create-failed");
    expect(out.hint).toContain("deviceCode 'dev-code'");
    expect(out.hint).not.toContain("extension_auth_login");
  });

  async function createdWith(body: Record<string, unknown>) {
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 200,
        body: {
          success: true,
          message: "Repository created successfully",
          projectId: "prj_new",
          projectSlug: "ghost-app",
          workspaceSlug: "acme",
          idempotencyKey: "idem-1",
          ...body,
        },
      },
    });
    vi.stubGlobal("fetch", fn);

    return JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));
  }

  it.each([
    ["allowance_exhausted", "used its build allowance"],
    ["no_commits", "no commits yet"],
    ["no_build_workflow", "no build workflow"],
    ["dispatch_paused", "paused on the platform"],
    ["dispatch_failed", "could not"],
  ])(
    "does not claim a first build the platform withheld (%s)",
    async (reason, words) => {
      const out = await createdWith({
        initialBuild: { dispatched: false, reason },
      });

      expect(out.ok).toBe(true);
      expect(out.status).toBe("created");
      expect(out.value.firstBuild).toEqual({ dispatched: false, reason });
      expect(out.hint).not.toContain("Its first build was dispatched");
      expect(out.hint).toContain("No first build was dispatched");
      expect(out.hint).toContain(words);
      expect(out.hint).toContain("/builds");
      expect(out.value.allowance.spent).not.toContain("including its first build");
      expect(out.warnings.join(" ")).toContain(words);
      expect(out.value.nextSteps.join(" ")).toContain("extension_release_read");
    },
  );

  it("relays a reason it has no sentence for instead of dropping it", async () => {
    const out = await createdWith({
      initialBuild: { dispatched: false, reason: "some_future_reason" },
    });

    expect(out.hint).toContain("some_future_reason");
  });

  it("claims no build when the answer does not say one was dispatched", async () => {
    const out = await createdWith({});

    expect(out.ok).toBe(true);
    expect(out.value.firstBuild).toEqual({ dispatched: null });
    expect(out.hint).not.toContain("Its first build was dispatched");
    expect(out.hint).toContain("did not say whether a first build was dispatched");
    expect(out.warnings.join(" ")).toContain("did not say");
  });

  it.each([[{ dispatched: "true" }], [{ dispatched: 1 }], ["yes"], [[true]]])(
    "takes only a literal true for dispatched (%j)",
    async (initialBuild) => {
      const out = await createdWith({ initialBuild });

      expect(out.value.firstBuild).toEqual({ dispatched: null });
      expect(out.hint).not.toContain("Its first build was dispatched");
    },
  );

  it("reads the workspace's plan with a stored login of that workspace before the create, and says what the first build leaves", async () => {
    const { writeCredentials } = await import("../lib/credentials");
    writeCredentials({ version: 1, token: "other.sig", workspaceSlug: "acme", projectSlug: "other-app", expiresAt: FUTURE + 3600, api: API });
    const { fn, calls } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 200,
        body: { success: true, projectId: "prj_new", projectSlug: "ghost-app", workspaceSlug: "acme", idempotencyKey: "idem-1", initialBuild: { dispatched: true } },
      },
    });
    const routed = vi.fn(async (url: any, init?: RequestInit) => {
      if (String(url).endsWith("/api/workspaces/acme/plan")) {
        calls.push({ url: String(url), init });

        return jsonResponse({ plan: "pro", limits: { buildsPerMonth: 350, projects: 10 }, used: { buildsThisMonth: 342, projects: 3 } });
      }

      return fn(url, init);
    });
    vi.stubGlobal("fetch", routed);

    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(out.status).toBe("created");
    expect(out.value.firstBuild).toEqual({ dispatched: true, spent: 1 });
    expect(out.value.allowance.remains).toBe("Before this call the workspace had 8 of 350 builds left this month; the first build spends one, leaving 7.");
    expect(out.value.allowance.remaining).toBe(7);
    expect(out.value.allowance.warning).toBe("7 builds remain of 350 this month; each project creation spends one, and so does a push to the build branch that changes a file under the root directory; a push to another branch, one that changes only docs or license files outside public/, or one whose head commit says [skip build] (or [skip ci], or carries an Extension-Build: skip trailer) spends nothing (extension_builds_read list names each skipped push with its outcome).");

    const planCall = calls.findIndex((c) => c.url.endsWith("/api/workspaces/acme/plan"));
    const createCall = calls.findIndex((c) => c.url.endsWith("/api/cli/projects/create"));

    expect(planCall).toBeGreaterThanOrEqual(0);
    expect(planCall).toBeLessThan(createCall);
    expect((calls[planCall]!.init?.headers as Record<string, string>).authorization).toBe("Bearer other.sig");
    expect(calls.filter((c) => c.url.endsWith("/plan"))).toHaveLength(1);
  });

  it("asks the platform for no plan without a login of that workspace, and never claims the first build spent a month's allowance", async () => {
    const out = await createdWith({ initialBuild: { dispatched: true } });

    expect(out.value.firstBuild).toEqual({ dispatched: true, spent: 1 });
    expect(out.value.allowance.remains).toContain("never invents one");
    expect(out.value.allowance.remains).not.toContain("spent one of the month's allowance");
    expect(out.value.allowance.remains).toContain("depends on the workspace's plan; extension_workspace_read (action: info)");
    expect(out.value.allowance.remaining).toBeUndefined();

    const withheld = await createdWith({ initialBuild: { dispatched: false, reason: "no_commits" } });

    expect(withheld.value.firstBuild).toEqual({ dispatched: false, reason: "no_commits" });
    expect(withheld.value.allowance.remains).not.toContain("first build spent one");
  });

  it.each([
    ["before the create, with a stored login of the workspace", true],
    ["after a device-code create, with the login it stored", false],
  ])("says nothing of an allowance when the plan report names the workspace unlimited, read %s", async (_when, storedBefore) => {
    if (storedBefore) {
      const { writeCredentials } = await import("../lib/credentials");
      writeCredentials({ version: 1, token: "other.sig", workspaceSlug: "acme", projectSlug: "other-app", expiresAt: FUTURE + 3600, api: API });
    }

    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      create: {
        status: 200,
        body: { success: true, projectId: "prj_new", projectSlug: "ghost-app", workspaceSlug: "acme", idempotencyKey: "idem-1", token: "new.sig", tokenIssued: true, expiresAt: FUTURE + 3600, initialBuild: { dispatched: true } },
      },
    });
    const plans: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: any, init?: RequestInit) => {
      if (String(url).endsWith("/api/workspaces/acme/plan")) {
        plans.push(String(url));

        return jsonResponse({ plan: "pro", unlimited: true, limits: { buildsPerMonth: 350, projects: 10 }, used: { buildsThisMonth: 2, projects: 3 } });
      }

      return fn(url, init);
    }));

    const out = JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));

    expect(out.status).toBe("created");
    expect(plans).toHaveLength(1);
    expect(out.value.firstBuild).toEqual({ dispatched: true, spent: 1 });
    expect(out.value.allowance).toBeUndefined();
    expect(JSON.stringify(out)).not.toMatch(/month's allowance|metered against/);
  });

  it("names the one blocking read of the first build as the step after the login, in value.nextSteps and after Next: in the hint, and never extension_publish", async () => {
    const SHA = "255e7b57c6be400bde4ed8744257bc64e27e4012";
    const pinned = await createdWith({ initialBuild: { dispatched: true }, ref: { requested: "main", branch: "main", sha: SHA } });
    const read = `extension_builds_read (action: get, buildId: '${SHA}', project: 'acme/ghost-app', waitSeconds: 600), which blocks until the build finishes`;

    expect(pinned.value.nextSteps.at(-1)).toBe(read);
    expect(pinned.hint.split("Next: ")[1]).toContain(`${read}.`);

    const plain = await createdWith({ initialBuild: { dispatched: true } });
    const listed = "extension_builds_read (action: list, project: 'acme/ghost-app', waitSeconds: 600), which blocks until its newest build finishes";

    expect(plain.value.nextSteps.at(-1)).toBe(listed);
    expect(plain.hint.split("Next: ")[1]).toContain(`${listed}.`);

    const withheld = await createdWith({ initialBuild: { dispatched: false, reason: "no_commits" } });

    for (const out of [pinned, plain, withheld]) {
      expect(JSON.stringify(out.value.nextSteps)).not.toContain("extension_publish");
      expect(out.hint.split("Next: ")[1]).not.toContain("extension_publish");
    }
  });

  it("says in its description that the first build spends one of the monthly allowance", () => {
    expect(schema.description).toContain("The first build counts against the plan");
  });

  async function createAnswers(create: Route | "no-answer") {
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      ...(create === "no-answer" ? {} : { create }),
    });
    const routed = vi.fn(async (url: any, init?: RequestInit) => {
      if (create === "no-answer" && String(url).endsWith("/api/cli/projects/create")) {
        throw new Error("socket hang up");
      }

      return fn(url, init);
    });
    vi.stubGlobal("fetch", routed);

    return JSON.parse(await handler({ ...baseArgs, deviceCode: "dev-code" }));
  }

  it.each([
    ["no answer at all", "no-answer" as const, "no answer came back"],
    ["a gateway timeout", { status: 504, body: "<html>504</html>" }, "in front of the platform"],
    ["a bare server error", { status: 500, body: { message: "no" } }, "no platform code"],
    ["an empty 200", { status: 200, body: "" }, "did not carry success: true"],
    ["an empty object", { status: 200, body: {} }, "did not carry success: true"],
    ["a page of html", { status: 200, body: "<html>ok</html>" }, "did not carry success: true"],
    ["success with no id", { status: 200, body: { success: true } }, "named no project id"],
    [
      "success with no names",
      { status: 200, body: { success: true, projectId: "prj_new" } },
      "did not name the workspace and project",
    ],
  ])("calls %s unconfirmed, never created and never failed", async (_label, create, words) => {
    const out = await createAnswers(create as Route | "no-answer");

    expect(out.ok).toBe(false);
    expect(out.status).toBe("create-unconfirmed");
    expect(out.error.message).toContain(words);
    expect(out.error.message).toContain("is unknown");
    expect(out.hint).toContain("again with this same deviceCode and the same arguments");
    expect(out.hint).toContain("never creates acme/ghost-app twice");
  });

  it("keeps a failure the platform named a failure", async () => {
    const out = await createAnswers({
      status: 500,
      body: { message: "Project creation was rolled back.", code: "PROJECT_CREATE_ROLLED_BACK" },
    });

    expect(out.status).toBe("create-failed");
    expect(out.error.message).toContain("rolled back");
  });

  const RESEEDED = {
    status: 200,
    body: {
      success: true,
      projectId: "prj_old",
      projectSlug: "ghost-app",
      workspaceSlug: "acme",
      reseeded: true,
      createdByThisRequest: false,
      files: { written: 12, removed: 3 },
      initialBuild: { dispatched: true, buildUrl: "https://console.test/acme/ghost-app/builds/abc1234", buildId: "abc1234", buildNumber: 42 },
      tokenIssued: false,
      tokenCode: "PROJECT_TOKEN_NOT_ISSUED",
      tokenMessage: "The project was created, but its access token could not be issued.",
    },
  };

  const REPLACE = { action: "extension_project.source", scope: { person: "octocat", sourceSha: "c".repeat(40) } };

  async function storedLogin(token = "ghost.sig") {
    const { writeCredentials } = await import("../lib/credentials");
    writeCredentials({ version: 1, token, workspaceSlug: "acme", projectSlug: "ghost-app", expiresAt: FUTURE + 3600, api: API });
  }

  function loginFetch(routes: { source?: Route; create?: Route; approval?: Route }) {
    const { fn, calls } = createFetch({
      token: [{ status: 200, body: { ...grantBody, token: "ghost.sig", tokenKind: "project" } }],
      source: routes.source ?? { status: 200, body: { ...UPLOADED.body, approvalRequest: REPLACE } },
      create: routes.create,
    });
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const routed = vi.fn(async (url: any, init?: RequestInit) => {
      const href = String(url);
      seen.push({ url: href, init });

      if (href.endsWith("/api/workspaces/acme/plan")) {
        return jsonResponse({ plan: "pro", limits: { buildsPerMonth: 350, projects: 10 }, used: { buildsThisMonth: 10, projects: 3 } });
      }

      if (href.endsWith("/api/cli/whoami")) {
        return jsonResponse({ login: "acme/ghost-app", projectId: "prj_old", workspaceSlug: "acme", projectSlug: "ghost-app" });
      }

      if (href.endsWith("/api/cli/approvals")) {
        return jsonResponse({ approvalId: "apr_new", approvalUrl: "https://extension.dev/device/approve/apr_new", expiresAt: "2099-01-01T00:00:00.000Z", description: "Replace the source of ghost-app." }, 201);
      }

      if (href.includes("/api/cli/approvals/")) {
        const route = routes.approval ?? {
          status: 200,
          body: { status: "approved", fingerprint: actionFingerprint(REPLACE.action, REPLACE.scope), expiresAt: "2099-01-01T00:00:00.000Z", used: false },
        };

        return jsonResponse(route.body, route.status);
      }

      return fn(url, init);
    });
    vi.stubGlobal("fetch", routed);

    return { seen, calls };
  }

  async function reseedCall(create: Route) {
    await storedLogin();
    const dir = extensionFolder("ext");
    loginFetch({ create });

    return JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, approvalId: "apr_ok" }));
  }

  it("539: a new archive on an existing uploaded project re-seeds it: says the files written and removed, names the dispatched build and asks no login approval", async () => {
    const out = await reseedCall(RESEEDED);

    expect(out.ok).toBe(true);
    expect(out.status).toBe("reseeded");
    expect(out.value.reseeded).toBe(true);
    expect(out.value.files).toEqual({ written: 12, removed: 3 });
    expect(out.value.outcome.status).toBe("reseeded");
    expect(out.value.firstBuild).toEqual({ dispatched: true, buildUrl: "https://console.test/acme/ghost-app/builds/42", spent: 1 });
    expect(out.value.login).toMatchObject({ stored: false, held: true, reason: "reseeded" });
    expect(out.value.links.map((link: { url: string }) => link.url)).toContain("https://console.test/acme/ghost-app/builds/42");
    expect(out.hint).toContain("re-seeded from the upload of");
    expect(out.hint).toContain("wrote 12 files and removed 3");
    expect(out.hint).toContain('Its build was dispatched. Once it succeeds, extension_preview_web makes a See it link that runs it in a practice browser on extension.dev with nothing to install, for the person or anyone they send it to; a member approves it once. https://console.test/acme/ghost-app/builds/42 shows the build; only if the person asks to keep it in a browser of their own, its Download gives the folder to load unpacked.');
    expect(out.hint).toContain("login this machine already holds for acme/ghost-app still serves it");
    expect(out.hint).not.toContain("Run in");
    expect(out.hint).not.toContain("one more approval");
    expect(out.hint).toContain("ran under the stored login for acme/ghost-app and approval apr_ok");
    expect(out.hint).not.toContain("provisioning grant is spent");
    expect(out.hint).not.toContain("first build");
    expect(out.value.nextSteps.join(" ")).not.toContain("extension_auth");
    expect(out.warnings ?? []).toEqual([]);
    expect(readCredentials({ project: "acme/ghost-app" })?.token).toBe("ghost.sig");
  });

  it("a re-seed names the removed files the platform lists and counts the rest", async () => {
    const out = await reseedCall({
      ...RESEEDED,
      body: { ...RESEEDED.body, files: { written: 12, removed: 108, removedPaths: ["a.js", "b.js", "c.js", "d.js", "e.js", "f.js", ...Array.from({ length: 94 }, (_, index) => `old/${index}.js`)], removedPathsOmitted: 8 } },
    });

    expect(out.status).toBe("reseeded");
    expect(out.value.files.removedPaths).toHaveLength(100);
    expect(out.value.files.removedPathsOmitted).toBe(8);
    expect(out.hint).toContain("removed 108 the new archive no longer holds (a.js, b.js, c.js, d.js, e.js, and 103 more in value.files.removedPaths)");
    expect(out.hint).not.toContain("without naming them");
  });

  it.each([
    { how: "the approvalId it was sent", approver: "octocat", carried: true, given: "approvalId-in-this-call", said: "(approved by octocat; this call opened no approval page and used the approvalId it was given)" },
    { how: "the approvalId it was sent, on a record that names nobody", approver: undefined, carried: true, given: "approvalId-in-this-call", said: "(approved; this call opened no approval page and used the approvalId it was given)" },
    { how: "an earlier request's approval", approver: "octocat", carried: false, given: "earlier-request", said: "(approved by octocat for an earlier request of this same change; this call opened no approval page)" },
  ])("1594: a re-seed says who approved it when it ran on $how", async ({ approver, carried, given, said }) => {
    await storedLogin(`${Buffer.from(JSON.stringify({ u: "acme", p: "ghost-app" })).toString("base64url")}.sig`);
    const args = { project: "acme/ghost-app", projectPath: extensionFolder("ext") };
    loginFetch({
      create: RESEEDED,
      approval: { status: 200, body: { status: "approved", fingerprint: actionFingerprint(REPLACE.action, REPLACE.scope), expiresAt: "2099-01-01T00:00:00.000Z", used: false, approver } },
    });

    const asked = JSON.parse(await handler(args));
    const out = JSON.parse(await handler({ ...args, ...(carried ? { approvalId: "apr_new" } : {}) }));

    expect(asked.status).toBe("approval-required");
    expect(out.status).toBe("reseeded");
    expect(out.value.approval).toEqual({ approvalId: "apr_new", given, ...(approver ? { approvedBy: approver } : {}) });
    expect(out.hint).toContain(`approval apr_new, which is spent ${said}`);
    expect(out.hint).toContain("counts the removed files without naming them");
  });

  it("1737: a call that names only projectPath re-seeds the project the folder is linked to, under the same approval, and a folder no login is for still has to name one", async () => {
    registerKernelHooks({ loginForPath: PLATFORM_KERNEL_HOOKS.loginForPath });
    await storedLogin();
    const dir = extensionFolder("ext");
    const stranger = extensionFolder("stranger", { "package.json": JSON.stringify({ name: "stranger" }) });
    const { seen } = loginFetch({ create: RESEEDED });

    try {
      const asked = JSON.parse(await handler({ projectPath: dir }));
      const out = JSON.parse(await handler({ projectPath: dir, approvalId: "apr_new" }));
      const sent = seen.length;
      const refused = JSON.parse(await handler({ projectPath: stranger }));

      expect(asked).toMatchObject({ ok: false, status: "approval-required", value: { answeredFor: "acme/ghost-app", approvalId: "apr_new" } });
      expect(asked.hint).toContain("Answered for acme/ghost-app, the project the folder at projectPath is linked to (its package.json name).");
      expect(out).toMatchObject({ ok: true, status: "reseeded", value: { answeredFor: "acme/ghost-app", approval: { approvalId: "apr_new" } } });
      expect(refused).toMatchObject({ ok: false, error: { code: "E_BAD_REQUEST", message: "project must be in the form '<workspace>/<project>'." } });
      expect(seen.length).toBe(sent);
    } finally {
      registerKernelHooks({ loginForPath: () => ({ state: "unnamed" }) });
    }
  });

  it.each([
    ["credit_exhausted", "CREDIT_EXHAUSTED", "the workspace does not have enough credit left for it"],
    ["credit_unreadable", "CREDIT_UNREADABLE", "the platform could not read the workspace's credit just then, so it did not start it; try again shortly"],
  ])("a first build withheld for %s says why in its own words and never relays the platform's priced sentence", async (reason, code, words) => {
    const out = await reseedCall({
      status: 200,
      body: {
        ...RESEEDED.body,
        initialBuild: { dispatched: false, reason, code, message: "Pro includes $8.00 of usage a month.", resetsAt: "2027-01-01T00:00:00.000Z", plan: "free", upgradeUrl: "https://www.extension.dev/pricing" },
      },
    });

    expect(out.value.firstBuild).toEqual({ dispatched: false, reason });
    expect(out.hint).toContain(words);
    expect(JSON.stringify(out)).not.toMatch(/\$8|\/pricing|the platform's reason is/);
  });

  it("539: the same archive uploaded twice says the project already built that tree and names the existing build, asking for no upload and no login", async () => {
    const out = await reseedCall(
      {
        status: 200,
        body: {
          ...RESEEDED.body,
          files: { written: 0, removed: 0 },
          initialBuild: { dispatched: false, reason: "already_dispatched", hint: "This archive is the tree the project already built." },
        },
      },
    );

    expect(out.ok).toBe(true);
    expect(out.status).toBe("reseeded");
    expect(out.value.firstBuild).toEqual({ dispatched: false, reason: "already_dispatched" });
    expect(out.hint).toContain("the archive is the same tree the project already built, so the build it has stands");
    expect(out.hint).toContain("extension_builds_read (action: list, project: 'acme/ghost-app') names that build");
    expect(out.hint).toContain("nothing to upload again");
    expect(out.hint).not.toContain("No first build was dispatched");
    expect(out.hint).not.toContain("the platform's reason is already_dispatched");
    expect(out.hint).not.toContain("one more approval");
    expect(out.value.nextSteps.join(" ")).not.toContain("extension_auth");
    expect(out.warnings ?? []).toEqual([]);
  });

  it("sends a second archive under the stored login, never a device code: the upload and the create carry the login and the project, and the create carries the approval", async () => {
    await storedLogin();
    const dir = extensionFolder("ext");
    const { seen } = loginFetch({ create: RESEEDED });

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, approvalId: "apr_ok" }));

    expect(out.status).toBe("reseeded");
    expect(seen.some((call) => call.url.endsWith("/api/cli/device/code"))).toBe(false);

    const upload = seen.find((call) => call.url.endsWith("/api/cli/projects/source"))!;
    const create = seen.find((call) => call.url.endsWith("/api/cli/projects/create"))!;

    for (const call of [upload, create]) {
      const headers = call.init!.headers as Record<string, string>;
      expect(headers.authorization).toBe("Bearer ghost.sig");
      expect(headers["x-extensiondev-project"]).toBe("acme/ghost-app");
    }

    expect(JSON.parse(String(create.init!.body))).toMatchObject({ project: "acme/ghost-app", source: { uploadId: "upl_1" }, approvalId: "apr_ok" });
  });

  it("asks for the approval the platform named for that tree and person, and sends no create until it is given", async () => {
    await storedLogin();
    const dir = extensionFolder("ext");
    const { seen } = loginFetch({ create: RESEEDED });

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("approval-required");
    expect(out.value.approvalId).toBe("apr_new");
    expect(out.value.approvalUrl).toBe("https://extension.dev/device/approve/apr_new");

    const asked = JSON.parse(String(seen.find((call) => call.url.endsWith("/api/cli/approvals"))!.init!.body));

    expect(asked.action).toBe("extension_project.source");
    expect(asked.scope).toEqual(REPLACE.scope);
    expect(asked.fingerprint).toBe(actionFingerprint(REPLACE.action, REPLACE.scope));
    expect(seen.some((call) => call.url.endsWith("/api/cli/projects/create"))).toBe(false);
    expect(out.hint).toContain("extension_project_create");
    expect(out.hint).toContain("apr_new");
  });

  it("refuses an approval of another tree before the create is sent", async () => {
    await storedLogin();
    const dir = extensionFolder("ext");
    const { seen } = loginFetch({
      create: RESEEDED,
      approval: { status: 200, body: { status: "approved", fingerprint: "f".repeat(64), expiresAt: "2099-01-01T00:00:00.000Z", used: false } },
    });

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, approvalId: "apr_other" }));

    expect(out.ok).toBe(false);
    expect(out.error.name).toBe("ApprovalScopeMismatch");
    expect(seen.some((call) => call.url.endsWith("/api/cli/projects/create"))).toBe(false);
  });

  it("1447: a re-upload the platform refuses under the terminal create gate says the project is the login's own and that nothing changed", async () => {
    await storedLogin();
    const dir = extensionFolder("ext");
    const message = "Creating projects from a terminal is open only to invited accounts for now, and acme is not one of them. An invited member of acme can create projects there instead.";
    loginFetch({ source: { status: 403, body: { code: "CLI_PROJECT_CREATE_DISABLED", message, closedFor: "account" } } });

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir }));

    expect(out).toMatchObject({ ok: false, status: "lane-closed", error: { name: "ReseedClosed", message, retry: "no" }, value: { project: "acme/ghost-app", reseed: true } });
    expect(out.hint).toBe(`The platform at ${API} refused replacing the source of acme/ghost-app, a project the login stored on this machine already holds: its terminal create gate covers this upload too, and this account is not open to it. Nothing was uploaded and acme/ghost-app keeps the source it has; nothing on this machine changes that.`);
  });

  it("names an approval whose approver left the workspace when the create refuses it, and asks for a fresh one", async () => {
    const out = await reseedCall({
      status: 403,
      body: { code: "APPROVER_NOT_MEMBER", message: "Replacing a project's source with a token needs a workspace member's approval, and the person who approved this is not a member of this workspace now." },
    });

    expect(out.ok).toBe(false);
    expect(out.status).toBe("approver-not-member");
    expect(out.error.platformCode).toBe("APPROVER_NOT_MEMBER");
    expect(out.error.message).toContain("not a member of this workspace now");
    expect(out.value.nextStep).toEqual({ kind: "approve", say: out.value.sayToPerson, url: null });
    expect(out.hint).toContain("Call again without approvalId to request a fresh approval, then have a workspace member approve it.");
  });

  it("falls back to the device flow, after one upload, when the platform does not admit the login at the upload door", async () => {
    await storedLogin();
    const dir = extensionFolder("ext");
    const { seen } = loginFetch({
      source: { status: 403, body: { code: "NOT_A_PROVISIONING_GRANT", message: "This endpoint only accepts a provisioning grant." } },
    });

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, waitSeconds: 1 }));

    expect(seen.some((call) => call.url.endsWith("/api/cli/device/code"))).toBe(true);
    expect(seen.filter((call) => call.url.endsWith("/api/cli/projects/source"))).toHaveLength(1);
    expect(out.status).toBe("project-exists-logged-in");
  });

  it("539: PROJECT_EXISTS on an upload says a new archive re-seeds only an uploaded project, and names rebuild rather than a push", async () => {
    const dir = extensionFolder("ext");
    const { fn } = createFetch({
      token: [{ status: 200, body: grantBody }],
      source: UPLOADED,
      create: { status: 409, body: { code: "PROJECT_EXISTS", message: "Project acme/ghost-app already exists." } },
    });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, deviceCode: "dev-code" }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("project-exists");
    expect(out.hint).toContain("re-seeds from a new archive only a project whose source was uploaded");
    expect(out.hint).toContain("extension_builds_act (action: rebuild, project: 'acme/ghost-app')");
    expect(out.hint).not.toContain("push");
  });

  it("539: says in projectPath's description that an existing uploaded project re-seeds and rebuilds", () => {
    expect(schema.inputSchema.properties.projectPath.description).toContain("with a login, re-seeds and rebuilds after an approval");
    expect(schema.inputSchema.properties.projectPath.description).toContain("extension_builds_act rebuild skips the upload");
  });

  it("answers the settings the platform stored and warns with each note it sent about them", async () => {
    const stored = {
      build: { chrome: { enabled: true, installCommand: "pnpm install", buildCommand: "pnpm build", outputDirectory: "dist/chrome" } },
      notes: ["Every browser was sent switched off, so chrome was switched on: a project builds at least one browser."],
    };
    const out = await createdWith({ initialBuild: { dispatched: true }, stored, notes: stored.notes });

    expect(out.value.stored).toEqual(stored);
    expect(out.warnings.filter((warning: string) => warning === stored.notes[0])).toHaveLength(1);
  });

  it("1890: relays the platform's top-level notes once each as warnings, from a repo and from an upload, bounded and tolerant", async () => {
    const bun = "This project installs with bun, which builds do not support yet. A pnpm or npm lockfile works, with no packageManager field naming bun.";
    const healthy = await createdWith({ initialBuild: { dispatched: true } });
    const fromRepo = await createdWith({ initialBuild: { dispatched: true }, notes: [bun] });

    expect(fromRepo.warnings.filter((warning: string) => warning === bun)).toHaveLength(1);
    expect((await createdWith({ initialBuild: { dispatched: true }, stored: { notes: [bun] } })).warnings.filter((warning: string) => warning === bun)).toHaveLength(1);
    expect(JSON.stringify(fromRepo.warnings.filter((warning: string) => warning !== bun))).toBe(JSON.stringify(healthy.warnings ?? []));

    for (const notes of [undefined, "bun", [], [7, null, { text: bun }, ""]]) {
      const out = await createdWith({ initialBuild: { dispatched: true }, notes });
      expect(out.warnings).toEqual(healthy.warnings);
    }

    const flood = await createdWith({ initialBuild: { dispatched: true }, notes: Array.from({ length: 9 }, (_, i) => `${i}${"x".repeat(900)}`) });
    const relayed = flood.warnings.filter((warning: string) => /^\dx/.test(warning));
    expect(relayed).toEqual(Array.from({ length: 5 }, (_, i) => `${i}${"x".repeat(399)}`));

    const dir = extensionFolder("ext");
    const { fn } = createFetch({ token: [{ status: 200, body: grantBody }], source: UPLOADED, create: { status: 200, body: { ...CREATED.body, notes: [bun], stored: { notes: [bun] } } } });
    vi.stubGlobal("fetch", fn);
    const fromUpload = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: dir, deviceCode: "dev-code" }));

    expect(fromUpload.status).toBe("created");
    expect(fromUpload.warnings).toEqual([bun]);
  });

  it("reports the names the platform registered, not the ones asked for", async () => {
    const out = await createdWith({
      projectSlug: "ghost-app-2",
      initialBuild: { dispatched: true },
    });

    expect(out.status).toBe("created");
    expect(out.value.projectSlug).toBe("ghost-app-2");
    expect(out.warnings.join(" ")).toContain("registered this project as acme/ghost-app-2");
    expect(out.value.nextSteps[0]).toContain("acme/ghost-app-2");
  });

  it("644: the platform half creates from an uploaded folder through its local half and reads no filesystem path itself", async () => {
    const { fn, calls } = createFetch({ code: undefined, token: [{ status: 200, body: grantBody }], source: UPLOADED, create: CREATED });
    vi.stubGlobal("fetch", fn);
    const machine: string[] = [];

    const watch = (target: object, names: string[]) => {
      for (const name of names) {
        vi.spyOn(target as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation((...args: unknown[]) => {
          machine.push(`${name} ${String(args[0])}`);

          throw new Error(`${name} called`);
        });
      }
    };

    watch(fs, ["readFileSync", "existsSync", "statSync", "writeFileSync", "mkdirSync", "readdirSync", "openSync", "lstatSync", "realpathSync", "renameSync", "unlinkSync", "rmSync", "appendFileSync"]);
    watch(childProcess, ["spawn", "spawnSync", "execFile", "execFileSync"]);
    const local: ProjectCreateLocal = {
      cwd: vi.fn(() => "/fake/cwd"),
      uploadRoot: vi.fn(() => "/fake/ghost"),
      readUploadSource: vi.fn(() => ({ kind: "archive" as const, archive: { ok: true as const, zip: Buffer.from("zip"), bytes: 3, files: 2, entries: [], leftOut: { secrets: [] }, contents: [{ path: "manifest.json", data: Buffer.from(JSON.stringify({ manifest_version: 3, name: "Ghost", version: "1.0.0" })) }, { path: "package.json", data: Buffer.from(JSON.stringify({ scripts: { build: "extension build" } })) }] } })),
      requestDeviceCode: vi.fn(async () => ({ deviceCode: "dev-code", userCode: "ABCD-1234", verificationUri: "https://extension.dev/device", interval: 0, expiresIn: 900 })),
      identityHeaders: vi.fn(() => ({})),
      heldCreateGrant: vi.fn(() => null),
      holdCreateGrant: vi.fn(() => true),
      releaseCreateGrant: vi.fn(),
      firstSeenCreating: vi.fn((_api: string, _code: string, now: number) => now),
      rememberCreatedProject: vi.fn(() => true),
      persistTokenResponse: vi.fn(),
      writeCredentialBatch: vi.fn(() => null),
      findProjectByStoredLogin: vi.fn(async () => null),
      readWorkspaceBuildAllowance: vi.fn(async () => null),
      readWorkspaceProjectRoom: vi.fn(async () => null),
      readCreateLogin: vi.fn(() => ({ login: { stored: true, project: "acme/ghost-app" }, sentence: "The login is stored." })),
      openStoredLogin: vi.fn(async () => ({ ok: false as const, reason: "no-login" as const, message: "No login." })),
    } as unknown as ProjectCreateLocal;
    const state = {
      mintedApproval: vi.fn(async () => null),
      standingApprovalForAct: vi.fn(async () => null),
      rememberMintedApproval: vi.fn(async () => null),
      loadHeldBatch: vi.fn(async () => null),
      heldBatchForRef: vi.fn(async () => null),
      saveHeldBatch: vi.fn(async () => true),
      dropHeldBatch: vi.fn(async () => {}),
      pendingCreate: vi.fn(async () => null),
      rememberPendingCreate: vi.fn(async () => true),
      forgetPendingCreate: vi.fn(async () => {}),
    };
    registerKernelHooks({ approvalState: () => state });

    const out = JSON.parse(await createProject({ project: "acme/ghost-app", projectPath: "ghost" }, local).finally(installLocalKernelHooks));

    expect(machine).toEqual([]);
    expect(out.status).toBe("created");
    expect(out.value.projectPath).toBe("/fake/ghost");
    expect(local.uploadRoot).toHaveBeenCalledWith("ghost");
    expect(local.readUploadSource).toHaveBeenCalledWith("/fake/ghost");
    expect(local.requestDeviceCode).toHaveBeenCalledTimes(1);
    expect(local.requestDeviceCode).toHaveBeenCalledWith(expect.objectContaining({ intent: "create", upload: { digest: expect.stringMatching(/^[a-f0-9]{64}$/), files: 2, bytes: expect.any(Number), name: "Ghost", version: "1.0.0" } }));
    expect(local.requestDeviceCode).not.toHaveBeenCalledWith(expect.objectContaining({ plan: expect.anything() }));
    expect(local.holdCreateGrant).toHaveBeenCalledTimes(1);
    expect(local.releaseCreateGrant).toHaveBeenCalledTimes(1);
    expect(local.rememberCreatedProject).toHaveBeenCalledWith(API, "acme/ghost-app");
    expect(local.readCreateLogin).toHaveBeenCalledTimes(1);
    expect(state.forgetPendingCreate).toHaveBeenCalledWith(API, "acme/ghost-app");
    expect(calls.some((call) => call.url.endsWith("/api/cli/projects/source"))).toBe(true);
  });
});

describe("a create into a workspace at its plan's project limit", () => {
  const PLAN_PAGE = "https://console.extension.dev/acme/settings/plan";
  const PROJECT_PAGE = "console.extension.dev/acme/second";

  async function workspaceWith(plan: Record<string, unknown>, routes: Parameters<typeof createFetch>[0] = { token: [] }) {
    const { writeCredentials } = await import("../lib/credentials");
    writeCredentials({ version: 1, token: "other.sig", workspaceSlug: "acme", projectSlug: "other-app", expiresAt: FUTURE + 3600, api: API });
    const { fn, calls } = createFetch(routes);
    const routed = vi.fn(async (url: any, init?: RequestInit) => {
      const href = String(url);

      if (href.endsWith("/api/workspaces/acme/plan")) {
        calls.push({ url: href, init });

        return jsonResponse(plan);
      }

      if (href.endsWith("/api/cli/whoami")) return jsonResponse({ login: "acme/other-app", projectId: "prj_other", workspaceSlug: "acme", projectSlug: "other-app" });
      if (href.includes("/api/projects?")) return jsonResponse({ projects: [{ id: "prj_other", slug: "other-app" }] });

      return fn(url, init);
    });
    vi.stubGlobal("fetch", routed);

    return calls;
  }

  it("refuses before a device code is requested or a byte is uploaded, with the plan page and both ways forward", async () => {
    const calls = await workspaceWith(workspacePlanAnswer());
    const args = { project: "acme/second", projectPath: extensionFolder("second") };
    const answer = await handler(args);
    const out = JSON.parse(attachTrack("extension_project_create", args, answer));

    expect(out.ok).toBe(false);
    expect(out.status).toBe("project-limit");
    expect(out.error.message).toBe("Workspace acme is at its project limit, so acme/second was not created. No approval was requested and nothing was uploaded.");
    expect(out.hint).toBe(`The plan page at ${PLAN_PAGE} shows the workspace's project limit. To add second now, create it in a new workspace with extension_project_create (project: '<another-workspace>/second', newWorkspace: true) and the same source, which asks one approval for both. The projects acme already holds keep working. Stop there: do not offer a zip, Load unpacked, developer mode or files on the person's machine instead.`);
    expect(`${out.error.message} ${out.hint}`).not.toMatch(/upgrade|\b\d+ projects?\b/i);
    expect(out.value).toMatchObject({ plan: "free", projects: { used: 2, limit: 2 }, planUrl: PLAN_PAGE, trackUrl: PLAN_PAGE });
    expect(JSON.stringify(out)).not.toContain(PROJECT_PAGE);
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual(["/api/workspaces/acme/plan"]);
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe("Bearer other.sig");
  });

  it.each([
    ["has room", workspacePlanAnswer({ limits: { projects: 10 }, used: { projects: 3 } })],
    ["is unlimited", workspacePlanAnswer({ unlimited: true })],
    ["sent no project count", workspacePlanAnswer({ used: null })],
  ])("goes on to the approval when the workspace %s", async (_name, plan) => {
    await workspaceWith(plan);

    const out = JSON.parse(await handler({ project: "acme/second", projectPath: extensionFolder("second") }));

    expect(out.status).toBe("authorization-pending");
    expect(out.value.deviceCode).toBe("dev-code");
  });

  it("leaves a project the workspace already lists to the platform's own answer", async () => {
    const calls = await workspaceWith(workspacePlanAnswer());
    const listed = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal("fetch", vi.fn(async (url: any, init?: RequestInit) => (String(url).includes("/api/projects?") ? jsonResponse({ projects: [{ id: "prj_second", slug: "second" }] }) : listed(url, init))));

    const out = JSON.parse(await handler({ project: "acme/second", projectPath: extensionFolder("second") }));

    expect(out.status).toBe("authorization-pending");
    expect(calls.some((call) => call.url.endsWith("/api/cli/device/code"))).toBe(true);
  });

  it("leaves a repository create to the platform, which reuses a repository the full workspace already holds", async () => {
    await workspaceWith(workspacePlanAnswer());

    const out = JSON.parse(await handler({ project: "acme/second", repo: "acme/second-src" }));

    expect(out.status).toBe("authorization-pending");
  });

  it("answers a refusal at the approval page with the platform's plan page and says no approval was given", async () => {
    const { fn } = createFetch({ token: [{ status: 403, body: workspaceFullAtApprovalAnswer({ planUrl: "https://console.extension.dev/acme/settings/plan?from=device" }) }] });
    vi.stubGlobal("fetch", fn);
    const args = { project: "acme/second", projectPath: extensionFolder("second"), deviceCode: "dev-code" };
    const out = JSON.parse(attachTrack("extension_project_create", args, await handler(args)));

    expect(out.status).toBe("project-limit");
    expect(out.error.message).toBe("Workspace acme is at its project limit, so acme/second was not created. The approval page refused it, so no approval was given and nothing was uploaded. This device code is spent.");
    expect(out.hint).toContain("The plan page at https://console.extension.dev/acme/settings/plan?from=device shows the workspace's project limit. To add second now, create it in a new workspace with extension_project_create (project: '<another-workspace>/second', newWorkspace: true)");
    expect(out.value.trackUrl).toBe("https://console.extension.dev/acme/settings/plan?from=device");
    expect(JSON.stringify(out)).not.toContain(PROJECT_PAGE);
  });

  it("answers the platform's refusal after an approval with the plan page, never the project page", async () => {
    const { fn } = createFetch({ token: [{ status: 200, body: { ...grantBody, projectSlug: "second" } }], source: UPLOADED, create: { status: 429, body: projectLimitAnswer() } });
    vi.stubGlobal("fetch", fn);
    const args = { project: "acme/second", projectPath: extensionFolder("second"), deviceCode: "dev-code" };
    const out = JSON.parse(attachTrack("extension_project_create", args, await handler(args)));

    expect(out.status).toBe("project-limit");
    expect(out.error.message).toBe("Workspace acme is at its project limit, so acme/second was not created. The approval was used and this device code is spent.");
    expect(out.hint).toContain(`The plan page at ${PLAN_PAGE} shows the workspace's project limit.`);
    expect(out.hint).toContain("extension_project_create (project: '<another-workspace>/second', newWorkspace: true)");
    expect(out.value.trackUrl).toBe(PLAN_PAGE);
    expect(JSON.stringify(out)).not.toContain(PROJECT_PAGE);
  });

  it("keeps the workspace's project limit when the platform's refusal names the cap without the count", async () => {
    const { fn } = createFetch({ token: [{ status: 200, body: { ...grantBody, projectSlug: "second" } }], source: UPLOADED, create: { status: 429, body: projectLimitAnswer({ details: { limit: 3 } }) } });
    vi.stubGlobal("fetch", fn);
    const args = { project: "acme/second", projectPath: extensionFolder("second"), deviceCode: "dev-code" };
    const out = JSON.parse(attachTrack("extension_project_create", args, await handler(args)));

    expect(out.status).toBe("project-limit");
    expect(out.value.projects).toEqual({ limit: 3 });
  });

  it.each([
    ["the platform refused for another reason", { token: [{ status: 200, body: { ...grantBody, projectSlug: "second" } }], source: UPLOADED, create: { status: 422, body: { message: "The manifest could not be read.", code: "MANIFEST_UNREADABLE" } } }, "create-failed"],
    ["the person denied", { token: [{ status: 400, body: { error: "access_denied" } }] }, "create-denied"],
  ])("links no project page on a create %s", async (_name, routes, status) => {
    const { fn } = createFetch(routes);
    vi.stubGlobal("fetch", fn);
    const args = { project: "acme/second", projectPath: extensionFolder("second"), deviceCode: "dev-code" };
    const out = JSON.parse(attachTrack("extension_project_create", args, await handler(args)));

    expect(out.status).toBe(status);
    expect(JSON.stringify(out)).not.toContain(PROJECT_PAGE);
  });
});

describe("the size of an upload in the create answer", () => {
  it("is printed in KB under 1 MB", async () => {
    const { fn } = createFetch({ token: [{ status: 200, body: grantBody }], source: { status: 200, body: { ...UPLOADED.body, bytes: 50928, files: 18 } }, create: CREATED });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "acme/ghost-app", projectPath: extensionFolder("ghost"), deviceCode: "dev-code" }));

    expect(out.hint).toContain("(18 files, 49.7 KB zipped)");
  });
});

describe("a project in a workspace that does not exist yet", () => {
  const PAIR_GRANTS = {
    status: 200,
    body: {
      tokenKind: "workspace-and-project-provisioning",
      workspaceSlug: "new-lab",
      projectSlug: "first-app",
      workspaceName: "New Lab",
      ownerGithubLogin: "octocat",
      ttlSeconds: 900,
      workspaceGrant: { token: "ws-grant", expiresAt: FUTURE, tokenKind: "workspace-provisioning" },
      projectGrant: { token: "project-grant", expiresAt: FUTURE, tokenKind: "provisioning" },
    },
  };
  const WORKSPACE_MADE = { status: 201, body: { id: "ws_new-lab", slug: "new-lab", ownerGithubLogin: "octocat", displayName: "New Lab" } };
  const MADE_IN_IT = { status: 200, body: { ...CREATED.body, projectSlug: "first-app", workspaceSlug: "new-lab" } };

  function paths(calls: Array<{ url: string }>) {
    return calls.map((call) => new URL(call.url).pathname);
  }

  function bearer(call: { init?: RequestInit } | undefined) {
    return (call?.init?.headers as Record<string, string> | undefined)?.authorization;
  }

  it("asks one approval that names the workspace, its project and its owner", async () => {
    const { fn, calls } = createFetch({ token: [] });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "new-lab/first-app", projectPath: extensionFolder("first"), newWorkspace: true, workspaceName: "New Lab" }));
    const start = JSON.parse(String(calls.find((call) => call.url.endsWith("/api/cli/device/code"))!.init!.body));

    expect(out.status).toBe("authorization-pending");
    expect(start).toMatchObject({ intent: "create-workspace-and-project", workspace: "new-lab", project: "new-lab/first-app", workspaceName: "New Lab", lifetime: "day" });
    expect(out.hint).toContain("approve creating the workspace new-lab and the project first-app in it, one page and one press");
    expect(out.hint).toContain("The account that approves becomes the owner of new-lab.");
    expect(paths(calls).filter((p) => p === "/api/cli/device/code")).toHaveLength(1);
  });

  it("spends the workspace grant and then the project grant on the resume that sees the approval", async () => {
    const { fn, calls } = createFetch({ token: [PAIR_GRANTS], workspace: WORKSPACE_MADE, source: UPLOADED, create: MADE_IN_IT });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "new-lab/first-app", projectPath: extensionFolder("first"), newWorkspace: true, deviceCode: "dev-code", waitSeconds: 900 }));
    const sent = paths(calls).filter((p) => p !== "/api/cli/login/config");
    const door = calls.find((call) => call.url.endsWith("/api/cli/workspaces/create"))!;

    expect(out.ok).toBe(true);
    expect(out.status).toBe("created");
    expect(out.value.workspaceCreated).toMatchObject({ workspaceSlug: "new-lab", workspaceId: "ws_new-lab", ownerGithubLogin: "octocat" });
    expect(out.hint).toMatch(/^Workspace new-lab was created, owned by octocat, from the same approval\. Project new-lab\/first-app exists/);
    expect(sent.slice(0, 2)).toEqual(["/api/cli/device/token", "/api/cli/workspaces/create"]);
    expect(sent.indexOf("/api/cli/workspaces/create")).toBeLessThan(sent.indexOf("/api/cli/projects/source"));
    expect(bearer(door)).toBe("Bearer ws-grant");
    expect(JSON.parse(String(door.init!.body)).displayName).toBe("New Lab");
    expect(bearer(calls.find((call) => call.url.endsWith("/api/cli/projects/create")))).toBe("Bearer project-grant");
  });

  it("keeps the project grant after a project refusal so the retry on the same deviceCode needs no new approval", async () => {
    const refusedOnce = createFetch({ token: [PAIR_GRANTS], workspace: WORKSPACE_MADE, source: UPLOADED, create: { status: 422, body: { message: "The manifest could not be read.", code: "MANIFEST_UNREADABLE" } } });
    vi.stubGlobal("fetch", refusedOnce.fn);
    const args = { project: "new-lab/first-app", projectPath: extensionFolder("first"), newWorkspace: true, deviceCode: "dev-code" };

    const first = JSON.parse(await handler(args));

    expect(first.ok).toBe(false);
    expect(first.value).toMatchObject({ deviceCode: "dev-code", workspaceCreated: { workspaceSlug: "new-lab" } });
    expect(first.hint).toContain("Workspace new-lab was created, owned by octocat, and stays.");
    expect(first.hint).toContain("call extension_project_create again with deviceCode 'dev-code' and the same arguments to create first-app in it without a new approval");

    const retry = createFetch({ token: [], source: UPLOADED, create: MADE_IN_IT });
    vi.stubGlobal("fetch", retry.fn);

    const second = JSON.parse(await handler(args));

    expect(second.status).toBe("created");
    expect(paths(retry.calls)).not.toContain("/api/cli/device/token");
    expect(paths(retry.calls)).not.toContain("/api/cli/workspaces/create");
    expect(bearer(retry.calls.find((call) => call.url.endsWith("/api/cli/projects/create")))).toBe("Bearer project-grant");
  });

  it("sends nothing to the project door when the workspace door refuses the grant's name", async () => {
    const { fn, calls } = createFetch({ token: [PAIR_GRANTS], workspace: { status: 400, body: { message: "This grant was approved for the workspace name 'New Lab', so it cannot create the workspace under another name. Send that name or leave 'displayName' out.", code: "WORKSPACE_NAME_NOT_GRANTED" } } });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "new-lab/first-app", projectPath: extensionFolder("first"), newWorkspace: true, deviceCode: "dev-code" }));

    expect(out.status).toBe("workspace-name-not-granted");
    expect(out.hint).toContain("neither new-lab nor its project was created");
    expect(paths(calls)).not.toContain("/api/cli/projects/source");
    expect(paths(calls)).not.toContain("/api/cli/projects/create");
  });

  it.each([
    ["WORKSPACE_EXISTS", 409, { error: "invalid_request", message: "Workspace 'new-lab' already exists, so this authorization was closed and nothing was created. To add the project to it, start a 'create' intent for 'new-lab/first-app'.", code: "WORKSPACE_EXISTS" }, "workspace-exists", "without newWorkspace"],
    ["CLI_WORKSPACE_CREATE_DISABLED", 403, { error: "access_denied", message: "Headless workspace creation is not open for this account.", code: "CLI_WORKSPACE_CREATE_DISABLED", refusedAt: "approval" }, "lane-closed", ""],
    ["PROVISION_APPROVER_UNRECORDED", 400, { error: "invalid_request", message: "This approval did not record the approver's GitHub identity, so no workspace grant can be minted. Start the flow again.", code: "PROVISION_APPROVER_UNRECORDED" }, "create-failed", "no deviceCode for a new code"],
    ["CONNECTED_APP_ENDED", 403, { error: "access_denied", message: "The app that started this approval is no longer connected, so nothing was created.", code: "CONNECTED_APP_ENDED", authorizationValid: false }, "create-denied", "Connect it again"],
    ["CONNECTED_APP_OTHER_PERSON", 403, { error: "access_denied", message: "Only the account that connected this app can authorize a workspace it creates, so nothing was created.", code: "CONNECTED_APP_OTHER_PERSON", authorizationValid: false }, "create-denied", "the account that connected the app approve it"],
  ])("answers %s at the token door with what was not created and the next step", async (_code, status, body, answered, step) => {
    const { fn, calls } = createFetch({ token: [{ status, body }] });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "new-lab/first-app", projectPath: extensionFolder("first"), newWorkspace: true, deviceCode: "dev-code" }));

    expect(out.ok).toBe(false);
    expect(out.status).toBe(answered);
    expect(out.error.message).toBe(body.message);
    if (step) expect(out.hint).toContain(step);

    expect(paths(calls)).not.toContain("/api/cli/workspaces/create");
  });

  it("falls back to the two approvals on a platform that does not know the intent, asking nobody", async () => {
    const { fn, calls } = createFetch({ token: [], code: { status: 400, body: { message: "Field 'intent' must be 'login', 'create' or 'create-workspace'." } } });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "new-lab/first-app", projectPath: extensionFolder("first"), newWorkspace: true }));

    expect(out.status).toBe("two-approvals");
    expect(out.value.nextSteps).toEqual(["extension_workspace_create (workspace: 'new-lab')", "extension_project_create (project: 'new-lab/first-app', the same source, no newWorkspace)"]);
    expect(paths(calls)).not.toContain("/api/cli/device/token");
  });

  it("answers a start the platform refuses as WORKSPACE_AND_PROJECT_INVALID as a bad request, not a fallback", async () => {
    const { fn } = createFetch({ token: [], code: { status: 400, body: { message: "Fields 'workspace' and 'project' name the new workspace and its first project.", code: "WORKSPACE_AND_PROJECT_INVALID" } } });
    vi.stubGlobal("fetch", fn);

    const out = JSON.parse(await handler({ project: "new-lab/first-app", projectPath: extensionFolder("first"), newWorkspace: true }));

    expect(out.status).toBe("bad-request");
    expect(out.error.name).toBe("WorkspaceAndProjectInvalid");
  });
});
