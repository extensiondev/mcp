// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";

import { name as PACKAGE_NAME } from "../../package.json";

import type { Server, StandardSchemaV1 } from "@modelcontextprotocol/server";
import type { Skill } from "@modelcontextprotocol/server/ext/skills";

type Env = NodeJS.ProcessEnv | Record<string, string | undefined>;

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

export const NO_SKILL_ENV = "EXTENSION_DEV_NO_SKILL";

export const SKILL_MIME_TYPE = "text/markdown";

const CACHE_FIELDS_SINCE = "2026-07-28";

export interface ListedSkill {
  uri: string;
  name: string;
  description: string;
  mimeType: typeof SKILL_MIME_TYPE;
  size: number;
}

export interface SkillCatalog {
  skills: Skill[];
  listed: ListedSkill[];
  files: Map<string, string>;
}

export type SkillCatalogReader = () => Promise<SkillCatalog>;

const catalogs = new Map<string, Promise<SkillCatalog>>();
const logged = new Set<string>();

function unreadable(root: string, error: unknown): ProtocolError {
  const lines = String(error instanceof Error ? error.message : error).split("\n").map((line) => line.trim()).filter(Boolean);
  const why = (lines.length > 1 ? lines.slice(1) : lines).join("; ");
  const said = `The skill this package carries under ${root} could not be read, so no skill is served: ${why.endsWith(".") ? why.slice(0, -1) : why}. The tools, the prompts and the extension-dev:// documents are not affected. Install the package again (npx -y ${PACKAGE_NAME}@latest) to restore the skill.`;

  if (!logged.has(root)) {
    logged.add(root);
    process.stderr.write(`[extension-mcp] ${said}\n`);
  }

  return new ProtocolError(ProtocolErrorCode.InternalError, said);
}

function skillFolders(root: string): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, "SKILL.md")))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function filesUnder(dir: string, base = ""): string[] {
  return fs
    .readdirSync(path.join(dir, base), { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? filesUnder(dir, path.posix.join(base, entry.name)) : [path.posix.join(base, entry.name)]))
    .sort();
}

async function readCatalog(root: string): Promise<SkillCatalog> {
  const catalog: SkillCatalog = { skills: [], listed: [], files: new Map() };

  for (const name of skillFolders(root)) {
    const bytes: Record<string, Uint8Array> = {};

    for (const rel of filesUnder(path.join(root, name))) bytes[rel] = fs.readFileSync(path.join(root, name, rel));

    const skill = await skillEntry(name, bytes);

    catalog.skills.push(skill);
    catalog.listed.push({
      uri: skill.uri,
      name: skill.frontmatter.name,
      description: skill.frontmatter.description,
      mimeType: SKILL_MIME_TYPE,
      size: bytes["SKILL.md"].byteLength,
    });

    for (const [rel, content] of Object.entries(bytes)) catalog.files.set(`skill://${name}/${rel}`, Buffer.from(content).toString("utf8"));
  }

  return catalog;
}

/* @invariant THE SKILL IS SERVED ONCE OR NOT AT ALL.
 * A client that installed the extension-dev plugin already holds the
 * browser-extension skill as a file, and the plugin starts this server:
 * served here too, the person would see the same skill twice. So the
 * plugin's launch sets EXTENSION_DEV_NO_SKILL=1 and this answers null,
 * which leaves the server with no skills capability, no skills method and
 * no skill:// resource. It is an environment variable and not a flag
 * because the plugin pins a server version, and an older server refuses a
 * flag it does not know while it ignores a variable. A package folder that
 * lost bundled/skills answers null as well, so the capability is never
 * declared over an empty folder. A folder that is there but cannot be read
 * as a skill (a file lost in a partial install, frontmatter the SDK refuses)
 * fails only the skill: every read of the catalog answers one clear error,
 * the failure is written to stderr once, and the rejected read is not kept,
 * so the next call reads the folder again and serves the skill once it is
 * whole.
 */
export function servedSkills(packageDir: string, env: Env = process.env): SkillCatalogReader | null {
  const off = String(env[NO_SKILL_ENV] ?? "").trim().toLowerCase();

  if (off !== "" && off !== "0" && off !== "false" && off !== "off") return null;

  const root = path.join(packageDir, "bundled", "skills");

  if (skillFolders(root).length === 0) return null;

  return () => {
    const known =
      catalogs.get(root) ??
      readCatalog(root).catch((error) => {
        catalogs.delete(root);

        throw unreadable(root, error);
      });

    catalogs.set(root, known);

    return known;
  };
}

function params<T>(read: (value: Record<string, unknown>) => T | string): StandardSchemaV1<unknown, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "extension.dev",
      validate: (value) => {
        const answer = read(value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {});

        return typeof answer === "string" ? { issues: [{ message: answer }] } : { value: answer };
      },
    },
  };
}

const LIST_PARAMS = params<{ cursor?: string }>((value) => (typeof value.cursor === "string" ? { cursor: value.cursor } : {}));

const GET_PARAMS = params<{ uri: string }>((value) => (typeof value.uri === "string" ? { uri: value.uri } : "uri has to be the URI of a skill's SKILL.md, a string."));

/* @invariant THE SKILLS METHODS ARE WRITTEN BY HAND ON THE LOW-LEVEL SERVER.
 * The SDK's own attach takes the high-level McpServer, which would own
 * resources/list and resources/read, and it is marked experimental. These
 * handlers answer the wire shapes of SEP-2640: skills/list with every
 * skill's verbatim frontmatter and its complete {uri, digest, size} set,
 * skills/get for one skill by the URI of its SKILL.md, and -32602 for a URI
 * that is no skill. The entry itself (the frontmatter as JSON, the SHA-256
 * digests) comes from the SDK's skillEntry, over the same bytes
 * resources/read serves, so a host that verifies a read never sees a
 * mismatch. From revision 2026-07-28 on, both results carry ttlMs and
 * cacheScope like the server's other lists; a 2025 connection gets neither.
 */
export function installSkillHandlers(server: Server, catalog: SkillCatalogReader): void {
  const cacheFields = () => ((server.getNegotiatedProtocolVersion() ?? "") >= CACHE_FIELDS_SINCE ? { ttlMs: 0, cacheScope: "private" as const } : {});

  server.registerCapabilities({ extensions: { [SKILLS_EXTENSION]: {} } });

  server.setRequestHandler("skills/list", { params: LIST_PARAMS }, async ({ cursor }) => {
    if (cursor !== undefined) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `skills/list has one page and no cursor ${JSON.stringify(cursor)}. Call it again without a cursor.`);

    return { skills: (await catalog()).skills, ...cacheFields() };
  });

  server.setRequestHandler("skills/get", { params: GET_PARAMS }, async ({ uri }) => {
    const { skills } = await catalog();
    const skill = skills.find((entry) => entry.uri === uri);

    if (!skill) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No skill is served at ${uri}. Call skills/list for the URIs: ${skills.map((entry) => entry.uri).join(", ")}.`);

    return { skill, ...cacheFields() };
  });
}
