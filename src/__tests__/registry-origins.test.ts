import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RESERVED_MINT_SLUGS } from "@extension.dev/urls/reserved-slugs";

import { ADD_PROJECT_PATH, ADD_PROJECT_SENTENCE, addProjectLink } from "../lib/console-urls";
import { consoleBase, consoleProjectUrl, registryBase, registryFileUrl } from "../lib/registry";

const ENV_KEYS = [
  "EXTENSION_DEV_API_URL",
  "EXTENSION_DEV_CONSOLE_URL",
  "EXTENSION_DEV_INSPECT_URL",
  "EXTENSION_DEV_REGISTRY_URL",
  "EXTENSION_MEDIA_ORIGIN",
] as const;

describe("console/registry origin resolution", () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = {};

    for (const k of ENV_KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const ref = { workspace: "acme", project: "widget" };

  it("defaults every link to prod when no env is set", () => {
    expect(consoleBase()).toBe("https://console.extension.dev");
    expect(consoleProjectUrl(ref, "builds")).toBe(
      "https://console.extension.dev/acme/widget/builds",
    );

    expect(registryBase()).toBe("https://registry.extension.land");
  });

  it("answers one fixed add-project page that names no project, in every environment", () => {
    expect(addProjectLink()).toBe("https://console.extension.dev/new/connection-project");
    expect(addProjectLink("http://localhost:3100")).toBe("http://console.extension.localhost/new/connection-project");
    expect(RESERVED_MINT_SLUGS.has(ADD_PROJECT_PATH.split("/")[1])).toBe(true);
    expect(ADD_PROJECT_SENTENCE).not.toMatch(/added|\{|\$/);
  });

  it("derives the local console host when the platform base is localhost", () => {
    process.env.EXTENSION_DEV_API_URL = "http://localhost:3100";
    expect(consoleBase()).toBe("http://console.extension.localhost");
    expect(consoleProjectUrl(ref, "settings/access-tokens")).toBe(
      "http://console.extension.localhost/acme/widget/settings/access-tokens",
    );
  });

  it("honors an explicit console override over derivation", () => {
    process.env.EXTENSION_DEV_API_URL = "http://localhost:3100";
    process.env.EXTENSION_DEV_CONSOLE_URL = "http://console.extension.localhost:3102";
    expect(consoleBase()).toBe("http://console.extension.localhost:3102");
  });

  it("lets a per-tool api hint pick the environment for its own link", () => {
    expect(
      consoleProjectUrl(ref, "submissions", "http://localhost:3100"),
    ).toBe("http://console.extension.localhost/acme/widget/submissions");
  });

  it("reads the local server's registry when the platform base is local", () => {
    process.env.EXTENSION_DEV_API_URL = "http://localhost:3100";
    expect(registryBase()).toBe("http://localhost:3100/api/local-registry");
  });

  it("honors an explicit registry override over the local server", () => {
    process.env.EXTENSION_DEV_API_URL = "http://localhost:3100";
    process.env.EXTENSION_DEV_REGISTRY_URL = "http://localhost:9000";
    expect(registryBase()).toBe("http://localhost:9000");
  });

  it("keeps the production registry for a production platform base", () => {
    process.env.EXTENSION_DEV_API_URL = "https://www.extension.dev";
    expect(registryBase()).toBe("https://registry.extension.land");
  });

  it("reads the registry of the server a tool's api names, with no environment set", () => {
    expect(registryBase("http://localhost:3100")).toBe("http://localhost:3100/api/local-registry");
    expect(registryFileUrl(ref, "channels.json", "http://localhost:3100")).toBe(
      "http://localhost:3100/api/local-registry/acme/widget/_extension-dev/channels.json",
    );

    expect(registryFileUrl(ref, "channels.json")).toBe(
      "https://registry.extension.land/acme/widget/_extension-dev/channels.json",
    );
  });
});
