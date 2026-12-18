// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE, ACT_WAIT_SECONDS } from "../lib/common-schema";
import { PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { RELEASE_TOOL } from "../lib/audience-bodies";
import { viewHandler } from "../lib/audience-tools";

export const schema = {
  name: RELEASE_TOOL,
  description: "Release a release build to a channel and, in the same act, send it to stores and set who can open it. One workspace owner approval names the build and every destination, and covers that set only. Answers a row per destination; extension_audience_read reads them, extension_withdraw takes one back.",
  inputSchema: {
    type: "object" as const,
    properties: {
      project: PROJECT_TOKEN_INPUT,
      buildId: {
        type: "string",
        description: "Release build commit sha, 7+ characters (extension_builds_read).",
      },
      channel: {
        type: "string",
        description: "stable (the Everyone channel), preview (the Testers channel) or a custom slug.",
      },
      stores: {
        type: "array",
        items: { type: "string", enum: ["chrome", "firefox", "edge", "safari"] },
        description: "Connected stores to send the same build to, each under its saved submission mode.",
      },
      audience: {
        type: "string",
        enum: ["team", "link"],
        description: "Who can open the channel: team (workspace members) or link (anyone with it); omitted keeps it.",
      },
      raiseVersion: {
        type: "string",
        description: "Instead of releasing: raise the source's version (patch, minor, major or an exact version) when a store holds this one.",
      },
      approvalId: {
        type: "string",
        description: "Approved approval id; a call without it asks for one.",
      },
      waitSeconds: ACT_WAIT_SECONDS,
      api: API_BASE,
    },
    required: [],
  },
};

export const handler = viewHandler(schema.name);
