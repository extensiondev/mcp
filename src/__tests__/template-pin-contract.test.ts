import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { PURPOSE_PINNED_COMMIT } from "../lib/purpose-templates";
import { PINNED_COMMIT } from "../lib/template-artifact-source";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, "..", "..");

const THIS_SUBMODULE = "public/mcp";

const NO_SUPERPROJECT = `no .gitmodules above this checkout declares path = ${THIS_SUBMODULE}, so the superproject half of this contract is not checked here`;

const SHA_PATTERN = /\b[0-9a-f]{40}\b/g;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"];

const SCANNED_ROOTS = [
  "apps/web/code.extension.dev/src",
  "apps/web/templates.extension.dev/build-scripts",
  "public/mcp/src/lib",
];

const DECLARED_SOURCES = [
  "apps/web/code.extension.dev/src/generate/template-artifact-source.ts",
  "apps/web/templates.extension.dev/build-scripts/assert-template-fidelity.mjs",
  "apps/web/templates.extension.dev/build-scripts/fetch-examples-data.mjs",
  "public/mcp/src/lib/template-artifact-source.ts",
].sort();

const DECLARED_PURPOSE_SOURCES = ["public/mcp/src/lib/purpose-templates.ts"];

const PURPOSE_SNAPSHOT = path.join(packageRoot, "src", "lib", "purpose-templates-meta.snapshot.json");

const PURPOSE_PINNED_CATALOG = "apps/web/templates.extension.dev/build-scripts/templates-catalog.purpose.pinned.json";

const DECLARED_PURPOSE_JSON: Array<{ file: string; read: (json: Record<string, unknown>) => unknown }> = [
  {
    file: "apps/web/templates.extension.dev/build-scripts/catalog-sources.json",
    read: (json) => (json.sources as Array<{ id?: string; ref?: string }> | undefined)?.find((row) => row.id === "purpose")?.ref,
  },
  {
    file: "apps/web/templates.extension.dev/build-scripts/public-corpus-manifest.json",
    read: (json) => json.purposeRef,
  },
  {
    file: PURPOSE_PINNED_CATALOG,
    read: (json) => (json.source as { commit?: string } | undefined)?.commit,
  },
  {
    file: "apps/web/code.extension.dev/src/generate/fixtures/purpose-corpus.json",
    read: (json) => json.commit,
  },
];

const DECLARED_JSON: Array<{ file: string; field: string }> = [
  {
    file: "apps/web/templates.extension.dev/build-scripts/public-corpus-manifest.json",
    field: "ref",
  },
];

const CATALOG_POINTER_FILE =
  "apps/web/templates.extension.dev/build-scripts/templates-catalog.pinned.json";

const LIVE_CATALOG_POINTER =
  "https://registry.extension.land/extension-dev/catalog/latest.json";

const declaresSubmodule = (dir: string, submodule: string): boolean => {
  const modules = path.join(dir, ".gitmodules");

  return (
    fs.existsSync(modules) &&
    fs.readFileSync(modules, "utf8").includes(`path = ${submodule}`)
  );
};

const findDeclaringRoot = (): string | null => {
  for (let dir = path.dirname(packageRoot); ; dir = path.dirname(dir)) {
    if (declaresSubmodule(dir, THIS_SUBMODULE)) return dir;
    if (dir === path.parse(dir).root) return null;
  }
};

const monorepoRoot = findDeclaringRoot();

const SOURCES_OUTSIDE_THIS_SUBMODULE = DECLARED_SOURCES.filter(
  (relative) => !relative.startsWith(`${THIS_SUBMODULE}/`),
).length;

const isSourceFile = (name: string): boolean =>
  SOURCE_EXTENSIONS.some((ext) => name.endsWith(ext)) &&
  !name.includes(".spec.") &&
  !name.includes(".test.");

const walk = (dir: string, found: string[]): void => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;

    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "__spec__") continue;

      walk(full, found);
      continue;
    }

    if (entry.isFile() && isSourceFile(entry.name)) found.push(full);
  }
};

const shasIn = (file: string): string[] =>
  fs.readFileSync(file, "utf8").match(SHA_PATTERN) ?? [];

const sweepDeclarations = (root: string): Map<string, string[]> => {
  const carriers = new Map<string, string[]>();

  for (const scanned of SCANNED_ROOTS) {
    const dir = path.join(root, scanned);
    if (!fs.existsSync(dir)) continue;

    const files: string[] = [];
    walk(dir, files);

    for (const file of files) {
      const shas = shasIn(file);

      if (shas.length > 0) {
        carriers.set(path.relative(root, file).split(path.sep).join("/"), shas);
      }
    }
  }

  return carriers;
};

describe("the corpus pin floor is non-degenerate, and every copy of it agrees with the catalog pointer", () => {
  it("reads as a full commit sha, never a branch name or a stub", () => {
    expect(PINNED_COMMIT).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("the corpus pin agrees across every declaration", () => {
  let swept = new Map<string, string[]>();

  beforeAll(() => {
    if (monorepoRoot) swept = sweepDeclarations(monorepoRoot);
  }, 60_000);

  it("compares enough sites that a partial checkout cannot hollow it out", () => {
    if (!monorepoRoot) {
      expect(DECLARED_SOURCES.length).toBeGreaterThan(1);

      return;
    }

    expect(SOURCES_OUTSIDE_THIS_SUBMODULE).toBeGreaterThanOrEqual(3);
    expect(
      DECLARED_SOURCES.length,
      "Every declared source has to be compared, plus this package's own.",
    ).toBeGreaterThanOrEqual(SOURCES_OUTSIDE_THIS_SUBMODULE + 1);
  });

  it("finds every declared source the checkout contains", (ctx) => {
    if (!monorepoRoot) return ctx.skip(NO_SUPERPROJECT);

    for (const relative of [...DECLARED_SOURCES, ...DECLARED_PURPOSE_SOURCES]) {
      const file = path.join(monorepoRoot, relative);
      expect(
        fs.existsSync(file),
        `${relative} is declared as a corpus pin site and is missing from the tree. If it moved, move this declaration with it.`,
      ).toBe(true);
    }
  });

  it("discovers no pin site that nobody declared", (ctx) => {
    if (!monorepoRoot) return ctx.skip(NO_SUPERPROJECT);

    expect(
      [...swept.keys()].sort(),
      "A file under the scanned roots carries a 40-character commit sha and is not a declared pin site. Advancing the corpus has to move every one of these together, so declare it here or stop hardcoding the sha there.",
    ).toEqual([...DECLARED_SOURCES, ...DECLARED_PURPOSE_SOURCES].sort());
  });

  it("reads exactly one sha, and the same one, from every source", (ctx) => {
    if (!monorepoRoot) return ctx.skip(NO_SUPERPROJECT);

    expect(swept.size).toBe(DECLARED_SOURCES.length + DECLARED_PURPOSE_SOURCES.length);

    for (const [relative, shas] of swept) {
      const pin = DECLARED_PURPOSE_SOURCES.includes(relative) ? PURPOSE_PINNED_COMMIT : PINNED_COMMIT;

      expect(
        new Set(shas).size,
        `${relative} carries ${shas.length} distinct shas`,
      ).toBe(1);

      expect(
        shas[0],
        `${relative} pins ${shas[0]} while this package pins ${pin}. Advancing the corpus is one change across every declaration, and a surface left behind serves the icons and metadata of a corpus the others have moved past.`,
      ).toBe(pin);
    }
  });

  it("reads the same sha from every declared json field", (ctx) => {
    if (!monorepoRoot) return ctx.skip(NO_SUPERPROJECT);

    for (const { file, field } of DECLARED_JSON) {
      const full = path.join(monorepoRoot, file);
      expect(fs.existsSync(full), `${file} is missing`).toBe(true);
      const value = JSON.parse(fs.readFileSync(full, "utf8"))[field];
      expect(value, `${file} has no ${field}`).toMatch(/^[0-9a-f]{40}$/);
      expect(
        value,
        `${file} pins ${value} at .${field} while this package pins ${PINNED_COMMIT}.`,
      ).toBe(PINNED_COMMIT);
    }
  });

  /* @invariant
   * THE POINTER THE TEMPLATES APP COMMITS IS THE CHANNEL AT RUNTIME.
   *
   * Both runtime readers, the code app and this server, resolve the registry
   * channel pointer first and refuse any commit but the pin, so a pin that
   * disagrees with the published pointer is the value users get only when the
   * registry is unreachable. The templates app commits the pointer it
   * publishes; until that file lands, the live channel is read instead, and a
   * checkout with no network skips rather than passing on nothing.
   */
  it("agrees with the catalog pointer the templates app publishes", async (ctx) => {
    if (!monorepoRoot) return ctx.skip(NO_SUPERPROJECT);

    const committed = path.join(monorepoRoot, CATALOG_POINTER_FILE);

    if (fs.existsSync(committed)) {
      const pinned = JSON.parse(fs.readFileSync(committed, "utf8")) as {
        commit?: string;
        catalog?: string;
        source?: { commit?: string };
      };
      expect(
        pinned.source?.commit ?? pinned.commit,
        `${CATALOG_POINTER_FILE} is the catalog both runtime readers resolve first, so a floor that disagrees with it is the value users get only when the registry is unreachable.`,
      ).toBe(PINNED_COMMIT);

      if (pinned.catalog) {
        expect(pinned.catalog, `${CATALOG_POINTER_FILE}.catalog`).toContain(PINNED_COMMIT);
      }

      return;
    }

    let pointer: { commit?: string; catalog?: string };

    try {
      const response = await fetch(LIVE_CATALOG_POINTER, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      pointer = (await response.json()) as { commit?: string; catalog?: string };
    } catch (error) {
      ctx.skip(
        `${CATALOG_POINTER_FILE} is not committed yet and ${LIVE_CATALOG_POINTER} could not be read (${error instanceof Error ? error.message : String(error)}).`,
      );

      return;
    }

    expect(
      pointer.commit,
      `${LIVE_CATALOG_POINTER} publishes ${pointer.commit} while this package pins ${PINNED_COMMIT}.`,
    ).toBe(PINNED_COMMIT);

    expect(pointer.catalog, `${LIVE_CATALOG_POINTER}.catalog`).toContain(PINNED_COMMIT);
  });
});

describe("the purpose shelf pin agrees with its snapshot and with every purpose declaration", () => {
  it("reads as a full commit sha, and the bundled purpose snapshot is cut at it", () => {
    const snapshot = JSON.parse(fs.readFileSync(PURPOSE_SNAPSHOT, "utf8")) as { source?: unknown; templates?: unknown[] };

    expect(PURPOSE_PINNED_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(snapshot.source).toEqual({ repo: "extensiondev/templates", commit: PURPOSE_PINNED_COMMIT });
    expect(snapshot.templates?.length).toBeGreaterThan(0);
  });

  it("reads the purpose pin from every purpose declaration, and the snapshot is the pinned purpose catalog byte for byte", (ctx) => {
    if (!monorepoRoot) return ctx.skip(NO_SUPERPROJECT);

    for (const { file, read } of DECLARED_PURPOSE_JSON) {
      const full = path.join(monorepoRoot, file);
      expect(fs.existsSync(full), `${file} is missing`).toBe(true);
      expect(
        read(JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>),
        `${file} pins the purpose catalog at another commit than this package's ${PURPOSE_PINNED_COMMIT}; repin src/lib/purpose-templates.ts and copy ${PURPOSE_PINNED_CATALOG} to src/lib/purpose-templates-meta.snapshot.json.`,
      ).toBe(PURPOSE_PINNED_COMMIT);
    }

    expect(
      fs.readFileSync(PURPOSE_SNAPSHOT, "utf8") === fs.readFileSync(path.join(monorepoRoot, PURPOSE_PINNED_CATALOG), "utf8"),
      `src/lib/purpose-templates-meta.snapshot.json differs from ${PURPOSE_PINNED_CATALOG}; copy it over.`,
    ).toBe(true);
  });
});

describe("the vendored theme files name a folder the superproject still holds", () => {
  const VENDORED_THEME_DIR = path.join(
    packageRoot,
    "src",
    "lib",
    "vendor",
    "chrome-theme",
  );
  const SYNC_SCRIPT = path.join(
    packageRoot,
    "scripts",
    "sync-chrome-theme-vendor.mjs",
  );
  const SYNCED_FROM = /Synced verbatim from (packages\/[^/\s]+)\//;
  const SYNCED_SOURCE = /Synced verbatim from (packages\/\S+\.ts)\n/;
  const HEADER_END = "then re-run the sync script.\n\n";

  it("reads a synced-from folder that .gitmodules declares, in every file and in the script", (ctx) => {
    if (!monorepoRoot) return ctx.skip(NO_SUPERPROJECT);

    const declared = fs.readFileSync(
      path.join(monorepoRoot, ".gitmodules"),
      "utf8",
    );
    const carriers = [
      ...fs
        .readdirSync(VENDORED_THEME_DIR)
        .filter((name) => name.endsWith(".ts"))
        .map((name) => path.join(VENDORED_THEME_DIR, name)),
      SYNC_SCRIPT,
    ];

    expect(carriers.length).toBeGreaterThan(1);

    for (const carrier of carriers) {
      const folder = fs.readFileSync(carrier, "utf8").match(SYNCED_FROM)?.[1];

      expect(
        folder,
        `${path.basename(carrier)} names no synced-from folder`,
      ).toBeTruthy();

      expect(
        declared.includes(`path = ${folder}\n`),
        `${path.basename(carrier)} names ${folder}, which the superproject's .gitmodules does not declare. If the folder moved, move the sync script and rerun it.`,
      ).toBe(true);
    }
  });

  it("holds each vendored file equal to its header plus the emulator source", (ctx) => {
    if (!monorepoRoot) return ctx.skip(NO_SUPERPROJECT);

    const script = fs.readFileSync(SYNC_SCRIPT, "utf8");
    const written = (name: string) => script.replace(/\$\{file\}/g, name);
    const copies = fs
      .readdirSync(VENDORED_THEME_DIR)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => {
        const copy = fs.readFileSync(
          path.join(VENDORED_THEME_DIR, name),
          "utf8",
        );
        const relative = copy.match(SYNCED_SOURCE)?.[1] ?? "";

        return { name, copy, relative };
      });

    expect(copies.length).toBeGreaterThan(0);

    for (const { name, relative } of copies) {
      expect(
        path.posix.basename(relative),
        `${name} names no synced-from file of its own name`,
      ).toBe(name);
    }

    const absent = copies
      .map(({ relative }) => relative)
      .filter((relative) => !fs.existsSync(path.join(monorepoRoot, relative)));

    if (absent.length) {
      return ctx.skip(
        `${absent.join(", ")} is not in this checkout (the emulator submodule is not initialized), so the vendored theme copy is not compared here`,
      );
    }

    for (const { name, copy, relative } of copies) {
      const split = copy.indexOf(HEADER_END) + HEADER_END.length;
      const source = fs.readFileSync(path.join(monorepoRoot, relative), "utf8");

      expect(
        copy.includes(HEADER_END),
        `${name} carries no sync header`,
      ).toBe(true);

      for (const line of copy.slice(0, split).split("\n").filter(Boolean)) {
        expect(
          script.includes(`"${line}"`) || written(name).includes(`\`${line}\``),
          `${name} opens with "${line}", which the sync script does not write`,
        ).toBe(true);
      }

      expect(
        copy.slice(split) === source,
        `${name} differs from ${relative}. Edit the emulator source, then run node scripts/sync-chrome-theme-vendor.mjs from public/mcp; a hand edit here is lost at the next sync.`,
      ).toBe(true);
    }
  });
});
