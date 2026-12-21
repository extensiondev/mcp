// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { posixPath } from "./session-paths";
import { isNodeToolingScript } from "./special-folder-entries";
import { scanRoots } from "./store-code-facts";

export interface UnshippedNamedFile {
  file: string;
  namedBy: string[];
  say: string;
}

const ASSET = /\.(html?|svg|png|jpe?g|gif|webp|ico|wasm|woff2?|ttf|otf)$/i;
const NAMING = /\.(m?[jt]sx?|c[jt]s|vue|svelte|html?)$/i;
const SKIP_DIRS = new Set(["node_modules", "dist", "public", ".git", "build", "coverage", ".turbo", ".next", "store"]);
const BUNDLED_LINE = /^\s*(import|export)\b|\brequire\(|\bimport\(|new URL\(/;
const MAX_FILES = 2000;
const MAX_BYTES = 512 * 1024;
const MAX_SITES = 3;
const MAX_FILES_NAMED = 10;

function walk(roots: string[], skip: (dir: string, name: string) => boolean): string[] {
  const files: string[] = [];
  const stack = [...roots].reverse();

  while (stack.length && files.length < MAX_FILES) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!skip(dir, entry.name)) stack.push(full);
      } else if (files.length < MAX_FILES) files.push(full);
    }
  }

  return files;
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function shippedUnderAnyName(file: string, dist: string[]): boolean {
  const ext = path.extname(file).toLowerCase();
  const stem = path.basename(file, path.extname(file)).toLowerCase();

  return dist.some((name) => name === `${stem}${ext}` || (name.startsWith(`${stem}.`) && name.endsWith(ext)) || name.startsWith(`${stem}-`));
}

function sentence(file: string, shipped: string, sites: string[], distDir: string): string {
  const out = `${path.basename(path.dirname(distDir))}/${path.basename(distDir)}`;
  const page = /\.html?$/i.test(file) ? ` An HTML page whose own scripts need building goes in pages/${path.basename(file)} instead, and the code then names pages/${path.basename(file)}.` : "";

  return `${file} is in the project and ${sites.join(", ")} names it by a string path, but ${out} has no copy of it: the build ships only what the manifest, an import or an HTML entry reaches, so the extension asks for a file that is not there. Move it to public/${shipped}, which the build copies as is to the same path.${page}`;
}

export function unshippedNamedFiles(projectPath: string, distDir: string): UnshippedNamedFile[] {
  if (!fs.existsSync(path.join(distDir, "manifest.json"))) return [];

  const roots = scanRoots(projectPath);
  const base = path.basename(roots[0]!) === "src" ? path.dirname(roots[0]!) : roots[0]!;
  const project = walk(roots, (_dir, name) => name.startsWith(".") || SKIP_DIRS.has(name) || /^(tests?|__tests__|e2e|spec|fixtures?)$/.test(name));
  const dist = walk([distDir], () => false).map((file) => path.basename(file).toLowerCase());
  const manifest = readText(path.join(roots[0]!, "manifest.json"));
  const shippedPath = (file: string): string => (file.startsWith(`${roots[0]}${path.sep}`) ? posixPath(path.relative(roots[0]!, file)) : posixPath(path.relative(base, file)));
  const assets = project.filter((file) => ASSET.test(file) && !shippedUnderAnyName(file, dist) && !manifest.includes(shippedPath(file)));
  if (!assets.length) return [];

  const shipsCode = (file: string): boolean => (/\.html?$/i.test(file) ? manifest.includes(shippedPath(file)) || dist.includes(path.basename(file).toLowerCase()) : !isNodeToolingScript(file));
  const bodies = project
    .filter((file) => NAMING.test(file) && !/\.(test|spec)\.[a-z]+$|\.d\.ts$/.test(file) && shipsCode(file))
    .flatMap((file) => {
      try {
        return fs.statSync(file).size > MAX_BYTES ? [] : [{ file, lines: fs.readFileSync(file, "utf8").split("\n") }];
      } catch {
        return [];
      }
    });
  const found: UnshippedNamedFile[] = [];

  for (const asset of assets) {
    if (found.length >= MAX_FILES_NAMED) break;

    const name = path.basename(asset);
    const shipped = shippedPath(asset);
    const pattern = new RegExp(`["'\`/]([\\w@.~/-]*?)${escapeRegExp(name)}["'\`?#]`);

    const namesThisFile = (text: string): boolean => {
      const named = `${text.match(pattern)?.[1] ?? ""}${name}`.replace(/^(\.{0,2}\/)+/, "");

      return shipped === named || shipped.endsWith(`/${named}`);
    };

    const sites: string[] = [];

    for (const { file, lines } of bodies) {
      if (file === asset || sites.length >= MAX_SITES) continue;

      const line = lines.findIndex((text) => text.includes(name) && pattern.test(text) && namesThisFile(text) && !BUNDLED_LINE.test(text) && !new RegExp(`://[^"'\`\\s]*${escapeRegExp(name)}`).test(text));
      if (line >= 0) sites.push(`${posixPath(path.relative(base, file))}:${line + 1}`);
    }

    if (!sites.length) continue;

    const file = posixPath(path.relative(base, asset));
    found.push({ file, namedBy: sites, say: sentence(file, shipped, sites, distDir) });
  }

  return found;
}
