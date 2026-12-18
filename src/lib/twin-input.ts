// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { APPROVALS_REQUEST_TOOL } from "./approvals-request";
import { TOOL_TWINS } from "./tool-twins";
import { VIEW_UNLISTED_ACTIONS, isAudienceView } from "./audience-bodies";
import { inputValidationError, type InputIssue, projectFolderIssues, validateToolInput } from "./validate-input";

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

  if (!twin && name !== APPROVALS_REQUEST_TOOL && !isAudienceView(name)) return null;

  const routed = twin ? "action" : "act";
  const unlisted = isAudienceView(name) ? (VIEW_UNLISTED_ACTIONS[name] ?? []) : [];
  const viewSays = unlisted.includes(String(args.action)) ? anyNameOf(schema, "action") : schema;
  const issues = validateToolInput(!isAudienceView(name) && typeof args[routed] === "string" ? anyNameOf(schema, routed) : viewSays, args);
  const all = issues.some((issue) => issue.path === "projectPath") ? issues : [...issues, ...projectFolderIssues(name, schema, args)];

  return all.length ? inputValidationError(name, all, schema, hint?.(all, args)) : null;
}

export function actsAsRefusal(name: string, schema: Schema, args: Args, refuse: (args: Args) => string | null, hint?: IssueHint): string | null {
  if (TWIN_OF.has(name) && typeof args.action === "string") return refuse(args) ?? ownInputRefusal(name, schema, args, hint);

  return ownInputRefusal(name, schema, args, hint) ?? refuse(args);
}

const SAID = ["message", "hint"] as const;

export function twinNamed(name: string): <T extends Args>(frame: T) => T {
  const of = TWIN_OF.get(name);

  return (frame) => {
    if (!of || frame.ok !== false) return frame;

    const parent = new RegExp(`\\b${of}\\b`, "g");
    const renamed = (value: unknown): unknown => (typeof value === "string" ? value.replace(parent, name) : value);
    const error = frame.error && typeof frame.error === "object" ? (frame.error as Args) : null;

    return {
      ...frame,
      ...(error ? { error: { ...error, ...Object.fromEntries(SAID.filter((key) => key in error).map((key) => [key, renamed(error[key])])) } } : {}),
      ...("hint" in frame ? { hint: renamed(frame.hint) } : {}),
    };
  };
}
