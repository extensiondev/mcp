// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { envelope } from "./envelope";

export const CHANNEL_ALREADY_SERVES_BUILD = "CHANNEL_ALREADY_SERVES_BUILD";

const FALLBACK = "The channel already serves this build, so nothing was dispatched and no approval was asked.";

/* @invariant A PROMOTE THE CHANNEL ALREADY SERVES IS ANSWERED, NOT REFUSED.
 * The platform answers CHANNEL_ALREADY_SERVES_BUILD when the channel and
 * every promoted browser already hold the build and the call carries no new
 * notes or label; nothing was dispatched and no approval was minted. The
 * answer is ok with status already-served and relays the platform's
 * sentence, so an agent never reads it as a failure to fix and retry.
 */
export function alreadyServedAnswer(args: { command: string; body: unknown; value?: Record<string, unknown> }): string | undefined {
  const row = args.body && typeof args.body === "object" && !Array.isArray(args.body) ? (args.body as Record<string, unknown>) : {};

  if (row.code !== CHANNEL_ALREADY_SERVES_BUILD) return undefined;

  const said = typeof row.message === "string" && row.message.trim() ? row.message.trim() : FALLBACK;

  return envelope({
    ok: true,
    command: args.command,
    status: "already-served",
    value: { ...(args.value ?? {}), platformCode: CHANNEL_ALREADY_SERVES_BUILD, alreadyServed: true },
    hint: said,
  });
}
