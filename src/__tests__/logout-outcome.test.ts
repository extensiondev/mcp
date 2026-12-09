import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  credentialsPath,
  listCredentials,
  readCredentials,
  writeCredentials,
  type StoredCredentials,
} from "../lib/credentials";
import { handler as auth } from "../tools/auth";
import { clearLocalCredentials } from "../tools/logout";

const FUTURE = Math.floor(Date.now() / 1000) + 3600;

function login(projectSlug: string): StoredCredentials {
  return {
    version: 1,
    token: `tok-${projectSlug}`,
    workspaceSlug: "acme",
    projectSlug,
    expiresAt: FUTURE,
    api: "https://www.extension.dev",
    provider: "extensiondev",
  };
}

function denied(code: string) {
  return () => {
    throw Object.assign(new Error(`${code}: operation not permitted`), { code });
  };
}

async function logout(project?: string) {
  return JSON.parse(await clearLocalCredentials(project));
}

let tmp: string;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ["XDG_CONFIG_HOME", "EXTENSION_DEV_TOKEN", "EXTENSION_DEV_PROJECT"]) {
    saved[key] = process.env[key];
  }

  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-logout-"));
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ login: "acme", live: true }), { status: 200 }));
  process.env.XDG_CONFIG_HOME = tmp;
  delete process.env.EXTENSION_DEV_TOKEN;
  delete process.env.EXTENSION_DEV_PROJECT;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("a logout says what was removed, and says so when nothing was", () => {
  it("removes the only login and says logged out", async () => {
    writeCredentials(login("solo"));
    const out = await logout("acme/solo");

    expect(out.ok).toBe(true);
    expect(out.status).toBe("logged-out");
    expect(out.value.removed).toEqual(["acme/solo"]);
    expect(fs.existsSync(credentialsPath())).toBe(false);
  });

  it("carries a revoke link for every login an unnamed logout removed", async () => {
    writeCredentials(login("one"));
    writeCredentials(login("two"));
    const out = await logout();

    expect(out.status).toBe("logged-out");
    expect(out.value.removed.sort()).toEqual(["acme/one", "acme/two"]);
    expect(Object.keys(out.value.revokeUrls).sort()).toEqual(["acme/one", "acme/two"]);
    expect(out.value.revokeUrls["acme/one"]).toMatch(/acme\/one\/project-settings\/access-tokens$/);
    expect(out.value.revokeUrls["acme/two"]).toMatch(/acme\/two/);
  });

  it("never answers a revoke link with * as the project for a member login", async () => {
    writeCredentials({ ...login("*"), kind: "member", projectSlugs: ["alpha", "beta"] });
    writeCredentials(login("solo"));
    const all = await logout();

    expect(all.value.revokeUrls["acme/*"]).toBe("https://console.extension.dev/acme/alpha/project-settings/access-tokens");
    expect(JSON.stringify(all.value.revokeUrls)).not.toContain("*/");

    writeCredentials({ ...login("*"), kind: "member", projectSlugs: ["alpha", "beta"] });
    writeCredentials(login("solo"));
    const one = await logout("acme/*");

    expect(one.value.removed).toEqual(["acme/*"]);
    expect(one.value.revokeUrl).toBe("https://console.extension.dev/acme/alpha/project-settings/access-tokens");
    expect(one.hint).toContain("ends it for all of them");
  });

  it("does not say removed when the last login's file could not be deleted", async () => {
    writeCredentials(login("solo"));
    vi.spyOn(fs, "unlinkSync").mockImplementation(denied("EPERM"));
    const out = await logout("acme/solo");

    expect(out.ok).toBe(false);
    expect(out.status).toBe("logout-failed");
    expect(out.error.message).toContain("Nothing was removed");
    expect(out.error.message).toContain("EPERM");
    expect(out.value.removed).toEqual([]);
    expect(out.value.remaining).toEqual(["acme/solo"]);
    expect(out.hint).toContain("still stored on this machine");
    expect(out.hint).toContain("revoke the token");
    expect(readCredentials()?.token).toBe("tok-solo");
  });

  it("does not say nothing-to-clear over a store it could not delete", async () => {
    writeCredentials(login("alpha"));
    writeCredentials(login("beta"));
    vi.spyOn(fs, "unlinkSync").mockImplementation(denied("EACCES"));
    const out = await logout();

    expect(out.ok).toBe(false);
    expect(out.status).toBe("logout-failed");
    expect(out.error.message).toContain("could not be deleted (EACCES)");
    expect(out.value.remaining.sort()).toEqual(["acme/alpha", "acme/beta"]);
    expect(listCredentials()).toHaveLength(2);
  });

  it("keeps nothing-to-clear for a machine with no store at all", async () => {
    const out = await logout();

    expect(out.ok).toBe(true);
    expect(out.status).toBe("nothing-to-clear");
  });

  it("does not say removed when the store could not be rewritten without one login", async () => {
    writeCredentials(login("alpha"));
    writeCredentials(login("beta"));
    vi.spyOn(fs, "renameSync").mockImplementation(denied("EROFS"));
    const out = await logout("acme/alpha");

    expect(out.ok).toBe(false);
    expect(out.status).toBe("logout-failed");
    expect(out.error.message).toContain("acme/alpha");
    expect(out.value.remaining.sort()).toEqual(["acme/alpha", "acme/beta"]);
    expect(readCredentials({ project: "acme/alpha" })?.token).toBe("tok-alpha");
  });

  it("does not say no login matches when the store cannot be read", async () => {
    writeCredentials(login("alpha"));
    fs.writeFileSync(credentialsPath(), "{ not json");
    const out = await logout("acme/alpha");

    expect(out.ok).toBe(false);
    expect(out.status).toBe("logout-failed");
    expect(out.error.message).toContain("is not valid JSON");
    expect(out.error.message).toContain("acme/alpha");
  });

  it("still removes a store it cannot read when no project is named", async () => {
    writeCredentials(login("alpha"));
    fs.writeFileSync(credentialsPath(), "{ not json");
    const out = await logout();

    expect(out.ok).toBe(true);
    expect(out.status).toBe("logged-out");
    expect(fs.existsSync(credentialsPath())).toBe(false);
  });

  it("removes one of two and leaves the other", async () => {
    writeCredentials(login("alpha"));
    writeCredentials(login("beta"));
    const out = await logout("acme/alpha");

    expect(out.status).toBe("logged-out");
    expect(out.value.remaining).toEqual(["acme/beta"]);
    expect(listCredentials().map((entry) => entry.key)).toEqual(["acme/beta"]);
    expect(out.hint).toContain("1 other login stays (acme/beta)");
    expect(out.hint).toContain(`revoke it now at ${out.value.revokeUrl}`);
    expect(out.value.revokeUrl).toBe("https://console.extension.dev/acme/alpha/project-settings/access-tokens");
  });

  it("offers no revoke link for a token the server no longer accepts, as when its workspace was deleted", async () => {
    writeCredentials(login("gone"));
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ message: "Valid access token required." }), { status: 401 }));
    const out = await logout("acme/gone");

    expect(out.status).toBe("logged-out");
    expect(out.value.revokeUrl).toBeNull();
    expect(out.value.tokenGone).toBe(true);
    expect(out.hint).toContain("nothing left to revoke");
    expect(out.hint).not.toContain("access-tokens");
  });
});

describe("1789: logout takes the workspace form login has, and touches no other workspace", () => {
  it("removes every login of one workspace in one call, lists them, keeps the rest, and asks the platform nothing", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    writeCredentials(login("alpha"));
    writeCredentials(login("beta"));
    writeCredentials({ ...login("surface-sampler"), workspaceSlug: "cezaraugusto" });

    for (const args of [{ workspace: "acme" }, { workspace: "acme", projects: "*" }]) {
      const out = JSON.parse(await auth({ action: "logout", ...args }));

      expect(out.ok).toBe(true);
      expect(listCredentials().map((entry) => entry.key)).toEqual(["cezaraugusto/surface-sampler"]);
      expect(out.value.remaining).toEqual(["cezaraugusto/surface-sampler"]);
      expect(out.hint).toContain("untouched: cezaraugusto/surface-sampler");

      if (out.status === "logged-out") {
        expect(out.value.removed).toEqual(["acme/alpha", "acme/beta"]);
        expect(out.hint).toContain("Removed every login of acme from this machine: acme/alpha, acme/beta.");
        expect(out.value.revokeUrls["acme/alpha"]).toBe("https://console.extension.dev/acme/alpha/project-settings/access-tokens");
      } else {
        expect(out.status).toBe("nothing-to-clear");
      }
    }

    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a list or a project beside the workspace, naming both exact calls, and removes nothing", async () => {
    writeCredentials(login("alpha"));

    for (const args of [{ projects: ["acme/alpha"] }, { workspace: "acme", project: "acme/alpha" }]) {
      const out = JSON.parse(await auth({ action: "logout", ...args }));

      expect(out.status).toBe("bad-request");
      expect(out.error.message).toContain('extension_auth_login {action: "logout", workspace: "');
      expect(out.error.message).toContain('extension_auth_login {action: "logout", project: "<workspace>/<project>"}');
    }

    expect(listCredentials()).toHaveLength(1);
  });
});

describe("1914: a logout takes the old names that lead to its login, and an old name logs out alone", () => {
  const alias = (projectSlug: string, to: string): StoredCredentials => ({ ...login(projectSlug), movedTo: to });

  const stored = (entries: Record<string, StoredCredentials>): void => {
    fs.mkdirSync(path.dirname(credentialsPath()), { recursive: true });
    fs.writeFileSync(credentialsPath(), JSON.stringify({ version: 2, active: "acme/widget", entries }));
  };

  const keys = (): string[] => Object.keys(JSON.parse(fs.readFileSync(credentialsPath(), "utf8")).entries).sort();

  it("removes every alias that leads to the login, through a chain, in the same write, and names at most five", async () => {
    const old = Object.fromEntries(["a1", "a2", "a3", "a4", "a5"].map((slug) => [`acme/${slug}`, alias(slug, "acme/gadget")]));
    stored({ "acme/widget": login("widget"), "acme/gadget": alias("gadget", "acme/widget"), ...old, "acme/other": login("other") });
    const out = await logout("acme/widget");

    expect(out.status).toBe("logged-out");
    expect(out.value.removed).toEqual(["acme/widget"]);
    expect(out.value.aliases).toEqual(["acme/gadget", "acme/a1", "acme/a2", "acme/a3", "acme/a4", "acme/a5"]);
    expect(out.value.remaining).toEqual(["acme/other"]);
    expect(out.hint).toContain("Removed the login for acme/widget, with 6 old names that led to it (acme/gadget, acme/a1, acme/a2, acme/a3, acme/a4 and 1 more) from this machine; 1 other login stays (acme/other).");
    expect(keys()).toEqual(["acme/other"]);
  });

  it("removes an alias named by its own old name and keeps the login it leads to, naming the call that removes that", async () => {
    stored({ "acme/widget": login("widget"), "acme/gadget": alias("gadget", "acme/widget") });
    const out = await logout("acme/gadget");

    expect(out.status).toBe("logged-out");
    expect(out.value).toMatchObject({ removed: [], remaining: ["acme/widget"], revokeUrl: null, alias: { name: "acme/gadget", to: "acme/widget", stored: true } });
    expect(out.hint).toBe('Removed acme/gadget, an old name of acme/widget; the login for acme/widget stays, and extension_auth_login {action: "logout", project: "acme/widget"} removes it.');
    expect(keys()).toEqual(["acme/widget"]);
  });

  it("removes an alias whose login is gone, never counting it among the logins that stay", async () => {
    stored({ "acme/gadget": alias("gadget", "acme/widget"), "acme/other": login("other") });
    const other = await logout("acme/other");

    expect(other.value.remaining).toEqual([]);
    expect(other.hint).not.toContain("acme/gadget");

    const out = await logout("acme/gadget");

    expect(out.status).toBe("logged-out");
    expect(out.value.alias).toEqual({ name: "acme/gadget", to: "acme/widget", stored: false });
    expect(out.hint).toBe("Removed acme/gadget, an old name of acme/widget; acme/widget is no longer stored.");
    expect(fs.existsSync(credentialsPath())).toBe(false);
  });
});
