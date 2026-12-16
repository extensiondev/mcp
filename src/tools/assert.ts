// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import {
  CALL_TIMEOUT,
  SESSION_BROWSER,
  SESSION_PROJECT_PATH,
} from "../lib/common-schema";
import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { runActVerb } from "../lib/act";
import { listBridgeTabs } from "../lib/bridge-tabs";
import { readExecutorStamp } from "../lib/executor-stamp";
import { isChromiumFamily, WEBKIT_FAMILY } from "../lib/browser-family";
import {
  readExtensionRoots,
  readWebDriverSession,
  readyExtensionId,
  sameDocument,
  readWebDriverUnavailableReason,
  webdriverSessionMissingHint,
  WebDriverClient,
} from "../lib/webdriver";
import { CDPClient } from "../lib/cdp";
import { CDP_PORT_MISSING_HINT, resolveCdpPort } from "../lib/cdp-port";
import { envelope, isEnvelope, okOrRefusal } from "../lib/envelope";
import { oneHint } from "../lib/refusal-hints";
import { evalReachable } from "../lib/eval-reach";
import { verifyGuestLoaded } from "../lib/guest-load-oracle";
import { sessionGuestIdentity } from "../lib/extension-identity";
import { engineManifestView } from "../lib/engine-manifest-view";
import { contentScriptsForbidden, coveringMatches } from "../lib/match-patterns";
import {
  declaredBackground,
  declaredContentScripts,
  manifestCandidates,
  readBuiltManifest,
  type ReadManifest,
  isSourceManifest,
} from "../lib/project-manifest";
import { logsPath, readyContractPath } from "../lib/session-paths";
import {
  ambiguousSessionRefusal,
  resolveSessionBrowser,
} from "../lib/session-browser";
import {
  ASSERT_CHECKS,
  assertVerdict,
  checkKey,
  failCheck,
  inconclusiveCheck,
  passCheck,
  verdictSentence,
  type CheckResult,
} from "../lib/verdict";
import { readLogEvents,
  browserEventBelongsTo,
  errorAuthor,
  errorEventText,
  type ErrorAuthor,
  isBrowserChannelEvent,
  makeFilter,
  readLogDropped,
} from "./logs-filter";
import { emptyReason, readLogRunId, staleFileNote } from "./logs";
import {
  PAGE_WORLD,
  assertPageWorldClean,
  parsePageWorldClause,
  type PageWorldClause,
} from "./assert-page-world";
import {
  declaredSurfaces,
  resolveExtensionId,
  surfaceDocument,
  SURFACE_MANIFEST_KEYS,
} from "./open";
import {
  assertNoOutsideRequests,
  NO_OUTSIDE_REQUESTS,
  parseNoOutsideRequestsClause,
  type NoOutsideRequestsClause,
} from "./assert-network";
import { serverVersion } from "../lib/producer-version";
import { openCall, openClosedSurface, openFailedSentence, readsCopy } from "../lib/open-if-closed";
import { notReadyCheck } from "../lib/verdict-not-ready";
import { dropTrailing } from "../lib/linear-text";
import { canonicalSurfaceName } from "../lib/surface-names";
import { BACKGROUND_TARGET_TYPES, evaluateOnExtensionPage } from "../lib/cdp-extension-page";
import { tabsWorker } from "../lib/tab-switch-worker";
import { SPLIT_WORKER_STEP, splitWorkerSentence, splitWorkers } from "../lib/split-worker";

const COMMAND = "extension_assert";

export const ASSERT_KINDS: string[] = ASSERT_CHECKS.map((check) => check.id);

const BACKGROUND = "background-worker-booted";
const SURFACE = "surface-rendered";
const CONTENT_SCRIPT = "content-script-injected";
const STORAGE = "storage-key-present";
const CONSOLE = "console-errors-empty";

const SURFACES = [
  "popup",
  "options",
  "side-panel",
  "newtab",
  "history",
  "bookmarks",
] as const;

const STORAGE_AREAS = ["local", "sync", "session", "managed"] as const;

const STORAGE_CONTEXTS = [
  "background",
  "popup",
  "options",
  "side-panel",
  "content",
] as const;

export const schema = {
  name: COMMAND,
  description:
    `Run a test stage on an extension_dev or extension_start session: pass, fail, not ready (a precondition) or inconclusive per expectation; extension_dom_snapshot and extension_logs_read answer raw state. Debug-port checks: extension_start allowControl:true; content-script-injected and console-errors-empty: extension_dev only. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      expect: {
        type: "array",
        items: { type: "object" },
        description:
          "Each {assert:\"id\",...args}: background-worker-booted; surface-rendered {surface, selector?, minNodes?}; content-script-injected {url}; storage-key-present {key, area?, equals?, context?}; console-errors-empty {context?, since?, ignore?}; page-world-clean {url, pageGlobals?}; no-outside-requests {allow?, durationMs?}.",
      },
      browser: SESSION_BROWSER,
      timeout: CALL_TIMEOUT,
    },
    required: ["projectPath", "expect"],
  },
};

interface BackgroundClause {
  assert: typeof BACKGROUND;
  subject: null;
}
interface SurfaceClause {
  assert: typeof SURFACE;
  subject: string;
  surface: string;
  selector?: string;
  minNodes?: number;
}
interface ContentScriptClause {
  assert: typeof CONTENT_SCRIPT;
  subject: string;
  url: string;
}
interface StorageClause {
  assert: typeof STORAGE;
  subject: string;
  key: string;
  area: string;
  equals?: unknown;
  hasEquals: boolean;
  context?: string;
}
interface ConsoleClause {
  assert: typeof CONSOLE;
  subject: string | null;
  context?: string[];
  since?: number;
  ignore?: string[];
}

type Clause =
  | BackgroundClause
  | SurfaceClause
  | ContentScriptClause
  | StorageClause
  | ConsoleClause
  | NoOutsideRequestsClause
  | PageWorldClause;

interface ParseResult {
  clauses: Clause[];
  issues: string[];
}

export function parseClauses(raw: unknown): ParseResult {
  const clauses: Clause[] = [];
  const issues: string[] = [];

  if (!Array.isArray(raw)) {
    return { clauses, issues: ["expect must be an array of objects"] };
  }

  if (raw.length === 0) {
    return {
      clauses,
      issues: [
        "expect is empty, and a stage that states nothing cannot report a pass",
      ],
    };
  }

  raw.forEach((entry, index) => {
    const at = `expect[${index}]`;

    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      issues.push(`${at} must be an object`);

      return;
    }

    const clause = entry as Record<string, unknown>;
    const kind = String(clause.assert ?? "");

    if (!ASSERT_KINDS.includes(kind)) {
      issues.push(
        `${at}.assert is ${JSON.stringify(clause.assert)}; expected one of: ${ASSERT_KINDS.join(", ")}`,
      );

      return;
    }

    if (kind === BACKGROUND) {
      clauses.push({ assert: BACKGROUND, subject: null });

      return;
    }

    if (kind === SURFACE) {
      const surface = canonicalSurfaceName(String(clause.surface ?? ""));

      if (!(SURFACES as readonly string[]).includes(surface)) {
        issues.push(
          `${at}.surface is ${JSON.stringify(clause.surface)}; expected one of: ${SURFACES.join(", ")}`,
        );

        return;
      }

      const minNodes =
        clause.minNodes === undefined ? undefined : Number(clause.minNodes);

      if (minNodes !== undefined && (!Number.isFinite(minNodes) || minNodes < 1)) {
        issues.push(`${at}.minNodes must be a number of at least 1`);

        return;
      }

      const selector =
        clause.selector === undefined ? undefined : String(clause.selector);
      clauses.push({
        assert: SURFACE,
        subject: selector ? `${surface} ${selector}` : surface,
        surface,
        ...(selector === undefined ? {} : { selector }),
        ...(minNodes === undefined ? {} : { minNodes }),
      });

      return;
    }

    if (kind === CONTENT_SCRIPT) {
      const url = String(clause.url ?? "").trim();

      if (!url) {
        issues.push(
          `${at}.url is required: a content script is asserted against the page it should have injected into`,
        );

        return;
      }

      clauses.push({ assert: CONTENT_SCRIPT, subject: url, url });

      return;
    }

    if (kind === PAGE_WORLD) {
      const parsed = parsePageWorldClause(at, clause, issues);
      if (parsed) clauses.push(parsed);

      return;
    }

    if (kind === STORAGE) {
      const key = String(clause.key ?? "").trim();

      if (!key) {
        issues.push(`${at}.key is required`);

        return;
      }

      const area = String(clause.area ?? "local");

      if (!(STORAGE_AREAS as readonly string[]).includes(area)) {
        issues.push(
          `${at}.area is ${JSON.stringify(clause.area)}; expected one of: ${STORAGE_AREAS.join(", ")}`,
        );

        return;
      }

      const context =
        clause.context === undefined ? undefined : canonicalSurfaceName(String(clause.context));

      if (
        context !== undefined &&
        !(STORAGE_CONTEXTS as readonly string[]).includes(context)
      ) {
        issues.push(
          `${at}.context is ${JSON.stringify(clause.context)}; expected one of: ${STORAGE_CONTEXTS.join(", ")}`,
        );

        return;
      }

      clauses.push({
        assert: STORAGE,
        subject: `${area}.${key}`,
        key,
        area,
        hasEquals: "equals" in clause,
        ...("equals" in clause ? { equals: clause.equals } : {}),
        ...(context === undefined ? {} : { context }),
      });

      return;
    }

    if (kind === NO_OUTSIDE_REQUESTS) {
      const parsed = parseNoOutsideRequestsClause(at, clause, issues);
      if (parsed) clauses.push(parsed);

      return;
    }

    const context =
      clause.context === undefined
        ? undefined
        : Array.isArray(clause.context)
          ? clause.context.map(String)
          : [String(clause.context)];

    if (context !== undefined) {
      try {
        makeFilter({ context } as never)({ context: "background", level: "info", seq: 0, ts: 0 });
      } catch (error) {
        issues.push(`${at}.context: ${error instanceof Error ? error.message : String(error)}`);

        return;
      }
    }

    const since = clause.since === undefined ? undefined : Number(clause.since);

    if (since !== undefined && !Number.isFinite(since)) {
      issues.push(`${at}.since must be a number, the seq cursor to read from`);

      return;
    }

    const ignore =
      clause.ignore === undefined
        ? undefined
        : Array.isArray(clause.ignore)
          ? clause.ignore.map(String)
          : [String(clause.ignore)];
    clauses.push({
      assert: CONSOLE,
      subject: context?.length ? context.join("+") : null,
      ...(context === undefined ? {} : { context }),
      ...(since === undefined ? {} : { since }),
      ...(ignore === undefined ? {} : { ignore }),
    });
  });

  const seen = new Set<string>();

  for (const clause of clauses) {
    const key = clause.subject
      ? `${clause.assert}:${clause.subject}`
      : clause.assert;

    if (seen.has(key)) {
      issues.push(
        `${key} is asserted more than once, so which verdict gates would be undecidable`,
      );
    }

    seen.add(key);
  }

  return { clauses, issues };
}

interface CdpTarget {
  id: string;
  type: string;
  url: string;
  title?: string;
}

const NO_SESSION_SETTLED_BY =
  "Start the session with extension_dev, or extension_start with allowControl: true for the production build, then assert again.";

type ActiveTab = { id: number; url: string | null };

const ACTIVE_TAB_SCRIPT =
  "(async () => { const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); return tab ? { id: tab.id, url: tab.url ?? null } : null; })()";

const restoreTabScript = (id: number): string =>
  `(async () => { await chrome.tabs.update(${id}, { active: true }); const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); return tab ? { id: tab.id, url: tab.url ?? null } : null; })()`;

function activeTabOf(value: unknown): ActiveTab | null {
  const tab = value as { id?: unknown; url?: unknown } | null;

  return tab && typeof tab.id === "number" ? { id: tab.id, url: typeof tab.url === "string" ? tab.url : null } : null;
}

const tabWords = (tab: ActiveTab): string => (tab.url ? `tab ${tab.id} (${tab.url})` : `tab ${tab.id}`);

/* @invariant AN ASSERT LEAVES THE ACTIVE TAB WHERE IT FOUND IT. A
 * surface-rendered check that opened the options page as a tab left it
 * active, so the next command replay went to the options page instead of
 * the article the person was on (ledger 1706). Before the first open the
 * stage reads the active tab from the extension background, and after the
 * checks it makes that tab active again; when it cannot, a warning names
 * the tab left active.
 */
export class Stage {
  readonly chromium: boolean;
  private openedSurfaces: string[] = [];
  private activeBefore: ActiveTab | { unread: string } | undefined;
  readonly webkit: boolean;
  private cdpPort: number | null | undefined;
  private discovered: CdpTarget[] | null = null;
  private manifestRead: ReadManifest | null | undefined;
  private client: CDPClient | null = null;
  private extensionIdRead: string | null | undefined;

  constructor(
    readonly projectPath: string,
    readonly browser: string,
    readonly timeout?: number,
  ) {
    this.chromium = isChromiumFamily(browser);
    this.webkit = WEBKIT_FAMILY.has(browser);
  }

  /* @invariant A SAFARI SESSION KEEPS ITS extension_eval POINTERS (ledger
   * 1853): its page evals go over WebDriver, which this server does not gate
   * on allowEval, so evalReachable judges only the other engines.
   */
  get evalReach(): boolean {
    return this.webkit || evalReachable(this.projectPath, this.browser);
  }

  webdriver(): WebDriverClient | null {
    const info = readWebDriverSession(this.projectPath, this.browser);

    return info ? new WebDriverClient(info) : null;
  }

  async port(): Promise<number | null> {
    if (this.cdpPort === undefined) {
      const resolved = await resolveCdpPort(this.projectPath, this.browser, { timeoutMs: this.timeout });
      this.cdpPort = resolved ? resolved.port : null;
    }

    return this.cdpPort;
  }

  async targets(): Promise<CdpTarget[] | null> {
    const port = await this.port();
    if (port === null) return null;

    if (this.discovered === null) {
      try {
        this.discovered = (await CDPClient.discoverTargets(
          port,
        )) as CdpTarget[];
      } catch {
        return null;
      }
    }

    return this.discovered;
  }

  async refreshTargets(): Promise<CdpTarget[] | null> {
    this.discovered = null;

    return this.targets();
  }

  manifest(): ReadManifest | null {
    if (this.manifestRead === undefined) {
      this.manifestRead = readBuiltManifest(this.projectPath, this.browser);
    }

    return this.manifestRead;
  }

  async extensionId(): Promise<string | null> {
    if (this.extensionIdRead === undefined) {
      this.extensionIdRead = await resolveExtensionId(
        this.projectPath,
        this.browser,
      );
    }

    return this.extensionIdRead;
  }

  async connection(): Promise<CDPClient | null> {
    const port = await this.port();
    if (port === null) return null;

    try {
      if (!this.client) {
        const ws = await CDPClient.discoverBrowserWsUrl(port);
        const cdp = new CDPClient();
        await cdp.connect(ws);
        this.client = cdp;
      }

      return this.client;
    } catch {
      return null;
    }
  }

  async attach(
    targetId: string,
  ): Promise<{ cdp: CDPClient; sessionId: string } | null> {
    const cdp = await this.connection();
    if (!cdp) return null;

    try {
      const sessionId = await cdp.attachToTarget(targetId);
      await cdp.enableDomains(sessionId);

      return { cdp, sessionId };
    } catch {
      return null;
    }
  }

  private async evaluateInBackground(expression: string): Promise<{ value: ActiveTab | null } | { unread: string }> {
    const port = await this.port();
    if (port === null) return { unread: "the session has no debugging port" };

    const worker = await tabsWorker(port, this.projectPath, this.browser);
    if ("reason" in worker) return { unread: worker.reason };

    const answer = await evaluateOnExtensionPage(port, worker.targetId, expression, 3_000).catch((error: unknown) => ({
      ok: false as const,
      message: error instanceof Error ? error.message : String(error),
    }));

    return answer.ok ? { value: activeTabOf(answer.value) } : { unread: `the extension background could not read the tabs: ${answer.message}` };
  }

  async beforeOpening(surface: string): Promise<void> {
    this.openedSurfaces.push(surface.replace("-", " "));
    if (!this.chromium || this.activeBefore !== undefined) return;

    const read = await this.evaluateInBackground(ACTIVE_TAB_SCRIPT);
    this.activeBefore = "unread" in read ? read : (read.value ?? { unread: "the browser named no active tab" });
  }

  async restoreActiveTab(): Promise<string | null> {
    if (!this.openedSurfaces.length) return null;

    const opened = `This assert opened the ${[...new Set(this.openedSurfaces)].join(" and the ")} to check ${this.openedSurfaces.length === 1 ? "it" : "them"}`;
    const after = "so a command replay or an active-tab query now goes to the tab left active, not to the page the person was on.";

    if (!this.chromium) {
      return this.openedSurfaces.some((surface) => surface !== "popup" && surface !== "side panel")
        ? `${opened}, and on ${this.browser} it cannot switch back to the tab that was active before, ${after}`
        : null;
    }

    const before = this.activeBefore;
    if (!before || "unread" in before) return `${opened}, and could not read which tab was active before (${before?.unread ?? "it was never read"}), ${after}`;

    const back = await this.evaluateInBackground(restoreTabScript(before.id));
    if ("unread" in back) return `${opened}, and could not make ${tabWords(before)} active again (${back.unread}), ${after}`;
    if (back.value?.id === before.id) return null;

    return `${opened}, and could not make ${tabWords(before)} active again: the active tab is ${back.value ? tabWords(back.value) : "unknown"}, ${after}`;
  }

  dispose(): void {
    try {
      this.client?.disconnect();
    } catch {
      this.client = null;
    }

    this.client = null;
  }

  noManifest(id: string, subject: string | null): CheckResult {
    return inconclusiveCheck(
      id,
      subject,
      `No readable manifest for this project and browser, so what the extension declares is unknown. Looked at: ${manifestCandidates(
        this.projectPath,
        this.browser,
      ).join(", ")}.`,
      "Build the project with extension_build, or pass the browser whose dist you mean, then assert again.",
    );
  }

  noSession(id: string, subject: string | null): CheckResult {
    return inconclusiveCheck(
      id,
      subject,
      `No session with a debugging port was found for ${this.browser}, so the browser was never asked. ${CDP_PORT_MISSING_HINT}`,
      NO_SESSION_SETTLED_BY,
    );
  }

  notChromium(id: string, subject: string | null, instead: string): CheckResult {
    return inconclusiveCheck(
      id,
      subject,
      `This expectation is read off the Chrome DevTools Protocol target list, and ${this.browser} exposes no such list to this server.`,
      instead,
    );
  }
}

function truncate(value: unknown, max = 200): string {
  let text: string;

  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }

  return text.length > max ? `${text.slice(0, max)}…` : text;
}

async function assertBackgroundWorker(
  clause: BackgroundClause,
  stage: Stage,
): Promise<CheckResult> {
  const id = BACKGROUND;
  const read = stage.manifest();
  if (!read) return stage.noManifest(id, null);

  const background = declaredBackground(read.manifest);

  if (background.kind === "none") {
    return failCheck(
      id,
      null,
      `${read.file} declares no background, so no worker can boot. Nothing about the session is implicated.`,
      { manifestFile: read.file },
    );
  }

  const injected = (() => {
    if (isSourceManifest(read.file, stage.projectPath)) return false;

    for (const file of manifestCandidates(stage.projectPath, stage.browser)) {
      if (!isSourceManifest(file, stage.projectPath)) continue;

      try {
        const source = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!source || typeof source !== "object") continue;

        return declaredBackground(engineManifestView(source as Record<string, unknown>, stage.browser)).kind === "none";
      } catch {
        continue;
      }
    }

    return false;
  })();
  const injectedVerdict = (): CheckResult =>
    inconclusiveCheck(
      id,
      null,
      `The built manifest declares a ${background.kind}, but the project's source manifest declares no background: the dev build injects one of its own (the reload bridge producer), so the worker that booted is the engine's, not the extension's. Nothing about the extension's own code is proven either way.`,
      "Declare a background in src/manifest.json (background.service_worker, or firefox:background.scripts), rebuild, then assert again.",
      { manifestFile: read.file, injectedBackground: true },
    );

  if (!stage.chromium) {
    const listed = await listBridgeTabs(
      stage.projectPath,
      stage.browser,
      stage.timeout,
      "extension_assert",
    );

    if ("tabs" in listed) {
      return passCheck(
        id,
        null,
        `The ${background.kind} answered a tabs query over the control channel; the bridge executor runs inside the background, so it has booted.`,
        { backgroundKind: background.kind, tabsSeen: listed.tabs.length },
      );
    }

    const stamp = readExecutorStamp(stage.projectPath, stage.browser);

    if (stamp?.runtime === "detached") {
      return inconclusiveCheck(
        id,
        null,
        `The control channel did not answer on ${stage.browser}: ready.json says the bridge executor detached at ${stamp.executorDetachedAt ?? "an unstated time"} and has not attached again, so the background is between generations (a reload or a crash) and could not be asked.`,
        "Wait until ready.json reads runtime \"attached\" (extension_reload now waits for that itself), then assert again; extension_logs_read (context: ['background']) shows what the new background wrote meanwhile.",
        { executorDetachedAt: stamp.executorDetachedAt },
      );
    }

    return inconclusiveCheck(
      id,
      null,
      `The control channel did not answer on ${stage.browser}, so the background could not be asked.`,
      "Start the session with extension_dev (its control channel is on unless allowControl: false) and extension_wait for ready, then assert again; extension_logs_read (context: ['background']) shows what the background wrote meanwhile.",
    );
  }

  const targets = await stage.targets();
  if (targets === null) return stage.noSession(id, null);

  const guest = await verifyGuestLoaded(stage.projectPath, stage.browser);

  if (!guest.checked) {
    return inconclusiveCheck(id, null, guest.reason, NO_SESSION_SETTLED_BY);
  }

  if (!guest.loaded) {
    const refusal = contractLoadRefusal(stage.projectPath, stage.browser);

    if (refusal) {
      return failCheck(
        id,
        null,
        `The browser refused to load the extension (${refusal}), so its ${background.kind} never started. ${guest.reason}`,
        { guestIds: guest.guestIds },
      );
    }
  }

  const backgroundTargetType = background.kind === "service_worker" ? "service_worker" : "background_page";
  const workers = targets.filter(
    (target) =>
      target.type === backgroundTargetType &&
      guest.guestIds.some((guestId) =>
        String(target.url ?? "").startsWith(`chrome-extension://${guestId}/`),
      ),
  );

  if (workers.length > 0) {
    if (injected) return injectedVerdict();

    const split = splitWorkers(workers, guest.guestIds);

    if (split.length > 0) {
      return failCheck(
        id,
        null,
        `${splitWorkerSentence(split)} ${SPLIT_WORKER_STEP}`,
        { targets: workers.map((worker) => ({ type: worker.type, url: worker.url })), splitWorkers: split },
      );
    }

    return passCheck(
      id,
      null,
      `The browser lists ${workers.length} live ${background.kind} target for this extension (${workers
        .map((worker) => worker.url)
        .join(", ")}).`,
      {
        targets: workers.map((worker) => ({
          type: worker.type,
          url: worker.url,
        })),
      },
    );
  }

  const runId = readLogRunId(stage.projectPath, stage.browser);
  const stale = staleFileNote(stage.projectPath, stage.browser, runId);
  const backgroundContextLines = readLogEvents(stage.projectPath, stage.browser, {
    context: ["background"],
  });
  const backgroundLines = backgroundContextLines.filter((event) => !isBrowserChannelEvent(event));
  const relayedLines = backgroundContextLines.length - backgroundLines.length;

  if (backgroundLines.length > 0 && !stale) {
    if (injected) return injectedVerdict();

    return passCheck(
      id,
      null,
      `No live ${background.kind} target is listed, but the extension's own background producer wrote ${backgroundLines.length} log line(s) in run ${runId || "(unnamed)"}${relayedLines ? ` (${relayedLines} browser-relayed line(s) in that context were not counted)` : ""}, which only a booted background can do. Chrome delists a dormant service worker, so this is the same verdict read from evidence that outlives the target.`,
      { backgroundLogLines: backgroundLines.length, relayedLines, runId },
    );
  }

  return inconclusiveCheck(
    id,
    null,
    `${read.file} declares a ${background.kind}${background.ref ? ` (${background.ref})` : ""}, and the browser lists no live worker target for it${
      guest.loaded ? " although the extension is loaded" : ` and no other target of this extension (${guest.reason})`
    }. That is not proof it never booted: Chrome delists an idle service worker, so absence here means no evidence either way.${
      stale
        ? ` The log file could not settle it either: ${stale}`
        : relayedLines
          ? ` The ${relayedLines} background-context line(s) in this run were relayed by the browser (any extension url, or the load refusal), not written by the extension's producer, so they do not count.`
          : " Nothing in this run's logs came from the background context either."
    }`,
    "Wake it and assert again: extension_open (surface: 'action') or any message to the worker starts it, and one console line from the background makes this answerable from the log stream even after it idles out.",
    { runId, backgroundLogLines: backgroundLines.length, relayedLines },
  );
}

export function renderedFromEvidence(evidence: {
  bodyElementCount?: number;
  textLength?: number;
  renderedElementCount?: number;
  visualElementCount?: number;
  renderedTextLength?: number;
}): boolean {
  if (typeof evidence.renderedElementCount === "number") {
    const rendered = evidence.renderedElementCount;
    const text = evidence.renderedTextLength ?? 0;
    const visual = evidence.visualElementCount ?? 0;

    return rendered > 0 && (text > 0 || visual > 0 || rendered > 1);
  }

  const elements = evidence.bodyElementCount ?? 0;
  const text = evidence.textLength ?? 0;

  return elements > 0 && (text > 0 || elements > 1);
}

async function openThenAssertSurface(
  clause: SurfaceClause,
  stage: Stage,
  document: string,
  why: string,
  evidence: Record<string, unknown> = {},
): Promise<CheckResult> {
  const request = { command: COMMAND, projectPath: stage.projectPath, browser: stage.browser, surface: clause.surface, timeout: stage.timeout, asTab: readsCopy(clause.surface, stage.browser) };
  await stage.beforeOpening(clause.surface);
  const open = await openClosedSurface(request);

  if (!open.opened) {
    return notReadyCheck(
      SURFACE,
      clause.subject,
      `The ${clause.surface} is declared (${document}) but nothing is rendering it: ${why}, and opening it from this check did not land it (${openFailedSentence(open.answer)}).`,
      `Open it with ${openCall(request)}, wait for it to render, then assert again.`,
      { ...evidence, document, opened: false },
    );
  }

  await stage.refreshTargets();
  const again = await assertSurfaceRendered(clause, stage, true);

  return { ...again, evidence: { ...(again.evidence ?? {}), opened: true } };
}

async function assertSurfaceRendered(
  clause: SurfaceClause,
  stage: Stage,
  opened = false,
): Promise<CheckResult> {
  const id = SURFACE;
  const subject = clause.subject;
  const declared = declaredSurfaces(stage.projectPath, stage.browser);
  if (declared === null) return stage.noManifest(id, subject);

  const document = surfaceDocument(
    stage.projectPath,
    stage.browser,
    clause.surface,
  );

  if (!document) {
    return failCheck(
      id,
      subject,
      `This extension declares no ${clause.surface}: nothing sets ${
        SURFACE_MANIFEST_KEYS[clause.surface] ?? clause.surface
      } in its manifest, so there is no document to render. Surfaces it does declare: ${
        declared.length ? declared.join(", ") : "none"
      }.`,
      { declaredSurfaces: declared },
    );
  }

  if (!stage.chromium) {
    const raw = await runActVerb(
      [
        "inspect",
        stage.projectPath,
        "--context",
        clause.surface,
        "--include",
        "summary",
        "--browser",
        stage.browser,
        ...(stage.timeout != null ? ["--timeout", String(stage.timeout)] : []),
      ],
      stage.projectPath,
      stage.timeout,
      "extension_assert",
    );
    let parsed: any = null;

    try {
      parsed = JSON.parse(raw);
    } catch {
    }

    if (parsed?.ok === true) {
      const summary = parsed.value?.summary ?? {};
      const children = Number(summary.bodyChildCount ?? 0);

      if (clause.selector) {
        return inconclusiveCheck(
          id,
          subject,
          `The ${clause.surface} document is open (${parsed.value?.url ?? document}), but a selector cannot be probed through the surface relay on ${stage.browser}.`,
          `Read it with extension_inspect (url: the document's moz-extension:// address, probe: ['${clause.selector}'])${stage.evalReach ? ` or extension_eval context: '${clause.surface}'` : ""}.`,
          { url: parsed.value?.url, summary },
        );
      }

      if (children === 0) {
        return failCheck(
          id,
          subject,
          `The ${clause.surface} document is open (${parsed.value?.url ?? document}) but its body has no child elements: nothing rendered into it.`,
          { url: parsed.value?.url, summary },
        );
      }

      if (clause.minNodes != null && children < clause.minNodes) {
        return failCheck(
          id,
          subject,
          `The ${clause.surface} document is open but its body has ${children} child element${children === 1 ? "" : "s"}, fewer than the ${clause.minNodes} expected.`,
          { url: parsed.value?.url, summary },
        );
      }

      return passCheck(
        id,
        subject,
        `The ${clause.surface} document (${document}) is open and rendering: the surface relay answered with ${children} body child element${children === 1 ? "" : "s"}.`,
        { url: parsed.value?.url, summary },
      );
    }

    const message = String(parsed?.error?.message ?? raw);

    if (parsed?.error?.code === "E_TARGET_NOT_FOUND" || /\bis not open\b/i.test(message)) {
      if (!opened) return openThenAssertSurface(clause, stage, document, "the surface relay has no open document to answer from");

      return failCheck(
        id,
        subject,
        `The ${clause.surface} is declared (${document}) but nothing is rendering it: the surface relay has no open document to answer from, although this check opened it (extension_open answered ok). Open it with extension_open (surface: '${clause.surface}') and assert again.`,
        { document },
      );
    }

    return inconclusiveCheck(
      id,
      subject,
      `The surface relay could not be asked on ${stage.browser}: ${message.slice(0, 200)}`,
      "Start the session with extension_dev (its control channel is on unless allowControl: false) and extension_wait for ready, then assert again.",
    );
  }

  const targets = await stage.targets();
  if (targets === null) return stage.noSession(id, subject);

  const extensionId = await stage.extensionId();

  if (!extensionId) {
    return inconclusiveCheck(
      id,
      subject,
      "The extension's id could not be resolved from the running session, so the surface's own url cannot be formed and no target can be matched to it.",
      NO_SESSION_SETTLED_BY,
    );
  }

  const wanted = `chrome-extension://${extensionId}/${document}`;
  let target = targets.find(
    (candidate) =>
      candidate.type === "page" &&
      String(candidate.url ?? "").startsWith(wanted),
  );
  let attached: Awaited<ReturnType<typeof stage.attach>> = null;

  if (!target && clause.surface === "newtab") {
    for (const candidate of targets) {
      if (candidate.type !== "page" || !String(candidate.url ?? "").startsWith("chrome://newtab")) continue;

      const probe = await stage.attach(candidate.id);
      const owner = probe
        ? await probe.cdp
            .evaluate(probe.sessionId, "(() => { try { return chrome.runtime.id } catch { return null } })()")
            .catch(() => null)
        : null;

      if (owner === extensionId) {
        target = candidate;
        attached = probe;
        break;
      }
    }
  }

  if (!target) {
    const openPages = targets.filter((candidate) => candidate.type === "page").map((candidate) => candidate.url);
    const why = `no page target for ${wanted} is open in the session`;
    if (!opened) return openThenAssertSurface(clause, stage, document, why, { expectedUrl: wanted, openPages });

    return failCheck(
      id,
      subject,
      `The ${clause.surface} is declared (${document}) but nothing is rendering it: ${why}, although this check opened it (extension_open answered ok). Open it as a tab with extension_open (surface: '${clause.surface}', asTab: true) and assert again.`,
      { expectedUrl: wanted, openPages },
    );
  }

  attached ??= await stage.attach(target.id);

  if (!attached) {
    return inconclusiveCheck(
      id,
      subject,
      `A page target for ${wanted} exists but this server could not attach to it, so its document was never read.`,
      NO_SESSION_SETTLED_BY,
    );
  }

  const evidence = await attached.cdp.getRenderEvidence(attached.sessionId);

  if (!evidence) {
    return inconclusiveCheck(
      id,
      subject,
      `The ${clause.surface} page answered nothing to the render probe, so neither a rendered nor an empty document was observed.`,
      "Assert again once the page has settled, or read it with extension_inspect to see what the document is doing.",
    );
  }

  if (evidence.readyState === "loading") {
    return inconclusiveCheck(
      id,
      subject,
      `The ${clause.surface} document is still loading (document.readyState is "loading"), so a verdict now would judge a page that has not finished rendering.`,
      "Assert again once it has settled; extension_wait or a short retry is enough.",
      { evidence: evidence as Record<string, unknown> },
    );
  }

  if (clause.selector) {
    const probes = await attached.cdp.probeSelectors(attached.sessionId, [
      clause.selector,
    ]);
    const probe = probes?.[0];

    if (probe?.error) {
      return inconclusiveCheck(
        id,
        subject,
        `The selector ${clause.selector} could not be probed in the ${clause.surface}: the page refused it (${probe.error}).`,
        "Fix the selector (it must be a CSS selector the page's querySelectorAll accepts) and assert again.",
        { evidence: evidence as Record<string, unknown> },
      );
    }

    const count = probe?.count ?? 0;
    const wantedCount = clause.minNodes ?? 1;

    return count >= wantedCount
      ? passCheck(
          id,
          subject,
          `The ${clause.surface} is rendering ${count} node(s) matching ${clause.selector}, and at least ${wantedCount} was expected.`,
          { count, evidence: evidence as Record<string, unknown> },
        )
      : failCheck(
          id,
          subject,
          `The ${clause.surface} is open but ${clause.selector} matches ${count} node(s), fewer than the ${wantedCount} expected. The document holds ${evidence.bodyElementCount ?? 0} element(s) in all.`,
          { count, evidence: evidence as Record<string, unknown> },
        );
  }

  if (clause.minNodes != null) {
    const rendered = evidence.renderedElementCount ?? evidence.bodyElementCount ?? 0;

    return rendered >= clause.minNodes
      ? passCheck(
          id,
          subject,
          `The ${clause.surface} is rendering ${rendered} element(s), and at least ${clause.minNodes} were expected.`,
          { evidence: evidence as Record<string, unknown> },
        )
      : failCheck(
          id,
          subject,
          `The ${clause.surface} is open but renders ${rendered} element(s), fewer than the ${clause.minNodes} expected.`,
          { evidence: evidence as Record<string, unknown> },
        );
  }

  return renderedFromEvidence(evidence)
    ? passCheck(
        id,
        subject,
        `The ${clause.surface} is rendering ${document}: ${evidence.bodyElementCount ?? 0} element(s) and ${evidence.textLength ?? 0} character(s) of text in the body.`,
        { evidence: evidence as Record<string, unknown> },
      )
    : failCheck(
        id,
        subject,
        `The ${clause.surface} page is open at ${document} but nothing rendered into it: ${evidence.bodyElementCount ?? 0} element(s) and ${evidence.textLength ?? 0} character(s) of text in the body. A mount point with nothing mounted looks exactly like this.`,
        { evidence: evidence as Record<string, unknown> },
      );
}

function contractCompileErrors(projectPath: string, browser: string): string[] {
  try {
    const contract = JSON.parse(fs.readFileSync(readyContractPath(projectPath, browser), "utf8"));
    if (contract?.status !== "error") return [];

    return Array.isArray(contract.errors) ? contract.errors.map(String) : [];
  } catch {
    return [];
  }
}

function contractLoadRefusal(projectPath: string, browser: string): string | null {
  try {
    const contract = JSON.parse(
      fs.readFileSync(readyContractPath(projectPath, browser), "utf8"),
    ) as { code?: unknown; message?: unknown; extensionLoadRefusedReason?: unknown };
    if (contract.code !== "extension_load_refused") return null;

    return String(contract.extensionLoadRefusedReason || contract.message || "extension_load_refused");
  } catch {
    return null;
  }
}

function samePage(eventUrl: string, wanted: string): boolean {
  if (!eventUrl || !wanted) return false;
  if (eventUrl === wanted) return true;

  try {
    const a = new URL(eventUrl);
    const b = new URL(wanted);
    const strip = (pathname: string) => dropTrailing(pathname, "/") || "/";

    return a.origin === b.origin && strip(a.pathname) === strip(b.pathname);
  } catch {
    return false;
  }
}

function contractCompiledAtMs(projectPath: string, browser: string): number | null {
  try {
    const contract = JSON.parse(
      fs.readFileSync(readyContractPath(projectPath, browser), "utf8"),
    ) as { compiledAt?: unknown };
    const ms = typeof contract.compiledAt === "string" ? Date.parse(contract.compiledAt) : NaN;

    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

async function assertContentScriptInjected(
  clause: ContentScriptClause,
  stage: Stage,
): Promise<CheckResult> {
  const id = CONTENT_SCRIPT;
  const subject = clause.subject;

  const forbidden = contentScriptsForbidden(clause.url, stage.browser);

  if (forbidden) {
    return failCheck(
      id,
      subject,
      `No content script can run at ${clause.url}: ${forbidden}. No manifest change makes this expectation true.`,
    );
  }

  const read = stage.manifest();
  if (!read) return stage.noManifest(id, subject);

  const scripts = declaredContentScripts(read.manifest);
  const patterns = scripts.flatMap((entry) => entry.matches);
  const covering = coveringMatches(patterns, clause.url);

  const runId = readLogRunId(stage.projectPath, stage.browser);
  const stale = staleFileNote(stage.projectPath, stage.browser, runId);
  const compiledAt = contractCompiledAtMs(stage.projectPath, stage.browser);
  const lines = readLogEvents(stage.projectPath, stage.browser, {
    context: ["content"],
  }).filter((event) => {
    const ev = event as { url?: unknown; timestamp?: unknown };
    if (!samePage(String(ev.url ?? ""), clause.url)) return false;

    if (compiledAt !== null && typeof ev.timestamp === "number" && ev.timestamp < compiledAt) {
      return false;
    }

    return true;
  });

  if (lines.length > 0 && !stale) {
    return passCheck(
      id,
      subject,
      `The content context wrote ${lines.length} log line(s) at ${clause.url} in run ${runId || "(unnamed)"}, and only an injected content script writes from that context.`,
      { lines: lines.length, runId, coveringMatches: covering },
    );
  }

  if (stage.webkit) {
    return assertContentScriptInjectedOnWebKit(clause, stage, {
      covering,
      patterns,
    });
  }

  return inconclusiveCheck(
    id,
    subject,
    covering.length > 0
      ? `${covering.length} declared content_scripts match(es) cover ${clause.url} (${covering.join(", ")}), but nothing observable proves the script executed there: this platform cannot see into a content script's isolated world, and the content context logged nothing at that url in run ${runId || "(unnamed)"}.${stale ? ` ${stale}` : ""}`
      : `The built manifest (${read.file}) declares no content_scripts match covering ${clause.url}${patterns.length ? ` (declared: ${patterns.join(", ")})` : " and declares no content script at all"}. That is not proof of non-injection either: scripts registered at runtime with chrome.scripting.registerContentScripts are invisible to this reader.`,
    `Have the content script write one line, a console call or a dx.signal, and this check reads it from the log stream. To settle it now, ${stage.evalReach ? "read a marker the script sets with extension_eval (context: 'content', url: the page), which runs in the same isolated world the content script does" : "probe a DOM marker the script sets with extension_inspect (url: the page, probe: [its selector])"}.`,
    { coveringMatches: covering, declaredMatches: patterns, runId },
  );
}

async function assertBackgroundOnWebKit(
  clause: BackgroundClause,
  stage: Stage,
): Promise<CheckResult> {
  const id = BACKGROUND;
  const subject = clause.subject;
  const runId = readLogRunId(stage.projectPath, stage.browser);
  const stale = staleFileNote(stage.projectPath, stage.browser, runId);
  const lines = readLogEvents(stage.projectPath, stage.browser, {
    context: ["background"],
  });

  if (lines.length > 0 && !stale) {
    return passCheck(
      id,
      subject,
      `The background context wrote ${lines.length} log line(s) in run ${runId || "(unnamed)"} over the extension's bridge, and only a running background writes from that context.`,
      { lines: lines.length, runId },
    );
  }

  return inconclusiveCheck(
    id,
    subject,
    `${stage.browser} lists no background worker to this server, and the background context logged nothing in run ${runId || "(unnamed)"}${stale ? ` (${stale})` : ""}.`,
    "Have the background write one line on start (a console call), which reaches the dev session's log over the bridge once the extension is enabled; or open Web Inspector (Develop > Web Extension Background Content), attended.",
    { runId },
  );
}

async function assertContentScriptInjectedOnWebKit(
  clause: ContentScriptClause,
  stage: Stage,
  declared: { covering: string[]; patterns: string[] },
): Promise<CheckResult> {
  const id = CONTENT_SCRIPT;
  const subject = clause.subject;
  const client = stage.webdriver();

  if (!client) {
    return inconclusiveCheck(
      id,
      subject,
      `The content context logged nothing at ${clause.url} in this run, and no safaridriver session is recorded for ${stage.browser}, so no page was read either.${declared.covering.length ? ` ${declared.covering.length} declared match(es) cover the url (${declared.covering.join(", ")}), which is not proof the script ran.` : ""}`,
      `Open ${clause.url} in Safari with the extension enabled, have the content script write one line (a console call), and assert again: the line reaches the dev session's log over the bridge. ${webdriverSessionMissingHint(readWebDriverUnavailableReason(stage.projectPath, stage.browser))}`,
      { coveringMatches: declared.covering, declaredMatches: declared.patterns },
    );
  }

  let reading: Awaited<ReturnType<typeof readExtensionRoots>>;

  try {
    const current = await client.currentUrl();

    const navigated = !sameDocument(current, clause.url);

    if (navigated) await client.navigate(clause.url);

    reading = await readExtensionRoots(client);

    if (navigated) {
      const settleUntil = Date.now() + 1200;

      while (reading.roots === 0 && Date.now() < settleUntil) {
        await sleep(100);
        reading = await readExtensionRoots(client);
      }
    }
  } catch (error) {
    return inconclusiveCheck(
      id,
      subject,
      `The Safari automation window could not be read: ${error instanceof Error ? error.message : String(error)}.`,
      "Confirm the dev session still holds its window with extension_doctor, restart extension_dev --browser=safari if it ended, then assert again.",
      { coveringMatches: declared.covering, declaredMatches: declared.patterns },
    );
  }

  const extensionId =
    readyExtensionId(stage.projectPath, stage.browser) ??
    (await stage.extensionId());

  if (!extensionId) {
    return inconclusiveCheck(
      id,
      subject,
      `The Safari automation window shows ${reading.roots} extension root(s) at ${reading.url}, but this session recorded no extension id, so none of them can be attributed to this extension rather than another one.`,
      "Restart extension_dev --browser=safari on an Extension.js that stamps extensionId into ready.json, then assert again.",
      { roots: reading.roots, owners: reading.owners, url: reading.url },
    );
  }

  const owned = reading.owners.filter(
    (owner) => owner.length > 0 && owner.includes(extensionId),
  );

  if (owned.length > 0) {
    return passCheck(
      id,
      subject,
      `${owned.length} extension root(s) mounted by this extension's content script are in the DOM at ${reading.url}, read from the Safari automation window; only an injected content script mounts them.`,
      {
        roots: reading.roots,
        owners: owned,
        url: reading.url,
        coveringMatches: declared.covering,
      },
    );
  }

  return inconclusiveCheck(
    id,
    subject,
    declared.covering.length > 0
      ? `${declared.covering.length} declared content_scripts match(es) cover ${clause.url} (${declared.covering.join(", ")}), and the Safari automation window shows ${reading.roots} extension root(s) at ${reading.url}${reading.roots > 0 ? " none of which names this extension as owner" : ""}. A script that mounts no root leaves nothing this reader can see, and Safari carries no console feed over WebDriver to read a line instead.`
      : `The built manifest declares no content_scripts match covering ${clause.url}${declared.patterns.length ? ` (declared: ${declared.patterns.join(", ")})` : " and declares no content script at all"}, and the Safari automation window shows ${reading.roots} extension root(s) there.`,
    "Have the content script mount an element with data-extension-root (Extension.js stamps the owner on it), or set any DOM marker and read it with extension_eval (context: 'page', url: the page). A console line would need the WebDriver BiDi log domain, which this server does not speak yet.",
    {
      roots: reading.roots,
      owners: reading.owners,
      url: reading.url,
      coveringMatches: declared.covering,
      declaredMatches: declared.patterns,
    },
  );
}

interface StorageRead {
  shape: "found" | "absent" | "unreadable";
  value?: unknown;
}

export function readStorageValue(value: unknown, key: string): StorageRead {
  if (value === null || value === undefined) return { shape: "absent" };
  if (typeof value !== "object") return { shape: "found", value };
  if (Array.isArray(value)) return { shape: "unreadable" };

  const record = value as Record<string, unknown>;

  if (key in record) {
    return record[key] === undefined
      ? { shape: "absent" }
      : { shape: "found", value: record[key] };
  }

  if (record.result !== undefined) return readStorageValue(record.result, key);

  if (record.value !== undefined && record.key === key) {
    return { shape: "found", value: record.value };
  }

  return { shape: "absent" };
}

function canonical(value: unknown): string {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);

    if (node && typeof node === "object") {
      return Object.fromEntries(
        Object.keys(node as Record<string, unknown>)
          .sort()
          .map((key) => [key, walk((node as Record<string, unknown>)[key])]),
      );
    }

    return node === undefined ? null : node;
  };

  const encoded = JSON.stringify(walk(value));

  return encoded ?? "null";
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

async function assertStorageKeyPresent(
  clause: StorageClause,
  stage: Stage,
): Promise<CheckResult> {
  const id = STORAGE;
  const subject = clause.subject;
  const cli = [
    "storage",
    "get",
    stage.projectPath,
    "--area",
    clause.area,
    "--key",
    clause.key,
  ];
  if (clause.context) cli.push("--context", clause.context);

  cli.push("--browser", stage.browser);
  if (stage.timeout != null) cli.push("--timeout", String(stage.timeout));

  const raw = await runActVerb(cli, stage.projectPath, stage.timeout, COMMAND);
  let frame: unknown;

  try {
    frame = JSON.parse(raw);
  } catch {
    return inconclusiveCheck(
      id,
      subject,
      `The storage read returned something this server could not parse, so nothing was learned about ${subject}: ${truncate(raw)}`,
      "Run extension_storage_read with the same arguments and read the frame directly.",
    );
  }

  if (!isEnvelope(frame) || frame.ok === false) {
    const message =
      isEnvelope(frame) && frame.error
        ? frame.error.message
        : `the read did not return a usable envelope: ${truncate(frame)}`;

    return inconclusiveCheck(
      id,
      subject,
      `The platform refused the read, so ${subject} was never observed: ${message}`,
      (isEnvelope(frame) && typeof frame.hint === "string" && frame.hint) ||
        "Start the session with extension_dev (its control channel is on unless allowControl: false), then assert again.",
    );
  }

  const read = readStorageValue(frame.value, clause.key);

  if (read.shape === "unreadable") {
    return inconclusiveCheck(
      id,
      subject,
      `The engine's storage frame carried a shape this reader does not understand, so ${subject} was not observed: ${truncate(frame.value)}`,
      "Read it with extension_storage_read and compare the frame; this check refuses to guess a value out of it.",
    );
  }

  if (read.shape === "absent") {
    return failCheck(
      id,
      subject,
      `chrome.storage.${clause.area} holds no value for "${clause.key}".`,
      { area: clause.area, key: clause.key },
    );
  }

  if (clause.hasEquals && !sameValue(read.value, clause.equals)) {
    return failCheck(
      id,
      subject,
      `chrome.storage.${clause.area}.${clause.key} is ${truncate(read.value)}, and ${truncate(clause.equals)} was expected.`,
      { area: clause.area, key: clause.key, value: read.value },
    );
  }

  return passCheck(
    id,
    subject,
    clause.hasEquals
      ? `chrome.storage.${clause.area}.${clause.key} is ${truncate(read.value)}, as expected.`
      : `chrome.storage.${clause.area} holds "${clause.key}" (${truncate(read.value)}).`,
    { area: clause.area, key: clause.key, value: read.value },
  );
}

const REPLAY_SURFACES: Readonly<Record<string, string>> = {
  popup: "popup",
  options: "options",
  sidebar: "side-panel",
  newtab: "newtab",
  history: "history",
  bookmarks: "bookmarks",
};

const CONSOLE_ERROR_LEVELS = new Set(["error", "assert"]);

const NOTHING_LOGGED =
  "A log line is written only when the extension calls console.* or throws, and only extension pages and workers still open are read over the debug port: assert while the surface is open (extension_open) or after loading a page the content script matches.";

interface ReplayedConsole {
  read: Array<{ context: string; url: string; lines: number; errors: string[] }>;
  unread: number;
}

function replayContext(target: CdpTarget, origin: string, docs: Array<[string, string | null]>): string | null {
  if (BACKGROUND_TARGET_TYPES.has(target.type)) return "background";
  if (target.type !== "page") return null;

  const file = target.url.slice(origin.length).split(/[?#]/)[0];

  return docs.find(([, doc]) => doc === file)?.[0] ?? "page";
}

function replayWanted(context: string, contexts: string[] | undefined): boolean {
  if (!contexts?.length) return true;

  return contexts.includes(context) || (context === "sidebar" && contexts.includes("side-panel"));
}

/* @invariant A SILENT LOG IS READ BACK FROM THE BROWSER'S OWN CONSOLE
 * (ledger 2036). The engine writes logs.ndjson only when the extension calls
 * console.* or throws, so a clean side panel and options page driven through
 * extension_open, element_act and network_stub left no line and the check
 * stayed inconclusive, telling the agent to drive what it had driven. With a
 * live Chromium session and no line in scope, each open extension page and
 * worker is attached over the debug port and Runtime.enable replays the
 * console the browser kept for it; errors there fail, a clean replay passes,
 * and with nothing open the answer names what produces a line.
 */
async function replayExtensionConsoles(stage: Stage, contexts: string[] | undefined): Promise<ReplayedConsole | null> {
  if (!stage.chromium) return null;

  const extensionId = await stage.extensionId();
  const port = extensionId ? await stage.port() : null;
  const targets = port === null ? null : await stage.refreshTargets();
  if (!extensionId || port === null || !targets) return null;

  const origin = `chrome-extension://${extensionId}/`;
  const docs = Object.entries(REPLAY_SURFACES).map(([context, surface]): [string, string | null] => [context, surfaceDocument(stage.projectPath, stage.browser, surface)]);
  const wanted = targets.flatMap((target) => {
    if (!String(target.url ?? "").startsWith(origin)) return [];

    const context = replayContext(target, origin, docs);

    return context && replayWanted(context, contexts) ? [{ target, context }] : [];
  });

  if (!wanted.length) return null;

  const cdp = new CDPClient();
  const replayed: ReplayedConsole = { read: [], unread: 0 };

  try {
    await cdp.connect(await CDPClient.discoverBrowserWsUrl(port));

    for (const { target, context } of wanted) {
      try {
        cdp.resetConsole();
        const sessionId = await cdp.attachToTarget(target.id);
        await cdp.sendCommand("Runtime.enable", {}, sessionId);
        const lines = cdp.getConsoleMessages();
        await cdp.sendCommand("Target.detachFromTarget", { sessionId }).catch(() => undefined);
        replayed.read.push({
          context,
          url: target.url,
          lines: lines.length,
          errors: lines.filter((line) => CONSOLE_ERROR_LEVELS.has(line.level)).map((line) => line.text.replace(/\s+/g, " ").trim() || "(error with no message text)"),
        });
      } catch {
        replayed.unread += 1;
      }
    }
  } catch {
    return null;
  } finally {
    cdp.disconnect();
  }

  return replayed.read.length ? replayed : null;
}

function replayedVerdict(clause: ConsoleClause, replayed: ReplayedConsole, file: string): CheckResult {
  const ignored = clause.ignore ?? [];
  const all = replayed.read.flatMap((page) => page.errors);
  const kept = all.filter((message) => !ignored.some((needle) => message.includes(needle)));
  const lines = replayed.read.reduce((sum, page) => sum + page.lines, 0);
  const contexts = [...new Set(replayed.read.map((page) => page.context))].join(", ");
  const where = `${replayed.read.length} open extension page(s) and worker(s) (${contexts})`;
  const unread = replayed.unread ? `; ${replayed.unread} other target(s) did not answer` : "";
  const evidence = { source: "debug-port", logFile: file, targets: replayed.read.map(({ context, url }) => ({ context, url })), lines };

  if (kept.length > 0) {
    return failCheck(
      CONSOLE,
      clause.subject,
      `No line in scope reached ${file}, and the console the browser kept for ${where}, read over the debug port, holds ${kept.length} error(s): ${kept.slice(0, 5).map((message) => `"${message}"`).join("; ")}${kept.length > 5 ? ` and ${kept.length - 5} more` : ""}.`,
      { ...evidence, errors: kept.slice(0, 20) },
    );
  }

  return passCheck(
    CONSOLE,
    clause.subject,
    `No line in scope reached ${file}, so the console the browser kept for ${where} was read over the debug port: no error among ${lines} line(s)${all.length ? `, and ${all.length} matched an ignore entry and were not counted` : ""}${unread}. A page closed before this check took its console with it.`,
    evidence,
  );
}

async function assertConsoleErrorsEmpty(
  clause: ConsoleClause,
  stage: Stage,
): Promise<CheckResult> {
  const id = CONSOLE;
  const subject = clause.subject;
  const file = logsPath(stage.projectPath, stage.browser);
  const all = readLogEvents(stage.projectPath, stage.browser, {});
  const maxSeq = all.reduce(
    (max, event) => {
      const seq = (event as { seq?: unknown }).seq;

      return typeof seq === "number" && seq > max ? seq : max;
    },
    -1,
  );

  if (all.length === 0) {
    const reason = emptyReason(stage.projectPath, stage.browser);
    const replayed = reason || clause.since !== undefined ? null : await replayExtensionConsoles(stage, clause.context);
    if (replayed) return replayedVerdict(clause, replayed, file);

    return inconclusiveCheck(
      id,
      subject,
      reason ??
        `No log event has been written to ${file} for this session and no extension page or worker${clause.context?.length ? ` in context ${clause.context.join(", ")}` : ""} is open to read over the debug port, so there is no timeline to judge and "no errors" would only mean "nothing happened".`,
      reason ? "Start the session with extension_dev and drive it, then assert again." : NOTHING_LOGGED,
      { logFile: file },
    );
  }

  const runId = readLogRunId(stage.projectPath, stage.browser);
  const stale = staleFileNote(stage.projectPath, stage.browser, runId);

  if (stale) {
    return inconclusiveCheck(
      id,
      subject,
      `The log file holds ${all.length} event(s) but they do not belong to a live run, so they cannot answer for the session being tested. ${stale}`,
      "Start the session with extension_dev and drive it, then assert again.",
      { logFile: file, runId },
    );
  }

  const scopeQuery = {
    ...(clause.context ? { context: clause.context } : {}),
    ...(clause.since === undefined ? {} : { since: clause.since }),
  };

  if (clause.since !== undefined && clause.since > maxSeq) {
    return inconclusiveCheck(
      id,
      subject,
      `The since cursor ${clause.since} is past the newest event in this run (seq ${maxSeq}), so it belongs to another run or process and selects nothing.`,
      "Read extension_logs_read to find the current run's seq, then assert with a cursor from it.",
      { logFile: file, runId, maxSeq },
    );
  }

  const inScope = readLogEvents(stage.projectPath, stage.browser, scopeQuery);

  if (inScope.length === 0) {
    const replayed = clause.since === undefined ? await replayExtensionConsoles(stage, clause.context) : null;
    if (replayed) return replayedVerdict(clause, replayed, file);

    return inconclusiveCheck(
      id,
      subject,
      `No log event matches this clause's scope (${
        clause.context?.length ? `context ${clause.context.join(", ")}` : "all contexts"
      }${clause.since === undefined ? "" : `, after seq ${clause.since}`}) in run ${runId || "(unnamed)"}, so "no errors" there would only mean "nothing happened there".`,
      NOTHING_LOGGED,
      { logFile: file, runId, events: all.length },
    );
  }

  const guestIds = sessionGuestIdentity(stage.projectPath, stage.browser).expectedIds;
  const allErrorEvents = readLogEvents(stage.projectPath, stage.browser, {
    ...scopeQuery,
    level: "error",
  });
  const errorEvents = allErrorEvents.filter((event) => browserEventBelongsTo(event, guestIds));
  const foreignErrors = allErrorEvents.length - errorEvents.length;
  const ignored = clause.ignore ?? [];
  const byAuthor: Record<ErrorAuthor, string[]> = { extension: [], page: [], unattributed: [] };
  let ignoredCount = 0;

  for (const event of errorEvents) {
    const message = errorEventText(event).replace(/\s+/g, " ").trim() || "(error event with no message text)";
    if (ignored.some((needle) => message.includes(needle))) ignoredCount += 1;
    else byAuthor[errorAuthor(event)].push(message);
  }

  const kept = byAuthor.extension;
  const pageErrors = byAuthor.page;
  const unattributed = byAuthor.unattributed;
  const quoted = (list: string[]) => `${list
    .slice(0, 5)
    .map((message) => `"${message}"`)
    .join("; ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;
  const pageEvidence = {
    ...(pageErrors.length ? { pageErrors: pageErrors.slice(0, 20) } : {}),
    ...(unattributed.length ? { unattributedErrors: unattributed.slice(0, 20) } : {}),
  };
  const scope = clause.context?.length
    ? ` in context(s) ${clause.context.join(", ")}`
    : "";

  if (kept.length > 0) {
    return failCheck(
      id,
      subject,
      `${kept.length} error-level log event(s)${scope} in run ${runId || "(unnamed)"}: ${quoted(kept)}.`,
      { errors: kept.slice(0, 20), runId, ...pageEvidence },
    );
  }

  if (unattributed.length > 0) {
    return inconclusiveCheck(
      id,
      subject,
      `No error-level log event${scope} in run ${runId || "(unnamed)"} is the extension's, but ${unattributed.length} error(s) the browser raised on a page the content script runs in carry no stack or source file to tell the page's from the content script's: ${quoted(unattributed)}. This check fails only on an error it can attribute to the extension.`,
      `If the content script does not cause ${unattributed.length === 1 ? "it" : "them"} (a ResizeObserver loop notice needs a ResizeObserver; YouTube raises one on its own), assert again with ignore naming ${unattributed.length === 1 ? "it" : "them"}, such as ignore: ["${unattributed[0]!.slice(0, 40).replace(/["\\]/g, "")}"]; extension_logs_read {level: "error", context: "content"} lists ${unattributed.length === 1 ? "it" : "them"} with the page url.`,
      { runId, ...pageEvidence },
    );
  }

  const droppedLines = readLogDropped(stage.projectPath, stage.browser);

  if (droppedLines > 0) {
    return inconclusiveCheck(
      id,
      subject,
      `No error-level log event${scope} among the ${all.length} event(s) that reached the file in run ${runId || "(unnamed)"}, but the writer dropped ${droppedLines} line(s) when it fell behind, and any of them may have been an error.`,
      "Read extension_logs_read with follow: true while driving the extension, which streams lines the file writer dropped, then assert again.",
      { events: all.length, dropped: droppedLines, runId },
    );
  }

  return passCheck(
    id,
    subject,
    `No error-level log event${scope} among ${all.length} event(s) in run ${runId || "(unnamed)"}${
      ignoredCount
        ? `, and ${ignoredCount} matched an ignore entry and were not counted`
        : ""
    }${foreignErrors ? `; ${foreignErrors} browser-relayed error(s) from other origins were not counted` : ""}${
      pageErrors.length ? `; ${pageErrors.length} error(s) the host page threw, by their stack or source file, were not counted: ${quoted(pageErrors)}` : ""
    }.`,
    { events: all.length, ignored: ignoredCount, foreignErrors, runId, ...pageEvidence },
  );
}

async function evaluateClause(
  clause: Clause,
  stage: Stage,
): Promise<CheckResult> {
  if (stage.webkit && clause.assert === BACKGROUND) {
    return assertBackgroundOnWebKit(clause, stage);
  }

  switch (clause.assert) {
    case BACKGROUND:
      return assertBackgroundWorker(clause, stage);
    case SURFACE:
      return assertSurfaceRendered(clause, stage);
    case CONTENT_SCRIPT:
      return assertContentScriptInjected(clause, stage);
    case STORAGE:
      return assertStorageKeyPresent(clause, stage);
    case NO_OUTSIDE_REQUESTS:
      return assertNoOutsideRequests(clause, stage);
    case PAGE_WORLD:
      return assertPageWorldClean(clause, stage);
    default:
      return assertConsoleErrorsEmpty(clause, stage);
  }
}

export async function handler(args: {
  projectPath: string;
  expect: unknown;
  browser?: string;
  timeout?: number;
}): Promise<string> {
  const { clauses, issues } = parseClauses(args.expect);

  if (issues.length > 0) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "bad-request",
      error: {
        code: "E_BAD_REQUEST",
        name: "BadRequest",
        message: `expect could not be read as a list of expectations: ${issues.join("; ")}`,
      },
      value: {
        checks: ASSERT_CHECKS.map((check) => ({
          assert: check.id,
          title: check.title,
        })),
      },
      hint: "Each entry is an object whose `assert` names one of the checks above, plus that check's own arguments.",
    });
  }

  const ambiguous = ambiguousSessionRefusal(COMMAND, args.projectPath, args.browser);
  if (ambiguous) return ambiguous;

  const { browser } = resolveSessionBrowser(
    args.projectPath,
    args.browser,
    "chrome",
  );
  const stage = new Stage(args.projectPath, browser, args.timeout);
  const checks: CheckResult[] = [];
  let leftActive: string | null = null;

  try {
    for (const clause of clauses) {
      checks.push(await evaluateClause(clause, stage));
    }

    leftActive = await stage.restoreActiveTab();
  } finally {
    stage.dispose();
  }

  const verdict = assertVerdict({
    checks,
    producer: { name: "@extension.dev/mcp", version: serverVersion() },
    subject: { projectPath: args.projectPath, browser },
  });

  const compileErrors = contractCompileErrors(args.projectPath, browser);

  return envelope({
    ...okOrRefusal(verdict.passed, () => ({
      code: "E_ASSERT_FAILED",
      message: `The verdict is ${verdict.outcome}: ${verdictSentence(verdict)}`,
    })),
    command: COMMAND,
    status: verdict.outcome,
    value: verdict,
    hint: oneHint(
      compileErrors.length
        ? `The session's build failed (${compileErrors.length} compile error(s), the first: ${compileErrors[0]}): fix it, let the dev server recompile, then assert again. ${verdictSentence(verdict)}`
        : verdictSentence(verdict),
      verdict.passed
        ? null
        : compileErrors.length
        ? "Fix the compile error this answer names, let the dev server recompile (extension_wait with for: \"rebuild\"), then call extension_assert again."
        : verdict.failures.length
          ? `Fix what the failing check${verdict.failures.length === 1 ? "" : "s"} (${verdict.failures.join(", ")}) say${verdict.failures.length === 1 ? "s" : ""} in value.checks, then call extension_assert again.`
          : "Nothing failed, but not every check could be judged: do what each inconclusive check in value.checks names in settledBy or detail, then call extension_assert again.",
    ),
    warnings: [
      ...(leftActive ? [leftActive] : []),
      ...(compileErrors.length
        ? [
            `ready.json records ${compileErrors.length} compile error(s) for this session, so the extension never loaded as written; inconclusive checks below are explained by that build, not by what this platform can cover.`,
          ]
        : []),
      ...(verdict.inconclusive.length
        ? [
            `Inconclusive: ${verdict.inconclusive.join(" | ")}. Read each check's settledBy for the evidence that would answer it; none of these is a pass.`,
          ]
        : []),
    ],
  });
}

export { checkKey };
