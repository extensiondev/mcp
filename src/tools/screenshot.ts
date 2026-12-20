// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { CALL_TIMEOUT, SESSION_BROWSER, SESSION_PROJECT_PATH } from "../lib/common-schema";
import { envelope } from "../lib/envelope";
import { evalReachable } from "../lib/eval-reach";
import { noSessionEnvelope } from "../lib/production-receipt";
import { ambiguousSessionRefusal, resolveSessionBrowser } from "../lib/session-browser";
import { ruleDuration } from "../lib/time-rule";
import { outcomeClock } from "../lib/outcome-clock";
import { isChromiumFamily, isGeckoFamily, WEBKIT_FAMILY } from "../lib/browser-family";
import { CDP_PORT_MISSING_HINT, rdpPortMissingHint, resolveCdpPort, resolveRdpPort } from "../lib/cdp-port";
import { listCapturableTargets, listPageTargets, matchTargetsByUrl, type PageTarget } from "../lib/cdp-targets";
import { evaluateOnExtensionPage, readExtensionPageTargets } from "../lib/cdp-extension-page";
import { extensionPageKind } from "../lib/extension-page-kind";
import { rdpListTabs, type RdpTab } from "../lib/rdp";
import { captureGeckoSidebarPanel } from "../lib/gecko-sidebar-capture";
import { captureGeckoSettled, settledNote } from "../lib/gecko-settled-capture";
import { geckoToolbarPopupView } from "../lib/gecko-toolbar-click";
import { geckoDocumentTab, geckoExtensionTabsByUrl, isExtensionUrl } from "../lib/extension-surfaces";
import { panelPairOf, readSurfaceTargets, wantedWords } from "../lib/surface-targets";
import {
  AMBIGUOUS_TARGET_HINT,
  findGeckoTab,
  geckoRecency,
  geckoTabRef,
  identicalPickWarning,
  pickTarget,
  TARGET_ID_PROPERTY,
  targetNotFound,
  type TargetFamily,
  type TargetRef,
} from "../lib/target-pick";
import {
  navigableUrl,
  pageMatchesUrl,
  readWebDriverSession,
  readWebDriverUnavailableReason,
  WebDriverClient,
  webdriverSessionEnded,
  webdriverSessionEndedHint,
  webdriverSessionEndedMessage,
  webdriverSessionMissingHint,
} from "../lib/webdriver";
import { BEHIND_WINDOW_CAPTURED, captureCdpPage, type BehindWindow } from "../lib/capture-behind-window";
import { hiddenTabSentence, type HiddenTab } from "../lib/capture-hidden-tab";
import {
  askedPixels,
  captureCdpTarget,
  enlargedFramesNote,
  captureRdpTab,
  pngDimensions,
  readHolder,
  resolveScreenshotPath,
  writeScreenshot,
  type CaptureOutcome,
  type CaptureSize,
  type Clip,
  type CssViewport,
  type HolderRead,
} from "../lib/capture";
import { cropRgb, decodeRgb, encodeRgb, flattenPngAlpha, oneColor, oneColorRgb, pngHeader } from "../lib/png-flat";
import { attachAnswerImage, keepAnswerImagesOnRefusal, tooLargeToInlineSentence } from "../lib/answer-images";
import { provideSurfaceCapture } from "../lib/surface-capture";
import { clearsStoreRow, STORE_SCREENSHOT_SPECS, storeSizeSentence } from "../lib/store-screenshot-sizes";
import { composePopupFrame, composeSidePanelFrame, frameFill, MIN_STORE_FILL, SIDE_PANEL_CSS_WIDTH, type FrameFill } from "../lib/store-popup-frame";
import { formatBytes } from "../lib/format-bytes";
import {
  browserPageStoreRefusal,
  capturePlan,
  expectedPixels,
  isBrowserPageUrl,
  isStoreChoice,
  nextStoreScreenshotPath,
  otherEngineNotes,
  PRESET_SENTENCE,
  STORE_CHOICES,
  STORE_SCREENSHOTS_DIR,
  storeScreenshotsFolder,
  type CaptureFamily,
  type StoreChoice,
} from "../lib/store-capture";
import {
  CAPTURE_BROWSERS,
  browserDisplayName,
  capturesFolder,
  captureSetOf,
  isCaptureBrowser,
  majorVersion,
  nextCapturePath,
  recordCapture,
  surfaceOfContext,
  syncCapturesDoor,
  type CaptureBrowser,
  type CapturedIn,
} from "../lib/browser-captures";
import { capturedInChromium, capturedInGecko, capturedInWebKit } from "../lib/captured-in";
import { POPUP_TAB_COPY, readOpeningIfClosed, surfaceOpening } from "../lib/open-if-closed";
import { actFrameJson, addWarning, patchValue } from "../lib/act";
import { parseFrameObject } from "../lib/frame-json";
import { mcpOrigins } from "../lib/origins";
import { readBuiltManifest } from "../lib/project-manifest";
import { NO_FRAME_CAPTURE, newTabNoteFor, projectIsTheme } from "../lib/theme-session";
import { captureSessionWindow } from "../lib/os-window-capture";
import { sessionBrowserPid } from "../lib/tab-foreground";
import { devtoolsPageUrlOf, navigateToUrl, resolveExtensionDocumentUrl, resolveExtensionId, sessionIsHeadless, surfaceDocument, SURFACE_MANIFEST_KEYS } from "./open";

import type { ListingStore } from "../lib/store-md-declarations";

const COMMAND = "extension_screenshot";
const SURFACES = ["popup", "options", "side-panel", "devtools", "newtab", "history", "bookmarks"];
const DEFAULT_TIMEOUT_MS = 15_000;

export const schema = {
  name: COMMAND,
  description:
    `Take a .png of one surface, page or targetId in a live session, opening a closed surface or url (opened: true). Answers the picture inline (to 2.75 MB), its path, pixel size; extension_dom_snapshot reads it as text. Safari: pages only. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      browser: SESSION_BROWSER,
      context: {
        type: "string",
        enum: ["page", "window", ...SURFACES],
        default: "page",
        description: "page: tab by url; window: browser frame, popup (macOS); else that surface (devtools: retry if unanswered).",
      },
      url: { type: "string", description: "page: tab url substring." },
      targetId: TARGET_ID_PROPERTY,
      width: { type: "number", description: "Viewport width (CSS px)." },
      height: { type: "number", description: "Viewport height (CSS px)." },
      deviceScaleFactor: { type: "number", description: "Pixel ratio, 0.5 to 4." },
      store: {
        type: "string",
        enum: [...STORE_CHOICES],
        description:
          "Store listing size, for extension_submit sync-listing; an open popup or side panel joins the url page.",
      },
      browserCapture: {
        type: "boolean",
        description:
          "Capture for extension_publish sync-captures.",
      },
      path: {
        type: "string",
        description:
          "A .png or folder/ under projectPath or an MCP root.",
      },
      timeout: CALL_TIMEOUT,
    },
    required: ["projectPath"],
  },
};

interface Args extends CaptureSize {
  projectPath: string;
  browser?: string;
  context?: string;
  url?: string;
  targetId?: string;
  path?: string;
  store?: string;
  forStore?: string;
  browserCapture?: boolean;
  timeout?: number;
}

type Shooter = (size: CaptureSize) => Promise<CaptureOutcome>;

interface StoreFile {
  store: ListingStore;
  path: string;
  width: number;
  height: number;
  clears: boolean;
  reason?: string;
  fill?: number;
}

interface StoreShotOptions {
  measureFill: boolean;
  popupDocument: boolean;
}

function refuse(status: string, code: string, message: string, hint?: string, value?: unknown): string {
  return envelope({ ok: false, command: COMMAND, status, error: { code, message }, ...(value ? { value } : {}), ...(hint ? { hint } : {}) });
}

function badSize(args: Args): string | null {
  for (const key of ["width", "height"] as const) {
    const n = args[key];
    if (n !== undefined && !(Number.isInteger(n) && n > 0 && n <= 8192)) return `${key} must be a whole number of CSS pixels from 1 to 8192.`;
  }

  const scale = args.deviceScaleFactor;
  if (scale !== undefined && !(typeof scale === "number" && scale >= 0.5 && scale <= 4)) return "deviceScaleFactor must be from 0.5 to 4.";

  return null;
}

function captured(
  args: Args,
  browser: string,
  context: string,
  outcome: CaptureOutcome,
  url: string,
  transport: string,
  given: Array<string | null> = [],
  targetId?: string,
  behindWindow?: BehindWindow,
  hiddenTab?: HiddenTab,
  capturedIn: CapturedIn | null = null,
  asked: CaptureSize | null = null,
  measured?: { capture: DevtoolsCapture | PageFrameCapture },
): string {
  if (!outcome.ok) return captureFailure(outcome, url, behindWindow, measured);

  const png = outcome.png;
  const warnings = [enlargedFramesNote(outcome.enlargedFrames), ...given];
  const size = pngDimensions(png);
  if (!size) return refuse("capture-failed", "E_CAPTURE_FAILED", `The browser answered data for ${url} that is not a .png image.`);

  const expected = asked ? askedPixels(asked) : null;
  const sizeNote =
    expected && asked && (expected.width !== size.width || expected.height !== size.height)
      ? `The browser answered a ${size.width} x ${size.height} image where ${expected.width} x ${expected.height} was expected (a ${asked.width} x ${asked.height} CSS viewport at deviceScaleFactor ${asked.deviceScaleFactor}); width and height name the image as answered.`
      : null;

  const set = args.browserCapture ? captureSetOf(browser) : null;
  if (set) return capturedForBrowser(args, set.set, context, png, url, transport, warnings, capturedIn, targetId, browser, measured);

  const written = writeScreenshot(args.projectPath, browser, context, png, args.path);
  if (!written.ok) return refuse("bad-request", "E_BAD_REQUEST", written.message, written.hint);

  const file = written.file;
  const inline = attachAnswerImage(png);
  const ratio = askedRatio(asked?.width && asked.height ? asked : args, size);
  const pixels = ratio ? `${size.width} x ${size.height} pixels: the asked ${ratio.asked.width} x ${ratio.asked.height} CSS px at devicePixelRatio ${ratio.devicePixelRatio}` : `${size.width} x ${size.height} pixels`;

  return envelope({
    ok: true,
    command: COMMAND,
    status: "captured",
    value: {
      browser,
      context,
      url,
      ...(targetId ? { targetId } : {}),
      ...(behindWindow?.tried ? { behindWindow } : {}),
      ...(hiddenTab ? { hiddenTab } : {}),
      path: file,
      ...(ratio ? { asked: ratio.asked } : {}),
      width: size.width,
      height: size.height,
      ...(ratio ? { devicePixelRatio: ratio.devicePixelRatio } : {}),
      bytes: png.length,
      inline,
      ...(inline ? {} : { tooLargeToInline: true }),
      transport,
      ...measured,
    },
    warnings: [...warnings, sizeNote, inline ? null : tooLargeToInlineSentence(png.length)],
    hint: `${inline
      ? `The picture is attached to this answer as an image, and saved at ${file} (${pixels}).`
      : `The image is ${file} (${pixels}). Open it with your image reader to look at it.`} ${frameless(context)}`,
  });
}

function frameless(context: string): string {
  return `It holds the ${context === "page" ? "page" : `${context} document`} alone, not the browser's window frame, tabs or toolbar: context "window" pictures the browser as a person sees it (macOS, headed).`;
}

/* @invariant A SIZED CAPTURE NAMES THE ASKED SIZE, THE PIXEL SIZE AND THE
 * RATIO BETWEEN THEM TOGETHER. A 272 x 160 capture answered 544 x 320 on a
 * Retina display and said nothing of the display's pixel ratio (ledger
 * 1535), so the agent could not tell a doubled picture from a wrong one. The
 * ratio is read off the image against the CSS size that was asked, and is
 * left out when width and height disagree on it, as a crop clamped by the
 * page does.
 */
function askedRatio(asked: CaptureSize, size: { width: number; height: number }): { asked: { width: number; height: number }; devicePixelRatio: number } | null {
  if (!asked.width || !asked.height) return null;

  const across = size.width / asked.width;
  const down = size.height / asked.height;
  if (Math.abs(across - down) > 0.02) return null;

  return { asked: { width: asked.width, height: asked.height }, devicePixelRatio: Math.round(across * 100) / 100 };
}

/* @invariant A BROWSER CAPTURE IS FILED FLAT, NUMBERED PER SURFACE, AND
 * NAMES THE BROWSER THAT MADE IT. The file lands in captures/<browser>/ as
 * <context>-NN.png with its alpha flattened, so the folder is already what
 * sync-captures accepts, and captures.json beside it records the live
 * browser's name and version and the file's surface, which is what the build
 * page says under the image; the hint names the file, the browser and the
 * surface, and the one call that sends the folder. */
function capturedForBrowser(
  args: Args,
  browser: CaptureBrowser,
  context: string,
  png: Buffer,
  url: string,
  transport: string,
  warnings: Array<string | null>,
  capturedIn: CapturedIn | null,
  targetId?: string,
  sessionBrowser: string = browser,
  measured?: { capture: DevtoolsCapture | PageFrameCapture },
): string {
  const flat = flattenPngAlpha(png);
  if ("problem" in flat) return refuse("capture-failed", "E_CAPTURE_FAILED", `The browser answered ${flat.problem} for ${url}, which this tool cannot flatten for a browser capture.`);

  const file = nextCapturePath(args.projectPath, browser, context);
  const surface = surfaceOfContext(context);

  writeStoreFile(file, flat.png);

  const index = recordCapture(args.projectPath, browser, { file: path.basename(file), surface, width: flat.width, height: flat.height, capturedAt: new Date().toISOString() }, capturedIn);
  const made = majorVersion(capturedIn) || majorVersion(index.capturedIn);
  const inline = attachAnswerImage(flat.png);
  const notes = [...warnings, inline ? null : tooLargeToInlineSentence(flat.png.length), capturedIn ? null : `The ${sessionBrowser} session did not answer its version, so ${capturesFolder(browser)}/captures.json ${index.capturedIn ? "keeps the browser it recorded before" : "records no capturedIn"}; the build page then says the browser without a version.`];

  return envelope({
    ok: true,
    command: COMMAND,
    status: "captured",
    value: {
      browser: sessionBrowser,
      context,
      url,
      ...(targetId ? { targetId } : {}),
      browserCapture: true,
      surface,
      path: file,
      width: flat.width,
      height: flat.height,
      bytes: flat.png.length,
      inline,
      ...(inline ? {} : { tooLargeToInline: true }),
      ...(index.capturedIn ? { capturedIn: index.capturedIn } : {}),
      folder: capturesFolder(browser),
      transport,
      ...measured,
    },
    warnings: notes,
    hint: `${file} (${flat.width} x ${flat.height} pixels) is the ${context} as captured in ${made || (captureSetOf(sessionBrowser)?.name ?? browserDisplayName(browser))}. ${syncCapturesDoor(browser)}`,
  });
}

const storeChoiceOf = (args: Args): StoreChoice | null => (isStoreChoice(args.store) ? args.store : null);

const FRAME_NOT_ALONE = /top-level targets/i;
const FRAME_PAINT_PAUSE_MS = 250;

function frameRefusal(url: string, why: string, value?: unknown): string {
  return refuse(
    "frame-not-capturable",
    "E_SURFACE_NOT_CAPTURABLE",
    `${url} is a frame inside another page (a DevTools panel is one), and the browser pictures only whole pages: ${why}. No image was made, and the same call will answer the same.`,
    `Pass the targetId of the page that holds the frame (for a DevTools panel, the devtoolsTargetId extension_open answered), or open ${url} in a tab of its own with extension_open {url} and capture that tab.`,
    value,
  );
}

/* @invariant A FRAME IS CAPTURED THROUGH THE PAGE THAT HOLDS IT (ledger
 * 1699). Page.captureScreenshot runs only on top-level targets, so a
 * DevTools panel's iframe target answered a raw CDP error with a "retry"
 * hint that could never work. A holder that is a DevTools front end is
 * captured whole and the frame cut out locally by captureDevtools, whether
 * or not the frame is this project's panel (ledger 1823: no clip is sent to
 * a DevTools front end); any other holder named by the frame's parentId is
 * captured whole and cut by capturePageFrame (ledger 1826). With no holder,
 * or at a store size, the answer is a named refusal with no retry advice. */
async function captureFrame(args: Args, browser: string, context: string, port: number, target: PageTarget, warning: string | null, timeoutMs: number, inFront: boolean): Promise<string> {
  if (storeChoiceOf(args)) return frameRefusal(target.url, "a frame cannot be laid out at a store's screenshot size");
  if (!target.parentId) return frameRefusal(target.url, "the browser did not say which page holds it");

  const shot = inFront ? await captureDevtools(port, target.parentId, {}, args, timeoutMs, target.targetId) : await capturePageFrame(port, target.url, target.targetId, target.parentId, timeoutMs);
  if ("refusal" in shot) return shot.refusal;
  if ("unanswered" in shot && shot.unanswered) return devtoolsCaptureUnanswered(target.url, target.parentId, shot.capture, evalReachable(args.projectPath, browser));

  const measured = { capture: shot.capture };
  const outcome = shot.outcome;
  if (!outcome.ok && !outcome.timedOut) return frameRefusal(target.url, `capturing it through the page that holds it (targetId ${target.parentId}) failed: ${outcome.message}`, measured);

  if (!("dockSide" in shot.capture)) {
    const page = "page" in shot ? shot.page : { hidden: false, scroll: null, firstBlank: false };
    const partial = shot.capture.clip?.partial ? partialFrameSentence(shot.capture.clip, target.parentId, page.hidden, page.scroll) : null;
    const frame = `${target.url} is a frame, so this is the area it fills in the page that holds it (targetId ${target.parentId}), as the person sees it there.`;
    const pause = ruleDuration(FRAME_PAINT_PAUSE_MS, { sentence: true });
    const again = shot.capture.steps.length > 1 && page.firstBlank ? `, and so was a second capture ${pause} after the first` : "";
    const blank = shot.capture.blankSuspected ? `Every pixel of this picture is one color${again}: a frame that just came into view may not have painted yet, or the frame may truly be one color. Call extension_screenshot again, or read the frame with extension_inspect {targetId: "${target.targetId}"}.` : null;
    const [before, after] = [shot.capture.box, shot.capture.boxAfter];
    const moved = before && after
      ? `The frame's box moved while the capture ran (x ${before.x}, y ${before.y}, ${before.width} x ${before.height} before, x ${after.x}, y ${after.y}, ${after.width} x ${after.height} after${shot.capture.steps.length > 1 ? `, read again after a second capture ${pause} after the first` : ""}): the page was still moving, as a scroll that is still settling does, so this picture is cut at the box as last read and may be shifted. Call extension_screenshot again to cut the frame once the page is still.`
      : null;

    return captured(args, browser, context, outcome, target.url, "cdp", [blank, moved, partial, warning, frame], target.targetId, undefined, undefined, null, null, measured);
  }

  const devtools = shot.capture;
  const partial = devtools.clip?.partial ? partialClipSentence(devtools.clip, target.parentId) : null;
  const whole = "whole" in shot && shot.whole ? `${shot.whole}, so this picture is the whole DevTools window (targetId ${target.parentId}), not the panel alone.` : null;

  return captured(args, browser, context, outcome, target.url, "cdp", [...retriedSentences(devtools), partial, whole, warning], target.targetId, undefined, undefined, null, null, measured);
}

const DEVTOOLS_CAPTURE_BUDGET_MS = 8_000;
const DOCK_SIDE_EXPRESSION = "import('./ui/legacy/legacy.js').then((m) => m.DockController.DockController.instance().dockSide())";

const isDevtoolsFront = (target: PageTarget): boolean => target.type === "page" && target.url.startsWith("devtools://");

type CaptureStepName = "capture" | "capture-again";

interface CaptureStep {
  step: CaptureStepName;
  ms: number;
  outcome: "captured" | "timed-out" | "failed" | "out-of-view";
}

interface CaptureClip {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  zoom?: number;
  whole: { width: number; height: number };
  at: { x: number; y: number };
  image: { width: number; height: number };
  partial?: true;
}

interface DevtoolsCapture {
  dockSide: string | null;
  readMs: number;
  steps: CaptureStep[];
  totalMs: number;
  windowTargetId?: string;
  clip?: CaptureClip;
  blankSuspected?: true;
  boxAfter?: { x: number; y: number; width: number; height: number };
}

interface DevtoolsShot {
  outcome: CaptureOutcome;
  capture: DevtoolsCapture;
  unanswered: boolean;
  whole?: string;
}

const stepOutcome = (outcome: CaptureOutcome): CaptureStep["outcome"] => (outcome.ok ? "captured" : outcome.timedOut ? "timed-out" : "failed");

const HOLDER_READ_MS = 1_000;
const BOX_CHECK_MS = 250;
const DEVTOOLS_FIRST_CAPTURE_MS = 1_500;

const round2 = (n: number): number => Math.round(n * 100) / 100;

function inDips(box: Clip, zoom: number): Clip {
  return { x: box.x * zoom, y: box.y * zoom, width: box.width * zoom, height: box.height * zoom, scale: 1 };
}

type PanelCut = { png: Buffer; clip: CaptureClip; blank: boolean } | { why: string; view?: CssViewport };

const PANEL_WORDS = { holder: "The DevTools window", part: "panel" };
const PAGE_FRAME_WORDS = { holder: "the page that holds it", part: "frame" };

function cutPanel(png: Buffer, box: Clip, held: HolderRead, zoom: number | null, words = PANEL_WORDS): PanelCut {
  const image = decodeRgb(png);
  if (!image) return { why: `${words.holder} answered a picture this tool cannot decode to cut the ${words.part} out` };

  const toDips = zoom ?? 1;
  const scale = held.viewport ? image.width / (held.viewport.width * toDips) : held.scale !== null ? held.scale / toDips : null;
  if (!scale) return { why: `${words.holder} did not say its size, so the ${words.part}'s box could not be scaled to its picture` };

  const dips = inDips(box, toDips);
  const [startX, startY] = [Math.round(dips.x * scale), Math.round(dips.y * scale)];
  const edges = [startX, startY, startX + Math.round(dips.width * scale), startY + Math.round(dips.height * scale)];
  const [left, top, right, bottom] = edges.map((n, i) => Math.min(Math.max(n, 0), i % 2 ? image.height : image.width)) as [number, number, number, number];
  if (right <= left || bottom <= top) return { why: `The ${words.part}'s box lies outside the picture of ${words.holder}`, view: { width: image.width / scale / toDips, height: image.height / scale / toDips } };

  const partial = edges[0]! < -1 || edges[1]! < -1 || edges[2]! > image.width + 1 || edges[3]! > image.height + 1;
  const rgb = cropRgb(image, { x: left, y: top, width: right - left, height: bottom - top });
  const clip: CaptureClip = {
    x: round2(dips.x),
    y: round2(dips.y),
    width: round2(dips.width),
    height: round2(dips.height),
    scale: round2(scale),
    ...(zoom ? { zoom: round2(zoom) } : {}),
    whole: { width: image.width, height: image.height },
    at: { x: left, y: top },
    image: { width: right - left, height: bottom - top },
    ...(partial ? { partial: true as const } : {}),
  };

  return { png: encodeRgb(right - left, bottom - top, rgb), clip, blank: oneColorRgb(rgb) };
}

const sameBox = (a: Clip, b: Clip): boolean => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;

function retriedSentences(capture: DevtoolsCapture): Array<string | null> {
  const blank = capture.blankSuspected
    ? "Every pixel of this picture is one color: the first try timed out and the second try pictured the panel before it painted, not its content, so read nothing from it. Call extension_screenshot again, or read the panel with extension_dom_snapshot {context: \"devtools\"}."
    : null;
  const box = capture.boxAfter;
  const moved =
    box && capture.clip
      ? `The panel's box moved while the capture ran (x ${capture.clip.x}, y ${capture.clip.y}, ${capture.clip.width} x ${capture.clip.height} before, x ${box.x}, y ${box.y}, ${box.width} x ${box.height} after, with no resize asked), so this picture may show another area than the panel: call extension_screenshot again to cut the box as it is now.`
      : null;

  return [blank, moved];
}

function partialClipSentence(clip: CaptureClip, frontId: string): string {
  return `The panel's box (${clip.width} x ${clip.height} at x ${clip.x}, y ${clip.y} in device independent pixels, ${clip.scale} pixels each) reaches past the DevTools window's ${clip.whole.width} x ${clip.whole.height} pixel picture, so the cut was clamped to ${clip.image.width} x ${clip.image.height} and shows only the part of the panel inside the window: a heading or list missing from it is missing from the picture, not from the panel. value.capture.clip records both sizes. Call extension_screenshot again if the window was being resized, or pass targetId ${frontId} to picture the whole DevTools window.`;
}

interface PageFrameCapture {
  pageTargetId: string;
  readMs: number;
  steps: CaptureStep[];
  totalMs: number;
  clip?: CaptureClip;
  blankSuspected?: true;
  box?: Rect;
  boxAfter?: Rect;
  viewport?: CssViewport;
  scroll?: PageScroll;
}

type Rect = { x: number; y: number; width: number; height: number };
type PageScroll = { x: number; y: number; maxX: number; maxY: number };

const PAGE_VIEW_EXPRESSION =
  "((e) => [innerWidth, innerHeight, document.visibilityState, scrollX, scrollY, e ? e.scrollWidth - e.clientWidth : null, e ? e.scrollHeight - e.clientHeight : null])(document.scrollingElement)";

function innerSizeOf(value: unknown): CssViewport | null {
  if (!Array.isArray(value) || value.length < 2) return null;

  const [width, height] = value as unknown[];

  return typeof width === "number" && typeof height === "number" && width > 0 && height > 0 ? { width, height } : null;
}

function centeringScroll(box: Rect, view: CssViewport): { x: number; y: number } {
  return { x: Math.round(box.x + box.width / 2 - view.width / 2), y: Math.round(box.y + box.height / 2 - view.height / 2) };
}

function scrollOf(value: unknown): PageScroll | null {
  if (!Array.isArray(value)) return null;

  const [x, y, maxX, maxY] = value.slice(3, 7) as unknown[];
  const read = [x, y, maxX, maxY].every((n) => typeof n === "number" && Number.isFinite(n));

  return read ? { x: x as number, y: y as number, maxX: Math.max(maxX as number, 0), maxY: Math.max(maxY as number, 0) } : null;
}

const within = (want: number, at: number, max: number): number => (want > 0 ? Math.min(want, Math.max(Math.floor(max - at), 0)) : Math.max(want, -Math.floor(Math.max(at, 0))));

const clampedScroll = (by: { x: number; y: number }, scroll: PageScroll): { x: number; y: number } => ({ x: within(by.x, scroll.x, scroll.maxX), y: within(by.y, scroll.y, scroll.maxY) });

const shifted = (a: Rect, b: Rect, scale: number): boolean => [a.x - b.x, a.y - b.y, a.width - b.width, a.height - b.height].some((d) => Math.abs(d) * scale > 0.5);

const rect2 = (box: Rect): Rect => ({ x: round2(box.x), y: round2(box.y), width: round2(box.width), height: round2(box.height) });

const pageHiddenIn = (value: unknown): boolean => Array.isArray(value) && value[2] === "hidden";

const outOfView = (box: Rect, view: CssViewport): boolean => box.x >= view.width || box.y >= view.height || box.x + box.width <= 0 || box.y + box.height <= 0;

function scrollAdvice(pageId: string, box: Rect, view: CssViewport, hidden: boolean, page: PageScroll | null = null): string {
  const centered = centeringScroll(box, view);
  const by = page ? clampedScroll(centered, page) : centered;
  const there = { ...box, x: box.x - by.x, y: box.y - by.y };

  if (page && outOfView(there, view)) {
    return `the page can scroll only to scrollX ${page.maxX}, scrollY ${page.maxY} (it is at ${round2(page.x)}, ${round2(page.y)}), and even its end leaves the frame outside its viewport, so no scroll of the page brings the frame into view: the frame may sit inside an element that scrolls on its own. Scroll that element, for example by calling scrollIntoView() on the frame's element with extension_eval {targetId: "${pageId}"} (a session started with allowEval: true), then call extension_screenshot again. This tool never scrolls the page itself`;
  }

  const whole = there.x >= 0 && there.y >= 0 && there.x + there.width <= view.width && there.y + there.height <= view.height;
  const effect = by.x === centered.x && by.y === centered.y ? "so the frame's center meets the viewport's" : `as far as it can go toward the frame (it cannot scroll far enough to center it), which brings ${whole ? "the whole frame" : "part of the frame"} into view`;
  const scroll = `extension_eval {targetId: "${pageId}", expression: "scrollBy(${by.x}, ${by.y})"} (a session started with allowEval: true) scrolls the page ${effect}`;

  if (hidden) return `${scroll}; no wheel scroll is offered, since the page reports document.visibilityState "hidden" and the browser does not deliver wheel events to a hidden page. Then call extension_screenshot again. This tool never scrolls the page itself`;

  return `${scroll}, or extension_element_act {action: "scroll", targetId: "${pageId}", x: ${Math.round(view.width / 2)}, y: ${Math.round(view.height / 2)}, deltaX: ${by.x}, deltaY: ${by.y}} sends that scroll as a trusted wheel; then call extension_screenshot again. This tool never scrolls the page itself`;
}

function partialFrameSentence(clip: CaptureClip, pageId: string, hidden: boolean, page: PageScroll | null): string {
  const view = { width: Math.round(clip.whole.width / clip.scale), height: Math.round(clip.whole.height / clip.scale) };

  return `The frame's box (${clip.width} x ${clip.height} at x ${clip.x}, y ${clip.y} in CSS pixels of the viewport of the page that holds it, ${clip.scale} pixels each) reaches past that page's ${view.width} x ${view.height} viewport, so the cut was clamped to ${clip.image.width} x ${clip.image.height} pixels and shows only the part of the frame in view: content missing from it may be missing from the picture, not from the frame. value.capture.clip records both sizes. ${scrollAdvice(pageId, clip, view, hidden, page)}.`;
}

function frameOutOfView(url: string, pageId: string, box: Clip, view: CssViewport, capture: PageFrameCapture, hidden: boolean, page: PageScroll | null): string {
  return refuse(
    "frame-out-of-view",
    "E_SURFACE_NOT_CAPTURABLE",
    `${url} is a frame whose box (${round2(box.width)} x ${round2(box.height)} at x ${round2(box.x)}, y ${round2(box.y)} in CSS pixels) lies wholly outside the ${round2(view.width)} x ${round2(view.height)} viewport of the page that holds it (targetId ${pageId}). A picture of that page shows only its viewport, so no image was made rather than one of an area the frame does not fill there.`,
    `Scroll the frame into view: ${scrollAdvice(pageId, box, view, hidden, page)}.`,
    { capture: { ...capture, box: rect2(box), viewport: { width: round2(view.width), height: round2(view.height) }, ...(page ? { scroll: page } : {}) } },
  );
}

/* @invariant A FRAME IN AN ORDINARY PAGE IS CUT OUT OF A WHOLE CAPTURE OF
 * THAT PAGE'S VIEWPORT, NEVER CLIPPED BY THE BROWSER (ledger 1826). The
 * frame owner's DOM.getBoxModel content quad is in CSS pixels of the page's
 * viewport, scroll already applied (inspector_highlight.cc FrameQuadToViewport),
 * while a Page.captureScreenshot clip is a document offset: the renderer
 * translates by minus the clip's position plus the scroll offset
 * (dev_tools_emulator.cc ApplyViewportOverride), so the box sent as a clip
 * pictured the area scrollY above the frame, and a frame below the fold came
 * back as a blank picture marked captured. No clip is sent; the page is
 * captured as shown, which is also viewport-relative, and the box is cut out
 * at the picture's pixels per CSS pixel: its width over innerWidth, read
 * before the capture on its own connection, as both include the scrollbars;
 * else over cssVisualViewport.clientWidth; else devicePixelRatio. The cut
 * starts at the box's start times that scale, rounded to the nearest pixel,
 * and is its size times that scale, rounded the same way (ledger 1832): a
 * frame's own layer is snapped to whole device pixels, so a 400 x 300 frame
 * at y 420.75 and scale 2 is 800 x 600, where an outward rounding cut 601
 * rows, the first a row of the holder's border. A box
 * partly outside the viewport is clamped and answered with
 * value.capture.clip.partial and a warning; a box wholly outside it is
 * refused as frame-out-of-view with the scroll that centers it, since this
 * tool never scrolls a page; that is decided from the box and the viewport
 * read before the capture, so no capture runs and value.capture.steps is
 * empty (ledger 1831), and a box whose cut rounds to nothing is refused after
 * its capture with the step named out-of-view. The same evaluate reads the
 * page's document.visibilityState: on a hidden page the scroll hint names the
 * extension_eval form alone, as the browser delivers no wheel event to a
 * hidden page and extension_element_act's scroll refuses there with
 * E_PAGE_HIDDEN (ledger 1831). Every cut is checked for one color, a scan of
 * the bytes cutPanel already decoded for the cut, so the check costs no
 * decode (ledger 1830: right after a scroll brought an out-of-process frame
 * into view, one capture in three came back a flat dark cut marked captured
 * and a capture 3s later held the frame). A one-color cut is not answered as
 * a plain capture: after FRAME_PAINT_PAUSE_MS on outcomeClock, if the
 * caller's timeout leaves more than that, the page is captured once more
 * and cut at the same box; a cut that is not one color is answered with
 * both steps, and one that still is (a frame can truly be one color), or no
 * second capture, sets value.capture.blankSuspected and a first warning.
 * value.capture names the holding page, the cut, each step and the total. The box of a frame inside a scrolled frame is the
 * same viewport rectangle, not clipped by the middle frame (to be checked
 * headed).
 * The scroll a hint names never passes the page's end (ledger 1838: a hinted
 * wheel of deltaY 1124 on a page that could scroll 934.5 further overshot,
 * and the capture right after it came back about 8 device pixels off with no
 * flag). The same single evaluate reads scrollX, scrollY and, off
 * document.scrollingElement, scrollWidth - clientWidth and scrollHeight -
 * clientHeight: the page's scroll range, measured against the viewport
 * without its scrollbars as the browser measures it (innerWidth and
 * innerHeight include them). The centering delta is clamped into that range
 * in whole pixels that stop short of either end; a clamped hint says it brings the whole
 * frame, or part of it, into view, not that it centers it, and when even the
 * page's end leaves the frame wholly outside the viewport no page scroll is
 * offered, only scrolling the element that holds the frame. The hidden-page
 * rule of 1831 holds for every form. A cut is answered as a plain capture only
 * when the frame's box read again after the picture (readHolder with no
 * expression, the read captureDevtools uses for boxAfter, measured elsewhere
 * at 2 to 10 ms) is within half a device pixel of the box it was cut at:
 * that read is the one cost a healthy capture pays, and it adds no warning.
 * A one-color cut or a moved box share the one extra capture a call may make:
 * after FRAME_PAINT_PAUSE_MS, if the timeout leaves more than that, the page
 * is captured again, cut at the latest box and its box read once more. A box
 * that still moved is answered cut at the box as last read, with
 * value.capture.box, value.capture.boxAfter and a warning that the page was
 * still moving, never as a plain capture; a read that does not answer flags
 * nothing, as in captureDevtools. Whether the box read sees an elastic
 * overscroll on macOS is to be checked headed: in 1838 scrollY held still
 * through the bounce, so the clamp is the fix for that case. */
async function capturePageFrame(
  port: number,
  url: string,
  frameId: string,
  pageId: string,
  timeoutMs: number,
): Promise<{ outcome: CaptureOutcome; capture: PageFrameCapture; page: { hidden: boolean; scroll: PageScroll | null; firstBlank: boolean } } | { refusal: string }> {
  const started = outcomeClock.now();
  const held = await readHolder(port, pageId, { expressions: [PAGE_VIEW_EXPRESSION], frameId, boundMs: Math.min(timeoutMs, HOLDER_READ_MS) });
  const readMs = outcomeClock.now() - started;
  const first = held.clip;
  if (!first) return { refusal: frameRefusal(url, `the page that holds it (targetId ${pageId}) did not say where the frame sits, so there is no area to picture`) };

  const hidden = pageHiddenIn(held.values[0]);
  const scroll = scrollOf(held.values[0]);
  const viewport = innerSizeOf(held.values[0]) ?? held.viewport;
  const steps: CaptureStep[] = [];
  if (viewport && outOfView(first, viewport)) return { refusal: frameOutOfView(url, pageId, first, viewport, { pageTargetId: pageId, readMs, steps, totalMs: readMs }, hidden, scroll) };

  const left = (): number => timeoutMs - (outcomeClock.now() - started);
  const cutAt = (outcome: CaptureOutcome, box: Clip): PanelCut | null => (outcome.ok ? cutPanel(outcome.png, box, { ...held, zoom: null, viewport }, null, PAGE_FRAME_WORDS) : null);
  const reread = async (): Promise<Clip | null> => (left() > 0 ? (await readHolder(port, pageId, { expressions: [], frameId, boundMs: Math.min(HOLDER_READ_MS, left()) })).clip : null);

  const shoot = async (step: CaptureStepName, box: Clip): Promise<{ outcome: CaptureOutcome; cut: PanelCut | null }> => {
    const at = outcomeClock.now();
    const outcome = await captureCdpTarget(port, pageId, {}, Math.max(left(), 1));
    steps.push({ step, ms: outcomeClock.now() - at, outcome: stepOutcome(outcome) });

    return { outcome, cut: cutAt(outcome, box) };
  };

  let { outcome, cut } = await shoot("capture", first);
  const firstBlank = cut !== null && "png" in cut && cut.blank;
  const pixels = cut && "png" in cut ? cut.clip.scale : (held.scale ?? 1);
  const moved = (after: Clip | null, before: Clip): after is Clip => after !== null && shifted(after, before, pixels);
  let before = first;
  let after = cut && "png" in cut ? await reread() : null;

  if (cut && "png" in cut && (firstBlank || moved(after, before)) && left() > FRAME_PAINT_PAUSE_MS) {
    await outcomeClock.sleep(FRAME_PAINT_PAUSE_MS);
    const at = moved(after, before) ? after : before;
    const again = await shoot("capture-again", at);
    if (again.cut && "png" in again.cut) ({ outcome, cut, before, after } = { ...again, before: at, after: await reread() });
  }

  const still = moved(after, before) ? after : null;
  const recut = still ? cutAt(outcome, still) : null;
  if (recut && "png" in recut) cut = recut;

  const blank = cut && "png" in cut && cut.blank;
  const capture: PageFrameCapture = {
    pageTargetId: pageId,
    readMs,
    steps,
    totalMs: outcomeClock.now() - started,
    ...(cut && "png" in cut ? { clip: cut.clip } : {}),
    ...(blank ? { blankSuspected: true as const } : {}),
    ...(still ? { box: rect2(before), boxAfter: rect2(still) } : {}),
  };

  if (cut && "why" in cut) {
    const measured = { ...capture, steps: cut.view ? steps.map((s) => ({ ...s, outcome: "out-of-view" as const })) : steps };

    return { refusal: cut.view ? frameOutOfView(url, pageId, first, cut.view, measured, hidden, scroll) : frameRefusal(url, cut.why, { capture: measured }) };
  }

  return { outcome: cut && "png" in cut ? { ok: true, png: cut.png } : outcome, capture, page: { hidden, scroll, firstBlank } };
}

/* @invariant A DEVTOOLS CAPTURE IS A MEASURED LADDER INSIDE ONE BUDGET, NEVER
 * THE BLANK-TAB RESCUE, AND EVERY ANSWER CARRIES ITS MEASUREMENTS (ledgers
 * 1804, 1812). Showing a blank tab would hide a docked DevTools with its
 * tab. Why DevTools sometimes leaves Page.captureScreenshot unanswered is
 * not known: on one headed Chrome it went unanswered with Chrome frontmost
 * and answered in about 4s behind Finder, so no window-state cause is
 * claimed, and the 2s single try of 1804 was shorter than a capture that
 * succeeded. The budget is DEVTOOLS_CAPTURE_BUDGET_MS unless the call names
 * a timeout, which is spent as given: first the holder read, then a first try
 * bounded to DEVTOOLS_FIRST_CAPTURE_MS, then, on a timeout, a second try on a
 * fresh connection with what is left. The holder read (scale, the panel's
 * box, the dock side) runs on its own connection, bounded to HOLDER_READ_MS,
 * and ends before the first try starts: no read runs beside a capture, and
 * none carries a user gesture (ledger 1816). value.capture.readMs is its
 * duration, apart from the steps. Page.bringToFront is not a step: this
 * package uses it to raise the browser window in front of the person's apps,
 * and a capture never takes the person's focus; no command on this path
 * activates a target, creates one or moves a window. The package has no capture mode other
 * than fromSurface: true, so there is no third step. value.capture names the
 * dock side, each step's measured duration and outcome, and the total.
 * A panel's rectangle is read once, before the tries, on its own connection,
 * and the picture of either step is cut to that same rectangle (ledger 1815:
 * a second step that read the box again answered a cropped, shifted panel
 * as captured).
 * No clip is ever sent to Page.captureScreenshot on this path (ledger 1823:
 * a clipped capture of the docked front end stalled about 2 in 10 with the
 * session browser in front and left the front end laid out at the clip's
 * size, while the same front end captured whole answered in 32 to 60 ms and
 * never stalled). Each step captures the whole front end, and the panel is
 * cut out of the decoded picture here and encoded again as 8-bit RGB.
 * The box DOM.getBoxModel answers is in the front end's CSS pixels; times
 * cssVisualViewport.zoom from Page.getLayoutMetrics (the DevTools zoom, CSS
 * to DIP) it is in device independent pixels (ledger 1819). The picture's
 * pixels per DIP are read off the picture got, its width over the front
 * end's width in DIPs (cssVisualViewport.clientWidth times that zoom, from
 * the same Page.getLayoutMetrics answer as the zoom, so both describe one
 * layout), never assumed; devicePixelRatio over the zoom is used only when
 * that width did not answer. The cut starts at the nearest whole pixel and
 * is the box's size times that scale, rounded to the nearest pixel (ledger
 * 1832, the rule capturePageFrame states; the panels of 1819 and 1823 cut the
 * same under it), and is clamped to the picture; a rectangle that reached more than a pixel
 * past the picture is answered with value.capture.clip.partial and a
 * warning, never as a plain capture. With no box, no size, or a picture
 * that cannot be decoded, the whole DevTools window is answered with a
 * warning saying so, never a refusal.
 * A picture from the second try, after a first try that timed out, is
 * checked before it is answered (ledger 1821: docked right with the browser
 * in front, the second try answered the panel's background color alone as
 * captured). A first try's cut is not flagged though its one-color scan is
 * free (ledger 1830): no first-try blank was measured here, and with no
 * second capture to confirm it, a panel that truly is one color would get
 * the warning. Every pixel of the cut one color (of the whole picture when
 * there is no cut), or a picture that cannot be decoded, sets
 * value.capture.blankSuspected and a first warning; the panel's box is
 * read again after that picture, and a box that moved is named in
 * value.capture.boxAfter with a warning, never a plain capture.
 */
async function captureDevtools(port: number, frontId: string, size: CaptureSize, args: Args, timeoutMs: number, frameId?: string): Promise<DevtoolsShot> {
  const budgetMs = args.timeout === undefined ? Math.min(timeoutMs, DEVTOOLS_CAPTURE_BUDGET_MS) : timeoutMs;
  const started = outcomeClock.now();
  const held = await readHolder(port, frontId, { expressions: [DOCK_SIDE_EXPRESSION], frameId, boundMs: Math.min(budgetMs, HOLDER_READ_MS) });
  const readMs = outcomeClock.now() - started;
  const dockSide = typeof held.values[0] === "string" && held.values[0] ? held.values[0] : null;
  const steps: CaptureStep[] = [];
  const zoom = held.zoom !== null && Math.abs(held.zoom - 1) > 0.001 ? held.zoom : null;

  const attempt = async (step: CaptureStepName, boundMs: number): Promise<CaptureOutcome> => {
    const at = outcomeClock.now();
    const outcome = await captureCdpTarget(port, frontId, size, boundMs);
    steps.push({ step, ms: outcomeClock.now() - at, outcome: stepOutcome(outcome) });

    return outcome;
  };

  const firstMs = Math.max(0, Math.min(DEVTOOLS_FIRST_CAPTURE_MS, budgetMs - readMs));
  let outcome = await attempt("capture", firstMs);
  const restMs = budgetMs - (outcomeClock.now() - started);
  if (!outcome.ok && outcome.timedOut && restMs > 0) outcome = await attempt("capture-again", restMs);

  const cut: PanelCut | null = outcome.ok && frameId ? (held.clip ? cutPanel(outcome.png, held.clip, held, zoom) : { why: "The DevTools window did not say where the panel sits in it" }) : null;
  const panel = cut && "png" in cut ? cut : null;
  const clip = panel?.clip;
  const retried = outcome.ok && steps.length > 1;
  const blank = outcome.ok && retried && (panel ? panel.blank : oneColor(outcome.png) !== false);
  const after = retried && frameId && held.clip ? (await readHolder(port, frontId, { expressions: [], frameId, boundMs: Math.min(HOLDER_READ_MS, Math.max(BOX_CHECK_MS, budgetMs - (outcomeClock.now() - started))) })).clip : null;
  const moved = after && held.clip && !sameBox(after, held.clip) ? { x: round2(after.x), y: round2(after.y), width: round2(after.width), height: round2(after.height) } : null;
  const capture = {
    dockSide,
    readMs,
    steps,
    totalMs: outcomeClock.now() - started,
    ...(frameId ? { windowTargetId: frontId } : {}),
    ...(clip ? { clip } : {}),
    ...(blank ? { blankSuspected: true as const } : {}),
    ...(moved ? { boxAfter: moved } : {}),
  };

  return { outcome: panel ? { ok: true, png: panel.png } : outcome, capture, unanswered: !outcome.ok && outcome.timedOut === true, ...(cut && "why" in cut ? { whole: cut.why } : {}) };
}

function dockWords(dock: string | null): string {
  if (dock === "undocked") return "DevTools, undocked in a window of its own,";

  return dock ? `DevTools, docked to the ${dock} of the inspected tab,` : "DevTools, whose dock side did not answer,";
}

function triesWords(capture: DevtoolsCapture): string {
  const tries = capture.steps.map((s) => `${s.step === "capture" ? "a first try" : "a second try on a fresh connection"} of ${ruleDuration(s.ms, { sentence: true })}`);

  return tries.join(", then ");
}

function devtoolsCaptureUnanswered(url: string, frontId: string, capture: DevtoolsCapture, evalReach: boolean): string {
  const what = url.startsWith("devtools://") ? `the DevTools window (targetId ${frontId})` : `${url}, the DevTools panel inside the DevTools window (targetId ${frontId})`;

  return envelope({
    ok: false,
    command: COMMAND,
    status: "devtools-capture-unanswered",
    error: {
      code: "E_DEVTOOLS_CAPTURE_UNANSWERED",
      message: `No image of ${what} was made: ${dockWords(capture.dockSide)} did not answer the capture within ${ruleDuration(capture.totalMs, { sentence: true })} (${triesWords(capture)}). Why a DevTools capture sometimes goes unanswered is not known; value.capture records each try.`,
      retry: "safe",
    },
    value: { capture },
    hint: `extension_dom_snapshot {context: "devtools"}${evalReach ? ' and extension_eval {context: "devtools"} read' : " reads"} the panel without a picture. Calling extension_screenshot again, or with a longer timeout (spent in full on the tries), may capture it; no tool docks or undocks DevTools.`,
  });
}

function captureFailure(outcome: CaptureOutcome & { ok: false }, url: string, behindWindow?: BehindWindow, value?: unknown): string {
  if (FRAME_NOT_ALONE.test(outcome.message)) return frameRefusal(url, "the browser refused to picture the frame on its own");

  const behind = behindWindow?.tried
    ? behindWindow.shown
      ? " This tool already showed a blank tab in the page's window and retried, and the page still did not paint."
      : ` This tool could not show another tab in the page's window to get it painted: ${behindWindow.reason}.`
    : "";
  const windowState = behindWindow?.tried && behindWindow.windowState ? ` (the browser reports its window as ${behindWindow.windowState})` : "";
  const whyNoPaint = ` On a headed session the browser paints a shown tab only while its window is on screen: a window that is minimized, behind another app's window or on another macOS Space does not paint, and this tool cannot see which of those holds the page${windowState}.`;

  return refuse(
    outcome.timedOut ? "capture-timeout" : "capture-failed",
    outcome.timedOut ? "E_CAPTURE_TIMEOUT" : "E_CAPTURE_FAILED",
    /metrics override/i.test(outcome.message)
      ? `${url} is open in a toolbar popup window, which the browser will not resize, so no image at the asked size was made.`
      : `The browser did not hand back an image of ${url}: ${outcome.message}`,
    /metrics override/i.test(outcome.message)
      ? `A toolbar popup window keeps its own size, so width, height and deviceScaleFactor cannot be applied to it. Capture it without them for the popup as it is, or with store and url naming the page it acts on, which draws the popup over that page at the store's size.`
      : outcome.tiled
      ? `Open the page fresh in a tab of its own with extension_open {url: "${url}", newTab: true}, which lays it out at the asked size, and capture that tab.`
      : outcome.timedOut && behindWindow?.tried && !behindWindow.shown && behindWindow.popupWindow
      ? "The page is the toolbar popup the person opened and it did not paint within the budget; it closes when it loses focus. Ask the person to keep it open (click the toolbar icon again if it closed) and retry, or retry with a larger timeout. In a session this server launched, extension_open {surface: \"popup\"} reopens it with Chrome's own toolbar click instead."
      : outcome.timedOut
      ? `The page did not paint within the budget.${behind}${whyNoPaint} This tool never brings a window forward; bring the page's tab forward yourself with extension_open {url, foreground: true} (it reloads the tab in place), or move the window onto the screen you are on, and retry; run the session headless (the default); or retry with a larger timeout, which is spent on the capture in full.`
      : "Confirm the session is ready (extension_wait) and the page is still open, then retry.",
    value,
  );
}

const storeName = (store: ListingStore): string => STORE_SCREENSHOT_SPECS[store].name;
const pixels = (file: StoreFile): string => `${file.path} (${file.width} x ${file.height} pixels)`;

const notClearing = (file: StoreFile): string =>
  `${file.path} does not clear the screenshot row of ${storeName(file.store)}: ${file.reason}. ${storeSizeSentence(file.store).replace(/\.$/, "")}`;

const POPUP_STORE_ROUTE =
  'For a popup, open the real popup on the page it acts on (extension_open {url, foreground: true}, then extension_open {surface: "popup", toolbarClick: true}) and call extension_screenshot {context: "popup", url: "<that page>", store}: the popup is drawn over the page at the store\'s size.';

const SIDE_PANEL_STORE_ROUTE =
  'For a side panel, open the page it acts on (extension_open {url, foreground: true}), open the panel beside it (extension_open {surface: "side-panel"}) and call extension_screenshot {context: "side-panel", url: "<that page>", store}: the panel is drawn docked on the right of the page at the store\'s size.';

const thinStoreRoute = (context: string, popupDocument: boolean): string =>
  popupDocument ? POPUP_STORE_ROUTE : context === "side-panel" ? SIDE_PANEL_STORE_ROUTE : "Capture a view where the extension fills the frame, or a page it acts on, for the listing.";

type UnwrittenSize = Omit<StoreFile, "path">;

function notWrittenSentence(sizes: UnwrittenSize[]): string {
  const groups = new Map<string, UnwrittenSize[]>();

  for (const size of sizes) {
    const key = `${size.width}x${size.height} ${size.reason}`;

    groups.set(key, [...(groups.get(key) ?? []), size]);
  }

  return [...groups.values()]
    .map((group) => {
      const names = group.map((size) => storeName(size.store));
      const named = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

      return `Nothing was written for ${named} (${group[0]!.width} x ${group[0]!.height} pixels): ${group[0]!.reason}.`;
    })
    .join(" ");
}

function underFilled(fill: FrameFill, frame: { width: number; height: number }): string {
  const share = Math.round(fill.fraction * 1000) / 10;

  return `the extension fills ${share}% of the frame (a ${fill.box.width}x${fill.box.height} box in ${frame.width}x${frame.height}), under the tenth a listing screenshot needs to show it`;
}

function storeFilesSentence(files: StoreFile[]): string {
  if (files.length === 1) {
    const file = files[0]!;

    return file.clears ? `${pixels(file)} clears the screenshot row of ${storeName(file.store)}.` : `${pixels(file)}: ${notClearing(file)}.`;
  }

  const listed = files.map((file) => `${pixels(file)} for ${storeName(file.store)}`);
  const joined = `${listed.slice(0, -1).join(", ")} and ${listed[listed.length - 1]}`;
  const failing = files.filter((file) => !file.clears);

  if (!failing.length) return `Wrote ${joined}; each clears that store's screenshot row.`;

  const rest = files.length - failing.length;
  const others = rest ? ` The other ${rest === 1 ? "file clears its" : "files clear their"} store's screenshot row.` : "";

  return `Wrote ${joined}. ${failing.map((file) => `${notClearing(file)}.`).join(" ")}${others}`;
}

/* @invariant A STORE CAPTURE IS MEASURED, NEVER ASSUMED. Chromium renders
 * the preset exactly; Safari's WebDriver answers its window at the
 * display's own pixel ratio, so the file is measured after the capture and
 * a size other than the preset's pixels is said in a warning with the size
 * Safari answered, rather than filed silently as a listing screenshot the
 * store would refuse (the Rebeccat walk made its 2880x1800 files by hand).
 */
/* @invariant A STORE SIZE UNDER MIN_STORE_FILL WRITES NO FILE (ledger
 * 1863). sync-listing sends every .png under store/screenshots/<store>/ on
 * its own, and a side panel laid out as a 1280x800 tab filled 3.9% of the
 * frame yet was filed there as 01.png for four stores. Such a size is named
 * in value.notWritten with its reason, its picture stays inline in the
 * answer, and a call that writes no size answers ok:false with the one route
 * that makes a picture a listing can use. Files already there are never
 * touched.
 */
async function capturedForStores(
  args: Args,
  browser: string,
  context: string,
  family: CaptureFamily,
  shoot: Shooter,
  url: string,
  transport: string,
  warnings: Array<string | null> = [],
  targetId?: string,
  options: StoreShotOptions = { measureFill: false, popupDocument: false },
): Promise<string> {
  const choice = args.store as StoreChoice;
  const plan = capturePlan(choice, family);
  const files: StoreFile[] = [];
  const notWritten: UnwrittenSize[] = [];
  const notes: Array<string | null> = [...warnings];
  let inline = true;

  for (const shot of plan.shots) {
    const outcome = await shoot(shot.preset);
    if (!outcome.ok) return captureFailure(outcome, url);

    const enlarged = enlargedFramesNote(outcome.enlargedFrames);
    if (enlarged && !notes.includes(enlarged)) notes.push(enlarged);

    const flat = flattenPngAlpha(outcome.png);
    if ("problem" in flat) return refuse("capture-failed", "E_CAPTURE_FAILED", `The browser answered ${flat.problem} for ${url}, which this tool cannot flatten for a store listing.`);

    const measured = `${flat.width}x${flat.height}`;
    const expected = expectedPixels(shot.preset);

    if (measured !== expected) {
      notes.push(
        `${browser === "safari" ? "Safari" : browser} answered a ${measured} image for a ${shot.preset.width}x${shot.preset.height} window, not ${expected}: the display's pixel ratio is not ${shot.preset.deviceScaleFactor}, so the file is not at the size the ${shot.stores.join(", ")} preset names.`,
      );
    }

    const alpha = pngHeader(flat.png)?.alpha !== "none";
    const fill = options.measureFill ? frameFill(flat.png) : null;
    const thin = fill && fill.fraction < MIN_STORE_FILL ? { clears: false, reason: underFilled(fill, flat), fill: Math.round(fill.fraction * 1000) / 1000 } : null;

    if (!attachAnswerImage(flat.png)) {
      inline = false;
      notes.push(`The ${shot.stores.join(", ")} picture is ${formatBytes(flat.png.length)}, over the 2.75 MB ceiling for an image carried in the answer, ${thin ? "and it was not written" : "so only its path is answered; open it with your image reader to look at it"}.`);
    }

    for (const store of shot.stores) {
      if (thin) {
        notWritten.push({ store, width: flat.width, height: flat.height, ...thin });
        continue;
      }

      const file = choice === "all" || !args.path ? nextStoreScreenshotPath(args.projectPath, store) : null;
      const written = file ? writeStoreFile(file, flat.png) : writeScreenshot(args.projectPath, browser, context, flat.png, args.path);
      if (!written.ok) return refuse("bad-request", "E_BAD_REQUEST", written.message, written.hint);

      files.push({ store, path: written.file, width: flat.width, height: flat.height, ...clearsStoreRow(store, flat.width, flat.height, alpha) });
    }
  }

  const route = notWritten.length ? thinStoreRoute(context, options.popupDocument) : null;

  if (!files.length && route) {
    const look = `the same call without store writes this view at its own size under dist/extension-js/${browser}/screenshots/ to look at.`;

    if (inline) keepAnswerImagesOnRefusal();

    return envelope({
      ok: false,
      command: COMMAND,
      status: "not-written",
      error: { code: "E_SURFACE_NOT_CAPTURABLE", message: `${notWrittenSentence(notWritten)} A picture that does not clear its store's screenshot row is not left under ${STORE_SCREENSHOTS_DIR}/, where sync-listing picks pictures up on its own.` },
      value: { browser, context, url, ...(targetId ? { targetId } : {}), store: choice, files, notWritten, inline, transport },
      warnings: notes,
      hint: inline ? `${route} The picture is attached to this answer where the client shows images on a refusal, and ${look}` : `${route} Nothing is attached; ${look}`,
    });
  }

  if (route) notes.push(route);

  if (plan.skipped.length) {
    notes.push(`Only the safari file was written: Safari's WebDriver captures its own window at the display's pixel ratio, so ${plan.skipped.join(", ")} were skipped; capture chrome and edge on a Chromium dev session and firefox on a Firefox one.`);
  }

  notes.push(...otherEngineNotes(files.map((file) => file.store), family, browser));

  const single = files.length === 1 ? files[0]! : null;
  const stores = [...new Set(files.map((file) => file.store))];
  const door =
    choice === "all"
      ? `One call per view; extension_submit action:"sync-listing" browsers:[${stores.map((store) => `"${store}"`).join(", ")}] picks each store's files up from store/screenshots/<store>/.`
      : `One call per view; extension_submit action:"sync-listing" browsers:["${choice}"] picks the files up from ${storeScreenshotsFolder(choice)}/.`;
  const hint = `${storeFilesSentence(files)}${notWritten.length ? ` ${notWrittenSentence(notWritten)}` : ""} ${door}`;

  return envelope({
    ok: true,
    command: COMMAND,
    status: "captured",
    value: {
      browser,
      context,
      url,
      ...(targetId ? { targetId } : {}),
      store: choice,
      ...(single ? { path: single.path, width: single.width, height: single.height } : {}),
      files,
      ...(notWritten.length ? { notWritten } : {}),
      inline,
      transport,
    },
    warnings: notes,
    hint,
  });
}

function writeStoreFile(file: string, png: Buffer): { ok: true; file: string } {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png);

  return { ok: true, file };
}

function themeCaptureNotes(projectPath: string, browser: string, url: string): string[] {
  const notes = [newTabNoteFor(projectPath, browser, url)];

  if (projectIsTheme(projectPath, browser)) notes.push(`This capture shows the page only, not the browser window the theme paints. ${NO_FRAME_CAPTURE} extension_theme_verify resolves.`);

  return notes.filter((note): note is string => note !== null);
}

function themeWithNoPage(projectPath: string, browser: string): boolean {
  const read = readBuiltManifest(projectPath, browser);
  const theme = read?.manifest.theme;

  return Boolean(theme) && typeof theme === "object" && Object.keys(SURFACE_MANIFEST_KEYS).every((surface) => surfaceDocument(projectPath, browser, surface) === null);
}

function surfaceDocumentOrRefusal(args: Args, browser: string, context: string): { document: string } | { refusal: string } {
  const document = surfaceDocument(args.projectPath, browser, context);
  if (document) return { document };

  const key = SURFACE_MANIFEST_KEYS[context] ?? context;

  return {
    refusal: refuse(
      "no-surface",
      "E_NO_SURFACE_DOCUMENT",
      `This extension declares no ${context}: nothing in its manifest sets ${key}, so there is no ${context} page to capture.`,
      `To add one, set ${key} in the manifest and rebuild.`,
    ),
  };
}

const EXTENSION_PAGE_URL = /^(?:chrome|moz)-extension:\/\/[^\s/]+\/\S*$/i;
const EXTENSION_PAGE_PATH = /^(?![a-z][a-z\d+.-]*:)[^\s*]+\.html?(?:[?#]\S*)?$/i;

type Chosen<T> = { target: T; warning: string | null };

function chooseTarget<T>(
  matches: T[],
  wanted: string,
  ref: (t: T) => TargetRef,
  family: TargetFamily,
  options: { rank?: (a: T, b: T) => number; prefer?: (t: T) => boolean } = {},
): Chosen<T> | string {
  const pick = pickTarget(matches, ref, options.rank);

  if (pick.kind === "none") {
    const lists = family === "gecko" ? "listTabs: true lists the open tabs" : "listTargets: true lists the open pages";
    const hint = /^[a-z][a-z\d+.-]*:|\s/i.test(wanted)
      ? "Open it first with extension_open (url: this address), then retry. extension_dom_snapshot with listTargets: true lists what is open."
      : EXTENSION_PAGE_PATH.test(wanted)
        ? `It reads as a page of the extension. Open it first with extension_open {url: "${wanted}", newTab: true}, which resolves the path to the extension, then retry. extension_dom_snapshot with ${lists} to pick from.`
        : `It is matched as part of an open tab's url; a full address with its scheme (https://...) is opened and captured by this same call. extension_dom_snapshot with ${lists} to pick from.`;

    return refuse("no-target", "E_NO_TARGET", `No open page matches ${wanted}, so there is nothing to capture.`, hint);
  }

  if (pick.kind === "one") return { target: pick.target, warning: identicalPickWarning(ref(pick.target), pick.others.map(ref), family) };

  const preferred = options.prefer ? pick.candidates.filter(options.prefer) : [];
  if (preferred.length === 1) return { target: preferred[0], warning: null };

  return refuse(
    "ambiguous-target",
    "E_AMBIGUOUS_TARGET",
    `${pick.candidates.length} open pages that show different documents match ${wanted}; refusing to guess which one to capture.`,
    AMBIGUOUS_TARGET_HINT,
    { matchingTargets: pick.candidates.map(ref) },
  );
}

const pageRef = (t: PageTarget): TargetRef => ({ targetId: t.targetId, url: t.url });

const WEB_PAGE = /^(https?|file):/i;

/* @invariant WITH NO URL, ONE WEB PAGE WINS OVER THE BROWSER'S OWN PAGES
 * (ledger 1856). A headed Chrome keeps chrome://extensions open beside the
 * startingUrl, and context "page" with no url refused the two as ambiguous
 * while Firefox captured the selected tab. When every other candidate is a
 * browser page and the web pages show one document, the web page is taken
 * and the answer names the pages left out; browser pages alone, or two web
 * documents, are chosen as before. The element tools pick the one web page
 * the same way (ledger 1774). */
function chooseOpenPage(matches: PageTarget[]): Chosen<PageTarget> | string {
  const web = matches.filter((t) => WEB_PAGE.test(t.url));
  const left = matches.filter((t) => !WEB_PAGE.test(t.url));
  const oneWebPage = new Set(web.map((t) => t.url)).size === 1 && left.length > 0 && left.every((t) => isBrowserPageUrl(t.url));
  if (!oneWebPage) return chooseTarget(matches, "any open tab", pageRef, "chromium");

  const chosen = chooseTarget(web, "any open tab", pageRef, "chromium");
  if (typeof chosen === "string") return chosen;

  const skipped = `No url was passed, so this captured the one web page open, ${chosen.target.url}, and left out the browser's own ${left.length === 1 ? "page" : "pages"} ${left.map((t) => t.url).join(", ")}; pass url to capture ${left.length === 1 ? "it" : "one of those"}.`;

  return { target: chosen.target, warning: [skipped, chosen.warning].filter(Boolean).join(" ") };
}

function storeTargets<T>(args: Args, matches: T[], url: (t: T) => string): T[] | string {
  if (!storeChoiceOf(args)) return matches;

  const sites = matches.filter((t) => !isBrowserPageUrl(url(t)));
  if (sites.length || !matches.length) return sites;

  const why = browserPageStoreRefusal(matches.map(url));

  return refuse("no-target", "E_NO_TARGET", why.message, why.hint);
}

const PAGE_HEIGHT_SCRIPT = "(() => { const e = document.scrollingElement || document.documentElement; return { shown: e.clientHeight, full: e.scrollHeight }; })()";

async function cutPageNote(port: number, target: PageTarget, args: Args): Promise<string | null> {
  if (!isExtensionUrl(target.url) || args.width || args.height) return null;

  const read = await evaluateOnExtensionPage(port, target.targetId, PAGE_HEIGHT_SCRIPT, 1_500).catch(() => null);
  const { shown, full } = (read?.ok && read.value && typeof read.value === "object" ? read.value : {}) as { shown?: unknown; full?: unknown };
  if (typeof shown !== "number" || typeof full !== "number" || shown <= 0 || full <= shown + 1) return null;

  const cut = `The picture is cut: the page is ${full} CSS px tall and its window shows ${shown}.`;
  const whole = full <= 8192 && (await extensionPageKind(port, target.targetId, target.url)) === "tab";

  return whole ? `${cut} Pass targetId "${target.targetId}" and height: ${full} to capture all of it.` : `${cut} extension_dom_snapshot reads the rest.`;
}

interface PopupOverPage {
  popup: PageTarget;
  page: PageTarget;
}

async function toolbarPopupOpen(port: number, projectPath: string, browser: string): Promise<PageTarget | null> {
  const document = surfaceDocument(projectPath, browser, "popup");
  if (!document) return null;

  const extensionId = await resolveExtensionId(projectPath, browser);
  if (!extensionId) return null;

  const read = await readExtensionPageTargets(port, `chrome-extension://${extensionId}/${document}`);
  if ("unreadable" in read) return null;

  for (const candidate of read.targets) if ((await extensionPageKind(port, candidate.targetId, candidate.url)) === "popup-window") return candidate;

  return null;
}

const UNDER_POPUP = {
  what: "toolbar popup",
  drawn: "drawn over",
  alone: "a toolbar popup window cannot be laid out at a store's size on its own",
  hint: 'Open the page the popup acts on with extension_open {url, foreground: true}, open the popup over it with extension_open {surface: "popup", toolbarClick: true}, and retry with url naming that page.',
};

const BESIDE_PANEL = {
  what: "side panel",
  drawn: "sit beside",
  alone: "a side panel laid out alone at a store's size is stretched to a width no person sees",
  hint: 'Open the page the panel acts on with extension_open {url, foreground: true}, open the panel beside it with extension_open {surface: "side-panel"}, and retry with url naming that page.',
};

async function pageUnderPopup(port: number, args: Args, words = UNDER_POPUP): Promise<PageTarget | string> {
  const pages = (await listPageTargets(port).catch(() => [] as PageTarget[])).filter((t) => !isExtensionUrl(t.url));
  const matches = storeTargets(args, args.url ? matchTargetsByUrl(pages, args.url) : pages, (t) => t.url);
  if (typeof matches === "string") return matches;

  if (!matches.length) {
    return refuse(
      "no-target",
      "E_NO_TARGET",
      `The ${words.what} is open, but ${args.url ? `no open tab matches ${args.url}` : "no web page is open"} for it to be ${words.drawn}, so no store frame was made; ${words.alone}.`,
      words.hint,
    );
  }

  const shown = new Set<string>();

  if (matches.length > 1) {
    for (const page of matches) {
      const read = await evaluateOnExtensionPage(port, page.targetId, "document.visibilityState", 1_500).catch(() => null);
      if (read?.ok && read.value === "visible") shown.add(page.targetId);
    }
  }

  const chosen = chooseTarget(matches, args.url ?? `the page ${words === UNDER_POPUP ? "under the popup" : "beside the panel"} (pass url to name it)`, pageRef, "chromium", { prefer: (t) => shown.has(t.targetId) });

  return typeof chosen === "string" ? chosen : chosen.target;
}

async function popupOverPage(port: number, args: Args, browser: string, target: PageTarget): Promise<PopupOverPage | string | null> {
  if (isExtensionUrl(target.url)) {
    if ((await extensionPageKind(port, target.targetId, target.url)) !== "popup-window") return null;

    const page = await pageUnderPopup(port, args);

    return typeof page === "string" ? page : { popup: target, page };
  }

  const popup = await toolbarPopupOpen(port, args.projectPath, browser);

  return popup ? { popup, page: target } : null;
}

async function capturedPopupFrame(args: Args, browser: string, context: string, port: number, over: PopupOverPage, timeoutMs: number, warning: string | null): Promise<string> {
  const session = { projectPath: args.projectPath, browser };
  const popupShot = await captureCdpPage(port, over.popup.targetId, {}, timeoutMs, session);
  if (!popupShot.outcome.ok) return captureFailure(popupShot.outcome, over.popup.url, popupShot.behindWindow);

  const popupPng = popupShot.outcome.png;
  const ratioRead = await evaluateOnExtensionPage(port, over.popup.targetId, "devicePixelRatio", 1_500).catch(() => null);
  const popupRatio = ratioRead?.ok && typeof ratioRead.value === "number" && ratioRead.value > 0 ? ratioRead.value : 1;
  const size = pngDimensions(popupPng);
  const css = size ? `${Math.round(size.width / popupRatio)}x${Math.round(size.height / popupRatio)} CSS px` : "as it is open";

  const shoot: Shooter = async (preset) => {
    const page = (await captureCdpPage(port, over.page.targetId, preset, timeoutMs, session)).outcome;
    if (!page.ok) return page;

    const frame = composePopupFrame(page.png, popupPng, popupRatio, preset.deviceScaleFactor ?? 1);

    return frame ? { ok: true, png: frame.png, ...(page.enlargedFrames ? { enlargedFrames: page.enlargedFrames } : {}) } : { ok: false, message: `the popup's or the page's image could not be read to draw the popup over ${over.page.url}` };
  };

  const note = `The real toolbar popup (${css}) is drawn over ${over.page.url} at its top right, where the toolbar opens it, inside a 1 px gray edge; the page was laid out at the store's size and the popup kept its own size, shrunk only to fit.`;

  return capturedForStores(args, browser, context, "chromium", shoot, over.page.url, "cdp", [warning, note], over.page.targetId);
}

interface PanelBesidePage {
  panel: PageTarget;
  page: PageTarget;
}

function isSidePanelDocument(url: string, document: string | null): boolean {
  return Boolean(document && url.split(/[?#]/)[0]!.endsWith(`/${document}`));
}

async function dockedSidePanel(port: number, projectPath: string, browser: string): Promise<PageTarget | null> {
  const document = surfaceDocument(projectPath, browser, "side-panel");
  if (!document) return null;

  const extensionId = await resolveExtensionId(projectPath, browser);
  if (!extensionId) return null;

  const read = await readExtensionPageTargets(port, `chrome-extension://${extensionId}/${document}`);
  if ("unreadable" in read) return null;

  for (const candidate of read.targets) if (candidate.type === "page" && (await extensionPageKind(port, candidate.targetId, candidate.url)) === "unknown") return candidate;

  return null;
}

/* @invariant AN OPEN SIDE PANEL IS DRAWN BESIDE THE PAGE IN A STORE FRAME
 * (ledger 2035). context side-panel with store draws the panel beside the
 * page named by url, and a page capture with store draws the panel docked
 * there when one is open, as an open toolbar popup is drawn over it. A panel
 * open as a tab copy, not docked, is still drawn at the docked width.
 */
async function panelBesidePage(port: number, args: Args, browser: string, context: string, target: PageTarget): Promise<PanelBesidePage | string | null> {
  if (isExtensionUrl(target.url)) {
    if (context !== "side-panel" && !isSidePanelDocument(target.url, surfaceDocument(args.projectPath, browser, "side-panel"))) return null;

    const page = await pageUnderPopup(port, args, BESIDE_PANEL);

    return typeof page === "string" ? page : { panel: target, page };
  }

  const panel = await dockedSidePanel(port, args.projectPath, browser);

  return panel ? { panel, page: target } : null;
}

async function shownPanelWidth(port: number, panel: PageTarget): Promise<number | null> {
  if ((await extensionPageKind(port, panel.targetId, panel.url)) === "tab") return null;

  const read = await evaluateOnExtensionPage(port, panel.targetId, "innerWidth", 1_500).catch(() => null);

  return read?.ok && typeof read.value === "number" && read.value >= 200 ? Math.round(read.value) : null;
}

async function capturedPanelFrame(args: Args, browser: string, context: string, port: number, beside: PanelBesidePage, timeoutMs: number, warning: string | null): Promise<string> {
  const session = { projectPath: args.projectPath, browser };
  const shown = await shownPanelWidth(port, beside.panel);
  const width = shown && shown <= 640 ? shown : SIDE_PANEL_CSS_WIDTH;

  const shoot: Shooter = async (preset) => {
    const height = preset.height ?? 800;
    const ratio = preset.deviceScaleFactor ?? 1;
    const panel = (await captureCdpPage(port, beside.panel.targetId, { width, height, deviceScaleFactor: ratio }, timeoutMs, session)).outcome;
    if (!panel.ok) return panel;

    const page = (await captureCdpPage(port, beside.page.targetId, { width: (preset.width ?? 1280) - width - 1, height, deviceScaleFactor: ratio }, timeoutMs, session)).outcome;
    if (!page.ok) return page;

    const frame = composeSidePanelFrame(page.png, panel.png, ratio);

    const enlargedFrames = [...new Set([...(page.enlargedFrames ?? []), ...(panel.enlargedFrames ?? [])])];

    return frame ? { ok: true, png: frame, ...(enlargedFrames.length ? { enlargedFrames } : {}) } : { ok: false, message: `the side panel's or the page's image could not be read to draw the panel beside ${beside.page.url}` };
  };

  const source = shown === width ? "the width the session shows it at" : "Chrome's default width, since no docked panel reported a width that fits the frame";
  const note = `The real side panel is drawn docked on the right of ${beside.page.url} at ${width} CSS px wide (${source}) and full height, behind a 1 px gray edge; the page was laid out in the rest of the store's width.`;

  return capturedForStores(args, browser, context, "chromium", shoot, beside.page.url, "cdp", [warning, note], beside.page.targetId);
}

async function onChromium(args: Args, browser: string, asked: string, timeoutMs: number): Promise<string> {
  let context = asked;
  const resolved = await resolveCdpPort(args.projectPath, browser, { waitMs: Math.min(timeoutMs, 5_000), graceMs: 1_000, timeoutMs });

  if (!resolved) {
    return noSessionEnvelope({
      command: COMMAND,
      projectPath: args.projectPath,
      browser,
      need: "so there is no browser to ask for pixels",
      dev: { message: `No live ${browser} session with a debug port for this project, so there is no browser to ask for pixels. Start extension_dev and extension_wait for ready.`, hint: CDP_PORT_MISSING_HINT },
    });
  }

  let chosen: Chosen<PageTarget> | string;
  let heldByFront = false;

  if (args.targetId) {
    let all: PageTarget[];

    try {
      all = await listCapturableTargets(resolved.port);
    } catch (error) {
      return refuse("cdp-failed", "E_CDP", `Could not list the session's page targets: ${error instanceof Error ? error.message : String(error)}`);
    }

    const found = all.find((t) => t.targetId === args.targetId);
    if (!found) return targetNotFound(COMMAND, args.targetId, all.map(pageRef), { projectPath: args.projectPath, browser });

    const kept = storeTargets(args, [found], (t) => t.url);
    const pair = found.type === "iframe" ? await panelPairOf(resolved.port, found.targetId, () => devtoolsPageUrlOf(args.projectPath, browser)) : null;
    if (pair) context = "devtools";

    heldByFront = found.type === "iframe" && all.some((t) => t.targetId === found.parentId && isDevtoolsFront(t));

    chosen = typeof kept === "string" ? kept : { target: found, warning: pair?.note ?? null };
  } else if (context === "page" && !isExtensionUrl(args.url)) {
    const pages = await listPageTargets(resolved.port).catch(() => [] as PageTarget[]);
    const matches = storeTargets(args, args.url ? matchTargetsByUrl(pages, args.url) : pages.filter((t) => !isExtensionUrl(t.url)), (t) => t.url);
    chosen = typeof matches === "string" ? matches : args.url ? chooseTarget(matches, args.url, pageRef, "chromium") : chooseOpenPage(matches);
  } else {
    let wanted = args.url as string;

    if (context !== "page") {
      const doc = surfaceDocumentOrRefusal(args, browser, context);
      if ("refusal" in doc) return doc.refusal;

      const extensionId = await resolveExtensionId(args.projectPath, browser);
      if (!extensionId) return refuse("no-extension-id", "E_NO_EXTENSION_ID", "Could not resolve the extension id from the live session's CDP targets.", `Confirm the session is ready (extension_wait). ${CDP_PORT_MISSING_HINT}`);

      wanted = `chrome-extension://${extensionId}/${doc.document}`;
    }

    const surfaceRead = context === "page" ? null : await readSurfaceTargets(resolved.port, { projectPath: args.projectPath, browser, surface: context }, wanted);
    const read = surfaceRead ?? (await readExtensionPageTargets(resolved.port, wanted));
    if ("unreadable" in read) return refuse("cdp-failed", "E_CDP", `Could not list the session's page targets: ${read.unreadable}`);

    if (read.targets.length === 0) {
      return refuse(
        "no-target",
        "E_NO_TARGET",
        `No open page at ${wantedWords(surfaceRead?.wanted ?? [wanted])}, so there is nothing to capture. An extension page has a target only while it is open.`,
        context === "page" ? "Open it first with extension_open (url: this address), then retry." : surfaceRead && "noTargetHint" in surfaceRead && surfaceRead.noTargetHint ? surfaceRead.noTargetHint : `This call opens a closed ${context} before capturing; if it closed again first, open it as a tab (extension_open surface: "${context}", asTab: true) and pass its targetId.`,
      );
    }

    chosen = surfaceRead && "note" in surfaceRead ? { target: read.targets[0]!, warning: surfaceRead.note } : chooseTarget(read.targets, wanted, pageRef, "chromium");
  }

  if (typeof chosen === "string") return chosen;

  const { target, warning } = chosen;
  if (target.type === "iframe") return captureFrame(args, browser, context, resolved.port, target, warning, timeoutMs, context === "devtools" || heldByFront);

  const session = { projectPath: args.projectPath, browser };
  const copyNote = context === "popup" && !args.targetId && (await extensionPageKind(resolved.port, target.targetId, target.url)) === "tab" ? POPUP_TAB_COPY : null;

  if (storeChoiceOf(args)) {
    const over = await popupOverPage(resolved.port, args, browser, target);
    if (typeof over === "string") return over;
    if (over) return capturedPopupFrame(args, browser, context, resolved.port, over, timeoutMs, warning);

    const beside = await panelBesidePage(resolved.port, args, browser, context, target);
    if (typeof beside === "string") return beside;
    if (beside) return capturedPanelFrame(args, browser, context, resolved.port, beside, timeoutMs, warning);

    const shoot: Shooter = async (size) => (await captureCdpPage(resolved.port, target.targetId, size, timeoutMs, session)).outcome;
    const popupDocument = surfaceDocument(args.projectPath, browser, "popup");
    const options = { measureFill: isExtensionUrl(target.url), popupDocument: context === "popup" || Boolean(popupDocument && target.url.split(/[?#]/)[0]!.endsWith(`/${popupDocument}`)) };

    return capturedForStores(args, browser, context, "chromium", shoot, target.url, "cdp", [warning, copyNote], target.targetId, options);
  }

  const set = args.browserCapture ? captureSetOf(browser) : null;
  const capturedIn = set ? await capturedInChromium(resolved.port, set.set, timeoutMs, set.name) : null;

  if (isDevtoolsFront(target)) {
    const shot = await captureDevtools(resolved.port, target.targetId, args, args, timeoutMs);
    if (shot.unanswered) return devtoolsCaptureUnanswered(target.url, target.targetId, shot.capture, evalReachable(args.projectPath, browser));

    return captured(args, browser, context, shot.outcome, target.url, "cdp", [warning], target.targetId, undefined, undefined, capturedIn, null, { capture: shot.capture });
  }

  const { outcome, behindWindow, hiddenTab, size } = await captureCdpPage(resolved.port, target.targetId, args, timeoutMs, session);
  const behindNote = behindWindow.tried && behindWindow.shown && outcome.ok ? BEHIND_WINDOW_CAPTURED : null;
  const cutNote = outcome.ok ? await cutPageNote(resolved.port, target, args) : null;

  return captured(args, browser, context, outcome, target.url, "cdp", [warning, copyNote, behindNote, cutNote, hiddenTabSentence(hiddenTab), ...themeCaptureNotes(args.projectPath, browser, target.url)], target.targetId, behindWindow, hiddenTab, capturedIn, size);
}

const GECKO_TOOLBAR_POPUP_NOTE = "Captured the real toolbar popup that was already open, found in Firefox's parent process over the debugger protocol, not a tab copy of its document; it was not reopened.";

async function onGecko(args: Args, browser: string, context: string, timeoutMs: number, settle = false): Promise<string> {
  const resolved = await resolveRdpPort(args.projectPath, browser, { waitMs: Math.min(timeoutMs, 5_000), graceMs: 1_000 });
  if (!resolved?.port) return refuse("no-session", "E_NO_SESSION", `No live ${browser} session with a debugger server (RDP) for this project, so there is no browser to ask for pixels. Start extension_dev and extension_wait for ready.`, rdpPortMissingHint(resolved));

  let tabs: RdpTab[];

  try {
    tabs = await rdpListTabs(resolved.port, { timeoutMs });
  } catch (error) {
    return refuse("rdp-failed", "E_RDP", `Could not list tabs over RDP: ${error instanceof Error ? error.message : String(error)}`, "Confirm the session is ready (extension_wait), then retry.");
  }

  const capturedIn = args.browserCapture && isCaptureBrowser(browser) ? await capturedInGecko(resolved.port, browser, args.projectPath, timeoutMs) : null;

  let tab: RdpTab | string;
  let pickWarning: string | null = null;

  const choose = (matches: RdpTab[], wanted: string, prefer?: (t: RdpTab) => boolean): RdpTab | string => {
    const chosen = chooseTarget(matches, wanted, geckoTabRef, "gecko", { rank: geckoRecency, prefer });
    if (typeof chosen === "string") return chosen;

    pickWarning = chosen.warning;

    return chosen.target;
  };

  const tabUrl = (t: RdpTab): string => String(t.url ?? "");

  if (args.targetId) {
    const found = findGeckoTab(tabs, args.targetId);
    const kept = found ? storeTargets(args, [found], tabUrl) : [];
    tab = typeof kept === "string" ? kept : (found ?? targetNotFound(COMMAND, args.targetId, tabs.map(geckoTabRef)));
  } else if (context !== "page") {
    const doc = surfaceDocumentOrRefusal(args, browser, context);
    if ("refusal" in doc) return doc.refusal;

    const toolbarPopup = context === "popup" && !storeChoiceOf(args) ? await geckoToolbarPopupView(args.projectPath, browser, resolved.port, timeoutMs) : null;

    if (toolbarPopup) {
      const outcome = await captureRdpTab(resolved.port, toolbarPopup.browsingContextId, args, timeoutMs);
      const answer = captured(args, browser, context, outcome, toolbarPopup.url ?? doc.document, "rdp", [GECKO_TOOLBAR_POPUP_NOTE], undefined, undefined, undefined, capturedIn);
      const frame = parseFrameObject(answer);
      if (frame?.ok !== true) return answer;

      patchValue(frame, { renderedAs: "toolbar-popup" });

      return actFrameJson(frame);
    }

    const panel = context === "side-panel" ? await captureGeckoSidebarPanel(args.projectPath, browser, resolved.port, args, timeoutMs) : null;
    if (panel && "outcome" in panel) return captured(args, browser, context, panel.outcome, panel.url, "rdp", [panel.note], undefined, undefined, undefined, capturedIn);

    tab =
      geckoDocumentTab(tabs, doc.document) ??
      refuse(
        "no-target",
        "E_NO_TARGET",
        `No ${browser} tab shows ${doc.document}${panel ? `, and ${panel.closed}` : ""}. The debugger protocol captures pages shown in tabs${panel ? " and the open sidebar panel" : ""}; a popup in its own window is not a tab.`,
        context === "side-panel" ? 'This call opens a closed panel before capturing; if it closed again first, open it with extension_open surface: "side-panel" and retry.' : `This call opens a closed ${context} in a tab before capturing; if that tab closed again first, open it with extension_open surface: "${context}", asTab: true and retry.`,
      );
  } else if (args.url && /^moz-extension:\/\//.test(args.url)) {
    tab = choose(geckoExtensionTabsByUrl(tabs, args.url), args.url);
  } else {
    const wanted = args.url?.toLowerCase();
    const matches = storeTargets(args, wanted ? tabs.filter((t) => tabUrl(t).toLowerCase().includes(wanted)) : tabs, tabUrl);
    tab = typeof matches === "string" ? matches : choose(matches, args.url ?? "any open tab", (t) => t.selected === true);
  }

  if (typeof tab === "string") return tab;

  const contextId = (tab as RdpTab & { browsingContextID?: unknown }).browsingContextID;
  if (typeof contextId !== "number") return refuse("capture-failed", "E_CAPTURE_FAILED", `Firefox listed ${String(tab.url ?? "the tab")} without a browsing context id, so its screenshot actor has nothing to capture.`);

  const cropNote = "Firefox's debugger protocol has no viewport override, so width and height crop the page as it is laid out, from the top left.";

  if (storeChoiceOf(args)) {
    const shoot: Shooter = (size) => captureRdpTab(resolved.port, contextId, size, timeoutMs);

    return capturedForStores(args, browser, context, "gecko", shoot, String(tab.url ?? ""), "rdp", [pickWarning, cropNote], geckoTabRef(tab).targetId);
  }

  const settled = settle && context !== "page" ? await captureGeckoSettled(resolved.port, contextId, args, timeoutMs) : null;
  const outcome = settled ? settled.outcome : await captureRdpTab(resolved.port, contextId, args, timeoutMs);
  const warnings = [pickWarning, args.width || args.height ? cropNote : null, settled ? settledNote(context, settled, timeoutMs) : null];

  return captured(args, browser, context, outcome, String(tab.url ?? ""), "rdp", warnings, geckoTabRef(tab).targetId, undefined, undefined, capturedIn);
}

async function onWebKit(args: Args, browser: string, context: string, timeoutMs: number): Promise<string> {
  if (args.targetId) {
    return refuse("bad-request", "E_BAD_REQUEST", "Safari's WebDriver session drives one automation window and lists no targets, so targetId cannot pick a page there.", "Pass url instead, or capture on a Chromium or Firefox session.");
  }

  if (context !== "page" || isExtensionUrl(args.url)) {
    return refuse(
      "surface-not-capturable",
      "E_SURFACE_NOT_CAPTURABLE",
      `Safari's WebDriver reaches only web pages in its automation window, so it cannot capture the ${context === "page" ? "extension page" : context} (an extension page, the popup and the sidebar sit outside that window).`,
      "Capture the same surface on a Chromium or Firefox session, or capture a web page here with context: \"page\".",
    );
  }

  const info = readWebDriverSession(args.projectPath, browser);
  if (!info) return refuse("no-session", "E_NO_SESSION", `No WebDriver session for ${browser} on this project, so there is no window to capture.`, webdriverSessionMissingHint(readWebDriverUnavailableReason(args.projectPath, browser)));

  const client = new WebDriverClient(info);
  const warnings = [
    args.deviceScaleFactor !== undefined && !storeChoiceOf(args) ? "deviceScaleFactor is not applied on Safari: WebDriver answers the window at the display's own pixel ratio." : null,
    (args.width === undefined) !== (args.height === undefined) ? "Safari's window is resized only when both width and height are given; neither was applied." : null,
  ];

  const shoot: Shooter = async (size) => {
    if (size.width && size.height) await client.fitViewport(size.width, size.height, timeoutMs);

    const png = await client.screenshot(timeoutMs);

    return png ? { ok: true, png } : { ok: false, message: "safaridriver answered no image data" };
  };

  try {
    let current = await client.currentUrl();

    if (args.url && !pageMatchesUrl(current, args.url)) {
      const destination = navigableUrl(args.url);
      if (!destination) return refuse("no-matching-target", "E_NO_MATCHING_TARGET", `The Safari automation window shows ${current ?? "an unreadable url"}, which ${args.url} does not match, and ${args.url} is not an address the window can be sent to.`, "Pass a full url, or open the page first with extension_open url and retry.");

      await client.navigate(destination);
      current = await client.currentUrl();
    }

    if (storeChoiceOf(args)) {
      const kept = storeTargets(args, [current ?? ""], (url) => url);
      if (typeof kept === "string") return kept;

      return capturedForStores(args, browser, "page", "webkit", shoot, current ?? "", "webdriver", warnings);
    }

    const capturedIn = args.browserCapture && isCaptureBrowser(browser) ? await capturedInWebKit(client, browser, timeoutMs) : null;

    return captured(args, browser, "page", await shoot(args), current ?? "", "webdriver", warnings, undefined, undefined, undefined, capturedIn);
  } catch (error) {
    if (webdriverSessionEnded(error)) return refuse("webdriver-session-ended", "E_WEBDRIVER_SESSION_ENDED", webdriverSessionEndedMessage(info, browser), webdriverSessionEndedHint(browser));

    return captured(args, browser, "page", { ok: false, message: error instanceof Error ? error.message : String(error) }, args.url ?? "the automation window", "webdriver");
  }
}

const FULL_WEB_URL = /^https?:\/\/[^\s*]+$/i;

async function openedInNewTab(projectPath: string, browser: string, url: string, timeout: number | undefined): Promise<string> {
  if (!EXTENSION_PAGE_PATH.test(url)) return navigateToUrl(projectPath, browser, url, timeout, { newTab: true });

  const absolute = await resolveExtensionDocumentUrl(projectPath, browser, url);

  return typeof absolute === "string" ? navigateToUrl(projectPath, browser, absolute, timeout, { newTab: true }) : absolute.refusal;
}

/* @invariant A PAGE CAPTURE OF A FULL URL NO TAB SHOWS OPENS IT IN A NEW
 * BACKGROUND TAB, NEVER IN A TAB THAT IS OPEN (ledger 1865). context "page"
 * with url https://... refused E_NO_TARGET and named extension_open {url}
 * as the next call, two calls where extension_inspect makes one. A full
 * http(s) url is opened, through the helper extension_open {url,
 * newTab: true} uses and within its wait; a substring still refuses. No tab
 * that is open is navigated or reused, the answer says opened: true with
 * the new tab's targetId, and the tab stays open. Store captures take the
 * same route: the new tab is an ordinary tab laid out at the store's size.
 * An extension page takes the same route (ledger 2056): a path ending in
 * .html, resolved to the extension the way extension_open does, or a full
 * chrome-extension:// or moz-extension:// address. When that open fails,
 * the hint names extension_open and why, never the https-only line.
 */
async function capturedOpeningUrl(args: Args, browser: string, context: string, read: (args: Args) => Promise<string>): Promise<string> {
  const first = await read(args);
  const url = args.url;
  const extensionPage = !!url && (EXTENSION_PAGE_URL.test(url) || EXTENSION_PAGE_PATH.test(url));
  if (context !== "page" || args.targetId || !url || !(FULL_WEB_URL.test(url) || extensionPage)) return first;

  const refused = parseFrameObject(first);
  if (refused?.ok !== false || refused.error?.code !== "E_NO_TARGET") return first;

  const open = parseFrameObject(await openedInNewTab(args.projectPath, browser, url, args.timeout));

  if (open?.ok !== true) {
    addWarning(refused, `No open tab showed ${url}, and opening it in a new tab failed: ${String(open?.error?.message ?? "extension_open answered no frame")}`);
    if (extensionPage) refused.hint = `This call opened ${url} with extension_open {url: "${url}", newTab: true} first, which failed as the warning says, so nothing was captured. Check the path against the built manifest (extension_source_read), then call extension_screenshot again.`;

    return actFrameJson(refused);
  }

  const openedId: unknown = open.value?.target?.targetId;
  const targetId = isChromiumFamily(browser) && typeof openedId === "string" ? openedId : undefined;
  const frame = parseFrameObject(await read(targetId ? { ...args, targetId } : args));
  if (!frame) return first;

  patchValue(frame, { opened: true });
  addWarning(frame, `No open tab showed ${url}, so this call opened it in a new background tab${targetId ? ` (targetId ${targetId})` : ""} the way extension_open {url, newTab: true} does before capturing; value.opened says so, and the tab stays open.`);

  return actFrameJson(frame);
}

const WINDOW_SETS = ["store", "browserCapture", "width", "height", "deviceScaleFactor", "url", "targetId"] as const;

function windowCapture(args: Args, browser: string, choice: string | undefined): string {
  const set = WINDOW_SETS.filter((key) => (key === "store" ? choice !== undefined : args[key] !== undefined && args[key] !== false));
  if (set.length) return refuse("bad-request", "E_BAD_REQUEST", `context "window" pictures the session's browser window as it is on screen, so it takes no ${set.join(", ")}.`, "Bring the page you want forward first with extension_open {url, foreground: true}, then call extension_screenshot {context: \"window\"}.");

  const browserPid = sessionBrowserPid(args.projectPath, browser);

  if (browserPid === null) {
    return noSessionEnvelope({ command: COMMAND, projectPath: args.projectPath, browser, need: "so there is no browser window to picture", dev: { message: `No live ${browser} session for this project names its browser process, so there is no browser window to picture.` } });
  }

  return captureSessionWindow({ command: COMMAND, projectPath: args.projectPath, browser, browserPid, headless: sessionIsHeadless(args.projectPath, browser), path: args.path });
}

export async function handler(args: Args): Promise<string> {
  const ambiguous = ambiguousSessionRefusal(COMMAND, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const invalid = badSize(args);
  if (invalid) return refuse("bad-request", "E_BAD_REQUEST", invalid);

  const choice = args.store ?? args.forStore;

  if (choice !== undefined) {
    if (!isStoreChoice(choice)) return refuse("bad-request", "E_BAD_REQUEST", `store must be one of ${STORE_CHOICES.join(", ")}; got "${String(choice)}".`);

    if (args.width !== undefined || args.height !== undefined || args.deviceScaleFactor !== undefined) {
      return refuse("bad-request", "E_BAD_REQUEST", `store sets the size itself (${PRESET_SENTENCE}); omit width, height and deviceScaleFactor with store.`);
    }

    if (choice === "all" && args.path) return refuse("bad-request", "E_BAD_REQUEST", 'path names one file, and store:"all" writes one per store under store/screenshots/<store>/; omit path with all.');

    args = { ...args, store: choice };
  }

  if (args.browserCapture) {
    if (choice !== undefined) return refuse("bad-request", "E_BAD_REQUEST", "store and browserCapture are two different files: store writes a listing screenshot at the store's size under store/screenshots/<store>/, browserCapture writes a capture of the extension running in this browser under captures/<browser>/; pass one of them.", `For a store screenshot that shows the popup, call extension_screenshot {context: "popup", url: "<the page it acts on>", store} while the real popup is open: it is drawn over the page at the store's size.`);
    if (args.path) return refuse("bad-request", "E_BAD_REQUEST", "browserCapture names the file itself, captures/<browser>/<context>-NN.png, numbered per context; omit path with it.");
  }

  const context = args.context ?? "page";
  if (context !== "page" && context !== "window" && !SURFACES.includes(context)) return refuse("bad-request", "E_BAD_REQUEST", `context must be page, window or one of ${SURFACES.join(", ")}.`);

  const { browser } = resolveSessionBrowser(args.projectPath, args.browser);
  if (context === "window") return windowCapture(args, browser, choice);

  if ((choice !== undefined || context !== "page" || args.browserCapture) && themeWithNoPage(args.projectPath, browser)) {
    return refuse(
      "theme-has-no-page",
      "E_SURFACE_NOT_CAPTURABLE",
      `This project is a browser theme: its manifest sets theme and declares no extension page (popup, options, side panel, devtools or override page), so there is nothing of the extension to open, and a tab capture shows the page, not the browser frame the theme paints. ${NO_FRAME_CAPTURE} extension_theme_verify resolves.`,
      `A theme's store screenshot is a picture of the browser window wearing the theme, 1280x800 for the Chrome Web Store. The theme editor at ${mcpOrigins().themes} draws one when it publishes a theme, and opens an existing manifest.json with "Open a theme you have". A picture made another way goes under store/screenshots/chrome/ as a 1280x800 PNG with no transparency, where extension_submit action:"sync-listing" picks it up.`,
    );
  }

  if (args.browserCapture && !captureSetOf(browser)) {
    return refuse(
      "bad-request",
      "E_BAD_REQUEST",
      `The build pages show captures for ${CAPTURE_BROWSERS.join(", ")}, and this session runs ${browser}, so there is no captures/${browser}/ set to send.`,
      `Start a dev session on one of them (extension_dev browser:"chrome"), or on chromium, whose captures file into the chrome set, and capture there; or capture without browserCapture for a file of your own.`,
    );
  }

  if (args.path) {
    const target = resolveScreenshotPath(args.projectPath, browser, context, args.path);
    if (!target.ok) return refuse("bad-request", "E_BAD_REQUEST", target.message, target.hint);
  }

  const timeoutMs = args.timeout ?? DEFAULT_TIMEOUT_MS;

  const opening = surfaceOpening(COMMAND, { ...args, browser, context }, (surface, family) => isGeckoFamily(family) && surface !== "side-panel", true);

  if (WEBKIT_FAMILY.has(browser)) return onWebKit(args, browser, context, timeoutMs);
  if (isGeckoFamily(browser)) return readOpeningIfClosed((afterOpen) => capturedOpeningUrl(args, browser, context, (a) => onGecko(a, browser, context, timeoutMs, afterOpen === true)), opening);
  if (isChromiumFamily(browser)) return readOpeningIfClosed(() => capturedOpeningUrl(args, browser, context, (a) => onChromium(a, browser, context, timeoutMs)), opening);

  return refuse("unsupported-browser", "E_UNSUPPORTED_BROWSER", `${browser} is neither a Chromium, a Gecko nor a WebKit browser, so this tool has no protocol to ask it for pixels.`);
}

provideSurfaceCapture(handler);
