// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE, ACT_WAIT_SECONDS } from "../lib/common-schema";
import { PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { SHARE_TOOL } from "../lib/audience-bodies";
import { viewHandler } from "../lib/audience-tools";

export const schema = {
  name: SHARE_TOOL,
  description: "Share a build: make a link testers open, or give one more days. A build link is a page with a download and a run command per browser, a channel link always opens a channel's newest build, a preview link runs it in a browser tab. Answers the link; extension_shares_read lists links, extension_withdraw revokes one. A public link asks an owner's approval.",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: {
        type: "string",
        enum: ["create", "extend", "sync-captures"],
        default: "create",
        description: "create: a new link; extend: more days on a preview link; sync-captures: captures/{browser}/*.png, else STORE.md screenshots, to the build pages (approval).",
      },
      kind: {
        type: "string",
        enum: ["build-link", "preview"],
        default: "build-link",
        description: "build-link: download page (a channel link on a public project); preview: emulator link.",
      },
      project: PROJECT_TOKEN_INPUT,
      buildSha: {
        type: "string",
        description: "Build commit sha (extension_builds_read); not with channel.",
      },
      channel: {
        type: "string",
        description: "build-link: link a channel's newest build, e.g. stable (Everyone), preview (Testers).",
      },
      browser: {
        type: "string",
        description: "preview: browser (default chrome).",
      },
      browsers: {
        type: "array",
        items: { type: "string", enum: ["chrome", "firefox", "edge", "safari"] },
        description: "sync-captures: browsers, one approval each.",
      },
      link: {
        type: "string",
        description: "extend: the preview link's gen_ id or URL.",
      },
      expiresInDays: {
        type: "integer",
        description: "Days the link stays open (build link default 7).",
      },
      projectPath: {
        type: "string",
        description: "sync-captures: project root.",
      },
      force: {
        type: "boolean",
        description: "build-link: share despite failed checks.",
      },
      dryRun: {
        type: "boolean",
        description: "true sends nothing and answers what the call would send.",
      },
      approvalId: {
        type: "string",
        description: "Approved approval id, when the link asked for one.",
      },
      waitSeconds: ACT_WAIT_SECONDS,
      api: API_BASE,
    },
    required: [],
  },
};

export const handler = viewHandler(schema.name);
