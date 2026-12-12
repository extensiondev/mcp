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
  CALL_TIMEOUT,
  SESSION_BROWSER,
  SESSION_PROJECT_PATH,
} from "../lib/common-schema";
import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { actFrameJson, addWarning, patchValue, runActVerb, type ActArgs } from "../lib/act";
import { observeAfterAct, observeAsked, OBSERVE_PROPERTY } from "../lib/observe-surface";
import { resolveExtensionId, surfaceDocument } from "./open";
import { ENGINE_4_4_4, sessionEngineAtLeast } from "../lib/engine-version";
import { envelope } from "../lib/envelope";
import { jsonTextType, jsonType, sameJsonValue } from "../lib/json-value";
import {
  ambiguousSessionRefusal,
  resolveSessionBrowser,
} from "../lib/session-browser";
import { isSafariTarget } from "../lib/safari-dev-options";
import { removeStorageKeys, type StorageErase } from "../lib/storage-erase";

export const schema = {
  name: "extension_storage",
  description:
    `Read or write the extension's storage (chrome.storage or browser.storage) from its background, with no eval. Answers a key's value or the whole area; a write reads back in value.readBack. extension_eval would need allowEval for the same. Needs the session's control channel (on by default in extension_dev). ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      action: {
        type: "string",
        enum: ["get", "set", "remove", "clear"],
        description: "get: a key, or the whole area; set: one key; remove: a key or keys; clear: every key, with confirm.",
      },
      area: {
        type: "string",
        enum: ["local", "sync", "session", "managed"],
        default: "local",
        description: "local (this device), sync (the browser account), session (until restart) or managed (policy, read-only).",
      },
      key: {
        type: ["string", "array"],
        description: "Key to read or write, or keys to remove; omitted with get, the whole area answers.",
      },
      confirm: { type: "boolean", description: "clear needs true." },
      value: {
        type: ["string", "number", "boolean", "object", "array", "null"],
        description:
          "Value to set; null or \"\": use valueJson.",
      },
      valueJson: {
        type: "string",
        description:
          "Value as JSON text; not with value.",
      },
      observe: OBSERVE_PROPERTY,
      browser: SESSION_BROWSER,
      timeout: CALL_TIMEOUT,
    },
    required: ["projectPath", "action"],
  },
};

function sourceManifestDeclaresStorage(projectPath: string): { file: string; declares: boolean } | null {
  for (const relative of ["src/manifest.json", "manifest.json"]) {
    let manifest: Record<string, unknown>;

    try {
      manifest = JSON.parse(fs.readFileSync(path.join(projectPath, relative), "utf8"));
    } catch {
      continue;
    }

    const declared = Object.entries(manifest)
      .filter(([key]) => key === "permissions" || key.endsWith(":permissions"))
      .flatMap(([, value]) => (Array.isArray(value) ? value : []));

    return { file: relative, declares: declared.includes("storage") };
  }

  return null;
}

/* @invariant A WHOLE-AREA READ NAMES THE AREA AND ITS ITEMS, {} WHEN EMPTY.
 * The area's keys were the whole value, so an empty storage.local answered
 * nothing but the server stamp and an agent could not tell an empty area
 * from a failed read (ledger 1692). value.area names the area read and
 * value.items holds what it holds, so a stored key named server or area
 * can no longer collide with the answer's own fields.
 */
const ENGINE_KEY_PREFIX = "__extjs";
const PENDING_ERRORS_KEY = "__extjsPendingErrors";

function wholeAreaRead(parsed: any, area: string): void {
  const held = parsed.value;
  const items: Record<string, unknown> = held && typeof held === "object" && !Array.isArray(held) ? held : {};

  parsed.value = { area, items };
}

/* @invariant A KEYED READ SAYS WHETHER THE KEY WAS THERE (ledger 1777).
 * The engine answers a keyed get with the area's own map, {} for a key that
 * is not stored, so ok with value {} could not be told from a filtered or a
 * failed read. value.found says whether the key was there and value.value
 * holds what it held. The engine never filters a keyed read; its own
 * __extjs keys come and go as the dev runtime writes and removes them.
 */
function keyedRead(parsed: any, area: string, key: string): void {
  const held = parsed.value;
  const found = held !== null && typeof held === "object" && !Array.isArray(held) && Object.prototype.hasOwnProperty.call(held, key);

  parsed.value = { area, key, found, value: found ? held[key] : null };

  if (!found && key.startsWith(ENGINE_KEY_PREFIX)) {
    addWarning(
      parsed,
      `"${key}" is one of the dev runtime's own keys, which it writes and removes itself (it removes ${PENDING_ERRORS_KEY} once it has reported the errors parked there), so it was not stored at this read; nothing filtered it. A whole-area read never lists these keys.`,
    );
  }
}

export async function handler(
  args: ActArgs & {
    action: "get" | "set" | "remove" | "clear";
    area?: string;
    key?: string | string[];
    confirm?: boolean;
    value?: unknown;
    valueJson?: string;
    observe?: boolean | string;
  },
): Promise<string> {
  const ambiguous = ambiguousSessionRefusal(schema.name, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);

  if (args.action === "remove" || args.action === "clear") return eraseHandler({ ...args, action: args.action }, browser);

  if (Array.isArray(args.key)) {
    return envelope({
      ok: false,
      command: schema.name,
      status: "bad-request",
      error: { code: "E_BAD_REQUEST", name: "BadRequest", message: `storage ${args.action} takes one key as a string; only remove takes a list of keys.` },
    });
  }

  const cli = ["storage", args.action, args.projectPath];
  if (args.area) cli.push("--area", args.area);
  if (args.key) cli.push("--key", args.key);

  let intended: unknown;
  let looksLikeJsonText: string | null = null;

  if (args.action === "set") {
    const refusal = (message: string) =>
      envelope({
        ok: false,
        command: schema.name,
        status: "bad-request",
        error: { code: "E_BAD_REQUEST", name: "BadRequest", message },
      });

    if (args.value !== undefined && args.valueJson !== undefined) {
      return refusal("storage set takes value or valueJson, not both.");
    }

    if (args.valueJson !== undefined) {
      try {
        intended = JSON.parse(args.valueJson);
      } catch (err) {
        return refusal(`valueJson is not JSON text (${(err as Error).message}). Quote a string inside it: valueJson: "\\"dark\\"" stores the string dark.`);
      }
    } else if (args.value === undefined) {
      return refusal("storage set requires a value (or valueJson)");
    } else {
      intended = args.value;
      const textType = typeof intended === "string" ? jsonTextType(intended) : null;

      if (textType === "null" || textType === "string") {
        const meant = textType === "null" ? "null" : JSON.stringify(JSON.parse(intended as string));

        return refusal(
          `value arrived as the text ${JSON.stringify(intended)}, which is how some clients send ${textType === "null" ? "JSON null" : `the string ${meant}`}; storing it would write those ${(intended as string).length} characters as a string. Pass valueJson: ${JSON.stringify(intended)} to store ${textType === "null" ? "null" : meant}, or valueJson: ${JSON.stringify(JSON.stringify(intended))} to store the text exactly as sent.`,
        );
      }

      if (textType !== null) looksLikeJsonText = textType;
    }

    if (args.key === undefined) {
      return envelope({
        ok: false,
        command: schema.name,
        status: "bad-request",
        error: {
          code: "E_BAD_REQUEST",
          name: "BadRequest",
          message:
            'storage set requires `key` (string) and `value` args, one key per call. There is no bulk-object set: to seed {a: 1, b: 2}, call once with key: "a" and once with key: "b".',
        },
      });
    }

    cli.push("--value", JSON.stringify(intended));
  }

  cli.push("--browser", browser);
  if (args.timeout != null) cli.push("--timeout", String(args.timeout));

  const raw = await runActVerb(cli, args.projectPath, args.timeout, schema.name);
  let parsed: any;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }

  if (!parsed || typeof parsed !== "object") return raw;

  if (args.action === "get" && args.key === undefined && parsed.ok === true) wholeAreaRead(parsed, args.area ?? "local");
  if (args.action === "get" && args.key !== undefined && parsed.ok === true) keyedRead(parsed, args.area ?? "local", args.key);

  if (args.context && args.context !== "background") {
    addWarning(
      parsed,
      `context: "${args.context}" is not honored: the engine runs every storage call in the background, so this says nothing about what the ${args.context} can read.`,
    );
  }

  const source = parsed.ok === true ? sourceManifestDeclaresStorage(args.projectPath) : null;

  if (source && !source.declares) {
    patchValue(parsed, { manifestDeclaresStorage: false });
    addWarning(
      parsed,
      `${source.file} does not declare the "storage" permission. This call went through the dev session's control channel and answered anyway, but the extension's own code gets no chrome.storage without it: add "storage" to permissions before relying on it in a build.`,
    );
  }

  if (args.action === "set" && parsed.ok === true && args.key !== undefined) {
    const readBackRaw = await runActVerb(
      ["storage", "get", args.projectPath, ...(args.area ? ["--area", args.area] : []), "--key", args.key, "--browser", browser, ...(args.timeout != null ? ["--timeout", String(args.timeout)] : [])],
      args.projectPath,
      args.timeout,
      schema.name,
    );
    let readBack: any;

    try {
      readBack = JSON.parse(readBackRaw);
    } catch {
      readBack = null;
    }

    const stored =
      readBack?.ok === true && readBack.value && typeof readBack.value === "object" && args.key in readBack.value
        ? (readBack.value as Record<string, unknown>)[args.key]
        : undefined;
    const present = stored !== undefined;
    const matches = readBack?.ok === true && present && sameJsonValue(stored, intended);
    patchValue(parsed, {
      readBack: {
        key: args.key,
        ...(readBack?.ok === true
          ? { value: present ? stored : null, present, ...(present ? { type: jsonType(stored) } : {}) }
          : { unreadable: String(readBack?.error?.message ?? readBackRaw.slice(0, 200)) }),
        sentType: jsonType(intended),
        matches,
      },
    });

    if (looksLikeJsonText) {
      addWarning(
        parsed,
        `value arrived as a string that reads as JSON (${looksLikeJsonText}), so it was stored as that string. If you meant the ${looksLikeJsonText}, call again with valueJson: ${JSON.stringify(intended)}.`,
      );
    }

    if (!matches) {
      parsed.ok = false;
      parsed.status = "set-unconfirmed";
      parsed.error = {
        code: "E_CONTROL_ENVELOPE",
        name: "SetUnconfirmed",
        message:
          readBack?.ok === true
            ? `The engine accepted the set, but reading "${args.key}" back from storage.${args.area ?? "local"} answered ${present ? `${JSON.stringify(stored)} (${jsonType(stored)})` : "no such key"}, not the value sent (${JSON.stringify(intended)}, ${jsonType(intended)}).`
            : `The engine accepted the set, but "${args.key}" could not be read back from storage.${args.area ?? "local"}: ${String(readBack?.error?.message ?? readBackRaw.slice(0, 200))}.`,
      };

      parsed.hint = "A storage.onChanged listener or a later write in the extension may have changed it; read it again with action: 'get', or check the listener.";
    } else {
      parsed.status = "set";
    }
  }

  if (args.action === "set") {
    await observeAfterAct(
      parsed,
      observeAsked(args.observe),
      { projectPath: args.projectPath, browser, context: "popup", timeout: args.timeout },
      { surfaceDocument, resolveExtensionId },
      `write to storage.${args.area ?? "local"}`,
    );
  }

  return actFrameJson(parsed);
}

type EraseArgs = ActArgs & { action: "remove" | "clear"; area?: string; key?: string | string[]; confirm?: boolean; observe?: boolean | string };

function badRequest(message: string): string {
  return envelope({ ok: false, command: schema.name, status: "bad-request", error: { code: "E_BAD_REQUEST", name: "BadRequest", message } });
}

async function readArea(args: EraseArgs, browser: string, area: string): Promise<{ frame: any; raw: string }> {
  const raw = await runActVerb(
    ["storage", "get", args.projectPath, "--area", area, "--browser", browser, ...(args.timeout != null ? ["--timeout", String(args.timeout)] : [])],
    args.projectPath,
    args.timeout,
    schema.name,
  );

  try {
    return { frame: JSON.parse(raw), raw };
  } catch {
    return { frame: null, raw };
  }
}

async function eraseThroughEngine(args: EraseArgs, browser: string, area: string, keys: string[]): Promise<StorageErase> {
  const raw = await runActVerb(
    [
      "storage",
      args.action,
      args.projectPath,
      "--area",
      area,
      ...(args.action === "remove" ? keys.map((key) => `--key=${key}`) : []),
      "--browser",
      browser,
      ...(args.timeout != null ? ["--timeout", String(args.timeout)] : []),
    ],
    args.projectPath,
    args.timeout,
    schema.name,
  );

  try {
    const frame = JSON.parse(raw);

    return frame?.ok === true ? { ok: true } : { ok: false, reason: String(frame?.error?.message ?? "the engine gave no reason") };
  } catch {
    return { ok: false, reason: raw.slice(0, 200) };
  }
}

const ownKeys = (frame: any): string[] =>
  frame?.ok === true && frame.value && typeof frame.value === "object" && !Array.isArray(frame.value) ? Object.keys(frame.value) : [];

/* @invariant A REMOVE OR CLEAR ANSWERS THE AREA AS READ AFTER IT. The keys
 * are named from a whole-area read through the control channel (which also
 * wakes the background), removed through the engine (4.4.4 on) or the session's debug port, and the
 * area is read again: value.readBack names the keys still present, and a
 * clear also carries what the area holds now, so "is it gone" never needs a
 * second call (ledger 1557).
 */
async function eraseHandler(args: EraseArgs, browser: string): Promise<string> {
  const area = args.area ?? "local";
  const verb = args.action;

  if (area === "managed") return badRequest(`storage.managed is set by browser policy and is read-only, so it cannot be ${verb === "clear" ? "cleared" : "changed"} from the extension.`);

  const engineErases = sessionEngineAtLeast(args.projectPath, browser, ENGINE_4_4_4);

  if (isSafariTarget(browser) && !engineErases) {
    return badRequest(`Before Extension.js 4.4.4, storage ${verb} reaches the background through the session's debug port, which a Safari session does not have. Upgrade the project's engine, run the project on chrome or firefox to ${verb} keys, or overwrite one with action: "set".`);
  }

  let asked: string[] = [];

  if (verb === "remove") {
    asked = Array.isArray(args.key) ? args.key : typeof args.key === "string" ? [args.key] : [];

    if (asked.length === 0 || asked.some((key) => typeof key !== "string" || key === "")) {
      return badRequest('storage remove requires `key`: one key as a string, or several as a list of strings, e.g. key: ["a", "b"].');
    }

    const internal = asked.filter((key) => key.startsWith("__extjs"));

    if (internal.length > 0) return badRequest(`storage remove refuses ${internal.join(", ")}: __extjs keys belong to the Extension.js dev runtime, not the extension. Nothing was removed.`);
  } else {
    if (args.key !== undefined) return badRequest('storage clear empties the whole area and takes no key; to remove only some keys use action: "remove".');
    if (args.confirm !== true) return badRequest(`storage clear removes every key in storage.${area}; call again with confirm: true to do it.`);
  }

  const before = await readArea(args, browser, area);
  if (!before.frame || before.frame.ok !== true) return before.raw;

  const held = ownKeys(before.frame);
  const targets = verb === "clear" ? held : asked;
  const parsed = before.frame;

  if (targets.length > 0) {
    const byEngine = engineErases ? await eraseThroughEngine(args, browser, area, targets) : null;
    const erased = byEngine && (byEngine.ok || isSafariTarget(browser)) ? byEngine : await removeStorageKeys(args.projectPath, browser, area, targets, args.timeout);

    if (!erased.ok) {
      return envelope({
        ok: false,
        command: schema.name,
        status: `${verb}-failed`,
        value: { area, keys: targets },
        error: { code: "E_CONTROL_ENVELOPE", name: "StorageRemoveFailed", message: `storage.${area} was not changed: ${erased.reason}.` },
        hint: "Call extension_wait to confirm the session is ready, then try again; extension_doctor names the leg that is down.",
      });
    }
  }

  const after = await readArea(args, browser, area);
  const left = ownKeys(after.frame);
  const stillPresent = targets.filter((key) => left.includes(key));
  const readable = after.frame?.ok === true;
  const matches = readable && stillPresent.length === 0;

  parsed.value = {
    area,
    removed: targets.filter((key) => held.includes(key)),
    ...(verb === "remove" ? { notFound: targets.filter((key) => !held.includes(key)) } : {}),
    readBack: readable
      ? { present: stillPresent, ...(verb === "clear" ? { remaining: after.frame.value } : {}), matches }
      : { unreadable: String(after.frame?.error?.message ?? after.raw.slice(0, 200)), matches: false },
  };

  if (matches) {
    parsed.status = verb === "clear" ? "cleared" : "removed";
  } else {
    parsed.ok = false;
    parsed.status = `${verb}-unconfirmed`;
    parsed.error = {
      code: "E_CONTROL_ENVELOPE",
      name: "RemoveUnconfirmed",
      message: readable
        ? `The remove ran, but reading storage.${area} back still answered ${stillPresent.map((key) => JSON.stringify(key)).join(", ")}.`
        : `The remove ran, but storage.${area} could not be read back.`,
    };

    parsed.hint = "A storage.onChanged listener or a later write in the extension may have put it back; read it again with extension_storage_read, or check the listener.";
  }

  await observeAfterAct(
    parsed,
    observeAsked(args.observe),
    { projectPath: args.projectPath, browser, context: "popup", timeout: args.timeout },
    { surfaceDocument, resolveExtensionId },
    `${args.action} on storage.${area}`,
  );

  return actFrameJson(parsed);
}
