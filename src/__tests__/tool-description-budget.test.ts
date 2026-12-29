import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { tools } from "../index";
import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { listedTools } from "../lib/tool-dispatch";
import { DEFAULT_SERVER_OPTIONS, FEATURE_GROUPS, TOOL_POLICY, TOOL_TITLES, toolTitle } from "../lib/tool-policy";
import { TOOL_RENAMES, TOOL_TWINS } from "../lib/tool-twins";

/* @invariant A DESCRIPTION ONLY GETS SHORTER. The reference study of
 * 2026-10-20 found 29 tools carrying 47,938 characters of description, with
 * extension_submit at 8,120 in 27 sentences, the manual the model reads on
 * every call and still misses the one line that matters. The ceilings below
 * are each tool's length at the time it was last cut, rounded up; a change
 * that grows a description past its ceiling fails here, and a cut lowers the
 * ceiling in the same commit. The target shape is four parts: the verb, what
 * it records and which links it makes, what it is not for and the sibling to
 * use, and the one default that surprises; detail belongs in the input
 * descriptions and workflow in the server instructions. Ledger 1106 reset
 * the ceilings once, on 2026-11-24, when every description gained what it
 * answers and which neighbor answers the rest, under a 400-character cap
 * for the default list; from there they only get shorter again. Glama's
 * re-score of 2026-12-03 graded extension_build B and extension_preview_web
 * 3.5 for naming no sibling to run with and leaving defaults unsaid, so 1106
 * raised build, preview_web and start once more for that, under the cap.
 * Ledger 1965 raised every tool that needs a live session once, on
 * 2026-12-12, for the one clause that says so and names extension_dev, so a
 * cold first call is not spent on a refusal; inspect, eval and open were cut
 * to stay under the cap. Ledger 2224 and 2227 raised extension_submit once,
 * on 2026-12-27, for Cezar's rulings that a store undo is a new, higher
 * version and that a Chrome take-down is done in Chrome's own dashboard
 * with no link, and extension_release_promote for the one line that its
 * rollback moves a channel, never a store version.
 */
const CEILINGS: Record<string, number> = {
  extension_feature_plan: 380,
  extension_analyze: 230,
  extension_approvals: 250,
  extension_approvals_read: 170,
  extension_approvals_revoke: 140,
  extension_assert: 380,
  extension_auth: 400,
  extension_auth_login: 230,
  extension_auth_read: 190,
  extension_browsers: 280,
  extension_browsers_install: 230,
  extension_browsers_read: 220,
  extension_build: 370,
  extension_builds: 330,
  extension_builds_act: 310,
  extension_builds_download: 140,
  extension_builds_read: 280,
  extension_create: 360,
  extension_dev: 370,
  extension_docs_search: 270,
  extension_doctor: 290,
  extension_dom_snapshot: 350,
  extension_element: 400,
  extension_element_act: 330,
  extension_element_read: 250,
  extension_eval: 400,
  extension_inspect: 400,
  extension_installed_read: 230,
  extension_logs_read: 390,
  extension_manifest_validate: 280,
  extension_network: 270,
  extension_network_read: 210,
  extension_network_stub: 210,
  extension_open: 400,
  extension_preview_web: 370,
  extension_project_create: 480,
  extension_publish: 400,
  extension_release_promote: 455,
  extension_release_read: 310,
  extension_reload: 320,
  extension_screenshot: 290,
  extension_shares: 310,
  extension_shares_manage: 290,
  extension_shares_read: 190,
  extension_source_read: 290,
  extension_source_write: 350,
  extension_start: 400,
  extension_stop: 310,
  extension_storage: 360,
  extension_storage_read: 200,
  extension_storage_write: 150,
  extension_submit: 690,
  extension_submit_check: 340,
  extension_approvals_request: 350,
  extension_submission_read: 200,
  extension_listing_save: 240,
  extension_templates_read: 370,
  extension_theme_verify: 200,
  extension_try: 280,
  extension_wait: 380,
  extension_workspace: 370,
  extension_workspace_configure: 270,
  extension_workspace_create: 200,
  extension_workspace_read: 180,
};

const TARGET = 400;

describe("tool descriptions only get shorter", () => {
  it("stays under each tool's ceiling, and the ceiling table names every tool", () => {
    const named = tools.filter((tool) => !(tool.schema.name in TOOL_RENAMES));
    const names = named.map((tool) => tool.schema.name).sort();

    expect(Object.keys(CEILINGS).sort()).toEqual(names);

    for (const tool of named) {
      const length = tool.schema.description.replace(/\s+/g, " ").trim().length;

      expect(length, `${tool.schema.name} is ${length} characters; its ceiling is ${CEILINGS[tool.schema.name]}`).toBeLessThanOrEqual(CEILINGS[tool.schema.name]!);
    }
  });

  it("names the tools still above the target, so the cut has a list to work from", () => {
    const over = tools
      .filter((tool) => tool.schema.description.replace(/\s+/g, " ").trim().length > TARGET)
      .map((tool) => tool.schema.name)
      .sort();

    expect(over.length).toBeLessThanOrEqual(2);
  });
});

describe("a description reads the same wherever a directory renders it", () => {
  it("1965: says a running session is needed, and how to start one, on exactly the tools the policy marks as needing one", () => {
    const needsSession = (name: string): boolean => {
      const policy = TOOL_POLICY[name];

      return Boolean(policy?.liveSession || (policy?.actsAs && TOOL_POLICY[policy.actsAs.tool]?.liveSession));
    };

    const saying = (name: string): boolean => tools.find((tool) => tool.schema.name === name)!.schema.description.includes(LIVE_SESSION_CLAUSE);
    const names = tools.map((tool) => tool.schema.name);

    expect(names.filter((name) => needsSession(name) && !saying(name))).toEqual([]);
    expect(names.filter((name) => !needsSession(name) && saying(name))).toEqual([]);
    expect(names.filter(needsSession)).toEqual(expect.arrayContaining(["extension_storage_read", "extension_element_read", "extension_dom_snapshot"]));
  });

  it("routes build, preview and open to the session that runs them in the list a default server answers", () => {
    const said = Object.fromEntries(listedTools(tools, DEFAULT_SERVER_OPTIONS).map((tool) => [tool.name, tool.description]));

    expect([said.extension_build, said.extension_preview_web, said.extension_open].filter((text) => !/extension_dev or extension_start/.test(text ?? ""))).toEqual([]);
    expect([said.extension_open, said.extension_dev, said.extension_start].join(" ")).toMatch(/launches nothing.*Pick extension_start for the build as it ships; extension_open acts inside this session.*Pick extension_dev while editing/);
  });

  it("writes no placeholder as a bare <word>, which an HTML renderer swallows", () => {
    const listed = listedTools(tools, { features: [...FEATURE_GROUPS], noShip: false });
    const prose: string[] = [];

    const walk = (value: unknown, where: string): void => {
      if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${where}.${i}`));
      else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value)) {
          if (key === "description" && typeof item === "string") prose.push(`${where}: ${item}`);
          else if (key !== "default") walk(item, `${where}.${key}`);
        }
      }
    };

    for (const tool of listed) walk({ description: tool.description, inputSchema: tool.inputSchema }, tool.name);

    expect(prose.filter((text) => /<[a-z][a-z ]*>/i.test(text.replace(/`[^`]*`/g, "")))).toEqual([]);
  });

  it("1895: names the namespace a Safari bundle id may not take, in the hosted server's words", () => {
    const submit = tools.find((tool) => tool.schema.name === "extension_submit")!;

    expect(JSON.stringify(submit.schema.inputSchema)).toContain('"bundleId":{"type":"string","description":"Safari: reverse-DNS id, never dev.extension.*."}');
  });
});

describe("every tool carries a title a consent prompt can show", () => {
  it("has a two-to-five-word title that starts with a capital verb, for every registered tool", () => {
    for (const name of Object.keys(TOOL_POLICY)) {
      const title = TOOL_TITLES[name];

      expect(title, name).toBeTruthy();
      expect(title!.split(" ").length, `${name}: ${title}`).toBeGreaterThanOrEqual(2);
      expect(title!.split(" ").length, `${name}: ${title}`).toBeLessThanOrEqual(5);
      expect(title, `${name}: ${title}`).toMatch(/^[A-Z][a-z]+ /);
    }

    expect(Object.keys(TOOL_TITLES).sort()).toEqual(Object.keys(TOOL_POLICY).sort());
    expect(toolTitle("extension_submit")).toBe("Submit to a store");
    expect(toolTitle("nope")).toBe("nope");
  });

  it("1108: names the write a tool can make in its title, so the title matches what it does", () => {
    expect(toolTitle("extension_storage")).toMatch(/write/);
    expect(toolTitle("extension_browsers")).toMatch(/Install/);
    expect(TOOL_POLICY.extension_submit_check!.annotations.readOnlyHint).toBe(false);
  });

  it("1942: titles extension_shares_manage by every act it takes, never by create and revoke alone", () => {
    const { actions } = TOOL_TWINS.find((twin) => twin.name === "extension_shares_manage")!;

    expect(actions).toEqual(["create", "extend", "revoke"]);
    expect(toolTitle("extension_shares_manage")).toBe("Manage share links");
  });

  it("1108: splits every tool that read and wrote into a read-only twin and a write twin, and lists the old name nowhere", () => {
    const twins = Object.entries(TOOL_POLICY).filter(([name, policy]) => policy.actsAs && !policy.actsAs.askingOnly && !(name in TOOL_RENAMES));
    const split = [...new Set(twins.map(([, policy]) => policy.actsAs!.tool))].sort();

    expect(split).toEqual(["extension_approvals", "extension_auth", "extension_browsers", "extension_builds", "extension_element", "extension_network", "extension_shares", "extension_storage", "extension_submit", "extension_workspace"]);

    for (const old of split) {
      const own = twins.filter(([, policy]) => policy.actsAs!.tool === old);

      expect(own.some(([, policy]) => policy.annotations.readOnlyHint), `${old} has a read twin`).toBe(true);
      if (old !== "extension_submit") expect(own.some(([, policy]) => !policy.annotations.readOnlyHint), `${old} has a write twin`).toBe(true);
      if (old !== "extension_submit") expect(TOOL_POLICY[old]!.aliasOf, old).toEqual(own.map(([name]) => name));
    }

    for (const [name, policy] of twins) expect(policy.annotations.readOnlyHint ? !policy.annotations.destructiveHint && !policy.ships : true, name).toBe(true);
  });

  it("1108: names the twins, never the old names, in every sentence an answer or description carries", () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const old = Object.keys(TOOL_POLICY).filter((name) => TOOL_POLICY[name]!.aliasOf);
    const prose = new RegExp(`\\b(${old.join("|")})\\b[^_."':a-z]`);
    const keyed = new Set(["tool-twins.ts", "tool-policy.ts", "tool-annotations.ts", "docs-meta.ts"]);
    const named = ["tools", "lib"].flatMap((dir) =>
      fs.readdirSync(path.join(src, dir)).filter((file) => file.endsWith(".ts") && !keyed.has(file)).flatMap((file) =>
        fs.readFileSync(path.join(src, dir, file), "utf8").split("\n")
          .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line) && prose.test(line))
          .map((line) => `${dir}/${file}: ${line.trim().slice(0, 120)}`)));

    expect(old.length).toBe(16);
    expect(named).toEqual([]);
  });
});
