// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { envelope } from "./envelope";
import { openProjectApi, projectApiGet, projectApiOpenFailure, projectApiReadFailure } from "./project-api";
import { channelPhrase } from "./publish-link";
import { resolveProjectRef } from "./registry";
import { isRow, text } from "./row";
import { storeNames } from "./store-connection";
import { raiseVersionStep } from "./version-not-higher";

const COMMAND = "extension_release_read";
const UNREADABLE_CODE = "AUDIENCE_UNREADABLE";
const DEFAULT_RETRY_SECONDS = 30;

type Row = Record<string, unknown>;

const RELEASE_BUILD_FIRST =
  'Make a release build first: extension_builds_act {action: "rebuild", buildEnv: "production"} builds the source the platform holds now; a test build serves the Testers channel and never a store or the Everyone channel.';

export interface AudienceScope {
  workspace?: string;
  project?: string;
  api?: string;
}

function buildPhrase(build: unknown): string {
  if (!isRow(build)) return "no build";

  const version = text(build.version);
  const facts = [typeof build.buildNumber === "number" ? `#${build.buildNumber}` : "", text(build.sha)].filter(Boolean).join(", ");

  return `release build ${version || "with no version"}${facts ? ` (${facts})` : ""}`;
}

function testBuildPhrase(build: Row): string {
  const facts = [typeof build.buildNumber === "number" ? `#${build.buildNumber}` : "", text(build.sha)].filter(Boolean).join(", ");

  return `test build ${text(build.version) || "with no version"}${facts ? ` (${facts})` : ""}`;
}

function rebuildAsRelease(newestTest: unknown): string {
  if (!isRow(newestTest) || !text(newestTest.sha)) return RELEASE_BUILD_FIRST;

  return `Rebuild ${testBuildPhrase(newestTest)} as a release build to send it to Everyone and the stores: extension_builds_act {action: "rebuild", buildId: "${text(newestTest.sha)}", buildEnv: "production"}; if the source changed since that build, the same call without buildId builds the current source.`;
}

function versionOf(build: unknown): string {
  return isRow(build) && text(build.version) ? text(build.version) : "an unversioned build";
}

const BROWSER_NAMES: Record<string, string> = { chrome: "Chrome", firefox: "Firefox", edge: "Edge", safari: "Safari" };

function heldPhrase(row: Row): string {
  const pins = (Array.isArray(row.byBrowser) ? row.byBrowser : []).filter((pin): pin is Row => isRow(pin) && isRow(pin.build) && Boolean(BROWSER_NAMES[text(pin.browser)]));
  if (!pins.length) return buildPhrase(row.has);

  const whole = (row.byBrowser as unknown[]).find((pin): pin is Row => isRow(pin) && text(pin.browser) === "all" && isRow(pin.build));
  const named = pins.map((pin) => `${BROWSER_NAMES[text(pin.browser)]} on ${buildPhrase(pin.build)}`);

  return `${named.join(", ")}${whole ? ` and every other browser on ${buildPhrase(whole.build)}` : ""}`;
}

function channelStep(row: Row, newest: unknown): string {
  const id = text(row.id);
  const sha = isRow(newest) ? text(newest.sha) : "";
  const call = `extension_release_promote {buildId: "${sha || "<sha>"}", channel: "${id}"}`;

  if (text(row.nextStep) === "first-release") return `To give ${channelPhrase(id)} its first build, ${buildPhrase(newest)}, call ${call}.`;

  return `To move ${channelPhrase(id)} from ${heldPhrase(row)} to ${buildPhrase(newest)}, call ${call}.`;
}

function storeStep(row: Row, newest: unknown): string {
  const id = text(row.id);
  const store = storeNames([id]);
  const step = text(row.nextStep);

  if (step === "connect") return `To reach ${store}, connect it first: extension_submit {action: "connect", store: "${id}"}.`;

  if (step === "wait-for-review") {
    const review = isRow(row.inReview) ? row.inReview : {};
    const phase = text(review.phase);

    return `${store} is reviewing ${text(review.version) || "a submission"}${phase ? ` (${phase})` : ""}; read it later with extension_submission_read {action: "status", browsers: ["${id}"]}.`;
  }

  if (step === "raise-version") return raiseVersionStep(id, isRow(row.live) ? text(row.live.version) || null : null, isRow(row.candidate) ? text(row.candidate.version) || null : null);

  const candidate = isRow(row.candidate) ? row.candidate : null;

  if (!candidate) return `No release build built for ${store} yet, so there is nothing to send it.`;

  const live = isRow(row.live) ? ` (live: ${versionOf(row.live)})` : "";
  const newer = isRow(newest) && text(newest.sha) && text(newest.sha) !== text(candidate.sha) ? `; the newer ${buildPhrase(newest)} did not build for it` : "";

  return `To send ${buildPhrase(candidate)} to ${store}${live}, call extension_submit {buildSha: "${text(candidate.sha)}", browsers: ["${id}"]}${newer}.`;
}

function audienceHint(newest: unknown, destinations: Row[], newestTest: unknown = null): string {
  if (!isRow(newest)) {
    const testBuilt = isRow(newestTest) || destinations.some((row) => row.kind === "channel" && isRow(row.has));

    return testBuilt
      ? `This project has no passing release build yet, only test builds. ${rebuildAsRelease(newestTest)}`
      : `This project has no passing release build yet. ${RELEASE_BUILD_FIRST}`;
  }

  const lead = `Newest release build: ${buildPhrase(newest).replace(/^release build /, "")}.`;
  const steps = destinations
    .filter((row) => text(row.nextStep) && text(row.nextStep) !== "none")
    .map((row) => (row.kind === "store" ? storeStep(row, newest) : channelStep(row, newest)));

  return [lead, ...(steps.length ? steps : ["Every channel and store is where it should be; nothing needs a step."])].join(" ");
}

/* @invariant THE AUDIENCE READ IS ONE CALL AND THE PLATFORM'S OWN ROWS. www
 * reconciles each channel and store into one row with its next step; this
 * read passes those rows on as they came and only words the steps, naming
 * for a store the build it can take (candidate), never the newest. A route
 * that is not deployed answers that it is not served yet, and an unreadable
 * index answers when to read again.
 */
export async function readAudience(scope: AudienceScope): Promise<string> {
  const ref = resolveProjectRef(scope);

  if (!ref) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "auth-required",
      value: {},
      error: { code: "E_AUTH_REQUIRED", name: "AudienceInputError", message: "No project to read. Run extension_auth_login (action: login), which names the project, or pass workspace + project explicitly." },
    });
  }

  const where = { workspace: ref.workspace, project: ref.project };
  const named = Boolean(scope.workspace || scope.project);
  const opened = await openProjectApi({ command: COMMAND, project: named ? `${ref.workspace}/${ref.project}` : undefined, api: scope.api, expect: where, renew: true });

  if (!opened.ok) return projectApiOpenFailure(COMMAND, opened, { api: scope.api, name: "Audience", value: where });

  const read = await projectApiGet<Row>(opened.api, "audience");

  if (!read.ok && read.status === 503 && read.code === UNREADABLE_CODE) {
    const seconds = read.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS;

    return envelope({
      ok: false,
      command: COMMAND,
      status: "unavailable",
      value: { ...where, retryAfterSeconds: seconds },
      error: { code: "E_STATUS_UNAVAILABLE", name: "AudienceUnreadable", platformCode: UNREADABLE_CODE, message: read.message },
      hint: `The platform could not read this project's builds or channels just now (Retry-After: ${seconds}). Read include ["audience"] again in ${seconds}s; nothing is known about who has which build until then.`,
    });
  }

  if (!read.ok && read.status === 404 && !read.code) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "not-served",
      value: where,
      error: { code: "E_NOT_IMPLEMENTED", name: "AudienceNotServed", message: `${opened.api.base} does not serve the audience read yet.` },
      hint: 'This platform does not serve the audience read yet; include ["releases", "stores"] answers the channels and stores separately.',
    });
  }

  if (!read.ok) return projectApiReadFailure(COMMAND, read, { api: scope.api, name: "Audience", value: where, context: where });

  const destinations = Array.isArray(read.json.destinations) ? read.json.destinations.filter(isRow) : null;

  if (!destinations) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "unavailable",
      value: where,
      error: { code: "E_PLATFORM", name: "AudienceShape", message: `${opened.api.base} answered the audience read without destinations.` },
    });
  }

  const newest = isRow(read.json.newest) ? read.json.newest : null;
  const newestTest = isRow(read.json.newestTest) ? read.json.newestTest : null;

  return envelope({
    ok: true,
    command: COMMAND,
    status: "read",
    value: { ...where, newest, ...(newestTest ? { newestTest } : {}), destinations },
    hint: audienceHint(newest, destinations, newestTest),
  });
}
