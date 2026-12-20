// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

interface SharedFinding {
  kind: string;
  engine: RegExp;
  validator: RegExp;
}

const SHARED_FINDINGS: SharedFinding[] = [
  {
    kind: "permission",
    engine: /^W_PERMISSION_MISMATCH: manifest\.json (?:does not declare|lists) the "([^"]+)" permission/,
    validator: /^Code calls chrome\.[\w.]+ but "([^"]+)" is not in permissions/,
  },
];

function findingKey(line: string, side: "engine" | "validator"): string | null {
  for (const finding of SHARED_FINDINGS) {
    const hit = finding[side].exec(line);

    if (hit) return `${finding.kind}:${hit[1]}`;
  }

  return null;
}

export function withoutEngineRepeats(validatorLines: string[], engineLines: string[]): string[] {
  const engineKeys = new Set(engineLines.flatMap((line) => findingKey(line, "engine") ?? []));

  if (!engineKeys.size) return validatorLines;

  return validatorLines.filter((line) => {
    const key = findingKey(line, "validator");

    return key === null || !engineKeys.has(key);
  });
}
