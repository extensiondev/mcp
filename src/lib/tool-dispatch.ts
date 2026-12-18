// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { bindApprovalLogin } from "./approval-login";
import { askingOnly, runAskingOnly } from "./ask-only";
import { APPROVALS_REQUEST_TOOL, actCall, requestableAct, requestedArgs, runAsAct, shownArgs, withRunWhenApproved } from "./approvals-request";
import { answerOnceDecided } from "./approval-wait";
import { answeredThroughClient, approvalClients, handedToClient } from "./approval-elicit";
import { bindApprovalProject } from "./approval-record";
import { withAnsweredProject, withApprovalLogin } from "./approval-scope";
import { withCallProgress } from "./call-progress";
import { withCallWaits } from "./call-waits";
import { clientRootsRequest } from "./client-roots";
import { ENVELOPE_OUTPUT_SCHEMA, envelope } from "./envelope";
import { appendWarningsInFence } from "./envelope-warnings";
import { argumentFailure } from "./exec";
import { kernelHook, registeredKernelHooks } from "./kernel-hooks";
import { crashAnswerFields, watchCall } from "./server-crash-log";
import { resolveApiBase } from "./login-flow";
import { stubbedReadWarning } from "./network-stubs";
import { reloadEndedGrantWarning } from "./active-tab-grant";
import { hostedServerOnly, storedSourceClosed } from "./hosted-only";
import {
  HOSTED_FEATURE_GROUP,
  TOOL_POLICY,
  disabledToolEnvelope,
  isToolListed,
  pinProjectArgs,
  runsOnPlatform,
  type ServerOptions,
  type ToolAnnotations,
  toolMeta,
  toolTitle,
} from "./tool-policy";
import { withCallApi } from "./origins";
import { bindCallProject, stampAnsweredFor } from "./project-binding";
import { followProjectMove, followSentence, movedAnswer } from "./project-move";
import { scrubRunAnswer } from "./run-privacy";
import { inSessionOrder, sessionLaneKey } from "./session-order";
import { secretArgumentRefusal, secretArgumentWarning } from "./secret-arguments";
import { withSessionIdle } from "./session-idle";
import { sessionStartingAnswer } from "./session-starting";
import { WAIT_TOOL, describedForListed, frameNotingNoShip, frameWithoutUnlistedTools, schemaForListed } from "./listed-tools";
import { createReloader, handoverState, type ActiveBuild, type BuildImporter, type ListedTool, type RebuiltCall, type ToolFrame } from "./server-reload";
import { markListStale, reloadedWarning, serverStamp, staleEnvelope, type ServerStampReader } from "./server-stamp";
import { markStaleLocal, noLocalCarryReason, predatedChecks, predatesCheckEnvelope, type HeldLocal } from "./stale-local";
import { answeredAs } from "./submit-action-safety";
import { rehearsesSubmit, unopenedDryRun } from "./submit-dry-run";
import { bulkDeleteRefusal } from "./bulk-delete";
import { TOOL_RENAMES, TOOL_TWINS, acceptedSchema, answersUnlistedValue, movedReadSentence, renamedSentence, twinArgs } from "./tool-twins";
import { withComposedRefusals } from "./composed-refusal";
import { annotate, frameText, framedWithImages, refusedFrame, toolResultFrame, wireFrame, withImages, withStructuredContent } from "./tool-frames";
import { attachTrack } from "./track-url";
import { noteClientOfCall } from "./connected-client";
import { actsAsRefusal, twinNamed } from "./twin-input";
import { audienceToolFor, frameWithAudienceNames } from "./audience-tools";
import { inputValidationError, type InputIssue, normalizeArgAliases, projectFolderIssues, validateToolInput } from "./validate-input";

import type { MintedApproval } from "./approval-state";
import type { CallToolResult, InputRequiredResult, Server, Tool } from "@modelcontextprotocol/server";

export type { ToolFrame } from "./server-reload";
export { annotate, toolResultFrame } from "./tool-frames";

export interface ToolModule {
  schema: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
  };
  handler: (args: any) => Promise<string>;
  invalidArgumentsHint?: (issues: InputIssue[], args: Record<string, unknown>) => string | undefined;
  approvalRecord?: (args: Record<string, unknown>) => Promise<MintedApproval | null>;
  title?: string;
  annotations?: ToolAnnotations;
}

export interface ToolHandlerOptions {
  tools: ToolModule[];
  options: ServerOptions;
  refuse?: (name: string, args: Record<string, unknown>) => string | null;
  run?: (call: () => Promise<string>, name: string, args: Record<string, unknown>) => Promise<string>;
  openApprovals?: boolean;
  stamp?: ServerStampReader;
  importBuild?: BuildImporter;
  onToolsChanged?: () => void;
}

async function guidedConnect(answer: string, args: Record<string, unknown>): Promise<string> {
  if (!registeredKernelHooks().includes("guideStoreConnect")) return answer;

  return (await kernelHook("guideStoreConnect")?.(answer, args)) ?? answer;
}

/* @invariant A PLATFORM ANSWER THAT NAMES WHERE THE PROJECT WENT IS FOLLOWED
 * ONCE, IN THE SAME CALL. The refusal already moved the login; this server's
 * created record and pin follow it, the call is made again naming the
 * current slug, and the answer says once that the server follows the new
 * name. The second answer is taken as it is: a move it names in turn is not
 * followed, so two renames in one call cannot chase each other.
 */
async function followedOnce(
  answer: string,
  args: Record<string, unknown>,
  handler: (args: Record<string, unknown>) => Promise<string>,
): Promise<string> {
  const move = movedAnswer(answer);
  if (!move) return answer;

  followProjectMove({ apiBase: resolveApiBase(typeof args.api === "string" ? args.api : undefined), move });

  return annotate(await handler({ ...args, project: move.to }), { warning: followSentence(move) });
}

export function listedTools(tools: ToolModule[], options: ServerOptions): ListedTool[] {
  return tools
    .filter((t) => isToolListed(t.schema.name, options))
    .map((t) => ({
      name: t.schema.name,
      description: describedForListed(t.schema.description, options),
      inputSchema: schemaForListed(t.schema.inputSchema, options),
      ...(t.schema.outputSchema ? { outputSchema: t.schema.outputSchema } : {}),
      ...(t.title ? { title: t.title } : {}),
      ...(t.annotations ? { annotations: t.annotations } : {}),
    }));
}

/* @invariant EVERY LISTED TOOL CARRIES ITS TITLE, ITS FOUR HINTS AS
 * BOOLEANS AND THE ENVELOPE AS ITS outputSchema. The title is the tool's own
 * `title` field (MCP 2025-06-18), the one the connector directories read,
 * and since ledger 1107 `annotations.title` repeats it for the clients that
 * read only that field (ledger 757 had dropped the copy to save about 1,200
 * characters; the directory graders count it). Every answer carries the
 * same envelope as structuredContent (tool-frames.ts). And
 * readOnlyHint, destructiveHint, idempotentHint and openWorldHint are
 * always explicit true or false, never left out for a reviewer to infer. A
 * projection that lists a tool with fewer actions than the module serves
 * (the hosted extension_auth with status alone, the hosted
 * extension_workspace with its reads alone) names its own title and hints,
 * because the shared policy row describes the whole module.
 */
export function listedToolEntry(tool: ListedTool): {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: ToolAnnotations & { title: string };
  _meta?: Record<string, true>;
} {
  const title = tool.title ?? toolTitle(tool.name);
  const hints = tool.annotations ?? TOOL_POLICY[tool.name]?.annotations ?? {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  };

  return { name: tool.name, title, description: tool.description, inputSchema: tool.inputSchema, outputSchema: tool.outputSchema ?? ENVELOPE_OUTPUT_SCHEMA, annotations: { title, ...hints }, ...toolMeta(tool.name) };
}

function movedSentence(call: RebuiltCall, served: (name: string) => boolean, schema: Record<string, unknown> | undefined): string | null {
  const renamed = TOOL_RENAMES[call.name];

  if (renamed) return served(renamed) ? renamedSentence(call.name) : null;

  const moved = schema ? movedReadSentence(call.name, (call.arguments ?? {}) as Record<string, unknown>, schema) : null;

  if (moved && served(moved.to)) return moved.sentence;

  const aliasOf = TOOL_POLICY[call.name]?.aliasOf?.filter(served);

  return aliasOf?.length ? `${call.name} is now ${aliasOf.join(" and ")}; it still answers under the old name.` : null;
}

function aliasNoted(frame: ToolFrame, call: RebuiltCall, served: (name: string) => boolean, schema: Record<string, unknown> | undefined): ToolFrame {
  const sentence = call.internal ? null : movedSentence(call, served, schema);

  if (!sentence) return frame;

  let noted = false;
  const content = frame.content.map((part) => {
    const text = appendWarningsInFence(part.text, [sentence]);
    noted = noted || text !== part.text;

    return { ...part, text };
  });

  return { ...frame, content: noted ? content : [...content, { type: "text", text: sentence }] };
}

export function createToolDispatcher(setup: ToolHandlerOptions): (call: RebuiltCall) => Promise<ToolFrame> {
  return createToolSurface(setup).dispatch;
}

export function createToolSurface(setup: ToolHandlerOptions): {
  dispatch: (call: RebuiltCall) => Promise<ToolFrame>;
  list: () => Promise<ListedTool[]>;
} {
  const { tools, options } = setup;
  const toolMap = new Map(tools.map((tool) => [tool.schema.name, tool]));
  const run = setup.run ?? ((call: () => Promise<string>) => call());
  const stamp = setup.stamp ?? serverStamp;
  const reloader = createReloader({
    entry: stamp.entry,
    importBuild: setup.importBuild ?? null,
    handover: () => handoverState(options),
  });
  const loadedAt = stamp.stamp().builtAt;
  let listedAt: string | null = loadedAt;
  let announced: string | null = null;

  const refused = (text: string): ToolFrame => refusedFrame(stamp.brand(text));

  const pageShown = (text: string): string => (!setup.openApprovals || handedToClient(text) ? text : kernelHook("openApprovalOnce")(text, options));

  const list = async (): Promise<ListedTool[]> => {
    const loaded = listedTools(tools, options);
    const rebuilt = stamp.rebuiltSince();
    listedAt = loadedAt;
    if (!rebuilt) return loaded;

    const active = await reloader.activate(rebuilt);
    const fresh = "reloadError" in active ? null : await reloader.list(rebuilt);
    if (!fresh || "reloadError" in active) return loaded;

    listedAt = rebuilt;
    const byName = new Map(fresh.map((tool) => [tool.name, tool]));
    const follows = (name: string): boolean => active.local || runsOnPlatform(name);
    const known = new Set(loaded.map((tool) => tool.name));
    const added = active.local ? fresh.filter((tool) => !known.has(tool.name)) : [];

    return [
      ...loaded.map((tool) => {
        const next = follows(tool.name) ? byName.get(tool.name) : undefined;

        return next ? { ...tool, description: next.description, inputSchema: next.inputSchema } : tool;
      }),
      ...added,
    ];
  };

  /* @invariant A SERVER THAT KNOWS IT IS STALE RELOADS ITS CODE INSTEAD OF
   * REFUSING. The operation rebuilds this server from source several times
   * a night, and until ledger 248 every rebuild stopped the walk until the
   * owner ran /mcp by hand: five times in one evening. Now, when the entry
   * file on disk is newer than the one this process loaded, a call imports
   * the rebuilt dist/module.js under a stamped specifier (the bundle is one
   * file, so nothing beside it comes back from the loader's cache) and is
   * answered by that build's own dispatcher, while this process keeps the
   * transport, the stdio pair and the tool list the client was given. What
   * crosses over: the server options (features, noShip, the project pin),
   * the kept default login per store and server, and, since ledger 300, the
   * local state by reference (the session registry, the remembered
   * extension targets, the one-recovery-per-session set), handed from the
   * active generation to the next, so a session a previous generation
   * spawned is found, stopped and guarded by the build answering now. What
   * the new code reads from disk as it is: the credential store,
   * approvals.json, the created-project records and the session markers.
   * What stays here: the opened-approvals set, so an approval page opens
   * once across generations. What is rebuilt: the project id cache,
   * refilled from the platform's whoami. A tool the rebuild reshaped is
   * listed from the build that validates its calls (ledger 285), a tool the
   * rebuild added is listed and dispatched from it; while the client holds a
   * list an older build served, every reloaded answer carries
   * value.server.listStale with the build it was listed at, the hint to
   * list again rides only the first of them per build (ledger 1786: a
   * client that never lists again read it on 25 answers in a row), and the
   * client is told the list changed once per build (ledger 289). The first answer after each reload says so in warnings,
   * once. E_SERVER_STALE remains only when the reload fails (no loader, an
   * import error, a build without the reload contract, a refused handover),
   * with value.reloadError saying why and the /mcp sentence as the last
   * resort; a local tool then stays on the loaded code, as it does when the
   * build on disk cannot adopt this process's sessions, and every one of its
   * answers says so (stale-local.ts).
   */
  const answeredByRebuilt = async (call: RebuiltCall, rebuilt: string, untrusted: boolean): Promise<ToolFrame | { reloadError: string }> => {
    const outcome = await reloader.dispatch(call, rebuilt);
    if ("reloadError" in outcome) return outcome;

    const stale = listedAt !== rebuilt;
    const text = frameText(outcome.frame);
    const said = annotate(
      pageShown(text),
      outcome.reloaded ? { warning: reloadedWarning(outcome.reloaded) } : {},
    );
    const told = stale ? markListStale(said, listedAt, rebuilt, announced !== rebuilt) : said;

    if (stale && announced !== rebuilt) {
      announced = rebuilt;
      setup.onToolsChanged?.();
    }

    return told === text ? outcome.frame : withImages(toolResultFrame(told, untrusted), outcome.frame);
  };

  const heldLocal = (rebuilt: string, active: ActiveBuild | { reloadError: string }, failure: string | null): HeldLocal =>
    "reloadError" in active
      ? { rebuilt, reason: active.reloadError, version: null, assertChecks: null }
      : { rebuilt, reason: failure ?? noLocalCarryReason(rebuilt), version: active.version, assertChecks: active.assertChecks };

  const served = (name: string): boolean => toolMap.has(name) && isToolListed(name, options);

  const listedWords = (frame: ToolFrame, command: string): ToolFrame => frameNotingNoShip(frameWithoutUnlistedTools(frameWithAudienceNames(frame, command, runsOnPlatform(command)), command, options), command, options);

  const dispatchOnce = (call: RebuiltCall): Promise<ToolFrame> => framedWithImages(async () => withStructuredContent(listedWords(aliasNoted(await withComposedRefusals(() => dispatched(call)), call, served, toolMap.get(call.name)?.schema.inputSchema), call.name), call.name));

  const unknownTool = (name: string, args: Record<string, unknown> = {}): ToolFrame => {
    const successor = audienceToolFor(name, typeof args.action === "string" ? args.action : "");

    const availableTools = tools.map((t) => t.schema.name).filter((toolName) => isToolListed(toolName, options));

    return refused(
      envelope({
        ok: false,
        command: name,
        status: "unknown-tool",
        error: { code: "E_UNKNOWN_TOOL", message: `Unknown tool: ${name}` },
        value: { ...(successor ? { useTool: successor } : {}), availableTools },
        ...(successor ? { hint: `${name} was retired in 13.0.0; ${successor} does this now. Its arguments differ, so read its description before calling it.` } : {}),
      }),
    );
  };

  const dispatch = async (call: RebuiltCall): Promise<ToolFrame> => {
    if (!call.internal && TOOL_POLICY[call.name]?.internal) return unknownTool(call.name, (call.arguments ?? {}) as Record<string, unknown>);

    const args = (call.arguments ?? {}) as Record<string, unknown>;
    const act = askingOnly() || actCall() ? null : requestableAct(call.name, args);
    if (!act) return dispatchOnce(call);

    const properties = (toolMap.get(act)?.schema.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties;

    return runAsAct({ act, args: shownArgs(args, properties), requested: false }, () => dispatchOnce(call));
  };

  const dispatched = async ({ name, arguments: args }: RebuiltCall): Promise<ToolFrame> => {
    const tool = toolMap.get(name);
    const rebuilt = stamp.rebuiltSince();

    if (!tool) {
      if (rebuilt) {
        const active = await reloader.activate(rebuilt);
        const answered = !("reloadError" in active) && active.local ? await answeredByRebuilt({ name, arguments: args }, rebuilt, false) : null;

        if (answered && !("reloadError" in answered)) return answered;
      }

      if (TOOL_POLICY[name]?.group === HOSTED_FEATURE_GROUP && !options.features.includes(HOSTED_FEATURE_GROUP)) return refused(setup.refuse ? storedSourceClosed(name) : hostedServerOnly(name));

      return unknownTool(name, (args ?? {}) as Record<string, unknown>);
    }

    const aliasedArgs = normalizeArgAliases(
      tool.schema.inputSchema,
      (args ?? {}) as Record<string, unknown>,
    );
    const disabled =
      disabledToolEnvelope(name, aliasedArgs, askingOnly() ? { ...options, noShip: false } : options) ?? setup.refuse?.(name, aliasedArgs) ?? null;

    if (disabled) return refused(disabled);

    const secret = secretArgumentRefusal(name, aliasedArgs) ?? bulkDeleteRefusal(name, aliasedArgs);

    if (secret) return refused(secret);

    const namedSecret = secretArgumentWarning(name, aliasedArgs);

    const actsAs = TOOL_POLICY[name]?.actsAs;

    if (actsAs) {
      const refusal = actsAsRefusal(name, tool.schema.inputSchema, aliasedArgs, actsAs.refuse, tool.invalidArgumentsHint ?? toolMap.get(actsAs.tool)?.invalidArgumentsHint);

      if (refusal) return refused(refusal);

      const actTool = actsAs.route ? actsAs.route(aliasedArgs) : actsAs.tool;
      const innerArgs = actsAs.args ? actsAs.args(aliasedArgs) : aliasedArgs;
      const hostOf = TOOL_TWINS.find((twin) => twin.name === actTool && !toolMap.has(actTool));
      const inner = hostOf ? { name: hostOf.of, arguments: twinArgs(hostOf, innerArgs), internal: true } : { name: actTool, arguments: innerArgs, internal: true };
      const requesting = name === APPROVALS_REQUEST_TOOL;
      const actInner = () => (actsAs.askingOnly ? runAskingOnly(() => dispatch(inner)) : dispatch(inner));
      const acted = requesting ? await runAsAct({ act: actTool, args: innerArgs, requested: true }, actInner) : await actInner();
      const shown = (text: string): string => (requesting ? withRunWhenApproved(answeredAs(text, name, actTool), actTool, requestedArgs(aliasedArgs)) : answeredAs(text, name, actTool, twinNamed(name)));

      return { isError: acted.isError, content: acted.content.map((part) => ({ ...part, text: shown(part.text) })), ...(acted.images?.length ? { images: acted.images } : {}) };
    }

    const untrusted = TOOL_POLICY[name]?.untrusted === true;
    const platform = runsOnPlatform(name);
    const refusedAct = (text: string, callArgs: Record<string, unknown>): ToolFrame => refused(platform ? attachTrack(name, callArgs, text) : text);
    const pinned = pinProjectArgs(name, aliasedArgs, tool.schema.inputSchema, options);

    if ("refused" in pinned) return refusedAct(pinned.refused, aliasedArgs);

    let held: HeldLocal | null = null;

    if (rebuilt) {
      const active = await reloader.activate(rebuilt);
      let failure: string | null = "reloadError" in active ? active.reloadError : null;

      if (!("reloadError" in active) && (platform || active.local)) {
        const answered = await answeredByRebuilt({ name, arguments: pinned.args }, rebuilt, untrusted);
        if (!("reloadError" in answered)) return answered;

        failure = answered.reloadError;
      }

      if (platform) {
        return toolResultFrame(
          attachTrack(name, pinned.args, staleEnvelope(name, rebuilt, stamp.stamp(), pinned.args, failure ?? undefined)),
          untrusted,
        );
      }

      held = heldLocal(rebuilt, active, failure);
    }

    const minted = platform ? ((await tool.approvalRecord?.(pinned.args)) ?? null) : null;
    const bound = bindApprovalProject(name, pinned.args, minted);

    if ("refused" in bound) return refusedAct(bound.refused, pinned.args);

    const normalizedArgs = bound.args;
    const argumentIssues = validateToolInput(acceptedSchema(name, tool.schema.inputSchema), normalizedArgs).filter((issue) => !answersUnlistedValue(name, issue.path, normalizedArgs));
    const issues = argumentIssues.some((issue) => issue.path === "projectPath")
      ? argumentIssues
      : [...argumentIssues, ...projectFolderIssues(name, tool.schema.inputSchema, normalizedArgs)];

    /* @invariant A CALL REFUSED FOR ITS ARGUMENTS POINTS ONLY AT THE PROJECT
     * THE SAME CALL WOULD HAVE ANSWERED FOR. Validation runs before the
     * project is bound, so the refusal is bound the way a valid call is
     * (project-binding.ts): a project it settles is the page it links, and a
     * call whose binding settles none or would be refused links none, never
     * the stored login's default. On 2026-11-06 an extension_release_read
     * refused for projectPath on a machine holding several logins handed out
     * soccer-analysis, the newest login, to a caller asking about pii-shield
     * (ledger 443), and a call refused for an argument the tool does not take
     * still did (ledger 448).
     */
    if (issues.length) {
      const refusal = inputValidationError(name, issues, tool.schema.inputSchema, tool.invalidArgumentsHint?.(issues, normalizedArgs));
      const scoped = platform ? bindCallProject(name, normalizedArgs, tool.schema.inputSchema, options) : null;

      if (!scoped || "refused" in scoped || !scoped.answeredFor) return refused(refusal);

      return refusedAct(refusal, { ...scoped.args, project: scoped.answeredFor });
    }

    const predated = held ? predatedChecks(name, normalizedArgs, held) : [];

    if (held && predated.length) return refusedFrame(predatesCheckEnvelope(name, predated, stamp.stamp(), held));

    const login = bindApprovalLogin(name, normalizedArgs, minted);

    if ("refused" in login) return refusedAct(login.refused, normalizedArgs);

    try {
      const result = await watchCall(name, () => withCallApi(normalizedArgs.api, () =>
        withApprovalLogin(login.login, () =>
        run(
          async () => {
            if (!platform) {
              const starting = TOOL_POLICY[name]?.liveSession ? await sessionStartingAnswer(name, normalizedArgs, isToolListed(WAIT_TOOL, options)) : null;

              const answered = annotate(
                starting ?? await withCallWaits(() =>
                  inSessionOrder(sessionLaneKey(normalizedArgs), name, () =>
                    withSessionIdle(normalizedArgs, async () => (TOOL_POLICY[name]?.liveSession ? await sessionStartingAnswer(name, { ...normalizedArgs, timeout: 0 }, isToolListed(WAIT_TOOL, options)) : null) ?? tool.handler(normalizedArgs)),
                  ),
                ),
                { note: bound.note, warning: stubbedReadWarning(name, normalizedArgs) },
              );

              return annotate(answered, { warning: reloadEndedGrantWarning(name, normalizedArgs) });
            }

            const scoped = bindCallProject(name, normalizedArgs, tool.schema.inputSchema, options);

            if ("refused" in scoped) return stamp.apply(attachTrack(name, normalizedArgs, rehearsesSubmit(name, normalizedArgs) ? unopenedDryRun(scoped.refused) : await guidedConnect(scoped.refused, normalizedArgs)));

            const callArgs = scoped.args;
            const answered = await withAnsweredProject(scoped.answeredFor, () => answerOnceDecided(callArgs, tool.handler));
            const followed = await withAnsweredProject(scoped.answeredFor, () => followedOnce(answered, callArgs, tool.handler));
            const answer = annotate(annotate(followed, { note: bound.note }), { note: scoped.note });
            const shaped = stamp.apply(
              scrubRunAnswer(attachTrack(name, callArgs, kernelHook("shapeStoreAnswer")(name, callArgs, stampAnsweredFor(answer, scoped.answeredFor)))),
            );

            return pageShown(shaped);
          },
          name,
          normalizedArgs,
        ),
        ),
      ));

      const warned = namedSecret ? appendWarningsInFence(result, [namedSecret]) : result;

      return toolResultFrame(held ? markStaleLocal(warned, stamp.stamp(), held) : stamp.brand(warned), untrusted);
    } catch (err) {
      const refusedBySystem = argumentFailure(err);

      if (refusedBySystem) {
        return refused(
          inputValidationError(
            name,
            [{ path: "arguments", message: `the operating system refused them before the tool could run (${refusedBySystem})` }],
            tool.schema.inputSchema,
            "A path or value in this call is longer than this system takes, or holds a character it cannot pass to a process. Shorten or correct it; the same call fails the same way.",
          ),
        );
      }

      return toolResultFrame(
        stamp.brand(
          envelope({
            ok: false,
            command: name,
            status: "internal-error",
            error: {
              code: "E_INTERNAL",
              name: err instanceof Error ? err.name : "Error",
              message: err instanceof Error ? err.message : String(err),
            },
            ...(crashAnswerFields(err) ?? {}),
          }),
        ),
        untrusted,
      );
    }
  };

  return { dispatch, list };
}

export function installToolHandlers(server: Server, setup: ToolHandlerOptions): void {
  const surface = createToolSurface({
    ...setup,
    onToolsChanged: () => {
      setup.onToolsChanged?.();
      server.sendToolListChanged().catch(() => undefined);
    },
  });
  const dispatch = surface.dispatch;
  const clientOf = approvalClients(setup.tools, setup.openApprovals === true);

  server.setRequestHandler("tools/list", async () => ({
    tools: (await surface.list()).map(listedToolEntry) as Tool[],
  }));

  server.setRequestHandler(
    "tools/call",
    async (request, ctx) =>
      clientRootsRequest(server, noteClientOfCall(server, ctx.mcpReq)) ??
      withCallProgress(request.params._meta?.progressToken, (notice) => ctx.mcpReq.notify(notice), () =>
        answeredThroughClient({ client: clientOf(request.params.name, server, ctx), call: request.params, dispatch, signal: ctx.mcpReq.signal }).then(wireFrame) as Promise<CallToolResult | InputRequiredResult>,
      ),
  );
}
