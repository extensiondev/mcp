
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, vi, afterEach } from "vitest";

let attempts = 0;

let behavior: (input: string, log: (...p: unknown[]) => void) => Promise<unknown> = async () => {
  throw new Error("behavior not set");
};

vi.mock("extension-create", () => ({
  extensionCreate: vi.fn(
    async (
      input: string,
      opts: { template: string; logger: { log: (...p: unknown[]) => void; error: (...p: unknown[]) => void } },
    ) => {
      attempts += 1;
      opts.logger.log(`Extension: ${path.basename(input)}`);
      opts.logger.log(`Template: ${opts.template}`);
      opts.logger.log(`Path: ${path.resolve(input)}`);

      return behavior(input, opts.logger.log);
    },
  ),
}));

const create = await import("../tools/create");

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-create-classify-"));
  tmpDirs.push(dir);

  return dir;
}

afterEach(() => {
  attempts = 0;
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("extension_create's transient classifier reads the scaffolder's card, never the project name", () => {
  it("does not retry or blame the network for a project named network-monitor", async () => {
    const parent = tmpDir();

    behavior = async () => {
      throw new Error("Template 'nope' not found in the catalog");
    };

    const out = JSON.parse(
      await create.handler({ projectName: "network-monitor", parentDir: parent, template: "nope" }),
    );
    expect(attempts).toBe(1);
    expect(out.status).toBe("scaffold-failed");
    expect(out.error.message).toMatch(/not found in the catalog/);
  });

  it("does not blame the network for a parent directory named timeout-tools", async () => {
    const parent = path.join(tmpDir(), "timeout-tools");
    fs.mkdirSync(parent);

    behavior = async () => {
      throw new Error("Template 'nope' not found in the catalog");
    };

    const out = JSON.parse(
      await create.handler({ projectName: "probe", parentDir: parent, template: "nope" }),
    );
    expect(attempts).toBe(1);
    expect(out.status).toBe("scaffold-failed");
  });

  it("still classifies a real fetch timeout from the thrown error alone", async () => {
    const parent = tmpDir();

    behavior = async () => {
      throw new Error("fetch failed: ETIMEDOUT");
    };

    const out = JSON.parse(await create.handler({ projectName: "probe", parentDir: parent }));
    expect(attempts).toBe(2);
    expect(out.status).toBe("template-fetch-failed");
  });

  it("reports gitInit only for a .git this call created", async () => {
    const parent = tmpDir();
    const target = path.join(parent, "probe");
    fs.mkdirSync(path.join(target, ".git"), { recursive: true });

    behavior = async (input) => {
      fs.writeFileSync(path.join(input, "manifest.json"), "{}");

      return { projectPath: input, projectName: "probe", template: "typescript", depsInstalled: true, packageManager: "npm" };
    };

    const kept = JSON.parse(await create.handler({ projectName: "probe", parentDir: parent }));
    expect(kept.ok).toBe(true);
    expect(kept.value.defaultsApplied.gitInit).toBe(false);

    const fresh = tmpDir();

    behavior = async (input) => {
      fs.mkdirSync(path.join(input, ".git"), { recursive: true });
      fs.writeFileSync(path.join(input, "manifest.json"), "{}");

      return { projectPath: input, projectName: "probe", template: "typescript", depsInstalled: true, packageManager: "npm" };
    };

    const made = JSON.parse(await create.handler({ projectName: "probe", parentDir: fresh }));
    expect(made.value.defaultsApplied.gitInit).toBe(true);
  });

  it("1666: folds the STORE.md and .mcp.json writes into the scaffold's first commit, so the new tree starts clean", async () => {
    const parent = tmpDir();

    behavior = async (input) => {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: input, stdio: "ignore" });
      fs.mkdirSync(input, { recursive: true });
      fs.writeFileSync(path.join(input, "manifest.json"), "{}");
      fs.writeFileSync(path.join(input, "STORE.md"), "Build from source with Node 22.12.0 and npm 10.9.0 (replace both): run npm install.\n");
      fs.writeFileSync(path.join(input, ".mcp.json"), JSON.stringify({ mcpServers: { "extension-dev": { command: "npx", args: ["-y", "@extension.dev/mcp@latest"] } } }));
      git("init", "--quiet");
      git("config", "user.name", "Probe");
      git("config", "user.email", "probe@example.com");
      git("add", "--all");
      git("-c", "commit.gpgsign=false", "commit", "--quiet", "--no-verify", "--message", "Create probe from the sidebar template");

      return { projectPath: input, projectName: "probe", template: "sidebar", depsInstalled: true, packageManager: "npm" };
    };

    const out = JSON.parse(await create.handler({ projectName: "probe", parentDir: parent, template: "sidebar" }));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: path.join(parent, "probe"), encoding: "utf8" }).trim();
    expect(out.value.defaultsApplied.gitInit).toBe(true);
    expect(git("status", "--short")).toBe("");
    expect(git("log", "--format=%s")).toBe("Create probe from the sidebar template");
    expect(git("show", "HEAD:STORE.md")).not.toContain("replace both");
    expect(git("show", "HEAD:.mcp.json")).toContain("--features=");
  });
});
