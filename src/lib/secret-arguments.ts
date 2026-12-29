// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { CONNECT_STORE_NAMES, type ConnectStore } from "./connect-stores";
import { envelope } from "./envelope";
import { mcpOrigins } from "./origins";

export type SecretKind = "private-key" | "amo-jwt-issuer" | "amo-jwt-secret" | "google-client-secret" | "google-token" | "azure-client-secret" | "jwt" | "named-secret";

interface Shape {
  kind: SecretKind;
  store: ConnectStore | null;
  test: RegExp;
}

const SHAPES: Shape[] = [
  { kind: "private-key", store: "safari", test: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { kind: "amo-jwt-issuer", store: "firefox", test: /\buser:\d+:\d+\b/ },
  { kind: "google-client-secret", store: "chrome", test: /\bGOCSPX-[A-Za-z0-9_-]{10,}/ },
  { kind: "google-token", store: "chrome", test: /\bya29\.[A-Za-z0-9_-]{20,}|\b1\/\/0[A-Za-z0-9_-]{20,}/ },
  { kind: "azure-client-secret", store: "edge", test: /[A-Za-z0-9_~.]{3}\dQ~[A-Za-z0-9_~.-]{31,34}/ },
  { kind: "jwt", store: null, test: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
];

const STORE_TOOL_ONLY: ReadonlySet<SecretKind> = new Set(["named-secret", "jwt"]);

const SECRET_KEY_NAME = /^(?:jwt_?secret|api_?secret|client_?secret|api_?key|private_?key|refresh_?token|access_?token|password|secret|asc_?key_?p8|p8)$/i;

const HEX_SECRET = /^[0-9a-f]{64}$/i;

const OWN_REFUSAL = new Set(["storeSettings"]);

const STORE_TOOLS = new Set([
  "extension_submit",
  "extension_submit_check",
  "extension_submission_read",
  "extension_listing_save",
  "extension_submit_read",
  "extension_approvals_request",
  "extension_publish",
  "extension_release_promote",
  "extension_release_read",
  "extension_release_status",
  "extension_workspace",
  "extension_workspace_read",
  "extension_workspace_configure",
]);

function refusesNamed(tool: string): boolean {
  return STORE_TOOLS.has(tool);
}

const MAX_DEPTH = 6;

export interface SecretHit {
  path: string;
  kind: SecretKind;
  store: ConnectStore | null;
}

function walk(value: unknown, path: string, depth: number, hits: SecretHit[], hexPaths: string[], names = true): void {
  if (depth > MAX_DEPTH || value === null || value === undefined) return;

  if (typeof value === "string") {
    const shape = SHAPES.find((candidate) => candidate.test.test(value));
    if (shape) hits.push({ path, kind: shape.kind, store: shape.store });
    else if (HEX_SECRET.test(value.trim())) hexPaths.push(path);

    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${path}[${index}]`, depth + 1, hits, hexPaths, names));

    return;
  }

  if (typeof value !== "object") return;

  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const at = path ? `${path}.${key}` : key;

    if (names && SECRET_KEY_NAME.test(key) && typeof item === "string" && item.trim()) {
      const shape = SHAPES.find((candidate) => candidate.test.test(item));

      if (shape) hits.push({ path: at, kind: shape.kind, store: shape.store });
      else if (HEX_SECRET.test(item.trim())) hits.push({ path: at, kind: "amo-jwt-secret", store: "firefox" });
      else hits.push({ path: at, kind: "named-secret", store: null });

      continue;
    }

    walk(item, at, depth + 1, hits, hexPaths, names && !(depth === 0 && OWN_REFUSAL.has(key)));
  }
}

export function findSecretArguments(args: Record<string, unknown>): SecretHit[] {
  const hits: SecretHit[] = [];
  const hexPaths: string[] = [];

  walk(args, "", 0, hits, hexPaths);

  if (hits.some((hit) => hit.kind === "amo-jwt-issuer")) {
    for (const path of hexPaths) hits.push({ path, kind: "amo-jwt-secret", store: "firefox" });
  }

  return hits;
}

/* @invariant ONLY STORE KEY MATERIAL IS REFUSED, AND ONLY IT IS CALLED A
 * STORE KEY. A value refuses the call when its shape is a store credential:
 * a private key block (Apple), an AMO JWT issuer and its secret (a lone
 * 64-hex value under a secret's name too), a Google client secret or token
 * (Chrome Web Store), an Azure client secret (Edge). A field merely named
 * like a secret (apiKey, clientSecret, password) is refused only on a store
 * tool, where it can be a store key with no shape of its own; on any other
 * tool it is the extension's own setting as often as not, so it is passed
 * on with a warning that asks for a rotation only if it is a store or live
 * key, never a refusal that calls it one. Until 2026-12-16
 * extension_storage_write refused apiKey "sk-test-stub", seeded into a test
 * browser's storage.local, as store key material and asked the person to
 * rotate it in the store (ledger 2030).
 */
type Schema = Record<string, unknown>;

function declared(path: string, schema: Schema | undefined): boolean {
  let at: Schema | undefined = schema;

  for (const [, key, index] of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    if (!at) return false;

    if (index !== undefined) {
      at = at.items && typeof at.items === "object" ? (at.items as Schema) : undefined;
      continue;
    }

    const properties = at.properties && typeof at.properties === "object" ? (at.properties as Record<string, Schema>) : {};
    if (!Object.prototype.hasOwnProperty.call(properties, key!)) return false;

    at = properties[key!];
  }

  return Boolean(path);
}

/* @invariant A KEY NAME PRINTED BEFORE VALIDATION IS ONE THE SCHEMA DECLARES.
 * This refusal runs before the input is checked, so a key the tool's input
 * schema does not declare is counted, never quoted, in the message, the hint
 * and value.refusedArguments.
 */
export function namedPaths(paths: string[], schema: Schema | undefined): { shown: string[]; others: number; said: string } {
  const shown = paths.filter((path) => declared(path, schema));
  const others = paths.length - shown.length;
  const counted = others ? [`${others} ${shown.length ? "other " : ""}argument${others === 1 ? "" : "s"}`] : [];

  return { shown, others, said: [...shown.map((path) => `"${path}"`), ...counted].join(", ") };
}

export function secretArgumentRefusal(tool: string, args: Record<string, unknown>, schema?: Schema): string | null {
  const hits = findSecretArguments(args);
  if (!hits.some((hit) => !STORE_TOOL_ONLY.has(hit.kind) || refusesNamed(tool))) return null;

  const store = hits.find((hit) => hit.store)?.store ?? null;
  const paths = namedPaths([...new Set(hits.map((hit) => hit.path))], schema);
  const kinds = [...new Set(hits.map((hit) => hit.kind))];
  const connectCall = `extension_submit {action: "connect", store: "${store ?? "<store>"}"}`;
  const name = store ? CONNECT_STORE_NAMES[store] : "the store";
  const say = `That looks like a store key, so this call was refused and nothing was sent or stored. A store key is typed only in the extension.dev console (${new URL(mcpOrigins().console).host}), on the connect page, never in the chat: I can open it with ${connectCall}. Because this key has now passed through the chat, rotate it in ${name} and enter the new one on that page.`;

  return envelope({
    ok: false,
    command: tool,
    status: "credentials-console-only",
    value: {
      refusedArguments: paths.shown,
      ...(paths.others ? { otherArguments: paths.others } : {}),
      kinds,
      ...(store ? { store } : {}),
      connectCall,
      rotate: true,
      sayToPerson: say,
      nextStep: { kind: "connect", say, url: null },
    },
    error: {
      code: "E_CONSOLE_ONLY",
      name: "SecretArgumentRefused",
      message: `${paths.said} ${paths.shown.length + paths.others > 1 ? "carry" : "carries"} what reads as store key material, which this server never takes, stores or forwards. Nothing was sent.`,
    },
    hint: say,
  });
}

export function secretArgumentWarning(tool: string, args: Record<string, unknown>, schema?: Schema): string | undefined {
  const found = findSecretArguments(args);
  if (refusesNamed(tool) || found.some((hit) => !STORE_TOOL_ONLY.has(hit.kind))) return undefined;

  const hits = found.filter((hit) => hit.kind === "named-secret");
  if (!hits.length) return undefined;

  const paths = namedPaths([...new Set(hits.map((hit) => hit.path))], schema);

  return `${paths.said} ${paths.shown.length + paths.others > 1 ? "are" : "is"} named like a secret and was passed on as given. If this is a store key or a live key, rotate it; a store key is typed only in the extension.dev console, on the connect page.`;
}
