// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { WEBKIT_FAMILY } from "./browser-family";
import { coversEverySite } from "./match-patterns";

import type { ReviewRisk } from "./store-review";

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

const hostsIn = (value: unknown): string[] => strings(value).filter((entry) => entry.includes("://") || entry === "<all_urls>");

function requiredHosts(manifest: Record<string, unknown>): string[] {
  const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];

  return [
    ...new Set([
      ...strings(manifest.host_permissions),
      ...hostsIn(manifest.permissions),
      ...scripts.flatMap((entry) => strings((entry as Record<string, unknown>)?.matches)),
    ]),
  ];
}

function optionalHosts(manifest: Record<string, unknown>): string[] {
  return [...new Set([...strings(manifest.optional_host_permissions), ...hostsIn(manifest.optional_permissions)])];
}

/* @invariant OPTIONAL ACCESS TO EVERY SITE IS SAID AS OPTIONAL (ledger 2119).
 * Nothing is granted at install, so it never reads as the required access
 * BROAD_HOST_ACCESS names, and it adds nothing once that access is required.
 */
export function hostAccessRisks(manifest: Record<string, unknown>, browser: string): ReviewRisk[] {
  const required = requiredHosts(manifest).filter(coversEverySite);

  if (required.length) {
    return [
      {
        code: "BROAD_HOST_ACCESS",
        message: `The extension asks for access to every website (${required.join(", ")}). ${WEBKIT_FAMILY.has(browser) ? "App Store" : "Chrome Web Store and Firefox Add-ons"} reviewers ask why, and the review takes longer.`,
        fix: "List only the sites the extension works on, or use activeTab so access is granted per click; if every site is the point, say why in the listing.",
        permissions: required,
      },
    ];
  }

  const optional = optionalHosts(manifest).filter(coversEverySite);
  if (!optional.length) return [];

  return [
    {
      code: "OPTIONAL_BROAD_HOST_ACCESS",
      message: `The extension can ask for access to every website while it runs (${optional.join(", ")}). Nothing is granted at install, but a reviewer can still ask when it asks and why.`,
      fix: "List only the sites it may need, or say in the listing which action makes it ask.",
      permissions: optional,
    },
  ];
}

export function tabsPermissionRisk(manifest: Record<string, unknown>, unused: string[]): ReviewRisk[] {
  if (!strings(manifest.permissions).includes("tabs") || unused.includes("tabs")) return [];

  return [
    {
      code: "TABS_PERMISSION",
      message: 'The "tabs" permission lets the extension read the address and title of every open tab, so a reviewer can ask what it does with them.',
      fix: "Remove it if the code only opens, moves, closes or messages tabs, which needs no permission, or reads the current tab after a click, which activeTab covers. Otherwise say in the listing why it reads tab addresses.",
      permissions: ["tabs"],
    },
  ];
}
