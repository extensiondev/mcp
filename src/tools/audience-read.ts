// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE } from "../lib/common-schema";
import { AUDIENCE_READ_TOOL } from "../lib/audience-bodies";
import { viewHandler } from "../lib/audience-tools";

export const schema = {
  name: AUDIENCE_READ_TOOL,
  description: "Read who has which build: a row per channel and store with the build it holds, the newest release build it could take, whether it auto-updates, and the next step; history: true answers past releases. extension_release, extension_send_to_store and extension_withdraw act on a row.",
  inputSchema: {
    type: "object" as const,
    properties: {
      workspace: {
        type: "string",
        description: "Workspace slug.",
      },
      project: {
        type: "string",
        description: "Project slug, or '{workspace}/{project}'.",
      },
      projectPath: {
        type: "string",
        description: "Project root; picks its project.",
      },
      history: {
        type: "boolean",
        description: "Release history, newest first: per change the build (#N, sha), channel or store, who and when.",
      },
      api: API_BASE,
    },
    required: [],
  },
};

export const handler = viewHandler(schema.name);
