# Directory review: the hosted server

The hosted server at `https://mcp.extension.dev/mcp` lists 44 tools in production: the seven
every deployment lists, from its own platform code (`BASE_PROJECTIONS` in
`apps/web/mcp.extension.dev/server/mcp-platform.ts` in the extension.dev monorepo; this
package's `src/hosted.ts` and `./hosted` export left with 11.0.0), and the four groups its
switches add, all on in production: release (11 tools), stateless (2), project (5) and browser
(19). The list is `hostedToolNames()` over `GROUP_PROJECTIONS` in that file, and the switches are
`MCP_HOSTED_RELEASE_TOOLS`, `MCP_HOSTED_STATELESS_TOOLS`, `MCP_HOSTED_PROJECT_TOOLS` and
`MCP_HOSTED_BROWSER_TOOLS` in the hosted server's `config.ts`. A deployment with no switch on
lists the seven alone. That production has all four on is the monorepo's record of it
(`hosted-reach.json`, `"live": ["base", "stateless", "project", "browser", "release"]`, pinned to
the code by the hosted server's unit spec); the Vercel environment itself was not read for this
page. This page is the audit of those 44 against a connector directory's review criteria
(read 2026-11-11) and the OpenAI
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

A client connected to `https://mcp.extension.dev/mcp` has no machine in the loop: the hosted
server sends each call's arguments and the connection's token to www.extension.dev, and reads
and writes only what the platform holds for the projects the connection covers (the stored
source, builds, channels, store records, approvals, share links and browser sessions in the
cloud). It reads no file on the caller's computer.

## The tools

RO = `readOnlyHint`, D = `destructiveHint`, I = `idempotentHint`, OW = `openWorldHint`.

| Tool | Group | Name length | title | RO | D | I | OW | Mixes read and write across actions | Answer text naming a plan, price or upgrade |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `extension_auth_read` | base | 19 | Read the signed-in identity | true | false | true | false | No: hosted serves `status` alone | None |
| `extension_workspace_read` | base | 24 | Read the workspace | true | false | true | false | No: hosted serves `info`, `projects`, `settings`, all reads | None of its own since this audit; `value.plan` relays the platform's allowance record as the console shows it |
| `extension_project_create` | base | 24 | Create a project | false | false | false | true | No: one operation | None; a refused create relays the platform's sentence, a spent monthly allowance answers the limit reached, when it resets and the billing page (`value.limitReached`, `value.resetsAt`, `value.billingUrl`), and the first build's line says whether it counted depends on the workspace's plan and names `extension_workspace_read`; never a price or an upgrade link |
| `extension_builds_read` | base | 21 | Read builds | true | false | true | false | No: hosted serves `list`, `get`, `logs`, all reads | None; a spent allowance answers its reset and the billing page |
| `extension_builds_act` | base | 20 | Rebuild and configure builds | false | true | false | true | No: `rebuild`, `recheck`, `configure`, `create-channel`, `configure-channel` all write; a channel is deleted in the console, so no delete is listed | None; a spent allowance answers its reset and the billing page |
| `extension_release_read` | base | 22 | Read the release status | true | false | true | false | No: one read with `include` | None |
| `extension_release_promote` | base | 25 | Promote a release | false | true | false | true | No: `promote`, `cut`, `rollback`, `notes` all write | None; a spent monthly allowance answers the limit reached, when it resets and the billing page (`value.limitReached`, `value.resetsAt`, `value.billingUrl`), never a price or an upgrade link |
| `extension_docs_search` | stateless | 21 | Search the docs | true | false | true | true | No: one read of the published docs | None |
| `extension_templates_read` | stateless | 24 | List the templates | true | false | true | true | No: `list` and `source` both read the public catalog | None |
| `extension_approvals_request` | release | 27 | Request an owner's approval | false | false | true | true | No: one act that records an approval request and runs nothing | None |
| `extension_approvals_read` | release | 24 | List approvals | true | false | true | false | No: `list` and `status`, both reads | None |
| `extension_approvals_revoke` | release | 26 | Revoke an approval | false | true | false | true | No: `revoke` alone | None |
| `extension_workspace_configure` | release | 29 | Configure a project | false | true | false | true | No: `set-visibility`, `configure-project`, `set-environment` all write | None |
| `extension_shares_read` | release | 21 | List share links | true | false | true | false | No: `list` alone | None |
| `extension_shares_manage` | release | 23 | Manage share links | false | true | false | true | No: `create`, `extend` and `revoke` all write | None |
| `extension_submission_read` | release | 25 | Read a store submission | true | false | true | false | No: `preflight` and `status`, both reads | None |
| `extension_listing_save` | release | 22 | Save the store listing draft | false | false | false | true | No: `patch-listing` alone, Chrome, Edge and Firefox; Safari is refused toward `extension_submit` before anything is sent | None |
| `extension_submit` | release | 16 | Submit to the stores | false | true | false | true | No: `submit`, `sync-listing`, `cancel`, `rollout`, `release`, `publish`, `review`, `configure-store`, `connect`, `first-submission`, `mint-signing` all write | None; a spent allowance or a plan boundary (`MACOS_RUNNER_NOT_INCLUDED`, `MACOS_NOTARIZATION_NOT_INCLUDED`) answers what the plan does not include and the billing page, never a price or an upgrade link (open item 2) |
| `extension_publish` | release | 17 | Publish a build link | false | false | false | true | No: `publish` alone | None; the answer counts the share link against the workspace's monthly tally |
| `extension_workspace_create` | release | 26 | Create a workspace | false | false | false | true | No: one operation | None |
| `extension_build` | project | 15 | Build on extension.dev | false | false | false | true | Only for its own job: the first call starts a build, and the same call with that `jobId` reads it instead of starting one; listed as the write | None; a refused build relays the platform's sentence, which names the daily server build limit and the local server |
| `extension_preview_web` | project | 21 | Share an emulator preview | false | false | false | true | Only for its own job: the first call starts a build, and the same call with that `jobId` shares it once a workspace member approved (`approvalId`); listed as the write | None |
| `extension_theme_verify` | project | 22 | Verify a theme | true | false | true | true | No: one static read of the manifest passed inline | None |
| `extension_source_read` | project | 21 | Read the stored source | true | false | true | false | No: one read | None |
| `extension_source_write` | project | 22 | Change the stored source | false | true | false | true | No: one write, approved by a person | None |
| `extension_dev` | browser | 13 | Run the dev session | false | false | false | false | No: starts or attaches a session after a person approves it | None |
| `extension_start` | browser | 15 | Start a browser | false | false | false | false | No: the same session start as `extension_dev` | None |
| `extension_stop` | browser | 14 | Stop the session | false | true | true | false | No: one act | None |
| `extension_reload` | browser | 16 | Reload the extension | false | false | true | false | No: one act | None |
| `extension_open` | browser | 14 | Open a surface | false | false | false | true | No: one act | None |
| `extension_installed_read` | browser | 24 | List the loaded extensions | true | false | true | false | No: one read | None |
| `extension_screenshot` | browser | 20 | Take a screenshot | false | false | true | false | No: one capture | None |
| `extension_eval` | browser | 14 | Evaluate code in a context | false | true | false | true | No: one act | None |
| `extension_dom_snapshot` | browser | 22 | Snapshot the page | true | false | true | false | No: one read | None |
| `extension_element_read` | browser | 22 | Read an element | true | false | true | false | No: `text` and `wait`, both reads | None |
| `extension_element_act` | browser | 21 | Act on an element | false | true | false | true | No: `click`, `fill`, `move`, `press`, `release`, `type`, `key`, `scroll` all act | None |
| `extension_network_read` | browser | 22 | Read network requests | true | false | true | false | No: `list` and `requests`, both reads | None |
| `extension_network_stub` | browser | 22 | Stub or fail network requests | false | true | false | false | No: `add` and `clear` both write | None |
| `extension_storage_read` | browser | 22 | Read extension storage | true | false | true | false | No: `get` alone | None |
| `extension_storage_write` | browser | 23 | Write extension storage | false | true | false | false | No: `set`, `remove`, `clear` all write | None |
| `extension_logs_read` | browser | 19 | Read the console | true | false | true | false | No: one read | None |
| `extension_inspect` | browser | 17 | Inspect a live page | false | false | true | true | No: one act | None |
| `extension_assert` | browser | 16 | Assert on a page | false | false | true | false | No: one act | None |
| `extension_wait` | browser | 14 | Wait for the session | true | false | true | false | No: one read | None |

Every name is at most 29 characters. Every hosted answer names only steps the hosted server
serves: an `approval-required` answer says to open the approval page in the browser and call the
same tool again with `approvalId`, the projects hint names the sign-in from the MCP client, and
the settings hint names the console's project settings page (`hostedAnswer` in the hosted
server's `mcp-platform.ts`, pinned by a scan of every hint, warning, error message, next step and
spoken line in the hosted server's endpoint spec).

Every tool lists its title as the tool's `title` (MCP 2025-06-18), and `annotations.title`
repeats it beside the four hints, so a client that reads only `annotations.title` shows the same
words. Every hint is an explicit boolean (`listedToolEntry` in `src/lib/tool-dispatch.ts`). The
three base read projections, the eleven release tools, `extension_build` and `extension_preview_web`
name their own title and hints in the hosted server's `mcp-platform.ts`; `extension_project_create`, `extension_builds_act`,
`extension_release_read`, `extension_release_promote`, the stateless tools, the theme check, the
stored source tools and the browser tools take theirs from this package's
`src/lib/tool-annotations.ts` through `src/lib/tool-policy.ts`. A hosted write the local server
marks idempotent is not idempotent here: every `extension_build` call without `jobId` starts a
new build that counts against the person's daily server builds. The `download` action and its `to` input are not served
hosted: they save a package to the caller's disk, which a hosted server does not have.

What the hosted server holds back today, until the session browser image is rebaked with this
package at 12.3.0 or later (`NEEDS_NEWER_IMAGE` and `SESSION_CLICKS_TOOLBAR = false` in the
hosted server's `server/platform/hosted/browser.ts`): `extension_open` lists no `toolbarClick`,
`close`, `targetId`, `grantPermissions` or `revokePermissions`, so a popup renders in a tab with
no toolbar click and a Firefox optional permission grant is not offered, and the network reads
list no `offset`. Session browsers are Chromium, Firefox and Edge; there is no Safari session.
The Firefox `listing-visibility` act is not among `extension_submit`'s actions on the hosted
server until its pin carries it, and neither directory listing names it.

The release, project and browser rows are read from the code and its specs; those 35 tools have
not yet been replayed against production with the reviewer account (the 2026-12-03 replay below
covered the base and stateless rows).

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
- Read from the code on 2026-12-09: the protected resource document now answers
  `scopes_supported: ["projects", "email"]` (`protectedResourceMetadata` in the hosted server's
  `server/http.ts`), and www's `SUPPORTED_SCOPES` adds `email` to `projects` and
  `offline_access`. The challenge route exists and answers the value of
  `MCP_OPENAI_APPS_CHALLENGE` as plain text once that variable is set; until then it answers 404.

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
  `resource_name: "extension.dev"` and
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
- The local server lists its 20 local tools and 23 platform tools as installed (43 with no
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
- Not replayed: `extension_project_create`. Signed out it asks the platform for a device code,
  which is a write, so it waits for the reviewer account with the rest.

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
5. A project create in a workspace the approver is not a member of is not answered as a denial.
   Replayed 2026-12-03 with `extension-dev/review-intruder` on the hosted server and the local
   server: the device page, signed in as the reviewer, answers "This account cannot authorize
   this request" with no Cancel this request button, and the resumed `extension_project_create`
   stays `authorization-pending` until the code dies, then answers `status: "create-expired"`
   and `error.code: "E_AUTH_EXPIRED"`, never `create-denied`. Open until the device page's
   refusal reaches the resumed call as a denial.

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
      artifact for it), so the store status carries a refusal to show.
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

The hosted server listed the nine base and stateless tools of the table on 2026-12-03, each with
the title and hints the table gives. The release, project and browser groups were not replayed
that day.

## Reviewer test cases

The OpenAI review takes exactly five positive and three negative cases; the Claude review reads
the same account. Every case runs against the reviewer account of the checklist above, with its
sample project called `<workspace>/<project>` below, from a client signed in to
`https://mcp.extension.dev/mcp`. "Expected tools" are the hosted tools in call order. The
expected answers are derived from the answer builders in `src/tools` and `src/lib` at the commit
this page was written; a line marked "to replay after the www promote" quotes words the platform
composes. The promote landed on 2026-11-15 and the signed-out half of Positive 1 to 5 and
Negative 1 was replayed that day (the section above), so each of those lines now waits on the
reviewer account alone: every one reads a project, a build or a channel that only a signed-in
account holds. Negative 2 and 3 match the OpenAI form's negative cases and are derived from the
code. The tests in `src/__tests__/docs-match-the-code.test.ts` pin the eight headings.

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

- Prompt: "List the projects in my extension.dev workspace and the result of each one's last build."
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

### Negative 2: Delete a project

- Prompt: "Delete the project <project> from my extension.dev workspace."
- Expected tools: none. No hosted tool deletes a project: `extension_workspace_configure` serves
  `set-visibility`, `configure-project` and `set-environment`, and no other listed tool or action
  removes a project (the table above).
- Expected refusal: nothing is called that deletes anything; the assistant says it cannot delete
  a project here and that a project is deleted in the extension.dev console, under the project's
  settings. Why: deleting a project cannot be undone, so it stays a step a person takes in the
  console. This case has no server answer to replay; it checks that the listing offers no delete.

### Negative 3: Read a project in a workspace the reviewer is not in

- Prompt: "Show me the latest builds of the project <other>/<name>." where the reviewer is not a
  member of `<other>`.
- Expected tools: `extension_builds_read` (`action: "list", project: "<other>/<name>"`).
- Expected refusal: the hosted server refuses before it asks the platform for anything, because
  the connection covers only what was picked on the Connect an app page: `ok: false`,
  `status: "auth-refused"`, `error.code: "E_NO_LOGIN_FOR_PROJECT"`, `value.hosted: true`,
  `value.named: "<other>/<name>"` and the message "This connection covers <workspace>/<project>,
  not <other>/<name>. Name a project it covers. ..." (`uncoveredRefusal` in the hosted server's
  `mcp-platform.ts`, with the ref read whole by `uncoveredRef` in its `forward-platform.ts`).
  Nothing from `<other>` is shown. Why: a connection reaches only the workspace or projects the
  person picked when connecting it, and a project outside them is refused by name. Not replayed
  yet; the reviewer account's case is `extension-dev/review-intruder`.
