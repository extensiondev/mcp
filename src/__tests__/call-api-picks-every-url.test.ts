import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mcpOrigins, withCallApi } from "../lib/origins";
import { projectCreateUrl, projectSourceUploadUrl } from "../lib/project-source-upload";
import { handler as createProject } from "../tools/project-create";
import { handler as createWorkspace } from "../tools/workspace-create";

const LOCAL = "http://localhost:3100";
const PROD = "https://www.extension.dev";
const OPEN_LANE_MESSAGE =
  "Headless project creation is not open on this host yet. Create the project in the console instead, then run the device login against it.";
const HELD_MESSAGE = "extension.dev is not open to the public yet. Project creation will be available when the platform opens.";

const ENV_KEYS = [
  "EXTENSION_DEV_API_URL",
  "EXTENSION_DEV_CONSOLE_URL",
  "EXTENSION_DEV_USERLAND_URL",
  "EXTENSION_DEV_REGISTRY_URL",
  "XDG_CONFIG_HOME",
];
const saved: Record<string, string | undefined> = {};

function closedLaneFetch(message: string, code = "CLI_PROJECT_CREATE_DISABLED") {
  return vi.fn(async (url: unknown) => {
    const href = String(url);

    if (href.endsWith("/api/cli/login/config")) {
      return new Response(
        JSON.stringify({
          deviceCodeUrl: "/api/cli/device/code",
          deviceTokenUrl: "/api/cli/device/token",
          verificationUri: `${href.split("/api/")[0]}/device`,
        }),
      );
    }

    if (href.endsWith("/api/cli/device/code")) {
      return new Response(JSON.stringify({ error: "access_denied", message, code }), { status: 403 });
    }

    throw new Error(`Unexpected fetch: ${href}`);
  });
}

async function laneClosed(api: string | undefined, message = OPEN_LANE_MESSAGE) {
  vi.stubGlobal("fetch", closedLaneFetch(message));

  return JSON.parse(
    await createProject({
      project: "cezaraugusto/pii-shield",
      repo: "cezaraugusto/pii-shield",
      ...(api ? { api } : {}),
    }),
  );
}

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-call-api-config-"));
});

afterEach(() => {
  vi.unstubAllGlobals();

  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("a call's api picks the console in a lane-closed answer", () => {
  it("names production's console when the env points local and the call names production", async () => {
    process.env.EXTENSION_DEV_API_URL = LOCAL;
    process.env.EXTENSION_DEV_CONSOLE_URL = "http://console.extension.localhost";

    const out = await laneClosed(PROD);

    expect(out.status).toBe("lane-closed");
    expect(out.hint).toContain("https://www.extension.dev/import?repository=cezaraugusto%2Fpii-shield");
    expect(out.hint).not.toContain("localhost");
    expect(out.value.api).toBe(PROD);
    expect(out.value.server).toBeUndefined();
    expect(out.value.consoleUrl).toBe("https://console.extension.dev");
    expect(out.value.createUrl).toBe("https://www.extension.dev/import?repository=cezaraugusto%2Fpii-shield&name=pii-shield&workspace=cezaraugusto");
  });

  it("names the local create form when the env points at production and the call names a local server", async () => {
    process.env.EXTENSION_DEV_API_URL = PROD;

    const out = await laneClosed(LOCAL);

    expect(out.hint).toContain(`${LOCAL}/import?repository=`);
    expect(out.hint).not.toContain("https://www.extension.dev");
    expect(out.value.consoleUrl).toBe("http://console.extension.localhost");
  });

  it("falls back to the env server when the call names none", async () => {
    process.env.EXTENSION_DEV_API_URL = LOCAL;

    const out = await laneClosed(undefined);

    expect(out.hint).toContain(`${LOCAL}/import?repository=`);
    expect(out.value.consoleUrl).toBe("http://console.extension.localhost");
    expect(out.value.api).toBe(LOCAL);
  });

  it("states the public hold plainly and suggests no console route the hold blocks", async () => {
    process.env.EXTENSION_DEV_API_URL = LOCAL;

    const out = await laneClosed(PROD, HELD_MESSAGE);

    expect(out.error.message).toBe(HELD_MESSAGE);
    expect(out.hint).toContain(`public hold on ${PROD}`);
    expect(out.hint).toContain("allowlist");
    expect(out.hint).toContain("names no allowlisted workspace");
    expect(out.hint).not.toMatch(/https?:\/\/console\./);
    expect(out.hint).not.toContain("New project");
    expect(out.value.publicHold).toBe(true);
    expect(out.value.allowlistNamed).toBe(false);
    expect(out.value.consoleUrl).toBeUndefined();
  });

  it("gives workspace creation the same rule", async () => {
    process.env.EXTENSION_DEV_API_URL = LOCAL;
    vi.stubGlobal(
      "fetch",
      closedLaneFetch(
        "Headless workspace creation is not open on this host yet. Create the workspace in the console instead.",
        "CLI_WORKSPACE_CREATE_DISABLED",
      ),
    );

    const out = JSON.parse(await createWorkspace({ workspace: "acme", api: PROD }));

    expect(out.status).toBe("lane-closed");
    expect(out.hint).toContain("https://console.extension.dev");
    expect(out.hint).not.toContain("extension.localhost");
  });
});

describe("a call's api picks the host a folder is uploaded to", () => {
  it("489: sends the source zip and the create to the server the call names, not the env's", async () => {
    process.env.EXTENSION_DEV_API_URL = LOCAL;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-upload-host-"));
    process.env.XDG_CONFIG_HOME = tmp;
    const dir = path.join(tmp, "ext");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ name: "Ghost", version: "1.0.0" }));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ghost", version: "1.0.0", private: true }));
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        const href = String(url);
        urls.push(href);

        if (href.endsWith("/api/cli/login/config")) {
          return new Response(JSON.stringify({ deviceCodeUrl: "/api/cli/device/code", deviceTokenUrl: "/api/cli/device/token", verificationUri: `${PROD}/device` }));
        }

        if (href.endsWith("/api/cli/device/token")) {
          return new Response(JSON.stringify({ token: "provision-token", expiresAt: Math.floor(Date.now() / 1000) + 900, workspaceSlug: "cezaraugusto", projectSlug: "pii-shield", tokenKind: "provisioning" }));
        }

        if (href.endsWith("/api/cli/projects/source")) {
          return new Response(JSON.stringify({ uploadId: "upl_9", bytes: 10, files: 1, manifest: { name: "Ghost", version: "1.0.0" }, expiresAt: "2026-11-11T12:00:00.000Z" }));
        }

        if (href.endsWith("/api/cli/projects/create")) {
          return new Response(JSON.stringify({ success: true, projectId: "prj_1", projectSlug: "pii-shield", workspaceSlug: "cezaraugusto" }));
        }

        throw new Error(`Unexpected fetch: ${href}`);
      }),
    );

    try {
      const out = JSON.parse(await createProject({ project: "cezaraugusto/pii-shield", projectPath: dir, deviceCode: "dev-code", api: PROD }));

      expect(out.status).toBe("created");
      expect(out.value.source).toBe("upload");
      expect(urls).toContain(projectSourceUploadUrl(PROD));
      expect(urls).toContain(projectCreateUrl(PROD));
      expect(urls.some((href) => href.startsWith(LOCAL))).toBe(false);
      expect(projectSourceUploadUrl(PROD)).toBe(`${PROD}/api/cli/projects/source`);
      expect(projectCreateUrl(PROD)).toBe(`${PROD}/api/cli/projects/create`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("one resolver derives every host from the call's server", () => {
  it("ignores local surface overrides when the call names production", () => {
    process.env.EXTENSION_DEV_API_URL = LOCAL;
    process.env.EXTENSION_DEV_CONSOLE_URL = "http://console.extension.localhost";
    process.env.EXTENSION_DEV_USERLAND_URL = "http://userland.extension.localhost";

    const origins = mcpOrigins(PROD);

    expect(origins.console).toBe("https://console.extension.dev");
    expect(origins.userland).toBe("https://extension.dev");
    expect(origins.registry).toBe("https://registry.extension.land");
  });

  it("keeps the surface overrides for the server the env names", () => {
    process.env.EXTENSION_DEV_API_URL = LOCAL;
    process.env.EXTENSION_DEV_CONSOLE_URL = "http://console.custom.localhost";

    expect(mcpOrigins().console).toBe("http://console.custom.localhost");
    expect(mcpOrigins(LOCAL).console).toBe("http://console.custom.localhost");
  });

  it("reads the call's api from the dispatch scope when a helper passes none", () => {
    process.env.EXTENSION_DEV_API_URL = LOCAL;

    expect(withCallApi(PROD, () => mcpOrigins().console)).toBe("https://console.extension.dev");
    expect(withCallApi(undefined, () => mcpOrigins().console)).toBe("http://console.extension.localhost");
  });
});
