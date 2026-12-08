// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export const CHROMIUM_FAMILY: ReadonlySet<string> = new Set([
  "chrome",
  "chromium",
  "edge",
  "brave",
  "opera",
  "vivaldi",
  "yandex",
  "chromium-based",
]);

export const GECKO_FAMILY: ReadonlySet<string> = new Set([
  "firefox",
  "waterfox",
  "librewolf",
  "zen",
  "floorp",
  "gecko-based",
  "firefox-based",
]);

export const WEBKIT_FAMILY: ReadonlySet<string> = new Set([
  "safari",
  "webkit-based",
]);

/* @invariant A CHROMIUM BROWSER THAT INSTALLS FROM THE CHROME WEB STORE IS
 * READ AGAINST THAT STORE. A brave build dropped the STORE.md checks the
 * chrome build gave for the same emitted manifest (ledger 1707). Edge and
 * Opera keep their own stores.
 */
export const CHROME_WEB_STORE_FAMILY: ReadonlySet<string> = new Set([
  "chrome",
  "chromium",
  "brave",
  "vivaldi",
  "yandex",
  "chromium-based",
]);

export function isChromiumFamily(browser: string): boolean {
  return CHROMIUM_FAMILY.has(browser);
}

export function isGeckoFamily(browser: string): boolean {
  return GECKO_FAMILY.has(browser);
}

export function engineBrowserName(browser: string): string {
  return browser === "firefox-based" ? "gecko-based" : browser;
}
