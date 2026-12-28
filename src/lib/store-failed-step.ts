// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { ConsoleProjectPage } from "@extension.dev/urls/paths";

import { consoleProjectUrl } from "./console-urls";
import { nextStep, storeLabel, type NextStep } from "./store-connection";

import type { ProjectRef } from "./registry";

/* @invariant A FAILED RECORD NEVER GETS THE DONE SENTENCE, AND THE STORE'S
 * TEXT NEVER SITS IN THE LINE SAID TO THE PERSON. A record that reads failed
 * says which store, that nothing is in review, and that the same build is
 * submitted again once the cause is fixed, and points to the store's
 * submission page in console. The store's own text rides in the value only,
 * never in the say line, and neither is our own fallback for it; "refused"
 * is said only where the caller marks the store's answer as read, otherwise
 * "failed". Nothing in a message is parsed for meaning.
 *
 * A RUN THAT STOPPED AT ITS OWN STEP IS NOT THE STORE'S ANSWER. The caller
 * marks such a row with stoppedStep; the say line keeps that the store was
 * never called, names the step only when the name has a plain shape, and the
 * step's own line rides in the value.
 */
const SUBMISSION_STORES: ReadonlySet<string> = new Set(["chrome", "edge", "firefox", "safari"]);

const PLAIN_STEP_NAME = /^[A-Za-z0-9 ._-]{1,64}$/;

export interface SubmissionPlace {
  ref: ProjectRef | null;
  api?: string;
}

export interface PublishOutcome {
  store: string;
  message?: string;
  read?: boolean;
}

export interface SubmitOutcome extends PublishOutcome {
  stoppedStep?: string;
}

export interface StoreMessage {
  store: string;
  message: string;
  read: boolean;
  stoppedStep?: string;
}

export interface StoreFailedStep {
  nextStep: NextStep;
  value: { storeMessages: StoreMessage[] };
}

function submissionStoreName(store: string): string {
  return SUBMISSION_STORES.has(store) ? storeLabel(store) : "the store";
}

function storeSubmissionsUrl(store: string, place: SubmissionPlace): string {
  const page = SUBMISSION_STORES.has(store) ? ConsoleProjectPage.submissionsStore(store) : ConsoleProjectPage.submissions;

  return consoleProjectUrl(place.ref, page, place.api);
}

function storeMessageOf(row: SubmitOutcome): StoreMessage {
  const message: StoreMessage = { store: String(row.store ?? "").trim(), message: String(row.message ?? "").trim(), read: row.read === true };

  return typeof row.stoppedStep === "string" ? { ...message, read: false, stoppedStep: row.stoppedStep.trim() } : message;
}

function storeOutcomeSentence(row: StoreMessage, act: string, place: SubmissionPlace): string {
  const name = submissionStoreName(row.store);
  const outcome = row.read ? `${name} refused the ${act}` : `The ${act} to ${name} failed`;

  return `${outcome}; its page in console is ${storeSubmissionsUrl(row.store, place)}.`;
}

function stoppedSentence(row: StoreMessage): string {
  const step = PLAIN_STEP_NAME.test(row.stoppedStep ?? "") ? `its own step "${row.stoppedStep}"` : "one of its own steps";

  return `The submit run for ${submissionStoreName(row.store)} stopped at ${step} before the store was called.`;
}

export function submitFailedStep(outcomes: SubmitOutcome[], place: SubmissionPlace): StoreFailedStep {
  const rows = outcomes.map(storeMessageOf);
  const stopped = rows.filter((row) => row.stoppedStep !== undefined);
  const answered = rows.filter((row) => row.stoppedStep === undefined);
  const stoppedSay = stopped.map(stoppedSentence).join(" ");
  const answeredSay = answered.length
    ? `The submission did not go through; nothing is in review. ${answered.map((row) => storeOutcomeSentence(row, "submission", place)).join(" ")}`
    : "Nothing was sent to a store and nothing is in review.";
  const page = storeSubmissionsUrl(answered[0]?.store ?? stopped[0]?.store ?? "", place);
  const pageSay = answered.length ? "" : ` ${page} shows the submission.`;

  return {
    nextStep: nextStep("resubmit", `${stoppedSay ? `${stoppedSay} ` : ""}${answeredSay}${pageSay} Fix the cause, then submit the same build again.`, page),
    value: { storeMessages: rows },
  };
}

export function runPublishRefusedStep(outcomes: PublishOutcome[], place: SubmissionPlace): StoreFailedStep {
  const rows = outcomes.map((row) => storeMessageOf({ store: row.store, message: row.message, read: row.read }));
  const page = storeSubmissionsUrl(rows[0]?.store ?? "", place);

  return {
    nextStep: nextStep(
      "watch",
      `The upload landed as a draft, and the run's own publish step did not go through; nothing is in review. ${rows.map((row) => storeOutcomeSentence(row, "publish", place)).join(" ")} Fix the cause, then say publish for that draft.`,
      page,
    ),
    value: { storeMessages: rows },
  };
}
