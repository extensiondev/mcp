// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE, ACT_WAIT_SECONDS } from "../lib/common-schema";
import { PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { WITHDRAW_TOOL } from "../lib/audience-bodies";
import { viewHandler } from "../lib/audience-tools";

export const schema = {
  name: WITHDRAW_TOOL,
  description: "Withdraw a build from one destination: a channel returns to the build it served before, a store submission leaves review, a share link stops opening for good. Answers what the destination holds now; extension_audience_read reads every destination, extension_shares_read every link, and extension_release sends a build out again. Each withdraw asks a workspace owner's approval.",
  inputSchema: {
    type: "object" as const,
    properties: {
      project: PROJECT_TOKEN_INPUT,
      channel: {
        type: "string",
        description: "A channel to roll back, e.g. stable (Everyone), preview (Testers).",
      },
      store: {
        type: "string",
        enum: ["chrome", "firefox", "edge", "safari"],
        description: "A store whose submission leaves review.",
      },
      submissionId: {
        type: "string",
        description: "store: the submission; default the newest.",
      },
      link: {
        type: "string",
        description: "A share link to revoke: its gen_ id, a build link's tokenId, or its URL.",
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
