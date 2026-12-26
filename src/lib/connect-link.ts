// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { localMoment } from "./device-wait";
import { envelope } from "./envelope";
import { mcpOrigins } from "./origins";
import { openProjectApi, projectApiSend } from "./project-api";
import { tokenRefusal } from "./token-refusal";
import { isRow, text } from "./row";
import { nextStep, storeLabel, storeSettingsUrl } from "./store-connection";

type Row = Record<string, unknown>;

export const CONNECT_LINK_STATUS = "store-connect-link";

export const CONNECT_LINK_STORES = new Set(["chrome", "edge", "firefox", "safari"]);

export const CONNECT_SESSION_NOT_FOUND = "CONNECT_SESSION_NOT_FOUND";

export const REFUSAL_MAX = 200;

export const ACCOUNT_MAX = 120;

export const KEY_IN_CONSOLE_ONLY = "A key is typed only in the extension.dev console, never in this chat.";

export interface ConnectLink {
  url: string;
  userCode: string;
  expiresAt: string;
  status: "pending" | "connected";
  connectedAs?: string;
  lastRefusal?: string;
}

function oneLine(value: string, max: number): string {
  const line = value.replace(/\s+/g, " ").trim();

  return line.length > max ? `${line.slice(0, max - 3).trimEnd()}...` : line;
}

function projectRef(project: string): { workspace: string; project: string } | null {
  const [workspace, slug, ...rest] = project.split("/");

  return workspace && slug && !rest.length ? { workspace, project: slug } : null;
}

function consoleLink(raw: unknown, api?: string): string {
  try {
    const url = new URL(text(raw));

    return url.origin === new URL(mcpOrigins(api).console).origin ? url.href : "";
  } catch {
    return "";
  }
}

export function storePageUrl(project: string, api?: string): string {
  const ref = projectRef(project);

  return ref ? storeSettingsUrl(ref, api) : "";
}

/* @invariant A CONNECT LINK IS THE PLATFORM'S OR THE CONSOLE STORE PAGE,
 * NEVER ONE THIS SERVER COMPOSES. A connect session the platform opened is
 * read into four facts only: the console address the platform built for it
 * (kept only on the console's own origin), the short code, when it expires
 * and whether the store is pending or connected (with who it connected as,
 * and the store's last refusal words, each cut to one line of fixed length
 * because a store wrote them and a model reads them). Without a platform
 * address the link is the project's store settings page in the console.
 * This server never composes a connect address and redirects nowhere; the
 * platform's own address carries its session and code by its own design.
 */
export function connectLinkOf(view: Row, project: string, api?: string): ConnectLink | null {
  const session = isRow(view.session) ? view.session : view;
  const userCode = text(session.userCode);
  const expiresAt = text(session.expiresAt);
  const url = consoleLink(view.consoleUrl, api) || storePageUrl(project, api);
  if (!userCode || !expiresAt || !url) return null;

  const status = text(session.status) === "connected" ? "connected" : "pending";
  const connectedAs = oneLine(text(session.connectedAs), ACCOUNT_MAX);
  const refusal = isRow(session.lastRefusal) ? oneLine(text(session.lastRefusal.message), REFUSAL_MAX) : "";

  return { url, userCode, expiresAt, status, ...(connectedAs ? { connectedAs } : {}), ...(refusal ? { lastRefusal: refusal } : {}) };
}

export type ConnectLinkOpen = { link: ConnectLink } | { unopened: string };

export async function openConnectLink(options: { command: string; project: string; store: string; api?: string }): Promise<ConnectLinkOpen> {
  const { project, store, api } = options;
  if (!CONNECT_LINK_STORES.has(store) || !projectRef(project)) return { unopened: `no connect session exists for ${store || "that store"} on ${project || "no project"}` };

  const opened = await openProjectApi({ command: options.command, project, api });
  if (!opened.ok) return { unopened: opened.message };

  const sent = await projectApiSend<Row>(opened.api, "POST", `stores/${encodeURIComponent(store)}/connect-session`, {});

  if (!sent.ok) {
    const known = tokenRefusal(sent.code, { workspace: project.split("/")[0], project, storePage: storePageUrl(project, api) });

    if (known) return { unopened: known.hint };
    if (sent.code === CONNECT_SESSION_NOT_FOUND) return { unopened: "the connect session expired; call connect again for a new link and code" };
    if (sent.status === 429) return { unopened: `the platform opened too many connect sessions for ${storeLabel(store)} on ${project} this hour${sent.retryAfterSeconds ? `; try again in ${sent.retryAfterSeconds} seconds` : ""}` };

    return { unopened: sent.message };
  }

  const link = connectLinkOf(sent.json, project, api);

  return link ? { link } : { unopened: "the platform answered without a connect code" };
}

export function connectLinkSay(store: string, project: string, link: ConnectLink, fromPlatform: boolean): string {
  const name = storeLabel(store);

  if (link.status === "connected") return `${name} is connected to ${project}${link.connectedAs ? ` as ${link.connectedAs}` : ""}.`;

  const open = fromPlatform
    ? `Open ${link.url} to connect ${name} to ${project} in the extension.dev console; if it asks for a code, enter ${link.userCode}.`
    : `Open the store settings of ${project} at ${link.url} in the extension.dev console and enter the code ${link.userCode} to connect ${name}.`;
  const refused = link.lastRefusal ? ` The last try was refused: "${link.lastRefusal}".` : "";

  return `${open} ${KEY_IN_CONSOLE_ONLY} The code works until ${localMoment(link.expiresAt)}.${refused}`;
}

export function connectReadBack(project: string, store: string): string {
  return `extension_submission_read {action:"preflight", browsers:["${store}"], project:"${project}"}`;
}

export function connectLinkAnswer(command: string, facts: { workspace?: string; project: string; store: string; api?: string; note?: string }, link: ConnectLink): string {
  const fromPlatform = link.url !== storePageUrl(facts.project, facts.api);
  const say = connectLinkSay(facts.store, facts.project, link, fromPlatform);

  return envelope({
    ok: true,
    command,
    status: CONNECT_LINK_STATUS,
    value: {
      ...(facts.workspace ? { workspace: facts.workspace } : {}),
      project: facts.project,
      store: facts.store,
      connectLink: link,
      sayToPerson: say,
      nextStep: nextStep(link.status === "connected" ? "done" : "connect", say, link.url),
    },
    hint: [facts.note ?? "", `Tell the person: "${say}"`, link.status === "connected" ? "" : `Once they say it is done, call ${connectReadBack(facts.project, facts.store)} to read whether it is connected.`].filter(Boolean).join(" "),
  });
}

export function givenConnectLink(raw: unknown, project: string, api?: string): ConnectLink | null {
  if (!isRow(raw)) return null;

  const url = consoleLink(raw.url, api);

  return url ? connectLinkOf({ consoleUrl: url, session: { ...raw, lastRefusal: raw.lastRefusal ? { message: raw.lastRefusal } : null } }, project, api) : null;
}
