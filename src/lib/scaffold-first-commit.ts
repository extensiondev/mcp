// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { execFileSync } from "node:child_process";

function git(projectPath: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd: projectPath,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15_000,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch {
    return null;
  }
}

export function foldIntoFirstCommit(projectPath: string): void {
  if (git(projectPath, ["rev-list", "--count", "HEAD"])?.trim() !== "1") return;
  if (!git(projectPath, ["status", "--porcelain"])?.trim()) return;
  if (git(projectPath, ["add", "--all"]) === null) return;

  git(projectPath, ["commit", "--amend", "--no-edit", "--no-verify", "--quiet"]);
}
