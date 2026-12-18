import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, vi, afterEach } from "vitest";

import { ENGINE_BIN_ENV, ENGINE_DIR_ENV } from "../lib/engine-override";
import { DEFAULT_SERVER_OPTIONS, setServerOptions } from "../lib/tool-policy";
import { PINNED_COMMIT } from "../lib/template-artifact-source";
import { PURPOSE_PINNED_COMMIT } from "../lib/purpose-templates";
import { parseStoreMd } from "../lib/store-md";
import { listingForStore, parseStoreMdListing } from "../lib/store-md-listing";
import { reviewerNoteBuildLine } from "../lib/store-md-toolchain";
import { scaffoldScripts } from "./fixtures/scaffolder-answers";

let scaffoldTarget = "";
let withGit = false;
let withScripts = false;
let recordRef: string | null = null;
let refSeen: string | undefined;
let withStoreMd = false;
let depsLeftOut = false;
let withLockfile = false;
let themeManifest: Record<string, unknown> | null = null;

const SAMPLE_STORE_MD = `# Store metadata

## Listing

- Name: javascript
- Category: TODO one per store, for example Productivity (Chrome Web Store,
  Firefox Add-ons, Edge Add-ons), Utilities (App Store)
  <!-- One category per store. -->

- Firefox data collection: none

Remote code: none. Every script ships inside the package, which is the
answer to the remote code question on Chrome and Edge.

## Firefox Add-ons

### Reviewer notes

TODO the steps a reviewer follows to exercise the extension.

Build from source with Node 22.12.0 and npm 10.9.0 (replace both with the
output of node --version and npm --version on the machine that built the
upload): run npm install, then npx extension build --browser firefox. The
upload is dist/firefox, byte for byte. Upload the repository at the built
commit as the source archive.

### Release notes

TODO what changed for users in this version, in their words.
`;

vi.mock("extension-create", () => ({
  extensionCreate: vi.fn(async (_input: string, opts: { template: string; logger?: { log: (line: string) => void } }) => {
    opts.logger?.log("probe is ready.\n\nNext steps:\n  1. cd probe\n  2. npm install\n  3. npm run dev");

    const monorepo = opts.template.includes("monorepo");
    const manifestDir = monorepo ? path.join(scaffoldTarget, "packages", "extension", "src") : scaffoldTarget;
    fs.mkdirSync(manifestDir, { recursive: true });
    fs.writeFileSync(path.join(manifestDir, "manifest.json"), JSON.stringify(themeManifest ?? {}));
    if (withGit) fs.mkdirSync(path.join(scaffoldTarget, ".git"));
    if (withStoreMd) fs.writeFileSync(path.join(scaffoldTarget, "STORE.md"), SAMPLE_STORE_MD);
    if (withLockfile) fs.writeFileSync(path.join(scaffoldTarget, "bun.lock"), "{}");

    refSeen = process.env.EXTENSION_CREATE_TEMPLATE_REF;

    if (recordRef) {
      fs.writeFileSync(
        path.join(scaffoldTarget, ".extension-create.json"),
        JSON.stringify({ template: opts.template, source: "codeload", ref: recordRef }),
      );
    }

    if (withScripts) {
      fs.writeFileSync(
        path.join(scaffoldTarget, "package.json"),
        JSON.stringify({
          name: path.basename(scaffoldTarget),
          scripts: scaffoldScripts(opts.template),
          ...(withStoreMd ? { devDependencies: { extension: "^4.1.39" } } : {}),
        }),
      );

      if (monorepo) {
        fs.writeFileSync(
          path.join(scaffoldTarget, "packages", "extension", "package.json"),
          JSON.stringify({ name: "extension" }),
        );
      }
    }

    return {
      projectPath: scaffoldTarget,
      projectName: path.basename(scaffoldTarget),
      template: opts.template,
      depsInstalled: !depsLeftOut,
      packageManager: "bun",
    };
  }),
}));

const create = await import("../tools/create");

const tmpDirs: string[] = [];

function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-create-defaults-"));
  tmpDirs.push(dir);

  return dir;
}

const savedEnv = {
  ref: process.env.EXTENSION_CREATE_TEMPLATE_REF,
  dir: process.env[ENGINE_DIR_ENV],
  bin: process.env[ENGINE_BIN_ENV],
};

afterEach(() => {
  setServerOptions(DEFAULT_SERVER_OPTIONS);
  withGit = false;
  withScripts = false;
  recordRef = null;
  refSeen = undefined;

  for (const [key, value] of [
    ["EXTENSION_CREATE_TEMPLATE_REF", savedEnv.ref],
    [ENGINE_DIR_ENV, savedEnv.dir],
    [ENGINE_BIN_ENV, savedEnv.bin],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  withStoreMd = false;
  depsLeftOut = false;
  withLockfile = false;
  themeManifest = null;

  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("extension_create defaultsApplied", () => {
  it("answers the project path once and marks an explicit parentDir as explicit", async () => {
    const parent = tmpDir();
    scaffoldTarget = path.join(parent, "probe");

    const result = JSON.parse(
      await create.handler({ projectName: "probe", parentDir: parent }),
    );

    expect(result.value.projectPath).toBe(scaffoldTarget);
    expect(result.value.resolvedPath).toBeUndefined();
    expect(result.value.defaultsApplied.parentDir).toContain(parent);
    expect(result.value.defaultsApplied.parentDir).toContain("(explicit)");
    expect(result.value.defaultsApplied.gitInit).toBe(false);
  });

  it("names the server-cwd default when parentDir is omitted", async () => {
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));

    expect(result.value.defaultsApplied.parentDir).toContain(process.cwd());
    expect(result.value.defaultsApplied.parentDir).toContain(
      "default: the MCP server process cwd",
    );
  });

  it("reports the auto-detected package manager and the chrome default", async () => {
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));

    expect(result.value.defaultsApplied.packageManager).toContain("bun");
    expect(result.value.defaultsApplied.packageManager).toContain("auto-detected");
    expect(result.value.defaultsApplied.browser).toContain("chrome");
    expect(result.value.defaultsApplied.browser).toContain("default");
    expect(result.value.defaultsApplied.browser).not.toContain("chromium");
    expect(result.value.scripts).toEqual({});
  });

  it("names the folder each engine script writes, once per script", async () => {
    withScripts = true;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));

    expect(result.value.scripts).toEqual({
      dev: "dist/chromium",
      start: "dist/chromium",
      build: "dist/chromium",
      "build:chrome": "dist/chrome",
      "build:firefox": "dist/firefox",
      "build:edge": "dist/edge",
    });

    expect(result.value.defaultsApplied.browser).toBe(
      "chrome (default for extension_dev and extension_build, dist/chrome; a script with no --browser builds chromium)",
    );

    expect(result.value.nextSteps.join(" ")).not.toContain("bun run dev");
    expect(result.value.manualAlternative).toContain("bun run dev");
  });

  it("says the scaffold is verified without a build and that extension_dev is the next step", async () => {
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));
    const steps: string[] = result.value.nextSteps;

    expect(steps[0]).toBe("The scaffold is complete and verified: it needs no build to check, so do not run a build to verify it.");
    expect(result.value.manifestPath).toBe(path.join(scaffoldTarget, "manifest.json"));
    expect(steps[1]).toMatch(/^Ask the person "Want me to open it in Chrome so you can try it\?" and, on yes, call extension_dev yourself \(projectPath: /);
    expect(steps[1]).toContain(scaffoldTarget);
    expect(steps.join(" ")).not.toMatch(/run build/);
    expect(create.schema.description).toMatch(/verified, so the next step is extension_dev, not a build\./);
  });

  it("resolves a monorepo script's folder under the package the engine builds", async () => {
    withScripts = true;
    scaffoldTarget = path.join(tmpDir(), "mono");

    const result = JSON.parse(
      await create.handler({ projectName: "mono", template: "sidebar-monorepo-turborepo" }),
    );

    expect(result.value.scripts.build).toBe("packages/extension/dist/chromium");
    expect(result.value.scripts["build:chrome"]).toBe("packages/extension/dist/chrome");
  });

  it("writes the Node, package manager and Extension.js versions it runs on and the scaffold's Firefox build script into the STORE.md reviewer note, with no replace-both instruction (ledger 506)", async () => {
    withScripts = true;
    withStoreMd = true;
    scaffoldTarget = path.join(tmpDir(), "probe");
    const node = process.version.slice(1);

    const result = JSON.parse(await create.handler({ projectName: "probe" }));
    const storeMd = fs.readFileSync(path.join(scaffoldTarget, "STORE.md"), "utf8");
    const note = result.value.reviewerNoteToolchain;

    expect(storeMd).not.toContain("replace both");
    expect(storeMd).not.toContain("22.12.0");
    expect(storeMd).not.toContain("npx extension build --browser firefox");
    expect(note).toMatchObject({ node, extensionJs: "4.1.39", buildCommand: "bun run build:firefox", file: path.join(scaffoldTarget, "STORE.md") });
    expect(note.packageManager.name).toBe("bun");
    const opening = `Build from source with Node ${node}, bun`;

    expect(note.sentence.startsWith(opening)).toBe(true);
    expect(note.sentence.slice(opening.length)).toMatch(/^( \d+\.\d+\.\d+)? and Extension\.js 4\.1\.39: run bun install, then bun run build:firefox\.$/);
    expect(storeMd.replace(/\s+/g, " ")).toContain(`${note.sentence} The upload is dist/firefox, byte for byte.`);
    expect(storeMd.split("\n").every((line) => line.length <= 76)).toBe(true);
    expect(reviewerNoteBuildLine(parseStoreMd(storeMd).firefox!.approvalNotes!)).toMatchObject({ sample: false, node, extensionJs: "4.1.39", packageManager: { name: "bun" } });
    expect(note.lockfile).toBeNull();
    expect(result.value.nextSteps).toContain("The project has no lockfile, so a reviewer's bun install can resolve other versions than the upload was built with. Run bun install and commit the bun.lock it writes; the reviewer note then names the lockfile install.");
  });

  it("1542: names the lockfile install in the reviewer note when the scaffold holds the package manager's lockfile, and asks for no lockfile", async () => {
    withScripts = true;
    withStoreMd = true;
    withLockfile = true;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));
    const storeMd = fs.readFileSync(path.join(scaffoldTarget, "STORE.md"), "utf8").replace(/\s+/g, " ");

    expect(result.value.reviewerNoteToolchain.lockfile).toBe("bun.lock");
    expect(result.value.reviewerNoteToolchain.sentence).toMatch(/: run bun install --frozen-lockfile, then bun run build:firefox\.$/);
    expect(storeMd).toContain("run bun install --frozen-lockfile, then bun run build:firefox.");
    expect(result.value.nextSteps.join(" ")).not.toContain("no lockfile");
  });

  it("1550, 1585: rewrites the template's example Category to one every store takes and leaves owner rows unanswered", async () => {
    withStoreMd = true;
    scaffoldTarget = path.join(tmpDir(), "probe");

    await create.handler({ projectName: "probe" });
    const storeMd = fs.readFileSync(path.join(scaffoldTarget, "STORE.md"), "utf8");
    const example = /- Category: TODO one per store, for example ([^<]*?)\n {2}<!--/.exec(storeMd)![1]!.replace(/\s+/g, " ");
    const parsed = parseStoreMdListing(`## Listing\n\n- Category: ${example}\n`);

    expect(example).toBe("Productivity (Chrome: Tools, Firefox: Other, Safari: Utilities)");
    expect(storeMd).toMatch(/^- Firefox data collection: TODO \(owner\)$[^]*^Remote code: TODO \(owner\)\./m);
    expect(storeMd).not.toMatch(/Remote code: none|data collection: none/);
    expect(storeMd.split("\n").every((line) => line.length <= 76)).toBe(true);

    for (const [store, category] of [["chrome", "Tools"], ["edge", "Productivity"], ["firefox", "Other"], ["safari", "Utilities"]] as const) {
      const read = listingForStore(parsed, store);

      expect(read.listing.categories).toEqual([category]);
      expect(read.unread.categories).toBeUndefined();
    }
  });

  it("a theme-shaped template keeps its STORE.md's none answers for remote code and data collection, and points edits at extension_theme_verify", async () => {
    withStoreMd = true;
    themeManifest = {
      manifest_version: 3,
      name: "theme",
      version: "0.0.1",
      icons: { "48": "images/icon.png" },
      "chromium:theme": { colors: { frame: [0, 0, 0], toolbar: [20, 20, 20] } },
      "firefox:theme": { colors: { frame: [0, 0, 0], tab_background_text: [255, 255, 255] } },
    };

    setServerOptions({ features: ["local", "platform", "extras"], noShip: false });
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe", template: "theme" }));
    const storeMd = fs.readFileSync(path.join(scaffoldTarget, "STORE.md"), "utf8");
    const steps = result.value.nextSteps.join("\n");

    expect(storeMd).toMatch(/^- Firefox data collection: none$/m);
    expect(storeMd).toMatch(/^Remote code: none\./m);
    expect(storeMd).not.toContain("TODO (owner)");
    expect(steps).toContain(`call extension_theme_verify (manifestPath: ${path.join(scaffoldTarget, "manifest.json")})`);
    expect(steps).not.toContain("extension_manifest_validate");
  });

  it("answers no reviewerNoteToolchain when the scaffold wrote no STORE.md", async () => {
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));

    expect(result.value.reviewerNoteToolchain).toBeUndefined();
  });

  it("tells the person in one sentence what STORE.md is, and says nothing of it when the scaffold wrote none (ledger 533)", async () => {
    withStoreMd = true;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const withFile = JSON.parse(await create.handler({ projectName: "probe" }));

    expect(withFile.value.sayToPerson).toBe("I also wrote a store listing draft (STORE.md). It is only used when you submit to a store and never ships in the extension.");
    expect(withFile.value.nextSteps.join(" ")).toContain("Say value.sayToPerson to the person as it is");

    withStoreMd = false;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const without = JSON.parse(await create.handler({ projectName: "probe" }));

    expect(without.value.sayToPerson).toBeUndefined();
    expect(JSON.stringify(without.value.nextSteps)).not.toContain("STORE.md");
  });

  it("admits when the scaffolder initialized a git repository", async () => {
    withGit = true;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));

    expect(result.value.defaultsApplied.gitInit).toBe(true);
  });

  it("keeps the engine's log out of warnings when install: false was asked, and carries it when an asked install did not happen", async () => {
    depsLeftOut = true;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const asked = JSON.parse(await create.handler({ projectName: "probe", install: false }));

    expect(asked.value.depsInstalled).toBe(false);
    expect(asked.warnings.join("\n")).not.toContain("Next steps:");
    expect(asked.warnings.join("\n")).not.toContain("probe is ready.");
    expect(asked.value.nextSteps.join(" ")).toContain("Dependencies were not installed: run `bun install`");

    scaffoldTarget = path.join(tmpDir(), "probe");

    const failed = JSON.parse(await create.handler({ projectName: "probe" }));

    expect(failed.value.depsInstalled).toBe(false);
    expect(failed.warnings.join("\n")).toContain("probe is ready.");
  });

  it("970: with the platform tools off, the ship step names no platform tool and says how to turn them on", async () => {
    setServerOptions({ features: ["local"], noShip: false });
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));
    const steps: string[] = result.value.nextSteps;
    const ship = steps[steps.length - 1]!;

    expect(JSON.stringify(steps)).not.toMatch(/extension_project_create|extension_publish/);
    expect(ship).toMatch(/^To ship: extension_create scaffolds and runs locally, it does not host\./);
    expect(ship).toContain("add platform to --features (or EXTENSION_DEV_FEATURES)");
  });

  it("490 and 489: the ship step names extension_project_create straight from the scaffolded folder, no push, never the /new?template deploy link", async () => {
    setServerOptions({ features: ["local", "platform"], noShip: false });
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe", template: "content-react" }));
    const steps: string[] = result.value.nextSteps;
    const ship = steps[steps.length - 1]!;

    expect(result.value.deployUrl).toBeUndefined();
    expect(result.value.ship).toBeUndefined();
    expect(ship).toMatch(/^To ship: extension_create scaffolds and runs locally, it does not host\./);
    expect(ship).toContain(`extension_project_create (project: '<workspace>/probe', projectPath: '${scaffoldTarget}')`);
    expect(ship).toContain("no GitHub push needed");
    expect(ship).toContain("repo: '<owner>/<repo>' instead of projectPath");
    expect(ship).not.toContain("push this directory");
    expect(ship).not.toContain("to deploy this template");
    expect(ship).not.toMatch(/Open https?:\/\//);
  });

  it("493: the scaffolder is handed the catalog's commit and the answer names the commit the scaffold record carries", async () => {
    delete process.env.EXTENSION_CREATE_TEMPLATE_REF;
    recordRef = PINNED_COMMIT;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe", template: "content-react" }));

    expect(refSeen).toBe(PINNED_COMMIT);
    expect(process.env.EXTENSION_CREATE_TEMPLATE_REF).toBeUndefined();
    expect(result.value.sourceCommit).toBe(PINNED_COMMIT);
    expect(result.value.template).toBe("content-react");
    expect(result.warnings.join(" ")).not.toContain("while extension_templates_read describes");
  });

  it("a purpose slug is scaffolded from extensiondev/templates at the purpose pin and answers that commit with no corpus warning", async () => {
    const { extensionCreate } = await import("extension-create");
    delete process.env.EXTENSION_CREATE_TEMPLATE_REF;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe", template: "ask-this-page" }));

    expect(vi.mocked(extensionCreate).mock.lastCall?.[1]?.template).toBe(
      `https://github.com/extensiondev/templates/tree/${PURPOSE_PINNED_COMMIT}/templates/ask-this-page`,
    );

    expect(result.ok).toBe(true);
    expect(result.value.sourceCommit).toBe(PURPOSE_PINNED_COMMIT);
    expect(result.warnings.join(" ")).not.toContain("while extension_templates_read describes");

    await create.handler({ projectName: "probe", template: "content-react" });

    expect(vi.mocked(extensionCreate).mock.lastCall?.[1]?.template).toBe("content-react");
  });

  it("493: a scaffold recorded at another commit is named beside the catalog's, and a person's own ref is kept", async () => {
    const theirs = "6443985200d0a27526662fc7be5d13fe66a0fa2b";
    process.env.EXTENSION_CREATE_TEMPLATE_REF = theirs;
    recordRef = theirs;
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe", template: "content-react" }));

    expect(refSeen).toBe(theirs);
    expect(process.env.EXTENSION_CREATE_TEMPLATE_REF).toBe(theirs);
    expect(result.value.sourceCommit).toBe(theirs);
    expect(result.warnings).toContainEqual(
      expect.stringContaining(`The scaffold came from extension-js/templates at ${theirs} while extension_templates_read describes ${PINNED_COMMIT}`),
    );
  });

  it("496: a dead EXTENSION_MCP_ENGINE_DIR turns the open step into fix or unset it, with the refusal's own words", async () => {
    const empty = tmpDir();
    process.env[ENGINE_DIR_ENV] = empty;
    delete process.env[ENGINE_BIN_ENV];
    scaffoldTarget = path.join(tmpDir(), "probe");

    const result = JSON.parse(await create.handler({ projectName: "probe" }));
    const steps: string[] = result.value.nextSteps;

    expect(result.ok).toBe(true);
    expect(steps[1]).toMatch(/^Fix or unset EXTENSION_MCP_ENGINE_DIR before extension_dev, extension_build or extension_start, which can only refuse until then: /);
    expect(steps[1]).toContain(`EXTENSION_MCP_ENGINE_DIR=${empty} names no engine bin`);
    expect(steps[1]).toContain("extension_doctor shows the paths it expects");
    expect(steps[1].indexOf("Fix or unset")).toBeLessThan(steps[1].indexOf("call extension_dev yourself"));
    expect(result.warnings).toContainEqual(expect.stringContaining(`EXTENSION_MCP_ENGINE_DIR=${empty} names no engine bin`));
  });

  it.each([
    ["a name that climbs out with ../", "../outside/probe"],
    ["a name that climbs out past a nested segment", "nested/../../probe"],
    ["an absolute name outside it", path.join(os.tmpdir(), "mcp-create-elsewhere", "probe")],
    ["an empty name", ""],
    ["a name that is parentDir itself", "."],
    ["a name that comes back to parentDir", "nested/.."],
  ])("refuses %s under an explicit parentDir and writes nothing", async (_what, projectName) => {
    const { extensionCreate } = await import("extension-create");
    const parent = path.join(tmpDir(), "parent");
    fs.mkdirSync(parent);
    scaffoldTarget = path.resolve(parent, projectName);
    vi.mocked(extensionCreate).mockClear();

    const result = JSON.parse(await create.handler({ projectName, parentDir: parent }));

    expect(result.ok).toBe(false);
    expect(result.status).toBe("invalid-arguments");
    expect(result.error.code).toBe("E_INPUT_VALIDATION");
    expect(result.error.message).toContain("projectName");
    expect(result.value.issues).toEqual([expect.objectContaining({ path: "projectName" })]);
    expect(result.hint).toContain(parent);
    expect(extensionCreate).not.toHaveBeenCalled();
    expect(fs.readdirSync(path.dirname(parent))).toEqual(["parent"]);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  it("keeps a nested name that stays inside parentDir, and a bare name without parentDir as the engine takes it", async () => {
    const { extensionCreate } = await import("extension-create");
    const parent = tmpDir();
    scaffoldTarget = path.join(parent, "apps", "probe");
    vi.mocked(extensionCreate).mockClear();

    const nested = JSON.parse(await create.handler({ projectName: "apps/probe", parentDir: parent }));

    expect(nested.ok).toBe(true);
    expect(vi.mocked(extensionCreate).mock.calls[0][0]).toBe(path.join(parent, "apps", "probe"));

    scaffoldTarget = path.join(tmpDir(), "probe");
    vi.mocked(extensionCreate).mockClear();

    const bare = JSON.parse(await create.handler({ projectName: "../probe" }));

    expect(bare.ok).toBe(true);
    expect(vi.mocked(extensionCreate).mock.calls[0][0]).toBe("../probe");
  });

  it("1908: a ~/ parentDir lands under the home folder, and a scaffold refused under the server's / working directory says what it resolved to", async () => {
    const { extensionCreate } = await import("extension-create");
    const { createToolDispatcher } = await import("../lib/tool-dispatch");
    const home = tmpDir();
    const saved = { home: process.env.HOME, profile: process.env.USERPROFILE };
    const dispatch = createToolDispatcher({ tools: [create as never], options: { features: ["local"], noShip: true } });
    scaffoldTarget = path.join(home, "walk", "probe");
    vi.mocked(extensionCreate).mockClear();
    process.env.HOME = home;
    process.env.USERPROFILE = home;

    try {
      const out = JSON.parse((await dispatch({ name: "extension_create", arguments: { parentDir: "~/walk", projectName: "probe", install: false } })).content[0]?.text ?? "{}");

      expect(vi.mocked(extensionCreate).mock.calls[0][0]).toBe(scaffoldTarget);
      expect(out.value.projectPath).toBe(scaffoldTarget);
      expect(out.value.defaultsApplied.parentDir).toBe(`${path.join(home, "walk")} (explicit)`);
    } finally {
      for (const [key, value] of [["HOME", saved.home], ["USERPROFILE", saved.profile]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    const root = path.parse(process.cwd()).root;
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    vi.mocked(extensionCreate).mockRejectedValueOnce(new Error(`ENOENT: no such file or directory, mkdir '${root}probe'`));

    try {
      const failed = JSON.parse(await create.handler({ projectName: "probe", install: false }));

      expect(failed.error.code).toBe("E_SCAFFOLD_FAILED");
      expect(failed.hint).toBe(`${root}probe was read from this server's working directory ${root}; pass parentDir as an absolute path, then call extension_create again.`);
    } finally {
      cwd.mockRestore();
    }
  });

  it("916: a create answer says each fact once and stays under 2,500 characters before its warnings on a scaffold with scripts, a STORE.md and no install", async () => {
    setServerOptions({ features: ["local", "platform"], noShip: false });
    withScripts = true;
    withStoreMd = true;
    depsLeftOut = true;
    const parent = tmpDir();
    scaffoldTarget = path.join(parent, "probe");

    const text = (await create.handler({ projectName: "probe", parentDir: parent, template: "typescript", install: false }))
      .split(JSON.stringify(parent).slice(1, -1))
      .join("/work")
      .split("\\\\")
      .join("/");
    const result = JSON.parse(text);
    const steps: string[] = result.value.nextSteps;

    expect(result.ok).toBe(true);
    const weight = JSON.stringify({ ...result, warnings: [] }).length;

    expect(weight, `${weight} characters`).toBeLessThanOrEqual(2_500);
    expect(JSON.stringify(steps).length).toBeLessThanOrEqual(1_100);
    expect(steps.filter((step) => step.includes("extension_project_create"))).toHaveLength(1);
    expect(JSON.stringify(result.value).split("extension_project_create")).toHaveLength(2);
    expect(JSON.stringify(steps)).not.toContain(PINNED_COMMIT);
    expect(JSON.stringify(steps)).not.toContain("manifest.json");
    expect(Object.values(result.value).filter((field) => field === "/work/probe")).toHaveLength(1);
    expect(steps.join(" ")).toMatch(/call extension_manifest_validate, and build with extension_build .* not a package script/);
  });

  it("documents the name alias and the cwd default in the schema itself", () => {
    const props = create.schema.inputSchema.properties;
    expect(props.projectName.description).toContain("Alias: name");
    expect(props.parentDir.description).toContain("MCP server process cwd");
    expect(create.schema.description).toContain("it may init git");
    expect(create.schema.description).not.toContain("`scripts`");
  });
});
