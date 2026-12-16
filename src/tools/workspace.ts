// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE } from "../lib/common-schema";
import { CONFIRM_INPUT } from "../lib/bulk-delete";
import { hostedOnly } from "../lib/hosted-only";

export const schema = {
  name: "extension_workspace",
  description: "Read the workspace (projects, usage, settings) or change a project. configure-project sets displayName; rename-slug moves the slug, old URLs redirect. set-visibility public, public liveChannel or rename-slug needs approval. Builds spend only on build branch pushes that change the root directory. extension_auth_login: logins; extension_approvals_read lists approvals.",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: {
        type: "string",
        enum: ["info", "projects", "usage", "settings", "set-visibility", "configure-project", "rename-slug", "set-environment", "delete-project"],
        default: "info",
        description: "set-*, configure-project, rename-slug and delete-project write.",
      },
      visibility: {
        type: "string",
        enum: ["private", "public"],
        description: "private: plain call under the owner's own token; public: approve page.",
      },
      settings: {
        type: "object",
        description: "configure-project: changed fields (displayName, description, url, supportUrl, branch, rootDirectory, workspaceRoot, buildPullRequests, ignoredBranches, runWhatsNew, runExtensionExecutables, pullRequestComments, commitComments, autoCreateGitHubRelease, liveChannel); displayName renames the project.",
      },
      repo: {
        type: "string",
        description: "configure-project: each project of owner/name; written on confirm.",
      },
      slug: {
        type: "string",
        description: "rename-slug: the new slug.",
      },
      variables: {
        type: "array",
        description: "set-environment: build variables to set.",
        items: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Name.",
            },
            value: {
              type: "string",
              description: "Plain value.",
            },
            scope: {
              type: "string",
              enum: ["all", "production", "staging"],
              description: "Scope.",
            },
            note: {
              type: "string",
              description: "Note.",
            },
            secret: {
              type: "boolean",
              description: "Must be false.",
            },
          },
          required: ["name", "value"],
        },
      },
      remove: {
        type: "array",
        description: "set-environment: variables to delete; two or more take confirm.",
        items: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Name.",
            },
            scope: {
              type: "string",
              enum: ["all", "production", "staging"],
              description: "Scope.",
            },
          },
          required: ["name"],
        },
      },
      confirm: CONFIRM_INPUT,
      approvalId: {
        type: "string",
        description: "set-visibility public, rename-slug, delete-project.",
      },
      include: {
        type: "array",
        items: {
          type: "string",
          enum: ["team", "members", "tokens", "apps", "activity", "environment", "storeAccounts"],
        },
        description: "Extra read-only sections to answer with the workspace.",
      },
      workspace: {
        type: "string",
        description: "Slug.",
      },
      project: {
        type: "string",
        description: "Stored login; for settings, the project.",
      },
      api: API_BASE,
    },
    required: [],
  },
};

export const handler = hostedOnly(schema.name);
