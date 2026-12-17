// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { ruleDuration } from "../lib/time-rule";
import { API_BASE, waitSecondsInput } from "../lib/common-schema";
import { STORE_STATE_POLL_MS } from "../lib/store-state-wait";
import { hostedOnly } from "../lib/hosted-only";

export const schema = {
  name: "extension_release_read",
  description: "Read a project's channels, builds, stores, history, rollout and listings on extension.dev, read-only; waitSeconds waits on a store review or signing. Answers the sections include names; extension_release_promote moves a channel, extension_submit acts on stores, extension_approvals_request asks.",
  inputSchema: {
    type: "object" as const,
    properties: {
      include: {
        type: "array",
        items: {
          type: "string",
          enum: ["releases", "stores", "history", "runs", "rollout", "cut", "listing", "audience"],
        },
        default: ["releases", "stores"],
        description: "releases: channels, builds; stores: submissions, reviews; history, runs: owner only; rollout: Chrome; cut: would a release PR build; listing: listings, gaps; audience: who has which build, next step.",
      },
      since: {
        type: "string",
        description: "runs: earliest ISO date, within 30 days.",
      },
      refresh: {
        type: "array",
        items: {
          type: "string",
          enum: ["chrome", "edge", "firefox", "safari"],
        },
        description: "stores: re-read now (once per 2m).",
      },
      waitSeconds: waitSecondsInput(`stores: seconds to wait for a review or signing change, read every ${ruleDuration(STORE_STATE_POLL_MS, { sentence: true })} (with refresh, the check too)`, "0"),
      submissionId: {
        type: "string",
        description: "stores: one submission by id or 8-char prefix.",
      },
      store: {
        type: "string",
        enum: ["chrome", "firefox", "edge", "safari"],
        description: "Only this store.",
      },
      releaseId: {
        type: "string",
        description: "One release, e.g. chrome-stable.",
      },
      workspace: {
        type: "string",
        description: "Workspace slug.",
      },
      project: {
        type: "string",
        description: "Project slug.",
      },
      projectPath: {
        type: "string",
        description: "Project root; picks its project.",
      },
      api: API_BASE,
    },
    required: [],
  },
};

export const handler = hostedOnly(schema.name);
