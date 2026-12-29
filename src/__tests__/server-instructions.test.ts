import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { Client as SdkClient, InMemoryTransport } from "@modelcontextprotocol/client";
import { Server } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";

import { createServer, SERVER_INSTRUCTIONS, serverInstructions, tools } from "../index";
import { namedTools, offeredPrompts, renderPrompt } from "../lib/prompts";
import { installHostedResourceHandlers } from "../lib/resources";
import { DEFAULT_SERVER_OPTIONS, isToolListed, type ServerOptions } from "../lib/tool-policy";
import { ERAS, connectEra, type Era, type EraConnection } from "./fixtures/era-client";

import pkg from "../../package.json";

type Client = EraConnection["client"];

const PLATFORM_ON = { features: ["local", "platform"] as Array<"local" | "platform">, noShip: false };
const LOCAL_START: ServerOptions = { features: ["local"], noShip: false };
const LOCAL_TEXT = serverInstructions(LOCAL_START);

const connected = async (era: Era, options: ServerOptions = DEFAULT_SERVER_OPTIONS): Promise<EraConnection> => connectEra(era, { server: () => createServer(options) });

describe.each(ERAS)("a $era client is handed the instructions, the one field a search-first client shows the model before any tool is searched, in the answer to $opens", ({ era, revision, opens, cacheFields, resultType }) => {
  it("opens at its revision and reads the server's instructions, capabilities and identity from the opening answer", async () => {
    const { client, answered } = await connected(era);
    const opening = answered(opens)!;
    const identity = { name: "extension-dev", title: "extension.dev", version: pkg.version };

    expect([client.getProtocolEra(), client.getNegotiatedProtocolVersion()]).toEqual([era, revision]);
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    expect(client.getServerVersion()).toMatchObject(identity);
    expect(opening).toMatchObject({ instructions: SERVER_INSTRUCTIONS, capabilities: { tools: { listChanged: true }, prompts: {}, resources: {} } });

    expect(opening).toMatchObject(
      opens === "initialize"
        ? { protocolVersion: revision, serverInfo: identity }
        : { supportedVersions: [revision], resultType, ttlMs: expect.any(Number), cacheScope: expect.stringMatching(/^(private|public)$/), _meta: { "io.modelcontextprotocol/serverInfo": identity } },
    );

    expect("ttlMs" in opening || "cacheScope" in opening || "resultType" in opening).toBe(cacheFields);
  });

  it("serves the tool list from the same server object the stdio path connects", async () => {
    const { client } = await connected(era);

    const listed = await client.listTools();

    expect(listed.tools.map((t) => t.name).sort()).toEqual(
      tools
        .map((t) => t.schema.name)
        .filter((name) => isToolListed(name, DEFAULT_SERVER_OPTIONS))
        .sort(),
    );
  });

  it("hands each client the instructions for the options it started with", async () => {
    const { client } = await connected(era, LOCAL_START);

    expect(client.getInstructions()).toBe(LOCAL_TEXT);
    expect(client.getInstructions()).not.toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS).toBe(serverInstructions(PLATFORM_ON));
  });
});

describe("a 2025-era initialize negotiates the revision it did before the server answered two eras", () => {
  it.each(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"])("answers a client that offers %s with that revision", async (offered) => {
    const { client, answered } = await connectEra("legacy", { client: { supportedProtocolVersions: [offered] } });

    expect(client.getNegotiatedProtocolVersion()).toBe(offered);
    expect(answered("initialize")).toMatchObject({ protocolVersion: offered, instructions: SERVER_INSTRUCTIONS });
  });
});

describe("the instructions say what the tools do", () => {
  it("names the moments and the tools that replace hand-rolled session plumbing", () => {
    expect(LOCAL_TEXT).toMatch(/These tools cover creating/);

    for (const name of [
      "extension_create",
      "extension_manifest_validate",
      "extension_dev",
      "extension_logs_read",
      "extension_open",
      "extension_inspect",
      "extension_eval",
      "extension_build",
    ]) {
      expect(LOCAL_TEXT).toContain(name);
    }

    expect(LOCAL_TEXT).toMatch(/ps, curl/);
    expect(LOCAL_TEXT).toMatch(/CDP or Playwright/);
  });

  it("915: names creating and scaffolding first among the jobs these tools cover, at no cost to either budget", () => {
    const sentence = LOCAL_TEXT.split("\n").find((line) => line.includes("These tools cover creating")) ?? "";

    expect(sentence).toMatch(/^These tools cover creating, scaffolding, editing, checking, running, watching, inspecting, driving, testing, debugging and building a browser extension, however small: extension_create /);
    expect(tools.map((tool) => tool.schema.name)).toEqual(expect.arrayContaining(["extension_create", "extension_templates_read"]));
    expect(isToolListed("extension_create", DEFAULT_SERVER_OPTIONS) && isToolListed("extension_templates_read", DEFAULT_SERVER_OPTIONS)).toBe(true);
    expect(sentence.length).toBeLessThanOrEqual(770);
    expect(LOCAL_TEXT.length).toBeLessThanOrEqual(3_150);
    expect(serverInstructions({ features: ["local", "platform"], noShip: false }).length).toBeLessThan(3 * 4_096);
  });

  it("917 and 1109: says what the create, check and build tools do and answer, as facts and not as orders", () => {
    const sentence = LOCAL_TEXT.split("\n").find((line) => line.includes("These tools cover creating")) ?? "";

    expect(sentence).toContain("extension_create starts a new extension from a template, plain JavaScript too;");
    expect(sentence).toContain("extension_manifest_validate checks a manifest for each browser and the permissions the code calls;");
    expect(sentence).toContain("extension_build builds and answers the store review risks;");
    expect(sentence.indexOf("extension_create")).toBeLessThan(sentence.indexOf("extension_dev runs the dev session"));
  });

  it("917 and 1902: loads a listed skill first and names the skill resource for a client that lists none, inside the same budgets", async () => {
    for (const text of [LOCAL_TEXT, serverInstructions({ features: ["local", "platform"], noShip: false })]) {
      expect(text.split("\n")[0]).toMatch(/ When a browser-extension skill is listed, load it first; when none is, read the resource skill:\/\/browser-extension\/SKILL\.md before the first extension task: it holds the rules these tools assume\.$/);
      expect(text).not.toMatch(/install (the|a) (browser-extension )?skill/i);
    }

    const { client } = await connected(ERAS[0].era);
    const skill = (await client.listResources()).resources.find((resource) => resource.uri.startsWith("skill://"));

    expect(skill?.uri).toBe("skill://browser-extension/SKILL.md");
    expect(((await client.readResource({ uri: skill!.uri })).contents[0] as { text: string }).text).toMatch(/^---\nname: browser-extension\n/);
    expect(LOCAL_TEXT.length).toBeLessThanOrEqual(3_150);
  });

  it("946: routes a package or zip ask to the validator and extension_build with zip: true while the platform tools are off, inside the same budgets", () => {
    const lines = LOCAL_TEXT.split("\n");
    const platform = serverInstructions({ features: ["local", "platform"], noShip: false });

    expect(lines[2]).toBe(
      "To package or zip an extension for a store: extension_manifest_validate, then extension_build with zip: true, which zips the built output rather than the source folder.",
    );

    expect(lines[1]).toContain("These tools cover creating");
    expect(LOCAL_TEXT.length).toBeLessThanOrEqual(3_150);
    expect(LOCAL_TEXT).not.toContain("Every platform act");
    expect(platform).not.toContain("To package or zip");

    const share = lines.find((line) => line.startsWith("When the ask is to share")) ?? "";

    expect(share).toMatch(/the extension\.dev tools for it .* exist, but this server was started without them.*; a zip the person asks for is built as said above\.$/);
    expect(lines.indexOf(share)).toBeGreaterThan(2);
    expect(platform).not.toContain("a zip the person asks for");
    expect(platform).toContain("extension_build output stays on the person's machine: its dist folder and zip are not a share, a send, a test with someone or a submission;");
    expect(platform.split("\n").slice(-2)[0]).toMatch(/^Every platform act \(a real submit, /);
  });

  it("says a change is done only once it was seen working in a real browser through extension_dev, never on a mock or a build alone, with the platform tools on or off", () => {
    for (const text of [LOCAL_TEXT, serverInstructions({ features: ["local", "platform"], noShip: false })]) {
      expect(text.split("\n")).toContain("extension_dev shows a change working in a real browser; a mocked chrome object or a build alone does not show that it works.");
    }

    expect(LOCAL_TEXT.length).toBeLessThanOrEqual(3_150);
  });

  it("513: the retry doctrine names error.retry and its three values once", () => {
    const text = serverInstructions({ features: ["local", "platform"], noShip: false });
    const doctrine = text.split("\n").find((line) => line.startsWith("Try again is idempotent")) ?? "";

    expect(doctrine).toMatch(/error\.retry: safe \(/);
    expect(doctrine).toContain("after-read (");
    expect(doctrine).toContain("or no (");
    expect(text.match(/error\.retry/g)).toHaveLength(1);
  });

  it("only names tools the server really registers", () => {
    const registered = new Set(tools.map((t) => t.schema.name));
    const named = LOCAL_TEXT.match(/\bextension_[a-z_]+/g) ?? [];
    expect(named.length).toBeGreaterThan(5);

    for (const name of named) {
      expect(registered.has(name), `${name} is not a registered tool`).toBe(true);
    }
  });

});

const INTENT_WORDS = ["share", "publish", "deploy", "distribute", "release", "ship", "testers", "link", "store"];

describe("every share, publish or store intent names extension.dev as a fact, not an order", () => {
  it.each(INTENT_WORDS)("with the platform tools on, routes %s to extension_publish first", (word) => {
    const text = serverInstructions(PLATFORM_ON);
    const sentence = text.split("\n").find((line) => line.includes("extension.dev covers each step")) ?? "";

    expect(sentence).toMatch(new RegExp(`\\b${word}\\b`));
    expect(sentence.indexOf("extension_publish")).toBeGreaterThan(-1);
    expect(sentence.indexOf("extension_publish")).toBeLessThan(sentence.indexOf("extension_preview_web"));
    expect(sentence.indexOf("extension_publish")).toBeLessThan(sentence.indexOf("extension_shares"));
  });

  it.each(INTENT_WORDS)("local only, routes %s to the extension.dev tools and says how to list them", (word) => {
    const text = serverInstructions(LOCAL_START);
    const sentence = text.split("\n").find((line) => line.includes("--features=local,platform")) ?? "";

    expect(sentence).toMatch(new RegExp(`\\b${word}\\b`));
    expect(sentence).toMatch(/the extension\.dev tools for it .* exist, but this server was started without them/);
    expect(text).not.toContain("extension_publish");
  });

  it("1733: a start that names local alone says the platform tools exist but are off, that no tool search lists them, and the one change the person makes", () => {
    const sentence = serverInstructions(LOCAL_START).split("\n").find((line) => line.startsWith("When the ask is to share")) ?? "";

    expect(sentence).toContain("exist, but this server was started without them, so no tool search lists them");
    expect(sentence).toContain("ask the person to add --features=local,platform to this server's args in their MCP config (or EXTENSION_DEV_FEATURES=local,platform to its env) and reconnect it (/mcp in Claude Code)");
    expect(sentence).not.toMatch(/starting this server with --features/);
    expect(serverInstructions({ features: ["local", "platform"], noShip: false })).not.toContain("was started without them");
    expect(SERVER_INSTRUCTIONS).not.toContain("was started without them");
  });

  it("1903: a --no-ship start names the flag for a share ask, never a missing feature group, and stays inside the local budget", () => {
    const text = serverInstructions({ features: ["local", "platform"], noShip: true });
    const sentence = text.split("\n").find((line) => line.startsWith("When the ask is to share")) ?? "";

    expect(sentence).toContain("this server runs with --no-ship, which refuses those acts whatever the login");
    expect(sentence).toContain("remove --no-ship (or EXTENSION_DEV_NO_SHIP) from this server's args in their MCP config and reconnect it (/mcp in Claude Code)");
    expect(text).not.toContain("--features=local,platform");
    expect(text.length).toBeLessThanOrEqual(LOCAL_TEXT.length);
  });

  it.each([
    ["platform on", serverInstructions(PLATFORM_ON)],
    ["local only", serverInstructions(LOCAL_START)],
  ])("%s, names no do-it-yourself route and no other host", (_label, text) => {
    expect(text).not.toMatch(/GitHub Release/);
    expect(text).not.toMatch(/Load unpacked/);
    expect(text).not.toMatch(/email/i);
  });

  it("with the platform tools on, calls a preview limit a limit of the preview and says the hold plainly", () => {
    const text = serverInstructions(PLATFORM_ON);

    expect(text).toMatch(/limit of the preview only/);
    expect(text).toMatch(/status platform-held means extension\.dev is not open to that caller yet/);
    expect(text).toMatch(/no other host is part of these tools/);
    const submissions = /submissions default to the least public outcome[^.]*\./i.exec(text)?.[0] ?? "";

    expect(submissions).toMatch(/unless the project's store settings say otherwise/);
    expect(submissions).not.toMatch(/testers/i);
    expect(text).not.toMatch(/unlisted is the default|defaults? to unlisted/i);
  });

});

describe("924: theme work is routed to extension_theme_verify where it is listed", () => {
  it("names the theme check in the head of the instructions with extras on, and not at all without it", () => {
    const withExtras = serverInstructions({ features: ["local", "platform", "extras"], noShip: false });

    expect(withExtras.slice(0, 1500)).toContain("a theme manifest then goes to extension_theme_verify, which reads the colors Chromium paints");
    expect(LOCAL_TEXT).not.toContain("extension_theme_verify");
    expect(withExtras.indexOf("action:'preflight'")).toBeLessThan(4096);
  });
});

describe("951: a closed headless create routes to the console import", () => {
  it("says to create at the console import when the status lists the create tool as closed", () => {
    expect(serverInstructions(PLATFORM_ON)).toContain("With no project yet: extension_project_create, then extension_auth_login, or the console import when extension_auth_read lists it in hostedLane.closed.");
  });
});

describe.each(ERAS)("the server offers a $era client prompts to start from and its own reference to read", ({ era, cacheFields, resultType }) => {
  const shipped = (rel: string) => fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");

  const open = async (options: ServerOptions = DEFAULT_SERVER_OPTIONS): Promise<Client> => (await connected(era, options)).client;

  const text = async (client: Client, name: string, args: Record<string, string>): Promise<string> => {
    const { messages } = await client.getPrompt({ name, arguments: args });

    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");

    return (messages[0].content as { type: string; text: string }).text;
  };

  const ARGS: Record<string, Record<string, string>> = {
    "create-extension": { idea: "highlights external links", browser: "firefox" },
    "verify-change": { change: "the popup now shows a counter", projectPath: "/work/link-lamp", browser: "edge" },
    "debug-extension": { symptom: "the content script does nothing on example.com", projectPath: "/work/link-lamp" },
    "prepare-store-submission": { stores: "chrome, firefox", projectPath: "/work/link-lamp" },
  };

  it("declares prompts and resources beside tools, with no subscribe and no list change it does not send", async () => {
    const client = await open();

    expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: true }, prompts: {}, resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } });
    expect((await client.listPrompts()).prompts.length).toBeGreaterThan(0);
    expect((await client.listResources()).resources.length).toBeGreaterThan(0);
  });

  it(cacheFields ? "answers every list, read and prompt as a complete result, and says how long and for whom a list or a read may be cached" : "answers lists, reads and prompts with no cache field and no result type, which this revision does not have", async () => {
    const { client, answered } = await connected(era);

    await client.listPrompts();
    await client.listResources();
    await client.readResource({ uri: "extension-dev://reference/security" });
    await client.getPrompt({ name: "debug-extension", arguments: ARGS["debug-extension"] });

    const added = (method: string) => Object.fromEntries(Object.entries(answered(method)!).filter(([key]) => ["resultType", "ttlMs", "cacheScope"].includes(key)));
    const cached = { resultType, ttlMs: expect.any(Number), cacheScope: expect.stringMatching(/^(private|public)$/) };

    for (const method of ["prompts/list", "resources/list", "resources/read"]) expect(added(method), method).toEqual(cacheFields ? cached : {});

    expect(added("prompts/get")).toEqual(cacheFields ? { resultType } : {});
  });

  it("lists four prompts by stable lowercase names, the ones the README table names, each with a title, a sentence and described arguments", async () => {
    const { prompts } = await (await open()).listPrompts();

    expect(prompts.map((prompt) => prompt.name)).toEqual(Object.keys(ARGS));
    expect([...shipped("README.md").matchAll(/^\| `([a-z]+(?:-[a-z]+)+)` \| `/gm)].map((row) => row[1])).toEqual(Object.keys(ARGS));

    for (const prompt of prompts) {
      expect(prompt.name).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(prompt.title?.length, prompt.name).toBeGreaterThan(0);
      expect(prompt.description, prompt.name).toMatch(/\.$/);
      expect(prompt.arguments!.length, prompt.name).toBeLessThanOrEqual(3);
      expect(Object.keys(ARGS[prompt.name]).every((name) => prompt.arguments!.some((argument) => argument.name === name)), prompt.name).toBe(true);
      for (const argument of prompt.arguments!) expect(argument.description, `${prompt.name}.${argument.name}`).toMatch(/\.$/);
    }
  });

  it.each([
    ["the platform tools off", LOCAL_START],
    ["the platform tools on", PLATFORM_ON],
  ] as const)("renders every prompt with its arguments, naming only tools listed with %s, in order, with the done rule of the instructions", async (_label, options) => {
    const client = await open(options);
    const listed = new Set((await client.listTools()).tools.map((tool) => tool.name));

    for (const [name, args] of Object.entries(ARGS)) {
      const rendered = await text(client, name, args);
      const named = rendered.match(/(?<!")extension_[a-z_]+/g) ?? [];

      for (const value of Object.values(args)) expect(rendered, name).toContain(name === "prepare-store-submission" && value === args.stores ? '["chrome","firefox"]' : value);

      expect(named.length, name).toBeGreaterThan(1);
      for (const tool of named) expect(listed.has(tool), `${name} names ${tool}`).toBe(true);

      expect(rendered, name).toMatch(/\n1\. .*\n2\. /);
      expect(rendered, name).toMatch(/name one next step/);
      expect(rendered, name).not.toMatch(/\b(we|us|our)\b|—/i);
    }

    for (const name of ["create-extension", "verify-change", "debug-extension"]) {
      expect(await text(client, name, ARGS[name]), name).toContain("only after seeing it work in a real browser through extension_dev");
    }
  });

  it("prepares a store submission with the validator and a zip while the platform tools are off, and with the preflight and a dry run once they are listed", async () => {
    const off = await text(await open(LOCAL_START), "prepare-store-submission", {});
    const on = await text(await open(PLATFORM_ON), "prepare-store-submission", {});

    expect(off).toContain('browsers: ["chrome"]');
    expect(off).toContain("zip: true");
    expect(off).toContain("--features=local,platform");
    expect(off).not.toContain("extension_submit");
    expect(on).toContain('extension_submission_read with action: "preflight"');
    expect(on).toContain("and dryRun: true: it rehearses the submit and sends nothing");
    expect(on).toContain("Nothing goes to review in this task.");
  });

  it("refuses a prompt it does not have and a missing required argument by name, each with the call that works", async () => {
    const client = await open();

    await expect(client.getPrompt({ name: "ship-it" })).rejects.toThrow(/No prompt is named "ship-it"\. Call prompts\/list for the names: create-extension, /);
    await expect(client.getPrompt({ name: "create-extension", arguments: { browser: "chrome" } })).rejects.toThrow(/needs the argument "idea": .* Call prompts\/get again with it\./);
  });

  it("serves the four markdown documents the README table names under one scheme, each the bytes of a file the published package carries", async () => {
    const client = await open();
    const resources = (await client.listResources()).resources.filter((resource) => resource.uri.startsWith("extension-dev://"));

    const section = (file: string, heading: string) => {
      const from = shipped(file).split(`\n## ${heading}\n`);

      expect(from, `${file} has one "## ${heading}"`).toHaveLength(2);

      return `## ${heading}\n${from[1].split(/\n## /)[0].trimEnd()}\n`;
    };

    const expected: Record<string, [string, string]> = {
      "extension-dev://reference/tools": ["claude/reference/mcp-tools.md", shipped("claude/reference/mcp-tools.md")],
      "extension-dev://reference/store-md": ["claude/reference/store-md-fields.md", shipped("claude/reference/store-md-fields.md")],
      "extension-dev://reference/security": ["README.md", section("README.md", "Security")],
      "extension-dev://changelog/current": ["CHANGELOG.md", section("CHANGELOG.md", pkg.version)],
    };

    expect(resources.map((resource) => resource.uri)).toEqual(Object.keys(expected));
    expect([...shipped("README.md").matchAll(/^\| `(extension-dev:\/\/[a-z/-]+)` \|/gm)].map((row) => row[1])).toEqual(Object.keys(expected));

    for (const resource of resources) {
      const [file, bytes] = expected[resource.uri];
      const { contents } = await client.readResource({ uri: resource.uri });

      expect(resource.mimeType).toBe("text/markdown");
      expect(resource.description, resource.uri).toMatch(/\.$/);
      expect(contents, resource.uri).toEqual([{ uri: resource.uri, mimeType: "text/markdown", text: bytes }]);
      expect(bytes.length, resource.uri).toBeGreaterThan(200);
      expect(pkg.files.some((entry) => file === entry || file.startsWith(`${entry}/`)), `${file} is published`).toBe(true);
    }

    expect(expected["extension-dev://reference/security"][1]).toContain("Approvals stay human");
    await expect(client.readResource({ uri: "extension-dev://reference/nothing" })).rejects.toThrow(/No resource has the URI extension-dev:\/\/reference\/nothing\. Call resources\/list for the URIs: /);
    await expect(client.readResource({ uri: "file:///etc/hosts" })).rejects.toThrow(/No resource has the URI/);
  });
});

describe("the hosted server offers a prompt only where every tool it names is listed, and serves only the documents that hold there", () => {
  const HOSTED = { features: ["platform", "local", "extras", "hosted"] as ServerOptions["features"], noShip: false, hosted: true };
  const LOCAL_ONLY = ["extension_create", "extension_manifest_validate", "extension_doctor", "extension_build_local"];
  const every = (name: string) => !LOCAL_ONLY.includes(name) && name.startsWith("extension_");
  const ARGS: Record<string, Record<string, string>> = {
    "create-extension": { idea: "highlights external links", project: "acme/lamp", browser: "firefox" },
    "verify-change": { change: "the popup now shows a counter", project: "acme/lamp" },
    "debug-extension": { symptom: "the content script does nothing on example.com" },
    "prepare-store-submission": { stores: "chrome, edge", project: "acme/lamp" },
  };

  it("answers each prompt's hosted steps, on a stored project, with no folder, no local tool and the person's approval named", () => {
    expect(offeredPrompts(HOSTED, every).map((prompt) => prompt.name)).toEqual(["first-extension", ...Object.keys(ARGS)]);

    for (const [name, args] of Object.entries(ARGS)) {
      const prompt = offeredPrompts(HOSTED, every).find((entry) => entry.name === name)!;
      const text = renderPrompt(name, args, HOSTED, every).text;

      expect(prompt.arguments.map((argument) => argument.name), name).not.toContain("projectPath");
      expect(text, name).not.toMatch(/projectPath|working directory|on your machine/);
      expect(namedTools(text).filter((tool) => !every(tool)), name).toEqual([]);
      expect(text, name).toMatch(/\n1\. .*\n2\. /);
      expect(text, name).toMatch(/name one next step/);
      for (const value of Object.values(args)) expect(text, name).toContain(name === "prepare-store-submission" && value === args.stores ? '["chrome","edge"]' : value);
    }

    expect(renderPrompt("verify-change", ARGS["verify-change"], HOSTED, every).text).toContain('browser: "chromium"');
  });

  it("has the hosted create prompt send the written files in the create call, with a template only on the person's ask", () => {
    const text = renderPrompt("create-extension", { idea: "counts tabs", project: "acme/lamp" }, HOSTED, every).text;
    const steps = text.split("\n").filter((line) => /^\d+\. /.test(line));

    expect(steps[0]).toContain('extension_project_create {project: "acme/lamp", files: [{path, content}]}');
    expect(steps[0]).toContain("only when the person asks for one");
    expect(steps.findIndex((line) => line.includes("extension_templates_read"))).toBe(0);
    expect(text).not.toMatch(/pick the closest template slug/);
    expect(text).toContain("In the first reply, after what was made and before the link, say in one plain sentence what the extension can see and do in the browser");
  });

  it("lists a no-argument first prompt first, with the connect page's tabs ask, and argument help with no jargon", () => {
    const offered = offeredPrompts(HOSTED, every);
    const first = offered[0];

    expect(first).toMatchObject({ name: "first-extension", title: "Make my first extension", arguments: [] });
    expect(renderPrompt("first-extension", {}, HOSTED, every).text).toBe("Use extension.dev to make me an extension that counts how many tabs I have open");
    expect(offeredPrompts({ features: ["platform", "local"], noShip: false }).map((prompt) => prompt.name)).not.toContain("first-extension");

    for (const prompt of offered) for (const argument of prompt.arguments) expect(argument.description, `${prompt.name}.${argument.name}`).not.toMatch(/\{workspace\}|cloud browser|chromium/);
    expect(offered.find((prompt) => prompt.name === "create-extension")!.arguments.find((argument) => argument.name === "project")!.description).toBe("Leave empty and Claude names it.");
  });

  it("drops a prompt that names a tool the server does not list and refuses it by name with the names it does offer", () => {
    const noBrowser = (name: string) => every(name) && !["extension_dev", "extension_assert"].includes(name);

    expect(offeredPrompts(HOSTED, noBrowser).map((prompt) => prompt.name)).toEqual(["first-extension", "prepare-store-submission"]);
    expect(() => renderPrompt("verify-change", ARGS["verify-change"], HOSTED, noBrowser)).toThrow(/No prompt is named "verify-change"\. Call prompts\/list for the names: first-extension, prepare-store-submission\./);
    expect(offeredPrompts({ features: ["platform"], noShip: false }).map((prompt) => prompt.name)).toEqual([]);
  });

  it("lists and reads only the STORE.md fields document, the bytes the package file carries", async () => {
    const server = new Server({ name: "hosted-probe", version: "0.0.0" }, { capabilities: { resources: {} } });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new SdkClient({ name: "hosted-probe", version: "0.0.0" });

    installHostedResourceHandlers(server);
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    expect((await client.listResources()).resources.map((resource) => resource.uri)).toEqual(["extension-dev://reference/store-md"]);
    expect((await client.readResource({ uri: "extension-dev://reference/store-md" })).contents).toEqual([
      { uri: "extension-dev://reference/store-md", mimeType: "text/markdown", text: fs.readFileSync(fileURLToPath(new URL("../../claude/reference/store-md-fields.md", import.meta.url)), "utf8") },
    ]);

    await expect(client.readResource({ uri: "extension-dev://reference/security" })).rejects.toThrow(/No resource has the URI extension-dev:\/\/reference\/security\. Call resources\/list for the URIs: extension-dev:\/\/reference\/store-md\./);
  });
});
