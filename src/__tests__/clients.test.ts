import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { CLIENTS, HOSTED_NOTE, HOSTED_URL, buildRecipe, recipeVariants, recommendedSetup, type ClientId, type Reach, type Recipe } from "../clients";
import { SAFARI_BUILD_BUDGET_MS } from "../lib/safari-build-options";
import { resolveServerOptions } from "../lib/tool-policy";

const project = "acme/app";
const recipe = (client: ClientId, reach: Reach = "everything") =>
  buildRecipe({ client, reach, project });
const HOSTED_ONLY: ClientId[] = ["chatgpt", "android-studio"];
const REACHES = ["everything", "no-ship", "local"] as const;
const everythingArgs = ["-y", "@extension.dev/mcp@latest", "--features=local,platform", "--project", "acme/app"];
const localLines = (built: Recipe) =>
  [built.command, built.config?.text, built.deeplink && decodeURIComponent(built.deeplink), built.login].filter(Boolean).join("\n");
const entry = (text: string, key = "mcpServers") => JSON.parse(text)[key]["extension-dev"];

describe("buildRecipe", () => {
  it("lists the first-class clients ahead of the docs-only ones, and gives every client that runs a local server its login line", () => {
    expect(CLIENTS.filter((c) => c.tier === "first-class").map((c) => c.id)).toEqual(["claude-code", "cursor", "vscode", "codex", "antigravity", "kiro", "chatgpt", "devin", "json"]);
    expect(CLIENTS.filter((c) => c.tier === "docs").map((c) => c.id)).toEqual(["goose", "opencode", "amp", "android-studio"]);
    expect(CLIENTS.findIndex((c) => c.tier === "docs")).toBe(9);

    for (const client of CLIENTS) {
      expect(recipe(client.id).login, client.id).toBe(HOSTED_ONLY.includes(client.id) ? undefined : "npx -y @extension.dev/mcp@latest login --project acme/app");
    }
  });

  it("names one setup to use when unsure: the local server through npm, or the hosted one where no local server runs", () => {
    for (const { id } of CLIENTS) expect(recommendedSetup(id), id).toEqual(HOSTED_ONLY.includes(id) ? { server: "hosted", reach: "everything", manager: null } : { server: "local", reach: "everything", manager: "npm" });
  });

  it("writes a renamed client with both names, the new one first, under the id it always had", () => {
    const label = (id: ClientId) => CLIENTS.find((c) => c.id === id)!.label;

    expect(label("cursor")).toBe("Grok Build (formerly Cursor)");
    expect(label("devin")).toBe("Devin Desktop (formerly Windsurf)");
    expect(recipe("cursor").config!.path).toBe(".cursor/mcp.json");
  });

  it("gives Grok Build its own add command for the local and the hosted server, and says the Cursor link and file are the older Cursor app's", () => {
    const grok = recipe("cursor");

    expect(grok.command).toBe("grok mcp add extension-dev -- npx -y @extension.dev/mcp@latest --features=local,platform --project acme/app");
    expect(recipe("cursor", "local").command).toBe("grok mcp add extension-dev -- npx -y @extension.dev/mcp@latest --features=local");
    expect(grok.hosted!.command).toBe("grok mcp add --transport http extension-dev https://mcp.extension.dev/mcp");
    expect(grok.note).toMatch(/grok mcp add.+~\/\.grok\/config\.toml.+grok mcp list/);

    for (const note of [grok.note!, grok.hosted!.note!]) {
      expect(note).toMatch(/install link and the \.cursor\/mcp\.json block are for the older Cursor app.+grok mcp list leaves it out.+does not start.+trust/);
    }
  });

  it("offers the same launch for npm, pnpm, Yarn and Bun, with the npm variant equal to the plain recipe, Yarn kept quiet, and no variants where no local server runs", () => {
    const input = { client: "codex" as const, reach: "local" as const, project: "" };
    const plain = buildRecipe(input);
    const variants = recipeVariants(input)!;

    expect(variants.npm).toEqual({ command: plain.command, config: plain.config, login: plain.login });
    expect(variants.pnpm.command).toBe("codex mcp add extension-dev -- pnpm dlx @extension.dev/mcp@latest --features=local");
    expect(variants.yarn.command).toBe("codex mcp add extension-dev -- yarn dlx -q -p @extension.dev/mcp@latest extension-mcp --features=local");
    expect(variants.bun.login).toBe("bunx -p @extension.dev/mcp@latest extension-mcp login --project ''");
    expect(variants.yarn.config!.text).toContain('args = ["dlx", "-q", "-p", "@extension.dev/mcp@latest", "extension-mcp", "--features=local"]');
    expect(JSON.parse(recipeVariants({ client: "json", reach: "everything", project: "p" })!.bun.config!.text).mcpServers["extension-dev"]).toEqual({
      command: "bunx",
      args: ["-p", "@extension.dev/mcp@latest", "extension-mcp", "--features=local,platform", "--project", "p"],
    });

    expect(recipeVariants({ client: "chatgpt", reach: "everything", project: "" })).toBeUndefined();
    expect(recipeVariants({ client: "android-studio", reach: "local", project: "" })).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")).bin).toHaveProperty("extension-mcp");
  });

  it("pins the project and adds --no-ship for the no-ship reach", () => {
    expect(recipe("claude-code", "no-ship").command).toBe(
      "claude mcp add extension-dev -- npx -y @extension.dev/mcp@latest --features=local,platform --project acme/app --no-ship",
    );
  });

  it("drops the pin for a local-only server, and still names the group", () => {
    const local = recipe("claude-code", "local");
    expect(local.command).toBe("claude mcp add extension-dev -- npx -y @extension.dev/mcp@latest --features=local");
    expect(resolveServerOptions(["--features=local"], {})).toEqual({ ok: true, options: { features: ["local"], noShip: false } });
    expect(resolveServerOptions([], {})).not.toEqual(resolveServerOptions(["--features=local"], {}));
  });

  it("names both groups whenever the agent may reach the platform", () => {
    for (const reach of ["everything", "no-ship"] as const) {
      const args = JSON.parse(recipe("json", reach).config!.text).mcpServers["extension-dev"].args;
      expect(args, reach).toContain("--features=local,platform");
      const resolved = resolveServerOptions(args.slice(2), {});
      expect(resolved.ok && resolved.options.features, reach).toEqual(["local", "platform"]);
    }
  });

  it("writes no approval gate variable in any recipe, since no tool reads one once the platform tools run on the hosted lane", () => {
    for (const client of CLIENTS) {
      for (const reach of REACHES) {
        expect(JSON.stringify(recipe(client.id, reach)), `${client.id} ${reach}`).not.toMatch(/APPROVAL_GATE|\benv\b/);
      }
    }
  });

  it("gives Antigravity a tool timeout longer than the slowest build budget, so its 180 second default never cuts a Safari build", () => {
    const antigravity = recipe("antigravity");
    const server = JSON.parse(antigravity.config!.text).mcpServers["extension-dev"];

    expect(antigravity.config!.path).toBe("~/.gemini/config/mcp_config.json");
    expect(server.args).toEqual(everythingArgs);
    expect(server.timeoutSeconds * 1000).toBeGreaterThan(SAFARI_BUILD_BUDGET_MS);
    expect(entry(antigravity.hosted!.config!.text).timeoutSeconds * 1000).toBeGreaterThan(SAFARI_BUILD_BUDGET_MS);
  });

  it("gives Codex a start and a tool timeout in the config block, so its 10 and 60 second defaults never cut a cold npx start or a Safari build", () => {
    const codex = recipe("codex").config!;

    expect(codex.path).toBe("~/.codex/config.toml");
    expect(Number(/^startup_timeout_sec = (\d+)$/m.exec(codex.text)?.[1])).toBeGreaterThanOrEqual(60);
    expect(Number(/^tool_timeout_sec = (\d+)$/m.exec(codex.text)?.[1]) * 1000).toBeGreaterThan(SAFARI_BUILD_BUDGET_MS);
    expect(Number(/^tool_timeout_sec = (\d+)$/m.exec(recipe("codex").hosted!.config!.text)?.[1]) * 1000).toBeGreaterThan(SAFARI_BUILD_BUDGET_MS);
  });

  it("gives goose a timeout in seconds longer than the slowest build budget on both of its extension entries, each named as its key", () => {
    const goose = recipe("goose");

    expect(goose.config).toMatchObject({ language: "yaml", path: "~/.config/goose/config.yaml" });
    expect(goose.config!.text.split("\n")).toEqual([
      "extensions:",
      "  extension-dev:",
      "    name: extension-dev",
      "    type: stdio",
      "    cmd: npx",
      '    args: ["-y", "@extension.dev/mcp@latest", "--features=local,platform", "--project", "acme/app"]',
      "    enabled: true",
      "    timeout: 1260",
    ]);

    for (const text of [goose.config!.text, goose.hosted!.config!.text]) {
      expect(Number(/^ {4}timeout: (\d+)$/m.exec(text)?.[1]) * 1000).toBeGreaterThan(SAFARI_BUILD_BUDGET_MS);
      expect(/^ {2}([\w-]+):\n {4}name: (.+)$/m.exec(text)?.slice(1)).toEqual(["extension-dev", "extension-dev"]);
    }
  });

  it("gives VS Code the portable Copilot file and no command that writes the editor-managed format it removes in February 2027", () => {
    const vscode = recipe("vscode");
    const server = JSON.parse(vscode.config!.text).mcpServers["extension-dev"];

    expect(vscode.config!.path).toBe("~/.copilot/mcp-config.json");
    expect(server).toEqual({ type: "stdio", command: "npx", args: ["-y", "@extension.dev/mcp@latest", "--features=local,platform", "--project", "acme/app"], tools: ["*"] });
    expect(vscode.command).toBeUndefined();
  });

  it("builds install links that decode to the same server", () => {
    const cursor = new URL(recipe("cursor").deeplink!);
    expect(JSON.parse(atob(cursor.searchParams.get("config")!))).toEqual({ command: "npx", args: everythingArgs });

    const kiro = new URL(recipe("kiro").deeplink!);
    expect(`${kiro.origin}${kiro.pathname}?name=${kiro.searchParams.get("name")}`).toBe("https://kiro.dev/launch/mcp/add?name=extension-dev");
    expect(JSON.parse(kiro.searchParams.get("config")!)).toEqual({ command: "npx", args: everythingArgs, disabled: false, autoApprove: [] });

    const vscode = recipe("vscode").deeplink!;
    expect(vscode.startsWith("vscode:mcp/install?")).toBe(true);
    expect(JSON.parse(decodeURIComponent(vscode.slice("vscode:mcp/install?".length)))).toEqual({
      name: "extension-dev",
      command: "npx",
      args: everythingArgs,
    });

    expect(recipe("claude-code").deeplink).toBeUndefined();
    expect(recipe("codex").deeplink).toBeUndefined();
  });

  it("runs npx with -y in every local install line, so a first start never stops on the install prompt", () => {
    for (const client of CLIENTS.filter((c) => !HOSTED_ONLY.includes(c.id))) {
      for (const reach of REACHES) {
        const lines = localLines(recipe(client.id, reach));

        expect(lines, `${client.id} ${reach}`).not.toMatch(/npx(?![^A-Za-z@]*(?:args[^A-Za-z@]*)?-y[^A-Za-z@]+@extension\.dev\/mcp@latest)/);
        expect(lines, `${client.id} ${reach}`).toContain("@extension.dev/mcp@latest");
      }
    }
  });

  it("starts the same server in every client's own config shape", () => {
    const stdio = { command: "npx", args: everythingArgs };

    expect(entry(recipe("kiro").config!.text)).toEqual(stdio);
    expect(recipe("kiro").config!.path).toBe(".kiro/settings/mcp.json");
    expect(entry(recipe("devin").config!.text)).toEqual(stdio);
    expect(recipe("devin")).toMatchObject({
      command: "devin mcp add extension-dev -- npx -y @extension.dev/mcp@latest --features=local,platform --project acme/app",
      config: { path: "~/.config/devin/mcp_config.json" },
    });

    expect(recipe("devin").note).toMatch(/\.devin\/mcp_config\.local\.json.+-s user.+~\/\.config\/devin\/mcp_config\.json/);
    expect(recipe("devin").hosted!.note).toBe(recipe("devin").note);

    expect(entry(recipe("amp").config!.text, "amp.mcpServers")).toEqual(stdio);
    expect(recipe("amp").command).toBe("amp mcp add extension-dev -- npx -y @extension.dev/mcp@latest --features=local,platform --project acme/app");
    expect(JSON.parse(recipe("opencode").config!.text).mcp.servers["extension-dev"]).toEqual({ type: "local", command: ["npx", ...everythingArgs] });
  });

  it("gives a client that cannot start a local server no local line at all, whatever the reach", () => {
    for (const client of HOSTED_ONLY) {
      expect(recipe(client, "local"), client).toEqual({ client });
      expect(recipe(client, "no-ship"), client).toEqual({ client });
      expect(localLines(recipe(client)), client).toBe("");
    }
  });

  it("carries a hosted recipe for the remote server beside the local one, in each client's own remote syntax", () => {
    const hosted = (client: ClientId) => recipe(client).hosted!;

    expect(HOSTED_URL).toBe("https://mcp.extension.dev/mcp");
    expect(hosted("claude-code")).toEqual({
      command: "claude mcp add --transport http extension-dev https://mcp.extension.dev/mcp",
      login: "claude mcp login extension-dev",
    });

    expect(hosted("codex").command).toBe("codex mcp add extension-dev --url https://mcp.extension.dev/mcp");
    expect(hosted("codex").config!.text).toContain('[mcp_servers.extension-dev]\nurl = "https://mcp.extension.dev/mcp"');
    expect(hosted("devin").command).toBe("devin mcp add extension-dev https://mcp.extension.dev/mcp");
    expect(hosted("amp").command).toBe("amp mcp add extension-dev https://mcp.extension.dev/mcp");
    expect(hosted("goose").config!.text).toContain("    type: streamable_http\n    uri: https://mcp.extension.dev/mcp\n");

    expect({
      cursor: entry(hosted("cursor").config!.text),
      vscode: entry(hosted("vscode").config!.text),
      antigravity: entry(hosted("antigravity").config!.text),
      kiro: entry(hosted("kiro").config!.text),
      devin: entry(hosted("devin").config!.text),
      json: entry(hosted("json").config!.text),
      amp: entry(hosted("amp").config!.text, "amp.mcpServers"),
      "android-studio": entry(hosted("android-studio").config!.text),
      opencode: JSON.parse(hosted("opencode").config!.text).mcp.servers["extension-dev"],
    }).toEqual({
      cursor: { url: HOSTED_URL },
      vscode: { type: "http", url: HOSTED_URL, tools: ["*"] },
      antigravity: { serverUrl: HOSTED_URL, timeoutSeconds: 1260 },
      kiro: { url: HOSTED_URL },
      devin: { url: HOSTED_URL },
      json: { type: "http", url: HOSTED_URL },
      amp: { url: HOSTED_URL },
      "android-studio": { httpUrl: HOSTED_URL },
      opencode: { type: "remote", url: HOSTED_URL },
    });

    expect(JSON.parse(atob(new URL(hosted("cursor").deeplink!).searchParams.get("config")!))).toEqual({ url: HOSTED_URL });
    expect(JSON.parse(new URL(hosted("kiro").deeplink!).searchParams.get("config")!)).toEqual({ url: HOSTED_URL, disabled: false, autoApprove: [] });
    expect(hosted("vscode").deeplink!.startsWith("vscode:mcp/install?")).toBe(true);
    expect(JSON.parse(decodeURIComponent(hosted("vscode").deeplink!.slice("vscode:mcp/install?".length)))).toEqual({ name: "extension-dev", type: "http", url: HOSTED_URL });
    const goose = new URL(hosted("goose").deeplink!);
    expect([goose.protocol, goose.host, ...goose.searchParams.entries()]).toEqual(["goose:", "extension", ["url", HOSTED_URL], ["type", "streamable_http"], ["id", "extension-dev"], ["name", "extension.dev"], ["description", "Build, run, debug, test and ship browser extensions on extension.dev"]]);
    expect(hosted("chatgpt").steps!.join(" ")).toContain(`Server URL ${HOSTED_URL}`);
    expect(hosted("chatgpt").steps!.join(" ")).not.toContain("desktop app");
    expect(hosted("chatgpt").note).toContain(`Or, in place of these steps, in the ChatGPT desktop app open Settings > Integrations > Plugins, then the MCPs tab, select Add, then Connect to a custom MCP, choose Streamable HTTP and enter ${HOSTED_URL}.`);
    expect(hosted("chatgpt")).toEqual({ listing: "Custom server, not in OpenAI's directory yet.", steps: hosted("chatgpt").steps, note: expect.stringContaining("shares its MCP list with Codex") });
    expect(hosted("android-studio").config!.path).toBe("<Android Studio configuration directory>/mcp.json");
    expect(hosted("android-studio").steps!.join(" ")).toMatch(/Settings, Tools, AI and MCP Servers.+Add via JSON.+~\/Library\/Application Support\/Google\/AndroidStudio<version>/);
  });

  it("offers the hosted server only where the agent may reach the whole platform, under the local server's name, as one or the other in a client", () => {
    for (const client of CLIENTS) {
      const hosted = JSON.stringify(recipe(client.id).hosted);

      expect(hosted, client.id).toContain(HOSTED_URL);
      expect(hosted, client.id).not.toMatch(/npx|--features|--project|acme\/app/);
      expect(recipe(client.id, "no-ship").hosted, client.id).toBeUndefined();
      expect(recipe(client.id, "local").hosted, client.id).toBeUndefined();
    }

    expect(HOSTED_NOTE).toMatch(/creates projects.+builds and changes their stored source.+cloud browser session that you approve at each start.+cannot read or change files on your machine or run a browser there.+name extension-dev.+local server or the hosted one.+not both/);
    expect(HOSTED_NOTE).not.toMatch(/creating|stay there/);
  });

  it("keeps one version policy in every install line a person copies: the latest tag, never the bare name npx serves from its cache, never a version", () => {
    for (const file of ["README.md", "docs/clients.json", "llms-install.md", ".mcp.json"]) {
      const text = decodeURIComponent(fs.readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), "utf8").replace(/%(?![0-9A-Fa-f]{2})/g, "%25"));

      expect(text, file).toContain("@extension.dev/mcp@latest");
      expect(text.match(/@extension\.dev\/mcp@(?!latest\b)[\w.-]+/g), file).toBeNull();
      expect(text.match(/(?:npx|-y)[\s",]+@extension\.dev\/mcp(?!@latest)/g), file).toBeNull();
    }
  });

  it("only ever emits flags the server accepts", () => {
    for (const reach of REACHES) {
      const args = JSON.parse(recipe("json", reach).config!.text).mcpServers["extension-dev"].args;
      expect(resolveServerOptions(args.slice(2), {}).ok, reach).toBe(true);
    }
  });
});
