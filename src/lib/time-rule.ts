// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

/* @invariant
 * THE ONE RULE FOR TIME, IN TEXT AN AGENT READS. extension.dev's apps answer
 * every moment by one rulebook (TM1 to TM14 in the monorepo's
 * packages/ui/src/lib/time.ts) and this server's sentences read the same:
 * fixed en-US words, a twelve hour clock, the machine's own zone with its
 * offset because the agent relays it to a person ("8:45 AM GMT-3",
 * "Dec 1, 8:45 AM GMT-3", the year only outside the current one), one
 * relative vocabulary ("Just now", "5m ago", "Yesterday", "3d ago", "in 5m"),
 * lowercased inside a sentence, and a duration in whole units, two at most
 * ("Under 1s", "41s", "1m 12s"). Every sentence that names a moment or a
 * length of time takes it from here. Each format is built at the call, never
 * cached: an Intl format keeps the zone it was built in, and a cached one
 * answers in the old zone after TZ changes.
 */

const LOCALE = "en-US";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RELATIVE_DAYS = 7;

function format(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(LOCALE, options);
}

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);

  return d.getTime();
}

function calendarDaysApart(laterMs: number, earlierMs: number): number {
  return Math.round((startOfLocalDay(laterMs) - startOfLocalDay(earlierMs)) / DAY_MS);
}

export function ruleDate(at: Date, now: Date = new Date()): string {
  return at.getFullYear() === now.getFullYear()
    ? format({ month: "short", day: "numeric" }).format(at)
    : format({ month: "short", day: "numeric", year: "numeric" }).format(at);
}

export function ruleCalendarDate(at: Date): string {
  return format({ month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(at);
}

export function ruleStopDay(at: Date): string {
  return format({ month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(at);
}

export function ruleTimeLeft(at: Date, now: Date = new Date()): string {
  const ms = at.getTime() - now.getTime();
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "already";
  if (ms < HOUR_MS) return "in under an hour";

  const hours = Math.ceil(ms / HOUR_MS);

  return hours < 48 ? `in ${hours} ${hours === 1 ? "hour" : "hours"}` : `in ${Math.ceil(ms / DAY_MS)} days`;
}

export function ruleClock(at: Date): string {
  return format({ hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(at);
}

export function ruleMoment(at: Date, now: Date = new Date()): string {
  return at.toDateString() === now.toDateString() ? ruleClock(at) : `${ruleDate(at, now)}, ${ruleClock(at)}`;
}

export function ruleDeadline(at: Date, now: Date = new Date()): string {
  return `${ruleDate(at, now)}, ${ruleClock(at)}`;
}

export function ruleRelative(at: Date, now: Date = new Date(), options: { sentence?: boolean } = {}): string {
  const diff = now.getTime() - at.getTime();
  const abs = Math.abs(diff);
  const past = diff >= 0;
  const word = (text: string) => (options.sentence ? text.charAt(0).toLowerCase() + text.slice(1) : text);

  if (abs < MINUTE_MS) return word("Just now");

  if (abs < HOUR_MS) {
    const minutes = Math.floor(abs / MINUTE_MS);

    return past ? `${minutes}m ago` : `in ${minutes}m`;
  }

  if (abs < DAY_MS) {
    const hours = Math.floor(abs / HOUR_MS);

    return past ? `${hours}h ago` : `in ${hours}h`;
  }

  const days = Math.abs(calendarDaysApart(now.getTime(), at.getTime()));

  if (days >= RELATIVE_DAYS) return ruleDate(at, now);
  if (days <= 1) return word(past ? "Yesterday" : "Tomorrow");

  return past ? `${days}d ago` : `in ${days}d`;
}

export function ruleIsRelative(at: Date, now: Date = new Date()): boolean {
  return Math.abs(calendarDaysApart(now.getTime(), at.getTime())) < RELATIVE_DAYS;
}

export function ruleDuration(ms: number, options: { sentence?: boolean } = {}): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return options.sentence ? "under 1s" : "Under 1s";

  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pair = (major: string, minor: number, unit: string) => (minor > 0 ? `${major} ${minor}${unit}` : major);

  if (days > 0) return pair(`${days}d`, hours, "h");
  if (hours > 0) return pair(`${hours}h`, minutes, "m");
  if (minutes > 0) return pair(`${minutes}m`, seconds, "s");

  return `${seconds}s`;
}
