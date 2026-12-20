// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { attachAnswerImage, tooLargeToInlineSentence } from "./answer-images";
import { pngDimensions, writeScreenshot } from "./capture";
import { envelope } from "./envelope";
import { oneColor } from "./png-flat";

const LIST_MS = 3_000;
const CAPTURE_MS = 10_000;
const MIN_SIDE = 100;
const CONTEXT = "window";

const WINDOW_PLATFORMS = "macOS";

const SCREEN_RECORDING_STEP =
  "System Settings > Privacy & Security > Screen Recording: turn on the app that runs this MCP server (your terminal or AI client), then quit and reopen that app";

const LIST_SCRIPT = [
  'ObjC.import("CoreGraphics");',
  'ObjC.bindFunction("CGPreflightScreenCaptureAccess", ["bool", []]);',
  "var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];",
  "JSON.stringify({ granted: $.CGPreflightScreenCaptureAccess(), windows: list.map(function (w) { return { pid: w.kCGWindowOwnerPID, id: w.kCGWindowNumber, layer: w.kCGWindowLayer, alpha: w.kCGWindowAlpha, owner: w.kCGWindowOwnerName, bounds: w.kCGWindowBounds }; }) });",
].join(" ");

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface OsWindow {
  pid: number;
  id: number;
  layer: number;
  alpha: number;
  owner: string;
  bounds: Rect;
}

export interface WindowCaptureInput {
  command: string;
  projectPath: string;
  browser: string;
  browserPid: number;
  headless: boolean;
  path?: string;
}

function refuse(command: string, status: string, code: string, message: string, hint: string): string {
  return envelope({ ok: false, command, status, error: { code, message }, hint });
}

function run(cmd: string, args: string[], timeout: number): { out: string } | { failed: string } {
  const result = spawnSync(cmd, args, { encoding: "utf8", timeout });

  if (result.error) return { failed: `${cmd} failed: ${result.error.message}` };
  if (result.status !== 0) return { failed: `${cmd} exited ${result.status}${result.stderr ? `: ${String(result.stderr).trim()}` : ""}` };

  return { out: String(result.stdout) };
}

function rectOf(value: unknown): Rect | null {
  const b = value as { X?: unknown; Y?: unknown; Width?: unknown; Height?: unknown } | null;
  if (!b || ![b.X, b.Y, b.Width, b.Height].every((n) => typeof n === "number" && Number.isFinite(n))) return null;

  return { x: b.X as number, y: b.Y as number, width: b.Width as number, height: b.Height as number };
}

function readWindows(): { granted: boolean; windows: OsWindow[] } | { failed: string } {
  const listed = run("osascript", ["-l", "JavaScript", "-e", LIST_SCRIPT], LIST_MS);
  if ("failed" in listed) return listed;

  try {
    const parsed = JSON.parse(listed.out) as { granted?: unknown; windows?: unknown };
    const windows = (Array.isArray(parsed.windows) ? parsed.windows : []).flatMap((w: Record<string, unknown>) => {
      const bounds = rectOf(w.bounds);

      return bounds && typeof w.pid === "number" && typeof w.id === "number"
        ? [{ pid: w.pid, id: w.id, layer: typeof w.layer === "number" ? w.layer : 0, alpha: typeof w.alpha === "number" ? w.alpha : 1, owner: typeof w.owner === "string" ? w.owner : "", bounds }]
        : [];
    });

    return { granted: parsed.granted === true, windows };
  } catch {
    return { failed: "the window list answered text that is not JSON" };
  }
}

function familyOf(root: number): Set<number> {
  const family = new Set([root]);
  const listed = run("ps", ["-A", "-o", "pid=,ppid="], LIST_MS);
  if ("failed" in listed) return family;

  const pairs = listed.out.split("\n").flatMap((line) => {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);

    return pid && ppid ? [[pid, ppid] as const] : [];
  });

  for (let grew = true; grew; ) {
    grew = false;

    for (const [pid, ppid] of pairs) {
      if (family.has(ppid) && !family.has(pid)) {
        family.add(pid);
        grew = true;
      }
    }
  }

  return family;
}

const meets = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function union(a: Rect, b: Rect): Rect {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];

  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

const area = (r: Rect): number => r.width * r.height;

/* @invariant A WINDOW CAPTURE PICTURES THE SESSION'S OWN BROWSER WINDOW AND
 * NOTHING ELSE (ledger 2090). CDP pixels never hold the browser's frame,
 * toolbar or an open action popup, so context "window" asks macOS: the
 * on-screen window list (CGWindowListCopyWindowInfo, front to back, through
 * one osascript call that also reads CGPreflightScreenCaptureAccess) is cut
 * to the windows of the session's browserPid and its child processes, and
 * the largest layer 0 window of at least MIN_SIDE points a side is the
 * browser window. Its own windows above it that overlap it (an action popup
 * or a bubble is a window of its own) join its rectangle, and that
 * rectangle is captured with screencapture -R only when no window of
 * another process lies above it there; otherwise only the browser window
 * itself is captured with screencapture -l, and a warning names the apps
 * that cover it. The whole screen is never captured. A headless session, a
 * platform other than macOS, a missing Screen Recording grant and no window
 * on screen are refused before any capture, every OS call has a timeout,
 * and a picture of one color is refused as a blocked capture. */
export function captureSessionWindow(input: WindowCaptureInput): string {
  const { command } = input;
  const { platform } = process;

  if (platform !== "darwin") {
    return refuse(command, "unsupported-platform", "E_SURFACE_NOT_CAPTURABLE", `context "window" captures the browser window through the OS, which this server does on ${WINDOW_PLATFORMS} only; this server runs on ${platform}.`, 'Use context "page" or a surface: those come from the browser itself, without its window frame.');
  }

  if (input.headless) {
    return refuse(command, "headless", "E_SURFACE_NOT_CAPTURABLE", `The ${input.browser} session is headless, so its browser has no window on screen to picture.`, "Call extension_dev or extension_start again with headless: false and replace: true, then call extension_screenshot {context: \"window\"} again.");
  }

  const listed = readWindows();
  if ("failed" in listed) return refuse(command, "capture-failed", "E_CAPTURE_FAILED", `macOS did not list its windows: ${listed.failed}.`, "Call extension_screenshot again; if it fails the same way, capture a page or surface instead.");

  if (!listed.granted) {
    return refuse(command, "screen-recording-denied", "E_PREFLIGHT_FAILED", "macOS has not granted Screen Recording to the app that runs this MCP server, so a picture of a window would hold no window content.", `${SCREEN_RECORDING_STEP}; then call extension_screenshot {context: "window"} again.`);
  }

  const family = familyOf(input.browserPid);
  const own = listed.windows.filter((w) => family.has(w.pid));
  const main = own.filter((w) => w.layer === 0 && w.alpha > 0 && w.bounds.width >= MIN_SIDE && w.bounds.height >= MIN_SIDE).sort((a, b) => area(b.bounds) - area(a.bounds))[0];

  if (!main) {
    return refuse(command, "window-not-on-screen", "E_SURFACE_NOT_CAPTURABLE", `No window of the ${input.browser} session's browser (pid ${input.browserPid}) is on screen: it may be minimized, on another Space or closed.`, "Bring it forward with extension_open {url, foreground: true}, then call extension_screenshot {context: \"window\"} again.");
  }

  const above = listed.windows.slice(0, listed.windows.indexOf(main)).filter((w) => w.alpha > 0);
  const rect = above.filter((w) => family.has(w.pid) && meets(w.bounds, main.bounds)).reduce((r, w) => union(r, w.bounds), main.bounds);
  const covering = [...new Set(above.filter((w) => !family.has(w.pid) && w.layer === 0 && meets(w.bounds, rect)).map((w) => w.owner || `pid ${w.pid}`))];

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-window-"));
  const file = path.join(temp, "window.png");

  try {
    const region = `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`;
    const shot = run("screencapture", covering.length ? ["-x", "-o", "-l", String(main.id), file] : ["-x", "-R", region, file], CAPTURE_MS);
    const png = "failed" in shot || !fs.existsSync(file) ? null : fs.readFileSync(file);
    const size = png ? pngDimensions(png) : null;

    if (!png || !size) {
      return refuse(command, "capture-failed", "E_CAPTURE_FAILED", `screencapture made no picture of window ${main.id}${"failed" in shot ? `: ${shot.failed}` : ""}.`, `Check ${SCREEN_RECORDING_STEP.split(":")[0]}, then call extension_screenshot {context: "window"} again.`);
    }

    if (oneColor(png)) {
      return refuse(command, "screen-recording-denied", "E_PREFLIGHT_FAILED", "The window picture came back one color, as macOS answers when Screen Recording blocks the capture or the window has not painted.", `${SCREEN_RECORDING_STEP}; then call extension_screenshot {context: "window"} again.`);
    }

    return answered(input, png, size, main, covering);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function answered(input: WindowCaptureInput, png: Buffer, size: { width: number; height: number }, main: OsWindow, covering: string[]): string {
  const written = writeScreenshot(input.projectPath, input.browser, CONTEXT, png, input.path);
  if (!written.ok) return refuse(input.command, "bad-request", "E_BAD_REQUEST", written.message, written.hint);

  const inline = attachAnswerImage(png);
  const covered = covering.length
    ? `${covering.join(", ")} covers part of the browser window, so this pictures the browser's own window (window ${main.id}) and leaves out what ${covering.length > 1 ? "they put" : "it puts"} over it; bring the browser forward with extension_open {url, foreground: true} and call again for the region as the person sees it.`
    : null;

  return envelope({
    ok: true,
    command: input.command,
    status: "captured",
    value: {
      browser: input.browser,
      context: CONTEXT,
      windowId: main.id,
      path: written.file,
      width: size.width,
      height: size.height,
      bytes: png.length,
      inline,
      ...(inline ? {} : { tooLargeToInline: true }),
      transport: "os-window",
    },
    warnings: [covered, inline ? null : tooLargeToInlineSentence(png.length)],
    hint: `${inline ? `The picture is attached and saved at ${written.file}` : `The image is ${written.file}`} (${size.width} x ${size.height} pixels): the browser window as the person sees it, with its toolbar${covered ? "" : " and any popup open over it"}.`,
  });
}
