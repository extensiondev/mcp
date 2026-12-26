// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { findManagedBinary, findSystemBinary } from "../tools/detect-browsers";
import { autoOpenBlock, openableUrl } from "./approval-open";
import { credentialsPath } from "./credentials";
import { connectLinkAnswer, givenConnectLink, openConnectLink } from "./connect-link";
import { envelope, isEnvelope } from "./envelope";
import { connectedAnswer, readStoreAccount, replacing, storeAccountsUrl, waitedConnectedAnswer, workspaceToken, type StoreAccountView } from "./guided-connect-account";
import { spawnExtensionCli } from "./exec";
import {
  chooseGuidedBrowser,
  guidedBrowserLabel,
  guidedEngine,
  guidedInstallAsk,
  guidedProfileDir,
  type BrowserProbe,
  type GuidedBrowser,
  type GuidedBrowserChoice,
} from "./guided-browser";
import { watchGuidedAttach } from "./guided-attach";
import { windowCheck, type WindowCheck } from "./guided-window";
import { copiedBuild, guidedCopy, profileRanOtherBuild, startBuild } from "./guided-copy-build";
import { endGuidedWindow, launchFacts, launchWord, runningOwner } from "./guided-window-end";
import { readWindowRecord, shareWindowRecord, startedWindowRecord, writeWindowRecord } from "./guided-windows";
import { headlessLaunch } from "./launch-flags";
import { mcpOrigins } from "./origins";
import { outcomeClock, waitBound } from "./outcome-clock";
import { withoutRedirects } from "./platform-fetch";
import { isRow, text } from "./row";
import { nextStep, storeLabel } from "./store-connection";
import { reloadGuidedTools, toolsReloadDriver, type ToolsReload } from "./guided-tools-reload";
import { resolveToolsExtension, type ToolsExtension } from "./tools-extension";
import { userCacheDir } from "./user-cache-dir";
import { ruleDuration } from "./time-rule";

type Args = Record<string, unknown>;

export const WORKSPACE_CONNECT_STATUS = "workspace-connect-in-console";

export const GUIDED_STATUS = "workspace-connect-guided";

export { CONNECTED_STATUS, readStoreAccount, replaceCall, type StoreAccountRead, type StoreAccountView } from "./guided-connect-account";

export const GUIDED_CONNECT_STORES = new Set(["edge", "firefox", "safari"]);

export const HANDOFF_PATH = "/api/cli/console-handoff";

export const LAUNCH_HANDOFF_PAGE = "https://www.extension.dev/device/handoff";

export type GuidedKeyPage = { url: string; page: string; engines: ReadonlyArray<"chromium" | "gecko">; say: (args: { label: string; workspace: string; storeName: string; downloads: boolean }) => string };

export const GUIDED_KEY_PAGES: Record<string, GuidedKeyPage> = {
  edge: {
    url: "https://partner.microsoft.com/dashboard/microsoftedge/publishapi",
    page: "Edge Partner Center Publish API page",
    engines: ["chromium", "gecko"],
    say: ({ label, workspace, storeName }) =>
      `In front, the ${label} window shows the Edge Partner Center Publish API page; sign in to Partner Center there if it asks. Within a few seconds the extension.dev tools panel shows on that page (the ${workspace} console signs in by itself in a background tab) with one button to press, "Create a new API key and connect": it presses Partner Center's "New API key" for you, names the key extension.dev if asked, and sends the Client ID and the new key to the console, which checks them with ${storeName} before it keeps them, so no key passes through this chat. If the panel asks for "Turn on API" first, press that on the page. ${storeName} is connected only when the panel says so.`,
  },
  firefox: {
    url: "https://addons.mozilla.org/en-US/developers/addon/api/key/",
    page: "Firefox Add-ons API credentials page",
    engines: ["chromium"],
    say: ({ label, workspace, storeName }) =>
      `In front, the ${label} window shows the Firefox Add-ons API credentials page; log in to Firefox Add-ons there if it asks. Within a few seconds the extension.dev tools panel shows on that page (the ${workspace} console signs in by itself in a background tab) with one button to press, "Generate credentials and connect": it presses AMO's "Generate new credentials" and sends the JWT issuer and secret AMO then shows to the console, which checks them with ${storeName} before it keeps them, so no key passes through this chat. If AMO asks to confirm the email address first, press "Confirm email address" and follow the link AMO mails. If the account already has credentials, AMO never shows their secret again: the panel says that regenerating revokes the old pair everywhere it is used and presses "Revoke and regenerate credentials" only if the person presses its own "Regenerate and connect". ${storeName} is connected only when the panel says so.`,
  },
  safari: {
    url: "https://appstoreconnect.apple.com/access/integrations/api",
    page: "App Store Connect Team Keys page",
    engines: ["chromium", "gecko"],
    say: ({ label, workspace, storeName, downloads }) =>
      `In front, the ${label} window shows the App Store Connect Team Keys page; sign in to App Store Connect there if it asks (the panel never touches sign-in or two-factor fields). Within a few seconds the extension.dev tools panel shows on that page (the ${workspace} console signs in by itself in a background tab) with one button to press, "Create a key and connect": it presses "Generate API Key" (or "+"), names the key extension.dev with the Admin role, which creating signing certificates needs, and presses Generate. ${downloads ? "This MCP then points that window's downloads at a private folder, reads the one .p8 Apple downloads, deletes it, and hands it to the panel, which sends it with the Issuer ID and Key ID" : "This browser gives the MCP no download folder, so the panel outlines \"Download API Key\": download the .p8 and choose it in the panel, which sends it with the Issuer ID and Key ID"} to the console, which checks them with ${storeName} before it keeps them, so no key passes through this chat or the clipboard. If the panel asks for "Request Access" first, the Account Holder presses it on the page. ${storeName} is connected only when the panel says so.`,
  },
};

const LAUNCH_SECONDS = 15 * 60;

const LAUNCH_FILE = "launch.json";

export const LAUNCH_FILE_KEEP_MS = 120_000;

export const CONNECT_POLL_MS = 5_000;

function scheduleLater(ms: number, run: () => void): void {
  const timer = setTimeout(run, ms);

  timer.unref();
  process.once("exit", () => {
    clearTimeout(timer);
    run();
  });
}

export interface LaunchPlan {
  choice: GuidedBrowserChoice;
  extensionDir: string;
  profileDir: string;
  url: string;
  env: Record<string, string>;
  projectPath?: string;
}

export interface LaunchResult {
  launched: boolean;
  reused: boolean;
  replaced?: true;
  reloaded?: true;
  reloadMissed?: string;
  reason?: string;
}

export interface GuidedConnectRuntime {
  launchBlock(): string;
  probe(): BrowserProbe;
  fetch: typeof fetch;
  stateDir(): string;
  cacheDir(): string;
  launchEnv(): Record<string, string>;
  launch(plan: LaunchPlan): LaunchResult | Promise<LaunchResult>;
  windowCheck?(profileDir: string): Promise<WindowCheck>;
  schedule?(ms: number, run: () => void): void;
  watchAttach?(args: { profileDir: string; extensionDir: string }): void;
}

export type { WindowCheck } from "./guided-window";

function quietRun(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, { encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function parseLastUsed(raw: string | null): number | null {
  const value = String(raw ?? "").trim();
  if (!value || value === "(null)") return null;

  const at = Date.parse(value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{4})$/, "$1T$2$3"));

  return Number.isFinite(at) ? at : null;
}

export function parseUserChoice(raw: string | null): string | null {
  return /ProgId\s+REG_SZ\s+(\S+)/i.exec(String(raw ?? ""))?.[1] ?? null;
}

export function parseLaunchServicesHttp(raw: string | null): string | null {
  let role: string | null = null;

  for (const line of String(raw ?? "").split("\n")) {
    if (/^\s*\{\s*$/.test(line)) role = null;

    role = /LSHandlerRoleAll = "?([^";]+)"?;/.exec(line)?.[1] ?? role;
    if (/LSHandlerURLScheme = "?http"?;/.test(line)) return role;
  }

  return null;
}

function systemDefaultBrowser(platform: NodeJS.Platform): string | null {
  if (platform === "darwin") {
    return parseLaunchServicesHttp(quietRun("defaults", ["read", "com.apple.LaunchServices/com.apple.launchservices.secure", "LSHandlers"]));
  }

  if (platform === "win32") {
    return parseUserChoice(quietRun("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice", "/v", "ProgId"]));
  }

  return platform === "linux" ? quietRun("xdg-settings", ["get", "default-web-browser"]) : null;
}

function handPage(plan: LaunchPlan, extra: Partial<LaunchResult> = {}): LaunchResult {
  try {
    const child = spawn(plan.choice.binary!, reuseArgs(plan), { detached: true, stdio: "ignore" });
    child.on("error", () => undefined);
    child.unref();

    return { launched: true, reused: true, ...extra };
  } catch (err) {
    return { launched: false, reused: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function reuseArgs(plan: LaunchPlan): string[] {
  return guidedEngine(plan.choice.browser) === "gecko" ? ["--profile", plan.profileDir, "--new-tab", plan.url] : [`--user-data-dir=${plan.profileDir}`, plan.url];
}

function previewArgs(plan: LaunchPlan): string[] {
  const binaryFlag = guidedEngine(plan.choice.browser) === "gecko" ? "--gecko-binary" : "--chromium-binary";

  return [
    "preview",
    plan.extensionDir,
    "--browser",
    plan.choice.browser,
    "--profile",
    plan.profileDir,
    "--starting-url",
    plan.url,
    ...(plan.choice.binary ? [binaryFlag, plan.choice.binary] : []),
  ];
}

export function privateProfile(profileDir: string): void {
  const browserDir = path.dirname(profileDir);

  for (const dir of [path.dirname(browserDir), browserDir, profileDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
}

/* @invariant THE TOOLS BUILD BEING REPLACED NEVER SEES THE NEW LAUNCH (MCP
 * ledger 1316). The open window's older tools takes a launch file on any new
 * tab, the extensions page this MCP opens for the reload among them, and a
 * reload wipes what it took, so the newer build would open a second handoff
 * tab for the same one-time code. The file is moved aside for the reload and
 * put back before the page that starts the launch is handed over.
 */
async function withLaunchFileHidden<T>(extensionDir: string, run: () => Promise<T>): Promise<T> {
  const file = launchFile(extensionDir);
  const aside = `${file}.${process.pid}.held`;
  let held = false;

  try {
    fs.renameSync(file, aside);
    held = true;
  } catch {
  }

  try {
    return await run();
  } finally {
    if (held) {
      try {
        fs.renameSync(aside, file);
      } catch {
      }
    }
  }
}

/* @invariant ONE GUIDED BROWSER PER PROFILE, KEPT PRIVATE AND RUN BY THE
 * MCP'S OWN ENGINE. A second connect while the guided browser of that profile
 * still runs hands the page to the running browser through its own
 * single-instance door, never a second launch on the same profile. The
 * profile holds the person's console and store sessions, so its folders are
 * 0700 and the running marker 0600, and the engine is never resolved from the
 * extension folder. A window that runs an older extension.dev tools gets
 * the current one reloaded in place (MCP ledger 1312) and is closed and
 * started again only when that reload cannot be confirmed.
 */
export async function launchGuidedBrowser(plan: LaunchPlan, reload: (args: { profileDir: string; extensionDir: string; build: string }) => Promise<ToolsReload> = reloadGuidedTools): Promise<LaunchResult> {
  privateProfile(plan.profileDir);

  const running = readWindowRecord(plan.profileDir);

  const build = copiedBuild(plan.extensionDir);
  const stale = profileRanOtherBuild(plan.profileDir, build);

  const owner = runningOwner(plan.profileDir, running.pid);
  const alive = owner !== null;

  if (alive) shareWindowRecord(plan.profileDir, plan.projectPath);

  const swapped = alive && stale && guidedEngine(plan.choice.browser) === "chromium" ? await withLaunchFileHidden(plan.extensionDir, () => reload({ profileDir: plan.profileDir, extensionDir: plan.extensionDir, build })) : null;

  if (swapped?.reloaded) {
    startBuild(plan.profileDir, build, false);

    if (plan.choice.binary) return handPage(plan, { reloaded: true });

    const port = toolsReloadDriver().port(plan.profileDir);
    const opened = port ? await toolsReloadDriver().openPage(port, plan.url).catch(() => false) : false;

    return opened ? { launched: true, reused: true, reloaded: true } : { launched: false, reused: false, reason: "extension.dev tools was reloaded in the open guided window, but the page could not be handed to it; open it there" };
  }

  const reloadMissed = alive && stale ? (swapped && !swapped.reloaded ? swapped.reason : "this browser cannot reload its extension.dev tools in place") : undefined;
  const replaced = alive && stale && (await endGuidedWindow(plan.profileDir, owner));

  if (alive && stale && !replaced) {
    return { launched: false, reused: false, reason: "the guided browser that is open still runs an older extension.dev tools and could not be closed from here; close that window, then ask again so it starts with the current one" };
  }

  if (alive && !replaced && plan.choice.binary) return handPage(plan);

  try {
    startBuild(plan.profileDir, build, stale);

    const spawned = spawnExtensionCli(previewArgs(plan), {
      cwd: path.dirname(plan.profileDir),
      ownEngine: true,
      env: plan.env,
    });
    const pid = spawned.child.pid;

    if (pid === undefined) return { launched: false, reused: false, reason: spawned.spawnError?.()?.message ?? "the Extension.js process did not start" };

    writeWindowRecord(plan.profileDir, startedWindowRecord({ pid, browser: plan.choice.browser, projectPath: plan.projectPath }));

    return { launched: true, reused: false, ...(replaced ? { replaced: true as const, ...(reloadMissed ? { reloadMissed } : {}) } : {}) };
  } catch (err) {
    return { launched: false, reused: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/* @invariant THE GUIDED BROWSER IS THE PERSON'S OWN WINDOW, SO IT IS NEVER
 * HEADLESS. EXTENSION_HEADLESS and a --headless in EXTENSION_BROWSER_FLAGS
 * keep automated launches off the screen, and they are dropped for this one
 * launch only; every other browser flag stays. An answer says a window
 * opened only when the launch it describes was visible.
 */
export function visibleLaunchEnv(env: NodeJS.ProcessEnv | Record<string, string | undefined>): Record<string, string> {
  return headlessLaunch({ headless: false }, env).env ?? {};
}

export const guidedConnectRuntime: GuidedConnectRuntime = {
  launchBlock: () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "EXTENSION_HEADLESS" && key !== "EXTENSION_BROWSER_FLAGS"));

    return autoOpenBlock({ noShip: false }, env);
  },
  probe: () => ({
    platform: process.platform,
    systemBinary: (browser) => findSystemBinary(browser),
    managedBinary: (browser) => findManagedBinary(browser),
    lastUsed: (appPath) => parseLastUsed(quietRun("mdls", ["-raw", "-name", "kMDItemLastUsedDate", appPath])),
    defaultBrowser: () => systemDefaultBrowser(process.platform),
  }),
  fetch: (input, init) => globalThis.fetch(input, init),
  stateDir: () => path.dirname(credentialsPath()),
  cacheDir: () => path.join(userCacheDir(), "extension-dev-tools"),
  launchEnv: () => visibleLaunchEnv(process.env),
  launch: launchGuidedBrowser,
  windowCheck,
  schedule: scheduleLater,
  watchAttach: (args) => {
    watchGuidedAttach(args);
  },
};

export interface ConsoleLanding {
  openUrl: string;
  signedIn: boolean;
  note: string;
  launchBound?: boolean;
  expiresAt?: string;
}

const SIGN_IN_ONCE = "The console opens signed out, so the person signs in to extension.dev there once; the profile keeps that sign-in.";

function originOf(raw: string): string {
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

export function handoffUrl(raw: string, api?: string): string {
  const href = openableUrl(raw);
  const origins = mcpOrigins(api);
  const origin = originOf(href);

  return origin && (origin === originOf(origins.www) || origin === originOf(origins.console)) ? href : "";
}

export const HANDOFF_STORES = new Set(["chrome", "edge", "firefox", "safari"]);

export function handoffNext(workspace: string, store: string): string {
  return `/${workspace}/settings/store-accounts${HANDOFF_STORES.has(store) ? `?store=${store}` : ""}`;
}

/* @invariant THE ONE-TIME CONSOLE HANDOFF NEVER LEAVES THIS PROCESS EXCEPT
 * INTO THE BROWSER IT OPENS. The platform answers POST /api/cli/console-handoff
 * with a single-use address that signs the profile in; it is opened and
 * forgotten, never logged and never put in the answer. It opens only on the
 * platform origin this MCP calls or on its console. A platform without the
 * door (404), any other answer or any other origin opens the plain console
 * page, and the answer says the person signs in there once.
 */
export async function consoleLanding(options: { workspace: string; next: string; plainUrl: string; api?: string; launchHash?: string; fetchImpl: typeof fetch }): Promise<ConsoleLanding> {
  const token = workspaceToken(options.workspace, options.api);
  if (!token) return { openUrl: options.plainUrl, signedIn: false, note: SIGN_IN_ONCE };

  try {
    const res = await withoutRedirects(options.fetchImpl)(`${mcpOrigins(options.api).www}${HANDOFF_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ next: options.next, ...(options.launchHash ? { launchHash: options.launchHash } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 200) {
      const body: unknown = await res.json().catch(() => null);
      const url = isRow(body) ? handoffUrl(text(body.url), options.api) : "";
      const row = isRow(body) ? body : {};
      const launchBound = Boolean(options.launchHash && row.launchBound === true);
      if (url) return { openUrl: url, signedIn: true, note: "", ...(launchBound ? { launchBound, expiresAt: text(row.launchExpiresAt) } : {}) };
    }
  } catch {
  }

  return { openUrl: options.plainUrl, signedIn: false, note: SIGN_IN_ONCE };
}

function launchFile(extensionDir: string): string {
  return path.join(extensionDir, LAUNCH_FILE);
}

function launchExpiry(raw: string | undefined): string {
  const now = Date.now();
  const at = Date.parse(String(raw ?? ""));

  return new Date(Number.isFinite(at) && at > now && at <= now + LAUNCH_SECONDS * 1000 ? at : now + 60_000).toISOString();
}

/* @invariant THE LAUNCH SECRET REACHES ONLY THE BROWSER THIS MCP OPENS (MCP
 * ledger 1114, 1291). Every guided launch that mints a handoff, each store
 * connect and each first listing, makes one. Its sha256 goes to the platform
 * with the handoff mint; the secret itself and the one-time handoff address
 * are written 0600 into the extension folder this MCP loads and nowhere else,
 * never into argv, a log or the answer. A store page launch (Edge's key page)
 * has the extension open the handoff in a background tab; every other launch
 * opens the bare handoff page in front, and the extension hands that page the
 * code and the secret once. The confirm press is skipped there and kept for
 * any link opened anywhere else. The file is removed two minutes after the
 * launch, when this process exits, and on the next guided launch, whichever
 * comes first.
 */
export function writeLaunchFile(extensionDir: string, launch: { handoff: string; secret: string; expiresAt: string; front?: true }): void {
  const file = launchFile(extensionDir);
  const staging = `${file}.${process.pid}.${Date.now()}`;
  const body = { id: crypto.randomBytes(12).toString("base64url"), ...launch };

  fs.writeFileSync(staging, JSON.stringify(body), { mode: 0o600 });
  fs.chmodSync(staging, 0o600);
  fs.renameSync(staging, file);
}

export function clearLaunchFile(extensionDir: string): void {
  fs.rmSync(launchFile(extensionDir), { force: true });
}

function readBack(workspace: string): string {
  return `extension_workspace_read {action:"info", workspace:"${workspace}", include:["storeAccounts"]}`;
}

type ConnectWait = { account: StoreAccountView; seconds: number } | { seconds: number; last: string };

/* @invariant A GUIDED CONNECT WAITS OUT THE PERSON'S PRESSES ITSELF (MCP
 * ledger 1293). Once the window opens on a store the workspace's accounts
 * were read for, the call reads those accounts again every few seconds for
 * waitSeconds (the shared bound: omitted is the default, 0 answers at once),
 * and answers connected with what it read and where as soon as the store
 * shows up, so the agent never asks the person to say when. A first read
 * that failed, or no login on this machine, is not waited on, since nothing
 * could be read.
 */
async function waitForAccount(options: { workspace: string; store: string; api?: string; seconds: number; runtime: GuidedConnectRuntime }): Promise<ConnectWait> {
  const now = () => outcomeClock.now();
  const started = now();
  const deadline = started + options.seconds * 1000;
  let last = "not connected yet";

  while (now() < deadline) {
    await outcomeClock.sleep(Math.min(CONNECT_POLL_MS, Math.max(0, deadline - now())));

    const read = await readStoreAccount({ workspace: options.workspace, store: options.store, api: options.api, fetchImpl: options.runtime.fetch });
    const seconds = Math.round((now() - started) / 1000);

    if ("account" in read && read.account) return { account: read.account, seconds };

    last = "unread" in read ? `not read (${read.unread})` : "not connected yet";
  }

  return { seconds: Math.round((now() - started) / 1000), last };
}

function plainAnswer(parsed: { command: string; value: Args; hint: string }, note: string): string {
  return envelope({
    ok: true,
    command: parsed.command,
    status: WORKSPACE_CONNECT_STATUS,
    value: { ...parsed.value, guidedBrowser: { opened: false, note } },
    hint: `${note} ${parsed.hint}`,
  });
}

/* @invariant NO GUIDED WINDOW MEANS A CONSOLE LINK, NEVER A KEY IN CHAT.
 * When the guided window cannot open for a project's store connect, the
 * answer is a connect link: the one the hosted lane already opened when it
 * came with the call, or else a connect session this call opens on the
 * platform for that project and store. The person opens the link in the
 * extension.dev console and types the key there. A connect that names no
 * project, or a session the platform did not open, keeps the workspace's
 * Store accounts page and says why no link came.
 */
async function linkAnswer(facts: { command: string; workspace: string; project: string; store: string; api?: string; given: unknown; note: string }, answer: { command: string; value: Args; hint: string }): Promise<string> {
  const { project, store, api } = facts;
  if (!project || !store) return plainAnswer(answer, facts.note);

  const given = givenConnectLink(facts.given, project, api);
  const opened = given ? { link: given } : await openConnectLink({ command: facts.command, project, store, api });

  if ("unopened" in opened) return plainAnswer(answer, `${facts.note} No connect link was opened: ${opened.unopened.replace(/\.$/, "")}.`);

  return connectLinkAnswer(facts.command, { workspace: facts.workspace, project, store, api, note: facts.note }, opened.link);
}

/* @invariant A WORKSPACE STORE CONNECT OPENS THE MCP'S OWN BROWSER WITH
 * EXTENSION.DEV TOOLS LOADED (Cezar, 2026-11-24, "go A"). On the person's
 * machine the connect answer is turned into a launch: the browser the person
 * uses, a profile the MCP keeps for it, the tools extension from its store
 * (or the bundled copy), and the console's Store accounts page for that store,
 * signed in through the one-time handoff when the platform has it. The answer
 * says what the person does in that window and that the agent reads the
 * connection back once they say they are done.
 */
export async function guideStoreConnect(result: string, args: Args, runtime: GuidedConnectRuntime = guidedConnectRuntime): Promise<string> {
  try {
    return await guidedAnswer(result, args, runtime);
  } catch (err) {
    const parsed: unknown = JSON.parse(result);
    if (!isEnvelope(parsed) || !isRow(parsed.value)) return result;

    return plainAnswer({ command: parsed.command, value: parsed.value, hint: text(parsed.hint) }, `No browser was opened: ${err instanceof Error ? err.message : String(err)}.`);
  }
}

export type GuidedOpen =
  | { install: GuidedBrowserChoice & { install: string } }
  | { opened: false; note: string }
  | { opened: true; choice: GuidedBrowserChoice; label: string; extension: ToolsExtension; extensionDir: string; landing: ConsoleLanding; launched: LaunchResult; profileDir: string; onStorePage: boolean };

export async function openGuided(options: { workspace: string; next: string | null; plainUrl: string; storePage: string | null; storeEngines?: ReadonlyArray<"chromium" | "gecko">; api?: string; runtime: GuidedConnectRuntime; projectPath?: string }): Promise<GuidedOpen> {
  const { runtime } = options;
  const block = runtime.launchBlock();
  if (block) return { opened: false, note: `No browser was opened: ${block}.` };

  const choice = chooseGuidedBrowser(runtime.probe());
  const label = choice.browser === "chrome" ? "Chrome for Testing" : guidedBrowserLabel(choice.browser);

  if (choice.install) return { install: { ...choice, install: choice.install } };

  const engine = guidedEngine(choice.browser);
  const extension: ToolsExtension | { failed: string } = await resolveToolsExtension({ engine, edge: choice.browser === "edge", cacheDir: runtime.cacheDir(), fetchImpl: runtime.fetch });

  if ("failed" in extension) return { opened: false, note: `No browser was opened: ${extension.failed}.` };

  const storePage = options.storePage && (!options.storeEngines || options.storeEngines.includes(engine)) ? options.storePage : null;
  const secret = options.next === null ? "" : crypto.randomBytes(32).toString("base64url");
  const launchHash = secret ? crypto.createHash("sha256").update(secret).digest("hex") : undefined;
  const landing: ConsoleLanding = options.next === null ? { openUrl: options.plainUrl, signedIn: false, note: "" } : await consoleLanding({ workspace: options.workspace, next: options.next, plainUrl: options.plainUrl, api: options.api, launchHash, fetchImpl: runtime.fetch });
  const launchBound = Boolean(secret && landing.launchBound && landing.openUrl.split("#")[0] === LAUNCH_HANDOFF_PAGE);
  const onStorePage = Boolean(storePage && launchBound);
  const extensionDir = guidedCopy(extension.dir, runtime.cacheDir(), engine);

  clearLaunchFile(extensionDir);
  if (launchBound) writeLaunchFile(extensionDir, { handoff: landing.openUrl, secret, expiresAt: launchExpiry(landing.expiresAt), ...(onStorePage ? {} : { front: true as const }) });

  const profileDir = guidedProfileDir(runtime.stateDir(), choice.browser as GuidedBrowser);
  const url = onStorePage && storePage ? storePage : launchBound ? LAUNCH_HANDOFF_PAGE : landing.openUrl;
  const launched = await runtime.launch({ choice, extensionDir, profileDir, url, env: runtime.launchEnv(), ...(options.projectPath ? { projectPath: path.resolve(options.projectPath) } : {}) });

  if (!launched.launched) {
    clearLaunchFile(extensionDir);

    return { opened: false, note: `No browser was opened: ${label} did not start (${launched.reason ?? "no reason given"}).` };
  }

  if (launchBound) (runtime.schedule ?? scheduleLater)(LAUNCH_FILE_KEEP_MS, () => clearLaunchFile(extensionDir));

  const shown = runtime.windowCheck ? await runtime.windowCheck(profileDir) : "unknown";

  if (shown === "headless") {
    clearLaunchFile(extensionDir);

    return { opened: false, note: `No window is showing: ${label} started headless, since a --headless flag reached it from this machine's own browser setup, not from this MCP.` };
  }

  return { opened: true, choice, label, extension, extensionDir, landing, launched, profileDir, onStorePage };
}

async function guidedAnswer(result: string, args: Args, runtime: GuidedConnectRuntime): Promise<string> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(result);
  } catch {
    return result;
  }

  if (!isEnvelope(parsed) || parsed.status !== WORKSPACE_CONNECT_STATUS || !isRow(parsed.value)) return result;

  const { connectLink: laneLink, ...value } = parsed.value;
  const workspace = text(value.workspace);
  const project = text(value.project);
  const base = text(value.storeAccountsUrl);
  if (!workspace || !base) return result;

  const store = Array.isArray(args.browsers) ? args.browsers.map(text).find(Boolean) ?? "" : "";
  const query = store ? `?store=${encodeURIComponent(store)}` : "";
  const plainUrl = `${base}${query}`;
  const read = store && !replacing(args) ? await readStoreAccount({ workspace, store, api: text(args.api) || undefined, fetchImpl: runtime.fetch }) : null;

  if (read && "account" in read && read.account) return connectedAnswer(parsed.command, { workspace, project, store, url: plainUrl }, read.account);

  const unread = read && "unread" in read ? `The ${storeLabel(store)} account of ${workspace} could not be read (${read.unread}), so this connect goes on as if it were not connected.` : "";
  const accountState = unread ? { storeAccount: { read: false, reason: (read as { unread: string }).unread } } : {};
  const answer = { command: parsed.command, value: { ...value, ...accountState }, hint: [unread, text(parsed.hint)].filter(Boolean).join(" ") };

  const keyPage = GUIDED_KEY_PAGES[store];
  const opened = await openGuided({ workspace, next: handoffNext(workspace, store), plainUrl, storePage: keyPage?.url ?? null, storeEngines: keyPage?.engines, api: text(args.api) || undefined, runtime, projectPath: text(args.projectPath) });

  if ("install" in opened) {
    return envelope({
      ok: true,
      command: parsed.command,
      status: WORKSPACE_CONNECT_STATUS,
      value: { ...answer.value, storeAccountsUrl: plainUrl, guidedBrowser: { opened: false, browser: opened.install.browser, why: opened.install.why, install: opened.install.install } },
      hint: `${unread ? `${unread} ` : ""}${opened.install.why} ${guidedInstallAsk(opened.install.install, "call this connect again to open it with extension.dev tools loaded")}`,
    });
  }

  if (!opened.opened) return linkAnswer({ command: parsed.command, workspace, project, store, api: text(args.api) || undefined, given: laneLink, note: opened.note }, answer);

  const { choice, label, extension, landing, launched, profileDir, onStorePage: onKeyPage } = opened;

  const storeName = store ? storeLabel(store) : "the store";
  const signIn = landing.signedIn ? "" : "sign in to extension.dev once, then ";
  const downloads = store === "safari" && guidedEngine(choice.browser) === "chromium";

  if (onKeyPage && downloads) runtime.watchAttach?.({ profileDir, extensionDir: opened.extensionDir });

  const say = onKeyPage && keyPage
    ? keyPage.say({ label, workspace, storeName, downloads })
    : `In the ${label} window that just opened on the ${workspace} Store accounts page, ${signIn}follow the extension.dev tools panel: it takes you to the ${storeName} key page, captures the values when you press it and hands them to the console, so no key passes through this chat. This chat reads the connection from extension.dev by itself.`;
  const openedWord = launchWord(launched);
  const api = text(args.api) || undefined;
  const seconds = store && read && "account" in read ? waitBound(args.waitSeconds) : 0;
  const waited = seconds > 0 ? await waitForAccount({ workspace, store, api, seconds, runtime }) : null;

  if (waited && "account" in waited) return waitedConnectedAnswer(parsed.command, { workspace, project, store, url: plainUrl, api }, waited.account, waited.seconds);

  const readFrom = storeAccountsUrl(workspace, api);
  const waitedLine = waited
    ? `This call waited ${ruleDuration(waited.seconds * 1000, { sentence: true })}, reading ${readFrom} every ${ruleDuration(CONNECT_POLL_MS)}: ${storeName} is ${waited.last}. To read it again without opening anything, call ${readBack(workspace)}.`
    : `Call ${readBack(workspace)} to read whether ${storeName} is connected, or pass waitSeconds to have this call wait for it.`;

  return envelope({
    ok: true,
    command: parsed.command,
    status: GUIDED_STATUS,
    value: {
      workspace,
      ...(project ? { project } : {}),
      ...(store ? { store } : {}),
      storeAccountsUrl: plainUrl,
      guidedBrowser: { opened: true, browser: choice.browser, why: choice.why, profile: profileDir, reused: launched.reused, ...launchFacts(launched) },
      toolsExtension: { source: extension.source, version: extension.version, note: extension.note },
      signedIn: landing.signedIn,
      ...(onKeyPage && keyPage ? { landedOn: keyPage.url } : {}),
      ...accountState,
      ...(waited ? { waited: { seconds: waited.seconds, readFrom, read: waited.last } } : {}),
      sayToPerson: say,
      nextStep: nextStep("connect", say, plainUrl),
    },
    hint: [
      unread,
      `${openedWord} ${choice.why} Profile: ${profileDir}.`,
      extension.source === "bundled" ? extension.note : "",
      landing.note,
      project ? `${project} uses the workspace's ${storeName} account once it is connected, unless it holds a key of its own.` : "",
      `Tell the person: "${say}"`,
      waitedLine,
    ].filter(Boolean).join(" "),
  });
}
