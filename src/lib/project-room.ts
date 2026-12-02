// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { billingUrl } from "./console-urls";
import { envelope } from "./envelope";

export const PROJECT_LIMIT_CODE = "PROJECT_LIMIT_EXCEEDED";
export const PROJECT_LIMIT_STATUS = "project-limit";

const COMMAND = "extension_project_create";

export interface ProjectRoom {
  plan: string;
  used: number;
  limit: number;
  full: boolean;
}

type Row = Record<string, unknown>;

function asRecord(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : null;
}

function asCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/* @invariant A WORKSPACE IS FULL ONLY ON TWO COUNTS THE PLATFORM SENT. The
 * plan report carries limits.projects and used.projects, the same slot count
 * the create reserves against. An unlimited workspace, or a report with
 * either count absent, reads as no answer, and the create goes on to the
 * platform, which decides.
 */
export function readProjectRoom(plan: unknown): ProjectRoom | null {
  const record = asRecord(plan);
  if (!record || record.unlimited === true) return null;

  const used = asCount(asRecord(record.used)?.projects);
  const limit = asCount(asRecord(record.limits)?.projects);
  if (used === null || limit === null) return null;

  return { plan: typeof record.plan === "string" ? record.plan.trim().toLowerCase() : "", used, limit, full: used >= limit };
}

function planWords(plan: string): string {
  return plan ? `the ${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan` : "a plan";
}

function projectsWord(count: number): string {
  return count === 1 ? "1 project" : `${count} projects`;
}

export type ProjectLimitStage = "preflight" | "approval-page" | "create" | "stored-login";

const STAGE_WORDS: Record<ProjectLimitStage, string> = {
  preflight: "No approval was requested and nothing was uploaded.",
  "approval-page": "The approval page refused it, so no approval was given and nothing was uploaded. This device code is spent.",
  create: "The approval was used and this device code is spent.",
  "stored-login": "The platform refused it with the login stored on this machine; no approval was requested.",
};

function platformPlanUrl(value: unknown): string {
  if (typeof value !== "string") return "";

  try {
    const url = new URL(value.trim());

    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
  } catch {
    return "";
  }
}

export function projectLimitCounts(body: unknown): { used: number | null; limit: number | null } {
  const details = asRecord(asRecord(body)?.details);

  return { used: asCount(details?.current), limit: asCount(details?.limit) };
}

/* @invariant A FULL WORKSPACE IS REFUSED WITH BOTH WAYS FORWARD AND THE PLAN
 * PAGE. The project named in the call does not exist, so its console page is
 * never linked: value.trackUrl is the workspace's plan page, the address the
 * platform sent when it sent one. The stage says what was asked of the
 * person before the refusal, so the answer never says nothing was asked of
 * them when something was.
 */
export function projectLimitRefusal(options: {
  project: string;
  api?: string;
  stage: ProjectLimitStage;
  room?: ProjectRoom | null;
  counts?: { used: number | null; limit: number | null };
  planUrl?: unknown;
}): string {
  const workspace = options.project.split("/")[0] ?? "";
  const planUrl = platformPlanUrl(options.planUrl) || billingUrl(workspace, options.api);
  const used = options.room?.used ?? options.counts?.used ?? null;
  const limit = options.room?.limit ?? options.counts?.limit ?? null;
  const plan = options.room?.plan ?? "";
  const counted = used !== null && limit !== null;
  const full = counted
    ? `Workspace ${workspace} is on ${planWords(plan)} that includes ${projectsWord(limit)}, and it already has ${used}`
    : `Workspace ${workspace} is at its plan's project limit`;
  const planStep = plan === "pro" ? `read what the plan covers at ${planUrl}` : `upgrade the workspace at ${planUrl}`;
  const name = options.project.split("/")[1] ?? "";
  const elsewhere = `extension_project_create (project: '<another-workspace>/${name}', newWorkspace: true)`;

  return envelope({
    ok: false,
    command: COMMAND,
    status: PROJECT_LIMIT_STATUS,
    error: {
      code: "E_PLATFORM",
      name: "ProjectLimit",
      platformCode: PROJECT_LIMIT_CODE,
      message: `${full}, so ${options.project} was not created. ${STAGE_WORDS[options.stage]}`,
      retry: "no",
    },
    value: {
      project: options.project,
      workspace,
      ...(plan ? { plan } : {}),
      ...(counted ? { projects: { used, limit } } : {}),
      planUrl,
      trackUrl: planUrl,
      nextSteps: [planUrl, elsewhere],
    },
    hint: `Two ways forward: ${planStep}, or create ${name} in a new workspace with ${elsewhere} and the same source, which asks one approval for both. The projects ${workspace} already holds keep working.`,
  });
}
