// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

const REMOTE_CODE_ANSWER = /^Remote code: none\. Every script ships inside the package, which is the\s+answer to the remote code question on Chrome and Edge\.$/m;
const FIREFOX_DATA_ANSWER = /^- Firefox data collection: none$/m;

export function withOwnerRowsUnanswered(content: string): string {
  return content
    .replace(REMOTE_CODE_ANSWER, "Remote code: TODO (owner). The template ships every script inside the\npackage; the owner answers this question on Chrome and Edge.")
    .replace(FIREFOX_DATA_ANSWER, "- Firefox data collection: TODO (owner)");
}
