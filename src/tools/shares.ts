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
import { extendArtifact, shareExpirySentence } from "../lib/share-expiry";
import { createShareFromBuild, type SharesLocal } from "./shares-create";
import { SHARES_LOCAL, listRecordedShares } from "./shares-local";

export const schema = {
  name: "extension_shares",
  description: "List, create and revoke a tester's emulator preview links, and list and revoke build links. Answers each link and its status; extension_publish makes build and channel links. A revoke is permanent; a link this login or connection made turns off with no approval, any other needs a workspace member's approval.",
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
      links: {
        type: "array",
        items: { type: "string" },
        description: "revoke: several, ids or URLs.",
      },
      action: {
        type: "string",
        enum: ["list", "create", "extend", "revoke"],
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
        description: "The share's gen_... id.",
      },
      url: {
        type: "string",
        description: "Or any of its URLs.",
      },
      expiresInDays: {
        type: "integer",
        description: "Days from now (create, extend).",
      },
      approvalId: {
        type: "string",
        description: "The approved apr_ id, when the act needs one.",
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
  expiresInDays?: number;
}

function listsFromRecord(args: Record<string, unknown>): boolean {
  return (args.action === undefined || args.action === "list") && typeof args.projectPath === "string" && args.projectPath.trim() !== "";
}

/* @invariant A SHARE SIGN-IN READS, EXTENDS AND REVOKES ITS OWN SHARES
 * HERE. With no project login and a share sign-in stored, list, extend and
 * revoke go straight to GET, PATCH and DELETE /api/artifacts with that token
 * and no project header, because the hosted lane cannot take it (ledger
 * 1727). The token is the person, so an extend needs no approval, as a
 * revoke needs none.
 */
async function bySignIn(args: SharesCreateArgs, token: string): Promise<string> {
  const action = args.action ?? "list";
  const api = typeof args.api === "string" && args.api.trim() ? args.api : undefined;

  if (action === "extend") {
    const artifactId = parseArtifactRef(String(args.artifactId ?? args.url ?? ""));
    const days = args.expiresInDays;

    if (!artifactId || typeof days !== "number" || !Number.isInteger(days) || days < 1) {
      return envelope({ ok: false, command: schema.name, status: "bad-request", error: { code: "E_BAD_REQUEST", message: "extend needs artifactId (gen_...) or a URL of the share, and expiresInDays, a whole number of days from now." } });
    }

    const extended = await extendArtifact({ artifactId, expiresInDays: days, token, ref: null, ...(api ? { api } : {}) });

    if (!extended.ok) {
      if (extended.error.status === 401) clearShareSignIn(api);

      const room = (extended.body as { maxExpiresInDays?: unknown } | undefined)?.maxExpiresInDays;

      return envelope({ ok: false, command: schema.name, status: "extend-failed", error: { code: "E_PLATFORM", message: extended.error.message }, value: { signIn: "share", artifactId, ...(typeof room === "number" ? { maxExpiresInDays: room } : {}) } });
    }

    return envelope({ ok: true, command: schema.name, status: "extended", value: { signIn: "share", ...extended.data }, hint: `${artifactId} is extended. ${shareExpirySentence(extended.data.expiresAt, extended.data.maxExpiresInDays)}` });
  }

  if (action === "revoke" && Array.isArray(args.links) && args.links.length) return revokeSignedInLinks(args, token, api);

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

/* @invariant A SHARE SIGN-IN REVOKES SEVERAL OF ITS SHARES IN ONE CALL
 * (ledger 1966). links names them; each is read as a share id before
 * anything is sent, then each gets its own DELETE under the person's own
 * token, which needs no approval. A build link is a project's, so a share
 * sign-in names none, and an entry that is not a share refuses the call.
 */
async function revokeSignedInLinks(args: SharesCreateArgs, token: string, api: string | undefined): Promise<string> {
  const refs = (args.links as unknown[]).map((ref) => String(ref ?? "").trim()).filter(Boolean);
  const unread = refs.filter((ref) => !parseArtifactRef(ref));

  if (unread.length) {
    return envelope({ ok: false, command: schema.name, status: "bad-request", error: { code: "E_BAD_REQUEST", message: `A share sign-in revokes only its own shares, and no share id could be read out of ${unread.map((ref) => JSON.stringify(ref)).join(", ")}. Nothing was sent.` }, value: { signIn: "share", links: refs } });
  }

  const results = [];

  for (const artifactId of [...new Set(refs.map((ref) => parseArtifactRef(ref) as string))]) {
    const revoked = await revokeArtifact({ artifactId, token, ref: null, ...(api ? { api } : {}) });

    if (!revoked.ok && revoked.error.status === 401) clearShareSignIn(api);

    results.push(revoked.ok ? { artifactId, revoked: revoked.data.revoked === true } : { artifactId, revoked: false, error: revoked.error.message });
  }

  const done = results.filter((row) => row.revoked).map((row) => row.artifactId);
  const value = { signIn: "share", revoked: done.length, failed: results.length - done.length, links: results };

  if (!done.length) return envelope({ ok: false, command: schema.name, status: "revoke-failed", error: { code: "E_PLATFORM", message: "No share was revoked; each link's error is in value.links." }, value });

  return envelope({ ok: true, command: schema.name, status: done.length === results.length ? "revoked" : "revoke-partial", value, hint: `${done.join(", ")} ${done.length === 1 ? "is" : "are"} revoked for good; ${done.length === 1 ? "its link and zip no longer open" : "their links and zips no longer open"}.` });
}

export function sharesBySignIn(args: SharesCreateArgs): string | null {
  const action = args.action ?? "list";
  if (action !== "list" && action !== "revoke" && action !== "extend") return null;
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

  return createShareFromBuild({ buildId: args.buildId, browser: args.browser, project: args.project, api: args.api, expiresInDays: args.expiresInDays }, local);
}

export async function handler(args: SharesCreateArgs): Promise<string> {
  return sharesWith(args, SHARES_LOCAL);
}
