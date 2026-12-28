// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { beforeAll, describe, expect, it } from "vitest";

import { createServer, tools } from "../index";
import { FEATURE_GROUPS, TOOL_POLICY } from "../lib/tool-policy";
import { ERAS, connectEra, type Era, type EraConnection } from "./fixtures/era-client";

/* @invariant THE TOOL LIST IS PAID BEFORE THE FIRST CALL. Every session
 * that loads the server pays for tools/list before it calls anything, and
 * again after each compaction; on 2026-11-06 the list at
 * --features=local,platform was 199,587 characters of JSON, with
 * extension_submit alone at 38,643 (ledger 462). A schema carries one line
 * per property and per action; the long prose lives in the answers the
 * server already writes (hint, sayToPerson, nextStep). The ceilings below
 * are measured on JSON.stringify of each listed tool, the bytes a client
 * actually receives. Since ledger 525 every tool lists its title as the
 * tool's own `title` field, the one the connector directories read, and
 * since ledger 757 only there: `annotations` carries the four hints and no
 * second copy of the title, which won back about 1,200 characters for the
 * split of extension_builds. Ledger 1078 and 1080 raised the whole list
 * from 67,000 to 67,300 for two arguments an agent could not do without:
 * lifetime on extension_auth and workspaceRoot on extension_project_create.
 * Ledger 1100 raised it to 67,450 for workspace on extension_submit and its
 * check, the only way a connect can name a workspace's shared account.
 * Ledger 1106 raised it to 73,850 on 2026-11-24: every description now
 * says what the tool answers and which neighbor answers the rest, and the
 * parameters say what changes, which a grader and a first session read.
 * Ledger 1107 raised it to 81,900 the same day: every tool lists a minimal
 * envelope outputSchema (ok, command, status, value; ok and command
 * required) and repeats its title in annotations, the fields the directory
 * graders and spec-conformance checks read. Each tool's schema is inlined,
 * since tools/list has no shared $defs, so it stays as small as valid.
 * Ledger 1108 raised it to 95,800 the same day, on Cezar's ruling: ten tools
 * that read and wrote are listed as a read twin and a write twin, each
 * carrying only the parameters its own actions take, and the old names
 * answer unlisted; the default list fell from 24 tools to 19 with it.
 * Ledger 1143 raised it to 95,900 on 2026-11-25 for offset on
 * extension_templates_read, the only way to read the rows past a list cut at
 * the 40,000 character answer cap. Ledger 1965 raised it to 96,450 on
 * 2026-12-12 for the clause every live-session tool now carries, which says
 * a running session is needed and that extension_dev starts one, so the
 * first call of a take is not spent on E_SESSION_NOT_FOUND. Ledger 2076
 * raised it to 99,450 on 2026-12-18 for extension_source_read and
 * extension_source_write on the local server, so a project's stored source
 * is pulled and pushed here when the hosted connector is not reachable.
 * Ledger 2080 raised it to 99,650 the same day for grantPermissions on
 * extension_start, the only way a local session answers a microphone or
 * camera prompt for the extension before it shows. Ledger 2224 and 2227
 * raised it to 99,750 on 2026-12-27 for the store undo and Chrome take-down
 * rule on extension_submit and the rollback line on
 * extension_release_promote, Cezar's rulings for what a model says when a
 * person asks for either; 263 characters of submit input text were cut to
 * make room. Ledger 2246 raised it to 99,800 on 2026-12-27 for field on
 * extension_submission_read, the one-field read a first listing guided in
 * chat answers from (Claude my man's R4 under Cezar's first-listing ruling),
 * after 46 characters of that tool's own text were cut. The rejection read
 * raised it to 99,900 on 2026-12-28: reason and its approvalId on
 * extension_submission_read, the store's own rejection words an owner
 * approves once (Cezar's 12-26 ruling), after 16 characters were cut. */
const PER_TOOL = 6_000;
const WHOLE_LIST = 99_900;

type Listed = Awaited<ReturnType<EraConnection["client"]["listTools"]>>["tools"][number];

const lists = {} as Record<Era, { listed: Listed[]; wire: Record<string, unknown> }>;

beforeAll(async () => {
  for (const { era } of ERAS) {
    const { client, answered } = await connectEra(era, { server: () => createServer({ features: [...FEATURE_GROUPS], noShip: false }) });

    lists[era] = { listed: (await client.listTools()).tools, wire: answered("tools/list")! };
  }
});

const size = (tool: Listed): number => JSON.stringify(tool).length;

type Schema = { type?: unknown; enum?: unknown; description?: unknown; properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[] };

const properties = (schema: Schema | undefined, path: string): Array<[string, Schema]> => {
  if (!schema || typeof schema !== "object") return [];

  const own = Object.entries(schema.properties ?? {}).flatMap(([name, child]) => [
    [`${path}.${name}`, child] as [string, Schema],
    ...properties(child, `${path}.${name}`),
  ]);
  const nested = [schema.items, ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].flatMap((child) => properties(child, path));

  return [...own, ...nested];
};

describe.each(ERAS)("the tool list fits a session's budget on a $era client at revision $revision", ({ era, cacheFields, resultType }) => {
  let listed: Listed[] = [];

  beforeAll(() => {
    listed = lists[era].listed;
  });

  it("measures every tool the server registers, with every group on", () => {
    expect(listed.length).toBe(tools.filter((tool) => !TOOL_POLICY[tool.schema.name]?.aliasOf).length);
  });

  it(`keeps the whole list under ${WHOLE_LIST} characters`, () => {
    const total = listed.reduce((sum, tool) => sum + size(tool), 0);

    expect(total, `tools/list is ${total} characters`).toBeLessThan(WHOLE_LIST);
  });

  it(`keeps every tool under ${PER_TOOL} characters`, () => {
    const over = listed
      .map((tool) => ({ name: tool.name, chars: size(tool) }))
      .filter((tool) => tool.chars > PER_TOOL);

    expect(over).toEqual([]);
  });

  it("gives every argument a type and a one-line meaning", () => {
    const missing = listed.flatMap((tool) =>
      properties(tool.inputSchema as Schema, tool.name)
        .filter(([, schema]) => typeof schema.description !== "string" || schema.description.trim() === "")
        .map(([path]) => path),
    );
    const untyped = listed.flatMap((tool) =>
      properties(tool.inputSchema as Schema, tool.name)
        .filter(([, schema]) => !["type", "enum", "const", "anyOf", "oneOf", "$ref"].some((key) => key in schema))
        .map(([path]) => path),
    );

    expect(missing).toEqual([]);
    expect(untyped).toEqual([]);
  });

  it("keeps every enum on the arguments that had one", () => {
    const submit = listed.find((tool) => tool.name === "extension_submit");
    const action = (submit?.inputSchema as Schema).properties?.action;

    expect(Array.isArray(action?.enum)).toBe(true);
    expect(action?.enum).toEqual(expect.arrayContaining(["submit", "publish", "sync-listing"]));
  });

  it(cacheFields ? "answers the list as a complete result that names how long and for whom it may be cached" : "answers the list with no cache field and no result type, which this revision does not have", () => {
    const { tools: _tools, _meta, ...fields } = lists[era].wire;

    expect(fields).toEqual(cacheFields ? { resultType, ttlMs: expect.any(Number), cacheScope: expect.stringMatching(/^(private|public)$/) } : {});
    if (cacheFields) expect(Number.isSafeInteger(fields.ttlMs) && (fields.ttlMs as number) >= 0).toBe(true);
  });
});

describe("one tool list answers every protocol era", () => {
  it("lists the same tools, schemas and annotations byte for byte to a legacy and a modern client", () => {
    expect(lists.modern.listed.length).toBeGreaterThan(10);
    expect(JSON.stringify(lists.modern.listed)).toBe(JSON.stringify(lists.legacy.listed));
    expect(JSON.stringify(lists.modern.wire.tools)).toBe(JSON.stringify(lists.legacy.wire.tools));
  });
});
