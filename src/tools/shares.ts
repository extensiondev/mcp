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
import { isShareEnding, linkEnding, pickByEnding, rowByEnding, shareNamed } from "../lib/link-ending";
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
        description: "build-link, preview or both.",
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
      ending: {
        type: "string",
        description: "extend, revoke: a listed link's ending.",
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
        description: "list: all, or live only.",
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
  ending?: string;
}

function listsFromRecord(args: Record<string, unknown>): boolean {
  return (args.action === undefined || args.action === "list") && typeof args.projectPath === "string" && args.projectPath.trim() !== "";
}

const NO_MATCH_HINT = "List the links with extension_shares_manage (action: list) and name one by the ending it answers. The console's Share links page lists every link of a project, a link made before a project rename included.";

async function signInTarget(args: SharesCreateArgs, token: string, api: string | undefined, action: string): Promise<{ ok: true; id: string } | { ok: false; answer: string }> {
  const ending = typeof args.ending === "string" ? args.ending.trim() : "";

  if (!ending) {
    const id = parseArtifactRef(String(args.artifactId ?? args.url ?? ""));

    return id ? { ok: true, id } : { ok: false, answer: envelope({ ok: false, command: schema.name, status: "bad-request", error: { code: "E_BAD_REQUEST", message: `${action} needs ending, the last six characters a list answers for the link, or the share's id or one of its URLs.` } }) };
  }

  if (!isShareEnding(ending)) {
    return { ok: false, answer: envelope({ ok: false, command: schema.name, status: "bad-request", error: { code: "LINK_ENDING_INVALID", message: "A share link's ending is its last six characters, letters, digits or hyphens." } }) };
  }

  const listed = await listArtifacts({ token, ref: null, liveOnly: true, limit: 200, ...(api ? { api } : {}) });

  if (!listed.ok) {
    if (listed.error.status === 401) clearShareSignIn(api);

    return { ok: false, answer: envelope({ ok: false, command: schema.name, status: `${action}-failed`, error: { code: "LINK_ENDING_UNREADABLE", message: "Your links could not be read, so the ending could not be checked and nothing was changed." }, value: { signIn: "share", ending } }) };
  }

  const picked = pickByEnding(listed.data.artifacts.map((row) => String(row.artifactId ?? "")), ending, listed.data.truncated);

  return picked.ok ? picked : { ok: false, answer: envelope({ ok: false, command: schema.name, status: `${action}-failed`, error: { code: picked.code, message: picked.message }, value: { signIn: "share", ending }, hint: NO_MATCH_HINT }) };
}

/* @invariant A SHARE SIGN-IN READS, EXTENDS AND REVOKES ITS OWN SHARES
 * HERE. With no project login and a share sign-in stored, list, extend and
 * revoke go straight to GET, PATCH and DELETE /api/artifacts with that token
 * and no project header, because the hosted lane cannot take it (ledger
 * 1727). The token is the person, so an extend needs no approval, as a
 * revoke needs none. A link is named back by its ending, read among the
 * person's own live links, and every answer names it only by that ending.
 */
async function bySignIn(args: SharesCreateArgs, token: string): Promise<string> {
  const action = args.action ?? "list";
  const api = typeof args.api === "string" && args.api.trim() ? args.api : undefined;

  if (action === "extend") {
    const days = args.expiresInDays;

    if (typeof days !== "number" || !Number.isInteger(days) || days < 1) {
      return envelope({ ok: false, command: schema.name, status: "bad-request", error: { code: "E_BAD_REQUEST", message: "extend needs expiresInDays, a whole number of days from now." } });
    }

    const target = await signInTarget(args, token, api, "extend");
    if (!target.ok) return target.answer;

    const extended = await extendArtifact({ artifactId: target.id, expiresInDays: days, token, ref: null, ...(api ? { api } : {}) });

    if (!extended.ok) {
      if (extended.error.status === 401) clearShareSignIn(api);

      const room = (extended.body as { maxExpiresInDays?: unknown } | undefined)?.maxExpiresInDays;

      return envelope({ ok: false, command: schema.name, status: "extend-failed", error: { code: "E_PLATFORM", message: extended.error.message.split(target.id).join(shareNamed(target.id)) }, value: { signIn: "share", ending: linkEnding(target.id), ...(typeof room === "number" ? { maxExpiresInDays: room } : {}) } });
    }

    return envelope({ ok: true, command: schema.name, status: "extended", value: { signIn: "share", ...rowByEnding(extended.data) }, hint: `${upper(shareNamed(target.id))} is extended. ${shareExpirySentence(extended.data.expiresAt, extended.data.maxExpiresInDays)}` });
  }

  if (action === "revoke" && Array.isArray(args.links) && args.links.length) return revokeSignedInLinks(args, token, api);

  if (action === "revoke") {
    const target = await signInTarget(args, token, api, "revoke");
    if (!target.ok) return target.answer;

    const revoked = await revokeArtifact({ artifactId: target.id, token, ref: null, ...(api ? { api } : {}) });

    if (!revoked.ok) {
      if (revoked.error.status === 401) clearShareSignIn(api);

      return envelope({ ok: false, command: schema.name, status: "revoke-failed", error: { code: "E_PLATFORM", message: revoked.error.message.split(target.id).join(shareNamed(target.id)) }, value: { signIn: "share", ending: linkEnding(target.id) } });
    }

    return envelope({ ok: true, command: schema.name, status: "revoked", value: { signIn: "share", ...rowByEnding(revoked.data) }, hint: `${upper(shareNamed(target.id))} is revoked for good; its link and zip no longer open.` });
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
    value: { signIn: "share", shares: listed.data.artifacts.map((row) => rowByEnding(row)), count: listed.data.count, truncated: listed.data.truncated },
    hint: "These are the shares made with this machine's share sign-in, each named by its ending; extension_shares_manage (action: revoke, ending) pulls one back. Name a link to the person the same way, never by its address.",
  });
}

function upper(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/* @invariant A SHARE SIGN-IN REVOKES SEVERAL OF ITS SHARES IN ONE CALL
 * (ledger 1966). links names them, by ending, id or URL; each is read
 * before anything is sent, then each gets its own DELETE under the person's
 * own token, which needs no approval. A build link is a project's, so a
 * share sign-in names none, and an entry that is not a share refuses the
 * call without repeating what was pasted.
 */
async function revokeSignedInLinks(args: SharesCreateArgs, token: string, api: string | undefined): Promise<string> {
  const refs = (args.links as unknown[]).map((ref) => String(ref ?? "").trim()).filter(Boolean);
  const endings = refs.filter((ref) => isShareEnding(ref) && !parseArtifactRef(ref));
  const unread = refs.filter((ref) => !parseArtifactRef(ref) && !isShareEnding(ref));

  if (unread.length) {
    return envelope({ ok: false, command: schema.name, status: "bad-request", error: { code: "E_BAD_REQUEST", message: `A share sign-in revokes only its own shares, and ${unread.length} of the ${refs.length} entries in links could not be read as a share's ending, id or URL. Nothing was revoked.` } });
  }

  const ids = new Set(refs.map((ref) => parseArtifactRef(ref)).filter((id): id is string => Boolean(id)));

  if (endings.length) {
    const listed = await listArtifacts({ token, ref: null, liveOnly: true, limit: 200, ...(api ? { api } : {}) });

    if (!listed.ok) {
      if (listed.error.status === 401) clearShareSignIn(api);

      return envelope({ ok: false, command: schema.name, status: "revoke-failed", error: { code: "LINK_ENDING_UNREADABLE", message: "Your links could not be read, so the endings could not be checked and nothing was revoked." }, value: { signIn: "share" } });
    }

    const live = listed.data.artifacts.map((row) => String(row.artifactId ?? ""));

    for (const ending of endings) {
      const picked = pickByEnding(live, ending, listed.data.truncated);

      if (!picked.ok) return envelope({ ok: false, command: schema.name, status: "revoke-failed", error: { code: picked.code, message: `${ending}: ${picked.message}` }, value: { signIn: "share", ending }, hint: NO_MATCH_HINT });

      ids.add(picked.id);
    }
  }

  const results = [];

  for (const artifactId of ids) {
    const revoked = await revokeArtifact({ artifactId, token, ref: null, ...(api ? { api } : {}) });

    if (!revoked.ok && revoked.error.status === 401) clearShareSignIn(api);

    results.push(revoked.ok ? { ending: linkEnding(artifactId), revoked: revoked.data.revoked === true } : { ending: linkEnding(artifactId), revoked: false, error: revoked.error.message.split(artifactId).join(shareNamed(artifactId)) });
  }

  const done = results.filter((row) => row.revoked).map((row) => `the share link ending ${row.ending}`);
  const value = { signIn: "share", revoked: done.length, failed: results.length - done.length, links: results };

  if (!done.length) return envelope({ ok: false, command: schema.name, status: "revoke-failed", error: { code: "E_PLATFORM", message: "No share was revoked; each link's error is in value.links." }, value });

  return envelope({ ok: true, command: schema.name, status: done.length === results.length ? "revoked" : "revoke-partial", value, hint: `${upper(done.join(", "))} ${done.length === 1 ? "is" : "are"} revoked for good; ${done.length === 1 ? "its link and zip no longer open" : "their links and zips no longer open"}.` });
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
