// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";

import { renderStoreMdFieldsDoc } from "./docs-store-md-fields";
import { installSkillHandlers, servedSkills, SKILL_MIME_TYPE } from "./skills";

import { name as PACKAGE_NAME, version } from "../../package.json";

import type { Server } from "@modelcontextprotocol/server";

export interface ServerResource {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: "text/markdown";
  file: string;
  section?: string;
  hosted?: () => string;
}

export const RESOURCES: ServerResource[] = [
  {
    uri: "extension-dev://reference/tools",
    name: "tool-reference",
    title: "Tool reference",
    description: "Every tool this package registers, with its inputs, types and defaults, generated from the schemas.",
    mimeType: "text/markdown",
    file: "claude/reference/mcp-tools.md",
  },
  {
    uri: "extension-dev://reference/store-md",
    name: "store-md-fields",
    title: "STORE.md fields",
    description: "The fields a project's STORE.md may carry and the store listing field each one fills.",
    mimeType: "text/markdown",
    file: "claude/reference/store-md-fields.md",
    hosted: () => `${renderStoreMdFieldsDoc()}\n`,
  },
  {
    uri: "extension-dev://reference/security",
    name: "security-notes",
    title: "Security notes",
    description: "What runs on this machine, what leaves it, the eval gate and the approvals a person gives, from the README.",
    mimeType: "text/markdown",
    file: "README.md",
    section: "Security",
  },
  {
    uri: "extension-dev://changelog/current",
    name: "changelog-current",
    title: `Changelog of ${version}`,
    description: `What changed in ${version}, the version of this server that is running, from CHANGELOG.md.`,
    mimeType: "text/markdown",
    file: "CHANGELOG.md",
    section: version,
  },
];

export function packageRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));

  for (;;) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: string };

      if (manifest.name === PACKAGE_NAME) return dir;
    } catch {}

    const parent = path.dirname(dir);

    if (parent === dir) throw new Error(`The ${PACKAGE_NAME} package folder was not found above ${fileURLToPath(import.meta.url)}.`);

    dir = parent;
  }
}

export function markdownSection(text: string, heading: string): string | null {
  const lines = text.split("\n");
  const start = lines.indexOf(`## ${heading}`);

  if (start < 0) return null;

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));

  return `${[lines[start], ...(end < 0 ? rest : rest.slice(0, end))].join("\n").trimEnd()}\n`;
}

export function readResource(uri: string, alsoListed: string[] = []): { uri: string; mimeType: string; text: string } {
  const resource = RESOURCES.find((entry) => entry.uri === uri);

  if (!resource) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No resource has the URI ${uri}. Call resources/list for the URIs: ${[...RESOURCES.map((entry) => entry.uri), ...alsoListed].join(", ")}.`);
  }

  let text: string | null;

  try {
    const whole = fs.readFileSync(path.join(packageRoot(), resource.file), "utf8");

    text = resource.section ? markdownSection(whole, resource.section) : whole;
  } catch {
    text = null;
  }

  if (text === null) {
    const what = resource.section ? `the "${resource.section}" section of ${resource.file}` : resource.file;

    throw new ProtocolError(ProtocolErrorCode.InternalError, `The installed ${PACKAGE_NAME} package does not carry ${what}, which ${uri} serves. Install the package again (npx -y ${PACKAGE_NAME}@latest) and read it again.`);
  }

  return { uri: resource.uri, mimeType: resource.mimeType, text };
}

function bundledSkills(): ReturnType<typeof servedSkills> {
  try {
    return servedSkills(packageRoot());
  } catch {
    return null;
  }
}

/* @invariant A SKILL FILE IS AN ORDINARY RESOURCE TO A CLIENT WITHOUT THE EXTENSION.
 * SEP-2640 serves a skill through the Resources primitive: resources/list
 * names each skill's SKILL.md with the name and description of its
 * frontmatter, and resources/read answers that file and every file beside
 * it under skill://<name>/, listed or not, as the bytes the package
 * carries. The four extension-dev:// documents keep their order and come
 * first. With the skill off, the list and the reads are what they were
 * before the server carried a skill. A skill folder that cannot be read
 * never takes those four documents with it: the list answers them without
 * the skill, a read of one of them never waits on the skill, and only a read
 * of a skill:// address answers the skill's own error.
 */
export function installResourceHandlers(server: Server): void {
  const skills = bundledSkills();

  if (skills) installSkillHandlers(server, skills);

  server.setRequestHandler("resources/list", async () => ({
    resources: [
      ...RESOURCES.map(({ uri, name, title, description, mimeType }) => ({ uri, name, title, description, mimeType })),
      ...(skills ? await skills().then((catalog) => catalog.listed, () => []) : []),
    ],
  }));

  server.setRequestHandler("resources/read", async (request) => {
    const { uri } = request.params;
    const own = RESOURCES.some((entry) => entry.uri === uri);
    const catalog =
      skills && !own
        ? await skills().catch((error) => {
            if (uri.startsWith("skill://")) throw error;

            return null;
          })
        : null;
    const text = catalog?.files.get(uri);

    return { contents: [text === undefined ? readResource(uri, catalog?.listed.map((entry) => entry.uri)) : { uri, mimeType: SKILL_MIME_TYPE, text }] };
  });
}

const HOSTED_RESOURCES = RESOURCES.filter((entry) => entry.hosted);

/* @invariant THE HOSTED SERVER SERVES ONLY THE DOCUMENTS THAT HOLD THERE, FROM
 * CODE. It has no package folder to read, so a document it serves is one the
 * code renders, the same bytes the package file carries. The tool reference
 * names tools it does not list, the security notes and the changelog speak
 * of this machine and this install, and the skill teaches the local tools,
 * so none of those is listed there.
 */
export function installHostedResourceHandlers(server: Server): void {
  server.setRequestHandler("resources/list", async () => ({
    resources: HOSTED_RESOURCES.map(({ uri, name, title, description, mimeType }) => ({ uri, name, title, description, mimeType })),
  }));

  server.setRequestHandler("resources/read", async (request) => {
    const resource = HOSTED_RESOURCES.find((entry) => entry.uri === request.params.uri);

    if (!resource?.hosted) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No resource has the URI ${request.params.uri}. Call resources/list for the URIs: ${HOSTED_RESOURCES.map((entry) => entry.uri).join(", ")}.`);
    }

    return { contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: resource.hosted() }] };
  });
}
