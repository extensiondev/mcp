// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE } from "../lib/common-schema";
import { PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { RELEASE_ENGINE } from "../lib/audience-bodies";
import { hostedOnly } from "../lib/hosted-only";

export const schema = {
  name: RELEASE_ENGINE,
  description: "Run extension_release on extension.dev: one release of a build to a channel, its stores and who can open it, under one approval. Answers a row per destination.",
  inputSchema: {
    type: "object" as const,
    properties: {
      project: PROJECT_TOKEN_INPUT,
      buildId: { type: "string", description: "Release build commit sha." },
      channel: { type: "string", description: "Channel slug." },
      stores: { type: "array", items: { type: "string", enum: ["chrome", "firefox", "edge", "safari"] }, description: "Stores to send to." },
      audience: { type: "string", enum: ["team", "link"], description: "Who can open the channel." },
      approvalId: { type: "string", description: "Approved approval id." },
      api: API_BASE,
    },
    required: [],
  },
};

export const handler = hostedOnly(schema.name);
