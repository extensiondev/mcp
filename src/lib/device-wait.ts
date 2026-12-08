// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { optionalKernelHook, type CallerLane, type ReaderClock } from "./kernel-hooks";
import { ruleClock, ruleDuration, ruleMoment } from "./time-rule";

export const DEVICE_WAIT_MAX_SECONDS = 900;

export const DEVICE_WAIT_SUGGESTED_SECONDS = 60;

const SHORT_WAIT_REASON = `many clients end a tool call at 2m, so keep each wait short and repeat; up to ${DEVICE_WAIT_MAX_SECONDS} is accepted`;

const DEVICE_CODE_LIFE_SECONDS = 900;

const expiries = new Map<string, string>();

export function rememberCodeExpiry(deviceCode: string, expiresAt: string): void {
  if (deviceCode && expiresAt) expiries.set(deviceCode, expiresAt);
}

export function forgetCodeExpiry(deviceCode: string): void {
  expiries.delete(deviceCode);
}

export function codeExpiresAt(deviceCode: string): string | null {
  return expiries.get(deviceCode) ?? null;
}

export function codeExpiryFromStart(expiresInSeconds: number, now = Date.now()): string {
  return new Date(now + expiresInSeconds * 1000).toISOString();
}

export function secondsLeft(expiresAt: string | null | undefined, now = Date.now()): number | null {
  const at = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  if (!Number.isFinite(at)) return null;

  return Math.max(0, Math.ceil((at - now) / 1000));
}

export function askedWait(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;

  const n = typeof raw === "string" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;

  return Math.min(DEVICE_WAIT_MAX_SECONDS, Math.max(0, Math.floor(n)));
}

export interface DeviceWait {
  waiting: boolean;
  bound: number;
  budgetMs: number;
  startedAt: number;
}

export function deviceWait(args: {
  waitSeconds: unknown;
  expiresAt?: string | null;
  fallbackMs: number;
}): DeviceWait {
  const startedAt = Date.now();
  const asked = askedWait(args.waitSeconds);

  if (asked === null) return { waiting: false, bound: 0, budgetMs: args.fallbackMs, startedAt };

  const left = secondsLeft(args.expiresAt, startedAt);
  const bound = left === null ? asked : Math.min(asked, left);

  return { waiting: true, bound, budgetMs: bound * 1000, startedAt };
}

export function waitedSeconds(wait: DeviceWait): number {
  return Math.round((Date.now() - wait.startedAt) / 1000);
}

export function waitValue(wait: DeviceWait, expiresAt: string | null): Record<string, unknown> {
  const left = secondsLeft(expiresAt);

  return {
    ...(wait.waiting ? { waitedSeconds: waitedSeconds(wait) } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    ...(left !== null ? { expiresInSeconds: left } : {}),
  };
}

export function localClock(iso: string): string {
  const at = new Date(iso);

  return Number.isNaN(at.getTime()) ? iso : ruleClock(at);
}

export function localMoment(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);

  return Number.isNaN(at.getTime()) ? iso : ruleMoment(at, now);
}

const ISO_STAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z\b/g;
const UTC_CLOCK = /\b(?:(\d{4}-\d{2}-\d{2}) )?([01]\d|2[0-3]):([0-5]\d) (?:UTC\b|\+00(?![\d:]))/g;
const RULE_UTC = /\b(?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:, (\d{4}))?, )?(1[0-2]|[1-9]):([0-5]\d)[ \u202f](AM|PM) UTC\b/g;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const HALF_DAY_MS = 12 * 60 * 60 * 1000;
const SENTENCE_KEYS = new Set(["hint", "message", "say", "sayToPerson", "note", "sentence", "summary", "reason", "nextStep", "warnings"]);

function nearestUtcClock(hours: number, minutes: number, now: Date): string {
  const at = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hours, minutes);
  const shift = at - now.getTime() > HALF_DAY_MS ? -1 : now.getTime() - at > HALF_DAY_MS ? 1 : 0;

  return new Date(at + shift * 2 * HALF_DAY_MS).toISOString();
}

function ruleUtcStamp(month: string | undefined, day: string | undefined, year: string | undefined, hour: string, minutes: string, half: string, now: Date): string {
  const hours = (Number(hour) % 12) + (half === "PM" ? 12 : 0);

  if (!month) return nearestUtcClock(hours, Number(minutes), now);

  return new Date(Date.UTC(year ? Number(year) : now.getUTCFullYear(), MONTHS.indexOf(month), Number(day), hours, Number(minutes))).toISOString();
}

function localSentence(sentence: string, now: Date): string {
  return sentence
    .replace(RULE_UTC, (_moment, month: string | undefined, day: string | undefined, year: string | undefined, hour: string, minutes: string, half: string) =>
      localMoment(ruleUtcStamp(month, day, year, hour, minutes, half, now), now),
    )
    .replace(ISO_STAMP, (stamp) => localMoment(stamp, now))
    .replace(UTC_CLOCK, (_clock, day: string | undefined, hours: string, minutes: string) =>
      localMoment(day ? `${day}T${hours}:${minutes}:00.000Z` : nearestUtcClock(Number(hours), Number(minutes), now), now),
    );
}

/* @invariant A SENTENCE NAMES A MOMENT IN THE READER'S OWN CLOCK. The hosted
 * lane runs in UTC and cannot know the person's zone, so its sentences carry
 * ISO stamps, "HH:MM UTC", its own clock, "HH:MM +00", and the time rule's
 * "8:36 AM UTC" and "Dec 3, 9:00 AM UTC" (ledger 1359). This machine rewrites each such
 * moment in a sentence field (hint, message, say, sayToPerson, note,
 * warnings and the like) to its local time with the offset. Every other
 * field, value.expiresAt and log lines among them, stays as sent for code.
 */
export function localizedStamps<T>(value: T, now: Date = new Date(), sentence = false): T {
  if (typeof value === "string") return (sentence && /\s/.test(value) ? localSentence(value, now) : value) as T;

  if (Array.isArray(value)) return value.map((entry) => localizedStamps(entry, now, sentence)) as T;

  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, localizedStamps(entry, now, SENTENCE_KEYS.has(key))])) as T;
  }

  return value;
}

export function readerClock(): ReaderClock {
  return optionalKernelHook("readerClock")?.() === "relative" ? "relative" : "local";
}

function resumeWait(tool: string, expiresAt: string | null, extra: string, life: boolean): string {
  const left = secondsLeft(expiresAt);
  const bound = left === null ? DEVICE_WAIT_SUGGESTED_SECONDS : Math.min(DEVICE_WAIT_SUGGESTED_SECONDS, left);
  const lives = left === null || !life ? "" : readerClock() === "relative" ? ` (the code lives ${ruleDuration(left * 1000, { sentence: true })} more)` : ` (the code lives until ${localClock(expiresAt as string)}, in ${ruleDuration(left * 1000, { sentence: true })})`;

  return `Show the link, then call ${tool} again with this deviceCode${extra} and waitSeconds: ${bound}, and repeat that call while it answers pending, until the owner approves and it answers the result${lives}; ${SHORT_WAIT_REASON}.`;
}

export function resumeWaitSentence(tool: string, expiresAt: string | null, extra = ""): string {
  return resumeWait(tool, expiresAt, extra, true);
}

export function codeDeadlineSentence(tool: string, expiresAt: string, extra = ""): string {
  if (readerClock() === "relative") {
    return `The code expires in ${ruleDuration((secondsLeft(expiresAt) ?? DEVICE_CODE_LIFE_SECONDS) * 1000, { sentence: true })} and the approval dies with it. ${resumeWait(tool, expiresAt, extra, false)}`;
  }

  return `The code expires at ${localClock(expiresAt)} and the approval dies with it. ${resumeWait(tool, expiresAt, extra, true)}`;
}

export function waitRanOutSentence(args: {
  tool: string;
  wait: DeviceWait;
  expiresAt: string | null;
  extra?: string;
}): string {
  const waited = waitedSeconds(args.wait);
  const left = secondsLeft(args.expiresAt);
  const again = `call ${args.tool} again with this deviceCode${args.extra ?? ""} and waitSeconds`;
  const relative = readerClock() === "relative";

  if (left === null) {
    return `Waited ${ruleDuration(waited * 1000, { sentence: true })} and the owner has not approved yet. The code lives ${ruleDuration(DEVICE_CODE_LIFE_SECONDS * 1000, { sentence: true })} from the first call; ${again}: ${DEVICE_WAIT_SUGGESTED_SECONDS} to keep waiting, repeating while it answers pending, or 0 to read once.`;
  }

  if (left === 0) {
    const life = relative ? "the code's life" : `the code's life (until ${localClock(args.expiresAt as string)})`;

    return `Waited ${ruleDuration(waited * 1000, { sentence: true })} and the owner has not approved; ${life} is over, so the next read answers expired. A new code is needed: call ${args.tool} again without deviceCode.`;
  }

  const until = relative ? "" : ` (until ${localClock(args.expiresAt as string)})`;

  return `Waited ${ruleDuration(waited * 1000, { sentence: true })} and the owner has not approved yet. The code is still live for ${ruleDuration(left * 1000, { sentence: true })}${until}; ${again}: ${Math.min(DEVICE_WAIT_SUGGESTED_SECONDS, left)} to keep waiting, repeating while it answers pending, or 0 to read once.`;
}

export function expiredSentence(tool: string, said: string, extra = ""): string {
  return `${said ? `${said} ` : ""}The code is dead and the approval with it, so a new code is needed: call ${tool} again without deviceCode${extra}, show the owner the new link, and resume with waitSeconds so the approval is read in the same call.`;
}

export function callerLane(): CallerLane {
  return optionalKernelHook("callerLane")?.() === "hosted" ? "hosted" : "local";
}

export function createDeniedHint(project: string): string {
  const [workspace = project] = project.split("/");
  const exists = callerLane() === "hosted"
    ? `If ${project} already exists, connect it from your MCP client instead of creating it.`
    : `If ${project} already exists, log in to it with extension_auth_login (action: login, project: '${project}') instead of creating it.`;

  return `Only a member of ${workspace} who may create projects there can approve this code, and the account on the approval page refused it or cannot. Call extension_project_create again without deviceCode and have such a member approve the new code, or name a workspace your account belongs to. ${exists}`;
}

export function expiredHint(tool: string, extra = ""): string {
  return `A new code is needed: call ${tool} again without deviceCode${extra}, then show the owner the new link. No stored login is involved, so there is nothing to sign in again.`;
}

export function firstCallWaitWarning(tool: string, bound: number): string {
  return `waitSeconds applies to the call that carries deviceCode: this first answer carries the link and code so the owner can open them, so it was not held for ${ruleDuration(bound * 1000, { sentence: true })}. Show the link, then call ${tool} again with this deviceCode and waitSeconds to block until the owner approves.`;
}

export function deviceWaitDescription(): string {
  return `With deviceCode, seconds the call blocks for approval (0 to ${DEVICE_WAIT_MAX_SECONDS}); pass ${DEVICE_WAIT_SUGGESTED_SECONDS} to 90 and call again with the same deviceCode while pending, since many clients end a call at 2m.`;
}
