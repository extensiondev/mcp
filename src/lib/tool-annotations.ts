// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

const reads = (openWorld = false): ToolAnnotations => ({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: openWorld,
});

const acts = (
  over: Partial<Omit<ToolAnnotations, "readOnlyHint">> = {},
): ToolAnnotations => ({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
  ...over,
});

/* @invariant A TOOL THAT DRIVES A BROWSER WHICH LOADS OR FETCHES PAGES IS
 * OPEN-WORLD (ledgers 1951, 1952). The pages a session loads belong to
 * whoever serves them, so a reload, a screenshot or a storage write acts on
 * a world this server does not control. extension_stop, extension_wait and
 * extension_installed_read load nothing, so they stay closed.
 */
export const TOOL_ANNOTATIONS = {
  extension_create: acts({ openWorldHint: true }),
  extension_templates_read: reads(true),
  extension_docs_search: reads(true),
  extension_feature_plan: reads(),
  extension_build: acts({ idempotentHint: true }),
  extension_dev: acts({ openWorldHint: true }),
  extension_start: acts({ openWorldHint: true }),
  extension_wait: reads(),
  extension_stop: acts({ idempotentHint: true, destructiveHint: true }),
  extension_manifest_validate: reads(),
  extension_theme_verify: reads(true),
  extension_analyze: reads(),
  extension_assert: acts({ idempotentHint: true, openWorldHint: true }),
  extension_inspect: acts({ idempotentHint: true, openWorldHint: true }),
  extension_dom_snapshot: reads(true),
  extension_element: acts({ destructiveHint: true, openWorldHint: true }),
  extension_screenshot: acts({ idempotentHint: true, openWorldHint: true }),
  extension_try: acts({ openWorldHint: true }),
  extension_installed_read: reads(),
  extension_logs_read: reads(true),
  extension_doctor: reads(),
  extension_eval: acts({ destructiveHint: true, openWorldHint: true }),
  extension_storage: acts({ destructiveHint: true, openWorldHint: true }),
  extension_reload: acts({ idempotentHint: true, openWorldHint: true }),
  extension_network: acts({ destructiveHint: true, openWorldHint: true }),
  extension_open: acts({ openWorldHint: true }),
  extension_browsers: acts({ destructiveHint: true, openWorldHint: true }),
  extension_auth: acts({ openWorldHint: true, destructiveHint: true }),
  extension_workspace_create: acts({ openWorldHint: true }),
  extension_project_create: acts({ openWorldHint: true }),
  extension_preview_web: acts({ openWorldHint: true }),
  extension_shares: acts({ destructiveHint: true, openWorldHint: true }),
  extension_publish: acts({ openWorldHint: true }),
  extension_release_read: reads(),
  extension_approvals: acts({ destructiveHint: true, openWorldHint: true }),
  extension_builds: acts({ idempotentHint: true, openWorldHint: true }),
  extension_builds_act: acts({ destructiveHint: true, openWorldHint: true }),
  extension_workspace: acts({ destructiveHint: true, openWorldHint: true }),
  extension_release_promote: acts({ destructiveHint: true, openWorldHint: true }),
  extension_submit: acts({ destructiveHint: true, openWorldHint: true }),
  extension_release_destinations: acts({ openWorldHint: true }),
  extension_share: acts({ openWorldHint: true }),
  extension_release: acts({ openWorldHint: true }),
  extension_send_to_store: acts({ destructiveHint: true, openWorldHint: true }),
  extension_withdraw: acts({ destructiveHint: true, openWorldHint: true }),
  extension_audience_read: reads(),
  extension_approvals_request: acts({ idempotentHint: true, openWorldHint: true }),
  extension_source_read: reads(),
  extension_source_write: acts({ destructiveHint: true, openWorldHint: true }),
} satisfies Record<string, ToolAnnotations>;

export function repeatChangesNothing(command: string): boolean {
  const annotations = (TOOL_ANNOTATIONS as Record<string, ToolAnnotations | undefined>)[command];

  return annotations ? annotations.readOnlyHint || annotations.idempotentHint : false;
}
