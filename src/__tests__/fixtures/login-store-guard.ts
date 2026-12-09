import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, beforeAll } from "vitest";

/* @invariant NO TEST READS OR WRITES THE LOGIN STORE OF THE PERSON RUNNING IT
 * (ledger 1905). A login named acme/widget, a name only this suite uses, sat
 * among a person's stored logins, and a test that drops XDG_CONFIG_HOME, or
 * runs before a redirect, resolves the store under the real home, where it
 * reads that person's tokens and writes beside them. The folders the store
 * resolves to before the setup file redirects it are guarded: any read,
 * write, rename, removal or open under them throws, is remembered, and fails
 * the test or the file, so a forgotten redirect goes red instead of touching
 * a person's logins. The setup file imports this before it redirects
 * anything; a child process this suite spawns is outside the guard and gets
 * the redirected environment from process.env.
 */
export const STORE_REFUSAL = "REAL LOGIN STORE TOUCHED";

const storeHome = (base: string | undefined) => (base?.trim() ? path.resolve(base.trim(), "extension-dev") : "");

type GuardState = { guarded: Set<string>; touches: string[] };

const KEY = Symbol.for("extension-dev.mcp.login-store-guard");
const shared = globalThis as typeof globalThis & { [KEY]?: GuardState };
const installed = Boolean(shared[KEY]);
const state: GuardState = shared[KEY] ?? {
  guarded: new Set(
    [
      storeHome(process.env.XDG_CONFIG_HOME),
      storeHome(path.join(os.homedir(), ".config")),
      ...(process.platform === "win32" ? [storeHome(process.env.APPDATA), storeHome(process.env.LOCALAPPDATA), storeHome(path.join(os.homedir(), "AppData", "Roaming"))] : []),
    ].filter(Boolean),
  ),
  touches: [],
};
shared[KEY] = state;

export function guardedStoreFolders(): string[] {
  return [...state.guarded];
}

export function guardStoreFolder(dir: string): () => void {
  state.guarded.add(path.resolve(dir));

  return () => void state.guarded.delete(path.resolve(dir));
}

export function drainStoreTouches(): string[] {
  return state.touches.splice(0, state.touches.length);
}

function guardedTarget(value: unknown): string | null {
  if (typeof value !== "string" && !(value instanceof URL) && !Buffer.isBuffer(value)) return null;

  const target = path.resolve(value instanceof URL ? fileURLToPath(value) : String(value));

  return [...state.guarded].some((dir) => target === dir || target.startsWith(`${dir}${path.sep}`)) ? target : null;
}

function refuseStoreTouch(name: string, args: unknown[]): void {
  const target = guardedTarget(args[0]) ?? guardedTarget(args[1]);

  if (!target) return;

  const message = `${STORE_REFUSAL}: ${name} ${target}. Point XDG_CONFIG_HOME at a temp folder; a test never touches the login store of the person running it.`;

  state.touches.push(message);
  throw new Error(message);
}

const TOUCHES = [
  "writeFile",
  "appendFile",
  "rename",
  "rm",
  "rmdir",
  "unlink",
  "mkdir",
  "chmod",
  "open",
  "copyFile",
  "cp",
  "symlink",
  "link",
  "truncate",
  "utimes",
  "readFile",
  "readdir",
  "stat",
  "lstat",
  "exists",
  "access",
  "realpath",
  "opendir",
  "watch",
  "watchFile",
  "createReadStream",
  "createWriteStream",
];

function failOnStoreTouches(where: string): void {
  const seen = drainStoreTouches();

  if (seen.length > 0) throw new Error(`${where}\n${seen.join("\n")}`);
}

function guarded(key: string, real: (...rest: unknown[]) => unknown, rejects: boolean): (...args: unknown[]) => unknown {
  function guardedTouch(this: unknown, ...args: unknown[]): unknown {
    try {
      refuseStoreTouch(key, args);
    } catch (error) {
      if (rejects) return Promise.reject(error);
      throw error;
    }

    return Reflect.apply(real, this, args);
  }

  for (const own of Reflect.ownKeys(real)) {
    if (own !== "length" && own !== "name" && own !== "prototype") Object.defineProperty(guardedTouch, own, Object.getOwnPropertyDescriptor(real, own)!);
  }

  return guardedTouch;
}

if (!installed) {
  for (const name of TOUCHES) {
    for (const [owner, key] of [[fs, `${name}Sync`], [fs, name], [fs.promises, name]] as const) {
      const table = owner as unknown as Record<string, unknown>;
      const real = table[key];

      if (typeof real === "function") table[key] = guarded(key, real as (...rest: unknown[]) => unknown, owner === fs.promises);
    }
  }

  syncBuiltinESMExports();

  beforeAll(() => failOnStoreTouches("Touched the real login store while the test file loaded:"));
  afterEach(() => failOnStoreTouches("Touched the real login store during this test:"));
  afterAll(() => failOnStoreTouches("Touched the real login store in a hook of this file, outside any test:"));
}
