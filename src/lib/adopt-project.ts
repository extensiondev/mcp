// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { envelope } from "./envelope";
import { reportProgress } from "./call-progress";
import { runPackageInstall } from "./exec";
import { proposedGeckoId } from "./firefox-addon-id";
import { readManifestFile } from "./manifest-path";
import { npmLatest } from "./npm-latest";
import { pinTarget } from "./project-engine-check";
import { repairPlan } from "./project-install";
import { generatedManifestOf, manifestRefusal, resolveProjectManifest } from "./project-manifest-resolver";
import { runsExtensionEngine } from "./scaffold-scripts";

type Row = Record<string, unknown>;

interface FileChange {
  file: string;
  change: "created" | "edited";
  added: string[];
}

interface PlannedWrite extends FileChange {
  content: string;
}

const COMMAND = "extension_create";
const INSTALL_BUDGET_MS = 180_000;
const IGNORED = ["node_modules", "dist", ".extension-js"];
const SCRIPTS: Array<[string, string]> = [
  ["dev", "extension dev"],
  ["dev:firefox", "extension dev --browser=firefox"],
  ["dev:edge", "extension dev --browser=edge"],
  ["build", "extension build"],
  ["build:firefox", "extension build --browser=firefox"],
  ["build:edge", "extension build --browser=edge"],
];

const refuse = (status: string, code: string, message: string, hint: string, value?: Row): string =>
  envelope({ ok: false, command: COMMAND, status, error: { code, message: `${message} Nothing was written.` }, hint, ...(value ? { value } : {}) });

const isRow = (value: unknown): value is Row => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

const eolOf = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");
const indentOf = (text: string): string => /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";

function packageFolder(root: string, manifestPath: string): string {
  for (let dir = path.dirname(path.resolve(manifestPath)); dir !== root && dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
  }

  return root;
}

function plannedPackage(folder: string, spec: string, name: string, version: unknown): { write: PlannedWrite | null } | { clashes: string[] } | { unreadable: true } {
  const file = path.join(folder, "package.json");
  const text = readText(file);
  let pkg: Row = { name, version: typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) ? version : "1.0.0", private: true };

  if (text !== null) {
    try {
      const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
      if (!isRow(parsed)) return { unreadable: true };

      pkg = parsed;
    } catch {
      return { unreadable: true };
    }
  }

  const scripts = isRow(pkg.scripts) ? pkg.scripts : {};
  const clashes = SCRIPTS.filter(([key]) => typeof scripts[key] === "string" && !runsExtensionEngine(String(scripts[key]))).map(([key]) => `"${key}": ${JSON.stringify(scripts[key])}`);
  if (clashes.length) return { clashes };

  const newScripts = SCRIPTS.filter(([key]) => scripts[key] === undefined);
  const depends = [pkg.dependencies, pkg.devDependencies].some((deps) => isRow(deps) && typeof deps.extension === "string");
  if (!newScripts.length && depends) return { write: null };

  const next: Row = { ...pkg, scripts: { ...scripts, ...Object.fromEntries(newScripts) } };
  if (!depends) next.devDependencies = Object.fromEntries(Object.entries({ ...(isRow(pkg.devDependencies) ? pkg.devDependencies : {}), extension: spec }).sort(([a], [b]) => (a < b ? -1 : 1)));

  const eol = eolOf(text ?? "");
  const content = JSON.stringify(next, null, indentOf(text ?? "")).split("\n").join(eol) + (text === null || /\n$/.test(text) ? eol : "");
  const added = [...newScripts.map(([key, command]) => `scripts.${key}: ${command}`), ...(depends ? [] : [`devDependencies.extension: ${spec}`])];

  return { write: { file, change: text === null ? "created" : "edited", added, content } };
}

function plannedIgnore(folder: string): PlannedWrite | null {
  const file = path.join(folder, ".gitignore");
  const text = readText(file);
  const has = new Set((text ?? "").split(/\r?\n/).map((line) => line.trim().replace(/^\//, "").replace(/\/$/, "")));
  const added = IGNORED.filter((name) => !has.has(name));
  if (!added.length) return null;

  const eol = eolOf(text ?? "");
  const lead = text && !/\n$/.test(text) ? eol : "";

  return { file, change: text === null ? "created" : "edited", added, content: `${text ?? ""}${lead}${added.join(eol)}${eol}` };
}

function hasGeckoId(manifest: Row): boolean {
  return ["browser_specific_settings", "firefox:browser_specific_settings", "gecko:browser_specific_settings", "applications"].some((key) => {
    const settings = manifest[key];

    return isRow(settings) && isRow(settings.gecko) && typeof settings.gecko.id === "string";
  });
}

function plannedManifest(manifestPath: string, manifest: Row, id: string): PlannedWrite | null {
  const text = readText(manifestPath);
  if (text === null || manifest.browser_specific_settings !== undefined) return null;

  const end = text.lastIndexOf("}");
  const [eol, indent] = [eolOf(text), indentOf(text)];
  const block = [`${indent}"browser_specific_settings": {`, `${indent}${indent}"gecko": {`, `${indent}${indent}${indent}"id": ${JSON.stringify(id)}`, `${indent}${indent}}`, `${indent}}`].join(eol);
  const content = `${text.slice(0, end).trimEnd()},${eol}${block}${eol}${text.slice(end)}`;

  try {
    const read = JSON.parse(content.replace(/^\uFEFF/, "")) as Row;
    if (Object.keys(read).length !== Object.keys(manifest).length + 1) return null;
  } catch {
    return null;
  }

  return { file: manifestPath, change: "edited", added: [`browser_specific_settings.gecko.id: ${id}`], content };
}

async function install(folder: string): Promise<{ installed: boolean; command: string; output?: string }> {
  const plan = repairPlan(folder);
  const frozen = new Set(["--frozen-lockfile", "--immutable"]);
  const args = plan.args?.map((arg) => (arg === "ci" ? "install" : arg)).filter((arg) => !frozen.has(arg)) ?? null;
  if (args && plan.manager === "pnpm") args.push("--no-frozen-lockfile");

  const command = `${plan.manager} ${(args ?? ["install"]).join(" ")}`;
  if (!args || plan.manager === "deno") return { installed: false, command };

  reportProgress(`Installing the project's dependencies (${command})`);
  const result = await runPackageInstall(plan.manager, args, { cwd: plan.cwd, timeoutMs: INSTALL_BUDGET_MS, ...(plan.env ? { env: plan.env } : {}) });

  return result.code === 0 ? { installed: true, command } : { installed: false, command, output: result.output.trim().slice(-1000) };
}

/* @invariant AN EXISTING EXTENSION TAKES EXTENSION.JS IN ONE CALL, AND ITS
 * AUTHOR'S OWN LINES STAY (ledger 2118). Every change is planned before the
 * first write, so a refusal leaves the folder as it was: a dev or build
 * script that already means something else is named, never replaced. The
 * Firefox ID goes under the plain browser_specific_settings key, which
 * Chrome accepts when the folder is loaded as it is and the engine drops
 * from Chromium builds. What the author's code sends is theirs to declare,
 * so data_collection_permissions is left for the caller to read the code for.
 */
export async function adoptProject(asked: string, options: { install: boolean }): Promise<string> {
  const start = Date.now();
  const root = path.resolve(asked);
  const found = resolveProjectManifest(root);

  if (!found.ok) {
    const several = manifestRefusal(root);

    return refuse("manifest-not-found", "E_MANIFEST_NOT_FOUND", several ?? `template: "none" puts Extension.js in an extension that exists, and ${root} holds no manifest.json.`, "Pass projectName as the path of the folder that holds the extension, or leave template out to make a new project.");
  }

  const manifestPath = path.resolve(found.manifestPath);
  const read = readManifestFile(manifestPath, root);
  if (!read.ok) return refuse("manifest-unreadable", "E_MANIFEST_UNREADABLE", read.message, read.hint);

  const manifest = isRow(read.manifest) ? read.manifest : {};
  const folder = packageFolder(root, manifestPath);
  const framework = generatedManifestOf(folder);
  if (framework) return refuse("other-framework", "E_OTHER_FRAMEWORK", `${folder} is built with ${framework.framework} (${framework.evidence}).`, `Leave it on ${framework.framework}, or remove that tool first and call again.`);

  const latest = await npmLatest("extension");
  const spec = `^${latest ?? pinTarget()}`;
  const gecko = proposedGeckoId(manifest, manifest, manifestPath);
  const pkg = plannedPackage(folder, spec, gecko.id.split("@")[0]!, manifest.version);
  const file = path.join(folder, "package.json");

  if ("unreadable" in pkg) return refuse("package-unreadable", "E_PACKAGE_UNREADABLE", `${file} is not a JSON object.`, "Fix package.json, then call again.");

  if ("clashes" in pkg) {
    return refuse("script-clash", "E_SCRIPT_CLASH", `${file} already uses script names this would add: ${pkg.clashes.join(", ")}.`, "Ask the person whether to rename those scripts, then call again. To keep them, add the Extension.js scripts by hand under other names.", { projectPath: root, clashes: pkg.clashes });
  }

  const needsId = !hasGeckoId(manifest);
  const manifestWrite = needsId && !gecko.placeholder ? plannedManifest(manifestPath, manifest, gecko.id) : null;
  const writes = [pkg.write, plannedIgnore(folder), manifestWrite].filter((write): write is PlannedWrite => write !== null);

  for (const write of writes) fs.writeFileSync(write.file, write.content);

  const setUp = options.install ? await install(folder) : null;
  const relative = (target: string): string => path.relative(root, target).split(path.sep).join("/");

  return envelope({
    ok: true,
    command: COMMAND,
    status: writes.length ? "adopted" : "already-adopted",
    value: {
      projectPath: folder,
      manifestPath,
      wrote: writes.map(({ file: target, change, added }): FileChange => ({ file: relative(target), change, added })),
      ...(manifestWrite ? { geckoId: gecko.id } : {}),
      depsInstalled: setUp?.installed ?? false,
      ...(setUp ? { installCommand: setUp.command } : {}),
      duration: Date.now() - start,
      nextSteps: [
        ...(setUp?.installed ? [] : [`Dependencies were not installed: run \`${setUp?.command ?? `${repairPlan(folder).manager} install`}\` in ${folder}.`]),
        `Build it with extension_build (projectPath: ${folder}), then open it with extension_dev.`,
        ...(manifestWrite ? [`The Firefox ID ${gecko.id} comes from ${gecko.why}. Tell the owner: it locks at the first Firefox submission.`, "Firefox also wants browser_specific_settings.gecko.data_collection_permissions. Read what the code sends before writing it; it is the owner's declaration."] : []),
      ],
    },
    warnings: [
      latest ? null : `npm's current extension version could not be read, so package.json names ${spec}, this server's own.`,
      needsId && !manifestWrite ? `The Firefox ID was not written, because ${gecko.placeholder ? "the project shows no domain or GitHub repository of the owner's: ask the owner for one, then" : "the manifest could not be edited in place:"} add browser_specific_settings.gecko.id "${gecko.id}" (${gecko.why}).` : null,
      setUp?.output ? `The install (${setUp.command}) failed: ${setUp.output}` : null,
    ],
  });
}
