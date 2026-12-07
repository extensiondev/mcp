// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export interface SurfaceCaptureArgs {
  projectPath: string;
  browser: string;
  targetId: string;
  context: string;
  timeout?: number;
}

export type SurfaceCapture = (args: SurfaceCaptureArgs) => Promise<string>;

let capture: SurfaceCapture | null = null;

export function provideSurfaceCapture(fn: SurfaceCapture): void {
  capture = fn;
}

export function surfaceCapture(): SurfaceCapture | null {
  return capture;
}
