// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import {
  ENGINE_DIR_ENV,
  engineOverrideRefusal,
  insideNodeModules,
  localEngineSentence,
  projectEngineHome,
  readLocalEngineFacts,
  readPackageVersion,
  resolveEngineOverride,
} from "./engine-override";
import { driftRemediation, readDeclaredDrift, readDeclaredEngine, type DeclaredRead } from "./engine-declared";
import { compareVersions, engineDrift, OUTPUT_JSON_FLOOR, parseVersion } from "./engine-version";
import { pinnedCliVersion, resolveExtensionInvocation } from "./exec";
import { shellPath } from "./shell-words";
import { findWorkspaceMember, lockfileManager, pinnedManager } from "./workspace-member";

export type ExtensionEngineSource = "project" | "server-pin" | "override";

export function extensionEngineSource(projectPath?: string): ExtensionEngineSource {
  if (resolveEngineOverride()) return "override";

  const { prefixArgs, pinnedVersion, ownProject } = resolveExtensionInvocation(projectPath);
  if (ownProject) return "project";

  return pinnedVersion || prefixArgs.length ? "server-pin" : "project";
}

export interface RunningEngine {
  source: ExtensionEngineSource;
  version: string | null;
  path: string | null;
}

function realFolder(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return dir;
  }
}

export function runningEngine(projectPath: string): RunningEngine {
  const override = resolveEngineOverride();

  if (override) {
    return { source: "override", version: override.packageDir ? readPackageVersion(override.packageDir) : null, path: override.packageDir ?? override.expectedBin };
  }

  const own = projectEngineHome(projectPath);

  if (own) {
    const packageDir = path.join(own, "node_modules", "extension");

    return { source: "project", version: readPackageVersion(packageDir), path: realFolder(packageDir) };
  }

  const { prefixArgs, pinnedVersion } = resolveExtensionInvocation(projectPath);
  const cachedBin = pinnedVersion ? prefixArgs[0] : null;
  const cachedPackage = path.join("node_modules", "extension");
  const at = cachedBin ? cachedBin.lastIndexOf(cachedPackage) : -1;

  return {
    source: "server-pin",
    version: parseVersion(pinnedVersion ?? pinnedCliVersion()),
    path: cachedBin && at >= 0 ? cachedBin.slice(0, at + cachedPackage.length) : cachedBin ?? null,
  };
}

export interface ProjectEngineCheck {
  check: "project-engine";
  status: "pass" | "warn" | "fail";
  detail: string;
  remediation?: string;
}

export interface ProjectEngineRead {
  version: string | null;
  packageDir: string;
  realPath: string | null;
  linkedCheckout: boolean;
}

export interface ProjectEngineValue {
  engineVersion?: string;
  engineDeclared?: string | null;
}

export function projectEngineValue(projectPath: string): ProjectEngineValue {
  const engineVersion = readProjectEngine(projectPath)?.version ?? null;
  const read = readDeclaredEngine(projectPath);
  const engineDeclared = read.kind === "declared" ? read.spec : null;
  if (!engineVersion && !engineDeclared) return {};

  return { ...(engineVersion ? { engineVersion } : {}), engineDeclared };
}

function withDeclared(projectPath: string, check: ProjectEngineCheck, declared: DeclaredRead): ProjectEngineCheck {
  if (!declared.sentence) return check;

  const detail = `${check.detail}; ${declared.sentence}`;
  if (!declared.drifted) return { ...check, detail };

  const install = driftRemediation(projectPath, declared.declared!);

  return {
    ...check,
    status: check.status === "fail" ? "fail" : "warn",
    detail,
    remediation: check.remediation ? `${install} ${check.remediation}` : install,
  };
}

export function readProjectEngine(projectPath: string): ProjectEngineRead | null {
  const packageDir = path.join(projectEngineHome(projectPath) ?? path.resolve(projectPath), "node_modules", "extension");
  const version = readPackageVersion(packageDir);
  if (version === null) return null;

  let realPath: string | null = null;

  try {
    if (fs.lstatSync(packageDir).isSymbolicLink()) realPath = fs.realpathSync(packageDir);
  } catch {
    realPath = null;
  }

  return {
    version,
    packageDir,
    realPath,
    linkedCheckout: realPath !== null && !insideNodeModules(realPath),
  };
}

function overrideCheck(projectEngine: string | null): ProjectEngineCheck | null {
  const override = resolveEngineOverride();
  if (!override) return null;

  if (!override.bin || !override.packageDir) {
    return {
      check: "project-engine",
      status: "fail",
      detail: engineOverrideRefusal(override),
      remediation: `Point ${ENGINE_DIR_ENV} at a compiled Extension.js checkout root or at a built extension package, or unset it to run ${projectEngine ? `the project's extension@${projectEngine}` : "the MCP pin"}.`,
    };
  }

  const facts = localEngineSentence(readLocalEngineFacts(override.packageDir));
  const project = projectEngine ? `the project's extension@${projectEngine}` : "the project's engine (none installed)";

  return {
    check: "project-engine",
    status: "pass",
    detail: `engine override: ${override.given} (${facts}) is used for every spawn; ${project} and the MCP pin are bypassed`,
  };
}

function linkedCheck(engine: ProjectEngineRead): ProjectEngineCheck {
  const facts = localEngineSentence(readLocalEngineFacts(engine.realPath!));

  return {
    check: "project-engine",
    status: "pass",
    detail: `linked checkout: the project's node_modules/extension links to ${engine.realPath} (${facts}); the dev loop uses that checkout's bin, so the MCP pin extension@${pinnedCliVersion()} does not apply`,
  };
}

function pinnedCheck(projectPath: string, engineVersion: string): ProjectEngineCheck {
  const pin = pinnedCliVersion();
  const drift = pin === "" || pin === "latest" ? "same" : engineDrift(engineVersion, pin);
  const older = drift === "older" || drift === "unknown";

  return {
    check: "project-engine",
    status: older ? "warn" : "pass",
    detail: `project-local extension@${engineVersion}${drift === "newer" ? `, newer than the extension@${pin} the MCP pins; the dev loop uses the project bin, not the pin, so keep it` : older ? `, but the MCP pins extension@${pin}; the dev loop uses the project bin, not the pin` : ""}`,
    ...(older
      ? {
          remediation: `Run \`${engineUpgradeCommand(projectPath, pin)}\` to match the pinned engine.`,
        }
      : {}),
  };
}

export function projectEngineCheck(projectPath: string): ProjectEngineCheck | null {
  const engine = readProjectEngine(projectPath);
  const overridden = overrideCheck(engine?.version ?? null);
  if (overridden?.status === "fail") return overridden;
  if (!engine) return overridden;

  const declared = readDeclaredDrift(projectPath, engine.version!);
  if (overridden) return withDeclared(projectPath, overridden, declared);
  if (engine.linkedCheckout) return withDeclared(projectPath, linkedCheck(engine), declared);

  return withDeclared(projectPath, pinnedCheck(projectPath, engine.version!), declared);
}

/* @invariant extension_dev READS THE PROJECT'S ENGINE BEFORE IT SPAWNS IT.
 * A project pinned to extension 2.1.3 refused --allow-control, never wrote
 * ready.json, and the dev answer still read ok:true while every session
 * tool waited on a session that could not come (ledger 1732). Below the
 * floor the call refuses; between the floor and the pin it warns, both with
 * the two versions and the one install that moves the project.
 */
export const DEV_ENGINE_FLOOR = OUTPUT_JSON_FLOOR.dev;

export type DevEngineVerdict =
  | ({ kind: "too-old" } & RunEngineTooOld)
  | { kind: "behind"; version: string; pin: string; warning: string };

/* @invariant ONE ENGINE RULE FOR EVERY LOCAL TOOL, AND ONE UPGRADE IN THE
 * PROJECT'S OWN PACKAGE MANAGER. Every local tool runs the project's
 * node_modules/extension when it holds one and this server's pin only when
 * it holds none, so a build made before the install ran the pin and every
 * run after it ran the project's engine. A refusal for an engine below the
 * run floor names the project's version, says which local tools refuse it,
 * and gives the upgrade with the manager the lockfile or the packageManager
 * field names; its hint names no other tool that would refuse the same
 * engine (ledger 1744).
 */
export const DOCTOR_ENGINE_FLOOR = OUTPUT_JSON_FLOOR.doctor;

export function engineUpgradeCommand(projectPath: string, target = "latest"): string {
  const home = projectEngineHome(projectPath) ?? projectPath;
  const manager = findWorkspaceMember(home)?.manager ?? lockfileManager(home) ?? pinnedManager(home) ?? "npm";
  const add = manager === "npm" ? "npm i -D" : `${manager} add -D`;

  return `(cd ${shellPath(home)} && ${add} extension@${target})`;
}

export function pinTarget(): string {
  const pin = pinnedCliVersion();

  return pin === "" || pin === "latest" ? "latest" : pin;
}

export function engineRuleSentence(target = pinTarget()): string {
  return `Every local tool runs the project's own node_modules/extension when it holds one, and this server's extension@${target} only when it holds none, so an extension_build made before the install put an engine there ran extension@${target}.`;
}

export interface RunEngineTooOld {
  version: string;
  pin: string;
  floor: string;
  install: string;
  message: string;
}

export function runEngineTooOld(projectPath: string, floor: string = DEV_ENGINE_FLOOR, nothing = "Nothing was started."): RunEngineTooOld | null {
  if (resolveEngineOverride()) return null;

  const engine = readProjectEngine(projectPath);
  if (!engine?.version || engine.linkedCheckout) return null;
  if ((compareVersions(engine.version, floor) ?? 0) >= 0) return null;

  const target = pinTarget();
  const doctorWorks = (compareVersions(engine.version, DOCTOR_ENGINE_FLOOR) ?? 0) >= 0;
  const floors = `extension_start and extension_dev need ${DEV_ENGINE_FLOOR} or later${doctorWorks ? "" : ` and extension_doctor ${DOCTOR_ENGINE_FLOOR} or later`}`;

  return {
    version: engine.version,
    pin: target,
    floor,
    install: engineUpgradeCommand(projectPath, target),
    message: `The project's own Extension.js engine is ${engine.version} (node_modules/extension): ${floors}; this server pins extension@${target}. An engine that old refuses the session flags and never writes the ready.json contract the session tools read, so ${doctorWorks ? "neither runs this project until it moves" : "no local run tool works on this project until it moves"}. ${engineRuleSentence(target)} ${nothing}`,
  };
}

export function devEngineVerdict(projectPath: string): DevEngineVerdict | null {
  if (resolveEngineOverride()) return null;

  const engine = readProjectEngine(projectPath);
  if (!engine?.version || engine.linkedCheckout) return null;

  const tooOld = runEngineTooOld(projectPath);
  if (tooOld) return { kind: "too-old", ...tooOld };

  const target = pinTarget();
  const install = engineUpgradeCommand(projectPath, target);

  if (target === "latest" || engineDrift(engine.version, target) !== "older") return null;

  return {
    kind: "behind",
    version: engine.version,
    pin: target,
    warning: `The project's own Extension.js engine is ${engine.version}, older than the extension@${target} this server pins and tests against, and the dev session runs the project's engine, not the pin. Run \`${install}\` to move it, then extension_dev with replace: true.`,
  };
}
