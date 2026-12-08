// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { isGeckoFamily, WEBKIT_FAMILY } from "../lib/browser-family";
import { envelope } from "../lib/envelope";
import {
  detectSafariAutomation,
  readSafariVersion,
  safariAutomationHint,
  type SafariAutomation,
} from "../lib/safari-automation";

const execFileAsync = promisify(execFile);

export interface DetectedBrowser {
  browser: string;
  binaryPath: string | null;
  source: "managed" | "system" | "not_found";
  engine: "chromium" | "gecko" | "webkit";
  version: string | null;
  versionProbe?: "ok" | "failed";
  cdpSupport: boolean;
  rdpSupport: boolean;
  automation?: SafariAutomation;
  systemBinaryPath?: string;
  devLaunches?: string;
}

const ALL_BROWSERS = [
  "chrome",
  "chromium",
  "edge",
  "brave",
  "opera",
  "vivaldi",
  "yandex",
  "firefox",
  "waterfox",
  "librewolf",
  "zen",
  "floorp",
  "safari",
] as const;

const MANAGED_INSTALLABLE = new Set(["chrome", "chromium", "edge", "firefox"]);

const SYSTEM_PATHS: Record<string, Record<string, string[]>> = {
  darwin: {
    chrome: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      `${process.env.HOME}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
    ],
    chromium: [
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      `${process.env.HOME}/Applications/Chromium.app/Contents/MacOS/Chromium`,
    ],
    edge: [
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      `${process.env.HOME}/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`,
    ],
    firefox: [
      "/Applications/Firefox.app/Contents/MacOS/firefox",
      `${process.env.HOME}/Applications/Firefox.app/Contents/MacOS/firefox`,
    ],
    brave: [
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      `${process.env.HOME}/Applications/Brave Browser.app/Contents/MacOS/Brave Browser`,
    ],
    opera: [
      "/Applications/Opera.app/Contents/MacOS/Opera",
      `${process.env.HOME}/Applications/Opera.app/Contents/MacOS/Opera`,
    ],
    vivaldi: [
      "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
      `${process.env.HOME}/Applications/Vivaldi.app/Contents/MacOS/Vivaldi`,
    ],
    yandex: [
      "/Applications/Yandex.app/Contents/MacOS/Yandex",
      `${process.env.HOME}/Applications/Yandex.app/Contents/MacOS/Yandex`,
    ],
    waterfox: [
      "/Applications/Waterfox.app/Contents/MacOS/waterfox",
      `${process.env.HOME}/Applications/Waterfox.app/Contents/MacOS/waterfox`,
    ],
    librewolf: [
      "/Applications/LibreWolf.app/Contents/MacOS/librewolf",
      `${process.env.HOME}/Applications/LibreWolf.app/Contents/MacOS/librewolf`,
    ],
    zen: [
      "/Applications/Zen.app/Contents/MacOS/zen",
      `${process.env.HOME}/Applications/Zen.app/Contents/MacOS/zen`,
    ],
    floorp: [
      "/Applications/Floorp.app/Contents/MacOS/floorp",
      `${process.env.HOME}/Applications/Floorp.app/Contents/MacOS/floorp`,
    ],
    safari: ["/Applications/Safari.app/Contents/MacOS/Safari"],
  },
  linux: {
    chrome: [
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/local/bin/google-chrome",
    ],
    chromium: [
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
    ],
    edge: [
      "/usr/bin/microsoft-edge",
      "/usr/bin/microsoft-edge-stable",
      "/opt/microsoft/msedge/msedge",
    ],
    firefox: [
      "/usr/bin/firefox",
      "/snap/bin/firefox",
      "/usr/lib/firefox/firefox",
    ],
    brave: ["/usr/bin/brave-browser", "/usr/bin/brave", "/snap/bin/brave"],
    opera: ["/usr/bin/opera", "/snap/bin/opera"],
    vivaldi: ["/usr/bin/vivaldi", "/usr/bin/vivaldi-stable"],
    yandex: ["/usr/bin/yandex-browser", "/usr/bin/yandex-browser-stable"],
    waterfox: ["/usr/bin/waterfox", "/opt/waterfox/waterfox"],
    librewolf: ["/usr/bin/librewolf", "/opt/librewolf/librewolf"],
    zen: ["/usr/bin/zen", "/usr/bin/zen-browser", "/opt/zen/zen", "/opt/zen-browser/zen"],
    floorp: ["/usr/bin/floorp", "/opt/floorp/floorp"],
  },
  win32: {
    chrome: [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ],
    chromium: ["C:\\Program Files\\Chromium\\Application\\chrome.exe"],
    edge: [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
    firefox: [
      "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
      "C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe",
    ],
    brave: [
      "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      "C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
    ],
    opera: [
      `${process.env.LOCALAPPDATA || ""}\\Programs\\Opera\\opera.exe`,
      "C:\\Program Files\\Opera\\opera.exe",
    ],
    vivaldi: [
      `${process.env.LOCALAPPDATA || ""}\\Vivaldi\\Application\\vivaldi.exe`,
      "C:\\Program Files\\Vivaldi\\Application\\vivaldi.exe",
    ],
    yandex: [
      `${process.env.LOCALAPPDATA || ""}\\Yandex\\YandexBrowser\\Application\\browser.exe`,
      "C:\\Program Files (x86)\\Yandex\\YandexBrowser\\Application\\browser.exe",
    ],
    waterfox: [
      "C:\\Program Files\\Waterfox\\waterfox.exe",
      "C:\\Program Files (x86)\\Waterfox\\waterfox.exe",
    ],
    librewolf: [
      "C:\\Program Files\\LibreWolf\\librewolf.exe",
      "C:\\Program Files (x86)\\LibreWolf\\librewolf.exe",
    ],
    zen: [
      "C:\\Program Files\\Zen Browser\\zen.exe",
      `${process.env.LOCALAPPDATA || ""}\\Zen Browser\\zen.exe`,
    ],
    floorp: [
      "C:\\Program Files\\Floorp\\floorp.exe",
      "C:\\Program Files (x86)\\Floorp\\floorp.exe",
    ],
  },
};

export function resolveCacheRoot(): string {
  const explicit = String(process.env.EXT_BROWSERS_CACHE_DIR || "").trim();
  if (explicit) return path.resolve(explicit);

  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";

  if (isWin) {
    const local = String(process.env.LOCALAPPDATA || "").trim();
    if (local) return path.join(local, "extension.js", "browsers");

    const userProfile = String(process.env.USERPROFILE || "").trim();

    if (userProfile)
      {return path.join(
        userProfile,
        "AppData",
        "Local",
        "extension.js",
        "browsers",
      );}

    return path.resolve(process.cwd(), ".cache", "extension.js", "browsers");
  }

  if (isMac) {
    const home = String(process.env.HOME || "").trim();

    if (home)
      {return path.join(home, "Library", "Caches", "extension.js", "browsers");}

    return path.resolve(process.cwd(), ".cache", "extension.js", "browsers");
  }

  const xdg = String(process.env.XDG_CACHE_HOME || "").trim();
  if (xdg) return path.join(xdg, "extension.js", "browsers");

  const home = String(process.env.HOME || "").trim();
  if (home) return path.join(home, ".cache", "extension.js", "browsers");

  return path.resolve(process.cwd(), ".cache", "extension.js", "browsers");
}

const MANAGED_SEARCH_DEPTH = 8;

const MANAGED_EXEC_NAMES: Record<string, string[]> = {
  chrome: ["chrome", "chrome.exe", "Google Chrome for Testing"],
  chromium: ["chrome", "chromium", "chrome.exe", "chromium.exe", "Chromium"],
  edge: ["msedge", "msedge.exe", "microsoft-edge", "Microsoft Edge"],
  firefox: ["firefox", "firefox.exe", "firefox-bin"],
};

function executableInsideBundle(bundle: string, names: string[]): string | null {
  const macos = path.join(bundle, "Contents", "MacOS");

  try {
    for (const entry of fs.readdirSync(macos, { withFileTypes: true })) {
      if (entry.isFile() && names.includes(entry.name)) {
        return path.join(macos, entry.name);
      }
    }
  } catch {
  }

  return null;
}

export function compareVersionNames(a: string, b: string): number {
  const nums = (name: string): number[] =>
    (name.match(/\d+/g) ?? []).map((n) => Number(n));
  const left = nums(a);
  const right = nums(b);

  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? -1) - (right[i] ?? -1);
    if (diff !== 0) return diff;
  }

  return a.localeCompare(b);
}

export function findManagedBinary(
  browser: string,
  cacheRoot: string = resolveCacheRoot(),
): string | null {
  return findManagedBinaryIn(path.join(cacheRoot, browser), browser);
}

export function findManagedBinaryIn(
  browserDir: string,
  browser: string,
): string | null {
  if (!fs.existsSync(browserDir)) return null;

  const names = MANAGED_EXEC_NAMES[browser] ?? [];

  function searchNewestVersionFirst(dir: string, depth: number): string | null {
    if (depth > MANAGED_SEARCH_DEPTH) return null;

    try {
      const entries = fs
        .readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => compareVersionNames(b.name, a.name));

      for (const entry of entries) {
        const full = path.join(dir, entry.name);

        if (entry.isFile() && names.includes(entry.name)) {
          return full;
        }

        if (entry.isDirectory() && entry.name.endsWith(".app")) {
          const inside = executableInsideBundle(full, names);
          if (inside) return inside;
        }

        if (entry.isDirectory() && depth < MANAGED_SEARCH_DEPTH) {
          const found = searchNewestVersionFirst(full, depth + 1);
          if (found) return found;
        }
      }
    } catch {
    }

    return null;
  }

  return searchNewestVersionFirst(browserDir, 0);
}

export function findSystemBinary(browser: string): string | null {
  const platform = process.platform;
  const paths = SYSTEM_PATHS[platform]?.[browser] ?? [];

  for (const p of paths) {
    if (fs.existsSync(p)) return p;
  }

  return null;
}

/* @invariant
 * Keeps a prerelease marker (159.0a1, 141.0b3, 128.5.0esr) so a Nightly or a
 * beta is never reported as the release it precedes.
 */
export function normalizeBrowserVersion(text: string | null | undefined): string | null {
  const match = String(text ?? "").match(/(\d+(?:\.\d+){1,3}(?:[a-z]+\d*)?)/i);

  return match ? match[1] : null;
}

function readTextFile(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/* @invariant
 * The bundle's own metadata, the way firefox-location2 getFirefoxVersion reads
 * it: a self-updated install rewrites these while its cache folder keeps the
 * version it was downloaded as.
 */
export function readBundledVersion(binaryPath: string): string | null {
  const binDir = path.dirname(binaryPath);

  if (path.basename(binDir) === "MacOS") {
    const contents = path.dirname(binDir);
    const plist = readTextFile(path.join(contents, "Info.plist"));
    const short = plist?.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
    const fromPlist = normalizeBrowserVersion(short?.[1]);
    if (fromPlist) return fromPlist;

    const ini = readTextFile(path.join(contents, "Resources", "application.ini"));
    const fromIni = normalizeBrowserVersion(ini?.match(/^Version=(.+)$/m)?.[1]);
    if (fromIni) return fromIni;

    return null;
  }

  const ini = readTextFile(path.join(binDir, "application.ini"));

  return normalizeBrowserVersion(ini?.match(/^Version=(.+)$/m)?.[1]);
}

async function probeVersion(binaryPath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(binaryPath, ["--version"], {
      timeout: 5000,
      env: { ...process.env },
    });

    return normalizeBrowserVersion(stdout);
  } catch {
    return null;
  }
}

export async function readBrowserVersion(
  binaryPath: string,
): Promise<{ version: string | null; versionProbe: "ok" | "failed" }> {
  const probed = await probeVersion(binaryPath);

  return {
    version: readBundledVersion(binaryPath) ?? probed,
    versionProbe: probed ? "ok" : "failed",
  };
}

/* @invariant
 * The one version read both extension_browsers_read and the doctor answer:
 * Safari through its binary plist, the rest from the bundle's own files, then
 * the binary's --version only when those files carry none.
 */
export async function readInstalledVersion(browser: string, binaryPath: string): Promise<string | null> {
  if (WEBKIT_FAMILY.has(browser)) return readSafariVersion(binaryPath);

  return readBundledVersion(binaryPath) ?? (await probeVersion(binaryPath));
}

export function resolveBrowserBinary(browser: string): {
  binaryPath: string | null;
  source: DetectedBrowser["source"];
  systemBinaryPath: string | null;
} {
  const managedBinary = findManagedBinary(browser);
  const systemBinaryPath = findSystemBinary(browser);

  if (managedBinary) return { binaryPath: managedBinary, source: "managed", systemBinaryPath };

  return { binaryPath: systemBinaryPath, source: systemBinaryPath ? "system" : "not_found", systemBinaryPath };
}

export interface EnvironmentBrowser {
  browser: string;
  found: boolean;
  source: DetectedBrowser["source"];
  binaryPath: string | null;
  version: string | null;
  remediation?: string;
}

/* @invariant
 * The doctor's environment read of the browsers: the same resolution and
 * readInstalledVersion detectBrowsers uses, so a browser whose bundle files
 * carry its version is never started. The managed four are always answered,
 * found or not; the rest only when this machine has them.
 */
export async function environmentBrowsers(): Promise<EnvironmentBrowser[]> {
  const answered = ALL_BROWSERS.map(async (browser): Promise<EnvironmentBrowser | null> => {
    const { binaryPath, source } = resolveBrowserBinary(browser);
    const installable = MANAGED_INSTALLABLE.has(browser);
    if (!binaryPath && !installable) return null;

    return {
      browser,
      found: Boolean(binaryPath),
      source,
      binaryPath,
      version: binaryPath ? await readInstalledVersion(browser, binaryPath) : null,
      ...(binaryPath
        ? {}
        : {
            remediation: `extension_browsers_install with action: "install" and browser: "${browser}" downloads a managed ${browser}; for one installed elsewhere pass ${isGeckoFamily(browser) ? "geckoBinary" : "chromiumBinary"} to extension_dev.`,
          }),
    };
  });

  return (await Promise.all(answered)).filter((b): b is EnvironmentBrowser => b !== null);
}

export const MANAGED_BROWSERS = ["chrome", "chromium", "edge", "firefox"] as const;

export function managedWithBinary(cacheRoot: string = resolveCacheRoot()): string[] {
  return MANAGED_BROWSERS.filter((browser) => findManagedBinaryIn(path.join(cacheRoot, browser), browser) !== null);
}

export async function detectBrowsers(
  browsers?: string[],
): Promise<string> {
  const browsersToCheck = browsers ?? [...ALL_BROWSERS];
  const detected: DetectedBrowser[] = [];
  const managed: { cacheRoot: string; installed: string[]; availableToInstall: string[] } = {
    cacheRoot: resolveCacheRoot(),
    installed: [],
    availableToInstall: [],
  };
  const withBinary = managedWithBinary(managed.cacheRoot);
  managed.availableToInstall = MANAGED_BROWSERS.filter((browser) => !withBinary.includes(browser));

  for (const browser of ALL_BROWSERS) {
    const browserDir = path.join(managed.cacheRoot, browser);

    if (fs.existsSync(browserDir)) {
      managed.installed.push(browser);
    }
  }

  for (const browser of browsersToCheck) {
    const isGecko = isGeckoFamily(browser);
    const isWebkit = WEBKIT_FAMILY.has(browser);

    const { binaryPath, source, systemBinaryPath } = resolveBrowserBinary(browser);

    let version: string | null = null;
    let versionProbe: DetectedBrowser["versionProbe"];

    if (binaryPath && !isWebkit) {
      ({ version, versionProbe } = await readBrowserVersion(binaryPath));
    } else if (binaryPath && isWebkit) {
      version = await readInstalledVersion(browser, binaryPath);
      versionProbe = version ? "ok" : "failed";
    }

    const automation =
      isWebkit && binaryPath ? await detectSafariAutomation(binaryPath) : null;

    const shadowedSystem =
      source === "managed" && systemBinaryPath && systemBinaryPath !== binaryPath
        ? systemBinaryPath
        : null;
    detected.push({
      browser,
      binaryPath,
      source,
      engine: isWebkit ? "webkit" : isGecko ? "gecko" : "chromium",
      version,
      ...(versionProbe ? { versionProbe } : {}),
      cdpSupport: !isGecko && !isWebkit,
      rdpSupport: isGecko,
      ...(automation ? { automation } : {}),
      ...(shadowedSystem
        ? {
            systemBinaryPath: shadowedSystem,
            devLaunches:
              `extension_dev normally launches the managed binary above rather than the system install at ${shadowedSystem}${browser === "chromium" ? " (for chromium the engine can prefer a system stable binary)" : ""}; pass ${isGecko ? "geckoBinary" : "chromiumBinary"} to extension_dev to choose one explicitly.`,
          }
        : {}),
    });
  }

  const sentences = detectSentences(detected);

  return envelope({
    ok: true,
    command: "extension_browsers",
    status: "detected",
    value: {
      detected,
      managed,
      summary: sentences.summary,
    },
    ...(sentences.warnings ? { warnings: sentences.warnings } : {}),
    hint: sentences.hint,
  });
}

export function detectSentences(detected: DetectedBrowser[]): {
  summary: { available: string[]; unverified: string[]; missing: string[] };
  warnings?: string[];
  hint: string;
} {
  const available = detected.filter((d) => d.source !== "not_found" && d.versionProbe === "ok");
  const unverified = detected.filter((d) => d.source !== "not_found" && d.versionProbe === "failed");
  const missing = detected.filter((d) => d.source === "not_found");
  const safari = detected.find((d) => d.automation);
  const safariHint = safari?.automation
    ? ` ${safariAutomationHint(safari.automation)}`
    : "";
  const hint = missing.length
    ? `Not found at the paths this server checks (the managed cache and the usual install locations): ${missing.map((d) => d.browser).join(", ")}.${
        missing.some((d) => MANAGED_INSTALLABLE.has(d.browser))
          ? ` Use extension_browsers_install with action: "install" to install ${missing
              .filter((d) => MANAGED_INSTALLABLE.has(d.browser))
              .map((d) => d.browser)
              .join(", ")}.`
          : ""
      }${safariHint}`
    : unverified.length
      ? `${available.map((d) => d.browser).join(", ") || "No browser"} answered a version probe; ${unverified.map((d) => d.browser).join(", ")} did not and ${unverified.length === 1 ? "is" : "are"} unverified.${safariHint}`
      : `All requested browsers are available.${safariHint}`;

  return {
    summary: {
      available: available.map((d) => d.browser),
      unverified: unverified.map((d) => d.browser),
      missing: missing.map((d) => d.browser),
    },
    ...(unverified.length
      ? {
          warnings: unverified.map(
            (d) => `${d.browser}: ${d.binaryPath} did not answer --version within 5s, so it is unverified; a quarantined or half-downloaded bundle looks like this. Run it once by hand, or reinstall it with extension_browsers_install action: "install".`,
          ),
        }
      : {}),
    hint,
  };
}
