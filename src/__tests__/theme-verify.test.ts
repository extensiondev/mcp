import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { handler } from "../tools/theme-verify";
import { storedZip } from "./fixtures/stored-zip";

const tmp: string[] = [];
afterEach(() => {
  for (const f of tmp.splice(0)) fs.rmSync(f, { force: true, recursive: true });
  vi.unstubAllGlobals();
});

function verify(input: Record<string, unknown>) {
  return handler(input as never).then((s) => JSON.parse(s));
}

const CLEAN = {
  manifest_version: 3,
  name: "Clean",
  version: "1.0",
  theme: { colors: { frame: [30, 60, 90], toolbar: [240, 240, 240] } },
};

describe("manifest_version is part of the grammar", () => {
  it("is invalid with no manifest_version in either form", async () => {
    const { manifest_version: _omit, ...bare } = CLEAN;
    const r = await verify({ manifest: bare });
    expect(r.status).toBe("invalid");
    expect(JSON.stringify(r.value)).toMatch(/manifest_version is missing/);
    expect(r.ok).toBe(false);
    expect(r.error.code).toBe("E_BAD_MANIFEST");
    expect(r.error.message).toMatch(/^The theme manifest is not one Chrome loads: .*manifest_version is missing/);
    expect(r.error.hint).toBe("Fix what error.message lists in the theme's manifest.json, then call extension_theme_verify again.");
  });

  it("accepts the Extension.js prefixed chromium:manifest_version", async () => {
    const { manifest_version: _omit, ...bare } = CLEAN;
    const r = await verify({ manifest: { ...bare, "chromium:manifest_version": 3 } });
    expect(r.status).not.toBe("invalid");
  });
});

describe("happy path is honest about what it did NOT verify", () => {
  it("returns headless-clean but still flags the two attended legs", async () => {
    const r = await verify({ manifest: CLEAN });

    expect(r.ok).toBe(true);
    expect(r.status).toBe("headless-clean");
    expect(r.value.needsAttended).toBe(true);
    expect(r.value.legs.appShows.status).toBe("needs-attended");
    expect(r.value.legs.chromePaints.realPaint.status).toBe("needs-attended");
    expect(r.value.legs.chromeAccepts.live.status).toBe("needs-attended");
    expect(r.value.legs.chromePaints.realPaint.how).toContain("No tool can capture the browser's own window today");
    expect(r.value.legs.chromePaints.realPaint.how).toContain("is the Extension.js dev helper's, not Chrome's own");
    expect(r.value.legs.chromeAccepts.live.how).toContain("no tool can capture the browser's own window today");
    expect(JSON.stringify(r.value.attended)).toMatch(/extension_preview_web share:true, open the share\.themeEditorUrl/);
    expect(JSON.stringify(r.value.attended)).toMatch(/extension_dev/);
    expect(JSON.stringify(r.value)).not.toMatch(/assert:theme|install-parity|build-scripts|seed door/);
  });

  it("points the person at the theme editor link the call carries, and refuses one that is not a link", async () => {
    const link = "https://themes.extension.dev/chromium?artifact=gen_ab&source=mcp";
    const r = await verify({ manifest: CLEAN, themeEditorUrl: link });

    expect(r.ok).toBe(true);
    expect(r.value.legs.appShows.how).toBe(`open ${link} in a browser and compare the theme editor's preview with the colors above`);
    expect(r.value.attended[0].how).toBe(r.value.legs.appShows.how);

    const bad = await verify({ manifest: CLEAN, themeEditorUrl: "the theme editor" });

    expect(bad).toMatchObject({ ok: false, status: "bad-request", error: { code: "E_BAD_REQUEST" } });
    expect(bad.error.message).toContain("share.themeEditorUrl");
  });

  it("derives the paint colors as the headless resolver proxy for leg [3]", async () => {
    const r = await verify({ manifest: CLEAN });
    const resolved = r.value.legs.chromePaints.resolver.resolved;
    expect(r.value.legs.chromePaints.resolver.status).toBe("reported");
    expect(typeof resolved.frameActive).toBe("string");
    expect(resolved.frameActive).toMatch(/^#[0-9a-f]{6}$/);
    expect(resolved.frameActive).toBe("#1e3c5a");
  });

  it("reports the declared manifest surface for leg [2]", async () => {
    const r = await verify({ manifest: CLEAN });
    expect(r.value.legs.manifestSays.status).toBe("verified");
    expect(r.value.legs.manifestSays.declared.colors).toEqual(["frame", "toolbar"]);
  });
});

describe("leg [2] grammar: an uninstallable manifest is invalid, not clean", () => {
  it("rejects a version Chrome cannot load", async () => {
    const r = await verify({
      manifest: { name: "X", version: "v1", theme: { colors: {} } },
    });
    expect(r.status).toBe("invalid");
    expect(r.value.legs.manifestSays.grammar.versionValid).toBe(false);
    expect(r.value.summary.errors).toBeGreaterThan(0);
    expect(JSON.stringify(r.value.legs.manifestSays.grammar.errors)).toContain("v1");
  });

  it("rejects an empty name", async () => {
    const r = await verify({
      manifest: { name: "  ", version: "1.0", theme: { colors: {} } },
    });
    expect(r.status).toBe("invalid");
    expect(r.value.legs.manifestSays.grammar.nameValid).toBe(false);
  });
});

describe("leg [4] D4 acceptance gap: keys Chrome silently discards", () => {
  it("flags a dead legacy color key instead of reporting clean", async () => {
    const r = await verify({
      manifest: {
        ...CLEAN,
        theme: { colors: { frame: [30, 60, 90], tab_text_inactive: [1, 2, 3] } },
      },
    });
    expect(r.status).toBe("diverged");
    const d4 = r.value.findings.filter((f: { class: string }) => f.class === "D4");
    expect(d4.some((f: { key: string }) => f.key === "colors.tab_text_inactive")).toBe(
      true,
    );

    expect(
      JSON.stringify(r.value.legs.chromeAccepts.discarded),
    ).toContain("tab_text_inactive");
  });

  it("flags an incognito color key as parsed-but-never-rendered", async () => {
    const r = await verify({
      manifest: {
        ...CLEAN,
        theme: { colors: { frame: [1, 1, 1], frame_incognito: [2, 2, 2] } },
      },
    });
    const finding = r.value.findings.find(
      (f: { key?: string }) => f.key === "colors.frame_incognito",
    );
    expect(finding.class).toBe("D4");
    expect(finding.detail).toMatch(/incognito/i);
  });

  it("flags a color value out of Chrome's byte range once, whatever the key's case", async () => {
    for (const key of ["frame", "Frame"]) {
      const r = await verify({
        manifest: { ...CLEAN, theme: { colors: { [key]: [300, 0, 0] } } },
      });
      expect(r.status).toBe("diverged");
      expect(r.value.legs.chromeAccepts.discarded).toEqual([
        { key: `colors.${key}`, detail: `Chromium discards theme.colors.${key}: channel out of range.` },
      ]);
    }
  });

  it("reads keys the way Chromium does: ASCII case folds, an image path outside the folder and a -0 channel refuse, a fractional logo flag is discarded", async () => {
    const folded = await verify({ manifest: { ...CLEAN, theme: { colors: { Frame: [1, 2, 3] }, images: { Theme_Frame: "images/frame.png" } } } });

    expect(folded.status).toBe("headless-partial");
    expect(folded.value.findings.map((f: { class: string }) => f.class)).toEqual(["D3"]);
    expect(folded.value.findings[0].detail).toContain("frame/toolbar/tab images present");
    expect(folded.value.legs.chromeAccepts.discarded).toEqual([]);
    expect(folded.value.legs.chromePaints.resolver.resolved.frameActive).toBe("#010203");

    const collided = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [10, 10, 200], Frame: [200, 10, 10] } } } });

    expect(collided.value.legs.chromePaints.resolver.resolved.frameActive).toBe("#0a0ac8");
    expect(collided.value.legs.chromeAccepts.discarded).toEqual([
      { key: "colors.Frame", detail: "Chromium discards theme.colors.Frame: superseded by frame." },
    ]);

    const refused = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [-0, 0, 0] }, images: { theme_frame: "../frame.png" } } } });

    expect(refused.status).toBe("invalid");
    expect(refused.error.message).toContain("Invalid path for theme images.");
    expect(refused.error.message).toContain("colors must be integers");
    expect(refused.value.legs.chromeAccepts.discarded).toEqual([]);

    const logo = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [1, 2, 3] }, properties: { ntp_logo_alternate: 0.5 } } } });

    expect(logo.value.legs.chromeAccepts.discarded).toEqual([
      { key: "properties.ntp_logo_alternate", detail: "Chromium discards theme.properties.ntp_logo_alternate: not an integer (Chrome reads 0 or 1), the logo falls back to the derived default." },
    ]);
  });

  it("flags an unknown image key and an unknown tint key", async () => {
    const r = await verify({
      manifest: {
        ...CLEAN,
        theme: {
          colors: { frame: [1, 1, 1] },
          images: { not_a_real_image: "x.png" },
          tints: { not_a_real_tint: [0.1, 0.2, 0.3] },
        },
      },
    });
    const keys = r.value.findings.map((f: { key?: string }) => f.key);
    expect(keys).toContain("images.not_a_real_image");
    expect(keys).toContain("tints.not_a_real_tint");
  });
});

describe("924: a value Chromium refuses fails the theme, it is not a key Chromium drops", () => {
  const HEX = { frame: "#1b263b", toolbar: "#415a77" };

  it("answers invalid for hex colors, with the array to write, and lists none of them as discarded", async () => {
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: HEX } } });

    expect(r.ok).toBe(false);
    expect(r.status).toBe("invalid");
    expect(r.error.code).toBe("E_BAD_MANIFEST");
    expect(r.error.message).toContain('Chromium refuses to load this theme ("Invalid value for theme colors - colors must be integers")');
    expect(r.error.message).toContain("theme.colors.frame as [27, 38, 59] and theme.colors.toolbar as [65, 90, 119]");
    expect(r.value.legs.chromeAccepts.discarded).toEqual([]);
    expect(r.value.summary.errors).toBe(1);
  });

  it("answers invalid for a tint that is not three numbers", async () => {
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: CLEAN.theme.colors, tints: { buttons: [0.5, 0.5] } } } });

    expect(r.status).toBe("invalid");
    expect(r.error.message).toContain("write theme.tints.buttons that way");
    expect(r.value.legs.chromeAccepts.discarded).toEqual([]);
  });

  it("reads the theme Chromium gets from an Extension.js manifest: chromium:theme, not firefox:theme", async () => {
    const { theme: _omit, ...bare } = CLEAN;
    const r = await verify({ manifest: { ...bare, "chromium:theme": CLEAN.theme, "firefox:theme": { colors: HEX } } });

    expect(r.ok).toBe(true);
    expect(r.status).toBe("headless-clean");
    expect(r.value.legs.manifestSays.declared.colors).toEqual(["frame", "toolbar"]);
  });
});

describe("D1 fabrication candidate is advisory, not a false failure", () => {
  it("flags opaque black on a derivable key without flipping the verdict", async () => {
    const r = await verify({
      manifest: {
        manifest_version: 3,
        name: "Brand",
        version: "1.0",
        theme: { colors: { frame: [30, 60, 90], toolbar_text: [0, 0, 0] } },
      },
    });
    expect(r.status).toBe("headless-clean");
    const d1 = r.value.findings.find((f: { class: string }) => f.class === "D1");
    expect(d1).toBeDefined();
    expect(d1.severity).toBe("info");
    expect(d1.key).toBe("colors.toolbar_text");
    expect(r.value.summary.advisories).toBeGreaterThan(0);
  });

  it("does not cry fabrication over a required frame set to black", async () => {
    const r = await verify({
      manifest: { manifest_version: 3, name: "Dark", version: "1.0", theme: { colors: { frame: [0, 0, 0] } } },
    });
    expect(r.value.findings.some((f: { class: string }) => f.class === "D1")).toBe(false);
  });
});

describe("D3 parity gap: image-derived colors the resolver cannot model", () => {
  it("warns that real Chrome may paint image-derived colors differently", async () => {
    const r = await verify({
      manifest: {
        ...CLEAN,
        theme: {
          colors: { frame: [1, 1, 1] },
          images: { theme_frame: "images/frame.png" },
        },
      },
    });
    const d3 = r.value.findings.filter((f: { class: string }) => f.class === "D3");
    expect(d3.length).toBeGreaterThan(0);
    expect(d3[0].leg).toBe("chrome-paints");
  });
});

describe("input handling", () => {
  it("reads a manifest from a path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "theme-verify-"));
    const file = path.join(dir, "manifest.json");
    fs.writeFileSync(file, JSON.stringify(CLEAN));
    tmp.push(dir);

    const r = await verify({ manifestPath: file });
    expect(r.ok).toBe(true);
    expect(r.value.legs.manifestSays.name).toBe("Clean");
  });

  it("accepts a { manifest } seed wrapper like assert:theme --theme", async () => {
    const r = await verify({ manifest: { manifest: CLEAN } });
    expect(r.ok).toBe(true);
    expect(r.value.legs.manifestSays.declared.colors).toEqual(["frame", "toolbar"]);
  });

  it("errors when given neither manifest nor manifestPath", async () => {
    const r = await verify({});
    expect(r.ok).toBe(false);
    expect(r.error.name).toBe("InputError");
  });

  it("errors on an unreadable manifest path", async () => {
    const r = await verify({ manifestPath: "/nope/does/not/exist/manifest.json" });
    expect(r.ok).toBe(false);
    expect(r.error.message).toBe(`Cannot read the theme manifest: ${path.resolve("/nope/does/not/exist/manifest.json")} could not be read (ENOENT)`);
  });

  it("1058: reads only a file called manifest.json and answers a parse failure as a place, never as the file's text", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "theme-verify-"));
    const notes = path.join(dir, "notes.env");
    const file = path.join(dir, "manifest.json");
    tmp.push(dir);
    fs.writeFileSync(notes, "SECRET_TOKEN=hunter2-first-line\n");
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ secret_key_name: "Inside Secret" }));
    fs.writeFileSync(file, "SECRET_TOKEN=hunter2-first-line\n");

    for (const manifestPath of [notes, path.join(dir, "settings.json"), path.join(dir, "missing.json")]) {
      const refused = await verify({ manifestPath });

      expect(refused).toMatchObject({ ok: false, status: "manifest-path-refused", error: { code: "E_BAD_REQUEST", name: "InputError" } });
      expect(refused.error.message).toBe(`manifestPath has to name a file called manifest.json, and ${manifestPath} is not one, so nothing was read.`);
      expect(refused.error.hint).toBe("Pass the path of the project's manifest.json and call again.");
      expect(JSON.stringify(refused)).not.toMatch(/SECRET|hunter2|secret_key_name|Inside Secret/);
    }

    const unparsed = await verify({ manifestPath: file });

    expect(unparsed).toMatchObject({ ok: false, status: "bad-input", error: { code: "E_BAD_REQUEST" } });
    expect(unparsed.error.message).toBe(`${file} is not valid JSON at line 1, column 1`);
    expect(JSON.stringify(unparsed)).not.toMatch(/SECRET|hunter2/);

    fs.writeFileSync(file, JSON.stringify({ secret_key_name: "Inside Secret", other_key_name: 1 }));

    const themeless = await verify({ manifestPath: file });

    expect(themeless).toMatchObject({ ok: false, status: "no-theme", error: { code: "E_NO_THEME" } });
    expect(themeless.error.message).toBe("The manifest declares no `theme` block and no top-level colors, tints or images (2 top-level keys present, none of them one of those), so there is nothing to verify.");
    expect(JSON.stringify(themeless)).not.toMatch(/secret_key_name|other_key_name|Inside Secret/);
  });

  it.skipIf(process.platform === "win32")("1058: refuses a manifest.json that is a link to a file outside its folder", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "theme-verify-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "theme-verify-out-"));
    const link = path.join(dir, "manifest.json");
    tmp.push(dir, outside);
    fs.writeFileSync(path.join(outside, "manifest.json"), JSON.stringify({ ...CLEAN, name: "Outside Secret" }));
    fs.writeFileSync(path.join(outside, "notes.env"), "SECRET_TOKEN=hunter2-first-line\n");

    for (const target of [path.join(outside, "manifest.json"), path.join(outside, "notes.env")]) {
      fs.rmSync(link, { force: true });
      fs.symlinkSync(target, link);

      const refused = await verify({ manifestPath: link });

      expect(refused).toMatchObject({ ok: false, status: "manifest-path-refused", error: { code: "E_BAD_REQUEST" } });
      expect(refused.error.hint).toMatch(/^Put the manifest\.json itself in the project folder/);
      expect(JSON.stringify(refused)).not.toMatch(/SECRET|hunter2|Outside Secret/);
    }
  });
});

describe("a theme the theme editor sends back", () => {
  const SENT_ID = `gen_${"ab".repeat(16)}`;
  const SENT_LINK = `https://themes.extension.dev/chromium?source=themes&artifact=${SENT_ID}`;
  const EDITED = {
    manifest_version: 3,
    name: "Edited in the editor",
    version: "0.0.1",
    icons: { "16": "icons/icon16.png" },
    theme: { colors: { frame: [200, 10, 10], toolbar: [250, 250, 250] }, images: { theme_frame: "images/theme_frame.png" } },
  };
  const PROJECT = { ...CLEAN, description: "Kept", icons: { "16": "brand/16.png" } };

  function serve(status = 200) {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(String(url));

      return status === 200
        ? new Response(storedZip({ "manifest.json": JSON.stringify(EDITED), "images/theme_frame.png": Buffer.from([1, 2, 3]), "icons/icon16.png": Buffer.from([4, 5]), "README.md": "stray" }))
        : new Response("Artifact not found.", { status });
    });

    return calls;
  }

  it("verifies the edited theme merged into the project's manifest, keeping its name, version, keys and icons", async () => {
    const calls = serve();
    const r = await verify({ manifest: PROJECT, sendBack: SENT_LINK });
    const files = r.value.sendBack.files as Array<{ path: string; encoding: string; content: string }>;
    const written = JSON.parse(files.find((file) => file.path === "manifest.json")!.content);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(new RegExp(`/api/artifacts/${SENT_ID}/source\\.zip$`));
    expect(r.ok).toBe(true);
    expect(written).toMatchObject({ name: "Clean", version: "1.0", description: "Kept", icons: PROJECT.icons, theme: EDITED.theme });
    expect(r.value.legs.manifestSays.name).toBe("Clean");
    expect(r.value.legs.manifestSays.declared.images).toEqual(["theme_frame"]);
    expect(files.map((file) => file.path)).toEqual(["manifest.json", "images/theme_frame.png"]);
    expect(files[1]).toEqual({ path: "images/theme_frame.png", encoding: "base64", content: Buffer.from([1, 2, 3]).toString("base64") });
    expect(r.value.sendBack).toMatchObject({ artifactId: SENT_ID, kept: { name: "Clean", version: "1.0" }, icons: "project", iconsLeftOut: ["icons/icon16.png"], skipped: ["README.md"] });
    expect(r.value.sendBack.next).toContain("extension_source_write");
    expect(r.value.sendBack.next).toContain("store screenshots");
    expect(r.value.sendBack.next).not.toContain("extension.dev");
  });

  it("takes the theme's icons only when asked, and reads a send-back passed as the theme editor link", async () => {
    serve();
    const r = await verify({ manifest: PROJECT, themeEditorUrl: SENT_LINK, takeIcons: true });
    const files = r.value.sendBack.files as Array<{ path: string; content: string }>;

    expect(files.map((file) => file.path)).toEqual(["manifest.json", "images/theme_frame.png", "icons/icon16.png"]);
    expect(JSON.parse(files[0]!.content).icons).toEqual(EDITED.icons);
    expect(r.value.sendBack.icons).toBe("theme");
  });

  it("answers a revoked or expired send-back as not found", async () => {
    serve(404);
    const r = await verify({ sendBack: SENT_ID });

    expect(r).toMatchObject({ ok: false, status: "send-back-not-found", error: { code: "E_PLATFORM" } });
    expect(r.error.message).toContain(`No live share ${SENT_ID}`);
  });
});
