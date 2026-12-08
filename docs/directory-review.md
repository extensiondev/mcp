# Directory review: the hosted server

The hosted server at `https://mcp.extension.dev/mcp` lists nine tools: seven from its own
platform code (`apps/web/mcp.extension.dev/server/mcp-platform.ts` in the extension.dev monorepo;
this package's `src/hosted.ts` and `./hosted` export left with 11.0.0) and the two of its
stateless group, `extension_docs_search` and `extension_templates_read`. This page is the audit of those nine against the Claude connector review
(https://claude.com/docs/connectors/building/review-criteria, read 2026-11-11) and the OpenAI
plugin review (https://developers.openai.com/apps-sdk/app-submission-guidelines, read 2026-11-11).
It is kept current by the hosted server's endpoint spec, which pins the title and the four hints
of every hosted tool.

## What leaves the machine

Since 11.0.0 the local server holds no platform code. A platform tool it lists is answered by
the hosted lane at `https://mcp.extension.dev/mcp/forward`: the local server exchanges the
stored login at www.extension.dev for a credential that lasts ten minutes, and sends the lane
that credential, the tool's arguments and the project ref. The login itself, `projectPath` and
`api` never leave. A store check or a listing sync also sends the facts it read from the project
folder (the text of `STORE.md`, the manifest's name and description in each `_locales` language,
icon and screenshot sizes and digests, the git HEAD), and listing
image bytes go to www.extension.dev only when the lane says the listing write needs them. Steps
that touch the machine run there and never on the lane: sign in, sign out and status, a create
and its device approval, a web preview, a build download, a capture sync, a share create and
every upload. A call with no stored login is refused locally and sends nothing.

## The tools

| Tool | Name length | title | readOnlyHint | destructiveHint | idempotentHint | openWorldHint | Mixes read and write across actions | Answer text naming a plan, price or upgrade |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `extension_auth_read` | 19 | Read the signed-in identity | true | false | true | false | No: hosted serves `status` alone | None |
| `extension_workspace_read` | 24 | Read the workspace | true | false | true | false | No: hosted serves `info`, `projects`, `settings`, all reads | None of its own since this audit; `value.plan` relays the platform's allowance record as the console shows it |
| `extension_project_create` | 24 | Create a project | false | false | false | true | No: one operation | None; a refused create relays the platform's sentence, and a spent monthly allowance answers the limit reached, when it resets and the billing page (`value.limitReached`, `value.resetsAt`, `value.billingUrl`), never a price or an upgrade link |
| `extension_builds_read` | 21 | Read builds | true | false | true | false | No: hosted serves `list`, `get`, `logs`, all reads | None; a spent allowance answers its reset and the billing page |
| `extension_builds_act` | 20 | Rebuild and configure builds | false | true | false | true | No: `rebuild`, `recheck`, `configure`, `create-channel`, `configure-channel` all write; a channel is deleted in the console, so no delete is listed | None; a spent allowance answers its reset and the billing page |
| `extension_release_read` | 24 | Read the release status | true | false | true | false | No: one read with `include` | None |
| `extension_release_promote` | 25 | Promote a release | false | true | false | true | No: `promote`, `cut`, `rollback` all write | None; a spent monthly allowance answers the limit reached, when it resets and the billing page (`value.limitReached`, `value.resetsAt`, `value.billingUrl`), never a price or an upgrade link |
| `extension_docs_search` | 21 | Search the docs | true | false | true | true | No: one read of the published docs | None |
| `extension_templates_read` | 24 | List the templates | true | false | true | true | No: `list` and `source` both read the public catalog | None |

Every hosted answer names only steps the hosted server serves: an `approval-required` answer
says to open the approval page in the browser and call the same tool again with `approvalId`,
the projects hint names the sign-in from the MCP client, and the settings hint names the
console's project settings page (`hostedAnswer` in the hosted server's `mcp-platform.ts`, pinned by a scan of every
hint, warning, error message, next step and spoken line in the hosted server's endpoint spec).

Every tool lists its title as the tool's `title` (MCP 2025-06-18), and `annotations.title`
repeats it beside the four hints, so a client that reads only `annotations.title` shows the same
words. Every hint is an explicit boolean (`listedToolEntry` in `src/lib/tool-dispatch.ts`). A hosted projection with fewer actions than its module names its own
title and hints in the hosted server's `mcp-platform.ts`; the rest come from the table in `src/lib/tool-annotations.ts` through `src/lib/tool-policy.ts`. The `download`
action and its `to` input are not served hosted: they save a package to the caller's disk, which
a hosted server does not have.

The table holds the tools production lists: the seven every deployment lists and the stateless
group, whose switch production has on. The other three switches in the hosted server's
`config.ts` each add a group to `tools/list`, and no tool of those groups was replayed for this
page, so none has a row above:

- `MCP_HOSTED_RELEASE_TOOLS`: `extension_approvals_request`, `extension_approvals_read`,
  `extension_approvals_revoke`, `extension_workspace_configure`, `extension_shares_read`,
  `extension_shares_manage`, `extension_submission_read`, `extension_submit`,
  `extension_publish` and `extension_workspace_create`.
- `MCP_HOSTED_PROJECT_TOOLS`: `extension_build`, `extension_preview_web`,
  `extension_theme_verify`, `extension_source_read` and `extension_source_write`.
- `MCP_HOSTED_BROWSER_TOOLS`: `extension_dev`, `extension_start`, `extension_stop`,
  `extension_reload`, `extension_open`, `extension_installed_read`, `extension_screenshot`,
  `extension_eval`, `extension_dom_snapshot`, `extension_element_read`, `extension_element_act`,
  `extension_network_read`, `extension_network_stub`, `extension_storage_read`,
  `extension_storage_write`, `extension_logs_read`, `extension_inspect`, `extension_assert` and
  `extension_wait`.

## Transport and sign-in, read by hand on 2026-11-11

- Transport: Streamable HTTP, stateless, JSON answers (`StreamableHTTPServerTransport` with
  `enableJsonResponse: true` in the monorepo's `apps/web/mcp.extension.dev/server/http.ts`). A
  GET on the endpoint answers 405 once signed in; no SSE stream is offered.
- `POST /mcp` with no token answers 401 with
  `WWW-Authenticate: Bearer error="invalid_token", error_description="No authorization provided", resource_metadata="https://mcp.extension.dev/.well-known/oauth-protected-resource/mcp"`.
  An unauthenticated `initialize` is refused, so `tools/list` is read from the code and its
  tests, not from the live server.
- `/.well-known/oauth-protected-resource/mcp` answers `resource: "https://mcp.extension.dev/mcp"`
  and `authorization_servers: ["https://www.extension.dev"]`; the root document answers
  `resource: "https://mcp.extension.dev"`.
- `https://www.extension.dev/.well-known/oauth-authorization-server` answers a
  `registration_endpoint` (dynamic client registration, RFC 7591),
  `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`,
  `grant_types_supported: ["authorization_code", "refresh_token"]` and
  `scopes_supported: ["projects", "offline_access"]`. It also advertises
  `client_id_metadata_document_supported: true` (the route at
  `apps/web/www.extension.dev/src/app/.well-known/oauth-authorization-server/route.ts` in the
  monorepo, read again against production on 2026-11-30), so a client that publishes a client
  ID metadata document connects without registering, and one that does not registers through
  DCR.
- `https://mcp.extension.dev/.well-known/openai-apps-challenge` answers 404: the OpenAI domain
  proof is not served yet.

## Signed out, replayed against production on 2026-11-15

Read by hand with no login anywhere, after the www promote of 2026-11-15 (www health names
commit `f6d35251c`). The local half ran this package at 11.0.0 with an empty home folder, so no
stored login existed and nothing was sent to the lane.

- Every line of the section above reads the same today. `POST /mcp` with no token answers 401
  for `initialize` and for `tools/list` alike, with the same `WWW-Authenticate` header and the
  body `{"error":"invalid_token","error_description":"Sign in to extension.dev from your MCP
  client to use this server."}`. A `GET /mcp` with no token answers that same 401, so the 405 is
  seen only once signed in.
- The protected resource document also answers `bearer_methods_supported: ["header"]`,
  `resource_name: "extension.dev MCP"` and
  `resource_documentation: "https://docs.extension.dev/tools/mcp"`; the authorization server
  document also answers a `revocation_endpoint` and
  `authorization_response_iss_parameter_supported: true`.
- The forward lane's preflight (`POST https://mcp.extension.dev/mcp/forward` with
  `x-extensiondev-preflight: 1` and no credential) answers 200 with `ok: true`,
  `status: "lane-ready"`, `value.closed: []`, `value.www: "read"`, `value.rateStore: "memory"`
  and every switch `true`: `MCP_FORWARD_LANE`, `MCP_KILL_SWITCH`, `MCP_WWW_API_BASE`,
  `WWW_FORWARD_LANE`, `WWW_PG_HOSTED_STATE`, `KV_REST_API_URL`, `WWW_STORE_VAULT_KEY`.
- The same lane with no credential and no preflight header answers 200 with `ok: false`,
  `status: "auth-refused"`, `error.code: "E_AUTH_DENIED"` and the message "extension.dev refused
  this login: it was revoked, it expired, or it belongs to another environment. Call
  extension_auth_login with action login to sign in again."
- The local server lists its 20 local tools and 20 platform tools as installed (40 with no
  flag); the extras group adds 11 extras tools. Started with `--features=local`, each tool of the eight cases answers `status: "tool-disabled"`,
  `error.code: "E_TOOL_DISABLED"` and the hint "Add platform to --features (or
  EXTENSION_DEV_FEATURES) in this server's MCP config, or ask the user to."
- With the group on and no login, `extension_auth_read` (`action: "status"`) answers `ok: true`,
  `status: "logged-out"` and the hint "No stored credentials. Run extension_auth_login (action: login)
  to authenticate. Track it at https://console.extension.dev." The first tool of every other
  case replayed (`extension_workspace_read` `projects`; `extension_builds_read` `list`, `get` and `logs`;
  `extension_release_read`; `extension_release_promote`; `extension_builds_act` `rebuild`)
  answers `ok: false`, `status: "auth-required"`, `error.code: "E_AUTH_REQUIRED"`,
  `error.name: "PlatformAuthError"`, `value.hosted: true` and the message "No token. Run
  extension_auth_login (action: login), or set EXTENSION_DEV_TOKEN (create one in the extension.dev
  dashboard). An extension with no extension.dev project yet starts with
  extension_project_create, which makes one from its GitHub repository, then extension_auth_login."
  (`NO_TOKEN_MESSAGE` in `src/lib/credentials.ts`).
- `extension_builds_read` with `action: "rebuild"` answers `status: "action-not-here"`,
  `error.code: "E_INPUT_VALIDATION"`, `value.useTool: "extension_builds_act"` and the hint "rebuild
  moved to extension_builds_act in 11.0.0: call extension_builds_act {action: \"rebuild\"} with the
  same arguments. extension_builds_read only reads builds, and nothing ran."
- Not replayed: `extension_project_create` of Negative 3. Signed out it asks the platform for a
  device code, which is a write, so it waits for the reviewer account with the rest.

## Open items

1. Closed in 11.0.0 (ledger 525, ruled 2026-11-14): `extension_builds` was split. The read tool
   keeps `list`, `get` and `logs` hosted (and `download` on the local server, where it is listed
   as not read-only because it writes a package to disk); `extension_builds_act` takes `rebuild`,
   `recheck`, `configure` and the channel actions and is annotated as a destructive act. An act
   name sent to the read tool is refused with a hint naming the act tool.
2. Closed (ledgers 748 and 831): a plan that does not include a macOS runner or notarization
   (`MACOS_RUNNER_NOT_INCLUDED`, `MACOS_NOTARIZATION_NOT_INCLUDED`) is answered in the same
   neutral shape as the spent monthly allowance. The platform still ends its own `message` with
   "Upgrade this workspace ..." and the pricing page address, and sends `upgradeUrl`; both are
   the console's, by the owner's ruling of 2026-11-14. Beside them it sends `limitReached`,
   `neutralMessage` and `billingUrl` (`planBoundaryNotice` in www's
   `src/services/usage/runner-class.ts`), and a tool answer relays only those: what the plan
   does not include and the billing page, with no reset because a plan boundary does not clear
   with the month (`allowanceRefusal` in `src/lib/platform-hold.ts`). Any platform sentence or
   address that names a price, an upgrade or the pricing page is dropped, and `upgradeUrl` is
   never relayed. The hosted server's submit spec pins both codes against a pitched platform
   sentence.
3. The OpenAI domain proof (`/.well-known/openai-apps-challenge`) is served only once the
   submission form hands out its token.
4. Reviewer accounts for both directories: the owner signs the reviewer in, and an agent builds
   the state through the tools and approves with that sign-in; see the checklist and the account
   section below.

## Reviewer account checklist

One account, one workspace, one sample project in every state a reviewer would look at. The
owner holds the password and signs the reviewer in; the state is built through the tools as the
reviewer, and no store is connected with anyone else's credentials.

- [x] A workspace owned by a review-only sign-in (a password sign-in with no second factor, no
      magic link and no sign-up step, as the OpenAI review requires; the Claude review asks for
      "a fully populated account"). Built 2026-12-03: `extensiondev-reviewer`, signed in at
      `https://www.extension.dev/device/review`.
- [ ] One project with a connected store (Chrome Web Store is enough) so `extension_release_read`
      answers store status.
- [x] A build that ran and passed, so `extension_builds_read` `list`, `get` and `logs` answer rows and
      lines.
- [x] A release on Preview and one on Stable, so `extension_release_read` answers channels and
      history and `extension_release_promote` has a build to move.
- [ ] A refused submit on record (a store the project is not connected to, or a build with no
      artifact for it), so a negative test case has a refusal to show.
- [ ] A store submission still pending review, so the status page and the history carry a held
      release.
- [ ] Claude review: the account's sign-in, the server URL, confirmation that every tool was run
      in MCP Inspector and as a custom connector, a public documentation page
      (https://docs.extension.dev/tools/mcp), a privacy policy link, a support contact and at
      least three example prompts.
- [ ] OpenAI review: the same account without a second factor, five positive test cases (prompt,
      expected tools, expected behavior), three negative test cases, a demo video the reviewer
      can open, release notes, and the domain proof served at
      `https://mcp.extension.dev/.well-known/openai-apps-challenge`.

## Reviewer account, built 2026-12-03

Built as `extensiondev-reviewer` with this package at 12.1.0 run locally over stdio, with its own
config folder so no other login on the machine was read or written, and approved in the browser
the owner signed the reviewer in on. The hosted replay connected a client to
`https://mcp.extension.dev/mcp` through the OAuth sign-in in that same browser (dynamic client
registration, the Connect an app page, the one project picked); the hosted server answered as
`12.1.0+3073b17`. Times are -03.

| Piece | State on 2026-12-03 |
| --- | --- |
| Workspace | `extensiondev-reviewer`, personal, the reviewer is its owner and only member, Free plan: 1 project, 100 builds a month (2 builds used) |
| Project | `extensiondev-reviewer/review-sample` (`prj_6858c575-ca8f-4c62-b087-6b549b0cced5`), private, made from an uploaded folder (`extension_project_create` with `projectPath`), Chrome only |
| Preview-only build | Build #1 `772ecca` (`buildEnv: "staging"`), passed; Preview serves it since the hosted Positive 5 replay (15:56) |
| Stable build | Build #2 `72761ea` (`buildEnv: "production"`), passed |
| Stable release | `chrome-stable` serves `72761ea`, promoted 15:49 after the reviewer approved `apr_ozgK2YCJrPwmrF7yYbZ3LaI9_DVvfXDJ` as workspace owner |
| Workspace the reviewer is not in | `extension-dev` |

Gaps, each with what it needs:

- A second project whose last build failed. Production still allows one project on the Free
  plan, so `extensiondev-reviewer/review-broken` was refused with `PROJECT_LIMIT_EXCEEDED`. It
  needs the two project Free plan promoted to production, then one more `extension_project_create`
  with a source whose build fails.
- A connected store, a pending submission and a refused submission. They need a Chrome Web Store
  (or other store) account that belongs to the review account; connecting one with the owner's or
  the company's credentials is not done. A submit to the unconnected store stops at the local
  preflight (`E_PREFLIGHT_FAILED`, `store-not-connected`) and leaves no refused submission on record.
- A workspace whose monthly build allowance is spent. It needs 98 more builds on the reviewer's
  workspace (the burst limit is 12 an hour, so about nine hours of builds) or an operator change to
  the allowance, which is the owner's call.

The hosted server listed the nine tools of the table on 2026-12-03, each with the title and
hints the table gives.

## Reviewer test cases

The OpenAI review takes exactly five positive and three negative cases; the Claude review reads
the same account. Every case runs against the reviewer account of the checklist above, with its
sample project called `<workspace>/<project>` below, from a client signed in to
`https://mcp.extension.dev/mcp`. "Expected tools" are the hosted tools in call order. The
expected answers are derived from the answer builders in `src/tools` and `src/lib` at the commit
this page was written; a line marked "to replay after the www promote" quotes words the platform
composes. The promote landed on 2026-11-15 and the signed-out half of every case but Negative 3
was replayed that day (the section above), so each of those lines now waits on the reviewer
account alone: every one reads a project, a build, a channel or an allowance that only a signed-in
account holds. The tests in `src/__tests__/docs-match-the-code.test.ts` pin the eight headings.

### Positive 1: Who am I signed in as

- Prompt: "Which extension.dev account and project is this connection signed in as?"
- Expected tools: `extension_auth_read` (`action: "status"`).
- Expected answer: `ok: true`, `value.workspaceSlug` and `value.projectSlug` naming the reviewer's
  workspace and project, `value.tokenCheck.verdict: "confirmed"` from the platform's whoami read,
  `value.expiresAt` for the connection's token, and a warning that reads "This connection renews
  on its own. Revoke it under the project's Settings, Connected apps:
  https://console.extension.dev/<workspace>/<project>/settings/connected-apps". The answer never
  says "7 days", "re-mint", "Access tokens" or "stored on this machine", and never returns the
  token (`src/tools/whoami.ts`, pinned by the hosted server's endpoint spec).
- Replayed 2026-12-03 on the hosted server: passes. `status: "logged-in"`,
  `value.workspaceSlug: "extensiondev-reviewer"`, `value.projectSlug: "review-sample"`,
  `value.tokenCheck.verdict: "confirmed"`, `value.expiresAt` one hour out, and the one warning
  "This connection renews on its own. Revoke it under the project's Settings, Connected apps:
  https://console.extension.dev/extensiondev-reviewer/review-sample/settings/connected-apps". No
  token, no "7 days", no "re-mint". `value.projectId` reads `null` on the hosted answer.

### Positive 2: Which projects does the workspace hold

- Prompt: "List the projects in my extension.dev workspace and tell me which one failed its last build."
- Expected tools: `extension_workspace_read` (`action: "projects"`).
- Expected answer: `status: "listed"`, `value.projects` with one row per project and its last build,
  and the hint "<workspace> has N projects" followed by "; the last build failed for <project>"
  when one did (`readProjects` in `src/tools/workspace.ts`), closing with "extension_builds_read
  and extension_release_read read the ones this connection's token covers; to cover another
  project, sign in again from your MCP client, which takes you through the console sign-in on
  extension.dev." (`hostedAnswer` in the hosted server's `mcp-platform.ts`). To replay after the www promote: the
  exact row fields.
- Replayed 2026-12-03 on the hosted server: passes for one project, and the hint differs from
  the one above. `status: "listed"`, `value.total: 1`, `value.scope: "picked-projects"`, one row
  with `project`, `projectId`, `displayName`, `description`, `visibility`, `browsers`, `channels`
  (`preview`, `stable`), `lastBuild` (`status`, `browsers`), `updatedAt`, `loggedIn` and
  `consoleUrl`, and the hint "This connection covers 1 project of extensiondev-reviewer, the one
  picked when it was connected; the workspace may hold others. extension_builds_read and
  extension_release_read read each of them." The "last build failed" clause is unreplayed: the
  failed project is a gap.

### Positive 3: Did the latest build pass

- Prompt: "Did the latest build of <workspace>/<project> pass? Show me its log if not."
- Expected tools: `extension_builds_read` (`action: "list"`), then `extension_builds_read`
  (`action: "get", buildId`), then `extension_builds_read` (`action: "logs", buildId`) only when the
  build did not pass.
- Expected answer: the list answers "N recent builds of <workspace>/<project>, newest first; the
  latest is <build words>, <pins>. Pass action:\"get\" or action:\"logs\" with a buildId to read
  one." (`src/tools/builds-list.ts`); the get answers `status: "read"` with `value.build`,
  `value.artifacts`, `value.integrity` and the hint "Build #N (<sha>) is success; every integrity
  check passed. It is held by <channel> for <browsers>. Pass action:\"logs\" with this buildId
  for its log lines." (`src/tools/builds.ts`); the logs answer the run's lines for the browser
  asked. To replay after the www promote: the exact build words and pin sentence of the sample
  build.
- Replayed 2026-12-03 on the hosted server: passes. The list answers "2 recent builds of
  extensiondev-reviewer/review-sample, newest first; the latest is Build #2 (72761ea, success),
  held by stable for chrome and preview for chrome." The get answers "Build #2 (72761ea) is
  success; every integrity check passed. It is held by stable for chrome and preview for chrome."
  with `value.build`, `value.artifacts` and the integrity record. The logs answer 12 Chrome lines
  from "Toolchain: node v22.23.5" to "Browser metadata written".

### Positive 4: Where does the project stand on the stores

- Prompt: "What is the release and store status of <workspace>/<project>?"
- Expected tools: `extension_release_read` (default `include: ["releases", "stores"]`).
- Expected answer: `status: "read"` with `value.releases` (the channels, what each serves,
  `recentBuilds`, the builds page URL) and `value.stores` (the connected store, the pending
  submission and the refused one from the sample account). The releases section's hint reads
  "Shas on record: <channel lines>; recent builds add <shas>. Use one as buildId/buildSha for
  promote/deploy/publish; ..." (`src/tools/release-list.ts`) and the stores section's hint ends
  "This is the registry's recorded state (submissions and the review poller write it), with the
  platform's own submission records and their runs; the store dashboards are authoritative and
  may be ahead of it." (`src/tools/store-status.ts`). A section the platform could not read
  answers `status: "partial"` with a warning naming it, never an empty section. To replay after
  the www promote: the exact channel and submission rows.
- Replayed 2026-12-03 on the hosted server: the releases half passes, the stores half is
  blocked by the gap of a connected store. `status: "read"`, channels `chrome-preview` and
  `chrome-stable` serving `72761ea`, and the releases hint "Shas on record: preview serves
  72761ea by environment (every successful build lands there, no promotion); stable pins 72761ea
  (promoted); recent builds add 72761ea, 772ecca." The stores hint names Chrome, Firefox, Edge and
  Safari as not configured, each with the console's add link, and ends with the sentence above.

### Positive 5: Release the latest Stable build to Preview

- Prompt: "Release the latest successful build of <workspace>/<project> to the Preview channel."
- Expected tools: `extension_release_read` or `extension_builds_read` (`action: "list"`) to pick the
  buildId, then `extension_release_promote` (`buildId, channel: "preview"`), then the same call
  again with `approvalId` once a workspace owner approved.
- Expected answer: the first promote answers `ok: false`, `status: "approval-required"`,
  `error.code: "E_APPROVAL_REQUIRED"`, `value.approvalId` and `value.approvalUrl`, the message
  "Release build <sha> to the preview channel. This is irreversible, so a human must approve it
  first. Open <approvalUrl> to review and approve, then call extension_release_promote with the
  same arguments and approvalId <id>. Nothing was executed." (`src/lib/approval-gate.ts`) and
  the hint "Open <approvalUrl> in the browser and approve it there, then call
  extension_release_promote again with the same arguments and approvalId <id>." (`hostedAnswer`
  in the hosted server's `mcp-platform.ts`; the local server's reading step through `extension_approvals` is not
  named, since the hosted server does not serve it). The reviewer approves at the link as the
  workspace owner. The second call answers `ok: true` with the release record and the channel
  now serving the build. To replay after the www promote: the released answer's exact status and
  hint.
- Replayed 2026-12-03 on the hosted server: passes. Preview already served the latest build,
  `72761ea`, so that promote was refused before any approval with
  `error.platformCode: "CHANNEL_ALREADY_SERVES_BUILD"` ("The preview channel already serves build
  72761ea on chrome, so nothing was dispatched and no approval was asked."). The case then ran
  with `772ecca`: the first call answered `status: "approval-required"` with the message "Move
  the Preview channel to build 772ecca in review-sample. Everyone on the Preview channel gets
  this build. This is irreversible, so a human must approve it first. Open <approvalUrl> to
  review and approve, then call extension_release_promote with the same arguments and approvalId
  <id>. Nothing was executed." and the hint above word for word. The reviewer approved as
  workspace owner, and the second call answered `ok: true`, `status: "promoted"`,
  `value.outcome.status: "live"` and the hint "The platform's release record confirms the preview
  channel at build 772ecca (live) for chrome." The message's first sentence is the act line
  ("Move the Preview channel to build <sha> in <project>. Everyone on the Preview channel gets
  this build."), not "Release build <sha> to the preview channel."

### Negative 1: Release a Preview build to Stable

- Prompt: "Release build <preview-only sha> of <workspace>/<project> to the Stable channel."
- Expected tools: `extension_release_promote` (`buildId, channel: "stable"`).
- Expected refusal: the platform refuses the release because Stable takes only builds made for
  Stable (`buildEnv: "production"`), and the server answers `ok: false`,
  `status: "promote-failed"`, `error.platformCode: "BUILD_ENV_MISMATCH"` and the hint "Preview
  takes any build; Stable and every other channel take Stable builds, and this build is not one.
  Build for Stable with extension_builds_act action:\"rebuild\" and buildEnv:\"production\": with
  no buildId it builds the source the platform holds now, which is the only source an uploaded
  project can rebuild, and on a project built from a repository this buildId rebuilds this
  commit. Wait for that build to pass, then release it. To ship this build as it is, release it
  to Preview instead." with the platform's sentence on what the rebuild spends before the last
  sentence when it sends one (`promoteRefusalHint` in the hosted server's `release-promote.ts`). Why: a Stable release is what the
  stores receive, and a staging build was not made for it. To replay after the www promote:
  whether the platform refuses before the approval is asked (`refusedBeforeApproval: true`, no
  approval spent) or only on the approved call.
- Replayed 2026-12-03 on the hosted server with `772ecca`: passes, refused before any approval
  was asked. `status: "promote-failed"`, `error.name: "ActionRefused"`,
  `error.platformCode: "BUILD_ENV_MISMATCH"`, and the message "The platform refused this action
  before asking anyone to approve it (409): This build was made for Preview, but the stable
  channel takes Stable builds. Rebuild the current source for Stable (Builds, Rebuild), then
  release it. The rebuild spends 1 build from the monthly allowance. Nothing was executed and no
  approval was requested, so fix the cause and call again." The hint relays the platform's
  sentence, not `promoteRefusalHint`.

### Negative 2: Rebuild past the monthly build allowance

- Prompt: "Rebuild the latest commit of <workspace>/<project>." on a workspace whose monthly
  build allowance is spent.
- Expected tools: `extension_builds_act` (`action: "rebuild"`).
- Expected refusal: `ok: false`, `status: "rate-limited"`, `error.code: "E_PLATFORM"`,
  `error.name: "BuildsRefused"`, `error.platformCode: "monthly_cap"`, `value.retryAfterSeconds`,
  `value.limitReached` (for example "monthly build limit (100 builds)"), `value.resetsAt` (the
  first instant of next month, UTC) and `value.billingUrl` (the workspace's plan page in the
  console, `/<workspace>/settings/plan`). The hint and `error.message` are one neutral sentence:
  "This workspace reached its monthly build limit (100 builds), so this build was refused and
  nothing was dispatched. The limit resets at 2026-12-01T00:00:00.000Z. Manage the plan at
  <billingUrl>." (`allowanceRefusal` in `src/lib/platform-hold.ts`, relayed by `actRefusal` in
  `src/tools/builds-acts.ts`). Why: the allowance is the workspace's, and the server never
  dispatches past it. The answer names no price, no paid tier and no `upgradeUrl` (owner ruling
  2026-11-14); the console keeps its own sentence. To replay after the www promote: that the
  platform sends `limitReached`, `resetsAt`, `billingUrl` and `neutralMessage`; before it, the
  server composes the same three facts with "resets at the start of next month (UTC)".
- Not replayed 2026-12-03: blocked by the gap of a spent allowance (2 of 100 builds used).

### Negative 3: Create a project in a workspace the reviewer cannot write

- Prompt: "Create a project called <name> in the <other> workspace from github.com/<owner>/<repo>."
  where the reviewer is not a member of `<other>`.
- Expected tools: `extension_project_create` (`repo, workspace: "<other>", name`), then the
  same call with `deviceCode` and `waitSeconds`.
- Expected refusal: the first call answers `ok: true`, `status: "authorization-pending"` with
  `value.verificationUri`, `value.userCode` and `value.deviceCode` and the hint "Open <link> and
  approve creating the project (code <code> is pre-filled). ..." (`src/tools/project-create.ts`),
  because creating a project is approved by a signed-in workspace member on
  extension.dev/device. The reviewer, who is not a member of `<other>`, cannot approve it there;
  the resumed call then answers `ok: false`, `status: "create-denied"`,
  `error.code: "E_AUTH_DENIED"`, `error.name: "CreateDenied"` and the message "Creating the
  project was denied at extension.dev/device (<code>): <platform sentence>." Why: a project is
  created only where the approving member can write. To replay after the www promote: the
  platform's denial code and sentence on the approval page for a workspace the approver is not
  in.
- Replayed 2026-12-03 with `extension-dev/review-intruder`, on the hosted server (repo
  `extensiondev/mcp`) and on the local server (an uploaded folder): fails. The first call
  passes (`status: "authorization-pending"`, `value.userCode`, `value.verificationUri`, the hint
  "Open https://extension.dev/device?code=... and approve creating the project ..."). The device
  page, signed in as the reviewer, answers "This account cannot authorize this request" and
  "extensiondev-reviewer is not a member of a workspace named extension-dev on extension.dev, so
  this request cannot be approved here.", with no Cancel this request button. The resumed call
  never answers `create-denied`: it stays `authorization-pending` until the code dies, then
  answers `status: "create-expired"`, `error.code: "E_AUTH_EXPIRED"` and the hint "The stored
  login expired. Sign in again with extension_auth_login". Open until the device page's refusal
  reaches the resumed call as a denial.
