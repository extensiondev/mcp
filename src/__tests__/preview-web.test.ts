import childProcess from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withRequestCredential } from "../lib/credential-scope";
import { soleLinkSurface, withSoleSurface } from "../lib/surface-names";
import { handler, previewWebWith, schema } from "../tools/preview-web";
import { PREVIEW_WEB_LOCAL } from "../tools/preview-web-local";
import { shareAnswer } from "./fixtures/platform-answers";

import type * as CdpPortModule from "../lib/cdp-port";
import type * as UrlsPathsModule from "@extension.dev/urls/paths";

const urlsShape = vi.hoisted(() => ({ chromiumPage: false }));

vi.mock("@extension.dev/urls/paths", async (importOriginal) => {
  const real = await importOriginal<typeof UrlsPathsModule>();

  return {
    ...real,
    previewLocalPath: (...args: Parameters<typeof real.previewLocalPath>) => {
      const local = real.previewLocalPath(...args);

      return urlsShape.chromiumPage ? local.replace(/^\/\?/, "/chromium?") : local;
    },
  };
});

vi.mock("../lib/cdp-port", async (importOriginal) => ({
  ...(await importOriginal<typeof CdpPortModule>()),
  resolveCdpPort: async () => null,
  resolveRdpPort: async () => null,
}));

const MANIFEST = {
  manifest_version: 3,
  name: "Probe Ext",
  version: "1.2.3",
  action: { default_popup: "popup.html" },
  background: { service_worker: "sw.js" },
};

const DEV_SERVER_ID = `preview-${"0123456789abcdef".repeat(2)}`;

function tmpDist(manifest?: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preview-web-"));

  if (manifest !== undefined) {
    fs.writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify(manifest),
    );
  }

  return dir;
}

function jsonFetch(body: unknown, contentType = "application/json"): typeof fetch {
  return (async () => ({
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? contentType : null) },
    json: async () => body,
  })) as unknown as typeof fetch;
}

describe("extension_preview_web", () => {
  const origFetch = global.fetch;
  afterEach(() => {
    global.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it("requires projectPath", () => {
    expect(schema.inputSchema.required).toContain("projectPath");
  });

  it("runs its platform half on the facts the local half hands it, reading no path itself", async () => {
    const local = {
      build: vi.fn(async () => JSON.stringify({ ok: true })),
      distDirOf: vi.fn(() => "/elsewhere/widget/dist/chrome"),
      distOutsideProject: vi.fn(() => false),
      manifestExists: vi.fn(() => true),
      readManifest: vi.fn(() => ({ ...MANIFEST })),
      distPaths: vi.fn(() => []),
      devCheckout: vi.fn(() => "/elsewhere"),
      navigate: vi.fn(async () => JSON.stringify({ ok: true })),
      uploadPreview: vi.fn(async () => ({ ok: true as const, data: { artifactId: "gen_probe", previewUrl: "http://preview.extension.localhost/?preview=gen_probe", leftOut: { secrets: [] } }, body: {} })),
      recordSharedPreview: vi.fn(() => ({ recorded: true, path: "/elsewhere/widget/.extension.dev/shared-previews.json", entries: 1, note: "recorded" })),
    };
    const touched: string[] = [];
    const fsNames = ["readFileSync", "existsSync", "statSync", "writeFileSync", "mkdirSync", "readdirSync", "openSync", "lstatSync", "realpathSync", "renameSync", "unlinkSync", "rmSync", "appendFileSync", "mkdtempSync"] as const;
    const childNames = ["spawn", "spawnSync", "execFile", "execFileSync"] as const;

    for (const name of fsNames) vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => { touched.push(`${name} ${String(a[0])}`); throw new Error("no disk"); }) as never);
    for (const name of childNames) vi.spyOn(childProcess, name).mockImplementation(((...a: unknown[]) => { touched.push(`${name} ${String(a[0])}`); throw new Error("no process"); }) as never);

    const out = await withRequestCredential(
      { token: "claims.sig", api: "http://localhost:3100", projects: [{ workspace: "acme", project: "widget" }], expiresAt: null },
      () => previewWebWith({ projectPath: "/elsewhere/widget", open: true, share: true, probe: false }, local),
    );

    expect(touched).toEqual([]);
    expect(local.build).toHaveBeenCalledWith("/elsewhere/widget", "chrome");
    expect(local.navigate).toHaveBeenCalledWith("/elsewhere/widget", "chrome", expect.stringContaining("preview%3A%2F%2Fbuild%2F"));
    expect(local.devCheckout).toHaveBeenCalledWith("/elsewhere/widget", "preview.extension.dev");
    expect(local.recordSharedPreview).toHaveBeenCalledWith("/elsewhere/widget", expect.objectContaining({ artifactId: "gen_probe", browser: "chrome" }));
    expect(JSON.parse(out)).toMatchObject({ ok: true, status: "previewed", value: { built: true, share: { ok: true, artifactId: "gen_probe" } } });
  });

  it.each([
    { name: "an empty action beside a browser_action popup", manifest: { action: {}, browser_action: { default_popup: "p.html" } }, files: [], surfaces: ["popup"] },
    { name: "an empty options_ui.page beside options_page", manifest: { options_ui: { page: "" }, options_page: "o.html" }, files: [], surfaces: [] },
    { name: "an empty side_panel path beside a sidebar_action panel", manifest: { side_panel: { default_path: "" }, sidebar_action: { default_panel: "s.html" } }, files: [], surfaces: [] },
    { name: "a sidebar_action panel", manifest: { sidebar_action: { default_panel: "s.html" } }, files: [], surfaces: ["side-panel"] },
    { name: "a sandbox list whose first page is empty", manifest: { sandbox: { pages: [""] } }, files: [], surfaces: ["sandbox-page"] },
    { name: "two url overrides Chrome refuses to install", manifest: { action: { default_popup: "p.html" }, chrome_url_overrides: { newtab: "n.html", history: "h.html" } }, files: [], surfaces: [] },
    { name: "a reserved root name Chrome refuses to install", manifest: { action: { default_popup: "p.html" } }, files: ["_private/x.js"], surfaces: [] },
    { name: "the exempt and cleaned underscore names", manifest: { action: { default_popup: "p.html" } }, files: ["_locales/en/messages.json", "_metadata/verified_contents.json"], surfaces: ["popup"] },
    {
      name: "every surface in the emulator's order",
      manifest: { devtools_page: "d.html", side_panel: { default_path: "s.html" }, sandbox: { pages: ["x.html"] }, background: { service_worker: "w.js", page: "b.html" }, options_ui: { page: "o.html" }, chrome_url_overrides: { bookmarks: "k.html" }, action: { default_popup: "p.html" } },
      files: [],
      surfaces: ["popup", "bookmarks", "options", "background-page", "background-worker", "sandbox-page", "side-panel", "devtools"],
    },
  ])("1160: answers the surfaces the emulator's deriveRenderableSurfaces renders for $name", async ({ manifest, files, surfaces }) => {
    const dir = tmpDist({ manifest_version: 3, name: "Parity", version: "1.0.0", ...manifest });

    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), "{}");
    }

    try {
      const out = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, probe: false }));

      expect(out.value.surfaces).toEqual(surfaces);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("1164: answers the content scripts beside the surfaces, and none for a package Chrome refuses", async () => {
    const declared = { content_scripts: [{ matches: ["<all_urls>"], js: ["content/scripts.js"], css: ["content/styles.css"] }] };
    const dir = tmpDist({ manifest_version: 3, name: "Content", version: "1.0.0", ...declared });
    const refused = tmpDist({ manifest_version: 3, name: "Refused", version: "1.0.0", ...declared, chrome_url_overrides: { newtab: "n.html", history: "h.html" } });

    try {
      const out = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, probe: false }));
      expect(out.value.surfaces).toEqual([]);
      expect(out.value.contentScripts).toEqual(declared.content_scripts);
      expect(out.value.contentScriptsNote).toMatch(/sample pages/);

      const none = JSON.parse(await handler({ projectPath: refused, build: false, distPath: refused, probe: false }));
      expect(none.value.contentScripts).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(refused, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("1058: refuses a distPath outside the project, a link out of it included, before anything is read or uploaded", async () => {
    const project = tmpDist(MANIFEST);
    const outside = tmpDist({ ...MANIFEST, name: "Outside Secret" });
    const link = path.join(project, "linked-dist");
    const uploaded = vi.spyOn(PREVIEW_WEB_LOCAL, "uploadPreview");
    const read = vi.spyOn(PREVIEW_WEB_LOCAL, "readManifest");
    fs.symlinkSync(outside, link);
    fs.mkdirSync(path.join(project, "inner"));
    fs.writeFileSync(path.join(project, "inner", "manifest.json"), JSON.stringify(MANIFEST));

    try {
      for (const distPath of [outside, link, path.join(project, "..", path.basename(outside)), path.dirname(project)]) {
        const out = JSON.parse(await handler({ projectPath: project, distPath, share: true, probe: false }));

        expect(out, distPath).toMatchObject({ ok: false, status: "dist-path-refused", error: { code: "E_BAD_REQUEST", retry: "no" }, value: { stage: "resolve-dist" } });
        expect(out.error.message).toMatch(/so nothing was read or uploaded\.$/);
        expect(out.hint).toBe("Pass a distPath inside projectPath, or leave distPath out so the project's own dist is previewed, and call again.");
        expect(JSON.stringify(out)).not.toContain("Outside Secret");
      }

      expect(uploaded).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(JSON.parse(await handler({ projectPath: project, distPath: path.join(project, "inner"), probe: false, hostUrl: "http://localhost:3110" })).status).not.toBe("dist-path-refused");
      expect(JSON.parse(await handler({ projectPath: project, distPath: path.join(project, "missing"), probe: false, hostUrl: "http://localhost:3110" })).status).toBe("no-dist");
    } finally {
      fs.rmSync(project, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("emits a base64url-round-tripping preview://build deep link (probe off)", async () => {
    const dir = tmpDist(MANIFEST);

    try {
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, probe: false, hostUrl: "http://localhost:3110" }),
      );
      expect(out.ok).toBe(true);
      expect(out.value.built).toBe(false);
      expect(out.value.manifest).toMatchObject({
        name: "Probe Ext",
        version: "1.2.3",
        manifestVersion: 3,
      });

      expect(out.value.surfaces).toEqual(
        expect.arrayContaining(["popup", "background-worker"]),
      );

      expect(new URL(out.value.deepLink).port).toBe("3110");
      const internal = new URL(out.value.deepLink).searchParams.get("url") ?? "";
      expect(internal.startsWith("preview://build/")).toBe(true);
      const b64 = internal.slice("preview://build/".length);
      expect(Buffer.from(b64, "base64url").toString("utf8")).toBe(
        path.resolve(dir),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("honors hostUrl and keeps preview as the only door", async () => {
    const dir = tmpDist(MANIFEST);

    try {
      const overridden = JSON.parse(
        await handler({
          projectPath: dir,
          build: false,
          distPath: dir,
          probe: false,
          hostUrl: "http://localhost:4321/",
        }),
      );
      expect(new URL(overridden.value.deepLink).port).toBe("4321");

      const staleArgs = {
        projectPath: dir,
        build: false,
        distPath: dir,
        probe: false,
        hostUrl: "http://localhost:3110",
        inspectUrl: "http://localhost:3106",
      };
      const stale = JSON.parse(await handler(staleArgs));
      expect(new URL(stale.value.deepLink).port).toBe("3110");
      const internal = new URL(stale.value.deepLink).searchParams.get("url") ?? "";
      expect(internal.startsWith("preview://build/")).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("links on the shared preview contract", () => {
    function linkLocal() {
      return {
        build: vi.fn(async () => JSON.stringify({ ok: true })),
        distDirOf: vi.fn(() => "/work/widget/dist/firefox"),
        distOutsideProject: vi.fn(() => false),
        manifestExists: vi.fn(() => true),
        readManifest: vi.fn(() => ({ ...MANIFEST })),
        distPaths: vi.fn(() => []),
        devCheckout: vi.fn(() => "/work/extension-dev"),
        navigate: vi.fn(async () => JSON.stringify({ ok: true })),
        uploadPreview: vi.fn(async () => ({ ok: true as const, data: { artifactId: "gen_link", previewUrl: "https://preview.extension.dev/?preview=gen_link", leftOut: { secrets: [] } }, body: {} })),
        recordSharedPreview: vi.fn(() => ({ recorded: true, path: "/work/widget/.extension.dev/shared-previews.json", entries: 1, note: "recorded" })),
      };
    }

    it.each([
      { browser: "chrome", surface: undefined, engine: "chromium", landed: null, opens: "popup" },
      { browser: "firefox", surface: "sidebar", engine: "firefox", landed: "side-panel", opens: "side-panel" },
      { browser: "edge", surface: "popup", engine: "chromium", landed: "popup", opens: "popup" },
    ])("names engine $engine and surface $landed on the local link, and $opens on the share, for a $browser build asking for $surface", async ({ browser, surface, engine, landed, opens }) => {
      const local = linkLocal();
      const out = JSON.parse(
        await withRequestCredential(
          { token: "claims.sig", api: "http://localhost:3100", projects: [{ workspace: "acme", project: "widget" }], expiresAt: null },
          () => previewWebWith({ projectPath: "/work/widget", browser, ...(surface ? { surface } : {}), share: true, probe: false }, local),
        ),
      );
      const deep = new URL(out.value.deepLink);
      const shared = new URL(out.value.share.previewUrl);

      expect(deep.searchParams.get("url")).toBe(`preview://build/${Buffer.from("/work/widget/dist/firefox").toString("base64url")}`);
      expect(deep.searchParams.get("engine")).toBe(engine);
      expect(deep.searchParams.get("surface")).toBe(landed);
      expect(shared.origin).toBe("https://preview.extension.dev");
      expect(shared.searchParams.get("preview")).toBe("gen_link");
      expect(shared.searchParams.get("engine")).toBe(engine);
      expect(shared.searchParams.get("surface")).toBe(opens);
      expect(local.recordSharedPreview).toHaveBeenCalledWith("/work/widget", expect.objectContaining({ previewUrl: out.value.share.previewUrl }));
    });

    it("1800: says which view a browser without its own previews on, and says no session is live when open:true has none to open in", async () => {
      const server = { address: "http://127.0.0.1:47000/", fragment: () => "k=key", files: 1, bytes: 10, keyExpiresAt: Date.now() + 60_000, closesBy: Date.now() + 600_000, leftOut: [] };
      const served = (live?: string[]) => ({
        ...linkLocal(),
        devCheckout: vi.fn(() => null),
        serveLocal: vi.fn(async () => ({ ok: true as const, server: server as never })),
        ...(live ? { liveSessions: vi.fn(() => live) } : {}),
      });
      const answer = async (browser: string, extra: Record<string, unknown> = {}, live?: string[]) =>
        JSON.parse(await previewWebWith({ projectPath: "/work/widget", browser, ...extra }, served(live)));

      const safari = await answer("safari");
      expect(safari).toMatchObject({ status: "previewed-local", value: { browser: "safari", view: "chromium" } });
      expect(new URL(safari.value.localLink).searchParams.get("engine")).toBe("chromium");
      expect(safari.warnings).toEqual([
        "Safari has no emulator view, so this safari build previews on the Chromium view (value.view): it shows none of Safari's own interface or behavior, so do not report it as a Safari preview; a check of those needs Safari itself (extension_dev).",
      ]);

      const edge = await answer("edge");
      expect(edge.value).toMatchObject({ browser: "edge", view: "chromium" });
      expect(edge.warnings).toEqual([expect.stringMatching(/^edge has no emulator view of its own, so this edge build previews on the Chromium view/)]);

      for (const [browser, view] of [["chrome", "chromium"], ["firefox", "firefox"]] as const) {
        const own = await answer(browser);
        expect(own.value, browser).toMatchObject({ browser, view });
        expect(own.warnings ?? [], browser).toEqual([]);
      }

      const waterfox = await answer("waterfox");
      expect(waterfox.value.view).toBe("firefox");
      expect(waterfox.warnings).toEqual([expect.stringMatching(/^waterfox has no emulator view of its own, so this waterfox build previews on the Firefox view/)]);

      const nobody = await answer("chrome", { open: true }, []);
      expect(nobody.value.opened).toBeUndefined();
      expect(nobody.warnings).toEqual([
        "open:true was not acted on: no extension_dev or extension_start session is live for this project to open it in, and localLink opens once, so the person opens it in a browser on this machine.",
      ]);

      const someone = await answer("chrome", { open: true }, ["chrome"]);
      expect(someone.warnings).toEqual(["open:true was not acted on: localLink opens once, so opening it in the live session would spend it. Open localLink yourself."]);

      const both = await answer("safari", { open: true }, []);
      expect(both.warnings).toHaveLength(2);
      expect(both.warnings.filter((line: string) => line.startsWith("open:true"))).toHaveLength(1);
    });

    it("1735: answers a share made inside an extension.dev checkout with no localhost link and no path on this machine", async () => {
      const local = linkLocal();
      const out = JSON.parse(
        await withRequestCredential(
          { token: "claims.sig", api: "https://www.extension.dev", projects: [{ workspace: "acme", project: "widget" }], expiresAt: null },
          () => previewWebWith({ projectPath: "/work/widget", share: true, probe: false }, local),
        ),
      );
      const text = JSON.stringify(out);

      expect(out.ok).toBe(true);
      expect(out.value).not.toHaveProperty("deepLink");
      expect(out.value).not.toHaveProperty("distDir");
      expect(text).not.toContain("localhost");
      expect(text).not.toContain("/work/widget");
      expect(out.value.share.record.path).toBe(".extension.dev/shared-previews.json");
    });

    it("opens a share on the extension's one page and names none when it has several", () => {
      expect(soleLinkSurface(["popup", "background-worker"])).toBe("popup");
      expect(soleLinkSurface(["popup", "options"])).toBeUndefined();
      expect(soleLinkSurface(["background-worker"])).toBeUndefined();
      expect(withSoleSurface("https://preview.extension.dev/?preview=gen_x&engine=firefox", ["popup"])).toBe("https://preview.extension.dev/?preview=gen_x&engine=firefox&surface=popup");
      expect(withSoleSurface("https://preview.extension.dev/?preview=gen_x&surface=options", ["popup"])).toBe("https://preview.extension.dev/?preview=gen_x&surface=options");
    });

    it("1709: names the engine a share serves, says a brave build previews on generic Chromium, and names an earlier share of the same files", async () => {
      const credential = { token: "claims.sig", api: "http://localhost:3100", projects: [{ workspace: "acme", project: "widget" }], expiresAt: null };
      const answer = async (browser: string, local: ReturnType<typeof linkLocal>) =>
        JSON.parse(await withRequestCredential(credential, () => previewWebWith({ projectPath: "/work/widget", browser, share: true, probe: false }, local)));
      const share = async (browser: string, local: ReturnType<typeof linkLocal>) => (await answer(browser, local)).value.share;

      const chrome = await answer("chrome", linkLocal());
      expect(chrome.value.share.engine).toBe("chromium");
      expect(chrome.value.share.engineNote).toBeUndefined();
      expect(chrome.warnings.join(" ")).not.toContain("no emulator view");

      const brave = await answer("brave", linkLocal());
      expect(brave.value).toMatchObject({ browser: "brave", view: "chromium", share: { engine: "chromium" } });
      expect(brave.value.share.engineNote).toBeUndefined();
      expect(brave.warnings.filter((line: string) => line.includes("no emulator view"))).toEqual([
        "brave has no emulator view of its own, so this brave build previews on the Chromium view (value.view), the one every Chromium-family browser shares: it shows none of brave's own interface or behavior, so a check of those needs brave itself (extension_dev or extension_start).",
      ]);

      const root = fs.mkdtempSync(path.join(os.tmpdir(), "preview-web-same-"));

      try {
        for (const name of ["chrome", "brave"]) {
          fs.mkdirSync(path.join(root, "dist", name), { recursive: true });
          fs.writeFileSync(path.join(root, "dist", name, "manifest.json"), JSON.stringify(MANIFEST));
        }

        fs.mkdirSync(path.join(root, ".extension.dev"));
        const earlier = { sharedAt: "2026-12-08T10:00:00.000Z", previewUrl: "https://preview.extension.dev/?preview=gen_chrome&engine=chromium", artifactId: "gen_chrome", browser: "chrome", distDir: path.join(root, "dist", "chrome") };
        fs.writeFileSync(path.join(root, ".extension.dev", "shared-previews.json"), JSON.stringify({ version: 1, shares: [earlier] }));

        const same = PREVIEW_WEB_LOCAL.sameSharedBuild?.(root, path.join(root, "dist", "brave"), "brave");
        expect(same).toEqual({ browser: "chrome", previewUrl: earlier.previewUrl, sharedAt: earlier.sharedAt });

        fs.writeFileSync(path.join(root, "dist", "brave", "extra.js"), "1");
        expect(PREVIEW_WEB_LOCAL.sameSharedBuild?.(root, path.join(root, "dist", "brave"), "brave")).toBeNull();

        const local = { ...linkLocal(), sameSharedBuild: vi.fn(() => same ?? null) };
        const twin = await share("brave", local);
        expect(local.sameSharedBuild).toHaveBeenCalledWith("/work/widget", "/work/widget/dist/firefox", "brave");
        expect(twin.sameBuildAs).toEqual(same);
        expect(twin.engineNote).toBe(`This build holds the same files as the chrome build shared at ${earlier.sharedAt} (${earlier.previewUrl}), so either link opens the same preview; hand out one.`);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it("answers a theme editor link beside the preview link only when the shared build carries a theme", async () => {
      const themed = linkLocal();
      themed.readManifest.mockImplementation(() => ({ ...MANIFEST, theme: { colors: { frame: [0, 0, 0] } } }));
      const plain = linkLocal();
      const share = async (local: ReturnType<typeof linkLocal>) =>
        JSON.parse(
          await withRequestCredential(
            { token: "claims.sig", api: "https://www.extension.dev", projects: [{ workspace: "acme", project: "widget" }], expiresAt: null },
            () => previewWebWith({ projectPath: "/work/widget", share: true, probe: false }, local),
          ),
        ).value.share;

      const withTheme = await share(themed);
      const withoutTheme = await share(plain);

      expect(withTheme.themeEditorUrl).toBe("https://themes.extension.dev/chromium?artifact=gen_link&source=mcp");
      expect(withTheme.note).toContain("themeEditorUrl opens this theme in the theme editor");
      expect(withTheme.note.slice(withTheme.note.indexOf("themeEditorUrl"))).not.toContain("extension.dev");
      expect(withoutTheme).not.toHaveProperty("themeEditorUrl");
      expect(withoutTheme).not.toHaveProperty("note");
    });

    it("answers an unknown surface plainly before it builds or uploads anything", async () => {
      const local = linkLocal();
      const out = JSON.parse(await previewWebWith({ projectPath: "/work/widget", surface: "inspect", share: true }, local));

      expect(out).toMatchObject({ ok: false, status: "unknown-surface", error: { code: "E_BAD_REQUEST" } });
      expect(out.error.message).toContain('"inspect"');
      expect(out.error.message).toContain("side-panel");
      expect(local.build).not.toHaveBeenCalled();
      expect(local.uploadPreview).not.toHaveBeenCalled();
    });
  });

  it("reports previewLoadable when the middleware answers with the minted build", async () => {
    const dir = tmpDist(MANIFEST);
    global.fetch = jsonFetch({
      identifier: DEV_SERVER_ID,
      version: "1.2.3",
      manifest: { name: "Probe Ext" },
      files: [1, 2, 3],
    });

    try {
      const out = JSON.parse(
        await handler({
          projectPath: dir,
          build: false,
          distPath: dir,
          hostUrl: "http://localhost:3110",
        }),
      );
      expect(out.value.hostReachable).toBe(true);
      expect(out.value.previewLoadable).toBe(true);
      expect(out.value.probe.fileCount).toBe(3);
      expect(out.value.probe.matchesDist).toBe(true);
      expect(out.value.probe.identifier).toBe(DEV_SERVER_ID);
      expect(out.value.probe.loadedName).toBe("Probe Ext");
      expect(out.value.probe.loadedVersion).toBe("1.2.3");
      expect(out.value.probe.hostReported).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks an unexpected identifier as the host's own claim even when the build matches", async () => {
    const dir = tmpDist(MANIFEST);
    global.fetch = jsonFetch({
      identifier: "local-probe-ext",
      version: "1.2.3",
      manifest: { name: "Probe Ext" },
      files: [1, 2, 3],
    });

    try {
      const out = JSON.parse(
        await handler({
          projectPath: dir,
          build: false,
          distPath: dir,
          hostUrl: "http://localhost:3110",
        }),
      );
      expect(out.value.previewLoadable).toBe(true);
      expect(out.value.probe.matchesDist).toBe(true);
      expect(out.value.probe.identifier).toBeUndefined();
      expect(out.value.probe.hostReported.identifier).toBe("local-probe-ext");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to certify a coincidental JSON server as the minted preview", async () => {
    const dir = tmpDist(MANIFEST);
    global.fetch = jsonFetch({
      identifier: "api",
      version: "9.9.9",
      manifest: { name: "Some Fleet App" },
      files: [1],
    });

    try {
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, hostUrl: "http://localhost:3110" }),
      );
      expect(out.ok).toBe(true);
      expect(out.status).toBe("host-serving-different-artifact");
      expect(out.value.hostReachable).toBe(true);
      expect(out.value.previewLoadable).toBe(false);
      expect(out.value.probe.matchesDist).toBe(false);
      expect(out.value.probe.loadedName).toBeUndefined();
      expect(out.value.probe.identifier).toBeUndefined();
      expect(out.value.probe.hostReported.name).toBe("Some Fleet App");
      expect(out.value.probe.hostReported.version).toBe("9.9.9");
      expect(out.warnings.join(" ")).toMatch(/different artifact/);
      expect(out.warnings.join(" ")).toMatch(/own claims/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("clips the host's claims before they enter the envelope", async () => {
    const dir = tmpDist(MANIFEST);
    global.fetch = jsonFetch({
      identifier: "x".repeat(500),
      version: "9.9.9",
      manifest: { name: "y".repeat(500) },
      files: [],
    });

    try {
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, hostUrl: "http://localhost:3110" }),
      );
      expect(out.value.probe.hostReported.name.length).toBeLessThanOrEqual(120);
      expect(
        out.value.probe.hostReported.identifier.length,
      ).toBeLessThanOrEqual(120);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("treats a JSON answer that is not a preview payload as not loadable", async () => {
    const dir = tmpDist(MANIFEST);
    global.fetch = jsonFetch("just a string");

    try {
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, hostUrl: "http://localhost:3110" }),
      );
      expect(out.ok).toBe(true);
      expect(out.status).toBe("host-not-serving-preview");
      expect(out.value.hostReachable).toBe(true);
      expect(out.value.previewLoadable).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when the surface is unreachable, rather than reporting a link that cannot open", async () => {
    const dir = tmpDist(MANIFEST);
    const cwd = process.cwd();
    global.fetch = (async () => {
      throw new Error("fetch failed");
    }) as unknown as typeof fetch;

    try {
      process.chdir(os.tmpdir());
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, hostUrl: "http://localhost:3110" }),
      );
      expect(out.ok).toBe(false);
      expect(out.error.code).toBe("E_PREVIEW_HOST_UNREACHABLE");
      expect(out.value.hostReachable).toBe(false);
      expect(out.value.previewLoadable).toBe(false);
      expect(out.error.message).toMatch(/share:true/);
      expect(out.warnings.join(" ")).toMatch(/pass hostUrl/);
    } finally {
      process.chdir(cwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names the dev command only when a monorepo checkout is actually present", async () => {
    const dir = tmpDist(MANIFEST);
    const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "preview-checkout-"));
    const appDir = path.join(checkout, "apps", "web", "preview.extension.dev");
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, "package.json"),
      JSON.stringify({ name: "preview.extension.dev" }),
    );

    const nested = path.join(checkout, "packages", "probe");
    fs.mkdirSync(nested, { recursive: true });
    fs.cpSync(dir, path.join(nested, "out"), { recursive: true });
    global.fetch = (async () => {
      throw new Error("fetch failed");
    }) as unknown as typeof fetch;

    try {
      const out = JSON.parse(
        await handler({ projectPath: nested, build: false, distPath: path.join(nested, "out") }),
      );
      expect(out.ok).toBe(false);
      expect(new URL(out.value.deepLink).port).toBe("3110");
      expect(out.warnings.join(" ")).toMatch(/Start it/);
      expect(out.warnings.join(" ")).toContain(checkout);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(checkout, { recursive: true, force: true });
    }
  });

  it("refuses a hostUrl that is not a local preview server", async () => {
    const dir = tmpDist(MANIFEST);
    let reached = false;
    global.fetch = (async () => {
      reached = true;

      throw new Error("should never be called");
    }) as unknown as typeof fetch;

    try {
      const out = JSON.parse(
        await handler({
          projectPath: dir,
          build: false,
          distPath: dir,
          hostUrl: "https://evil.example",
        }),
      );
      expect(out.ok).toBe(false);
      expect(out.error.code).toBe("E_BAD_HOST_URL");
      expect(reached).toBe(false);
      expect(JSON.stringify(out)).not.toContain(JSON.stringify(dir).slice(1, -1));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("still accepts a local preview server on another port", async () => {
    const dir = tmpDist(MANIFEST);
    global.fetch = jsonFetch({
      identifier: "local-probe-ext",
      version: "1.2.3",
      manifest: { name: "Probe Ext" },
      files: [1, 2, 3],
    });

    try {
      const out = JSON.parse(
        await handler({
          projectPath: dir,
          build: false,
          distPath: dir,
          hostUrl: "http://127.0.0.1:4321",
        }),
      );
      expect(out.ok).toBe(true);
      expect(out.value.previewLoadable).toBe(true);
      expect(out.value.deepLink).toContain("http://127.0.0.1:4321");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("treats a non-JSON answer (deployed static host) as not loadable", async () => {
    const dir = tmpDist(MANIFEST);
    global.fetch = jsonFetch("<!doctype html>", "text/html");

    try {
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, hostUrl: "http://localhost:3110" }),
      );
      expect(out.value.hostReachable).toBe(true);
      expect(out.value.previewLoadable).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("errors when the dist manifest is not valid JSON", async () => {
    const dir = tmpDist();
    fs.writeFileSync(path.join(dir, "manifest.json"), "{ SECRET_TOKEN=hunter2");

    try {
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, probe: false, hostUrl: "http://localhost:3110" }),
      );
      expect(out.ok).toBe(false);
      expect(out.status).toBe("bad-dist-manifest");
      expect(out.error.code).toBe("E_BAD_MANIFEST");
      expect(out.value.stage).toBe("resolve-dist");
      expect(out.value.distDir).toBe(path.resolve(dir));
      expect(out.error.message).toBe(`manifest.json in ${path.resolve(dir)} could not be read: not valid JSON at line 1, column 3`);
      expect(JSON.stringify(out)).not.toMatch(/SECRET|hunter2/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not read a directory of the same name as a manifest", async () => {
    const dir = tmpDist();
    fs.mkdirSync(path.join(dir, "manifest.json"));

    try {
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, probe: false, hostUrl: "http://localhost:3110" }),
      );
      expect(out.ok).toBe(false);
      expect(out.status).toBe("bad-dist-manifest");
      expect(out.error.code).toBe("E_BAD_MANIFEST");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("errors when the dist has no manifest", async () => {
    const dir = tmpDist();

    try {
      const out = JSON.parse(
        await handler({ projectPath: dir, build: false, distPath: dir, probe: false, hostUrl: "http://localhost:3110" }),
      );
      expect(out.ok).toBe(false);
      expect(out.status).toBe("no-dist");
      expect(out.value.stage).toBe("resolve-dist");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("open:true without a live session reports opened.ok false and keeps the deep link", async () => {
    const dir = tmpDist(MANIFEST);

    try {
      const out = JSON.parse(
        await handler({
          projectPath: dir,
          build: false,
          distPath: dir,
          probe: false,
          hostUrl: "http://localhost:3110",
          open: true,
        }),
      );
      expect(out.value.deepLink).toBeTruthy();
      expect(out.value.opened).toBeDefined();
      expect(out.value.opened.ok).not.toBe(true);
      expect(out.warnings.join(" ")).toMatch(/live dev session/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("the remedy it prints is one the reader could actually run", () => {
    function unreachable() {
      global.fetch = (async () => {
        throw new Error("fetch failed");
      }) as unknown as typeof fetch;
    }

    function fakeCheckout(): string {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "preview-monorepo-"));
      const app = path.join(root, "apps", "web", "preview.extension.dev");
      fs.mkdirSync(app, { recursive: true });
      fs.writeFileSync(
        path.join(app, "package.json"),
        JSON.stringify({ name: "preview.extension.dev" }),
      );

      return root;
    }

    it("1182: with no preview server known, builds and answers a one-use loopback link whose key rides only the fragment", async () => {
      const dir = tmpDist(MANIFEST);
      const built = vi.spyOn(PREVIEW_WEB_LOCAL, "build").mockResolvedValue(JSON.stringify({ ok: true }));
      vi.spyOn(PREVIEW_WEB_LOCAL, "distDirOf").mockReturnValue(dir);
      vi.spyOn(process, "cwd").mockReturnValue(os.tmpdir());
      const logged: string[] = [];

      const capture = (...parts: unknown[]) => {
        logged.push(parts.map(String).join(" "));

        return true;
      };

      for (const name of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, name).mockImplementation(capture);
      vi.spyOn(process.stderr, "write").mockImplementation(capture as never);
      vi.spyOn(process.stdout, "write").mockImplementation(capture as never);
      const realFetch = global.fetch;
      let probed = false;
      global.fetch = (async (...a: Parameters<typeof fetch>) => {
        if (String(a[0]).startsWith("http://127.0.0.1:")) return realFetch(...a);

        probed = true;

        throw new Error("fetch failed");
      }) as typeof fetch;

      try {
        const text = await handler({ projectPath: dir, open: true });
        const out = JSON.parse(text);
        const link = new URL(out.value.localLink);
        const key = new URLSearchParams(link.hash.slice(1)).get("k") ?? "";
        const address = link.searchParams.get("url") ?? "";

        expect(built).toHaveBeenCalled();
        expect(probed).toBe(false);
        expect(out).toMatchObject({ ok: true, status: "previewed-local", value: { localServer: { opensOnce: true, files: 1 } } });
        expect(`${link.origin}${link.pathname}`).toBe("https://preview.extension.dev/chromium");
        expect(link.searchParams.get("engine")).toBe("chromium");
        expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
        expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(link.search).not.toContain(key);
        expect(text.split(key).length).toBe(2);
        expect(out.value.opened).toBeUndefined();
        expect(out.warnings.join(" ")).toMatch(/opens once/);

        const headers = { origin: "https://preview.extension.dev" };
        const listing = (await (await fetch(`${address}v1/build`, { headers: { ...headers, "x-extension-dev-local-key": key } })).json()) as { token: string };
        const manifest = await fetch(`${address}v1/files/manifest.json`, { headers: { ...headers, "x-extension-dev-local-token": listing.token } });

        expect(manifest.status).toBe(200);
        expect(JSON.parse(await manifest.text())).toMatchObject({ name: "Probe Ext" });
        expect(text).not.toContain(listing.token);
        expect(logged.join("\n")).not.toContain(key);
        expect(logged.join("\n")).not.toContain(listing.token);

        const surface = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, surface: "popup" }));
        const surfaceLink = new URL(surface.value.localLink);

        expect(surfaceLink.pathname).toBe("/chromium/surface");
        expect(surfaceLink.searchParams.get("surface")).toBe("popup");

        const firefoxSurface = new URL(JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, browser: "firefox", surface: "popup" })).value.localLink);
        const firefoxWhole = new URL(JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, browser: "firefox" })).value.localLink);

        expect([firefoxSurface.pathname, firefoxSurface.searchParams.get("engine"), firefoxSurface.searchParams.get("surface")]).toEqual(["/chromium/surface", "firefox", "popup"]);
        expect([firefoxWhole.pathname, firefoxWhole.searchParams.get("engine")]).toEqual(["/firefox", "firefox"]);
        await expect(fetch(`${address}v1/build`, { headers })).rejects.toThrow();
        expect((await fetch(`${firefoxWhole.searchParams.get("url")}v1/build`)).status).toBe(403);

        urlsShape.chromiumPage = true;
        const pages = [];

        for (const extra of [{}, { surface: "popup" }, { browser: "firefox" }]) {
          const relinked = new URL(JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, ...extra })).value.localLink);

          pages.push(relinked.pathname);
          expect(relinked.searchParams.get("url")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
        }

        expect(pages).toEqual(["/chromium", "/chromium/surface", "/firefox"]);
      } finally {
        urlsShape.chromiumPage = false;
        global.fetch = realFetch;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("1182: answers one plain refusal when the loopback port will not bind, and the old no-host answer when the build is over the caps or the call is hosted", async () => {
      const dir = tmpDist(MANIFEST);
      vi.spyOn(process, "cwd").mockReturnValue(os.tmpdir());

      try {
        const listen = vi.spyOn(http.Server.prototype, "listen").mockImplementation(function failing(this: http.Server) {
          process.nextTick(() => this.emit("error", Object.assign(new Error("listen EADDRNOTAVAIL"), { code: "EADDRNOTAVAIL" })));

          return this;
        });
        const bind = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir }));

        expect(bind).toMatchObject({ ok: false, status: "local-server-failed", error: { code: "E_LOCAL_SERVER" } });
        expect(bind.error.message).toContain("EADDRNOTAVAIL");
        expect(bind.value.localLink).toBeUndefined();
        listen.mockRestore();

        fs.writeFileSync(path.join(dir, "big.bin"), Buffer.alloc(25 * 1024 * 1024 + 1));
        const capped = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir }));

        expect(capped).toMatchObject({ ok: false, status: "no-preview-host", error: { code: "E_NO_PREVIEW_HOST" }, value: { localLink: { started: false } } });
        expect(capped.value.localLink.reason).toMatch(/25 MB/);
        fs.rmSync(path.join(dir, "big.bin"));

        const built = vi.spyOn(PREVIEW_WEB_LOCAL, "build");
        const hosted = JSON.parse(await withRequestCredential(
          { token: "claims.sig", api: "http://localhost:3100", projects: [], expiresAt: null },
          () => handler({ projectPath: dir }),
        ));

        expect(hosted).toMatchObject({ ok: false, status: "no-preview-host", value: { stage: "resolve-host" } });
        expect(built).not.toHaveBeenCalled();
        expect(JSON.parse(hosted.value.share.shareCall.slice(hosted.value.share.shareCall.indexOf("{")))).toEqual({ projectPath: dir, share: true });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("sends an npm install to share:true and never to a pnpm filter", async () => {
      const dir = tmpDist(MANIFEST);
      vi.spyOn(process, "cwd").mockReturnValue(dir);
      unreachable();

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, hostUrl: "http://localhost:3110" }),
        );
        const everything = [
          out.error.message,
          out.hint,
          ...(out.warnings ?? []),
        ].join(" ");
        expect(everything).not.toContain("pnpm");
        expect(out.error.message).toContain("share:true");
        expect(out.hint).toContain("share:true");
        expect(out.warnings.join(" ")).toContain("share:true");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("names the dev command only from a checkout that carries the app", async () => {
      const root = fakeCheckout();
      const dir = path.join(root, "widget", "dist", "chrome");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(MANIFEST));
      vi.spyOn(process, "cwd").mockReturnValue(os.tmpdir());
      unreachable();

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir }),
        );
        expect(out.error.message).toContain(
          "pnpm --filter preview.extension.dev dev",
        );

        expect(out.error.message).toContain(root);
        expect(out.error.message).toContain("share:true");
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it("puts the lane that works for everyone first in the description", () => {
      expect(schema.description).not.toContain("pnpm");
      const share = schema.description.indexOf("share:true");
      const local = schema.description.indexOf("localLink");
      expect(share).toBeGreaterThan(-1);
      expect(share).toBeLessThan(local);
      expect((schema.inputSchema.properties as any).hostUrl.description).toMatch(/developing extension\.dev itself/);
      expect(
        (schema.inputSchema.properties as any).share.description,
      ).toMatch(/zip|hands over/i);
    });
  });

  describe("the defaulted-false share flag explains what it spends, in the result", () => {
    it("carries the live share sentence and the exact share call with zero network", async () => {
      const dir = tmpDist(MANIFEST);
      let reached = false;
      global.fetch = (async () => {
        reached = true;

        throw new Error("network is forbidden here");
      }) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, hostUrl: "http://localhost:3110" }),
        );
        expect(out.ok).toBe(true);
        expect(reached).toBe(false);
        const share = out.value.share;
        expect(share.requested).toBe(false);
        expect(share.localLinkNeeds).toContain("preview.extension.dev dev server");
        expect(share.localLinkNeeds).toContain("this machine");
        expect(share.shareSpends).toContain("uploads this build to extension.dev");
        expect(share.shareSpends).toContain("holds one of the owner's live shares");
        expect(share.shareSpends).not.toMatch(/metered|allowance/);
        expect(share.shareCall.startsWith("extension_preview_web ")).toBe(true);
        const call = JSON.parse(
          share.shareCall.slice(share.shareCall.indexOf("{")),
        );
        expect(call).toEqual({
          projectPath: dir,
          build: false,
          distPath: dir,
          share: true,
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("keeps the tool description in sync with the sentence the result carries", () => {
      const shareDescription = (schema.inputSchema.properties as any).share
        .description as string;
      expect(shareDescription).toContain("holds one of the owner's live shares");
      expect(shareDescription).not.toMatch(/metered|allowance/);
    });
  });

  describe("share:true (uploads the local dist)", () => {
    let prevXdg: string | undefined;
    let prevToken: string | undefined;
    let prevApi: string | undefined;
    let prevPreview: string | undefined;
    let cfg: string;

    beforeEach(() => {
      prevXdg = process.env.XDG_CONFIG_HOME;
      prevToken = process.env.EXTENSION_DEV_TOKEN;
      prevApi = process.env.EXTENSION_DEV_API_URL;
      prevPreview = process.env.EXTENSION_DEV_PREVIEW_URL;
      cfg = fs.mkdtempSync(path.join(os.tmpdir(), "preview-web-cfg-"));
      process.env.XDG_CONFIG_HOME = cfg;
      delete process.env.EXTENSION_DEV_TOKEN;
      delete process.env.EXTENSION_DEV_API_URL;
      delete process.env.EXTENSION_DEV_PREVIEW_URL;
    });

    afterEach(() => {
      const restore = (k: string, v: string | undefined) => {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      };

      restore("XDG_CONFIG_HOME", prevXdg);
      restore("EXTENSION_DEV_TOKEN", prevToken);
      restore("EXTENSION_DEV_API_URL", prevApi);
      restore("EXTENSION_DEV_PREVIEW_URL", prevPreview);
      fs.rmSync(cfg, { recursive: true, force: true });
    });

    it("1727: starts a share sign-in when not authenticated, and uploads nothing", async () => {
      const dir = tmpDist(MANIFEST);
      const urls: string[] = [];
      global.fetch = (async (input: string) => {
        urls.push(String(input));

        return String(input).endsWith("/api/cli/device/code")
          ? new Response(JSON.stringify({ device_code: "dev_1", user_code: "WXYZ-1234", verification_uri: "https://www.extension.dev/device", verification_uri_complete: "https://www.extension.dev/device?code=WXYZ-1234", expires_in: 900, interval: 1 }), { status: 200 })
          : new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 });
      }) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true, hostUrl: "http://localhost:3110" }),
        );
        expect(out.ok).toBe(true);
        expect(out.status).toBe("authorization-pending");
        expect(out.value).toMatchObject({ signIn: "share", deviceCode: "dev_1", userCode: "WXYZ-1234" });
        expect(out.hint).toContain("deviceCode: 'dev_1'");
        expect(urls.some((url) => url.endsWith("/api/artifacts"))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    const htmlPage = () => new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });

    function shareFleet(zipHops: Record<string, Response | (() => Response)>, page: () => Response = htmlPage) {
      const uploaded = {
        artifactId: "gen_cors",
        previewUrl: "https://preview.extension.dev/?preview=gen_cors",
        zipUrl: "https://www.extension.dev/api/artifacts/gen_cors/source.zip",
        revokeUrl: "https://www.extension.dev/api/artifacts/gen_cors",
        expiresAt: "2026-08-23T00:00:00.000Z",
      };
      global.fetch = (async (input: any, init: any) => {
        const url = String(input);

        if (init?.method === "POST") {
          return new Response(JSON.stringify(uploaded), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        }

        if (url.includes("/__preview/fetch")) {
          return new Response("not here", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }

        if (url.startsWith("https://preview.extension.dev/")) return page();

        const hop = zipHops[url];
        if (!hop) throw new Error(`unrouted ${url}`);

        return typeof hop === "function" ? hop() : hop;
      }) as unknown as typeof fetch;

      return uploaded;
    }

    it("keeps every credential file in the build on the machine and names each in the answer", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      const planted: Record<string, string> = {
        ".npmrc": "registry=https://registry.npmjs.org/\n",
        ".netrc": "machine github.com login x password y",
        ".pypirc": "[pypi]\npassword = pypi-x",
        ".env.production": "API_KEY=x",
        "id_rsa": "-----BEGIN OPENSSH PRIVATE KEY-----",
        "keys/id_deploy": "-----BEGIN OPENSSH PRIVATE KEY-----",
        "keys/upload.jks": "binary",
        "keys/AuthKey_X.p8": "-----BEGIN PRIVATE KEY-----",
        "keys/embedded.mobileprovision": "binary",
        "credentials.json": "{}",
        "service-account-prod.json": "{}",
        "config/app.json": '{ "private_key": "-----BEGIN PRIVATE KEY-----\\nMIIE" }',
        ".aws/credentials": "[default]",
        ".ssh/config": "Host x",
      };
      const kept = [".env.example", "id_rsa.pub", "popup.html", "src/key.js"];

      for (const name of [...Object.keys(planted), ...kept]) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), planted[name] ?? "ok");
      }

      let posted: string[] = [];
      global.fetch = (async (_input: any, init: any) => {
        if (init?.method === "POST") {
          posted = JSON.parse(String(init.body)).generation.files.map((file: { path: string }) => file.path);

          return new Response(JSON.stringify({ artifactId: "gen_keys", previewUrl: "https://preview.extension.dev/?preview=gen_keys" }), { status: 201, headers: { "content-type": "application/json" } });
        }

        throw new Error("unrouted");
      }) as unknown as typeof fetch;

      try {
        const out = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }));

        expect(out.value.share.ok).toBe(true);
        expect(posted.sort()).toEqual([...kept, "manifest.json"].sort());
        expect(out.value.share.leftOut.secrets).toEqual([
          ".aws/", ".env.production", ".netrc", ".npmrc", ".pypirc", ".ssh/", "config/app.json", "credentials.json",
          "id_rsa", "keys/AuthKey_X.p8", "keys/embedded.mobileprovision", "keys/id_deploy", "keys/upload.jks", "service-account-prod.json",
        ]);

        expect(out.value.share.note).toContain("14 credential files stayed on this machine");
        expect(JSON.stringify(out)).not.toContain("BEGIN");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("refuses to certify a share whose zip a browser cannot read", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      const signed = "https://acct.r2.cloudflarestorage.com/b/gen_cors.zip?s=1";
      const uploaded = shareFleet({
        "https://www.extension.dev/api/artifacts/gen_cors/source.zip": () =>
          new Response(null, {
            status: 302,
            headers: {
              location: signed,
              "access-control-allow-origin": "*",
            },
          }),
        [signed]: () =>
          new Response(null, {
            status: 200,
            headers: { "content-type": "application/zip" },
          }),
      });

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, share: true }),
        );
        expect(out.value.share.ok).toBe(true);
        expect(out.value.share.previewUrl).toBe(`${uploaded.previewUrl}&engine=chromium&surface=popup`);
        expect(out.value.share.browserLoadable).toBe(false);
        expect(out.value.share.browserCheck.finalUrl).toBe(signed);
        expect(out.value.share.browserCheck.finalStatus).toBe(200);
        expect(out.value.share.browserCheck.allowOrigin).toBeNull();
        expect(out.value.previewLoadable).not.toBe(true);
        expect(out.warnings.join(" ")).toMatch(/will not render for anyone/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("does not say the share link works when its own probe said it will not render", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      const signed = "https://acct.r2.cloudflarestorage.com/b/gen_cors.zip?s=1";
      shareFleet({
        "https://www.extension.dev/api/artifacts/gen_cors/source.zip": () =>
          new Response(null, {
            status: 302,
            headers: { location: signed, "access-control-allow-origin": "*" },
          }),
        [signed]: () =>
          new Response(null, { status: 200, headers: { "content-type": "application/zip" } }),
      });

      const fleet = global.fetch;
      global.fetch = (async (input: any, init: any) => {
        if (String(input).includes("/__preview/fetch")) throw new Error("ECONNREFUSED");

        return fleet(input, init);
      }) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, share: true }),
        );
        expect(out.value.share.ok).toBe(true);
        expect(out.value.share.browserLoadable).toBe(false);
        expect(out.status).toBe("shared-unverified");
        expect(out.warnings.join(" ")).not.toContain("The share link works");
        expect(out.warnings.join(" ")).toMatch(/will not render for anyone/);
        expect(out.hint).not.toContain("is live");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("warns loudly when share:true was asked for and the upload produced no share", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async (_input: any, init: any) => {
        if (init?.method === "POST") {
          return new Response(JSON.stringify({ message: "Payload too large" }), { status: 413 });
        }

        throw new Error("unrouted");
      }) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, share: true, probe: false }),
        );
        expect(out.value.share.ok).toBe(false);
        expect(out.warnings.join(" ")).toContain("did NOT produce a share (PreviewTooLargeError; value.share.reason says why)");
        expect(out.value.share.errorName).toBe("PreviewTooLargeError");
        expect(out.value.share.reason).toMatch(/refused the share upload of .* as too large \(413\)\. The request measured [\d.]+ (B|KB), under the 4\.3 MB limit on one request \(Vercel request body limit\)/);
        expect(out.value.share.reason).not.toContain("Payload too large");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("1763: measures a build over the request body limit and refuses it with its size, the limit and its largest files, sending nothing", async () => {
      const dir = tmpDist(MANIFEST);
      fs.writeFileSync(path.join(dir, "content.js"), "x".repeat(3_000_000));
      fs.writeFileSync(path.join(dir, "font.woff2"), Buffer.alloc(1_200_000, 7));
      for (const [name, bytes] of [["a.js", 40_000], ["b.js", 30_000], ["c.js", 20_000], ["d.js", 10_000]] as const) fs.writeFileSync(path.join(dir, name), "y".repeat(bytes));
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      let posts = 0;
      global.fetch = (async (_input: any, init: any) => {
        if (init?.method === "POST") posts += 1;

        throw new Error("unrouted");
      }) as unknown as typeof fetch;

      try {
        const out = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, share: true, probe: false }));
        const reason = out.value.share.reason as string;

        expect(posts).toBe(0);
        expect(out.value.share.errorName).toBe("PreviewTooLargeError");
        expect(reason).toMatch(/is too large to share: the upload measures 4\.[5-9] MB, over the 4\.3 MB limit on one request \(Vercel request body limit\), so nothing was sent\./);
        expect(reason).toContain("Largest files: content.js 2.9 MB, font.woff2 1.1 MB (sent base64, 1.5 MB), a.js 39.1 KB, b.js 29.3 KB, c.js 19.5 KB.");
        expect(reason).not.toContain("d.js");
        expect(reason).toContain('extension_shares_manage action:"create" sends a platform build through the same request');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("certifies a share when the final hop allows the preview origin", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      shareFleet({
        "https://www.extension.dev/api/artifacts/gen_cors/source.zip": () =>
          new Response(null, {
            status: 200,
            headers: {
              "content-type": "application/zip",
              "access-control-allow-origin": "*",
            },
          }),
      });

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, share: true }),
        );
        expect(out.value.share.browserLoadable).toBe(true);
        expect(out.value.share.checked.join(" ")).toContain("0 redirect(s)");
        expect(out.value.share).not.toHaveProperty("browserCheck");
        expect(out.warnings.join(" ")).not.toMatch(/will not render/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("1544: opens the share page the way a visitor does and never calls a link whose page fails checked", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      shareFleet(
        {
          "https://www.extension.dev/api/artifacts/gen_cors/source.zip": () =>
            new Response(null, { status: 200, headers: { "content-type": "application/zip", "access-control-allow-origin": "*" } }),
        },
        () => new Response("gone", { status: 404, headers: { "content-type": "text/plain" } }),
      );

      try {
        const out = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, share: true }));
        expect(out.value.share.browserCheck.ok).toBe(true);
        expect(out.value.share.pageCheck).toMatchObject({ ok: false, status: 404, checkedUrl: out.value.share.previewUrl });
        expect(out.value.share.browserLoadable).toBe(false);
        expect(out.status).toBe("shared-unverified");
        expect(out.warnings.join(" ")).toContain("The share page answered 404");
        expect(out.warnings.join(" ")).not.toMatch(/works/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("uploads the local dist and returns the platform's preview link", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      let uploaded: any = null;
      global.fetch = (async (url: string, init: any) => {
        expect(String(url)).toContain("/api/artifacts");
        expect(init.headers.authorization).toBe("Bearer tok_test");
        uploaded = JSON.parse(init.body);

        return {
          ok: true,
          status: 201,
          text: async () =>
            JSON.stringify({
              artifactId: "gen_abc123",
              previewUrl: "https://preview.extension.dev/?preview=gen_abc123",
              zipUrl: "https://www.extension.dev/api/artifacts/gen_abc123/source.zip",
              revokeUrl: "https://www.extension.dev/api/artifacts/gen_abc123",
              expiresAt: "2026-08-23T00:00:00.000Z",
            }),
        };
      }) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        expect(out.value.share.ok).toBe(true);
        expect(out.value.share.previewUrl).toBe(
          "https://preview.extension.dev/?preview=gen_abc123&engine=chromium&surface=popup",
        );

        expect(out.value.share).not.toHaveProperty("serves");
        expect(out.value.share).not.toHaveProperty("localBuildUploaded");
        expect(out.value.share.revokeUrl).toBeTruthy();
        expect(out.value.share.expiresAt).toBeTruthy();

        expect(uploaded.kind).toBe("dist");
        const paths = uploaded.generation.files.map((f: any) => f.path);
        expect(paths).toContain("manifest.json");
        const manifestEntry = uploaded.generation.files.find(
          (f: any) => f.path === "manifest.json",
        );
        expect(manifestEntry.encoding).toBe("utf8");
        expect(JSON.parse(manifestEntry.content).name).toBe(MANIFEST.name);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("1544: answers a share with no local preview server without the local lane's fields, and says what was and was not checked", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async (url: string, init: any) => {
        if (init?.method === "POST") {
          return {
            ok: true,
            status: 201,
            text: async () =>
              JSON.stringify(shareAnswer({ artifactId: "gen_abc123", api: "https://www.extension.dev", previewOrigin: "https://preview.extension.dev", expiresAt: "2026-08-23T00:00:00.000Z" }, { maxExpiresInDays: undefined })),
          };
        }

        if (String(url).startsWith("https://preview.extension.dev/")) {
          return new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } });
        }

        if (String(url).includes("/source.zip")) {
          return {
            ok: true,
            status: 200,
            headers: {
              get: (k: string) =>
                k.toLowerCase() === "access-control-allow-origin" ? "*" : null,
            },
          };
        }

        throw new Error("fetch failed");
      }) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, share: true, probe: true }),
        );
        expect(out.ok).toBe(true);
        expect(out.status).toBe("shared");
        expect(out.value.share.ok).toBe(true);
        expect(out.value.share.previewUrl).toBe(
          "https://preview.extension.dev/?preview=gen_abc123&engine=chromium&surface=popup",
        );

        expect(out.value).not.toHaveProperty("hostReachable");
        expect(out.value).not.toHaveProperty("previewLoadable");
        expect(out.value).not.toHaveProperty("probe");
        expect(out.value.share).not.toHaveProperty("pageCheck");
        expect(out.value.share.checked.join(" ")).toMatch(/share page: .*200.*build zip: /);
        expect(out.value.share.notChecked.join(" ")).toContain("No real browser opened share.previewUrl");
        expect(out.value.share.notChecked.join(" ")).toMatch(/bot check.*automated browsers.*401 from \/api\/browser-sessions.*does not mean the share is broken.*person/);
        expect(out.warnings.join(" ")).not.toMatch(/works/);
        expect(out.warnings).toEqual([]);
        expect(Object.keys(out.value)[0]).toBe("previewUrl");
        expect(out.value.previewUrl).toBe(out.value.share.previewUrl);
        expect(out.value.expiresAt).toBe("2026-08-23T00:00:00.000Z");
        expect(out.hint.startsWith(`${out.value.previewUrl}: anyone with this link opens the build`)).toBe(true);
        expect(out.hint).toMatch(/It (expires in \d+ (hours|days)|has already expired)\./);
        expect(out.hint).not.toContain("(UTC)");
        expect(out.value.share.liveShares).toEqual({ used: 3, limit: 50 });
        expect(out.hint).toContain("It holds one of the owner's live shares; extension_shares_manage revokes it early to free it");
        expect(JSON.stringify(out)).not.toMatch(/metered|build allowance/);

        for (const gone of ["requested", "serves", "localBuildUploaded", "sharedAtFrom", "allowance", "leftOut", "browserCheck", "pageCheck", "note"]) {
          expect(out.value.share).not.toHaveProperty(gone);
        }

        expect(out.value.share.record).not.toHaveProperty("note");
        expect(JSON.stringify(out).length).toBeLessThan(2600);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("returns and records a www revoke handle when the platform mints the apex host", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async () => ({
        ok: true,
        status: 201,
        text: async () =>
          JSON.stringify({
            artifactId: "gen_apex1",
            previewUrl: "https://preview.extension.dev/?preview=gen_apex1",
            zipUrl: "https://extension.dev/api/artifacts/gen_apex1/source.zip",
            revokeUrl: "https://extension.dev/api/artifacts/gen_apex1",
            expiresAt: "2026-08-23T00:00:00.000Z",
          }),
      })) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        expect(out.value.share.revokeUrl).toBe(
          "https://www.extension.dev/api/artifacts/gen_apex1",
        );

        const recordPath = path.join(dir, ".extension.dev", "shared-previews.json");
        const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
        expect(record.shares[0].revokeUrl).toBe(
          "https://www.extension.dev/api/artifacts/gen_apex1",
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("writes the revoke handle to the project's share record and appends on the next share", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      let served = 0;
      global.fetch = (async () => {
        served += 1;

        return {
          ok: true,
          status: 201,
          text: async () =>
            JSON.stringify({
              artifactId: `gen_share${served}`,
              previewUrl: `https://preview.extension.dev/?preview=gen_share${served}`,
              zipUrl: `https://www.extension.dev/api/artifacts/gen_share${served}/source.zip`,
              revokeUrl: `https://www.extension.dev/api/artifacts/gen_share${served}`,
              expiresAt: "2026-08-23T00:00:00.000Z",
            }),
        };
      }) as unknown as typeof fetch;

      try {
        const first = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        const recordPath = path.join(dir, ".extension.dev", "shared-previews.json");
        expect(first.value.share.record.recorded).toBe(true);
        expect(first.value.share.record.path).toBe(".extension.dev/shared-previews.json");
        expect(first.value).not.toHaveProperty("distDir");
        expect(first.value.share.record.entries).toBe(1);
        expect(first.value.share).not.toHaveProperty("note");

        const afterFirst = JSON.parse(fs.readFileSync(recordPath, "utf8"));
        expect(afterFirst.version).toBe(1);
        expect(afterFirst.shares).toHaveLength(1);
        expect(afterFirst.shares[0]).toMatchObject({
          artifactId: "gen_share1",
          previewUrl: "https://preview.extension.dev/?preview=gen_share1&engine=chromium&surface=popup",
          revokeUrl: "https://www.extension.dev/api/artifacts/gen_share1",
          expiresAt: "2026-08-23T00:00:00.000Z",
          name: MANIFEST.name,
          browser: "chrome",
        });

        expect(typeof afterFirst.shares[0].sharedAt).toBe("string");

        const second = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        expect(second.value.share.record.entries).toBe(2);
        const afterSecond = JSON.parse(fs.readFileSync(recordPath, "utf8"));
        expect(afterSecond.shares.map((s: any) => s.artifactId)).toEqual([
          "gen_share1",
          "gen_share2",
        ]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("1729: answers an unchanged build's second share with its first sharedAt and keeps one record row", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async () => ({
        ok: true,
        status: 201,
        text: async () =>
          JSON.stringify({
            artifactId: "gen_same",
            previewUrl: "https://preview.extension.dev/?preview=gen_same",
            zipUrl: "https://www.extension.dev/api/artifacts/gen_same/source.zip",
            revokeUrl: "https://www.extension.dev/api/artifacts/gen_same",
            expiresAt: "2027-08-23T00:00:00.000Z",
          }),
      })) as unknown as typeof fetch;

      try {
        const call = () => handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true });
        const first = JSON.parse(await call());
        await new Promise((resolve) => setTimeout(resolve, 5));
        const second = JSON.parse(await call());
        const recordPath = path.join(dir, ".extension.dev", "shared-previews.json");

        expect(first.value.share.reused).toBeUndefined();
        expect(second.value.share.reused).toBe(true);
        expect(second.value.share.sharedAt).toBe(first.value.share.sharedAt);
        expect(second.value.share.record.entries).toBe(1);
        expect(JSON.parse(fs.readFileSync(recordPath, "utf8")).shares).toHaveLength(1);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("1736: appends one named .gitignore line only when the share creates its record, and writes the brand lowercase", async () => {
      const dir = tmpDist(MANIFEST);
      fs.mkdirSync(path.join(dir, ".git"));
      fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/");
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async () => ({
        ok: true,
        status: 201,
        text: async () =>
          JSON.stringify({
            artifactId: "gen_ignored",
            previewUrl: "https://preview.extension.dev/?preview=gen_ignored",
            revokeUrl: "https://www.extension.dev/api/artifacts/gen_ignored",
          }),
      })) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        expect(out.value.share.record.gitignored).toBe("added");
        expect(out.value.share.record.gitignoreAdded).toBe(".extension.dev/");
        expect(out.value.share.note).toContain('the line ".extension.dev/" was appended to the project\'s .gitignore');
        expect(out.value.share.record.warning).toBeUndefined();
        expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("node_modules/\n.extension.dev/\n");

        const again = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        expect(again.value.share.record).not.toHaveProperty("gitignored");
        expect(again.value.share).not.toHaveProperty("note");
        const entries = fs
          .readFileSync(path.join(dir, ".gitignore"), "utf8")
          .split("\n")
          .filter((line) => line.trim() === ".extension.dev/");
        expect(entries).toHaveLength(1);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("keeps an unreadable record instead of overwriting it", async () => {
      const dir = tmpDist(MANIFEST);
      const stateDir = path.join(dir, ".extension.dev");
      fs.mkdirSync(stateDir);
      fs.writeFileSync(path.join(stateDir, "shared-previews.json"), "not json");
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async () => ({
        ok: true,
        status: 201,
        text: async () =>
          JSON.stringify({
            artifactId: "gen_keep",
            previewUrl: "https://preview.extension.dev/?preview=gen_keep",
            revokeUrl: "https://www.extension.dev/api/artifacts/gen_keep",
          }),
      })) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        expect(out.value.share.record.recorded).toBe(true);
        expect(String(out.value.share.record.preserved)).toMatch(/unreadable\.json$/);
        expect(fs.readFileSync(out.value.share.record.preserved, "utf8")).toBe("not json");
        out.value.share.record.path = path.join(dir, out.value.share.record.path);
        const written = JSON.parse(
          fs.readFileSync(out.value.share.record.path, "utf8"),
        );
        expect(written.shares).toHaveLength(1);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("still returns the share when the record cannot be written", async () => {
      const dir = tmpDist(MANIFEST);
      fs.writeFileSync(path.join(dir, ".extension.dev"), "in the way");
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async () => ({
        ok: true,
        status: 201,
        text: async () =>
          JSON.stringify({
            artifactId: "gen_nowrite",
            previewUrl: "https://preview.extension.dev/?preview=gen_nowrite",
            revokeUrl: "https://www.extension.dev/api/artifacts/gen_nowrite",
          }),
      })) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        expect(out.value.share.ok).toBe(true);
        expect(out.value.share.previewUrl).toBeTruthy();
        expect(out.value.share.record.recorded).toBe(false);
        expect(String(out.value.share.note)).toMatch(
          /Keep the revokeUrl in this response/,
        );

        expect(String(out.value.share.note)).toMatch(/extension_shares/);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("writes no record when the upload fails", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async () => ({
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ message: "Server error." }),
      })) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }),
        );
        expect(out.value.share.ok).toBe(false);
        expect(out.value.share.record).toBeUndefined();
        expect(fs.existsSync(path.join(dir, ".extension.dev"))).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("1216: finds the preview dev checkout from the project folder only, never from the server's working directory", () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "extdev-checkout-"));
      const app = path.join(root, "checkout", "apps", "web", "preview.extension.dev");
      const project = path.join(root, "elsewhere", "widget");

      fs.mkdirSync(app, { recursive: true });
      fs.mkdirSync(project, { recursive: true });
      fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "preview.extension.dev" }));
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(path.join(root, "checkout"));

      try {
        expect(PREVIEW_WEB_LOCAL.devCheckout(project, "preview.extension.dev")).toBeNull();
        expect(PREVIEW_WEB_LOCAL.devCheckout(path.join(root, "checkout", "packages", "widget"), "preview.extension.dev")).toBe(path.join(root, "checkout"));
      } finally {
        cwd.mockRestore();
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it("keeps the local preview working when the upload fails", async () => {
      const dir = tmpDist(MANIFEST);
      process.env.EXTENSION_DEV_TOKEN = "tok_test";
      global.fetch = (async () => ({
        ok: false,
        status: 413,
        text: async () => JSON.stringify({ message: "Payload is too large." }),
      })) as unknown as typeof fetch;

      try {
        const out = JSON.parse(
          await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true, hostUrl: "http://localhost:3110" }),
        );
        expect(out.ok).toBe(true);
        expect(out.value.deepLink).toBeTruthy();
        expect(out.value.share.ok).toBe(false);
        expect(out.value.share.supported).toBe(true);
        expect(String(out.value.share.reason)).toMatch(/too large/i);

        const hostless = JSON.parse(await handler({ projectPath: dir, build: false, distPath: dir, probe: false, share: true }));

        expect(hostless).toMatchObject({ ok: false, status: "no-preview-host", error: { code: "E_NO_PREVIEW_HOST" }, value: { share: { ok: false } } });
        expect(hostless.value.deepLink).toBeUndefined();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
