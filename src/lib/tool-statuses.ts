// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { APPROVAL_REJECTED_STATUS } from "./approval-outcome";
import { SERVER_STALE_STATUS } from "./server-stamp";
import { OUTCOME_FAIL, OUTCOME_INCONCLUSIVE, OUTCOME_PASS } from "./verdict";

/* @invariant EACH BROWSER TOOL NAMES EVERY STATUS ITS ANSWER CAN CARRY. A
 * server that relays a browser tool's answer from a person's own session
 * cannot trust the status that answer names, so it keeps only a word this
 * table lists for that tool. A tool's set is the words its own module and
 * the modules whose answers it returns can write, the dispatcher's own
 * refusals, the twin refusals for a twin, and, where the tool returns what
 * the Extension.js act command answered, that command's statuses. A tool
 * that opens a closed surface through extension_open before reading it
 * answers every status extension_open answers, since a failed open is
 * passed through with its own status. The owner spec scans each tool's
 * modules and fails when one of them can write a word its set lacks.
 */
export const ACT_VERB_STATUSES = ["ok", "timeout", "load-refused", "not-found", "denied", "usage", "failed"] as const;

export const DISPATCHER_STATUSES = [
  "invalid-arguments",
  "internal-error",
  "unknown-tool",
  "tool-disabled",
  "project-pinned",
  "credentials-console-only",
  "starting",
  "auth-required",
  APPROVAL_REJECTED_STATUS,
  "answered",
  "error",
] as const;

export const TWIN_STATUSES = ["unknown-action", "action-not-here"] as const;

const RUN_ACT = [...ACT_VERB_STATUSES, "cli-failed", "cli-timeout", "cli-unreadable", "engine-too-old", "extension-page-unreachable", "page-not-scriptable"];

const SESSION = ["browser-required", "no-session"];

const TARGETS = ["devtools-front-end", "target-not-found", "no-matching-target", "no-surface", "no-target", "no-extension-id"];

const OPEN = [
  ...RUN_ACT,
  ...SESSION,
  "action-not-replayed",
  "already-open",
  "already-open-unverified",
  "bad-request",
  "cdp-failed",
  "cdp-timeout",
  "close-refused",
  "closed",
  "extension-reloading",
  "navigate-blocked",
  "navigate-failed",
  "navigated",
  "navigation-unconfirmed",
  "no-background",
  "no-context-menus",
  "no-extension-id",
  "no-listener",
  "no-manifest",
  "no-surface",
  "no-target",
  "opened",
  "permission-change-refused",
  "permission-not-granted",
  "permission-not-revoked",
  "popup-did-not-open",
  "popup-not-drawn",
  "popup-window-open",
  "raised",
  "replay-failed",
  "replayed",
  "surface-did-not-open",
  "surface-unconfirmed",
  "tab-not-found",
  "target-not-found",
  "targets-unreadable",
  "toolbar-click-refused",
  "triggered",
  "triggered-no-popup",
  "unknown-command",
  "unsupported",
  "unsupported-browser",
];

const OPENED_IF_CLOSED = [...OPEN, ...TARGETS, "open-unreadable"];

const GECKO_NO_SCRIPTING = ["content-world-unreachable", "page-unreachable", "rdp-failed"];

const ELEMENT = [
  ...SESSION,
  ...TARGETS,
  "acted",
  "ambiguous",
  "ambiguous-target",
  "bad-request",
  "cdp-failed",
  "cdp-timeout",
  "no-match",
  "no-visible-box",
  "not-editable",
  "page-hidden",
  "rdp-failed",
  "sent",
  "stale-target",
  "targets-unreadable",
  "text",
  "timeout",
  "unsupported-browser",
  "visible",
];

const NETWORK = [
  ...SESSION,
  "bad-request",
  "cdp-unreachable",
  "confirm-required",
  "not-supported",
  "nothing-to-clear",
  "recording-started",
  "requests-read",
  "rule-added",
  "rule-cleared",
  "rule-not-found",
  "rules-cleared",
  "rules-listed",
];

const STORAGE = [
  ...RUN_ACT,
  "browser-required",
  "bad-request",
  "set",
  "set-unconfirmed",
  "removed",
  "cleared",
  "remove-failed",
  "clear-failed",
  "remove-unconfirmed",
  "clear-unconfirmed",
];

const OWN: Readonly<Record<string, readonly string[]>> = {
  extension_reload: [...RUN_ACT, "browser-required", "reloading"],
  extension_open: OPEN,
  extension_installed_read: [...SESSION, "cdp-failed", "listed", "rdp-failed", "unsupported-browser"],
  extension_screenshot: [
    ...OPENED_IF_CLOSED,
    "ambiguous-target",
    "capture-failed",
    "capture-timeout",
    "captured",
    "devtools-capture-unanswered",
    "frame-not-capturable",
    "frame-out-of-view",
    "headless",
    "not-written",
    "rdp-failed",
    "screen-recording-denied",
    "surface-not-capturable",
    "theme-has-no-page",
    "unsupported-platform",
    "webdriver-session-ended",
    "window-not-on-screen",
  ],
  extension_eval: [
    ...OPENED_IF_CLOSED,
    ...GECKO_NO_SCRIPTING,
    "ambiguous-target",
    "condition-met",
    "content-world-orphaned",
    "control-unavailable",
    "debugger-unresponsive",
    "eval-disabled",
    "eval-failed",
    "eval-lost",
    "eval-pending",
    "eval-result-not-cloneable",
    "eval-timeout",
    "eval-unsupported",
    "evaluated",
    "page-paused",
    "safari-context-unreachable",
    "webdriver-session-ended",
  ],
  extension_dom_snapshot: [...OPENED_IF_CLOSED, ...GECKO_NO_SCRIPTING, "ambiguous-target", "listed-tabs", "listed-targets", "snapshot-failed"],
  extension_element: ELEMENT,
  extension_network: NETWORK,
  extension_storage: STORAGE,
  extension_logs_read: [
    ...SESSION,
    "control-channel-dropped",
    "control-channel-failed",
    "control-channel-refused",
    "control-channel-stale",
    "control-channel-unavailable",
    "empty",
    "no-control-channel",
    "no-log-file",
    "read",
    "stale",
  ],
  extension_inspect: [...OPENED_IF_CLOSED, ...GECKO_NO_SCRIPTING, "eval-disabled", "inspect-failed", "inspected", "inspected-partially", "no-inspectable-target"],
  extension_assert: ["bad-request", "browser-required", OUTCOME_PASS, OUTCOME_FAIL, OUTCOME_INCONCLUSIVE, SERVER_STALE_STATUS],
};

const TWINS: Readonly<Record<string, string>> = {
  extension_element_read: "extension_element",
  extension_element_act: "extension_element",
  extension_network_read: "extension_network",
  extension_network_stub: "extension_network",
  extension_storage_read: "extension_storage",
  extension_storage_write: "extension_storage",
};

const closed = (...groups: ReadonlyArray<readonly string[]>): readonly string[] => Object.freeze([...new Set(groups.flat())].sort());

export const TOOL_STATUSES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ...Object.fromEntries(Object.entries(OWN).map(([tool, words]) => [tool, closed(DISPATCHER_STATUSES, words)])),
  ...Object.fromEntries(Object.entries(TWINS).map(([twin, of]) => [twin, closed(DISPATCHER_STATUSES, TWIN_STATUSES, OWN[of]!)])),
});
