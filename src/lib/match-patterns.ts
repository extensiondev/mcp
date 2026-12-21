// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { joinWildcards } from "./wildcard-join";

const ALL_URLS = "<all_urls>";

const ALL_URLS_SCHEMES = new Set(["http", "https", "file", "ftp", "urn"]);

const STAR_SCHEMES = new Set(["http", "https"]);

const PATTERN = /^([a-z*][a-z0-9*+.-]*):\/\/([^/]*)(\/.*)$/i;

function globToRegExp(glob: string): RegExp {
  const pieces = glob.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

  return new RegExp(`^${joinWildcards(pieces)}$`);
}

function hostMatches(patternHost: string, host: string): boolean {
  if (patternHost === "*") return true;

  const lower = patternHost.toLowerCase();

  if (lower.startsWith("*.")) {
    const suffix = lower.slice(2);

    return host === suffix || host.endsWith(`.${suffix}`);
  }

  return host === lower;
}

export function matchPatternCovers(pattern: string, url: string): boolean {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();

  if (pattern.trim() === ALL_URLS) return ALL_URLS_SCHEMES.has(scheme);

  const parts = PATTERN.exec(pattern.trim());
  if (!parts) return false;

  const [, patternScheme, patternHost, patternPath] = parts;

  const schemeOk =
    patternScheme === "*"
      ? STAR_SCHEMES.has(scheme)
      : patternScheme.toLowerCase() === scheme;
  if (!schemeOk) return false;

  if (scheme === "file") {
    if (patternHost !== "" && patternHost !== "*") return false;
  } else if (!hostMatches(patternHost, parsed.hostname.toLowerCase())) {
    return false;
  }

  const path = `${parsed.pathname}${parsed.search}`;

  return globToRegExp(patternPath).test(path);
}

export function coversEverySite(pattern: string): boolean {
  return pattern.trim() === ALL_URLS || /^(\*|https?):\/\/\*\/\*?$/i.test(pattern.trim());
}

export function isMatchPattern(text: string): boolean {
  return text.trim() === ALL_URLS || PATTERN.test(text.trim());
}

export function matchPatternSubsumes(declared: string, asked: string): boolean {
  if (asked.trim() === ALL_URLS) return declared.trim() === ALL_URLS;

  const wanted = PATTERN.exec(asked.trim());
  if (!wanted) return false;

  const scheme = wanted[1]!.toLowerCase();

  if (declared.trim() === ALL_URLS) return scheme === "*" || ALL_URLS_SCHEMES.has(scheme);

  const held = PATTERN.exec(declared.trim());
  if (!held) return false;

  const heldScheme = held[1]!.toLowerCase();
  const schemeOk = heldScheme === "*" ? scheme === "*" || STAR_SCHEMES.has(scheme) : heldScheme === scheme;

  return schemeOk && hostMatches(held[2]!, wanted[2]!.toLowerCase());
}

export function coveringMatches(patterns: string[], url: string): string[] {
  return patterns.filter((pattern) => matchPatternCovers(pattern, url));
}

const FORBIDDEN: Array<{ test: RegExp; reason: string; chromiumOnly?: boolean }> = [
  {
    test: /^chrome:\/\//i,
    reason:
      "chrome:// pages are browser interface, and Chrome injects no content script into them at any permission level",
  },
  {
    test: /^chrome-untrusted:\/\//i,
    reason:
      "chrome-untrusted:// is reserved for the browser's own sandboxed interface and takes no extension content script",
  },
  {
    test: /^devtools:\/\//i,
    reason:
      "devtools:// pages take no content script; a devtools page is declared with devtools_page instead",
  },
  {
    test: /^(edge|brave|opera|vivaldi|yandex):\/\//i,
    reason:
      "this Chromium vendor's own interface scheme takes no extension content script",
  },
  {
    test: /^view-source:/i,
    reason: "view-source: documents take no content script",
  },
  {
    test: /^(chrome|moz)-extension:\/\//i,
    reason:
      "an extension page is not a host page: content scripts do not inject into extension origins, and a surface's own scripts run there instead",
  },
  {
    chromiumOnly: true,
    test: /^https?:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/i,
    reason:
      "Chrome blocks every extension from the Web Store's own pages by policy, whatever the manifest declares",
  },
];

export function contentScriptsForbidden(url: string, browser?: string): string | null {
  const trimmed = String(url ?? "").trim();
  const chromium =
    browser === undefined || !/firefox|gecko|waterfox|librewolf|zen|floorp|safari|webkit/i.test(browser);

  for (const rule of FORBIDDEN) {
    if (!chromium && rule.chromiumOnly) continue;
    if (rule.test.test(trimmed)) return rule.reason;
  }

  return null;
}
