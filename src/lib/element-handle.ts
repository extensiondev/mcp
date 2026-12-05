// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export interface PageState {
  loaderId: string;
  entryId: number;
  url: string;
}

export interface ElementHandle {
  targetId: string;
  loaderId: string;
  entryId: number;
  url: string;
  selector: string;
}

export type StaleReason = "navigated" | "re-rendered";

const PREFIX = "eh1.";

export function mintHandle(targetId: string, state: PageState, selector: string): string {
  return PREFIX + Buffer.from(JSON.stringify([targetId, state.loaderId, state.entryId, state.url, selector]), "utf8").toString("base64url");
}

export function readHandle(handle: unknown): ElementHandle | null {
  if (typeof handle !== "string" || !handle.startsWith(PREFIX)) return null;

  let parts: unknown;

  try {
    parts = JSON.parse(Buffer.from(handle.slice(PREFIX.length), "base64url").toString("utf8"));
  } catch {
    return null;
  }

  if (!Array.isArray(parts) || parts.length !== 5) return null;

  const [targetId, loaderId, entryId, url, selector] = parts as unknown[];

  if (typeof targetId !== "string" || typeof loaderId !== "string" || typeof entryId !== "number" || typeof url !== "string" || typeof selector !== "string" || !targetId || !loaderId || !selector) return null;

  return { targetId, loaderId, entryId, url, selector };
}

export function navigatedSince(handle: ElementHandle, now: PageState): boolean {
  return handle.loaderId !== now.loaderId || handle.entryId !== now.entryId;
}

export function pageStateOf(frameTree: unknown, history: unknown): PageState | null {
  const frame = (frameTree as { frameTree?: { frame?: { loaderId?: unknown; url?: unknown } } } | undefined)?.frameTree?.frame;
  const read = history as { currentIndex?: unknown; entries?: Array<{ id?: unknown; url?: unknown }> } | undefined;
  const entry = typeof read?.currentIndex === "number" && Array.isArray(read.entries) ? read.entries[read.currentIndex] : undefined;

  if (typeof frame?.loaderId !== "string" || !frame.loaderId || typeof entry?.id !== "number") return null;

  return { loaderId: frame.loaderId, entryId: entry.id, url: typeof entry.url === "string" ? entry.url : String(frame.url ?? "") };
}
