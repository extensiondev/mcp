// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CDPClient } from "./cdp";
import { clientRoots } from "./client-roots";
import { RdpSession } from "./rdp";
import { outcomeClock } from "./outcome-clock";
import { browserArtifactsDir } from "./session-paths";
import { dropTrailing } from "./linear-text";
import { repeatsAtWidth } from "./png-flat";

export interface CaptureSize {
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
}

export type Clip = { x: number; y: number; width: number; height: number; scale: 1 };

export type CaptureOutcome =
  | { ok: true; png: Buffer; enlargedFrames?: string[] }
  | { ok: false; message: string; timedOut?: boolean; tiled?: boolean };

const TWO_FRAMES = "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))";

async function nextFrames(cdp: CDPClient, sessionId: string): Promise<void> {
  await cdp.sendCommand("Runtime.evaluate", { expression: TWO_FRAMES, awaitPromise: true, returnByValue: true }, sessionId, 1_000).catch(() => undefined);
}

async function frameClip(cdp: CDPClient, sessionId: string, frameId: string, timeoutMs: number): Promise<Clip | null> {
  const owner = (await cdp.sendCommand("DOM.getFrameOwner", { frameId }, sessionId, timeoutMs)) as { backendNodeId?: number } | undefined;
  if (typeof owner?.backendNodeId !== "number") return null;

  const box = (await cdp.sendCommand("DOM.getBoxModel", { backendNodeId: owner.backendNodeId }, sessionId, timeoutMs)) as
    | { model?: { content?: number[] } }
    | undefined;
  const quad = box?.model?.content;
  if (!Array.isArray(quad) || quad.length < 8) return null;

  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const width = Math.max(...xs) - x;
  const height = Math.max(...ys) - y;

  return width > 0 && height > 0 ? { x, y, width, height, scale: 1 } : null;
}

export interface HolderRead {
  values: unknown[];
  scale: number | null;
  zoom: number | null;
  viewport: CssViewport | null;
  clip: Clip | null;
}

const positive = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null);

async function pageMetricsOf(cdp: CDPClient, sessionId: string, timeoutMs: number): Promise<Pick<HolderRead, "zoom" | "viewport">> {
  const metrics = (await cdp.sendCommand("Page.getLayoutMetrics", {}, sessionId, timeoutMs)) as
    | { cssVisualViewport?: { zoom?: unknown; clientWidth?: unknown; clientHeight?: unknown } }
    | undefined;
  const visual = metrics?.cssVisualViewport;
  const width = positive(visual?.clientWidth);
  const height = positive(visual?.clientHeight);

  return { zoom: positive(visual?.zoom), viewport: width && height ? { width, height } : null };
}

export async function readHolder(port: number, targetId: string, read: { expressions: string[]; frameId?: string; boundMs: number }): Promise<HolderRead> {
  const cdp = new CDPClient();
  const held: HolderRead = { values: read.expressions.map(() => null), scale: null, zoom: null, viewport: null, clip: null };
  const deadline = outcomeClock.now() + read.boundMs;
  const left = (): number => deadline - outcomeClock.now();

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));
    const sessionId = await cdp.attachToTarget(targetId);

    const evaluate = async (expression: string): Promise<unknown> => {
      if (left() <= 0) return null;

      const answer = (await cdp.sendCommand("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId, left()).catch(() => undefined)) as
        | { result?: { value?: unknown } }
        | undefined;

      return answer?.result?.value ?? null;
    };

    const ratio = await evaluate("devicePixelRatio");
    held.scale = typeof ratio === "number" && ratio > 0 ? ratio : null;
    Object.assign(held, read.frameId && left() > 0 ? await pageMetricsOf(cdp, sessionId, left()).catch(() => ({})) : {});
    held.clip = read.frameId && left() > 0 ? await frameClip(cdp, sessionId, read.frameId, left()).catch(() => null) : null;

    for (const [index, expression] of read.expressions.entries()) held.values[index] = await evaluate(expression);
  } catch {
    return held;
  } finally {
    cdp.disconnect();
  }

  return held;
}

export function cdpErrorWords(message: string): string {
  try {
    const parsed = JSON.parse(message) as { message?: unknown } | null;
    if (parsed && typeof parsed.message === "string") return parsed.message;
  } catch {
  }

  return message;
}

async function shoot(cdp: CDPClient, sessionId: string, timeoutMs: number): Promise<string | null> {
  const shot = (await cdp.sendCommand(
    "Page.captureScreenshot",
    { format: "png", fromSurface: true, captureBeyondViewport: false },
    sessionId,
    timeoutMs,
  )) as { data?: unknown } | undefined;

  return typeof shot?.data === "string" && shot.data ? shot.data : null;
}

/* @invariant A FRAME DRAWN UNDER THE ASKED PIXEL RATIO IS NAMED (ledger 2108).
 * Emulation.setDeviceMetricsOverride reaches the page's own renderer only, so
 * a frame that runs in another process keeps the browser's ratio and is
 * enlarged into the picture. Measured 12-20 on headless Chromium at 2x: a
 * longer wait, captureBeyondViewport, a second override, a reload and a frame
 * resize all gave the same blur, while the frame itself answers
 * devicePixelRatio 1 where the page answers 2. That read is the test, so a
 * display already at the asked ratio is never named. A frame with no box
 * inside the viewport is not in the picture, and a failed read names nothing.
 */
const ENLARGED_FRAMES_MS = 1_500;

interface FrameTree {
  frame?: { id?: unknown };
  childFrames?: FrameTree[];
}

function frameIdsOf(tree: FrameTree | undefined): string[] {
  if (!tree) return [];

  return [...(typeof tree.frame?.id === "string" ? [tree.frame.id] : []), ...(tree.childFrames ?? []).flatMap(frameIdsOf)];
}

function siteOf(url: string): string {
  try {
    const { origin } = new URL(url);

    return origin === "null" ? "a frame with no address of its own" : origin;
  } catch {
    return "a frame with no address of its own";
  }
}

async function enlargedFramesOf(cdp: CDPClient, sessionId: string, size: { width: number; height: number; ratio: number }): Promise<string[]> {
  if (size.ratio <= 1) return [];

  const deadline = outcomeClock.now() + ENLARGED_FRAMES_MS;
  const left = (): number => Math.max(1, deadline - outcomeClock.now());
  const frames = (await cdp.getTargets()).filter((target) => target.type === "iframe" && typeof target.parentFrameId === "string");
  if (!frames.length) return [];

  const tree = (await cdp.sendCommand("Page.getFrameTree", {}, sessionId, left())) as { frameTree?: FrameTree } | undefined;
  const local = new Set(frameIdsOf(tree?.frameTree));
  const drawn = new Set<string>();

  for (const frame of frames) {
    const id = String(frame.targetId);
    if (!local.has(String(frame.parentFrameId))) continue;

    const box = await frameClip(cdp, sessionId, id, left()).catch(() => null);
    if (box && box.x < size.width && box.y < size.height && box.x + box.width > 0 && box.y + box.height > 0) drawn.add(id);
  }

  for (let grew = true; grew; ) {
    const inside = frames.filter((frame) => !drawn.has(String(frame.targetId)) && drawn.has(String(frame.parentFrameId)));
    for (const frame of inside) drawn.add(String(frame.targetId));
    grew = inside.length > 0;
  }

  const sites = new Set<string>();

  for (const frame of frames) {
    if (!drawn.has(String(frame.targetId)) || outcomeClock.now() >= deadline) continue;

    const frameSession = await cdp.attachToTarget(String(frame.targetId)).catch(() => "");
    if (!frameSession) continue;

    const read = (await cdp.sendCommand("Runtime.evaluate", { expression: "devicePixelRatio", returnByValue: true }, frameSession, left()).catch(() => undefined)) as
      | { result?: { value?: unknown } }
      | undefined;
    const ratio = positive(read?.result?.value);
    if (ratio !== null && ratio < size.ratio - 0.01) sites.add(siteOf(String(frame.url ?? "")));
  }

  return [...sites];
}

export function enlargedFramesNote(sites: readonly string[] | undefined): string | null {
  if (!sites?.length) return null;

  const named = sites.slice(0, 3).join(", ");
  const more = sites.length > 3 ? ` and ${sites.length - 3} more` : "";

  return `Text inside embedded frames is blurred in this picture: the browser draws a frame from another site (${named}${more}) at its own pixel ratio and enlarges it to the asked one. The rest of the page is sharp. A capture at deviceScaleFactor 1 enlarges nothing.`;
}

function tiledFrom(png: Buffer, laidOut: CssViewport | null, asked: { width: number }): boolean {
  if (!laidOut || laidOut.width >= asked.width) return false;

  const pixels = pngDimensions(png);
  if (!pixels || !asked.width) return false;

  return repeatsAtWidth(png, (laidOut.width * pixels.width) / asked.width);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function pngDimensions(png: Buffer): { width: number; height: number } | null {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (png.subarray(12, 16).toString("ascii") !== "IHDR") return null;

  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CssViewport {
  width: number;
  height: number;
}

async function cssViewportOf(cdp: CDPClient, sessionId: string, timeoutMs: number): Promise<CssViewport | null> {
  const metrics = (await cdp.sendCommand("Page.getLayoutMetrics", {}, sessionId, timeoutMs)) as
    | { cssLayoutViewport?: { clientWidth?: number; clientHeight?: number } }
    | undefined;
  const width = metrics?.cssLayoutViewport?.clientWidth ?? 0;
  const height = metrics?.cssLayoutViewport?.clientHeight ?? 0;

  return width > 0 && height > 0 ? { width, height } : null;
}

function needsMeasuring(size: CaptureSize): boolean {
  return Boolean(size.width || size.height || size.deviceScaleFactor) && (!size.width || !size.height);
}

async function measureCssViewport(port: number, targetId: string, timeoutMs: number): Promise<CssViewport | null> {
  const cdp = new CDPClient();

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));
    const sessionId = await cdp.attachToTarget(targetId);

    return await cssViewportOf(cdp, sessionId, timeoutMs);
  } catch {
    return null;
  } finally {
    cdp.disconnect();
  }
}

export async function settleCaptureSize(port: number, targetId: string, size: CaptureSize, timeoutMs: number): Promise<CaptureSize> {
  if (!needsMeasuring(size)) return size;

  const viewport = await measureCssViewport(port, targetId, timeoutMs);
  if (!viewport) return size;

  return { ...size, width: size.width || viewport.width, height: size.height || viewport.height };
}

export function askedPixels(size: CaptureSize): CssViewport | null {
  if (!size.deviceScaleFactor || !size.width || !size.height) return null;

  return { width: Math.round(size.width * size.deviceScaleFactor), height: Math.round(size.height * size.deviceScaleFactor) };
}

export async function captureCdpTarget(
  port: number,
  targetId: string,
  size: CaptureSize,
  timeoutMs: number,
): Promise<CaptureOutcome> {
  const cdp = new CDPClient();
  let sessionId = "";
  let override: Record<string, unknown> | null = null;
  let answered = false;

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));
    sessionId = await cdp.attachToTarget(targetId);

    let laidOut: CssViewport | null = null;
    let askedWidth = 0;
    let askedHeight = 0;

    if (size.width || size.height || size.deviceScaleFactor) {
      let { width, height } = size;
      laidOut = await cssViewportOf(cdp, sessionId, timeoutMs).catch(() => null);

      if (!width || !height) {
        const viewport = await cssViewportOf(cdp, sessionId, timeoutMs);
        width = width || viewport?.width || 0;
        height = height || viewport?.height || 0;
      }

      override = { width, height, deviceScaleFactor: size.deviceScaleFactor ?? 0, mobile: false };
      askedWidth = width ?? 0;
      askedHeight = height ?? 0;
      await cdp.sendCommand("Emulation.setDeviceMetricsOverride", override, sessionId, timeoutMs);
      await nextFrames(cdp, sessionId);
    }

    let data = await shoot(cdp, sessionId, timeoutMs);

    answered = true;

    if (!data) return { ok: false, message: "Page.captureScreenshot answered no image data" };

    if (tiledFrom(Buffer.from(data, "base64"), laidOut, { width: askedWidth })) {
      await nextFrames(cdp, sessionId);
      data = (await shoot(cdp, sessionId, timeoutMs)) ?? data;

      if (tiledFrom(Buffer.from(data, "base64"), laidOut, { width: askedWidth })) {
        return {
          ok: false,
          tiled: true,
          message: `the browser painted the page's ${laidOut!.width} px layout repeated across the ${askedWidth} px viewport this capture asked for, twice, so no file was written; the tab never laid out again at the new size`,
        };
      }
    }

    const enlarged = await enlargedFramesOf(cdp, sessionId, { width: askedWidth, height: askedHeight, ratio: size.deviceScaleFactor ?? 0 }).catch(() => []);

    return { ok: true, png: Buffer.from(data, "base64"), ...(enlarged.length ? { enlargedFrames: enlarged } : {}) };
  } catch (error) {
    const message = cdpErrorWords(errorText(error));

    return { ok: false, message, ...(/timed out/i.test(message) ? { timedOut: true } : {}) };
  } finally {
    if (override) {
      if (!answered) await cdp.sendCommand("Emulation.setDeviceMetricsOverride", override, sessionId, 2_000).catch(() => {});

      await cdp.sendCommand("Emulation.clearDeviceMetricsOverride", {}, sessionId, 2_000).catch(() => {});
    }

    cdp.disconnect();
  }
}

export async function captureRdpTab(
  port: number,
  browsingContextID: number,
  size: CaptureSize,
  timeoutMs: number,
): Promise<CaptureOutcome> {
  let session: RdpSession | null = null;

  try {
    session = await RdpSession.connect(port, timeoutMs);
    const root = await session.request("root", { type: "getRoot" }, timeoutMs);
    const actor = typeof root.screenshotActor === "string" ? root.screenshotActor : "";

    if (!actor) {
      return { ok: false, message: "this Firefox build exposes no screenshot actor on its debugger server" };
    }

    const rect =
      size.width || size.height
        ? { left: 0, top: 0, width: size.width ?? size.height, height: size.height ?? size.width }
        : undefined;
    const reply = await session.request(
      actor,
      {
        type: "capture",
        args: { browsingContextID, dpr: size.deviceScaleFactor ?? 1, snapshotScale: size.deviceScaleFactor ?? 1, ...(rect ? { rect } : {}) },
      },
      timeoutMs,
    );
    const value = (reply.value ?? {}) as { data?: unknown; messages?: Array<{ text?: unknown }> };
    const data = typeof value.data === "string" ? value.data : "";
    const comma = data.indexOf(",");

    if (!data.startsWith("data:image/png") || comma < 0) {
      const said = (value.messages ?? []).map((m) => String(m.text ?? "")).filter(Boolean).join(" ");

      return { ok: false, message: said || "the screenshot actor answered no image data" };
    }

    return { ok: true, png: Buffer.from(data.slice(comma + 1), "base64") };
  } catch (error) {
    const message = cdpErrorWords(errorText(error));

    return { ok: false, message, ...(/timed out/i.test(message) ? { timedOut: true } : {}) };
  } finally {
    session?.close();
  }
}

function defaultName(context: string): string {
  return `${context}-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
}

export function screenshotsDir(projectPath: string, browser: string): string {
  return path.join(browserArtifactsDir(projectPath, browser), "screenshots");
}

export type ScreenshotPath = { ok: true; file: string } | { ok: false; message: string; hint: string };

export const SCREENSHOT_PATH_RULES =
  "path must name a .png file, or a folder with a trailing slash, inside projectPath, the system temp folder, or one of the client's MCP roots.";

function realDir(dir: string): string | null {
  try {
    return fs.realpathSync.native(dir);
  } catch {
    return null;
  }
}

function existingAncestor(file: string): string {
  let dir = file;

  while (!fs.existsSync(dir)) {
    const up = path.dirname(dir);
    if (up === dir) return dir;

    dir = up;
  }

  return dir;
}

function within(root: string, file: string): boolean {
  const relative = path.relative(root, file);

  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/* @invariant A SCREENSHOT LANDS IN THE PROJECT, THE TEMP FOLDER OR A CLIENT ROOT.
 * The guard exists so this tool never overwrites a file elsewhere, and the
 * project-only form of it made agents write screenshots into the working tree,
 * where they piled up untracked (ledger 400). The system temp folder and the
 * client's own MCP roots are the two places an agent already keeps scratch
 * files, so a path under either is sanctioned; anything else stays refused.
 */
export function sanctionedScreenshotRoots(projectPath: string): string[] {
  const temp = [os.tmpdir(), ...(process.platform === "win32" ? [] : ["/tmp", "/private/tmp"])];

  return [path.resolve(projectPath), ...temp, ...clientRoots()];
}

function insideSanctionedRoot(projectPath: string, resolved: string): boolean {
  const real = (() => {
    const base = existingAncestor(resolved);
    const realBase = realDir(base);

    return realBase ? path.join(realBase, path.relative(base, resolved)) : resolved;
  })();

  return sanctionedScreenshotRoots(projectPath).some((root) => {
    const literal = path.resolve(root);
    const realRoot = realDir(literal) ?? literal;

    return within(literal, resolved) || within(realRoot, real);
  });
}

export function resolveScreenshotPath(projectPath: string, browser: string, context: string, wanted?: string): ScreenshotPath {
  if (!wanted) return { ok: true, file: path.join(screenshotsDir(projectPath, browser), defaultName(context)) };

  const root = path.resolve(projectPath);
  const resolved = path.resolve(root, wanted);

  if (!insideSanctionedRoot(projectPath, resolved)) {
    return {
      ok: false,
      message: `path ${wanted} resolves to ${resolved}, which is not inside the project at ${root}, the system temp folder (${os.tmpdir()}) or a client root. ${SCREENSHOT_PATH_RULES}`,
      hint: `Pass a path relative to projectPath, such as shots/home.png or shots/, an absolute .png path under ${os.tmpdir()} or one of the client's MCP roots, or omit it to write under dist/extension-js/<browser>/screenshots.`,
    };
  }

  const isDir = /[\\/]$/.test(wanted) || (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory());
  if (isDir) return { ok: true, file: path.join(resolved, defaultName(context)) };

  if (path.extname(resolved).toLowerCase() !== ".png") {
    return {
      ok: false,
      message: `path ${wanted} does not end in .png and is not an existing folder, so this tool will not write a .png image there. ${SCREENSHOT_PATH_RULES}`,
      hint: `To write into a folder named ${wanted}, pass ${dropTrailing(wanted, "\\/")}/ (trailing slash); to write a file, end its name in .png.`,
    };
  }

  return { ok: true, file: resolved };
}

export function writeScreenshot(
  projectPath: string,
  browser: string,
  context: string,
  png: Buffer,
  wanted?: string,
): ScreenshotPath {
  const target = resolveScreenshotPath(projectPath, browser, context, wanted);
  if (!target.ok) return target;

  fs.mkdirSync(path.dirname(target.file), { recursive: true });
  fs.writeFileSync(target.file, png);

  return target;
}
