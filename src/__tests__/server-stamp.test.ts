import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { envelope } from "../lib/envelope";
import { createServerStamp, rebuiltWarning } from "../lib/server-stamp";

import { version } from "../../package.json";

function entryFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-server-stamp-"));
  const file = path.join(dir, "module.js");
  fs.writeFileSync(file, "export const v = 1;\n");
  fs.utimesSync(file, new Date("2026-10-20T10:00:00Z"), new Date("2026-10-20T10:00:00Z"));

  return file;
}

describe("every platform answer says which server answered", () => {
  it("stamps the package version and the build time of the file the process loaded", () => {
    const file = entryFile();
    const uptime = vi.spyOn(process, "uptime").mockReturnValue(3600);
    const stamp = createServerStamp(file);
    uptime.mockRestore();

    expect(stamp.entry).toBe(file);
    expect(Math.abs(Date.now() - Date.parse(stamp.stamp().startedAt) - 3_600_000)).toBeLessThan(1000);
    expect(stamp.stamp()).toEqual({ version, commit: null, startedAt: expect.any(String), pid: process.pid, builtAt: "2026-10-20T10:00:00.000Z" });
    expect(stamp.rebuiltSince()).toBeNull();

    const out = JSON.parse(stamp.apply(envelope({ ok: true, command: "extension_submit", status: "submitted", value: { action: "submit" }, hint: "Made: no new links." })));

    expect(out.value).toEqual({ action: "submit", server: { version, commit: null, startedAt: expect.any(String), pid: process.pid, builtAt: "2026-10-20T10:00:00.000Z" } });
    expect(out.hint).toBe("Made: no new links.");
    expect(out.warnings).toEqual([]);
  });

  it("says which server answered on every answer, built once and reused", () => {
    const stamp = createServerStamp(entryFile());
    const answer = (command: string) => envelope({ ok: true, command, status: "done", value: { n: 1 } });
    const stamped = { version, commit: null, startedAt: expect.any(String), pid: process.pid, builtAt: "2026-10-20T10:00:00.000Z" };
    const first = JSON.parse(stamp.apply(answer("extension_builds"))).value.server;

    expect(first).toEqual(stamped);
    expect(JSON.parse(stamp.apply(answer("extension_open"))).value).toEqual({ n: 1, server: first });
    expect(JSON.parse(stamp.brand(answer("extension_logs_read"))).value).toEqual({ n: 1, server: first });
    expect(JSON.parse(stamp.brand(answer("extension_screenshot"))).value).toEqual({ n: 1, server: first });
    expect(JSON.parse(stamp.brand(answer("extension_doctor"))).value).toEqual({ n: 1, server: first });

    const refusal = JSON.parse(stamp.brand(envelope({ ok: false, command: "extension_assert", status: "bad-request", error: { code: "E_BAD_REQUEST", message: "no" } })));

    expect(refusal.value).toEqual({ server: first });
  });

  it("953: says which server answered on every refusal, after the first answer too", () => {
    const stamp = createServerStamp(entryFile());
    const refusal = envelope({ ok: false, command: "extension_project_create", status: "bad-request", error: { code: "E_BAD_REQUEST", message: "no" } });

    expect(JSON.parse(stamp.apply(envelope({ ok: true, command: "extension_auth", status: "logged-in", value: {} }))).value.server).toBeDefined();
    expect(JSON.parse(stamp.brand(refusal)).value.server).toMatchObject({ version, pid: process.pid });
    expect(JSON.parse(stamp.apply(refusal)).value.server).toMatchObject({ version, pid: process.pid });
  });

  it("answers the compile time as builtAt when a deployment rewrote the file's mtime to an older fixed instant", () => {
    const file = entryFile();
    fs.utimesSync(file, new Date(1540000000000), new Date(1540000000000));

    const previous = process.env.EXTENSION_MCP_COMPILED_AT;

    try {
      process.env.EXTENSION_MCP_COMPILED_AT = "2026-12-03T18:00:00.000Z";
      const deployed = createServerStamp(file);

      expect(deployed.stamp().builtAt).toBe("2026-12-03T18:00:00.000Z");
      expect(deployed.rebuiltSince()).toBeNull();

      process.env.EXTENSION_MCP_COMPILED_AT = "2026-10-20T09:59:00.000Z";

      expect(createServerStamp(entryFile()).stamp().builtAt).toBe("2026-10-20T10:00:00.000Z");
    } finally {
      if (previous === undefined) delete process.env.EXTENSION_MCP_COMPILED_AT;
      else process.env.EXTENSION_MCP_COMPILED_AT = previous;
    }
  });

  it("warns to reconnect once when the file on disk is newer than the one running", () => {
    const file = entryFile();
    const stamp = createServerStamp(file);

    fs.utimesSync(file, new Date("2026-10-20T11:30:00Z"), new Date("2026-10-20T11:30:00Z"));

    expect(stamp.rebuiltSince()).toBe("2026-10-20T11:30:00.000Z");

    const out = JSON.parse(stamp.apply(envelope({ ok: false, command: "extension_publish", status: "publish-refused", error: { code: "E_PLATFORM", message: "no" }, warnings: ["kept"] })));

    expect(out.warnings).toEqual(["kept", rebuiltWarning("2026-10-20T11:30:00.000Z")]);
    expect(out.value.server.builtAt).toBe("2026-10-20T10:00:00.000Z");
  });

  it("names the build of a server compiled past the last release", () => {
    const previous = process.env.EXTENSION_MCP_BUILD_ID;
    process.env.EXTENSION_MCP_BUILD_ID = "48f1eba";

    try {
      const stamp = createServerStamp(entryFile()).stamp();

      expect(stamp.version).toBe(`${version}+48f1eba`);
      expect(stamp.commit).toBe("48f1eba");
    } finally {
      if (previous === undefined) delete process.env.EXTENSION_MCP_BUILD_ID;
      else process.env.EXTENSION_MCP_BUILD_ID = previous;
    }
  });

  it("brands the first envelope that carries no server, a refusal with a null value included, keeps a list or scalar under result (1572), and leaves a stamp another build wrote alone", () => {
    const stamp = createServerStamp(entryFile());
    const refusal = JSON.parse(stamp.brand(envelope({ ok: false, command: "extension_assert", status: "bad-request", error: { code: "E_BAD_REQUEST", message: "no" } })));

    expect(refusal.value).toEqual({ server: { version, commit: null, startedAt: expect.any(String), pid: process.pid, builtAt: "2026-10-20T10:00:00.000Z" } });
    expect(refusal.error.code).toBe("E_BAD_REQUEST");
    expect(refusal.warnings).toEqual([]);

    const read = JSON.parse(createServerStamp(entryFile()).brand(envelope({ ok: true, command: "extension_logs_read", status: "read", value: { lines: [] }, hint: "Read." })));

    expect(read.value).toEqual({ lines: [], server: expect.objectContaining({ builtAt: "2026-10-20T10:00:00.000Z" }) });
    expect(read.hint).toBe("Read.");

    const foreign = envelope({ ok: true, command: "extension_builds", status: "listed", value: { server: { version: "99.0.0", builtAt: "2026-10-21T00:00:00.000Z" } } });

    expect(stamp.brand(foreign)).toBe(foreign);
    expect(JSON.parse(stamp.brand(envelope({ ok: true, command: "extension_eval", status: "evaluated", value: 250 }))).value).toEqual({ result: 250, server: expect.objectContaining({ version }) });
    expect(JSON.parse(stamp.brand(envelope({ ok: true, command: "x", status: "y", value: [1] }))).value).toEqual({ result: [1], server: expect.objectContaining({ version }) });
    expect(JSON.parse(stamp.apply(envelope({ ok: true, command: "x", status: "y", value: ["kept"] }))).value).toEqual({ result: ["kept"], server: expect.objectContaining({ version }) });
    expect(stamp.brand("plain text")).toBe("plain text");
  });

  it("leaves a non-envelope answer and an unreadable entry alone", () => {
    const stamp = createServerStamp("/nowhere/module.js");

    expect(stamp.stamp()).toEqual({ version, commit: null, startedAt: expect.any(String), pid: process.pid, builtAt: null });
    expect(stamp.rebuiltSince()).toBeNull();
    expect(stamp.apply("plain text")).toBe("plain text");
  });
});
