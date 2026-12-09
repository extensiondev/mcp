// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

import { handler } from "../tools/doctor";
import { detectBrowsers } from "../tools/detect-browsers";
import { ENGINE_BIN_ENV, ENGINE_DIR_ENV } from "../lib/engine-override";
import { engineNodeRange, nodeCheck } from "../lib/node-engine";

const saved = {
  dir: process.env[ENGINE_DIR_ENV],
  bin: process.env[ENGINE_BIN_ENV],
  browsers: process.env.EXT_BROWSERS_CACHE_DIR,
};
const tmpDirs: string[] = [];

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);

  return dir;
}

function writeEngine(dir: string, version: string, node: string | null): void {
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "bin", "extension.cjs"), 'console.log("[]");\n');
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "extension", version, ...(node ? { engines: { node } } : {}) }),
  );
}

function fakeOverride(version: string, node: string | null): string {
  const dir = tmp("mcp-doctor-node-override-");
  writeEngine(dir, version, node);

  return dir;
}

function fakeProject(version: string, node: string | null): string {
  const dir = tmp("mcp-doctor-node-project-");
  const binDir = path.join(dir, "node_modules", ".bin");
  fs.mkdirSync(binDir, { recursive: true });
  const bin = path.join(binDir, "extension");
  fs.writeFileSync(bin, "#!/bin/sh\necho '[]'\n");
  fs.chmodSync(bin, 0o755);
  writeEngine(path.join(dir, "node_modules", "extension"), version, node);

  return dir;
}

function nodeLeg(result: {
  value: { checks: Array<{ check: string; status: string; detail: string; remediation?: string; engine?: { source: string; version: string; range: string | null } }> };
}) {
  return result.value.checks.find((c) => c.check === "node");
}

beforeEach(() => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
});

afterEach(() => {
  vi.unstubAllGlobals();

  for (const [key, value] of [
    [ENGINE_DIR_ENV, saved.dir],
    [ENGINE_BIN_ENV, saved.bin],
    ["EXT_BROWSERS_CACHE_DIR", saved.browsers],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const posixOnly = process.platform === "win32" ? it.skip : it;

describe("the doctor's node leg reads the engine the server will spawn", () => {
  it("reads the override's engines.node and names the override", () => {
    const root = fakeOverride("9.9.9", ">=99.1");
    process.env[ENGINE_DIR_ENV] = root;

    const read = engineNodeRange()!;
    expect(read).toMatchObject({ source: "override", engine: "9.9.9", range: ">=99.1" });

    const check = nodeCheck("24.18.1");
    expect(check.status).toBe("fail");
    expect(check.detail).toBe(
      `Node 24.18.1 on ${process.platform}/${process.arch}; the engine override ${ENGINE_DIR_ENV}=${root} (extension 9.9.9) needs >=99.1.`,
    );

    expect(check.remediation).toContain(`the engine override ${ENGINE_DIR_ENV}=${root} (extension 9.9.9), needs Node >=99.1`);
    expect(check.engine).toEqual({ source: "override", version: "9.9.9", range: ">=99.1" });
    expect(check.detail).not.toContain("extension-develop");
  });

  it("reads the override before the project's engine when both are present", () => {
    const root = fakeOverride("9.9.9", ">=1.0");
    process.env[ENGINE_DIR_ENV] = root;
    const project = fakeProject("5.5.5", ">=99.1");

    const check = nodeCheck("24.18.1", project);
    expect(check.status).toBe("pass");
    expect(check.engine?.source).toBe("override");
    expect(check.detail).toContain("extension 9.9.9");
    expect(check.detail).not.toContain("5.5.5");
  });

  it("warns and names the override when it declares no Node range", () => {
    const root = fakeOverride("9.9.9", null);
    process.env[ENGINE_DIR_ENV] = root;

    const check = nodeCheck("24.18.1");
    expect(check.status).toBe("warn");
    expect(check.detail).toContain(`the engine override ${ENGINE_DIR_ENV}=${root} (extension 9.9.9) declares no Node range`);
    expect(check.engine).toEqual({ source: "override", version: "9.9.9", range: null });
  });

  it("names a dead override instead of reading the bundled engine behind it", () => {
    const dir = tmp("mcp-doctor-node-dead-");
    process.env[ENGINE_DIR_ENV] = dir;

    const check = nodeCheck("24.18.1");
    expect(check.status).toBe("warn");
    expect(check.engine?.source).toBe("override");
    expect(check.detail).toContain(`${ENGINE_DIR_ENV}=${dir} (extension unknown) declares no Node range`);
    expect(check.detail).not.toContain("extension-develop");
  });

  it("reads the project's engine when no override is set", () => {
    delete process.env[ENGINE_DIR_ENV];
    delete process.env[ENGINE_BIN_ENV];
    const project = fakeProject("5.5.5", ">=1.0");

    const read = engineNodeRange(project)!;
    expect(read).toMatchObject({ source: "project", engine: "5.5.5", range: ">=1.0" });

    const check = nodeCheck("24.18.1", project);
    expect(check.status).toBe("pass");
    expect(check.detail).toBe(
      `Node 24.18.1 on ${process.platform}/${process.arch}; the project's extension 5.5.5 needs >=1.0.`,
    );

    expect(check.engine).toEqual({ source: "project", version: "5.5.5", range: ">=1.0" });
  });

  it("falls back to the bundled extension-develop when the project has no engine", () => {
    delete process.env[ENGINE_DIR_ENV];
    delete process.env[ENGINE_BIN_ENV];
    const project = tmp("mcp-doctor-node-bare-");

    const withProject = engineNodeRange(project)!;
    const bare = engineNodeRange()!;
    expect(withProject.source).toBe("bundled");
    expect(bare.source).toBe("bundled");
    expect(bare.range).toBe(">=22.12");

    const check = nodeCheck("24.18.1", project);
    expect(check.status).toBe("pass");
    expect(check.detail).toContain(`this server's bundled extension-develop ${bare.engine} needs >=22.12.`);
    expect(check.engine?.source).toBe("bundled");
  });

  posixOnly(
    "the pre-flight answer's node leg names the override, beside the extension-cli leg that already does",
    async () => {
      const root = fakeOverride("9.9.9", ">=99.1");
      process.env[ENGINE_DIR_ENV] = root;

      const result = JSON.parse(await handler({}));
      const node = nodeLeg(result)!;
      const cli = result.value.checks.find((c: { check: string }) => c.check === "extension-cli");

      expect(node.status).toBe("fail");
      expect(node.detail).toContain(`the engine override ${ENGINE_DIR_ENV}=${root} (extension 9.9.9) needs >=99.1`);
      expect(node.engine).toEqual({ source: "override", version: "9.9.9", range: ">=99.1" });
      expect(cli.detail).toContain(`from the engine override ${ENGINE_DIR_ENV}=${root}`);
      expect(result.ok).toBe(false);
    },
    20_000,
  );
});

describe("the doctor's environment answer names the browsers a session can launch (ledger 1532)", () => {
  posixOnly(
    "answers each managed browser found or not, with path and version, without starting one",
    async () => {
      process.env[ENGINE_DIR_ENV] = fakeOverride("9.9.9", ">=18");
      const cache = tmp("mcp-doctor-browsers-");
      process.env.EXT_BROWSERS_CACHE_DIR = cache;
      const started = path.join(cache, "started");
      const firefoxDir = path.join(cache, "firefox", "146.0", "firefox");
      const firefox = path.join(firefoxDir, "firefox");
      fs.mkdirSync(firefoxDir, { recursive: true });
      fs.writeFileSync(firefox, `#!/bin/sh\ntouch "${started}"\necho "Mozilla Firefox 146.0"\n`, { mode: 0o755 });
      fs.writeFileSync(path.join(firefoxDir, "application.ini"), "[App]\nVersion=146.0\n");

      const result = JSON.parse(await handler({}));
      const browsers: Array<{ browser: string; found: boolean; source: string; binaryPath: string | null; version: string | null; remediation?: string }> = result.value.browsers;
      const leg = result.value.checks.find((c: { check: string }) => c.check === "browsers");

      expect(browsers.map((b) => b.browser)).toEqual(expect.arrayContaining(["chrome", "chromium", "edge", "firefox"]));
      expect(browsers.find((b) => b.browser === "firefox")).toEqual({
        browser: "firefox",
        found: true,
        source: "managed",
        binaryPath: firefox,
        version: "146.0",
      });

      for (const missing of browsers.filter((b) => !b.found)) {
        expect(missing.remediation).toContain(`browser: "${missing.browser}"`);
      }

      expect(leg.status).toBe("pass");
      expect(leg.detail).toMatch(/^A session can launch \d+ browsers?[;.]/);
      expect(leg.detail).not.toContain("146.0");
      expect(fs.existsSync(started)).toBe(false);
    },
    20_000,
  );

  posixOnly(
    "answers the version extension_browsers_read detects, Safari's and a bundle without version files alike (ledger 1565)",
    async () => {
      process.env[ENGINE_DIR_ENV] = fakeOverride("9.9.9", ">=18");
      const cache = tmp("mcp-doctor-browser-versions-");
      process.env.EXT_BROWSERS_CACHE_DIR = cache;
      const chromeDir = path.join(cache, "chrome", "140.0.7339.80", "chrome-linux64");
      fs.mkdirSync(chromeDir, { recursive: true });
      fs.writeFileSync(path.join(chromeDir, "chrome"), '#!/bin/sh\necho "Google Chrome for Testing 140.0.7339.80"\n', { mode: 0o755 });
      const compared = ["chrome", ...(fs.existsSync("/Applications/Safari.app/Contents/MacOS/Safari") && process.platform === "darwin" ? ["safari"] : [])];

      const result = JSON.parse(await handler({}));
      const detected: Array<{ browser: string; version: string | null }> = JSON.parse(await detectBrowsers(compared)).value.detected;
      const leg = result.value.checks.find((c: { check: string }) => c.check === "browsers");

      for (const browser of compared) {
        const fromDetect = detected.find((d) => d.browser === browser)?.version;
        const fromDoctor = result.value.browsers.find((b: { browser: string }) => b.browser === browser);
        expect(fromDetect).toBeTruthy();
        expect(fromDoctor.version).toBe(fromDetect);
        expect(leg.detail).not.toContain(fromDetect);
      }
    },
    20_000,
  );
});
