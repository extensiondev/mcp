// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { API_BASE, SUBMIT_WAIT_SECONDS } from "../lib/common-schema";
import { ENVELOPE_OUTPUT_SCHEMA } from "../lib/envelope";
import { PROJECT_TOKEN_INPUT } from "../lib/credentials";
import { hostedOnly } from "../lib/hosted-only";
import { SUBMIT_READ_ACTIONS, SUBMIT_WRITE_SAFETY } from "../lib/submit-action-safety";
import { SUBMIT_DRY_RUN_TEXT } from "../lib/submit-dry-run";

import type { InputIssue } from "../lib/validate-input";

export const schema = {
  name: "extension_submit",
  description: "Submit an extension.dev build to the browser stores. A call without approvalId, or extension_approvals_request, asks an owner to approve that exact act; the call carrying it runs it, every time; extension_release_read answers reviews, extension_release_promote channels. Uploads land least public (Chrome and Edge drafts, Firefox unlisted, Safari TestFlight) unless a saved store mode says otherwise.",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: {
        type: "string",
        enum: [
          "submit",
          "sync-listing",
          "patch-listing",
          "cancel",
          "rollout",
          "release",
          "publish",
          "review",
          "configure-store",
          "connect",
          "first-submission",
          "mint-signing",
          "listing-visibility",
        ],
        default: "submit",
        description: `${SUBMIT_WRITE_SAFETY} submit: buildSha to the stores. sync-listing: listing from STORE.md. patch-listing: only the listing fields named. publish (alias review): draft to review. release (Safari): approved version on sale. cancel: withdraw from review. rollout: raise Chrome's staged rollout. configure-store: storeSettings. connect: page where the person gives the key. first-submission: a store's first listing. mint-signing (Safari): bundle id, certificates and profiles. listing-visibility: hidden.`,
      },
      project: PROJECT_TOKEN_INPUT,
      workspace: {
        type: "string",
        description: "connect: a workspace's shared account.",
      },
      browsers: {
        type: "array",
        items: {
          type: "string",
          enum: ["chrome", "firefox", "edge", "safari"],
        },
        description: "Stores; submit, publish, sync-listing and patch-listing take several under one approval.",
      },
      buildSha: {
        type: "string",
        description: "Commit sha of a completed build (extension_builds_read).",
      },
      version: {
        type: "string",
        description: "Label; default the built manifest's version.",
      },
      dryRun: {
        type: "boolean",
        description: SUBMIT_DRY_RUN_TEXT,
      },
      projectPath: {
        type: "string",
        description: "sync-listing: project root; nothing local is uploaded.",
      },
      approvalId: {
        type: "string",
        description: "Once approved, same arguments; a real submission needs a workspace owner's approval every time.",
      },
      screenshots: {
        type: "array",
        items: {
          type: "string",
        },
        description: "sync-listing: PNG screenshots in projectPath.",
      },
      useBuild: {
        type: "string",
        description: "sync-listing: a completed build's sha for icons.",
      },
      listing: {
        type: "object",
        description: "patch-listing: only the fields that change, e.g. {categories: [\"Themes\"]}.",
      },
      detail: {
        type: ["boolean", "array"],
        items: {
          type: "string",
        },
        description: "true or [\"chrome\", \"safari.subtitle\"]: those readiness rows in full.",
      },
      api: API_BASE,
      store: {
        type: "string",
        enum: ["chrome", "firefox", "edge", "safari"],
        description: "cancel, rollout (default chrome), release (safari), configure-store (required).",
      },
      storeSettings: {
        type: "object",
        properties: {
          enabled: {
            type: "boolean",
            description: "Submit to this store at all.",
          },
          submissionMode: {
            type: "string",
            description: "chrome draft-until-public|draft|public|staged, edge draft|review, firefox unlisted|listed, safari draft|review, or dry-run; public, staged, review and listed publish on review.",
          },
          sourceArchive: {
            type: "string",
            enum: ["repository", "project", "none"],
            description: "Firefox sources: repo, or folder + packages.",
          },
          releaseChannel: {
            type: "string",
            enum: ["listed", "unlisted"],
            description: "Firefox channel.",
          },
          chromeItemId: {
            type: "string",
            description: "32-letter item id.",
          },
          publisherId: {
            type: "string",
            description: "Chrome: publisher id after /devconsole/.",
          },
          edgeProductId: {
            type: "string",
            description: "Partner Center Product ID.",
          },
          firefoxAddonGuid: {
            type: "string",
            description: "Add-on GUID, never a slug.",
          },
          appStoreId: {
            type: "string",
            description: "Safari: app's Apple ID.",
          },
          bundleId: {
            type: "string",
            description: "Safari: reverse-DNS id, never dev.extension.*.",
          },
          firstSubmitted: {
            type: "boolean",
            description: "Edge, Chrome: first submitted by hand.",
          },
          storeUrl: {
            type: "string",
            description: "Edge listing or Chrome dashboard URL; \"\" clears.",
          },
          dashboardPasted: {
            type: "boolean",
            description: "Chrome: dashboard-only fields pasted.",
          },
        },
        description: "configure-store: only what changes; a publishing mode asks approval; no credentials; Safari release mode is STORE.md's `- Release:` line; TestFlight contact: betaReviewContactName, Email, Phone.",
      },
      submissionId: {
        type: "string",
        description: "cancel, publish, release: the submission; default newest.",
      },
      buildNumber: {
        type: "integer",
        minimum: 1,
        description: "Safari publish, release: TestFlight build number (default newest).",
      },
      deployPercentage: {
        type: "number",
        description: "rollout: new user share, 1 to 100, above current.",
      },
      hidden: {
        type: "boolean",
        description: "true hides Firefox's listing, false shows it, omitted reads.",
      },
      connectSession: {
        type: "string",
        description: "connect: value.connectSession to wait on.",
      },
      replace: {
        type: "boolean",
        description: "connect: true replaces a working key; only if asked. first-submission: true refills a stopped or finished Chrome fill.",
      },
      waitSeconds: SUBMIT_WAIT_SECONDS,
    },
    required: [],
  },
  outputSchema: {
    ...ENVELOPE_OUTPUT_SCHEMA,
    properties: {
      ...ENVELOPE_OUTPUT_SCHEMA.properties,
      status: {
        type: "string",
        description: "connect: workspace-store-connected opens nothing (value.account).",
      },
    },
  },
};

export const SUBMIT_ACTIONS = [...schema.inputSchema.properties.action.enum, ...SUBMIT_READ_ACTIONS];

export function invalidArgumentsHint(issues: InputIssue[]): string | undefined {
  if (!issues.some((issue) => issue.path === "action")) return undefined;

  return "The store's own state for the newest version is extension_submission_read {action: \"status\", browsers: [<store>]}, and the full store picture is extension_release_read {include: [\"stores\"]}.";
}

export const handler = hostedOnly(schema.name);
