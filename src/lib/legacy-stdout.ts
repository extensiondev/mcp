// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

const MERGED_FD_CHATTER = [
  /^npm warn Unknown project config/i,
  /This will stop working in the next major version of npm/i,
  /^npm warn config/i,
  /^npm warn exec/i,
  /The following package(s)? (was|were) not found and will be installed/i,
  /V8: .*Invalid asm\.js/i,
  /^\(node:\d+\) V8:/i,
  /Use `node --trace-warnings/i,
  /Invalid asm\.js:/i,
  /Linking failure in asm\.js/i,
  /Successfully compiled asm\.js/i,
];

/** @deprecated Delete with its no-prose-scraping exemption once the oldest supported engine stamps `schema: 1` into ready.json. */
export function denoiseCliLog(raw: string): string {
  return raw
    .split("\n")
    .filter((line) => !MERGED_FD_CHATTER.some((re) => re.test(line.trim())))
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trimStart();
}

/** @deprecated Replaced by `ready.json` `status:"error"`. */
export function legacyCompileScrape(cleanOutput: string): boolean {
  return /compiled with errors|✖✖✖|ERROR in |Module not found|NOT FOUND/i.test(
    cleanOutput,
  );
}

/** @deprecated Replaced by `ready.json` `code:"profile_locked"`. */
export function legacyProfileLockScrape(cleanOutput: string): boolean {
  return /SingletonLock|ProcessSingleton|profile[^\n]*(in use|locked)|already (open|running)/i.test(
    cleanOutput,
  );
}

export const LEGACY_FIDELITY_WARNING =
  "This session ran a CLI that does not stamp the machine contract, so the boot verdict was read from the dev server's output instead of its ready contract. Diagnostics are less precise: compile errors come back as a text tail rather than a list. Upgrade the project's extension dependency to get the precise verdict.";

const ENGINE_LAUNCH_NOTES = [/applies one theme at a time/, /does not load themes/, /did not load every companion extension/];
const ENGINE_NOTE_ROWS: Array<[RegExp, string]> = [
  [/^LEFT OUT\s+(.+)$/, "Left out: $1."],
  [/^NOT LOADED\s+(.+)$/, "Not loaded: $1."],
  [/^LOADED\s+(.+)$/, "Loaded: $1."],
  [/^(A project that is a theme loads its own\..*)$/, "$1"],
];

export function engineLaunchNotes(output: string): string[] {
  const lines = output.split("\n").map((line) => line.trim());
  const notes: string[] = [];

  lines.forEach((line, at) => {
    if (!ENGINE_LAUNCH_NOTES.some((said) => said.test(line))) return;

    const rows: string[] = [];

    for (let next = at + 1; next < lines.length; next++) {
      const row = ENGINE_NOTE_ROWS.find(([shape]) => shape.test(lines[next]!));
      if (!row) break;

      rows.push(lines[next]!.replace(row[0], row[1]));
    }

    const note = [line.replace(/^[^A-Za-z]*(?:warning|warn)?:?\s*/i, ""), ...rows].join(" ");
    if (!notes.includes(note)) notes.push(note);
  });

  return notes;
}
