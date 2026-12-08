// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE } from "../lib/common-schema";
import { resolveCredential } from "../lib/credential-source";
import { PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { envelope } from "../lib/envelope";
import { hostedOnly } from "../lib/hosted-only";
import { listArtifacts, parseArtifactRef, revokeArtifact } from "../lib/artifacts-api";
import { clearShareSignIn, readShareSignIn } from "../lib/share-sign-in";
import { createShareFromBuild, type SharesLocal } from "./shares-create";
import { SHARES_LOCAL, listRecordedShares } from "./shares-local";

export const schema = {
  name: "extension_shares",
  description: "List, create and revoke emulator preview links for a tester, and list and revoke build links. Answers each link and its status. Links come from extension_publish (a build link or channel link) and extension_preview_web (an emulator link). A revoke is permanent and needs a workspace member's approval.",
  inputSchema: {
    type: "object" as const,
    properties: {
      project: PROJECT_TOKEN_INPUT,
      kind: {
        type: "string",
        enum: ["build-link", "preview", "both"],
        default: "both",
        description: "build-link (extension_publish links), preview (emulator links) or both.",
      },
      tokenId: {
        type: "string",
        description: "revoke: a build link's tokenId.",
      },
      action: {
        type: "string",
        enum: ["list", "create", "revoke"],
        default: "list",
        description: "create: share a build; revoke: one share, for good.",
      },
      buildId: {
        type: "string",
        description: "create: build commit sha.",
      },
      browser: {
        type: "string",
        description: "create: browser (default chrome).",
      },
      artifactId: {
        type: "string",
        description: "revoke: the gen_... id.",
      },
      url: {
        type: "string",
        description: "revoke: any URL of the share.",
      },
      approvalId: {
        type: "string",
        description: "create or revoke: the approved apr_ id, when the act needs approval.",
      },
      projectPath: {
        type: "string",
        description: "Project root.",
      },
      status: {
        type: "string",
        enum: ["all", "live"],
        default: "all",
        description: "list: all links, or live for only those still open.",
      },
      limit: {
        type: "number",
        description: "1 to 200 (default 100).",
      },
      api: API_BASE,
    },
    required: [],
  },
};

export interface SharesCreateArgs extends Record<string, unknown> {
  action?: string;
  buildId?: string;
  browser?: string;
  project?: string;
  projectPath?: string;
  api?: string;
  artifactId?: string;
  url?: string;
  status?: string;
  limit?: number;
}

function listsFromRecord(args: Record<string, unknown>): boolean {
  return (args.action === undefined || args.action === "list") && typeof args.projectPath === "string" && args.projectPath.trim() !== "";
}

/* @invariant A SHARE SIGN-IN READS AND REVOKES ITS OWN SHARES HERE. With
 * no project login and a share sign-in stored, list and revoke go straight
 * to GET and DELETE /api/artifacts with that token and no project header,
 * because the hosted lane cannot take it (ledger 1727).
 */
async function bySignIn(args: SharesCreateArgs, token: string): Promise<string> {
  const action = args.action ?? "list";
  const api = typeof args.api === "string" && args.api.trim() ? args.api : undefined;

  if (action === "revoke") {
    const artifactId = parseArtifactRef(String(args.artifactId ?? args.url ?? ""));

    if (!artifactId) {
      return envelope({ ok: false, command: schema.name, status: "bad-request", error: { code: "E_BAD_REQUEST", message: "revoke needs artifactId (gen_...) or a URL of the share." } });
    }

    const revoked = await revokeArtifact({ artifactId, token, ref: null, ...(api ? { api } : {}) });

    if (!revoked.ok) {
      if (revoked.error.status === 401) clearShareSignIn(api);

      return envelope({ ok: false, command: schema.name, status: "revoke-failed", error: { code: "E_PLATFORM", message: revoked.error.message }, value: { signIn: "share", artifactId } });
    }

    return envelope({ ok: true, command: schema.name, status: "revoked", value: { signIn: "share", ...revoked.data }, hint: `${artifactId} is revoked for good; its link and zip no longer open.` });
  }

  const listed = await listArtifacts({ token, ref: null, ...(api ? { api } : {}), ...(args.status === "live" ? { liveOnly: true } : {}), ...(typeof args.limit === "number" ? { limit: args.limit } : {}) });

  if (!listed.ok) {
    if (listed.error.status === 401) clearShareSignIn(api);

    return envelope({ ok: false, command: schema.name, status: "list-failed", error: { code: "E_PLATFORM", message: listed.error.message }, value: { signIn: "share" } });
  }

  return envelope({
    ok: true,
    command: schema.name,
    status: "listed",
    value: { signIn: "share", shares: listed.data.artifacts, count: listed.data.count, truncated: listed.data.truncated },
    hint: "These are the shares made with this machine's share sign-in; extension_shares_manage (action: revoke, artifactId) pulls one back.",
  });
}

export function sharesBySignIn(args: SharesCreateArgs): string | null {
  const action = args.action ?? "list";
  if (action !== "list" && action !== "revoke") return null;
  if (resolveCredential({ project: args.project, api: args.api }).token) return null;

  return readShareSignIn(args.api)?.token ?? null;
}

export async function sharesWith(args: SharesCreateArgs, local: SharesLocal): Promise<string> {
  const signInToken = sharesBySignIn(args);
  if (signInToken) return bySignIn(args, signInToken);

  if (listsFromRecord(args) && !resolveCredential({ project: args.project, api: args.api }).token) {
    return listRecordedShares({ projectPath: String(args.projectPath), project: args.project, api: args.api });
  }

  if (args.action !== "create") return hostedOnly(schema.name)(args);

  return createShareFromBuild({ buildId: args.buildId, browser: args.browser, project: args.project, api: args.api }, local);
}

export async function handler(args: SharesCreateArgs): Promise<string> {
  return sharesWith(args, SHARES_LOCAL);
}
