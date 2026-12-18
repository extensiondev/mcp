// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { TOOL_RENAMES, TOOL_TWINS } from "./tool-twins";

export type DocsTier = "build" | "run" | "see" | "test" | "act" | "browsers" | "platform";

export interface ToolDocsMeta {
  tier: DocsTier;
  gate: string;
  samplePrompt: string;
}

const NONE = "none";
const SESSION = "a live dev or start session";
const DEV_SESSION = "a live dev session; extension_start keeps no console to read";
const CONTROL = "a dev session, which carries control unless started with allowControl: false";
const EVAL = "a session started with allowEval: true on extension_dev";
const CHROMIUM_SESSION = "a live Chromium dev or start session with its debug port; no allowEval";
const PLATFORM = "the server started with --features=local,platform";
const LOGIN = `${PLATFORM}, and a login`;
const EXTRAS = "the server started with extras in --features, as in --features=local,platform,extras";

export const TOOL_DOCS: Record<string, ToolDocsMeta> = {
  extension_create: { tier: "build", gate: NONE, samplePrompt: "Create a new tab extension with React in ./my-newtab" },
  extension_templates_read: { tier: "build", gate: NONE, samplePrompt: "Which templates have a side panel? Show me the source of the best one" },
  extension_docs_search: { tier: "build", gate: NONE, samplePrompt: "How does Firefox handle the sidebar API? Search the docs before you answer" },
  extension_feature_plan: { tier: "build", gate: NONE, samplePrompt: "Add an options page to this extension" },
  extension_build: { tier: "build", gate: NONE, samplePrompt: "Build this extension for Chrome and Firefox" },
  extension_dev: { tier: "run", gate: NONE, samplePrompt: "Run my extension in Chrome and let me act on it" },
  extension_start: { tier: "run", gate: NONE, samplePrompt: "Launch the production build in Edge" },
  extension_try: { tier: "run", gate: `${PLATFORM}; a public project needs no login, a private one a login for it`, samplePrompt: "Try cezaraugusto/rebeccat for me and show me what it does" },
  extension_wait: { tier: "run", gate: `${EXTRAS}; ${SESSION}`, samplePrompt: "Wait until the dev session is ready, then tell me the ports" },
  extension_stop: { tier: "run", gate: SESSION, samplePrompt: "Stop the running session and close its browser" },
  extension_manifest_validate: { tier: "see", gate: NONE, samplePrompt: "Will this manifest load on Firefox and Safari?" },
  extension_analyze: { tier: "see", gate: EXTRAS, samplePrompt: "What is in the built extension and is anything too big for the store?" },
  extension_inspect: { tier: "see", gate: SESSION, samplePrompt: "Read the DOM the content script injected on the cart page, shadow roots included" },
  extension_dom_snapshot: { tier: "see", gate: CONTROL, samplePrompt: "Snapshot the popup and tell me what it rendered" },
  extension_screenshot: { tier: "see", gate: SESSION, samplePrompt: "Open the popup and take a screenshot of it for the store listing" },
  extension_installed_read: { tier: "see", gate: `${EXTRAS}; ${SESSION}`, samplePrompt: "Which extensions are loaded in the dev browser right now?" },
  extension_logs_read: { tier: "see", gate: DEV_SESSION, samplePrompt: "Show me every log line since the session started, in order" },
  extension_doctor: { tier: "see", gate: SESSION, samplePrompt: "The session looks stuck. Diagnose it" },
  extension_theme_verify: { tier: "see", gate: EXTRAS, samplePrompt: "Does this theme manifest paint the colors it declares?" },
  extension_assert: { tier: "test", gate: SESSION, samplePrompt: "Check that the worker booted, the popup rendered and the console is clean" },
  extension_network: { tier: "test", gate: `${EXTRAS}; ${SESSION} on a Chromium browser`, samplePrompt: "Make the API answer 500 and show me what the popup renders" },
  extension_eval: { tier: "act", gate: EVAL, samplePrompt: "Evaluate chrome.runtime.id in the background and in the popup" },
  extension_storage: { tier: "act", gate: `${EXTRAS}; ${CONTROL}`, samplePrompt: "Read chrome.storage.local and set settings.theme to dark" },
  extension_reload: { tier: "act", gate: `${EXTRAS}; ${CONTROL}`, samplePrompt: "Reload the extension and confirm the worker came back" },
  extension_open: { tier: "act", gate: CONTROL, samplePrompt: "Open the side panel, then trigger the action button" },
  extension_element: { tier: "act", gate: CHROMIUM_SESSION, samplePrompt: "Click the Save button in the popup, then read the status line" },
  extension_browsers: { tier: "browsers", gate: EXTRAS, samplePrompt: "Which browsers are installed here? Install Firefox if it is missing" },
  extension_auth: { tier: "platform", gate: PLATFORM, samplePrompt: "Log this machine in to the acme/newtab project on extension.dev" },
  extension_workspace_create: { tier: "platform", gate: PLATFORM, samplePrompt: "Create a workspace called acme on extension.dev" },
  extension_project_create: { tier: "platform", gate: PLATFORM, samplePrompt: "Create the extension.dev project for this build under acme" },
  extension_preview_web: { tier: "platform", gate: `${NONE} for the local preview; share:true needs ${PLATFORM}, and a login`, samplePrompt: "Share this build with my designer" },
  extension_shares: { tier: "platform", gate: `${LOGIN}; a revoke waits for a workspace member's approval`, samplePrompt: "List every link I have shared and revoke the oldest one" },
  extension_publish: { tier: "platform", gate: `${LOGIN}; sync-captures needs a workspace owner's approval, and a link to a private project a workspace member's`, samplePrompt: "Send the latest build to my testers" },
  extension_release_promote: { tier: "platform", gate: `${LOGIN}; every release, cut and rollback needs a workspace owner's approval`, samplePrompt: "Release build 3f2a1c to the Testers channel (preview)" },
  extension_submit: { tier: "platform", gate: `${LOGIN}; dryRun: false, cancel, rollout, release, publish, sync-listing and configure-store need a workspace owner's approval`, samplePrompt: "Dry run a Chrome and Firefox store submission of the latest build" },
  extension_approvals_request: { tier: "platform", gate: `${LOGIN}; never runs the act: it asks a workspace owner (a member for a share revoke) to approve a submit, release, public visibility or channel, slug rename or share revoke, and the approved call runs through the act tool`, samplePrompt: "Ask the owner to approve submitting the latest build to Chrome" },
  extension_builds: { tier: "platform", gate: LOGIN, samplePrompt: "Why did the last build fail? Show me the Firefox log" },
  extension_builds_act: { tier: "platform", gate: `${LOGIN}; a public channel audience needs a workspace owner's approval; a channel is deleted in the console, never here`, samplePrompt: "Make a release build of the last commit" },
  extension_release_read: { tier: "platform", gate: LOGIN, samplePrompt: "Which build is live on each release channel?" },
  extension_release_destinations: { tier: "platform", gate: `${LOGIN}; one workspace owner approval names the build and every destination`, samplePrompt: "Release build 3f2a1c to the Everyone channel and the Chrome Web Store" },
  extension_share: { tier: "platform", gate: `${LOGIN}; a public link and sync-captures need a workspace owner's approval, and a link to a private project a workspace member's`, samplePrompt: "Send the latest build to my testers" },
  extension_release: { tier: "platform", gate: `${LOGIN}; one workspace owner approval names the build and every destination, and so does a version raise`, samplePrompt: "Release build 3f2a1c to the Testers channel (preview)" },
  extension_send_to_store: { tier: "platform", gate: `${LOGIN}; dryRun: true sends nothing; a send and every store act need a workspace owner's approval`, samplePrompt: "Is my extension ready for the Chrome Web Store? Then send the latest release build there" },
  extension_withdraw: { tier: "platform", gate: `${LOGIN}; every withdraw needs a workspace owner's approval`, samplePrompt: "Take the Testers channel back to the build it served before" },
  extension_audience_read: { tier: "platform", gate: LOGIN, samplePrompt: "Which build does each channel and store have now?" },
  extension_approvals: { tier: "platform", gate: `${LOGIN}; revoke needs a token a workspace owner minted`, samplePrompt: "I approved that App Review submission by mistake, revoke it" },
  extension_workspace: { tier: "platform", gate: `${LOGIN} of any project in the workspace; settings and set-visibility need that project's own login; a public visibility needs a workspace owner's approval, and so do a slug rename and a project delete`, samplePrompt: "How many builds has my workspace used this month, and which projects failed their last build?" },
};

const TWIN_PROMPTS: Record<string, string> = {
  extension_storage_read: "Read chrome.storage.local and tell me the saved theme",
  extension_storage_write: "Set settings.theme to dark in chrome.storage.local",
  extension_network_read: "Show me every request the page makes, with status and timing",
  extension_network_stub: "Make the API answer 500 and show me what the popup renders",
  extension_shares_read: "List every link I have shared",
  extension_approvals_read: "Which approvals am I still waiting on?",
  extension_approvals_revoke: "I approved that App Review submission by mistake, revoke it",
  extension_workspace_read: "How many builds has my workspace used this month, and which projects failed their last build?",
  extension_workspace_configure: "Make the newtab project public",
  extension_auth_read: "Which extension.dev logins are stored on this machine?",
  extension_auth_login: "Log this machine in to the acme/newtab project on extension.dev",
  extension_browsers_read: "Which browsers are installed here?",
  extension_browsers_install: "Install Firefox for the dev session",
  extension_builds_read: "Why did the last build fail? Show me the Firefox log",
  extension_builds_download: "Download the last Chrome build to this machine",
  extension_element_read: "Read the status line of the popup",
  extension_element_act: "Click the Save button in the popup",
};

for (const twin of TOOL_TWINS) {
  const base = TOOL_DOCS[twin.of]!;
  const gate = twin.group === "extras" && !base.gate.includes("extras") ? `${EXTRAS}; ${base.gate}` : base.gate;

  TOOL_DOCS[twin.name] = { ...base, gate, samplePrompt: TWIN_PROMPTS[twin.name] ?? base.samplePrompt };
}

for (const [name, renamed] of Object.entries(TOOL_RENAMES)) TOOL_DOCS[name] = TOOL_DOCS[renamed]!;
