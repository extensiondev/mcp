// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { SEND_TO_STORE_TOOL } from "../lib/audience-bodies";
import { PROJECT_PATH } from "../lib/common-schema";
import { viewHandler } from "../lib/audience-tools";
import { schema as engine } from "./submit";

type Property = Record<string, unknown>;

const { action, browsers, dryRun, approvalId, projectPath: _projectPath, ...rest } = engine.inputSchema.properties as Record<string, Property> & { action: Property; browsers: Property; dryRun: Property; approvalId: Property; projectPath: Property };

export const SEND_TO_STORE_ACTIONS = (action.enum as string[]).filter((name) => name !== "cancel");

export const schema = {
  name: SEND_TO_STORE_TOOL,
  description: "Send an extension.dev release build to the browser stores, or run a store step (listing, settings, review). A call without approvalId asks an owner to approve that exact act. Answers each store's row; extension_release also releases to a channel, extension_withdraw takes one back. Uploads land least public (drafts, Firefox unlisted, Safari TestFlight) unless a saved store mode says otherwise.",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: {
        ...action,
        enum: SEND_TO_STORE_ACTIONS,
        description: "An act with no approvalId runs only on an owner's approval of that exact act: it answers the approval link, or a client showing the link holds the call until approved. submit: buildSha to the stores. sync-listing: listing from STORE.md. patch-listing: named fields. publish (alias review): draft to review. release (Safari): approved version on sale. rollout: raise Chrome's staged rollout. configure-store: storeSettings. connect: page where the person gives the key. first-submission: a store's first listing. mint-signing (Safari): signing assets. listing-visibility: hidden.",
      },
      ...rest,
      browsers: {
        ...browsers,
        description: "Stores; submit, publish, sync-listing take several under one approval. dryRun without it reads Chrome alone.",
      },
      projectPath: PROJECT_PATH,
      dryRun: {
        ...dryRun,
        description: "submit: true sends nothing and answers what each store still needs (sync-listing: what it would write).",
      },
      approvalId: {
        ...approvalId,
        description: "Once approved, same arguments; a real send needs a workspace owner's approval every time.",
      },
    },
    required: [],
  },
  outputSchema: engine.outputSchema,
};

export const handler = viewHandler(schema.name);
