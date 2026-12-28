// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { answeredProject } from "./approval-scope";
import { clientProjectDir } from "./client-roots";
import { firefoxManifestOf } from "./firefox-enterprise";
import { kernelHook, registeredKernelHooks } from "./kernel-hooks";
import { resolveProjectManifest } from "./project-manifest-resolver";
import { text } from "./row";
import { draftFactsOf, shotsFactsOf } from "./store-draft-facts-local";
import {
  chromeManifestRequestsOf,
  chromeWebStoreMdText,
  gitHead,
  localIcon,
  manifestLocalesOf,
  manifestUpdateUrlOf,
  onboardingFactsOf,
  readStoreMdText,
  safariDescriptionOf,
  storeMdAt,
  toolchainFactsOf,
} from "./store-facts-local";
import { storeMdPath, storeMdRepositoryNote } from "./session-paths";
import { STORE_MD_FILENAME } from "./store-md";
import { LISTING_STORES, type ListingStore } from "./store-md-declarations";
import { emptyProjectFacts, type ProjectFacts, type StoreMdRead, type SubmitFacts } from "./submit-facts";
import { localListingOf } from "./store-listing-local";

import type { ListingImage } from "./store-listing-media";

const STORES = ["chrome", "firefox", "edge", "safari"];
const READ_ACTIONS = new Set(["submit", "preflight", "sync-listing"]);
const UNREAD: StoreMdRead = { file: "", content: null };

export function storeMdFileFact(projectPath: string): string {
  return path.relative(path.resolve(projectPath), storeMdPath(projectPath)).split(path.sep).join("/");
}

export interface SubmitFactsArgs {
  action?: string;
  store?: string;
  browsers?: unknown;
  projectPath?: unknown;
  screenshots?: unknown;
}

function askedOf(args: SubmitFactsArgs): string[] {
  const named = Array.isArray(args.browsers) && args.browsers.length ? args.browsers : [text(args.store) || "chrome"];

  return named.map((entry) => text(entry).toLowerCase());
}

function browsersOf(args: SubmitFactsArgs): string[] {
  return (Array.isArray(args.browsers) ? args.browsers : []).map((entry) => String(entry).trim().toLowerCase()).filter(Boolean);
}

function listingStoresOf(asked: string[]): ListingStore[] | null {
  return asked.every((store) => (LISTING_STORES as readonly string[]).includes(store)) ? (asked as ListingStore[]) : null;
}

function readProjectFacts(args: SubmitFactsArgs, action: string): ProjectFacts {
  const projectPath = text(args.projectPath);
  if (!projectPath || !READ_ACTIONS.has(action)) return emptyProjectFacts(projectPath);

  const asked = askedOf(args);
  const stores = [...new Set([...STORES, ...browsersOf(args), ...asked])];
  const exists = fs.existsSync(projectPath);
  const storeMd = readStoreMdText(storeMdPath(projectPath));
  const preflight = action === "preflight";
  const listing = action === "sync-listing" ? listingStoresOf(asked) : null;

  return {
    projectPath,
    exists,
    storeMd,
    storeMdFile: storeMdFileFact(projectPath),
    chromeWebStoreMd: chromeWebStoreMdText(projectPath),
    gitHead: action === "submit" ? "" : gitHead(projectPath),
    icons: Object.fromEntries(stores.map((store) => [store, localIcon(projectPath, store as ListingStore)])),
    safariDescription: listing ? null : safariDescriptionOf(projectPath),
    firefoxManifest: preflight ? firefoxManifestOf(projectPath) : null,
    firefoxUpdateUrl: preflight ? manifestUpdateUrlOf(projectPath) : null,
    toolchain: listing ? null : toolchainFactsOf(projectPath),
    onboarding: preflight ? onboardingFactsOf(projectPath) : emptyProjectFacts().onboarding,
    draft: preflight && exists ? draftFactsOf(projectPath, storeMd) : null,
    shots: listing && exists ? shotsFactsOf(projectPath, listing, args.screenshots) : null,
    manifestLocales: action === "sync-listing" && exists ? manifestLocalesOf(projectPath) : null,
    manifestRequests: action === "sync-listing" && exists ? chromeManifestRequestsOf(projectPath) : null,
  };
}

/* @invariant AN ANSWER BUILT ON THE REPOSITORY'S STORE.md SAYS SO. Submit,
 * preflight and sync-listing send the text of the file found to the
 * platform. When that file sits at the repository root and not in the
 * project's own folder, the answer carries the one sentence that names it,
 * so nobody learns from a store listing which file was read.
 */
export function storeMdSourceNote(args: SubmitFactsArgs): string | null {
  const projectPath = text(args.projectPath);
  const action = args.action === undefined ? "submit" : args.action;

  return projectPath && READ_ACTIONS.has(action) ? storeMdRepositoryNote(projectPath) : null;
}

const SUBMIT_COMMANDS = new Set(["extension_submit", "extension_submit_check"]);
const clientFilled = new WeakMap<object, string>();
const clientUnread = new WeakMap<object, string>();
const clientNoFolder = new WeakSet<object>();

function manifestIn(dir: string): string | null {
  const resolved = resolveProjectManifest(dir, { noSubfolders: true });

  return resolved.ok ? path.relative(dir, resolved.manifestPath).split(path.sep).join("/") : null;
}

function storeMdIn(dir: string): string | null {
  return fs.existsSync(path.join(dir, STORE_MD_FILENAME)) ? STORE_MD_FILENAME : null;
}

const CLIENT_DIRECTORY_HOLDS: Record<string, (dir: string) => string | null> = {
  "sync-listing": storeMdIn,
  preflight: manifestIn,
  submit: storeMdIn,
};

/* @invariant A SUBMIT READ WITH NO projectPath READS THE CLIENT'S DIRECTORY
 * ONLY WHEN THAT DIRECTORY IS THE PROJECT THE CALL ANSWERS FOR, AND SAYS
 * WHICH WAY IT WENT. sync-listing takes the directory that holds its own
 * STORE.md, preflight the one that holds an extension manifest, and the
 * answer names the directory read. The directory also has to pass the rule
 * that binds a named projectPath to a project (path-project.ts, its
 * package.json name and GitHub origin against the stored logins): a call
 * that names a project reads the directory only when that rule matches it to
 * the same project, and a call that names none reads it unless the directory
 * names another project, so one extension's manifest, STORE.md and icon are
 * never sent under another project's name. A read that found no such
 * directory read no folder at all, so its answer says why and names the
 * input that supplies one. No other folder is tried, a folder above or below
 * the client's included. A submit reads only the directory's STORE.md, for
 * its warnings, so it fills no projectPath: it reads that file under the
 * same rule and says so when the rule kept it unread. Every other read of
 * the client's directory for a call about a project (the guided Chrome
 * fill's languages) asks this one rule too.
 */
export function notTheProject(dir: string, args: Record<string, unknown>): string | null {
  const named = text(args.project).toLowerCase();
  const about = answeredProject() || named;
  const found = registeredKernelHooks().includes("loginForPath") ? kernelHook("loginForPath")(dir, text(args.api) || undefined) : null;

  if (!found) return named ? `cannot be shown to be ${about}` : null;
  if (found.state === "unnamed") return named ? `names no project (it has no package.json name and no GitHub origin), so it cannot be shown to be ${about}` : null;
  if (found.state === "unmatched") return `names ${found.named.join(" or ")}, ${about ? `not ${about}, the project this call answers for` : "a project no stored login is for"}`;

  const same = !about || (about.includes("/") ? found.project === about : found.project.split("/")[1] === about);

  return same ? null : `is the project ${found.project}, not ${about}, the project this call answers for`;
}

export function withClientProjectPath<T extends Record<string, unknown>>(command: string, args: T): T {
  const action = args.action === undefined ? "submit" : text(args.action);
  const holds = SUBMIT_COMMANDS.has(command) && !text(args.projectPath) ? CLIENT_DIRECTORY_HOLDS[action] : undefined;
  if (!holds) return args;

  const dir = clientProjectDir();
  const held = dir ? holds(dir) : null;
  const other = dir && held ? notTheProject(dir, args) : null;

  if (!dir || !held || other) {
    if (action !== "preflight" && !other) return args;

    const unread = { ...args };
    const where = other ? `the client's directory ${dir} ${other}` : dir ? `the client's directory ${dir} holds no extension manifest` : "the client names no single directory";
    const absent = action === "preflight" ? `, so readiness.listingDraft and the folder's ${STORE_MD_FILENAME}, icon and manifest facts are absent` : "";

    if (!other) clientNoFolder.add(unread);

    clientUnread.set(unread, `No project folder was read: projectPath was omitted and ${where}${absent}. Pass projectPath, the extension project root, to read ${action === "preflight" ? "them" : "it"}.`);

    return unread;
  }

  if (action === "submit") return args;

  const filled = { ...args, projectPath: dir };
  clientFilled.set(filled, `projectPath was omitted, so ${action} read the client's directory ${dir}, which holds ${held}.`);

  return filled;
}

export function clientProjectPathNote(args: object): string | null {
  return clientFilled.get(args) ?? clientUnread.get(args) ?? null;
}

export function clientHoldsNoFolder(args: object): boolean {
  return clientNoFolder.has(args);
}

export function noClientStoreMdNote(args: object): string {
  const unread = clientUnread.get(args);
  if (unread) return ` ${unread}`;

  const dir = clientProjectDir();

  return dir ? ` The client's directory ${dir} holds no ${STORE_MD_FILENAME} either.` : "";
}

export function submitWarningsDir(args: SubmitFactsArgs): string {
  const given = text(args.projectPath);
  if (given) return given;

  const dir = clientProjectDir();

  return dir && !notTheProject(dir, args as Record<string, unknown>) ? dir : "";
}

export function readSubmitFacts(args: SubmitFactsArgs): SubmitFacts {
  const action = args.action === undefined ? "submit" : args.action;
  const dir = action === "submit" ? submitWarningsDir(args) : "";
  const warningsStoreMd = dir ? storeMdAt(path.dirname(storeMdPath(dir))) : UNREAD;

  return { project: readProjectFacts(args, action), warningsStoreMd };
}

export function readLocalListing(projectPath: string, store: ListingStore, screenshots?: ListingImage[]): ReturnType<typeof localListingOf> {
  return localListingOf(
    {
      projectPath: path.resolve(projectPath),
      storeMdFile: storeMdFileFact(projectPath),
      storeMd: readStoreMdText(storeMdPath(projectPath)),
      chromeWebStoreMd: chromeWebStoreMdText(projectPath),
      icons: { [store]: localIcon(projectPath, store) },
      manifestLocales: manifestLocalesOf(projectPath),
      manifestRequests: chromeManifestRequestsOf(projectPath),
    },
    store,
    screenshots,
  );
}
