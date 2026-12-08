// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import type { AmoChannel } from "./amo-update-url";
import type { ApprovalState } from "./approval-state";
import type { PackageHold } from "./build-inputs";

type Args = Record<string, unknown>;

export type PathLoginRead =
  | { state: "unnamed" }
  | { state: "match"; project: string; via: string }
  | { state: "unmatched"; named: string[] };

export interface UnloggedProjectStep {
  hint: string;
  value: Args;
}

export interface PageOpening {
  opened: boolean;
  note: string;
}

export type ReaderClock = "local" | "relative";

export type CallerLane = "local" | "hosted";

export interface HostBearer {
  api: string;
  token: string;
}

export interface KernelHooks {
  shapeStoreAnswer(command: string, args: Args, result: string): string;
  openApprovalOnce(result: string, options: { noShip: boolean }): string;
  connectSessionProject(session: unknown): string | null;
  serverLogins(api?: string): { live: string[]; kept: string | null; expired?: string[] };
  loginForPath(projectPath: string, api?: string): PathLoginRead;
  loginForOrigin(dir: string, api?: string): { project: string; owner: string; repo: string } | null;
  loginForRepository?(named: string, dir: string, api?: string): { project: string; dir: string } | null;
  unloggedProjectStep(ref: string, projectPath: string, api?: string): UnloggedProjectStep;
  localPreflightHalf(name: string, args: Args, projectPath: string): Args;
  platformFirefoxChannel(): Promise<AmoChannel | null>;
  identityHeaders(tool: string): Record<string, string>;
  moveCreatedProject(apiBase: string, from: string, to: string): boolean;
  localPackageHold(projectPath: string, builds: string[], head: string): PackageHold | null;
  openPagesForPerson(urls: string[]): PageOpening;
  approvalState(): ApprovalState;
  guideStoreConnect?(result: string, args: Args): Promise<string>;
  guideFirstListing?(result: string, args: Args): Promise<string | null>;
  chromeFillEnded?(project: string): boolean;
  readerClock?(): ReaderClock;
  callerLane?(): CallerLane;
  docsSearchBearer?(): HostBearer | null;
}

let registered: Partial<KernelHooks> = {};

export function registerKernelHooks(hooks: Partial<KernelHooks>): void {
  registered = { ...registered, ...hooks };
}

export function registeredKernelHooks(): Array<keyof KernelHooks> {
  return Object.keys(registered) as Array<keyof KernelHooks>;
}

export function optionalKernelHook<K extends keyof KernelHooks>(name: K): KernelHooks[K] | undefined {
  return registered[name];
}

export function kernelHook<K extends keyof KernelHooks>(name: K): KernelHooks[K] {
  const hook = registered[name];
  if (!hook) throw new Error(`The kernel hook ${name} is not registered.`);

  return hook;
}
