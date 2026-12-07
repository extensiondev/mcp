import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  writeCredentials,
  type StoredCredentials,
} from "../lib/credentials";
import { withRequestCredential } from "../lib/credential-scope";
import * as auth from "../tools/auth";

const FUTURE = Math.floor(Date.now() / 1000) + 3600;

function sample(overrides: Partial<StoredCredentials> = {}): StoredCredentials {
  return {
    version: 1,
    token: "claims.sig",
    workspaceSlug: "acme",
    projectSlug: "widget",
    expiresAt: FUTURE,
    api: "https://www.extension.dev",
    ...overrides,
  };
}

describe("whoami reports the stored token identity, not the cwd", () => {
  let tmp: string;
  let prevXdg: string | undefined;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-whoami-"));
    prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = tmp;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline in tests");
      }),
    );
  });

  afterEach(() => {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;

    fs.rmSync(tmp, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it("says the identity comes from the stored token, not the directory", async () => {
    if (process.platform === "win32") return;

    writeCredentials(sample());

    const result = JSON.parse(await auth.handler({}));

    expect(result.status).toBe("logged-in");
    expect(result.hint).toContain("acme/widget");
    expect(result.hint).toContain("extension_auth");
    expect(result.hint).toMatch(/not follow|not.*current working directory/i);
    expect(result.value.expiresAt).toBe(new Date(FUTURE * 1000).toISOString());
    expect(typeof result.value.expiresInSeconds).toBe("number");
  });

  it("lists only the live logins, counts the expired ones and names no login twice (ledger 1367)", async () => {
    if (process.platform === "win32") return;

    const past = Math.floor(Date.now() / 1000) - 86_400;

    for (const slug of ["old-a", "old-b", "old-c"]) writeCredentials(sample({ projectSlug: slug, token: `${slug}.sig`, expiresAt: past }));
    writeCredentials(sample({ projectSlug: "gadget", token: "gadget.sig" }));
    writeCredentials(sample());

    const result = JSON.parse(await auth.handler({}));

    expect(result.value.logins.map((login: { project: string }) => login.project)).toEqual(["acme/gadget", "acme/widget"]);
    expect(result.value.expiredLogins).toBe(3);
    expect(result.hint).toContain("5 logins are stored on this machine: 2 live, listed under logins, and 3 expired");
    expect(result.hint).not.toMatch(/old-a|old-b|old-c|acme\/gadget/);
  });

  it("the tool description anchors identity to the stored token", () => {
    expect(auth.schema.description).toContain("a code on the linked device page");
    expect(auth.schema.description).toMatch(
      /Identity is the stored token, not the working directory/i,
    );
  });

  it("still reports logged-out plainly when nothing is stored", async () => {
    if (process.platform === "win32") return;

    const result = JSON.parse(await auth.handler({}));

    expect(result.status).toBe("logged-out");
    expect(result.hint).toContain("extension_auth");
  });

  describe("api field honesty", () => {
    let prevApiUrl: string | undefined;
    let prevEnvToken: string | undefined;

    beforeEach(() => {
      prevApiUrl = process.env.EXTENSION_DEV_API_URL;
      prevEnvToken = process.env.EXTENSION_DEV_TOKEN;
      delete process.env.EXTENSION_DEV_API_URL;
      delete process.env.EXTENSION_DEV_TOKEN;
    });

    afterEach(() => {
      if (prevApiUrl === undefined) delete process.env.EXTENSION_DEV_API_URL;
      else process.env.EXTENSION_DEV_API_URL = prevApiUrl;
      if (prevEnvToken === undefined) delete process.env.EXTENSION_DEV_TOKEN;
      else process.env.EXTENSION_DEV_TOKEN = prevEnvToken;
    });

    it("never asserts a bare `api` field; labels the recorded login base", async () => {
      if (process.platform === "win32") return;

      writeCredentials(sample());

      const result = JSON.parse(await auth.handler({}));

      expect(result.value.api).toBeUndefined();
      expect(result.value.apiRecordedAtLogin).toBe("https://www.extension.dev");
      expect(result.value.apiDefault).toBe("https://www.extension.dev");
    });

    it("does not present a localhost login as the production login, and names where it lives", async () => {
      if (process.platform === "win32") return;

      writeCredentials(sample({ api: "http://localhost:3100" }));

      const result = JSON.parse(await auth.handler({}));

      expect(result.status).toBe("logged-out");
      expect(result.value.api).toBe("https://www.extension.dev");
      expect(result.value.logins).toEqual([
        { project: "acme/widget", server: "http://localhost:3100" },
      ]);

      expect(result.hint).toContain("acme/widget on http://localhost:3100");
      expect(result.hint).toContain("pass api");
    });

    it("omits the recorded base entirely when the stored file never had one", async () => {
      if (process.platform === "win32") return;

      writeCredentials(sample({ api: "" }));

      const result = JSON.parse(await auth.handler({}));

      expect(result.value.api).toBeUndefined();
      expect(result.value.apiRecordedAtLogin).toBeUndefined();
      expect(result.value.apiDefault).toBe("https://www.extension.dev");
    });

    it("discloses that EXTENSION_DEV_TOKEN outranks the stored login", async () => {
      if (process.platform === "win32") return;

      const prevToken = process.env.EXTENSION_DEV_TOKEN;
      process.env.EXTENSION_DEV_TOKEN = "env-token";

      try {
        writeCredentials(sample());
        const result = JSON.parse(await auth.handler({}));
        expect(result.value.envTokenOverride).toBeUndefined();
        expect(
          result.warnings.some((w: string) =>
            w.includes("EXTENSION_DEV_TOKEN is set"),
          ),
        ).toBe(true);

        expect(result.hint).toContain("EXTENSION_DEV_TOKEN is set");
      } finally {
        if (prevToken === undefined) delete process.env.EXTENSION_DEV_TOKEN;
        else process.env.EXTENSION_DEV_TOKEN = prevToken;
      }
    });
  });
});

describe("7-day token TTL disclosure", () => {
  let tmp: string;
  let prevXdg: string | undefined;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-ttl-"));
    prevXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = tmp;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline in tests");
      }),
    );
  });

  afterEach(() => {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;

    fs.rmSync(tmp, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it("extension_auth states the TTL and where CI re-mints", () => {
    expect(auth.schema.description).toContain("A login lasts 7 days, or what lifetime says");
    expect(auth.schema.description).toContain("Access tokens");
  });

  it("whoami warns of the stored login's own end, never a CI re-mint, on a device login", async () => {
    if (process.platform === "win32") return;

    const expiresAt = Math.floor(Date.now() / 1000) + 86_400;
    writeCredentials({
      version: 1,
      token: "claims.sig",
      workspaceSlug: "acme",
      projectSlug: "widget",
      expiresAt,
      api: "https://www.extension.dev",
    });

    const result = JSON.parse(await auth.handler({}));
    const warnings = result.warnings.join(" ");

    expect(result.value.expiresAt).toBe(new Date(expiresAt * 1000).toISOString());
    expect(warnings).toContain("This login on this machine ends ");
    expect(warnings).toContain("extension_auth_login (action: login) signs in again");
    expect(warnings).not.toMatch(/7 days|re-mint|CI pipelines|Access tokens|access-tokens/);
  });

  it("1656: explains renews: false in plain words and names the one workspace sign-in a project login lacks", async () => {
    if (process.platform === "win32") return;

    writeCredentials(sample());
    const result = JSON.parse(await auth.handler({}));

    expect(result.value.renews).toBe(false);
    expect(result.hint).toContain("renews: false means a login on this machine is not renewed on its own: when it ends, the next token-scoped call asks for a new approval.");
    expect(result.hint).toContain('A project login reads only its own project; extension_auth_login (action: login, workspace: "acme", projects: "*") signs in to every project of acme in one approval, for 7 days.');
  });

  it("the promote tool states no fixed login lifetime, since the login it runs under can end within a day", async () => {
    const promote = await import("../tools/release-promote");
    expect(promote.schema.description).not.toMatch(/\d+ days?|Tokens live/);
  });

  it("names the forward credential, not an OAuth token, when the hosted lane answers a forwarded status", async () => {
    const credential = { token: "forward-1", api: "https://www.extension.dev", projects: [{ workspace: "acme", project: "widget" }], expiresAt: FUTURE };
    const forwarded = await withRequestCredential({ ...credential, kind: "forward" }, () => auth.handler({}));
    const connected = await withRequestCredential(credential, () => auth.handler({}));

    expect(forwarded).toContain("through a short-lived forward credential the local server exchanged from this machine's device login");
    expect(forwarded).not.toContain("OAuth");
    expect(connected).toContain("through this connection's OAuth token");
  });
});
