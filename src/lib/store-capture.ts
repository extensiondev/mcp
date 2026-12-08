// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { LISTING_STORES, type ListingStore } from "./store-md-declarations";

export const STORE_SCREENSHOTS_DIR = "store/screenshots";
export const STORE_CHOICES = [...LISTING_STORES, "all"] as const;

export type StoreChoice = (typeof STORE_CHOICES)[number];
export type CaptureFamily = "chromium" | "gecko" | "webkit";

export interface CapturePreset {
  width: number;
  height: number;
  deviceScaleFactor: number;
}

const SHARED_PRESET: CapturePreset = { width: 1280, height: 800, deviceScaleFactor: 1 };

export const STORE_CAPTURE_PRESETS: Record<ListingStore, CapturePreset> = {
  chrome: SHARED_PRESET,
  edge: SHARED_PRESET,
  firefox: SHARED_PRESET,
  safari: { width: 1440, height: 900, deviceScaleFactor: 2 },
};

export const PRESET_SENTENCE = "chrome, edge and firefox 1280x800 at 1x; safari 1440x900 at 2x, a 2880x1800 image";

const CAPTURE_ORDER: readonly ListingStore[] = ["chrome", "edge", "firefox", "safari"];

export interface CaptureShot {
  stores: ListingStore[];
  preset: CapturePreset;
}

export interface CapturePlan {
  shots: CaptureShot[];
  skipped: ListingStore[];
}

export function isStoreChoice(value: unknown): value is StoreChoice {
  return (STORE_CHOICES as readonly string[]).includes(String(value));
}

export const expectedPixels = (preset: CapturePreset): string => `${preset.width * preset.deviceScaleFactor}x${preset.height * preset.deviceScaleFactor}`;

/* @invariant ONE CAPTURE SERVES EVERY STORE THAT SHARES A SIZE. chrome, edge
 * and firefox all take 1280x800 at 1x, so store:"all" on a Chromium or Gecko
 * session captures the page once at that size and files the same pixels
 * under each of the three folders, then captures once more at Safari's
 * 1440x900 at 2x. Safari's WebDriver window comes at the display's pixel
 * ratio and cannot render another store's 1x size, so "all" there writes the
 * safari file alone and the answer names the three stores it skipped.
 */
export function capturePlan(choice: StoreChoice, family: CaptureFamily): CapturePlan {
  const wanted: ListingStore[] = choice === "all" ? [...CAPTURE_ORDER] : [choice];
  const stores = family === "webkit" && choice === "all" ? wanted.filter((store) => store === "safari") : wanted;
  const skipped = wanted.filter((store) => !stores.includes(store));
  const shots: CaptureShot[] = [];

  for (const store of stores) {
    const preset = STORE_CAPTURE_PRESETS[store];
    const shared = shots.find((shot) => shot.preset === preset);

    if (shared) shared.stores.push(store);
    else shots.push({ stores: [store], preset });
  }

  return { shots, skipped };
}

export function storeScreenshotsDir(projectPath: string, store: ListingStore): string {
  return path.join(path.resolve(projectPath), STORE_SCREENSHOTS_DIR, store);
}

export const storeScreenshotsFolder = (store: ListingStore): string => `${STORE_SCREENSHOTS_DIR}/${store}`;

const NUMBERED = /^(\d+)\.png$/i;

export function nextStoreScreenshotPath(projectPath: string, store: ListingStore): string {
  const dir = storeScreenshotsDir(projectPath, store);
  let taken: number[] = [];

  try {
    taken = fs
      .readdirSync(dir)
      .map((name) => NUMBERED.exec(name))
      .filter((match): match is RegExpExecArray => Boolean(match))
      .map((match) => Number(match[1]));
  } catch {
    taken = [];
  }

  const next = taken.length ? Math.max(...taken) + 1 : 1;

  return path.join(dir, `${String(next).padStart(2, "0")}.png`);
}

/* @invariant EVERY STORE'S SCREENSHOT IS TAKEN ON THAT STORE'S ENGINE.
 * Chrome and Edge list Chromium pictures, Firefox Add-ons the add-on in
 * Firefox, the App Store the extension in Safari. A capture made on another
 * engine is still written, and the answer warns for every such store with
 * the reason that store has, never for Safari alone (ledger 1710).
 */
export const STORE_ENGINE: Record<ListingStore, CaptureFamily> = { chrome: "chromium", edge: "chromium", firefox: "gecko", safari: "webkit" };

const ENGINE_SESSION: Record<CaptureFamily, string> = { chromium: "Chromium", gecko: "Firefox", webkit: "Safari" };

export function captureRecipe(store: ListingStore): string {
  return `Screenshots for ${store}: extension_screenshot store:"${store}" on a dev session running ${ENGINE_SESSION[STORE_ENGINE[store]]}, one call per view, then sync-listing browsers:["${store}"] picks them up from ${storeScreenshotsFolder(store)}/.`;
}

const OTHER_ENGINE_REASON: Record<ListingStore, string> = {
  chrome: 'the Chrome Web Store shows how the extension looks in Chrome, and a Firefox or Safari build can lay out differently, so capture it again with store:"chrome" on a Chrome dev session (extension_dev browser:"chrome")',
  edge: 'Edge Add-ons shows how the extension looks in Edge, and a Firefox or Safari build can lay out differently, so capture it again with store:"edge" on an Edge or Chrome dev session (extension_dev browser:"edge")',
  firefox: 'Firefox Add-ons asks that screenshots show the add-on in Firefox, and the Firefox build (MV2 where the project ships one) can render differently, so capture it again with store:"firefox" on a Firefox dev session (extension_dev browser:"firefox")',
  safari: 'Apple\'s review wants the extension running in Safari, so capture it again with store:"safari" on a Safari dev session (extension_dev browser:"safari")',
};

const STORE_BROWSER: Record<ListingStore, string> = { chrome: "Chrome", edge: "Edge", firefox: "Firefox", safari: "Safari" };

export function otherEngineNotes(stores: readonly ListingStore[], family: CaptureFamily, browser: string): string[] {
  return [...new Set(stores)]
    .filter((store) => STORE_ENGINE[store] !== family)
    .map((store) => `The ${store} file was captured on ${browser}, not ${STORE_BROWSER[store]}: ${OTHER_ENGINE_REASON[store]} before the listing push.`);
}

const BROWSER_PAGE_SCHEMES = new Set(["about", "chrome", "edge", "brave", "opera", "vivaldi", "devtools", "chrome-untrusted", "chrome-search", "chrome-error", "chrome-native", "view-source"]);

export function isBrowserPageUrl(url: unknown): boolean {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(String(url ?? "").trim())?.[1];

  return !scheme || BROWSER_PAGE_SCHEMES.has(scheme.toLowerCase());
}

/* @invariant A STORE LISTING SCREENSHOT SHOWS THE EXTENSION AT WORK, NEVER
 * THE BROWSER'S OWN PAGES. A fresh session opens on chrome://extensions or
 * about:blank, and a store capture that picked such a tab filed the
 * browser's management page as store/screenshots/<store>/01.png, which
 * sync-listing then shipped to the store; so a store capture refuses a
 * browser page target before any pixel is asked for and writes nothing. */
export function browserPageStoreRefusal(urls: string[]): { message: string; hint: string } {
  const named = urls.map((url) => url || "a blank tab");
  const shown = named.length === 1 ? `${named[0]} is a browser page` : `The open tabs show only browser pages (${named.join(", ")})`;

  return {
    message: `${shown}, not the extension at work, so it is not a store listing screenshot; nothing was written under ${STORE_SCREENSHOTS_DIR}/.`,
    hint: 'Open a site the extension works on first with extension_open {url: "https://..."}, or capture one of its own surfaces (context: "popup" or "options"), then retry with store.',
  };
}

export function listStoreScreenshots(projectPath: string, store: ListingStore): string[] {
  const dir = storeScreenshotsDir(projectPath, store);

  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith(".png"))
      .sort()
      .map((name) => `${storeScreenshotsFolder(store)}/${name}`);
  } catch {
    return [];
  }
}
