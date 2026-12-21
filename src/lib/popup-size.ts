// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { resolveExtensionId, surfaceDocument } from "../tools/open";
import { actFrameJson, addWarning, patchValue } from "./act";
import { isChromiumFamily, isGeckoFamily } from "./browser-family";
import { evaluateOnExtensionPage, readExtensionPageTargets } from "./cdp-extension-page";
import { resolveCdpPort } from "./cdp-port";
import { parseFrameObject } from "./frame-json";
import { evaluateInToolbarPopup, geckoPopupWithoutCopies } from "./gecko-surface-copies";

export interface PopupSize {
  toolbarPopup: boolean;
  width: number;
  height: number;
  overflowsBy?: number;
  contentWidth?: number;
  contentHeight?: number;
}

const NARROW_POPUP = 100;
const MEASURE_TIMEOUT_MS = 2_000;

const MEASURE = `(() => {
  const de = document.documentElement, b = document.body;
  if (!de || !b) return null;
  let toolbarPopup = false;
  try { toolbarPopup = chrome.extension.getViews({ type: "popup" }).includes(window); } catch (e) {}
  const size = { toolbarPopup, width: window.innerWidth, height: window.innerHeight };
  const over = de.scrollWidth - de.clientWidth;
  if (over > 0) size.overflowsBy = over;
  if (!toolbarPopup) {
    const prev = de.style.width;
    de.style.width = "fit-content";
    size.contentWidth = Math.ceil(Math.max(de.getBoundingClientRect().width, b.getBoundingClientRect().width));
    size.contentHeight = Math.ceil(Math.max(de.getBoundingClientRect().height, b.getBoundingClientRect().height));
    de.style.width = prev;
  }
  return size;
})()`;

function asSize(value: unknown): PopupSize | null {
  const size = value as PopupSize | null;

  return size && typeof size.width === "number" && typeof size.height === "number" ? size : null;
}

async function measurePopup(projectPath: string, browser: string): Promise<PopupSize | null> {
  const document = surfaceDocument(projectPath, browser, "popup");
  if (!document) return null;

  if (isGeckoFamily(browser)) {
    const popup = await geckoPopupWithoutCopies(projectPath, browser, document);
    const read = popup ? await evaluateInToolbarPopup(popup, MEASURE, MEASURE_TIMEOUT_MS) : null;
    const size = read && "outcome" in read && read.outcome.ok ? asSize(read.outcome.value) : null;

    return size ? { ...size, toolbarPopup: true } : null;
  }

  if (!isChromiumFamily(browser)) return null;

  const resolved = await resolveCdpPort(projectPath, browser, { timeoutMs: MEASURE_TIMEOUT_MS });
  const extensionId = resolved ? await resolveExtensionId(projectPath, browser) : null;
  if (!resolved || !extensionId) return null;

  const pages = await readExtensionPageTargets(resolved.port, `chrome-extension://${extensionId}/${document}`);
  if (!("targets" in pages)) return null;

  const sizes = await Promise.all(
    pages.targets.map(async (target) => {
      const read = await evaluateOnExtensionPage(resolved.port, target.targetId, MEASURE, MEASURE_TIMEOUT_MS);

      return read.ok ? asSize(read.value) : null;
    }),
  );
  const measured = sizes.filter((size): size is PopupSize => size !== null);

  return measured.find((size) => size.toolbarPopup) ?? measured[0] ?? null;
}

export function popupSizeWarning(size: PopupSize): string | null {
  if (!size.toolbarPopup) {
    return `value.popupSize: this tab is ${size.width}x${size.height}, not the popup's size, and its own content measures ${size.contentWidth}x${size.contentHeight} here. Rules that follow the window (vw, max-width: 100vw, media queries) lay out differently in the real popup, so a popup layout bug may not show in this tab.`;
  }

  const seen = `The toolbar popup is ${size.width}x${size.height}`;
  if (size.width < NARROW_POPUP) return `${seen}, too narrow to use. A width that follows the window (max-width: 100vw, width: 100%) collapses in a popup, which takes its size from its content: give the body a fixed width or min-width in px.`;

  return size.overflowsBy ? `${seen} and its content is ${size.overflowsBy} px wider, so it scrolls sideways.` : null;
}

/* @invariant A POPUP READ CARRIES THE POPUP'S SIZE (ledger 2121). A popup
 * about 24 px wide on Firefox passed every text read, and on Chromium the
 * read ran in a tab at the tab's own width with nothing to say so. Every
 * reader that opens a popup answers value.popupSize, and a popup too narrow
 * or wider than itself is a warning. A size that cannot be read adds nothing.
 */
export async function withPopupSize(raw: string, projectPath: string, browser: string): Promise<string> {
  const frame = parseFrameObject(raw);
  if (frame?.ok !== true || frame.value?.closed === true) return raw;

  const size = await measurePopup(projectPath, browser).catch(() => null);
  if (!size) return raw;

  const justOpened = frame.value?.opened === true;

  patchValue(frame, { popupSize: size });
  const warning = popupSizeWarning(size);
  if (warning && (size.toolbarPopup || justOpened)) addWarning(frame, warning);

  return actFrameJson(frame);
}
