// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { decodeRgb, encodeRgb } from "./png-flat";

type Rgb = { width: number; height: number; rgb: Buffer };

export const MIN_STORE_FILL = 0.1;

const TOLERANCE = 12;
const MARGIN_CSS = 8;
const BORDER = [189, 189, 189] as const;

export interface FrameFill {
  fraction: number;
  box: { width: number; height: number };
}

const differs = (rgb: Buffer, at: number, bg: readonly number[]): boolean =>
  Math.abs(rgb[at]! - bg[0]!) > TOLERANCE || Math.abs(rgb[at + 1]! - bg[1]!) > TOLERANCE || Math.abs(rgb[at + 2]! - bg[2]!) > TOLERANCE;

/* @invariant A STORE FRAME IS MEASURED FOR HOW MUCH OF IT THE EXTENSION
 * FILLS. A popup rendered in a tab at 1280x800 drew its 250x130 box in the
 * top left of an empty frame and was reported as clearing the store's
 * screenshot row (ledger 1711). The color of the bottom right corner is the
 * frame's empty background; the box that holds every pixel off that color is
 * the extension's, and a box under MIN_STORE_FILL of the frame is said, never
 * filed as clearing the row. A frame of one color fills nothing.
 */
export function frameFill(png: Buffer): FrameFill | null {
  const image = decodeRgb(png);
  if (!image || !image.width || !image.height) return null;

  const { width, height, rgb } = image;
  const corner = ((height - 1) * width + (width - 1)) * 3;
  const bg = [rgb[corner]!, rgb[corner + 1]!, rgb[corner + 2]!];
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width * 3;

    for (let x = 0; x < width; x++) {
      if (!differs(rgb, row + x * 3, bg)) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }

  const box = right < 0 ? { width: 0, height: 0 } : { width: right - left + 1, height: bottom - top + 1 };

  return { fraction: (box.width * box.height) / (width * height), box };
}

function resize(source: Rgb, width: number, height: number): Rgb {
  if (width === source.width && height === source.height) return source;

  const rgb = Buffer.alloc(width * height * 3);
  const sx = source.width / width;
  const sy = source.height / height;

  for (let y = 0; y < height; y++) {
    const fy = Math.max(0, (y + 0.5) * sy - 0.5);
    const y0 = Math.min(source.height - 1, Math.floor(fy));
    const y1 = Math.min(source.height - 1, y0 + 1);
    const dy = fy - y0;

    for (let x = 0; x < width; x++) {
      const fx = Math.max(0, (x + 0.5) * sx - 0.5);
      const x0 = Math.min(source.width - 1, Math.floor(fx));
      const x1 = Math.min(source.width - 1, x0 + 1);
      const dx = fx - x0;

      for (let c = 0; c < 3; c++) {
        const at = (yy: number, xx: number): number => source.rgb[(yy * source.width + xx) * 3 + c]!;
        const value = at(y0, x0) * (1 - dx) * (1 - dy) + at(y0, x1) * dx * (1 - dy) + at(y1, x0) * (1 - dx) * dy + at(y1, x1) * dx * dy;
        rgb[(y * width + x) * 3 + c] = Math.round(value);
      }
    }
  }

  return { width, height, rgb };
}

export interface PopupFrame {
  png: Buffer;
  popup: { x: number; y: number; width: number; height: number; scaled: boolean };
}

/* @invariant A POPUP'S STORE FRAME IS THE PAGE IT ACTS ON WITH THE REAL
 * POPUP DRAWN WHERE THE TOOLBAR OPENS IT. A toolbar popup window cannot be
 * resized to a store's size, so the page is laid out at the store's preset
 * and the popup, captured as it is open, is drawn over its top right corner
 * at the page's pixel ratio, inside a one pixel gray edge, shrunk only when
 * it would not fit the frame (ledger 1711). Every pixel of both is the
 * browser's own; nothing is painted but the edge.
 */
export function composePopupFrame(page: Buffer, popup: Buffer, popupRatio: number, pageRatio: number): PopupFrame | null {
  const base = decodeRgb(page);
  const shot = decodeRgb(popup);
  if (!base || !shot || !shot.width || !shot.height) return null;

  const margin = Math.round(MARGIN_CSS * pageRatio);
  const edge = Math.max(1, Math.round(pageRatio));
  const wanted = { width: Math.round((shot.width / popupRatio) * pageRatio), height: Math.round((shot.height / popupRatio) * pageRatio) };
  const room = { width: base.width - 2 * margin - 2 * edge, height: base.height - 2 * margin - 2 * edge };
  if (room.width <= 0 || room.height <= 0) return null;

  const shrink = Math.min(1, room.width / wanted.width, room.height / wanted.height);
  const width = Math.max(1, Math.floor(wanted.width * shrink));
  const height = Math.max(1, Math.floor(wanted.height * shrink));
  const drawn = resize(shot, width, height);
  const x = base.width - margin - edge - width;
  const y = margin + edge;
  const out = Buffer.from(base.rgb);

  for (let row = y - edge; row < y + height + edge; row++) {
    for (let col = x - edge; col < x + width + edge; col++) {
      const at = (row * base.width + col) * 3;
      const inside = row >= y && row < y + height && col >= x && col < x + width;

      if (inside) drawn.rgb.copy(out, at, ((row - y) * width + (col - x)) * 3, ((row - y) * width + (col - x)) * 3 + 3);
      else {
        out[at] = BORDER[0];
        out[at + 1] = BORDER[1];
        out[at + 2] = BORDER[2];
      }
    }
  }

  return { png: encodeRgb(base.width, base.height, out), popup: { x, y, width, height, scaled: shrink < 1 || popupRatio !== pageRatio } };
}

export const SIDE_PANEL_CSS_WIDTH = 400;

/* @invariant A SIDE PANEL'S STORE FRAME IS THE PAGE WITH THE REAL PANEL
 * DOCKED ON ITS RIGHT (ledger 2035). Laid out alone at a store's size the
 * panel stretched to 1280 CSS px, a layout no person ever sees. The page is
 * laid out in the store's width less the panel and a one CSS px gray edge,
 * the panel at its own width and the frame's full height, and the two are
 * set side by side at the same pixel ratio, the way Chrome docks it. Every
 * pixel but the edge is the browser's own.
 */
export function composeSidePanelFrame(page: Buffer, panel: Buffer, ratio: number): Buffer | null {
  const base = decodeRgb(page);
  const side = decodeRgb(panel);
  if (!base || !side || !base.width || !base.height || !side.width || !side.height) return null;

  const edge = Math.max(1, Math.round(ratio));
  const drawn = side.height === base.height ? side : resize(side, side.width, base.height);
  const width = base.width + edge + drawn.width;
  const out = Buffer.alloc(width * base.height * 3);

  for (let row = 0; row < base.height; row++) {
    const at = row * width * 3;
    base.rgb.copy(out, at, row * base.width * 3, (row + 1) * base.width * 3);

    for (let col = 0; col < edge; col++) out.set(BORDER, at + (base.width + col) * 3);

    drawn.rgb.copy(out, at + (base.width + edge) * 3, row * drawn.width * 3, (row + 1) * drawn.width * 3);
  }

  return encodeRgb(width, base.height, out);
}
