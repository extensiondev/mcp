// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { consoleProjectUrl } from "./console-urls";
import { GRANT_QUERY, REGISTRY_TOKEN_QUERY } from "./package-address";
import { shellPath, shellUrl, unshellUrl } from "./shell-words";
import { ruleDeadline, ruleStopDay } from "./time-rule";

import type { ProjectRef } from "./registry";

export { shellPath, shellUrl, unshellUrl };

export const VISIBILITY_SOURCE = "extension.dev project settings";

export interface PublishLink {
  kind: "build" | "channel" | "preview";
  url: string;
  id: string | null;
  expiresAt: string | null;
  pointsAt: string;
  audience: string;
  scope: string | null;
  renewBy?: { tool: "extension_publish"; args: Record<string, unknown> };
}

export interface LinkInput {
  data: Record<string, unknown>;
  channel: string | null;
  ref: ProjectRef | null;
  ttlHours?: number;
  project?: string;
  api?: string;
}

export function expiryOf(value: unknown): {
  iso: string | null;
  epoch: number | null;
} {
  const ms =
    typeof value === "number" && Number.isFinite(value)
      ? value > 1e12
        ? value
        : value * 1000
      : typeof value === "string" && value.trim() !== ""
        ? Date.parse(value)
        : Number.NaN;

  if (!Number.isFinite(ms)) return { iso: null, epoch: null };

  return { iso: new Date(ms).toISOString(), epoch: Math.floor(ms / 1000) };
}

export function spokenDate(iso: string): string {
  return ruleDeadline(new Date(iso));
}

function stopsLine(iso: string | null | undefined): string {
  const at = iso ? new Date(iso) : null;

  return at && Number.isFinite(at.getTime()) ? ` This link stops working on ${ruleStopDay(at)}.` : "";
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function platformLink(value: unknown): PublishLink | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const row = value as Record<string, unknown>;

  if ((row.kind !== "build" && row.kind !== "channel") || !text(row.url))
    {return null;}

  return {
    ...(row as unknown as PublishLink),
    id: text(row.id) || null,
    expiresAt: expiryOf(row.expiresAt).iso,
    scope: typeof row.scope === "string" ? row.scope : null,
  };
}

function channelOf(link: PublishLink, fallback: string | null): string {
  return /^latest in (.+)$/.exec(link.pointsAt)?.[1] ?? fallback ?? "release";
}

const CHANNEL_NAMES: Record<string, string> = { stable: "Everyone", preview: "Testers" };

export function channelPhrase(slug: string): string {
  const name = CHANNEL_NAMES[slug];

  return name ? `the ${name} channel (${slug})` : `the ${slug} channel`;
}

export function nameOf(
  data: Record<string, unknown>,
  ref: ProjectRef | null,
): string {
  return (
    text(data.extensionName) ||
    text(data.projectName) ||
    text(data.displayName) ||
    text(data.name) ||
    ref?.project ||
    "the extension"
  );
}

const SENDABLE_NAME_MAX = 75;

const NAME_CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

const NAME_CARRIES_ADDRESS = /[a-z][a-z0-9+.-]*:\/\/|www\.|[a-z0-9-]+\.[a-z]{2,}(?![a-z0-9])/i;

/* @invariant A LINE A PERSON SENDS ON NAMES THE EXTENSION ONLY IN WORDS.
 * value.tellThem is the one field the model is told to pass on as it is, and
 * the name in it is manifest text. The name goes in with control and format
 * characters taken out and spaces collapsed, at most the manifest's own 75
 * characters, and with no scheme, www. or dotted domain; a name that fails
 * any of that is replaced by the project slug.
 */
export function sendableName(name: string, slug: string): string {
  const line = name.replace(NAME_CONTROL, " ").replace(/\s+/g, " ").trim();

  return line && line.length <= SENDABLE_NAME_MAX && !NAME_CARRIES_ADDRESS.test(line) ? line : slug;
}

/* @invariant THE LINK HANDED OUT NAMES THE BUILD THE WAY THE PAGE DOES. The
 * build page canonicalizes its address to the seven character sha, the run
 * commands beside the link already use it, and a platform that minted the
 * page link with the forty character sha made it the one address in the
 * answer that read differently from the page it opened (ledger 435). The
 * share resolver matches a prefix either way, so only the address changes. */
const LONG_PAGE_SHA = /\/builds\/([0-9a-f]{40})(?=[/?#]|$)/i;

export function pageShaShortened(url: string): string {
  return url.replace(LONG_PAGE_SHA, (_match, sha: string) => `/builds/${sha.slice(0, 7).toLowerCase()}`);
}

export function shortenPageShas(data: Record<string, unknown>): void {
  if (typeof data.shareUrl === "string") data.shareUrl = pageShaShortened(data.shareUrl);

  const link = data.link;

  if (link && typeof link === "object" && typeof (link as Record<string, unknown>).url === "string") {
    (link as Record<string, unknown>).url = pageShaShortened((link as Record<string, unknown>).url as string);
  }
}

export function nameMismatchNote(
  data: Record<string, unknown>,
  settingsUrl: string | null,
): string | null {
  const extensionName = text(data.extensionName);
  const projectName = text(data.projectName);

  if (!extensionName || !projectName || extensionName === projectName)
    {return null;}

  return `The build's manifest names the extension "${extensionName}" while the project's display name on extension.dev is "${projectName}"; the tester message uses the manifest name. To match them, rename the project with extension_workspace_configure {action: "configure-project", settings: {displayName: ${JSON.stringify(extensionName)}}}, a plain owner call that keeps the slug, URLs and logins; the console's project settings${settingsUrl ? ` (${settingsUrl})` : ""} change it too.`;
}

export function pageLine(
  link: PublishLink,
  name: string,
  fallbackChannel: string | null,
): string {
  const lead = link.kind === "preview" ? `Here is ${name} to try: ${link.url}.` : `Here is the install page for ${name}: ${link.url}.`;

  if (link.kind === "channel")
    {return `${lead} It always opens the newest build on ${channelPhrase(channelOf(link, fallbackChannel))}.${stopsLine(link.expiresAt)}`;}

  return `${lead}${stopsLine(link.expiresAt)}`;
}

export interface RunCommand {
  browser: string;
  url: string;
}

export function runCommandsOf(commands: Array<[string, string]>): RunCommand[] {
  return commands
    .map(([browser, command]) => {
      const raw =
        /^npx -y extension@latest preview\s+(\S+)/.exec(command)?.[1] ?? "";

      return { browser, url: unshellUrl(raw) };
    })
    .filter((row) => row.url !== "");
}

export function carriesShareToken(commands: RunCommand[]): boolean {
  return commands.some((row) => GRANT_QUERY.test(row.url));
}

export function carriesRegistryToken(commands: RunCommand[]): boolean {
  return commands.some((row) => REGISTRY_TOKEN_QUERY.test(row.url));
}

function titled(browser: string): string {
  return browser ? browser.charAt(0).toUpperCase() + browser.slice(1) : browser;
}

function joined(names: string[]): string {
  return names.length <= 1
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function firstRun(
  commands: RunCommand[],
): { run: RunCommand; others: string[] } | null {
  const run =
    commands.find((row) => row.browser.toLowerCase() === "chrome") ??
    commands[0];

  if (!run) return null;

  return {
    run,
    others: commands
      .filter((row) => row !== run)
      .map((row) => titled(row.browser)),
  };
}

export function runText(run: RunCommand): string {
  return `\`npx -y extension@latest preview ${shellUrl(run.url)} --browser=${run.browser}\``;
}

export function heldRunLine(commands: RunCommand[]): string {
  const first = firstRun(commands);

  if (!first)
    {return "The page opens once extension.dev opens; this build has no run command to use until then.";}

  const swap = first.others.length
    ? ` (${joined(first.others)}: swap the browser name twice)`
    : "";

  return `The page opens once extension.dev opens; until then run ${runText(first.run)}${swap}.`;
}

export function longHeldLines(
  name: string,
  link: PublishLink,
  commands: RunCommand[],
): string | null {
  const first = firstRun(commands);

  if (!first) return null;

  const until = stopsLine(link.expiresAt);
  const ask = first.others.length
    ? `\nAsk me for ${first.others.join(" or ")}.`
    : "";

  return `Here is ${name} to try: run ${runText(first.run)}.${until}${ask}`;
}

export type LinkFields = Record<string, unknown> & {
  sendUrl: string;
  pageLine: string;
  name: string;
  send: PublishLink;
};

export function publishLinkFields(input: LinkInput): LinkFields {
  const { data, channel, ref } = input;
  const isPublic = text(data.visibility).toLowerCase() === "public";
  const sha = text(data.buildSha);
  const shareUrl = text(data.shareUrl);
  const channelUrl = text(data.channelUrl);
  const expiry = isPublic
    ? { iso: null, epoch: null }
    : expiryOf(data.expiresAt);
  const answeredTtl = typeof data.ttlHours === "number" ? data.ttlHours : null;
  const requestedTtl = input.ttlHours ?? null;
  const knownTtl = answeredTtl ?? requestedTtl;
  const renewBy = isPublic
    ? undefined
    : {
        tool: "extension_publish" as const,
        args: {
          ...(input.project ? { project: input.project } : {}),
          ...(sha ? { buildSha: sha } : {}),
          ...(knownTtl !== null ? { ttlHours: knownTtl } : {}),
        },
      };
  const buildLink: PublishLink = {
    kind: "build",
    url: shareUrl,
    id: null,
    expiresAt: expiry.iso,
    pointsAt: "this build",
    audience: isPublic ? "public" : "anyone with the link",
    scope: isPublic || !sha ? null : `build:${sha}`,
    ...(renewBy ? { renewBy } : {}),
  };
  const channelLink: PublishLink | null =
    isPublic && channelUrl
      ? {
          kind: "channel",
          url: channelUrl,
          id: null,
          expiresAt: null,
          pointsAt: `latest in ${channel ?? "release"}`,
          audience: "public",
          scope: null,
        }
      : null;
  const fromPlatform = platformLink(data.link);
  const channelRenewBy =
    !isPublic && fromPlatform?.kind === "channel"
      ? {
          tool: "extension_publish" as const,
          args: {
            ...(input.project ? { project: input.project } : {}),
            channel: channelOf(fromPlatform, channel),
            ...(knownTtl !== null ? { ttlHours: knownTtl } : {}),
          },
        }
      : undefined;
  const link: PublishLink = fromPlatform
    ? {
        ...fromPlatform,
        ...(renewBy && fromPlatform.kind === "build" && !fromPlatform.renewBy
          ? { renewBy }
          : {}),
        ...(channelRenewBy && !fromPlatform.renewBy ? { renewBy: channelRenewBy } : {}),
      }
    : (channelLink ?? buildLink);
  const name = nameOf(data, ref);
  const sendable = sendableName(name, ref?.project || "the extension");
  const links = isPublic
    ? [
        link.kind === "build" ? link : buildLink,
        link.kind === "channel" ? link : channelLink,
      ].filter((row): row is PublishLink => Boolean(row && row.url))
    : [link];
  const send = links.find((row) => row.kind === "channel") ?? link;
  const platformVisibility =
    data.projectVisibility &&
    typeof data.projectVisibility === "object" &&
    !Array.isArray(data.projectVisibility)
      ? (data.projectVisibility as Record<string, unknown>)
      : {};
  const makeEvergreen = isPublic
    ? null
    : {
        say: "For a channel link that never expires, a workspace owner or admin makes the project public in the console Settings, Visibility section, or makes one channel public with Make public in that channel's menu on the console Releases page.",
        settingsUrl: consoleProjectUrl(ref, "settings/visibility", input.api),
        releasesUrl: consoleProjectUrl(ref, "releases", input.api),
      };

  return {
    link,
    links,
    tellThem: pageLine(send, sendable, channel),
    pageLine: pageLine(send, sendable, channel),
    name,
    send,
    sendUrl: send.url,
    expiresAt: expiry.iso,
    ...(expiry.epoch != null ? { expiresAtEpoch: expiry.epoch } : {}),
    ...(isPublic
      ? {}
      : {
          ttlHoursRequested: requestedTtl,
          clamped:
            requestedTtl != null &&
            answeredTtl != null &&
            answeredTtl < requestedTtl,
        }),
    projectVisibility: {
      ...platformVisibility,
      value:
        text(platformVisibility.value) || text(data.visibility) || "unknown",
      source: VISIBILITY_SOURCE,
      notFrom: "the GitHub repository",
      ...(makeEvergreen ? { makeEvergreen } : {}),
    },
  };
}

/* @invariant A LINK HANDED OVER TO TRY RUNS THE EXTENSION (Cezar,
 * 2027-01-01, local too, words only). A build or channel page is the install
 * page: it shows Install and a run command and runs nothing itself, so the
 * line for testers calls it that, and the line "to try" is kept for a link
 * that runs, which extension_preview_web {share: true} makes.
 */
const INSTALL_PAGE_NOTE = "value.tellThem hands over the install page, which offers Install and a run command and does not run the extension itself. For someone to try it running, with nothing to install, extension_preview_web {share: true} answers a See it link, or the approval page to open first; send the line it gives instead.";

export function publishNotes(input: {
  data: Record<string, unknown>;
  runs: RunCommand[];
  short: boolean;
  held: boolean;
  shareLinksUrl: string | null;
}): string[] {
  const { data, runs, short, held, shareLinksUrl } = input;
  const isPublic = String(data.visibility ?? "").toLowerCase() === "public" && !carriesShareToken(runs);
  const visibility = data.projectVisibility as
    { makeEvergreen?: { say?: string; settingsUrl?: string } } | undefined;
  const evergreen = visibility?.makeEvergreen;
  const notes = [
    INSTALL_PAGE_NOTE,
    held
      ? "extension.dev is not open to the public yet, so the page answers a hold page; it opens at the same address once extension.dev does, and the run command works now."
      : null,
    runs.length
      ? isPublic
        ? "The run commands need no token: the project is public."
        : short
          ? "Each run command's URL is a short extension.dev link that redirects to the download, and it stops working when the link expires."
          : "Each run command carries the same share token as the link and stops working when the link expires."
      : null,
    runs.length > 1
      ? "For another browser, replace chrome with its name in both the URL and --browser; value.previewCommands holds each one."
      : null,
    runs.length
      ? "A URL with ?, & or another shell character is wrapped in double quotes so zsh, bash, PowerShell and cmd pass it whole, in value.previewCommands as in the message; one that holds $, `, \\, \" or ! is wrapped in single quotes instead, which zsh and bash pass whole."
      : null,
    !isPublic && data.expiresAt
      ? "In chat, say how many hours or days the link has left; do not turn its expiry into a clock time. The message for testers keeps the day it stops working."
      : null,
    shareLinksUrl
      ? `Every share link of this project is listed, and can be revoked, on the console Share links page: ${shareLinksUrl}.`
      : null,
    evergreen?.say
      ? `${evergreen.say}${evergreen.settingsUrl ? ` ${evergreen.settingsUrl}` : ""}`
      : null,
  ];

  return notes.filter((row): row is string => Boolean(row));
}
