// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { ACT_WAIT_SECONDS, API_BASE } from "../lib/common-schema";
import { PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { hostedOnly } from "../lib/hosted-only";

export const schema = {
  name: "extension_release_promote",
  description: "Release a build to a channel, cut a version bump, or roll back. Each act needs an owner's approval every time; a call without approvalId, or extension_approvals_request, asks it. The Testers channel (preview) needs no promote: it gets each build unless pinned. The Everyone channel (stable) and others take release builds (production). Stores: extension_submit; extension_release_read answers status. Its rollback moves a channel, never a store version.",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: {
        type: "string",
        enum: ["promote", "cut", "rollback", "notes"],
        default: "promote",
        description: "promote: channel to buildId; cut: version bump, as a pull request or, for uploaded source, in the stored source with a build; rollback: previous build; notes: replace a channel's releaseNotes.",
      },
      project: PROJECT_TOKEN_INPUT,
      buildId: {
        type: "string",
        description: "Build commit sha (7+ characters).",
      },
      channel: {
        type: "string",
        description: "Channel slug, e.g. stable (Everyone), preview (Testers).",
      },
      level: {
        type: "string",
        enum: ["patch", "minor", "major"],
        description: "cut: version bump (default patch).",
      },
      sourceChannel: {
        type: "string",
        description: "Channel to promote from (inferred).",
      },
      browsers: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Browsers; default the build's index, which falls back to chrome alone.",
      },
      version: {
        type: "string",
        description: "Version label; cut: the exact version.",
      },
      releaseNotes: {
        type: "string",
        description: "Markdown, shown on the approval page and the build's public What's New, ahead of the store listing's notes.",
      },
      dryRun: {
        type: "boolean",
        description: "true sends nothing and answers what the call would send.",
      },
      approvalId: {
        type: "string",
        description: "Approved approval id; every release needs a workspace owner's approval.",
      },
      waitSeconds: ACT_WAIT_SECONDS,
      api: API_BASE,
    },
    required: [],
  },
};

export const handler = hostedOnly(schema.name);
