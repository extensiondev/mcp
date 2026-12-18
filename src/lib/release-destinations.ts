// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  RELEASE_DESTINATIONS_ACTION,
  RELEASE_DESTINATIONS_PATH,
  RELEASE_TOOL,
  releaseAnswerOf,
  releaseHint,
  releaseRequestOf,
  releaseScopeFits,
  releaseStatusOf,
} from "./audience-bodies";
import { envelope } from "./envelope";
import { channelPhrase } from "./publish-link";
import { badShipRequest, openShipApi, runShipAct } from "./ship-act";
import { storeNames } from "./store-connection";

type Args = Record<string, unknown>;

const RELEASE_REASON =
  "It changes what the people on that channel get, sends the same build to every store it names under that store's saved submission mode, and can change who can open the channel; a workspace owner approves this exact set once, and a store left out of it is not sent anything.";

const STATE_READ = "extension_audience_read for who has which build";

/* @invariant A RELEASE IS ONE ACT ON ONE APPROVAL. extension_release sends
 * www's release-with-destinations body once: the channel and build, the
 * stores, and who can open the channel. The first call answers the approval
 * page for exactly that set; the call carrying the approved id runs it, and
 * the answer is a row per destination as www reported it, so a store that
 * refused is named with its reason while the channel release stands.
 */
export async function releaseWithDestinations(args: Args): Promise<string> {
  const read = releaseRequestOf(args);

  if (!read.ok) return badShipRequest(RELEASE_TOOL, "release", "ReleaseInputError", `${read.message} Nothing was sent.`);

  const body = read.body;
  const stores = body.destinations?.stores ?? [];
  const value = { channel: body.channel, buildId: body.buildId, stores, ...(body.audience ? { audience: body.audience } : {}) };
  const opened = await openShipApi(RELEASE_TOOL, { project: typeof args.project === "string" ? args.project : undefined, api: typeof args.api === "string" ? args.api : undefined }, value);

  if ("refused" in opened) return opened.refused;

  const { approvalId, ...sent } = body;
  const where = [channelPhrase(body.channel), ...(stores.length ? [storeNames(stores)] : [])].join(" and ");
  const ran = await runShipAct(
    {
      command: RELEASE_TOOL,
      act: "release",
      action: RELEASE_DESTINATIONS_ACTION,
      route: RELEASE_DESTINATIONS_PATH,
      body: sent,
      approvalId,
      description: `Release build ${body.buildId.slice(0, 7)} to ${where}${body.audience ? `, open to ${body.audience === "team" ? "workspace members only" : "anyone with the link"}` : ""}.`,
      reason: RELEASE_REASON,
      stateRead: STATE_READ,
      scopeFits: (scope) => releaseScopeFits(scope, body),
      project: typeof args.project === "string" ? args.project : undefined,
      apiHint: typeof args.api === "string" ? args.api : undefined,
      value,
    },
    opened.api,
  );

  if (!ran.ok) return ran.out;

  const answer = releaseAnswerOf(ran.json);

  if (!answer) {
    return envelope({
      ok: false,
      command: RELEASE_TOOL,
      status: "release-unread",
      value: { ...value, ...(approvalId ? { approvalId } : {}) },
      error: { code: "E_PLATFORM", name: "ReleaseAnswerShape", message: "extension.dev took the release but answered without its release row, so what reached each destination is not known here." },
      hint: `Read ${STATE_READ} before releasing again; ${approvalId ? `approval ${approvalId} may be spent.` : "no approval was spent."}`,
    });
  }

  const status = releaseStatusOf(answer);
  const shown = { ...value, ...(approvalId ? { approvalId } : {}), release: answer.release, audience: answer.audience, destinations: answer.stores };

  if (status === "release-refused") {
    return envelope({
      ok: false,
      command: RELEASE_TOOL,
      status,
      value: shown,
      error: { code: "E_PLATFORM", name: "ReleaseRefused", ...(answer.release.code ? { platformCode: answer.release.code } : {}), message: answer.release.message || "extension.dev refused the release." },
      hint: releaseHint(answer),
    });
  }

  return envelope({ ok: true, command: RELEASE_TOOL, status, value: shown, hint: releaseHint(answer) });
}
