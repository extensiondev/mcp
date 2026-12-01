// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const read = (rel: string) =>
  fs.readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");

describe("the shipped Claude rules send a share ask to extension.dev first", () => {
  it("the rules call the zip a store upload and never hand the person a shell command to run", () => {
    const rules = read("claude/CLAUDE.md");

    expect(rules).toContain("# Zip for store upload (to share a build, use extension_publish)");
    expect(rules).not.toContain("# Zip for distribution");
    expect(rules).toMatch(/never hand one to the person as their next step/);
    expect(rules).not.toMatch(/`npm run dev` without it/);
  });

  it("the rules name the build link and the channel link and never call a link a public page", () => {
    const doc = read("claude/CLAUDE.md");

    expect(doc).toContain("build link");
    expect(doc).toContain("channel link");
    expect(doc).not.toMatch(/public (build[- ])?page/i);
  });
});
