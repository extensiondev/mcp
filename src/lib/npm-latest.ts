// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export const NPM_REGISTRY = "https://registry.npmjs.org";

export async function npmLatest(name: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetchImpl(`${NPM_REGISTRY}/${name.replace("/", "%2F")}`, { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(2500) });
    const latest = response.ok ? ((await response.json()) as { "dist-tags"?: { latest?: unknown } })["dist-tags"]?.latest : undefined;

    return typeof latest === "string" && latest ? latest : null;
  } catch {
    return null;
  }
}
