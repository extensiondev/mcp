import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { DEFAULT_SERVER_OPTIONS, setServerOptions } from "../lib/tool-policy";

import type * as ExecModule from "../lib/exec";

let summaryOverride: Record<string, unknown> = {};
let engineTheInstallLeaves: string | null = null;
vi.mock("../lib/exec", async (importOriginal) => {
  const actual = await importOriginal<typeof ExecModule>();

  return {
    ...actual,
    runExtensionCli: async (args: string[]) => {
      const browser = browserFromCliArgs(args);
      const answer = buildCliAnswer(args[1]!, browser);
      writeEngineDist(args[1]!, browser);

      if (engineTheInstallLeaves && args[0] === "build") {
        fs.mkdirSync(path.join(args[1]!, "node_modules", "extension"), { recursive: true });
        fs.writeFileSync(path.join(args[1]!, "node_modules", "extension", "package.json"), JSON.stringify({ name: "extension", version: engineTheInstallLeaves }));
      }

      const frame = JSON.parse(answer.stdout) as { value: { summaries: Array<Record<string, unknown>> } };
      frame.value.summaries = frame.value.summaries.map((s) => ({ ...s, ...summaryOverride }));
      answer.stdout = `${JSON.stringify(frame)}\n`;

      return answer;
    },
  };
});

vi.mock("../lib/npm-latest", () => ({ npmLatest: async () => "9.9.9" }));

const build = await import("../tools/build");
const analyze = await import("../tools/analyze");
const { buildCliAnswer, browserFromCliArgs, writeEngineDist } = await import("./fixtures/engine-answers");

const tmpDirs: string[] = [];

function project(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-build-lint-"));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture", private: true }));
  srcManifest(dir);

  return dir;
}

function srcManifest(dir: string): void {
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Fixture", version: "1.0.0" }));
}

function bareSrcProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-build-bare-"));
  tmpDirs.push(dir);
  srcManifest(dir);

  return dir;
}

function staleNote(dir: string): string {
  const note = path.join(dir, "dist", "amo-reviewer-note.md");
  fs.mkdirSync(path.dirname(note), { recursive: true });
  fs.writeFileSync(note, "# Notes to reviewer\n\nMANIFEST_UPDATE_URL\n");
  const old = new Date(Date.now() - 6 * 60 * 60 * 1000);
  fs.utimesSync(note, old, old);

  return note;
}

afterEach(() => {
  setServerOptions(DEFAULT_SERVER_OPTIONS);
  summaryOverride = {};
  engineTheInstallLeaves = null;
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const TOOLCHAIN = { node: "v24.18.1", extension_js: "4.1.36", package_manager: { name: "npm", version: "12.0.2" } };

describe("425: a skipped AMO lint is answered, with the install line, and a stale reviewer note is named", () => {
  it("asks for no addons-linter install when the platform lints the build, and keeps the line for a submit by hand", async () => {
    summaryOverride = { addon_lint: { status: "missing" } };

    const result = JSON.parse(await build.handler({ projectPath: project(), browser: "firefox" }));

    expect(result.value.addonLint).toEqual({ status: "missing", installHint: "npm install -D addons-linter, only to submit by hand: extension.dev lints the Firefox builds it makes" });
    expect(result.warnings.join(" ")).not.toContain("addons-linter");
  });

  it("over 2 MiB of text files, answers value.addonLint missing with the install hint, warns with the config key, and calls the earlier note stale", async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, "src", "big.js"), "x".repeat(2 * 1024 * 1024));
    const note = staleNote(dir);
    summaryOverride = { addon_lint: { status: "missing" } };

    const result = JSON.parse(await build.handler({ projectPath: dir, browser: "firefox" }));

    expect(result.ok).toBe(true);
    expect(result.value.addonLint).toEqual({ status: "missing", installHint: "npm install -D addons-linter" });
    const skipped = result.warnings.find((w: string) => w.includes("addons-linter is not installed"));
    expect(skipped).toContain("npm install -D addons-linter");
    expect(skipped).toContain("commands.build.addonLint");
    const stale = result.warnings.find((w: string) => w.includes("stale"));
    expect(stale).toContain(note);
    expect(stale).toContain("earlier build");
  });

  it("answers linted with the finding count and the note this build wrote, and no stale warning", async () => {
    const dir = project();
    summaryOverride = { addon_lint: { status: "linted", findings: 3 } };
    const note = path.join(dir, "dist", "amo-reviewer-note.md");
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, "# Notes to reviewer\n");

    const result = JSON.parse(await build.handler({ projectPath: dir, browser: "firefox" }));

    expect(result.value.addonLint).toEqual({ status: "linted", findings: 3, reviewerNotePath: note });
    expect(result.warnings.join(" ")).not.toContain("stale");
    expect(result.warnings.join(" ")).not.toContain("addons-linter is not installed");
  });

  it("carries a browser skip as data only, and nothing when the engine wrote no addon_lint", async () => {
    const dir = project();
    summaryOverride = { addon_lint: { status: "skipped", reason: "browser" } };

    const skipped = JSON.parse(await build.handler({ projectPath: dir }));

    expect(skipped.value.addonLint).toEqual({ status: "skipped", reason: "browser" });
    expect(skipped.warnings.join(" ")).not.toContain("addons-linter");

    summaryOverride = { addon_lint: undefined };
    const none = JSON.parse(await build.handler({ projectPath: project() }));

    expect(none.value.addonLint).toBeUndefined();
  });
});

describe("424: the build answers the toolchain the engine recorded instead of asking the person to copy it by hand", () => {
  it("answers value.toolchain from summary.toolchain", async () => {
    const dir = project();
    summaryOverride = { toolchain: TOOLCHAIN };

    const result = JSON.parse(await build.handler({ projectPath: dir }));

    expect(result.value.toolchain).toEqual({ node: "v24.18.1", extensionJs: "4.1.36", extensionJsSource: "server-pin", packageManager: { name: "npm", version: "12.0.2" } });
  });

  it("1762: labels the server's pinned engine as the server's and names the project's declared and installed Extension.js beside it", async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture", private: true, devDependencies: { extension: "^4.1.32" } }));
    summaryOverride = { toolchain: { ...TOOLCHAIN, extension_js: "4.4.2" } };
    engineTheInstallLeaves = "4.1.32";

    const result = JSON.parse(await build.handler({ projectPath: dir, browser: "chrome" }));
    const note = (result.warnings as string[]).find((line) => line.includes("pinned extension@4.4.2"));

    expect(result.value.toolchain).toMatchObject({ extensionJs: "4.4.2", extensionJsSource: "server-pin", extensionJsDeclared: "^4.1.32", extensionJsInstalled: "4.1.32" });
    expect(note).toContain("not the project's own Extension.js");
    expect(note).toContain("declares extension ^4.1.32 and now has extension@4.1.32 in node_modules/extension");
  });

  it("says a build that ran the server's pin leaves a project with no Extension.js of its own, with the newer version npm has", async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fixture", private: true }));
    summaryOverride = { toolchain: TOOLCHAIN };

    const note = (JSON.parse(await build.handler({ projectPath: dir, browser: "chrome" })).warnings as string[]).find((line) => line.includes("does not depend on Extension.js"));

    expect(note).toContain("extension@4.1.36");
    expect(note).toContain("npm has 9.9.9");
    expect(note).toContain('template: "none"');
  });

  it("1762: names the server's pin beside the project's own engine when the two differ", () => {
    const chain = build.toolchainValue({ toolchain: { ...TOOLCHAIN, extension_js: "4.1.32" } }, { source: "project", pin: "4.4.4", declared: "^4.1.32", installed: "4.1.32" });

    expect(chain).toEqual({ node: "v24.18.1", extensionJs: "4.1.32", extensionJsSource: "project", extensionJsServerPin: "4.4.4", extensionJsDeclared: "^4.1.32", extensionJsInstalled: "4.1.32", packageManager: { name: "npm", version: "12.0.2" } });
    expect(build.serverPinBuildNote("/p", chain)).toBeNull();
  });

  it("1744: says the build ran the pin and the install left an engine the run tools refuse, with the upgrade in the project's package manager", async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    summaryOverride = { toolchain: { ...TOOLCHAIN, extension_js: "4.4.2" } };
    engineTheInstallLeaves = "2.0.0-rc.23";

    const result = JSON.parse(await build.handler({ projectPath: dir, browser: "chrome" }));
    const warning = (result.warnings as string[]).find((line) => line.includes("2.0.0-rc.23"));

    expect(result.status).toBe("built");
    expect(warning).toMatch(/had no node_modules\/extension when it started; the install it ran put the project's own extension@2\.0\.0-rc\.23 there/);
    expect(warning).toContain("the next extension_build included");
    expect(warning).toContain("pnpm add -D extension@");
    expect(warning).not.toContain("npm i -D");

    engineTheInstallLeaves = null;
    const again = JSON.parse(await build.handler({ projectPath: dir, browser: "chrome" }));

    expect((again.warnings as string[]).join(" ")).not.toContain("the install it ran put");
  });

  it("leaves toolchain out when the engine wrote none", async () => {
    const result = JSON.parse(await build.handler({ projectPath: project() }));

    expect(result.value.toolchain).toBeUndefined();
  });
});

describe("a Firefox build says the missing data collection declaration once", () => {
  const ENGINE_LINE =
    '⚠ ⏵⏵⏵ addons.mozilla.org requires browser_specific_settings.gecko.data_collection_permissions for new add-ons.\n  │ Declare {"required": ["none"]} if this extension transmits no data.';

  it.each([
    ["with the manifest check", {}],
    ["with validation skipped", { skipValidation: true }],
  ])("%s, says it in value.reviewRisks alone, with the owner's rule, and warnings carry neither the validator's line nor the engine's", async (_label, extra) => {
    const dir = project();
    summaryOverride = { warnings_count: 1, warnings: [ENGINE_LINE] };

    const text = await build.handler({ projectPath: dir, browser: "firefox", ...extra });
    const result = JSON.parse(text);
    const risk = result.value.reviewRisks.find((r: { code: string }) => r.code === "FIREFOX_DATA_COLLECTION_MISSING");

    expect(result.ok).toBe(true);
    expect(risk.fix).toContain("Ask the owner what the extension collects");
    expect(risk.fix).toContain("Do not fill it in for them or suggest a value");
    expect(result.warnings.filter((w: string) => w.includes("data_collection_permissions"))).toEqual([]);
    expect(text.split("data_collection_permissions")).toHaveLength(3);
    expect(result.value.buildWarningsTruncated).toBeUndefined();
  });

  it("928: repeats the validator's line to write the Firefox add-on ID now, with the proposed value in value.proposedGeckoId, and the declaration rule names the declaration alone", async () => {
    const dir = project();
    summaryOverride = {};

    const result = JSON.parse(await build.handler({ projectPath: dir, browser: "firefox" }));
    const lines = result.warnings.filter((w: string) => w.includes("no browser_specific_settings.gecko.id"));
    const risk = result.value.reviewRisks.find((r: { code: string }) => r.code === "FIREFOX_DATA_COLLECTION_MISSING");

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Write it now as firefox:browser_specific_settings.gecko.id with the value "fixture@example.com"');
    expect(lines[0]).toContain("It is provisional and locks at the first Firefox submission, so tell the owner you wrote it and that they can change it before then.");
    expect(result.value.proposedGeckoId).toBe("fixture@example.com");
    expect(risk.fix).toContain("Do not fill it in for them or suggest a value. This rule is about the declaration alone.");

    const chrome = JSON.parse(await build.handler({ projectPath: dir, browser: "chrome" }));

    expect(chrome.value.proposedGeckoId).toBeUndefined();
  });
});

describe("a Firefox build says the missing add-on ID once", () => {
  const ENGINE_ID_LINE =
    "⚠ ⏵⏵⏵ The manifest sets no browser_specific_settings.gecko.id, so Firefox has no add-on ID for this extension.\nWithout one, Firefox gives the add-on a new ID on each launch, so its storage does not survive a relaunch, and addons.mozilla.org assigns one on the first upload that every later upload must carry.\nSet firefox:browser_specific_settings.gecko.id in manifest.json to an email-like string such as my-extension@example.com.";
  const namesTheId = (line: string): boolean => line.includes("browser_specific_settings.gecko.id");

  it("drops the engine's line and its example value when the manifest check states the ID to write", async () => {
    summaryOverride = { warnings_count: 1, warnings: [ENGINE_ID_LINE] };

    const text = await build.handler({ projectPath: project(), browser: "firefox" });
    const lines = (JSON.parse(text).warnings as string[]).filter(namesTheId);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('with the value "fixture@example.com"');
    expect(text).not.toContain("my-extension@example.com");
  });

  it("keeps the engine's line when validation was skipped and nothing else states the ID", async () => {
    summaryOverride = { warnings_count: 1, warnings: [ENGINE_ID_LINE] };

    const result = JSON.parse(await build.handler({ projectPath: project(), browser: "firefox", skipValidation: true }));

    expect((result.warnings as string[]).filter(namesTheId)).toEqual([expect.stringContaining("my-extension@example.com")]);
  });
});

describe("a build says a finding the engine codes and the manifest check repeats once, in the engine's coded line", () => {
  const ENGINE_LINE =
    'W_PERMISSION_MISMATCH: manifest.json does not declare the "management" permission, but src/background.js uses chrome.management. Nothing grants it here, so in the packaged build that call fails. Add "management" to permissions in manifest.json.';
  const namesManagement = (line: string): boolean => line.includes('"management"');

  function managementProject(): string {
    const dir = project();
    fs.writeFileSync(
      path.join(dir, "src", "manifest.json"),
      JSON.stringify({ manifest_version: 3, name: "Fixture", version: "1.0.0", background: { service_worker: "background.js" } }),
    );

    fs.writeFileSync(path.join(dir, "src", "background.js"), "chrome.management.getAll().then((all) => console.log(all.length));\n");

    return dir;
  }

  it("keeps the engine's W_PERMISSION_MISMATCH line and drops the manifest check's line for the same permission", async () => {
    summaryOverride = { warnings_count: 1, warnings: [ENGINE_LINE] };

    const result = JSON.parse(await build.handler({ projectPath: managementProject(), browser: "chrome" }));

    expect((result.warnings as string[]).filter(namesManagement)).toEqual([ENGINE_LINE]);
  });

  it("keeps the manifest check's line when the engine does not report that permission", async () => {
    summaryOverride = { warnings_count: 1, warnings: [ENGINE_LINE.replaceAll("management", "bookmarks")] };

    const result = JSON.parse(await build.handler({ projectPath: managementProject(), browser: "chrome" }));

    expect((result.warnings as string[]).filter(namesManagement)).toEqual([expect.stringMatching(/^Code calls chrome\.management but "management" is not in permissions/)]);
  });
});

describe("916: a build answer says each review risk once and stays light", () => {
  function riskyProject(): string {
    const dir = project();
    fs.writeFileSync(
      path.join(dir, "src", "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "Fixture",
        version: "1.0.0",
        icons: { 128: "icon.png" },
        browser_specific_settings: { gecko: { id: "fixture@example.com" } },
        content_scripts: [{ matches: ["<all_urls>"], js: ["content.js"] }],
      }),
    );

    fs.writeFileSync(path.join(dir, "src", "content.js"), "console.log('ok')\n");
    fs.writeFileSync(path.join(dir, "src", "icon.png"), "");

    return dir;
  }

  it("carries each risk in value.reviewRisks and names its code in one Store review line, never its message or fix a second time", async () => {
    const dir = riskyProject();
    summaryOverride = { addon_lint: { status: "missing" }, toolchain: TOOLCHAIN };

    const text = await build.handler({ projectPath: dir, browser: "firefox" });
    const result = JSON.parse(text);
    const risks: Array<{ code: string; message: string; fix: string }> = result.value.reviewRisks;
    const pointers = result.warnings.filter((w: string) => w.startsWith("Store review:"));

    expect(risks.map((risk) => risk.code)).toEqual(expect.arrayContaining(["BROAD_HOST_ACCESS", "FIREFOX_DATA_COLLECTION_MISSING"]));
    expect(pointers).toHaveLength(1);
    expect(pointers[0]).toContain("value.reviewRisks");

    for (const risk of risks) {
      expect(pointers[0], risk.code).toContain(risk.code);
      expect(text.split(JSON.stringify(risk.message).slice(1, -1)), risk.code).toHaveLength(2);
      expect(text.split(JSON.stringify(risk.fix).slice(1, -1)), risk.code).toHaveLength(2);
    }
  });

  it("934: a build that ships a .wasm the manifest cannot compile carries the risk once, and the validator's WebAssembly line is not said beside it", async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, "src", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Fixture", version: "1.0.0", background: { service_worker: "background.js" } }));
    fs.writeFileSync(path.join(dir, "src", "background.js"), 'WebAssembly.instantiateStreaming(fetch(new URL("add.wasm", import.meta.url)));\n');
    fs.writeFileSync(path.join(dir, "src", "add.wasm"), "");

    const text = await build.handler({ projectPath: dir, browser: "chrome" });
    const result = JSON.parse(text);
    const risk = result.value.reviewRisks.find((r: { code: string }) => r.code === "WASM_GRANT_MISSING");

    expect(risk.files).toEqual(["add.wasm"]);
    expect(result.warnings.find((w: string) => w.startsWith("Store review:"))).toContain("WASM_GRANT_MISSING");
    expect(text.split("'wasm-unsafe-eval'; object-src 'self'")).toHaveLength(2);
    expect(result.warnings.join("\n")).not.toMatch(/^WebAssembly:/m);
  });

  it("answers a Firefox build with two review risks, a missing lint, a toolchain and the STORE.md line of ledgers 919 and 947 in under 3,000 characters, with a hint under 300 that names the command a person runs, and no output tail the fields already carry", async () => {
    setServerOptions({ features: ["local"], noShip: false });

    const dir = riskyProject();
    summaryOverride = { addon_lint: { status: "missing" }, toolchain: TOOLCHAIN };

    const text = (await build.handler({ projectPath: dir, browser: "firefox" }))
      .split(JSON.stringify(dir).slice(1, -1))
      .join("/work")
      .split("\\\\")
      .join("/");
    const result = JSON.parse(text);

    expect(result.ok).toBe(true);
    expect(text.length, `${text.length} characters`).toBeLessThanOrEqual(3_000);
    expect(result.hint.length, result.hint).toBeLessThanOrEqual(300);
    expect(result.hint).toMatch(/^The production build is in \/work\/dist\/firefox\. /);
    expect(result.hint).toContain("Without this server, a person runs `npx extension start --browser=firefox`, which opens firefox with the extension loaded.");
    expect(result.value.runCommand).toBe("npx extension start --browser=firefox");
    expect(result.value).not.toHaveProperty("output");
    expect(result.value.outputPath).toBe("/work/dist/firefox");
  });

  it("919: says once, in warnings, to write STORE.md with a justification for each declared permission, host permission and content script match, and names no data-use value", async () => {
    const dir = riskyProject();

    const missing = JSON.parse(await build.handler({ projectPath: dir, browser: "firefox", zip: true }));
    const lines = missing.warnings.filter((w: string) => w.includes("STORE.md"));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`No STORE.md is in ${dir}. Write it there now from the manifest and the code`);
    expect(lines[0]).toContain("## Chrome Web Store with a ### Permissions justification bullet per declared permission, host permission and content script match");
    expect(lines[0]).toContain("## Firefox Add-ons with ### Reviewer notes, ## Edge Add-ons");
    expect(lines[0]).toContain('extension_docs_search "STORE.md" has the rest');
    expect(lines[0]).toContain("Leave only its data-use and privacy rows unanswered");
    expect(lines[0]).not.toMatch(/none|collects nothing|no data/i);
    expect(missing.hint).not.toContain("STORE.md");

    fs.writeFileSync(path.join(dir, "STORE.md"), "# Store metadata\n");

    const present = JSON.parse(await build.handler({ projectPath: dir, browser: "chrome" }));
    const checks = present.warnings.filter((w: string) => w.includes("STORE.md"));

    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatch(/^Chrome Web Store: "### Permissions justification" in STORE\.md gives no reason for <all_urls>/);

    const clean = riskyProject();
    fs.writeFileSync(path.join(clean, "src", "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Fixture", version: "1.0.0", icons: { 128: "icon.png" } }));
    fs.writeFileSync(path.join(clean, "STORE.md"), "# Store metadata\n");

    const quiet = JSON.parse(await build.handler({ projectPath: clean }));

    expect(quiet.value.reviewRisks).toBeUndefined();
    expect(quiet.warnings.join(" ")).not.toContain("STORE.md");
  });

  it("919: a missing 128 pixel icon is a review risk with its fix, said by the risk alone", async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, "STORE.md"), "# Store metadata\n");

    const text = await build.handler({ projectPath: dir });
    const result = JSON.parse(text);
    const risk = result.value.reviewRisks.find((r: { code: string }) => r.code === "ICON_128_MISSING");

    expect(risk.fix).toContain('add "icons": { "128": "icons/icon-128.png" } to the manifest');
    expect(result.warnings.find((w: string) => w.startsWith("Store review:"))).toContain("ICON_128_MISSING");
    expect(result.warnings.filter((w: string) => w.includes("No 128x128 icon declared"))).toEqual([]);
    expect(text.split("128x128")).toHaveLength(3);
  });

  it("the missing icon fix names the 128 pixel PNG the project already holds, and a placeholder to save and report when it holds none", async () => {
    const dir = project();
    fs.writeFileSync(path.join(dir, "STORE.md"), "# Store metadata\n");
    const fixOf = async () => JSON.parse(await build.handler({ projectPath: dir })).value.reviewRisks.find((r: { code: string }) => r.code === "ICON_128_MISSING").fix;

    expect(await fixOf()).toContain('save a plain placeholder PNG there as icons/icon-128.png, add "icons": { "128": "icons/icon-128.png" } to the manifest, build again and tell the owner it is a placeholder');

    fs.mkdirSync(path.join(dir, "src", "images"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "images", "logo.png"), Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.from([0, 0, 0, 128, 0, 0, 0, 128, 8, 6, 0, 0, 0])]));

    expect(await fixOf()).toBe('images/logo.png under the manifest\'s folder is 128x128: add "icons": { "128": "images/logo.png" } to the manifest and build again.');
  });
});

describe("925: one project root an answer, the folder the engine built from", () => {
  it("answers a src manifest with no package.json from the folder passed, where the engine writes dist from 4.2.0, with no root line", async () => {
    const dir = bareSrcProject();

    const result = JSON.parse(await build.handler({ projectPath: dir, browser: "chrome", zip: true }));

    expect(result.ok).toBe(true);
    expect(result.value).not.toHaveProperty("projectRoot");
    expect(result.value.outputPath).toBe(path.join(dir, "dist", "chrome"));
    expect(fs.existsSync(path.join(dir, "src", "dist"))).toBe(false);
    expect(result.warnings.filter((w: string) => w.startsWith("Project root:"))).toEqual([]);
    expect(result.warnings.find((w: string) => w.includes("STORE.md is in"))).toContain(`No STORE.md is in ${dir}. Write it there now`);
    expect(result.hint).toContain(`The production build is in ${path.join(dir, "dist", "chrome")}.`);
  });

  it("lets extension_analyze read that build from the projectPath the build was given", async () => {
    const dir = bareSrcProject();
    await build.handler({ projectPath: dir, browser: "chrome" });

    const analyzed = JSON.parse(await analyze.handler({ projectPath: dir, browser: "chrome" }));

    expect(analyzed.ok).toBe(true);
    expect(analyzed.value).not.toHaveProperty("projectRoot");
    expect(analyzed.warnings.filter((w: string) => w.startsWith("Project root:"))).toEqual([]);
    expect(analyzed.warnings.find((w: string) => w.includes("STORE.md is in"))).toContain(`No STORE.md is in ${dir}. Write it there now`);
  });

  it("reads a STORE.md already beside src and asks for no second one", async () => {
    const dir = bareSrcProject();
    fs.writeFileSync(path.join(dir, "STORE.md"), "## Chrome Web Store\n");

    const result = JSON.parse(await build.handler({ projectPath: dir, browser: "chrome" }));

    expect(result.warnings.filter((w: string) => w.includes("No STORE.md"))).toEqual([]);
  });

  it("names no root and adds no line when a package.json sits beside src, the conventional layout", async () => {
    const dir = project();

    const result = JSON.parse(await build.handler({ projectPath: dir, browser: "chrome", zip: true }));

    expect(result.value).not.toHaveProperty("projectRoot");
    expect(result.value.outputPath).toBe(path.join(dir, "dist", "chrome"));
    expect(result.warnings.filter((w: string) => w.startsWith("Project root:"))).toEqual([]);
    expect(result.warnings.find((w: string) => w.includes("STORE.md is in"))).toContain(`No STORE.md is in ${dir}.`);
  });
});
