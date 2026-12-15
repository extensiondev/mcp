import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, it, expect, afterEach, vi } from "vitest";

import { findThemeSession, readAppliedThemeSheet } from "../lib/theme-session";
import { parseThemeColorsCss } from "../lib/theme-applied-colors";
import { handler } from "../tools/theme-verify";
import { storedZip } from "./fixtures/stored-zip";

vi.mock("../lib/rdp", async (importOriginal) => ({ ...(await importOriginal<object>()), rdpEvaluateInParentProcess: vi.fn() }));
vi.mock("../lib/cdp-port", async (importOriginal) => ({ ...(await importOriginal<object>()), resolveRdpPort: vi.fn(async () => ({ port: 6000 })) }));
vi.mock("../lib/theme-session", async (importOriginal) => ({ ...(await importOriginal<object>()), findThemeSession: vi.fn(() => ({ kind: "none" })), readAppliedThemeSheet: vi.fn() }));

const SHEET_156 = fs.readFileSync(path.join(__dirname, "fixtures", "theme-colors-chrome-156.css"), "utf8");

const tmp: string[] = [];
afterEach(() => {
  for (const f of tmp.splice(0)) fs.rmSync(f, { force: true, recursive: true });
  vi.unstubAllGlobals();
  vi.clearAllMocks();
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
    expect(r.hint).toBe("Fix what error.message lists in the theme's manifest.json, then call extension_theme_verify again.");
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
    expect(r.value.legs.chromePaints.realPaint.how).toMatch(/^Colors read from Chrome prove the colors only\. A person still has to look for what no color read proves: the theme's images \(theme_frame, .*its tints, and the layout/);
    expect(r.value.legs.chromePaints.appliedColors).toEqual({
      status: "no-session",
      detail: "No live Chromium or Firefox session runs this theme. Call extension_start on the theme's project in a Chromium browser or in Firefox and call again with manifestPath; this leg then reads the colors Chrome applied from chrome://theme/colors.css?sets=ui,chrome, or the colors Firefox wrote on its window.",
    });

    expect(r.value.legs.chromePaints.realPaint.how).toContain("Before Extension.js 4.4.4 the new tab page");
    expect(r.value.legs.chromeAccepts.live.how).toContain("Whether Chrome applied its colors is the appliedColors leg");
    expect(JSON.stringify(r.value.attended)).toMatch(/extension_preview_web share:true, open the share\.themeEditorUrl/);
    expect(r.value.legs.chromeAccepts.live.how).toMatch(/extension_start on the theme project/);
    expect(r.value.legs.chromePaints.realPaint.how).toContain("extension_start headless: false");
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

  it("reads every text pair Chrome paints against the 4.5:1 WCAG minimum: answers the ratio of a derived pair that passes, and warns on a set and a derived pair under it with the key and a value that passes", async () => {
    const dark = (colors: Record<string, number[]>) => verify({ manifest: { name: "t", version: "1", manifest_version: 3, theme: { colors: { frame: [0, 0, 0], toolbar: [0, 0, 0], ...colors } } } });
    const [clean, low, fixed] = await Promise.all([dark({}), dark({ toolbar_text: [60, 64, 67], ntp_background: [0, 0, 0] }), dark({ toolbar_text: [114, 117, 119], ntp_background: [0, 0, 0], ntp_link: [85, 119, 160] })]);

    expect([clean.status, clean.value.legs.chromePaints.contrast.minimum, clean.value.legs.chromePaints.contrast.pairs[0]]).toEqual(["headless-clean", 4.5, { part: "toolbar text on the toolbar", key: "toolbar_text", source: "derived", text: "#727577", background: "#000000", ratio: 4.52 }]);
    expect([low.ok, low.status, low.value.summary.byClass.contrast, low.value.findings.map((f: { key: string; detail: string }) => `${f.key}: ${f.detail}`)]).toEqual([true, "low-contrast", 2, ["colors.toolbar_text: Toolbar text on the toolbar: #3c4043 on #000000 is 2.00:1, under the 4.5:1 WCAG text minimum; the manifest sets colors.toolbar_text. Set colors.toolbar_text to [114,117,119] (4.52:1) or another color that reaches 4.5:1.", "colors.ntp_link: New tab page links on its background: #063774 on #000000 is 1.80:1, under the 4.5:1 WCAG text minimum; Chrome derives colors.ntp_link (the manifest does not set it). Set colors.ntp_link to [85,119,160] (4.53:1) or another color that reaches 4.5:1."]]);
    expect([fixed.status, fixed.value.findings]).toEqual(["headless-clean", []]);
  });
});

describe("leg [2] grammar: an uninstallable manifest is invalid, not clean", () => {
  it("rejects a version Chrome cannot load", async () => {
    const r = await verify({ manifest: { name: "X", version: "v1", theme: { colors: {} } } });
    expect(r.status).toBe("invalid");
    expect(r.value.legs.manifestSays.grammar.versionValid).toBe(false);
    expect(r.value.summary.errors).toBeGreaterThan(0);
    expect(JSON.stringify(r.value.legs.manifestSays.grammar.errors)).toContain("v1");
  });

  it("rejects an empty name", async () => {
    const r = await verify({ manifest: { name: "  ", version: "1.0", theme: { colors: {} } } });
    expect(r.status).toBe("invalid");
    expect(r.value.legs.manifestSays.grammar.nameValid).toBe(false);
  });
});

describe("leg [4] D4 acceptance gap: keys Chrome silently discards", () => {
  it("flags a dead legacy color key instead of reporting clean", async () => {
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [30, 60, 90], tab_text_inactive: [1, 2, 3] } } } });
    expect(r.status).toBe("diverged");
    const d4 = r.value.findings.filter((f: { class: string }) => f.class === "D4");
    expect(d4.some((f: { key: string }) => f.key === "colors.tab_text_inactive")).toBe(true);
    expect(JSON.stringify(r.value.legs.chromeAccepts.discarded)).toContain("tab_text_inactive");
  });

  it("flags an incognito color key as parsed-but-never-rendered", async () => {
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [1, 1, 1], frame_incognito: [2, 2, 2] } } } });
    const finding = r.value.findings.find(
      (f: { key?: string }) => f.key === "colors.frame_incognito",
    );
    expect(finding.class).toBe("D4");
    expect(finding.detail).toMatch(/incognito/i);
  });

  it("flags a color value out of Chrome's byte range once, whatever the key's case", async () => {
    for (const key of ["frame", "Frame"]) {
      const r = await verify({ manifest: { ...CLEAN, theme: { colors: { [key]: [300, 0, 0] } } } });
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
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [1, 1, 1] }, images: { not_a_real_image: "x.png" }, tints: { not_a_real_tint: [0.1, 0.2, 0.3] } } } });
    const keys = r.value.findings.map((f: { key?: string }) => f.key);
    expect(keys).toContain("images.not_a_real_image");
    expect(keys).toContain("tints.not_a_real_tint");
  });
});

describe("924: a value Chromium refuses fails the theme, it is not a key Chromium drops", () => {
  const HEX = { frame: "#1b263b", toolbar: "#415a77" };

  it("1998: reads a shared theme's hex colors as the Extension.js build writes them for Chromium, and answers invalid for a string the build cannot convert, with the array to write", async () => {
    const brand = { ...CLEAN, theme: { colors: { frame: "#0f172a", toolbar: "#1e293b", toolbar_text: "#475569", tab_text: "#f8fafc", ntp_background: "#0f172a", ntp_text: "#f8fafc" } } };
    const [r, refused] = await Promise.all([verify({ manifest: brand, browser: "chrome" }), verify({ manifest: { ...CLEAN, theme: { colors: { frame: "#1b263b80", toolbar: [65, 90, 119] } } }, browser: "chrome" })]);

    expect([r.ok, r.status, r.value.legs.manifestSays.convertedAtBuild.detail.startsWith("Hex converted at build, as Extension.js does"), r.value.legs.manifestSays.convertedAtBuild.colors.frame, JSON.stringify(r).includes("refuses to load"), r.value.legs.chromePaints.contrast.pairs[0]]).toEqual([true, "low-contrast", true, [15, 23, 42], false, { part: "toolbar text on the toolbar", key: "toolbar_text", source: "set", text: "#475569", background: "#1e293b", ratio: 1.93, suggest: [134, 144, 157] }]);
    expect([refused.ok, refused.status, refused.error.code, refused.value.legs.chromeAccepts.discarded, refused.value.summary.errors]).toEqual([false, "invalid", "E_BAD_MANIFEST", [], 2]);
    expect(refused.error.message).toContain('theme.colors.frame "#1b263b80" is not a color the Extension.js build converts for Chromium (#rgb, #rrggbb, rgb(r, g, b) or a CSS color name), so the build stops on it and Chrome loads no other string; Chromium refuses to load this theme ("Invalid value for theme colors - colors must be integers")');
    expect(refused.error.message).toContain("theme.colors.frame as [27, 38, 59, 0.5]");
  });

  it("answers invalid for a tint that is not three numbers", async () => {
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: CLEAN.theme.colors, tints: { buttons: [0.5, 0.5] } } } });

    expect(r.status).toBe("invalid");
    expect(r.error.message).toContain("write theme.tints.buttons that way");
    expect(r.value.legs.chromeAccepts.discarded).toEqual([]);
  });

  it("1998: answers a valid Firefox theme valid with the contrast of the pairs Firefox paints, refuses a color Firefox cannot read in Firefox's words, and picks Firefox for firefox:theme, Firefox keys and CSS strings", async () => {
    const FIREFOX = { manifest_version: 2, name: "t", version: "1", theme: { colors: { frame: "#000000", tab_background_text: "#ffffff" } } };
    const { theme: _omit, ...bare } = FIREFOX;
    const [shared, low, refused, ...picked] = await Promise.all([FIREFOX, { ...bare, theme: { colors: { frame: "navy", tab_background_text: "rgb(255 255 255)", popup: "hsl(0 0% 100%)", popup_text: "#eee" } } }, { ...FIREFOX, browser: "firefox", theme: { colors: { frame: "notacolor", toolbar: [300, 0, 0] } } }, { ...bare, "firefox:theme": FIREFOX.theme }, { ...bare, "chromium:theme": CLEAN.theme }, { ...bare, "chromium:theme": CLEAN.theme, "firefox:theme": { colors: HEX } }, CLEAN].map(({ browser, ...manifest }: Record<string, unknown>) => verify({ manifest, browser })));

    expect([shared.ok, shared.status, shared.value.firefox.legs.firefoxPaints.contrast]).toEqual([true, "headless-clean", { minimum: 4.5, pairs: [{ part: "background tab text on the frame", key: "tab_background_text", text: "#ffffff", background: "#000000", ratio: 21 }] }]);
    expect([low.ok, low.status, low.value.browser, low.value.findings.map((f: { key: string; detail: string }) => `${f.key}: ${f.detail}`)]).toEqual([true, "low-contrast", "firefox", ['colors.popup_text: Panel text on the panels: #eeeeee on #ffffff is 1.16:1, under the 4.5:1 WCAG text minimum. Set colors.popup_text to "#767678" (4.53:1) or another color that reaches 4.5:1.']]);
    expect([refused.ok, refused.status, refused.error.code, refused.error.message]).toEqual([false, "invalid", "E_BAD_MANIFEST", `The theme manifest is not one Firefox applies: ${[["frame", '"notacolor"'], ["toolbar", "[300,0,0]"]].map(([key, value]) => `theme.colors.${key} ${value} is not a color Firefox reads: write a CSS color string (hex such as "#1a2b3c", rgb(), hsl() or a named color such as "navy") or [r, g, b] with whole numbers 0-255 and an optional alpha 0-1`).join("; ")}.`]);
    expect(picked.map((r) => [r.value.browser ?? "chrome", Boolean(r.value.firefox), r.status, r.value.legs.manifestSays.declared.colors])).toEqual([["firefox", false, "headless-clean", ["frame", "tab_background_text"]], ["chrome", false, "headless-clean", ["frame", "toolbar"]], ["chrome", true, "headless-clean", ["frame", "toolbar"]], ["chrome", false, "headless-clean", ["frame", "toolbar"]]]);
  });
});

describe("D1 fabrication candidate is advisory, not a false failure", () => {
  it("flags opaque black on a derivable key without flipping the verdict", async () => {
    const r = await verify({ manifest: { manifest_version: 3, name: "Brand", version: "1.0", theme: { colors: { frame: [30, 60, 90], toolbar_text: [0, 0, 0] } } } });
    expect(r.status).toBe("headless-clean");
    const d1 = r.value.findings.find((f: { class: string }) => f.class === "D1");
    expect(d1).toBeDefined();
    expect(d1.severity).toBe("info");
    expect(d1.key).toBe("colors.toolbar_text");
    expect(r.value.summary.advisories).toBeGreaterThan(0);
  });

  it("does not cry fabrication over a required frame set to black", async () => {
    const r = await verify({ manifest: { manifest_version: 3, name: "Dark", version: "1.0", theme: { colors: { frame: [0, 0, 0] } } } });
    expect(r.value.findings.some((f: { class: string }) => f.class === "D1")).toBe(false);
  });
});

describe("D3 parity gap: image-derived colors the resolver cannot model", () => {
  it("warns that real Chrome may paint image-derived colors differently", async () => {
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [1, 1, 1] }, images: { theme_frame: "images/frame.png" } } } });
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
      expect(refused.hint).toBe("Pass the path of the project's manifest.json and call again.");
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
      expect(refused.hint).toMatch(/^Put the manifest\.json itself in the project folder/);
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

describe("appliedColors: the colors a live Chromium session applied, read from chrome://theme/colors.css", () => {
  const ALL_KEYS = { frame: [30, 60, 90], frame_inactive: [40, 70, 100], toolbar: [200, 210, 220], toolbar_text: [10, 20, 30], toolbar_button_icon: [11, 22, 33], tab_text: [12, 24, 36], tab_background_text: [13, 26, 39], tab_background_text_inactive: [14, 28, 42], background_tab: [50, 80, 110], background_tab_inactive: [60, 90, 120], bookmark_text: [15, 30, 45], ntp_background: [230, 220, 210], ntp_text: [16, 32, 48], ntp_link: [17, 34, 51], ntp_header: [18, 36, 54], omnibox_text: [19, 38, 57], omnibox_background: [240, 241, 242], button_background: [70, 71, 72] };

  function live(sheet: string, chromium = "Chrome/156.0.8078.4") {
    vi.mocked(findThemeSession).mockReturnValueOnce({ kind: "chromium", projectPath: "/work/dark-theme", browser: "chrome" });
    vi.mocked(readAppliedThemeSheet).mockResolvedValueOnce({ ok: true, text: sheet, chromium });
  }

  it("parses a captured Chrome 156 sheet into variable names and eight-digit hex, skipping what is not a color", () => {
    const sheet = parseThemeColorsCss(SHEET_156);

    expect(sheet.get("frame-active")).toBe("#1e3c5aff");
    expect(sheet.get("toolbar-button-icon-disabled")).toBe("#0b162161");
    expect(sheet.get("tab-background-active-frame-active")).toBe("#c8d2dcff");
    expect(sheet.has("user-color-source")).toBe(false);
    expect(sheet.size).toBe(25);
    expect(parseThemeColorsCss("html{--color-a:#abc;--color-b:#abcd;--color-c:#123456}")).toEqual(new Map([["a", "#aabbccff"], ["b", "#aabbccdd"], ["c", "#123456ff"]]));
  });

  it("passes every color key the sheet shows, naming the part, the variable and the Chromium version", async () => {
    live(SHEET_156);
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: ALL_KEYS } } });
    const leg = r.value.legs.chromePaints.appliedColors;

    expect(r.status).toBe("low-contrast");
    expect(r.value.findings.map((f: { key: string }) => f.key)).toEqual(["colors.tab_background_text", "colors.tab_background_text_inactive"]);
    expect(leg).toMatchObject({ status: "pass", chromium: "Chrome/156.0.8078.4", notReadable: [] });
    expect(leg.colors.map((row: { status: string }) => row.status)).toEqual(Array(19).fill("pass"));
    expect(leg.colors.find((row: { part: string }) => row.part === "active tab")).toEqual({ key: "toolbar", part: "active tab", cssVar: "tab-background-active-frame-active", status: "pass", expected: "#c8d2dcff", applied: "#c8d2dcff" });
    expect(leg.detail).toContain("can change between Chromium releases");
    expect(r.value.needsAttended).toBe(true);
  });

  it("fails a color Chrome applied differently, as a warning that turns the verdict to diverged", async () => {
    live(SHEET_156);
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [30, 60, 91], toolbar: [200, 210, 220] } } } });
    const leg = r.value.legs.chromePaints.appliedColors;

    expect(leg.status).toBe("fail");
    expect(leg.colors[0]).toEqual({ key: "frame", part: "frame", cssVar: "frame-active", status: "fail", expected: "#1e3c5bff", applied: "#1e3c5aff" });
    expect(r.status).toBe("diverged");
    expect(r.value.findings).toContainEqual({ class: "D3", severity: "warn", leg: "chrome-paints", key: "colors.frame", detail: "Chrome/156.0.8078.4 applied #1e3c5aff to the frame (--color-frame-active), but the manifest's colors.frame is #1e3c5bff." });
  });

  it("lists a key the sheet lacks on this version, and a key Chrome discards, as not readable rather than as a pass", async () => {
    live(SHEET_156.replace(/--color-new-tab-page-link:[^;]*;/, ""));
    const r = await verify({ manifest: { ...CLEAN, theme: { colors: { frame: [30, 60, 90], ntp_link: [17, 34, 51], frame_incognito: [1, 1, 1] } } } });
    const leg = r.value.legs.chromePaints.appliedColors;

    expect(leg.status).toBe("pass");
    expect(leg.colors.map((row: { key: string }) => row.key)).toEqual(["frame"]);
    expect(leg.notReadable).toEqual([
      { key: "ntp_link", reason: "not readable from Chrome: Chrome/156.0.8078.4's chrome://theme/colors.css has no --color-new-tab-page-link (new tab page links); its names can change between Chromium releases" },
      { key: "frame_incognito", reason: "not readable from Chrome: Chrome discards it (incognito windows never render extension themes (theme_service.cc:741))" },
    ]);
  });

  it("reads omnibox_background where the Chromium version read puts it: the omnibox field through 146, the suggestions from 156, either between", async () => {
    const sheet = "html:not(#z){--color-location-bar-background:#f0f1f2ff;--color-omnibox-results-background:#ffffffff;}";
    const manifest = { ...CLEAN, theme: { colors: { omnibox_background: [240, 241, 242] } } };

    const read = async (chromium: string) => {
      live(sheet, chromium);

      return (await verify({ manifest })).value.legs.chromePaints.appliedColors.colors[0];
    };

    expect(await read("Chrome/146.0.7670.0")).toMatchObject({ part: "omnibox field", cssVar: "location-bar-background", status: "pass" });
    expect(await read("Chrome/150.0.7800.0")).toMatchObject({ cssVar: "location-bar-background", status: "pass" });
    expect(await read("Chrome/156.0.8078.4")).toMatchObject({ part: "omnibox suggestions", cssVar: "omnibox-results-background", status: "fail", applied: "#ffffffff" });
  });

  it("compares the colors Firefox wrote on its window with firefox:theme, and reads nothing in Safari", async () => {
    vi.mocked(findThemeSession).mockReturnValueOnce({ kind: "gecko", projectPath: "/work/dark-theme", browser: "firefox" }).mockReturnValueOnce({ kind: "other-engine", projectPath: "/work/dark-theme", browser: "safari" });
    vi.mocked((await import("../lib/rdp")).rdpEvaluateInParentProcess).mockResolvedValueOnce({ ok: true, value: { outcome: "read", firefox: "Firefox/162.0", rows: [{ key: "frame", applied: [10, 20, 30, 255], expected: [10, 20, 30, 128] }, { key: "toolbar", applied: [18, 52, 86, 255], expected: [18, 52, 87, 255] }] } });
    const run = () => verify({ manifest: { ...CLEAN, "firefox:theme": { colors: { frame: [10, 20, 30, 0.5], toolbar: "#123457", ntp_background: [9, 9, 9] } } } });
    const [{ status, value }, safari] = [await run(), await run()];

    expect([status, value.legs.chromePaints.appliedColors.colors.map((row: { key: string; status: string; expected: string; applied: string }) => `${row.key} ${row.status} ${row.expected} ${row.applied}`), value.legs.chromePaints.appliedColors.notReadable.map((row: { key: string }) => row.key), value.findings.filter((f: { class: string }) => f.class === "D3").map((f: { detail: string }) => f.detail), safari.value.legs.chromePaints.appliedColors.status, vi.mocked(readAppliedThemeSheet).mock.calls.length]).toEqual(["diverged", ["frame pass #0a141eff #0a141eff", "toolbar fail #123457ff #123456ff"], ["ntp_background"], ["Firefox/162.0 applied #123456ff to the toolbar (--toolbar-background-color), but the manifest's Firefox theme colors.toolbar is #123457ff."], "chromium-or-firefox-only", 0]);
  });
});
