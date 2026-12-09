// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { AsyncLocalStorage } from "node:async_hooks";

import { formatBytes } from "./format-bytes";

export type ImageBlock = { type: "image"; mimeType: "image/png"; data: string };

const MAX_INLINE_IMAGE_BYTES = Math.round(2.75 * 1024 * 1024);

const shelf = new AsyncLocalStorage<{ images: ImageBlock[]; onRefusal: boolean }>();

export function attachAnswerImage(png: Buffer): boolean {
  if (png.length > MAX_INLINE_IMAGE_BYTES) return false;

  shelf.getStore()?.images.push({ type: "image", mimeType: "image/png", data: png.toString("base64") });

  return true;
}

export function tooLargeToInlineSentence(bytes: number): string {
  return `The picture is ${formatBytes(bytes)}, over the 2.75 MB ceiling for an image carried in the answer, so only its path is answered; a smaller width, height or deviceScaleFactor brings it under.`;
}

export function keepAnswerImagesOnRefusal(): void {
  const store = shelf.getStore();

  if (store) store.onRefusal = true;
}

export async function collectAnswerImages<T>(run: () => Promise<T>): Promise<{ result: T; images: ImageBlock[]; onRefusal: boolean }> {
  const store = { images: [] as ImageBlock[], onRefusal: false };
  const result = await shelf.run(store, run);

  return { result, images: store.images, onRefusal: store.onRefusal };
}
