// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Client, InMemoryTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { createServer } from "../index";
import { NO_SKILL_ENV, SKILLS_EXTENSION } from "../lib/skills";

const root = path.resolve(import.meta.dirname, "..", "..");
const vendor = path.join(root, "bundled", "skills");
const NAME = "browser-extension";
const SKILL_URI = `skill://${NAME}/SKILL.md`;
const ERAS = [
  { era: "legacy", revision: "2025-11-25", unknownMethod: -32601 },
  { era: "modern", revision: "2026-07-28", unknownMethod: "CLIENT_HTTP_NOT_IMPLEMENTED" },
] as const;

const filesUnder = (dir: string, base = ""): string[] =>
  fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(dir, path.posix.join(base, entry.name)) : [path.posix.join(base, entry.name)]));

const vendored = (rel: string) => fs.readFileSync(path.join(vendor, NAME, rel));

const made: string[] = [];

function temporary(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));

  made.push(dir);

  return dir;
}

async function connected(era: (typeof ERAS)[number]["era"], server: typeof createServer = createServer): Promise<Client> {
  if (era === "legacy") {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "skill-probe", version: "0.0.0" });

    await server().connect(serverTransport);
    await client.connect(clientTransport);

    return client;
  }

  const handler = createMcpHandler(() => server());
  const client = new Client({ name: "skill-probe", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });

  await client.connect(new StreamableHTTPClientTransport(new URL("http://skills.test/mcp"), { fetch: (url, init) => handler.fetch(new Request(url, init)) }));

  return client;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the server serves the browser-extension skill it carries through the MCP Skills extension", () => {
  it.each(ERAS)("lists the skill to a $revision client with the digest and size of each vendored file, and every read verifies against them", async ({ era, revision }) => {
    vi.stubEnv(NO_SKILL_ENV, "");

    const client = await connected(era);
    const skills = new SkillsClient(client);
    const files = filesUnder(path.join(vendor, NAME)).sort();
    const expected = files.map((rel) => ({ uri: `skill://${NAME}/${rel}`, digest: `sha256:${createHash("sha256").update(vendored(rel)).digest("hex")}`, size: vendored(rel).length }));
    const description = /^description: (.+)$/m.exec(vendored("SKILL.md").toString("utf8"))![1];

    expect(client.getNegotiatedProtocolVersion()).toBe(revision);
    expect(client.getServerCapabilities()).toMatchObject({ resources: {}, extensions: { [SKILLS_EXTENSION]: {} } });

    const listing = await skills.list();
    const [skill] = listing.skills;

    expect(listing.skills).toHaveLength(1);
    expect([listing.ttlMs, listing.cacheScope]).toEqual(era === "modern" ? [0, "private"] : [undefined, undefined]);
    expect(skill.uri).toBe(SKILL_URI);
    expect(skill.frontmatter).toMatchObject({ name: NAME, description, license: "Apache-2.0" });
    expect([...(skill.resources as typeof expected)].sort((a, b) => (a.uri < b.uri ? -1 : 1))).toEqual(expected);
    expect(files).toContain("references/debugging.md");

    for (const { uri } of expected) {
      const file = await skills.read(skill, uri);

      expect([file.verified, Buffer.from(file.bytes).equals(vendored(uri.slice(`skill://${NAME}/`.length)))], uri).toEqual([true, true]);
    }

    expect((await skills.get(SKILL_URI)).skill).toEqual(skill);
    await expect(skills.get("skill://nothing/SKILL.md")).rejects.toMatchObject({ code: -32602 });

    const { resources } = await client.listResources();

    expect(resources.filter((resource) => resource.uri.startsWith("skill://"))).toEqual([{ uri: SKILL_URI, name: NAME, description, mimeType: "text/markdown", size: vendored("SKILL.md").length }]);
    expect((await client.readResource({ uri: SKILL_URI })).contents).toEqual([{ uri: SKILL_URI, mimeType: "text/markdown", text: vendored("SKILL.md").toString("utf8") }]);
    await expect(client.readResource({ uri: `skill://${NAME}/references/nothing.md` })).rejects.toThrow(new RegExp(`No resource has the URI .* Call resources/list for the URIs: .*${SKILL_URI}\\.`));
  });

  it.each(ERAS)(`declares no skills capability and serves no skill resource to a $revision client when ${NO_SKILL_ENV} is 1`, async ({ era, unknownMethod }) => {
    vi.stubEnv(NO_SKILL_ENV, "1");

    const client = await connected(era);
    const anything = { "~standard": { version: 1 as const, vendor: "test", validate: (value: unknown) => ({ value }) } };

    expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: true }, prompts: {}, resources: {} });
    expect(new SkillsClient(client).supported).toBe(false);
    expect((await client.listResources()).resources.map((resource) => resource.uri.split("://")[0])).toEqual(Array(4).fill("extension-dev"));
    await expect(client.readResource({ uri: SKILL_URI })).rejects.toThrow(/No resource has the URI skill:\/\/browser-extension\/SKILL\.md\. Call resources\/list for the URIs: [^ ]+, [^ ]+, [^ ]+, extension-dev:\/\/changelog\/current\.$/);
    await expect(client.request({ method: "skills/list", params: {} }, anything)).rejects.toMatchObject({ code: unknownMethod });
    await expect(client.request({ method: "skills/get", params: { uri: SKILL_URI } }, anything)).rejects.toMatchObject({ code: unknownMethod });
  });
});

describe("a carried skill that cannot be read fails alone", () => {
  it.each(ERAS)("keeps the four documents listed and readable for a $revision client, says why on a skill read and once on stderr, and serves the skill once its files are back", async ({ era }) => {
    vi.stubEnv(NO_SKILL_ENV, "");
    vi.resetModules();

    const fresh = await import("../index");
    const read = fs.readFileSync;
    const lost = vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (String(file).startsWith(path.join(vendor, NAME, "references"))) throw new Error(`ENOENT: no such file or directory, open '${String(file)}'`);

      return (read as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const client = await connected(era, fresh.createServer);
    const said = /could not be read, so no skill is served: ENOENT: no such file or directory.* Install the package again/;

    expect((await client.listResources()).resources.map((resource) => resource.uri.split("://")[0])).toEqual(Array(4).fill("extension-dev"));
    expect(((await client.readResource({ uri: "extension-dev://reference/store-md" })).contents[0] as { text: string }).text).toContain("STORE.md");
    await expect(client.readResource({ uri: SKILL_URI })).rejects.toThrow(said);
    await expect(new SkillsClient(client).list()).rejects.toThrow(said);
    expect(stderr.mock.calls.filter(([line]) => String(line).startsWith("[extension-mcp] The skill this package carries"))).toHaveLength(1);

    lost.mockRestore();

    expect((await client.listResources()).resources.map((resource) => resource.uri)).toContain(SKILL_URI);
    expect((await new SkillsClient(client).list()).skills.map((skill) => skill.uri)).toEqual([SKILL_URI]);
  });
});

describe("the vendored skill is the skill repository's files at the commit the pin records", () => {
  const script = path.join(root, "scripts", "sync-skill-vendor.mjs");
  const check = (dir: string) => spawnSync(process.execPath, [script, "--check", "--vendor", dir, "--source", temporary("no-skill-checkout-")], { encoding: "utf8" });

  const copy = (change: (dir: string, repin: (rel: string) => void) => void): string => {
    const dir = temporary("skill-vendor-");

    fs.cpSync(vendor, dir, { recursive: true });
    change(path.join(dir, NAME), (rel) => {
      const pin = JSON.parse(fs.readFileSync(path.join(dir, "skill-pin.json"), "utf8"));
      const bytes = fs.readFileSync(path.join(dir, NAME, rel));

      pin.skills[NAME].files[rel] = { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
      fs.writeFileSync(path.join(dir, "skill-pin.json"), JSON.stringify(pin));
    });

    return dir;
  };

  it("passes the check for the copy the package carries, which holds SKILL.md and every file it links", () => {
    const links = [...vendored("SKILL.md").toString("utf8").matchAll(/\]\((references\/[^)#]+)/g)].map((match) => match[1]);

    expect(check(vendor)).toMatchObject({ status: 0, stderr: "" });
    expect(links.length).toBeGreaterThan(5);
    expect(filesUnder(path.join(vendor, NAME)).sort()).toEqual(["SKILL.md", ...new Set(links)].sort());
  });

  it.each([
    {
      title: "a file edited by hand",
      change: (dir: string) => fs.appendFileSync(path.join(dir, "references/debugging.md"), "\nedited\n"),
      says: /browser-extension\/references\/debugging\.md differs from commit [0-9a-f]{7} of github\.com\/extensiondev\/skill; run node scripts\/sync-skill-vendor\.mjs --source <skill checkout> --commit [0-9a-f]{7} to copy it again/,
    },
    {
      title: "a file the commit does not carry",
      change: (dir: string) => fs.writeFileSync(path.join(dir, "references/extra.md"), "extra\n"),
      says: /references\/extra\.md is not a file of the skill at commit [0-9a-f]{7}/,
    },
    {
      title: "a file over 100,000 bytes",
      change: (dir: string, repin: (rel: string) => void) => {
        fs.writeFileSync(path.join(dir, "references/templates.md"), "a".repeat(100_001));
        repin("references/templates.md");
      },
      says: /references\/templates\.md is 100001 bytes, over the 100000 bytes Claude Code loads per file of a served skill/,
    },
    {
      title: "a skill over 400,000 bytes",
      change: (dir: string, repin: (rel: string) => void) => {
        for (const rel of ["references/templates.md", "references/migrating.md", "references/surface-popup.md"]) {
          fs.writeFileSync(path.join(dir, rel), "a".repeat(90_000));
          repin(rel);
        }
      },
      says: /browser-extension is \d{6} bytes, over the 400000 bytes Claude Code loads per served skill/,
    },
    {
      title: "frontmatter the server would refuse to serve",
      change: (dir: string, repin: (rel: string) => void) => {
        fs.writeFileSync(path.join(dir, "SKILL.md"), fs.readFileSync(path.join(dir, "SKILL.md"), "utf8").replace(/^description: .+$/m, "summary: none"));
        repin("SKILL.md");
      },
      says: /browser-extension\/SKILL\.md is a skill the server would refuse to serve \(browser-extension: SKILL\.md frontmatter must contain string "name" and "description"\); fix its frontmatter in the skill repository/,
    },
  ])("fails the check with one sentence that names what to do for $title", ({ change, says }) => {
    const { status, stderr } = check(copy(change));

    expect(status).toBe(1);
    expect(stderr).toMatch(says);
    expect(stderr.trim().split("\n")).toHaveLength(1);
  });
});
