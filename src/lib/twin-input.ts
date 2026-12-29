// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { APPROVALS_REQUEST_TOOL, type ActFits } from "./approvals-request";
import { TOOL_TWINS, acceptedSchema, answersUnlistedValue, twinArgs } from "./tool-twins";
import { inputValidationError, type InputIssue, normalizeArgAliases, projectFolderIssues, validateToolInput } from "./validate-input";

type Args = Record<string, unknown>;
type Schema = Record<string, unknown>;
type IssueHint = (issues: InputIssue[], args: Args) => string | undefined;

const TWIN_OF = new Map(TOOL_TWINS.map((twin) => [twin.name, twin.of]));

function anyNameOf(schema: Schema, key: string): Schema {
  const properties = schema.properties as Record<string, Record<string, unknown>> | undefined;

  if (!properties?.[key]) return schema;

  const { enum: _enum, ...named } = properties[key];

  return { ...schema, properties: { ...properties, [key]: named } };
}

function ownInputRefusal(name: string, schema: Schema, args: Args, hint?: IssueHint): string | null {
  const twin = TWIN_OF.has(name);

  if (!twin && name !== APPROVALS_REQUEST_TOOL) return null;

  const routed = twin ? "action" : "act";
  const issues = validateToolInput(typeof args[routed] === "string" ? anyNameOf(schema, routed) : schema, args);
  const all = issues.some((issue) => issue.path === "projectPath") ? issues : [...issues, ...projectFolderIssues(name, schema, args)];

  return all.length ? inputValidationError(name, all, schema, hint?.(all, args)) : null;
}

export function actsAsRefusal(name: string, schema: Schema, args: Args, refuse: (args: Args) => string | null, hint?: IssueHint): string | null {
  const own = TOOL_TWINS.find((twin) => twin.name === name)?.refuse?.(args);
  if (own) return own;

  if (TWIN_OF.has(name) && typeof args.action === "string") return refuse(args) ?? ownInputRefusal(name, schema, args, hint);

  return ownInputRefusal(name, schema, args, hint) ?? refuse(args);
}

export function actFitsIn(toolMap: ReadonlyMap<string, { schema: { inputSchema: Schema } }>): ActFits {
  return (act, actArgs) => {
    const twin = toolMap.has(act) ? undefined : TOOL_TWINS.find((candidate) => candidate.name === act);
    const host = twin ? twin.of : act;
    const actTool = toolMap.get(host);
    if (!actTool) return true;

    const callArgs = normalizeArgAliases(actTool.schema.inputSchema, twin ? twinArgs(twin, actArgs) : actArgs);

    return validateToolInput(acceptedSchema(host, actTool.schema.inputSchema), callArgs).every((issue) => answersUnlistedValue(host, issue.path, callArgs));
  };
}

const SAID = ["message", "hint"] as const;

function runsHere(name: string, of: string, value: unknown): Args | null {
  const run = value && typeof value === "object" ? ((value as Args).runWhenApproved as Args | undefined) : undefined;
  const args = run?.arguments && typeof run.arguments === "object" ? (run.arguments as Args) : null;
  const twin = TOOL_TWINS.find((candidate) => candidate.name === name);

  return run?.tool === of && args && twin?.actions.includes(String(args.action ?? twin.actions[0])) ? { ...(value as Args), runWhenApproved: { ...run, tool: name } } : null;
}

export function twinNamed(name: string): <T extends Args>(frame: T) => T {
  const of = TWIN_OF.get(name);

  return (frame) => {
    if (!of || frame.ok !== false) return frame;

    const parent = new RegExp(`\\b${of}\\b`, "g");
    const renamed = (value: unknown): unknown => (typeof value === "string" ? value.replace(parent, name) : value);
    const error = frame.error && typeof frame.error === "object" ? (frame.error as Args) : null;
    const value = runsHere(name, of, frame.value);

    return {
      ...frame,
      ...(error ? { error: { ...error, ...Object.fromEntries(SAID.filter((key) => key in error).map((key) => [key, renamed(error[key])])) } } : {}),
      ...("hint" in frame ? { hint: renamed(frame.hint) } : {}),
      ...(value ? { value } : {}),
    };
  };
}
