// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import path from "node:path";

import { CDPClient } from "./cdp";
import { MAX_DELAY_MS, STUB_FAILS, describeRule, lostRequestsLine, parseStubRule, patternMatches, ruleMatches, type LostRequest, type StubFail, type StubRule, type StubRuleInput } from "./network-rules";

export { MAX_DELAY_MS, STUB_FAILS, describeRule, lostRequestsLine, parseStubRule, patternMatches, ruleMatches };
export type { LostRequest, StubFail, StubRule, StubRuleInput };

export interface StubLink {
  sendCommand(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs?: number,
  ): Promise<unknown>;
  onEvent(handler: (msg: Record<string, unknown>) => void): () => void;
  onClose(handler: () => void): void;
  disconnect(): void;
}

export const MAX_REQUESTS = 500;

export interface StubRequest {
  url: string;
  method: string;
  target: { type: string; url: string };
  ruleId: string | null;
  checked: boolean;
  at: number;
  type?: string;
  status?: number;
  durationMs?: number;
  failed?: string;
  lost?: boolean;
  held?: boolean;
}


export interface InterceptionRefusal {
  targetId: string;
  type: string;
  url: string;
  title: string;
  message: string;
  affects: "extension" | "web-page" | "none";
}

interface Recorded extends StubRequest {
  key: string;
  startedTs?: number;
}

const SESSION_COMMAND_TIMEOUT_MS = 2_000;
const CORS_HEADER = "access-control-allow-origin";
const LOST_REQUEST = /invalid interceptionid|no session with given id|session with given id not found|target closed/i;

export const stubLinks = {
  open: async (port: number): Promise<StubLink> => {
    const ws = await CDPClient.discoverBrowserWsUrl(port);
    const client = new CDPClient();
    await client.connect(ws);

    return client;
  },
};


function responseHeaders(rule: StubRule): Array<{ name: string; value: string }> {
  const sent = Object.entries(rule.headers).map(([name, value]) => ({ name, value }));
  const names = new Set(sent.map((header) => header.name.toLowerCase()));

  if (!names.has("content-type")) sent.unshift({ name: "Content-Type", value: rule.contentType });
  if (!names.has(CORS_HEADER)) sent.push({ name: "Access-Control-Allow-Origin", value: "*" });

  return sent;
}

export class StubSession {
  readonly rules: StubRule[] = [];
  readonly requests: Recorded[] = [];
  private readonly unanswered: Array<{ url: string; message: string; said: boolean }> = [];
  private readonly refusals = new Map<string, InterceptionRefusal & { said: boolean }>();
  readonly startedAt = Date.now();
  dropped = 0;
  private readonly lostRequests: LostRequest[] = [];
  private readonly usedIds = new Set<string>();
  private readonly holds = new Map<string, Set<() => void>>();
  private readonly targets = new Map<string, { targetId: string; type: string; url: string; title: string }>();
  private readonly byKey = new Map<string, Recorded>();
  private unsubscribe: (() => void) | null = null;
  private closed = false;

  constructor(
    readonly projectPath: string,
    readonly browser: string,
    private readonly link: StubLink,
    private readonly onGone: () => void,
  ) {}

  get live(): boolean {
    return !this.closed;
  }

  get lost(): LostRequest[] {
    return this.lostRequests.filter((request) => this.rules.some((rule) => rule.id === request.ruleId));
  }

  get ids(): string[] {
    return [...this.usedIds];
  }

  /* @invariant A TARGET THAT REFUSED INTERCEPTION IS NAMED ONCE, BY TYPE, URL
   * AND WHETHER IT CAN HIDE THE EXTENSION'S REQUESTS. Every network answer
   * repeated "1 target(s) refused interception (other F5167515…: CDP command
   * timed out)", with a session id for a name and no word on whether it
   * mattered (ledger 1721). A refusal carries the target's type, url, title
   * and targetId, and says whether it is an extension context, a web page or
   * neither; one that hides no extension request is said on the first answer
   * after it and never again, one that can hide them is said on every answer
   * while its target lives. */
  refusalsToSay(): InterceptionRefusal[] {
    const due = [...this.refusals.values()].filter((refusal) => !refusal.said || refusal.affects !== "none");
    for (const refusal of due) refusal.said = true;

    return due.map(({ said: _said, ...refusal }) => refusal);
  }

  unansweredToSay(): Array<{ url: string; message: string }> {
    const due = this.unanswered.filter((entry) => !entry.said);
    for (const entry of due) entry.said = true;

    return due.map(({ url, message }) => ({ url, message }));
  }

  private async refused(sessionId: string, error: unknown): Promise<void> {
    if (this.refusals.has(sessionId)) return;

    const target = this.targets.get(sessionId) ?? { targetId: "", type: "target", url: "", title: "" };
    const entry = { ...target, message: error instanceof Error ? error.message : String(error), affects: "none" as InterceptionRefusal["affects"], said: false };
    this.refusals.set(sessionId, entry);

    if (!entry.url && entry.targetId) {
      const read = (await this.link.sendCommand("Target.getTargetInfo", { targetId: entry.targetId }, undefined, SESSION_COMMAND_TIMEOUT_MS).catch(() => null)) as
        | { targetInfo?: { url?: unknown; title?: unknown } }
        | null;
      if (typeof read?.targetInfo?.url === "string") entry.url = read.targetInfo.url;
      if (typeof read?.targetInfo?.title === "string") entry.title = read.targetInfo.title;
    }

    entry.affects = /^chrome-extension:/i.test(entry.url) ? "extension" : /^(https?|file):/i.test(entry.url) ? "web-page" : "none";
  }

  private hold(rule: StubRule): Promise<boolean> {
    return new Promise((resolve) => {
      const waiting = this.holds.get(rule.id) ?? new Set<() => void>();
      let settled = false;

      const settle = (kept: boolean) => {
        if (settled) return;

        settled = true;
        resolve(kept);
      };

      const release = () => {
        waiting.delete(release);
        settle(false);
      };

      setTimeout(() => {
        waiting.delete(release);
        settle(this.rules.includes(rule));
      }, rule.delayMs);

      waiting.add(release);
      this.holds.set(rule.id, waiting);
    });
  }

  async start(): Promise<void> {
    this.unsubscribe = this.link.onEvent((msg) => {
      void this.handle(msg);
    });

    this.link.onClose(() => this.gone());
    await this.link.sendCommand("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
  }

  private gone(): void {
    if (this.closed) return;

    this.closed = true;
    this.unsubscribe?.();
    this.onGone();
  }

  private session(sessionId: string, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return this.link.sendCommand(method, params, sessionId, SESSION_COMMAND_TIMEOUT_MS);
  }

  private fetchPatterns(): Array<{ urlPattern: string; requestStage: "Request" }> {
    const patterns = [...new Set(this.rules.map((rule) => rule.url))];

    return patterns.map((urlPattern) => ({ urlPattern, requestStage: "Request" as const }));
  }

  private async armFetch(sessionId: string): Promise<void> {
    try {
      if (this.rules.length) {
        await this.session(sessionId, "Fetch.enable", { patterns: this.fetchPatterns() });
      } else {
        await this.session(sessionId, "Fetch.disable");
      }
    } catch (error) {
      await this.refused(sessionId, error);
    }
  }

  private async arm(sessionId: string, waiting: boolean): Promise<void> {
    try {
      await this.session(sessionId, "Network.enable");
    } catch (error) {
      await this.refused(sessionId, error);
    }

    await this.armFetch(sessionId);

    try {
      await this.session(sessionId, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    } catch {
    }

    if (waiting) {
      try {
        await this.session(sessionId, "Runtime.runIfWaitingForDebugger");
      } catch {
      }
    }
  }

  private record(sessionId: string, key: string, method: string, url: string, ruleId: string | null, type: unknown, startedTs?: unknown): void {
    if (this.byKey.has(key)) return;

    if (this.requests.length >= MAX_REQUESTS) {
      const oldest = this.requests.shift();
      if (oldest) this.byKey.delete(oldest.key);

      this.dropped += 1;
    }

    const target = this.targets.get(sessionId) ?? { type: "unknown", url: "" };
    const entry: Recorded = {
      key,
      url,
      method,
      target: { type: target.type, url: target.url },
      ruleId,
      checked: this.rules.length > 0,
      at: Date.now() - this.startedAt,
      ...(typeof type === "string" && type ? { type } : {}),
      ...(typeof startedTs === "number" ? { startedTs } : {}),
    };
    this.requests.push(entry);
    this.byKey.set(key, entry);
  }

  private settle(key: string, params: Record<string, unknown>, failed?: string): void {
    const entry = this.byKey.get(key);
    if (!entry) return;

    if (failed) entry.failed = failed;

    if (typeof params.timestamp === "number" && entry.startedTs !== undefined) entry.durationMs = Math.max(0, Math.round((params.timestamp - entry.startedTs) * 1000));
  }

  private async handle(msg: Record<string, unknown>): Promise<void> {
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";

    if (msg.method === "Target.attachedToTarget") {
      const info = (params.targetInfo ?? {}) as Record<string, unknown>;
      const attached = String(params.sessionId ?? "");
      if (!attached || this.targets.has(attached)) return;

      this.targets.set(attached, { targetId: String(info.targetId ?? ""), type: String(info.type ?? ""), url: String(info.url ?? ""), title: String(info.title ?? "") });
      await this.arm(attached, params.waitingForDebugger === true);

      return;
    }

    if (msg.method === "Target.detachedFromTarget") {
      this.targets.delete(String(params.sessionId ?? ""));
      this.refusals.delete(String(params.sessionId ?? ""));

      return;
    }

    if (msg.method === "Target.targetInfoChanged") {
      const info = (params.targetInfo ?? {}) as Record<string, unknown>;

      for (const target of this.targets.values()) {
        if (target.targetId === info.targetId && typeof info.url === "string") target.url = info.url;
      }

      return;
    }

    if (!sessionId) return;

    if (msg.method === "Network.requestWillBeSent") {
      const request = (params.request ?? {}) as Record<string, unknown>;
      const url = String(request.url ?? "");
      const method = String(request.method ?? "GET");
      const rule = this.rules.find((candidate) => ruleMatches(candidate, method, url));
      this.record(sessionId, `${sessionId}:n:${String(params.requestId ?? url)}`, method, url, rule?.id ?? null, params.type, params.timestamp);

      return;
    }

    if (msg.method === "Network.responseReceived") {
      const entry = this.byKey.get(`${sessionId}:n:${String(params.requestId ?? "")}`);
      const response = (params.response ?? {}) as Record<string, unknown>;

      if (entry && typeof response.status === "number") entry.status = response.status;
      if (entry && !entry.type && typeof params.type === "string") entry.type = params.type;

      return;
    }

    if (msg.method === "Network.loadingFinished" || msg.method === "Network.loadingFailed") {
      const failed = msg.method === "Network.loadingFailed" ? String(params.errorText || (params.canceled ? "canceled" : "failed")) : undefined;
      this.settle(`${sessionId}:n:${String(params.requestId ?? "")}`, params, failed);

      return;
    }

    if (msg.method === "Fetch.requestPaused") {
      const request = (params.request ?? {}) as Record<string, unknown>;
      const url = String(request.url ?? "");
      const method = String(request.method ?? "GET");
      const requestId = String(params.requestId ?? "");
      const rule = this.rules.find((candidate) => ruleMatches(candidate, method, url));
      const key = typeof params.networkId === "string" ? `${sessionId}:n:${params.networkId}` : `${sessionId}:f:${requestId}`;
      this.record(sessionId, key, method, url, rule?.id ?? null, params.resourceType);

      try {
        if (rule) {
          const entry = this.byKey.get(key);
          if (entry && entry.ruleId === null) entry.ruleId = rule.id;

          if (rule.delayMs) {
            if (entry) entry.held = true;

            const kept = await this.hold(rule);

            if (entry) delete entry.held;

            if (this.closed) return;

            if (!this.targets.has(sessionId) || entry?.failed) {
              if (kept) this.markLost(key, url, rule);

              return;
            }

            if (!kept) {
              if (entry) entry.ruleId = null;

              await this.session(sessionId, "Fetch.continueRequest", { requestId });

              return;
            }
          }

          if (rule.fail) {
            await this.session(sessionId, "Fetch.failRequest", { requestId, errorReason: STUB_FAILS[rule.fail] });
          } else if (rule.passThrough) {
            await this.session(sessionId, "Fetch.continueRequest", { requestId });
          } else {
            await this.session(sessionId, "Fetch.fulfillRequest", {
              requestId,
              responseCode: rule.status,
              responseHeaders: responseHeaders(rule),
              body: Buffer.from(rule.body, "utf8").toString("base64"),
            });
          }

          rule.hits += 1;
        } else {
          await this.session(sessionId, "Fetch.continueRequest", { requestId });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        if (!LOST_REQUEST.test(message)) this.unanswered.push({ url, message, said: false });
        else if (rule) this.markLost(key, url, rule);
      }
    }
  }

  private markLost(key: string, url: string, rule: StubRule): void {
    const entry = this.byKey.get(key);
    if (entry) entry.lost = true;

    this.lostRequests.push({ url, ruleId: rule.id, delayed: rule.delayMs > 0 });
  }

  private release(id: string): void {
    for (const release of [...(this.holds.get(id) ?? [])]) release();

    this.holds.delete(id);
  }

  async add(rule: StubRule): Promise<void> {
    this.rules.push(rule);
    this.usedIds.add(rule.id);
    await this.rearm();
  }

  async remove(id: string): Promise<boolean> {
    const at = this.rules.findIndex((rule) => rule.id === id);

    if (at < 0) return false;

    this.rules.splice(at, 1);
    this.release(id);
    await this.rearm();

    return true;
  }

  async clear(): Promise<number> {
    const cleared = this.rules.length;
    const ids = this.rules.map((rule) => rule.id);
    this.rules.splice(0);
    for (const id of ids) this.release(id);
    this.requests.splice(0);
    this.byKey.clear();
    this.lostRequests.splice(0);
    this.dropped = 0;
    await this.rearm();

    return cleared;
  }

  private async rearm(): Promise<void> {
    for (const sessionId of this.targets.keys()) {
      await this.armFetch(sessionId);
    }
  }

  dispose(): void {
    this.closed = true;
    this.unsubscribe?.();

    try {
      this.link.disconnect();
    } catch {
    }
  }
}

const live = new Map<string, StubSession>();

function keyOf(projectPath: string, browser: string): string {
  return `${path.resolve(projectPath)}::${browser}`;
}

export function liveNetworkStubs(projectPath?: string, browser?: string): StubSession[] {
  const found: StubSession[] = [];

  for (const session of live.values()) {
    if (!session.live) continue;
    if (projectPath && path.resolve(session.projectPath) !== path.resolve(projectPath)) continue;
    if (browser && session.browser !== browser) continue;

    found.push(session);
  }

  return found;
}

export async function openNetworkStubs(projectPath: string, browser: string, port: number): Promise<StubSession> {
  const key = keyOf(projectPath, browser);
  const current = live.get(key);
  if (current?.live) return current;

  const link = await stubLinks.open(port);
  const session = new StubSession(projectPath, browser, link, () => {
    if (live.get(key) === session) live.delete(key);
  });

  try {
    await session.start();
  } catch (error) {
    session.dispose();

    throw error;
  }

  live.set(key, session);

  return session;
}

export function dropNetworkStubs(projectPath: string, browser: string): number {
  const key = keyOf(projectPath, browser);
  const session = live.get(key);
  if (!session) return 0;

  const rules = session.rules.length;
  session.dispose();
  live.delete(key);

  return rules;
}

export const STUBBED_READERS: ReadonlySet<string> = new Set([
  "extension_inspect",
  "extension_dom_snapshot",
  "extension_screenshot",
  "extension_eval",
  "extension_assert",
  "extension_logs_read",
  "extension_storage",
  "extension_open",
  "extension_reload",
  "extension_installed_read",
]);

export function stubbedReadWarning(name: string, args: Record<string, unknown>): string | undefined {
  if (!STUBBED_READERS.has(name)) return undefined;

  const projectPath = typeof args.projectPath === "string" && args.projectPath ? args.projectPath : undefined;
  const browser = typeof args.browser === "string" && args.browser ? args.browser : undefined;
  const sessions = liveNetworkStubs(projectPath, browser).filter((session) => session.rules.length > 0);
  if (sessions.length === 0) return undefined;

  const rules = sessions.reduce((sum, session) => sum + session.rules.length, 0);
  const hits = sessions.reduce((sum, session) => sum + session.rules.reduce((inner, rule) => inner + rule.hits, 0), 0);
  const browsers = [...new Set(sessions.map((session) => session.browser))].join(", ");
  const answering = sessions.some((session) => session.rules.some((rule) => !rule.passThrough));
  const lost = sessions.flatMap((session) => session.lost);
  const tail = lost.length ? ` ${lostRequestsLine(lost)}` : "";

  if (!answering) return `${rules} network delay rule(s) from extension_network_stub are live on the ${browsers} session (${hits} request(s) slowed so far): what this read shows came from the real server, later than it would have. extension_network_read {action: "requests"} has the timings; extension_network_stub {action: "clear"} takes them down.${tail}`;

  return `${rules} network stub rule(s) from extension_network_stub are live on the ${browsers} session (${hits} request(s) answered by them so far), so what this read shows may come from a stub, not the real server. extension_network_read {action: "requests"} says which requests hit one; {action: "clear"} takes them down.${tail}`;
}
