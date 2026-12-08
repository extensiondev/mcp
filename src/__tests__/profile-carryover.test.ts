import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  PERSISTED_PROFILE_DIR_NAME,
  browserProfileRootDir,
} from "../lib/session-paths";
import { frameWithoutUnlistedTools } from "../lib/listed-tools";
import { profileCarryoverBeforeLaunch, reusedProfileNote } from "../lib/profile-carryover";
import { DEFAULT_SERVER_OPTIONS, setServerOptions } from "../lib/tool-policy";

const carriesOver = (...args: Parameters<typeof profileCarryoverBeforeLaunch>) =>
  profileCarryoverBeforeLaunch(...args).reused;

const tmpDirs: string[] = [];

function tmpProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-profile-carry-"));
  tmpDirs.push(dir);

  return dir;
}

function seedPersistedProfile(projectPath: string, browser: string): string {
  const dir = path.join(
    browserProfileRootDir(projectPath, browser),
    PERSISTED_PROFILE_DIR_NAME,
  );
  fs.mkdirSync(path.join(dir, "Default"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Default", "Preferences"), "{}");

  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("profileCarryoverBeforeLaunch", () => {
  it("says no for the throwaway managed profile of a first run", () => {
    expect(carriesOver(tmpProject(), "chrome")).toBe(false);
  });

  it("says yes once the persisted managed profile holds a previous run", () => {
    const project = tmpProject();
    seedPersistedProfile(project, "chrome");
    expect(carriesOver(project, "chrome")).toBe(true);
  });

  it("keeps the answer per browser", () => {
    const project = tmpProject();
    seedPersistedProfile(project, "chrome");
    expect(carriesOver(project, "edge")).toBe(false);
  });

  it("says yes for the real user profile, which is never this run's own", () => {
    expect(carriesOver(tmpProject(), "chrome", "false")).toBe(true);
  });

  it("says yes for an explicit profile path that already has state", () => {
    const project = tmpProject();
    const named = path.join(project, "my-profile");
    fs.mkdirSync(named, { recursive: true });
    fs.writeFileSync(path.join(named, "Preferences"), "{}");
    expect(carriesOver(project, "chrome", named)).toBe(true);
  });

  it("says no for an explicit profile path that does not exist yet", () => {
    const project = tmpProject();
    expect(
      carriesOver(project, "chrome", path.join(project, "unborn")),
    ).toBe(false);
  });

  it("ignores an empty profile argument", () => {
    expect(carriesOver(tmpProject(), "chrome", "   ")).toBe(false);
  });
});

describe("reusedProfileNote", () => {
  const dispatched = (note: string): string =>
    JSON.parse(frameWithoutUnlistedTools({ content: [{ type: "text", text: JSON.stringify({ ok: true, warnings: [note] }) }] }, "extension_dev", DEFAULT_SERVER_OPTIONS).content[0]!.text).warnings[0];

  afterEach(() => setServerOptions(DEFAULT_SERVER_OPTIONS));

  it("names the storage read that works on this session: the eval with allowEval on, else the exact flag that lists the extras tool, else the tool", () => {
    const withEval = dispatched(reusedProfileNote("/p", { allowEval: true }));

    expect(withEval).toContain('extension_eval {context: "background", expression: "chrome.storage.local.get(null)"} reads it on this session, which has allowEval on.');
    expect(withEval).not.toContain("--features");
    expect(withEval).not.toContain("storage read tool");

    const withoutEval = dispatched(reusedProfileNote("/p"));

    expect(withoutEval).toContain("extension_storage_read reads it without eval, and it is in the extras feature group this server was started without: start it with --features=local,platform,extras (or EXTENSION_DEV_FEATURES) to list it.");
    expect(withoutEval).not.toContain("storage read tool");

    setServerOptions({ features: ["local", "extras"], noShip: false });
    expect(reusedProfileNote("/p", { allowEval: true })).toContain("so read storage before acting on a toggle, a setting or a first-run assumption (clicking a toggle that is already on turns it off). extension_storage_read reads it.");
  });
});
