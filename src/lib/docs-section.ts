// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

const DOCS_SECTION_MAX = 4000;

const PAGE_TIMEOUT_MS = 5000;
const PAGE_MAX_BYTES = 512 * 1024;
const PAGE_ORIGINS = new Set(["https://extension.js.org", "https://docs.extension.dev"]);
const NEEDLE_WORDS = 8;
const CUT_MARK = "...";

type DocsSection = { text: string; cut: boolean };

type Heading = { line: number; level: number; words: string };
type Fence = { mark: string; indent: string };

function markdownUrl(pageUrl: string): string | null {
  try {
    const url = new URL(pageUrl);
    if (!PAGE_ORIGINS.has(url.origin)) return null;

    return `${url.origin}${url.pathname === "/" ? "/index" : url.pathname}.md`;
  } catch {
    return null;
  }
}

async function readPage(pageUrl: string): Promise<string | null> {
  const url = markdownUrl(pageUrl);
  if (!url) return null;

  try {
    const res = await fetch(url, { headers: { accept: "text/markdown" }, redirect: "error", signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
    const readable = res.ok && /^text\/(?:markdown|plain)\b/i.test(res.headers.get("content-type") ?? "") && Number(res.headers.get("content-length") ?? 0) <= PAGE_MAX_BYTES;

    if (!readable) {
      await res.body?.cancel();

      return null;
    }

    const bytes = Buffer.from(await res.arrayBuffer());

    return bytes.length > PAGE_MAX_BYTES ? null : bytes.toString("utf8");
  } catch {
    return null;
  }
}

function wordsOf(text: string): string {
  const said = text.replace(/\]\([^)\n]{0,400}\)/g, "]").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

  return said.length ? ` ${said.join(" ")} ` : " ";
}

function fenceAfter(line: string, open: Fence | null): Fence | null {
  const match = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return open;

  const [, indent = "", mark = "", rest = ""] = match;
  if (!open) return mark.startsWith("`") && rest.includes("`") ? null : { mark, indent };

  return mark[0] === open.mark[0] && mark.length >= open.mark.length && !rest.trim() ? null : open;
}

function headingsOf(lines: string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: Fence | null = null;

  for (const [line, text] of lines.entries()) {
    const match = fence ? null : /^(#{1,6})[ \t]+(\S.*)$/.exec(text);
    if (match) headings.push({ line, level: match[1]!.length, words: wordsOf(match[2]!.replace(/\{#[^}]*\}/, "")) });

    fence = fenceAfter(text, fence);
  }

  return headings;
}

function blocksOf(lines: string[]): string[] {
  const blocks: string[] = [];
  let block: string[] = [];
  let fence: Fence | null = null;

  for (const line of lines) {
    if (!fence && !line.trim()) {
      if (block.length) blocks.push(block.join("\n"));

      block = [];
      continue;
    }

    block.push(line);
    fence = fenceAfter(line, fence);
  }

  if (block.length) blocks.push(block.join("\n"));

  return blocks;
}

function startOfBlock(block: string, room: number): string {
  const kept: string[] = [];
  let fence: Fence | null = null;
  let length = 0;

  for (const line of block.split("\n")) {
    const next = fenceAfter(line, fence);
    const closing = next ? next.indent.length + next.mark.length + 1 : 0;
    if (length + line.length + 1 + closing > room) break;

    kept.push(line);
    length += line.length + 1;
    fence = next;
  }

  if (fence && kept.length) kept.push(`${fence.indent}${fence.mark}`);

  return kept.join("\n");
}

function needleIn(page: string, snippet: string): string | null {
  const words = wordsOf(snippet).trim().split(" ").filter(Boolean);

  for (let at = 0; at === 0 || at + NEEDLE_WORDS <= words.length; at += NEEDLE_WORDS) {
    const needle = ` ${words.slice(at, at + NEEDLE_WORDS).join(" ")} `;
    if (needle.trim() && page.includes(needle)) return needle;
  }

  return null;
}

function blockHolding(blocks: string[], needle: string): number {
  const texts = blocks.map((block) => wordsOf(block).trimEnd());
  const at = `${texts.join("")} `.indexOf(needle);
  if (at < 0) return -1;

  let end = 0;

  return texts.findIndex((text) => (end += text.length) > at);
}

function cappedSection(heading: string, blocks: string[], needle: string | null): DocsSection | null {
  const whole = [heading, ...blocks].join("\n\n");
  if (whole.length <= DOCS_SECTION_MAX) return { text: whole, cut: false };

  const match = needle ? blockHolding(blocks, needle) : -1;
  if (!needle || match < 0) return null;

  const start = blocks.slice(0, match).join("\n\n").length > DOCS_SECTION_MAX / 2 ? match : 0;
  let text = start ? `${heading}\n\n${CUT_MARK}` : heading;

  for (const [index, block] of blocks.entries()) {
    if (index < start) continue;

    const room = DOCS_SECTION_MAX - text.length - 2;

    if (block.length > room) {
      const part = index === match ? startOfBlock(block, room) : "";
      if (part) text += `\n\n${part}`;

      break;
    }

    text += `\n\n${block}`;
  }

  return wordsOf(text).includes(needle) ? { text, cut: true } : null;
}

function sectionOf(markdown: string, title: string, snippet: string): DocsSection | null {
  const lines = markdown.split(/\r?\n/);
  const headings = headingsOf(lines);
  const textBetween = (from: number, to: number | undefined) => wordsOf(lines.slice(from + 1, to).join("\n"));
  const endOf = (heading: Heading) => headings.find((next) => next.line > heading.line && next.level <= heading.level)?.line;
  const needle = needleIn(wordsOf(markdown), snippet);
  const split = title.indexOf(" > ");
  const name = split < 0 ? null : wordsOf(title.slice(split + 3).replace(/ \(cont\.\)$/, "").replace(/\{#[^}]*\}/, ""));
  const named = headings.filter((heading) => heading.words === name);
  const heading =
    (needle ? named.find((one) => textBetween(one.line, endOf(one)).includes(needle)) : undefined) ??
    (named.length === 1 ? named[0] : undefined) ??
    (needle ? headings.find((one, index) => textBetween(one.line, headings[index + 1]?.line).includes(needle)) : undefined);
  if (!heading) return null;

  const blocks = blocksOf(lines.slice(heading.line + 1, endOf(heading)));

  return blocks.length ? cappedSection(lines[heading.line]!, blocks, needle) : null;
}

export async function docsSection(result: { title: string; url: string; snippet: string }): Promise<DocsSection | null> {
  const page = await readPage(result.url);

  return page === null ? null : sectionOf(page, String(result.title), String(result.snippet));
}
