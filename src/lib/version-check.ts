// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { version } from "../../package.json";

export const NPM_PACKAGE_URL = "https://registry.npmjs.org/@extension.dev%2Fmcp";

export interface VersionCheck {
  check: "server-version";
  status: "pass" | "info" | "warn";
  detail: string;
  remediation?: string;
}

function parts(value: string): number[] {
  return value.split("-")[0]!.split(".").map((part) => Number.parseInt(part, 10) || 0);
}

export function versionBehind(current: string, latest: string): boolean {
  const [a, b] = [parts(current), parts(latest)];

  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }

  return false;
}

export async function versionCheck(fetchImpl: typeof fetch = fetch, current: string = version): Promise<VersionCheck> {
  let latest: unknown;

  try {
    const response = await fetchImpl(NPM_PACKAGE_URL, { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(2500) });
    latest = response.ok ? ((await response.json()) as { "dist-tags"?: { latest?: unknown } })["dist-tags"]?.latest : undefined;
  } catch {
    latest = undefined;
  }

  if (typeof latest !== "string" || !latest) {
    return { check: "server-version", status: "info", detail: `This server is @extension.dev/mcp ${current}; npm's latest version could not be read just now, so it was not compared.` };
  }

  if (!versionBehind(current, latest)) {
    return { check: "server-version", status: "pass", detail: `This server is @extension.dev/mcp ${current}, the latest on npm is ${latest}.` };
  }

  return {
    check: "server-version",
    status: "warn",
    detail: `This server is @extension.dev/mcp ${current}, and ${latest} is out on npm. A client entry or imported plugin that names an exact version stays on it until it is changed.`,
    remediation: `In the client's MCP entry for this server, change @extension.dev/mcp@${current} to @extension.dev/mcp@latest (or import the extension.dev plugin again), then restart the client.`,
  };
}
