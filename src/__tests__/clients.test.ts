import { describe, expect, it } from "vitest";

import { CLIENTS, buildRecipe, type ClientId, type Reach } from "../clients";
import { SAFARI_BUILD_BUDGET_MS } from "../lib/safari-build-options";
import { resolveServerOptions } from "../lib/tool-policy";

const project = "acme/app";
const recipe = (client: ClientId, reach: Reach = "everything") =>
  buildRecipe({ client, reach, project });

describe("buildRecipe", () => {
  it("covers every listed client", () => {
    expect(CLIENTS.map((c) => c.id)).toEqual(["claude-code", "cursor", "vscode", "codex", "antigravity", "json"]);

    for (const client of CLIENTS) {
      expect(recipe(client.id).login).toBe("npx -y @extension.dev/mcp login --project acme/app");
    }
  });

  it("pins the project and adds --no-ship for the no-ship reach", () => {
    expect(recipe("claude-code", "no-ship").command).toBe(
      "claude mcp add extension-dev -- npx -y @extension.dev/mcp --features=local,platform --project acme/app --no-ship",
    );
  });

  it("drops the pin for a local-only server, and still names the group", () => {
    const local = recipe("claude-code", "local");
    expect(local.command).toBe("claude mcp add extension-dev -- npx -y @extension.dev/mcp --features=local");
    expect(resolveServerOptions([], {})).toEqual(resolveServerOptions(["--features=local"], {}));
  });

  it("names both groups whenever the agent may reach the platform", () => {
    for (const reach of ["everything", "no-ship"] as const) {
      const args = JSON.parse(recipe("json", reach).config!.text).mcpServers["extension-dev"].args;
      expect(args, reach).toContain("--features=local,platform");
      const resolved = resolveServerOptions(args.slice(2), {});
      expect(resolved.ok && resolved.options.features, reach).toEqual(["local", "platform"]);
    }
  });

  it("795: writes no approval gate variable in any recipe, since no tool reads one once the platform tools run on the hosted lane", () => {
    for (const client of CLIENTS) {
      for (const reach of ["everything", "no-ship", "local"] as const) {
        expect(JSON.stringify(recipe(client.id, reach)), `${client.id} ${reach}`).not.toMatch(/APPROVAL_GATE|\benv\b/);
      }
    }
  });

  it("gives Antigravity a tool timeout longer than the slowest build budget, so its 180 second default never cuts a Safari build", () => {
    const antigravity = recipe("antigravity");
    const server = JSON.parse(antigravity.config!.text).mcpServers["extension-dev"];

    expect(antigravity.config!.path).toBe("~/.gemini/config/mcp_config.json");
    expect(server.args).toEqual(["-y", "@extension.dev/mcp", "--features=local,platform", "--project", "acme/app"]);
    expect(server.timeoutSeconds * 1000).toBeGreaterThan(SAFARI_BUILD_BUDGET_MS);
  });

  it("gives Codex a start and a tool timeout in the config block, so its 10 and 60 second defaults never cut a cold npx start or a Safari build", () => {
    const codex = recipe("codex").config!;

    expect(codex.path).toBe("~/.codex/config.toml");
    expect(Number(/^startup_timeout_sec = (\d+)$/m.exec(codex.text)?.[1])).toBeGreaterThanOrEqual(60);
    expect(Number(/^tool_timeout_sec = (\d+)$/m.exec(codex.text)?.[1]) * 1000).toBeGreaterThan(SAFARI_BUILD_BUDGET_MS);
  });

  it("gives VS Code the portable Copilot file and no command that writes the editor-managed format it removes in February 2027", () => {
    const vscode = recipe("vscode");
    const server = JSON.parse(vscode.config!.text).mcpServers["extension-dev"];

    expect(vscode.config!.path).toBe("~/.copilot/mcp-config.json");
    expect(server).toEqual({ type: "stdio", command: "npx", args: ["-y", "@extension.dev/mcp", "--features=local,platform", "--project", "acme/app"], tools: ["*"] });
    expect(vscode.command).toBeUndefined();
  });

  it("builds install links that decode to the same server", () => {
    const cursor = new URL(recipe("cursor").deeplink!);
    expect(JSON.parse(atob(cursor.searchParams.get("config")!))).toEqual({
      command: "npx",
      args: ["-y", "@extension.dev/mcp", "--features=local,platform", "--project", "acme/app"],
    });

    const vscode = recipe("vscode").deeplink!;
    expect(vscode.startsWith("vscode:mcp/install?")).toBe(true);
    expect(JSON.parse(decodeURIComponent(vscode.slice("vscode:mcp/install?".length)))).toEqual({
      name: "extension-dev",
      command: "npx",
      args: ["-y", "@extension.dev/mcp", "--features=local,platform", "--project", "acme/app"],
    });

    expect(recipe("claude-code").deeplink).toBeUndefined();
    expect(recipe("codex").deeplink).toBeUndefined();
  });

  it("1111: runs npx with -y in every install line, so a first start never stops on the install prompt", () => {
    for (const client of CLIENTS) {
      for (const reach of ["everything", "no-ship", "local"] as const) {
        const built = recipe(client.id, reach);
        const lines = [built.command, built.config?.text, built.deeplink && decodeURIComponent(built.deeplink), built.login].filter(Boolean).join("\n");

        expect(lines, `${client.id} ${reach}`).not.toMatch(/npx(?!\s+-y\s|"\s*,?\s*"?args"?\s*[:=]\s*\[\s*"-y")/);
        expect(lines, `${client.id} ${reach}`).toContain("@extension.dev/mcp");
      }
    }
  });

  it("only ever emits flags the server accepts", () => {
    for (const reach of ["everything", "no-ship", "local"] as const) {
      const args = JSON.parse(recipe("json", reach).config!.text).mcpServers["extension-dev"].args;
      expect(resolveServerOptions(args.slice(2), {}).ok, reach).toBe(true);
    }
  });
});
