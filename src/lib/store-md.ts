// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { stripHtmlComments } from "./html-comments";

export const STORE_MD_FILENAME = "STORE.md";

export const STORE_MD_MAX_BYTES = 256 * 1024;
export const CHROMEWEBSTORE_MD_FILENAME = "CHROMEWEBSTORE.md";

export interface StoreMdData {
  firefox?: {
    approvalNotes?: string;
    releaseNotes?: string;
  };
  edge?: {
    certificationNotes?: string;
  };
}

type StoreKeyInMd = "chrome" | "firefox" | "edge";

function classifyStoreHeading(heading: string): StoreKeyInMd | undefined {
  const text = heading.toLowerCase();
  if (/\bfirefox\b|\bamo\b|firefox-amo/.test(text)) return "firefox";
  if (/\bedge\b|edge-add-ons/.test(text)) return "edge";
  if (/\bchrome\b|chrome-web-store/.test(text)) return "chrome";

  return undefined;
}

function stripComments(body: string): string {
  return stripHtmlComments(body);
}

interface Section {
  heading: string;
  body: string;
}

function splitSections(content: string, level: number): Section[] {
  const marker = "#".repeat(level);
  const pattern = new RegExp(`^${marker} +(.+)$`, "gm");
  const sections: Section[] = [];
  let match = pattern.exec(content);

  while (match) {
    const start = pattern.lastIndex;
    const next = pattern.exec(content);
    sections.push({
      heading: match[1]!.trim(),
      body: content.slice(start, next ? next.index : content.length),
    });

    match = next;
  }

  return sections;
}

function fieldText(storeBody: string, fieldName: string): string | undefined {
  for (const sub of splitSections(storeBody, 3)) {
    if (sub.heading.toLowerCase().startsWith(fieldName)) {
      const text = stripComments(sub.body).trim();

      return text.length > 0 ? text : undefined;
    }
  }

  return undefined;
}

export function storeMdNamesStore(content: string, store: StoreKeyInMd): boolean {
  return splitSections(stripComments(content), 2).some((section) => classifyStoreHeading(section.heading) === store);
}

export function parseStoreMd(content: string): StoreMdData {
  const data: StoreMdData = {};

  for (const section of splitSections(content, 2)) {
    const store = classifyStoreHeading(section.heading);

    if (store === "firefox" && !data.firefox) {
      const approvalNotes = fieldText(section.body, "reviewer notes");
      const releaseNotes = fieldText(section.body, "release notes");

      if (approvalNotes || releaseNotes) {
        data.firefox = { approvalNotes, releaseNotes };
      }
    } else if (store === "edge" && !data.edge) {
      const certificationNotes = fieldText(section.body, "certification notes");

      if (certificationNotes) {
        data.edge = { certificationNotes };
      }
    }
  }

  return data;
}
