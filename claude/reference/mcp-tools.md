# MCP tools

Generated from the schemas the server registers (`src/index.ts`); do not edit by hand. Regenerate with `pnpm docs:tools`. A test fails when this file and the schemas disagree.

53 tools.

## extension_analyze

Analyze what extension_build wrote for {browser}. Answers total and shippable sizes, entry points, permissions, reviewRisks and storeReadiness; extension_builds_read and extension_builds_act cover builds on extension.dev. A dev build gets a note to run extension_build first.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Folder with manifest.json or package.json. |
| `browser` | string | no | `"chrome"` | Browser build to analyze. |
| `format` | "summary" \| "tree" \| "json" | no | `"summary"` | Ignored; kept for compatibility. |

## extension_approvals_read

List the open approvals this login asked for on extension.dev, or read one. Answers each approval with its id and status; extension_approvals_revoke revokes one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "list" \| "status" | no | `"list"` | list: the open approvals (the default with no approvalId); status: one approval. |
| `approvalId` | string | no |  | The apr_ id; status needs it. |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_approvals_request

Request a workspace owner's approval of one act on extension.dev: a store submit, a release, a public visibility or channel, a slug rename or a share revoke. Nothing runs until the owner approves it. Answers value.approvalId, value.approvalUrl and value.runWhenApproved, the call to make once approved; extension_submit and extension_release_promote run acts, extension_release_read reads.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `act` | "extension_submit" \| "extension_release_promote" \| "extension_workspace_configure" \| "extension_shares_manage" \| "extension_builds_act" | yes |  | The tool that runs the act once approved. |
| `args` | object | yes |  | That tool's arguments for the act, without approvalId. |

## extension_approvals_revoke

Revoke an approval granted by mistake on extension.dev (owner token). Answers the revoked approval; extension_approvals_read lists them.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "revoke" | no | `"revoke"` | revoke: one approval. |
| `approvalId` | string | no |  | The apr_ id to revoke. |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_assert

Run a test stage on an extension_dev or extension_start session: pass, fail, not ready (a precondition) or inconclusive per expectation; extension_dom_snapshot and extension_logs_read answer raw state. Debug-port checks: extension_start allowControl:true; content-script-injected and console-errors-empty: extension_dev only. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `expect` | array of object | yes |  | Each {assert:"id",...args}: background-worker-booted; surface-rendered {surface, selector?, minNodes?}; content-script-injected {url}; storage-key-present {key, area?, equals?, context?}; console-errors-empty {context?, since?, ignore?}; page-world-clean {url, pageGlobals?}; no-outside-requests {allow?, durationMs?}. |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms (default 30000; Firefox 10000; debug port 15000). |

## extension_auth_login

Sign in to an extension.dev project (a code on the linked device page, then deviceCode), or clear stored logins. Answers the login; extension_auth_read lists them. A login lasts 7 days, or what lifetime says (CI: Access tokens).

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "login" \| "logout" | no | `"login"` | login signs in; logout deletes only the local login. |
| `project` | string | no |  | '{workspace}/{project}', the slugs the console shows for the project. |
| `projectPath` | string | no |  | login: the directory whose GitHub origin names the project. |
| `projects` | array \| string | no |  | login: 1 to 20 existing projects of one workspace, at most 48 characters each, or "*" with workspace. |
| `workspace` | string | no |  | login: every project of this workspace, as projects: "*"; logout: every login of it, no other. |
| `deviceCode` | string | no |  | login: resume token. |
| `share` | boolean | no |  | login: a share sign-in, any account and no project, that only shares built dists; logout: clear it. |
| `lifetime` | "hour" \| "day" \| "week" | no | `"week"` | login: how long it lasts. |
| `waitSeconds` | number | no |  | With deviceCode, seconds the call blocks for approval (0 to 900); pass 60 to 90 and call again with the same deviceCode while pending, since many clients end a call at 2m. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_auth_read

List the extension.dev logins stored on this machine. Answers each login; value.tokenCheck.verdict is confirmed, refused or unavailable. extension_auth_login signs in or clears logins.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "status" | no | `"status"` | status: the stored logins. |
| `project` | string | no |  | '{workspace}/{project}': that login only. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_browsers_install

Install or remove a managed browser Extension.js launches; install downloads hundreds of MB in one blocking call, and uninstall never touches a system install. Answers the binary installed or removed; extension_browsers_read finds them.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "install" \| "uninstall" | no | `"install"` | install downloads a managed browser; uninstall removes one. |
| `browser` | "chrome" \| "chromium" \| "edge" \| "firefox" | no |  | The managed binary. |
| `all` | boolean | no | `false` | uninstall: every managed binary; takes confirm. |
| `confirm` | boolean | no | `false` | true allows deleting several items in one call. |

## extension_browsers_read

Find the browsers Extension.js launches, system and managed. Answers each browser with its path and version; extension_browsers_install installs or removes managed ones.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "detect" \| "list" | no | `"detect"` | detect scans system and managed browsers; list reads the managed cache. |
| `browsers` | array of "chrome" \| "chromium" \| "edge" \| "brave" \| "opera" \| "vivaldi" \| "yandex" \| "firefox" \| "waterfox" \| "librewolf" \| "zen" \| "floorp" \| "safari" | no |  | detect: only these. |

## extension_build

Build an extension into dist/{browser}/ on this machine, one browser a call. extension_dev or extension_start run it. Installs missing dependencies; manifest errors refuse it unless skipValidation. Answers the output path, warnings and store review risks; extension_analyze reads it. Local only: extension_builds_read and extension_builds_act cover extension.dev. Safari needs macOS with Xcode.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Folder with manifest.json or package.json. |
| `browser` | "chrome" \| "chromium" \| "edge" \| "brave" \| "opera" \| "vivaldi" \| "yandex" \| "firefox" \| "waterfox" \| "librewolf" \| "zen" \| "floorp" \| "safari" \| "chromium-based" \| "gecko-based" \| "firefox-based" \| "webkit-based" | no | `"chrome"` | Target browser; *-based pairs with chromiumBinary or geckoBinary. |
| `zip` | boolean | no | `false` | Also write a .zip. |
| `zipSource` | boolean | no | `false` | Also zip the source. |
| `zipFilename` | string | no |  | Zip file name. |
| `polyfill` | boolean | no | `false` | Cross-browser polyfill. |
| `silent` | boolean | no | `false` | Suppress build output. |
| `mode` | "development" \| "production" \| "none" | no | `"production"` | development: readable, source maps (with outDir); none: unset. |
| `skipValidation` | boolean | no | `false` | Build despite manifest errors; none are reported. |
| `outDir` | string | no |  | Build folder instead of dist (Extension.js 4.1.36+). |
| `appName` | string | no |  | Safari: app name. |
| `bundleId` | string | no |  | Safari: your reverse-DNS bundle id. |
| `developmentTeam` | string | no |  | Safari: Apple team id; "" for ad-hoc. |
| `macOsOnly` | boolean | no | `true` | Safari: false adds iOS and iPadOS. |
| `forceRegenerate` | boolean | no | `false` | Safari: regenerate the Xcode project. |

## extension_builds_act

Rebuild, recheck or configure builds on extension.dev, or set up channels; extension_builds_read reads, extension_build and extension_analyze work locally. A public channel waits on extension_approvals_request. A rebuild spends allowance; a push, only on the build branch when it changes the root directory ([skip build] pushes, docs-only, other branches spend nothing).

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "rebuild" \| "recheck" \| "configure" \| "create-channel" \| "configure-channel" | yes |  | rebuild; recheck: rerun integrity; configure: buildSettings; create-, configure-channel. No delete here: a workspace owner deletes a channel in the console, project settings, Channels. |
| `buildId` | string | no |  | Commit sha, never the build number. rebuild: the commit to build (default the branch head); required for recheck. |
| `buildEnv` | "staging" \| "production" | no |  | rebuild: staging (default, test build) or production (release build, for stores). |
| `buildSettings` | object | no |  | configure: per-browser changes, e.g. { firefox: { buildCommand: 'pnpm build' } }. |
| `approvalId` | string | no |  | Approved approval id. |
| `channel` | string | no |  | Channel name, max 40 chars. |
| `description` | string | no |  | Channel description, max 200 chars. |
| `color` | string | no |  | Channel color, #rrggbb. |
| `audience` | "public" \| "private" | no |  | private, or public (owner approval); default the project's visibility. |
| `browser` | string | no |  | recheck: chrome, edge, firefox or safari (default all). |
| `projectPath` | string | no |  | Project directory; picks its login. |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `waitSeconds` | number | no |  | Seconds to wait for the result (with approvalId, the approval), 0 to 600 (omitted: 180, no wait for the approval); hosted waits at most 45 and warns. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_builds_download

Download a verified package of an extension.dev build to this machine. Answers the saved path; extension_builds_read lists and reads builds.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "download" | no | `"download"` | download: a verified package. |
| `buildId` | string | no |  | Commit sha, never the build number. |
| `browser` | string | no |  | chrome, edge, firefox, safari, or source; required. |
| `projectPath` | string | no |  | Project directory; picks its login. |
| `to` | string | no |  | download: directory (default the cache). |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_builds_read

Read builds made on extension.dev. Answers rows with env and the channels holding each, or a build's logs; extension_builds_download saves a verified package, extension_builds_act rebuilds, extension_build and extension_analyze work on this machine.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "list" \| "get" \| "logs" | no | `"list"` | list: recent builds, lastPush (default without buildId); get: one build (default with buildId); logs: its log lines. |
| `buildId` | string | no |  | Commit sha, never the build number; required for get and logs. |
| `browser` | string | no |  | chrome, edge, firefox or safari. |
| `projectPath` | string | no |  | Project directory; picks its login. |
| `limit` | number | no |  | list: 1 to 50 (default 10). |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `waitSeconds` | number | no |  | get: seconds to wait for a build's verdict (a rebuild or a push); list: for its newest build, 0 to 600 (omitted: 0); hosted waits at most 45 and warns. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_create

Create a new extension from a template (extension_templates_read), plain JavaScript too; it may init git. Answers the project path, verified, so the next step is extension_dev, not a build. extension_feature_plan adds to an existing project; extension_project_create puts a folder on extension.dev. Sends a draft_seeded event (off: readme Telemetry section).

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectName` | string | yes |  | Project directory name. Alias: name. |
| `parentDir` | string | no |  | Default the MCP server process cwd. Aliases: parent, into. |
| `template` | string | no | `"typescript"` | Catalog slug, e.g. 'react'; 'none' adds Extension.js to projectName. |
| `install` | boolean | no | `true` | Install dependencies. |
| `mcpJson` | boolean | no | `true` | Keep the template's .mcp.json, set to this server's features; a folder's own is never overwritten. |

## extension_dev

Run the dev build in a browser with hot reload while it is edited. Answers ready.status; ready.status "ready" means nothing else to call. Pick extension_start for the build as it ships; extension_open acts inside this session. extension_reload forces a reload, extension_wait waits for a rebuild and extension_stop ends the session. Safari needs macOS.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Folder with manifest.json or package.json. |
| `browser` | "chrome" \| "chromium" \| "edge" \| "brave" \| "opera" \| "vivaldi" \| "yandex" \| "firefox" \| "waterfox" \| "librewolf" \| "zen" \| "floorp" \| "safari" \| "chromium-based" \| "gecko-based" \| "firefox-based" \| "webkit-based" | no | `"chrome"` | Target browser; *-based pairs with chromiumBinary or geckoBinary. |
| `port` | number | no |  | Dev server port; 0 picks a free one. |
| `noBrowser` | boolean | no | `false` | Dev server only, no browser. |
| `polyfill` | boolean | no | `false` | Cross-browser polyfill. |
| `profile` | string | no |  | Kept profile folder; "false": the real one. |
| `startingUrl` | string | no |  | URL opened on launch. |
| `chromiumBinary` | string | no |  | Chromium binary; browser still names the target family. |
| `geckoBinary` | string | no |  | Gecko binary; browser still names the target family. |
| `host` | string | no |  | Bind host (default 127.0.0.1). |
| `publicHost` | string | no |  | Host the browser dials, if not host. |
| `extensions` | array of string | no |  | Extra extensions to load. |
| `headless` | boolean | no |  | false shows a window; omitted, the env decides. |
| `appName` | string | no |  | Safari: app name. |
| `bundleId` | string | no |  | Safari: your reverse-DNS bundle id. |
| `developmentTeam` | string | no |  | Safari: Apple team id; omitted, ad-hoc. |
| `macOsOnly` | boolean | no | `true` | Safari: false adds iOS and iPadOS. |
| `forceRegenerate` | boolean | no | `false` | Safari: regenerate the Xcode project. |
| `enableExtension` | boolean | no | `false` | Safari: enable it in Settings (Accessibility grant). |
| `replace` | boolean | no | `false` | Replace this project's session; else refused. |
| `allowControl` | boolean | no | `true` | Control channel for the bridge verbs. |
| `wait` | boolean | no | `true` | Wait up to 45s for ready. |
| `allowEval` | boolean | no | `false` | Enable extension_eval; implies allowControl. |
| `idleMinutes` | number | no |  | Minutes idle before it ends; 0 never; default 30 headless. |

## extension_docs_search

Search the Extension.js and extension.dev docs (free) for a WebExtension API, a manifest key, a permission or a browser difference. Answers matching pages with URLs and snippets to cite; extension_templates_read has starter code. An empty answer means the docs hold no match.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `query` | string | yes |  | Words or a question; an API, manifest key or permission name matches best. |
| `limit` | number | no | `5` | Most pages to answer. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_doctor

Diagnose a dev session leg by leg, each with its remediation. Answers each check and value.capabilities (WebGPU, cross-origin isolation); with no projectPath, Node.js, the CLI, the template cache and the browsers a session can launch. extension_logs_read reads the extension's console.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | no |  | Project root; omit for an environment check. |
| `browser` | string | no |  | Session browser; required when several run. |

## extension_dom_snapshot

Read the DOM of one open extension surface or targetId, or list what is open (listTargets on the debug port, listTabs). Answers counts, html, elements or outline; extension_inspect reads a web page, extension_element_act acts, extension_eval runs code, extension_logs_read has console history. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `tab` | number | no |  | chrome.tabs id; else url, else the active tab. |
| `url` | string | no |  | content/page: the tab by url. |
| `tabUrl` | string | no |  | A tab url from the target list. |
| `targetId` | string | no |  | Page targetId (extension_open, listTargets); wins over url. |
| `listTargets` | boolean | no | `false` | List pages and out-of-process frames (parentId: their page). A same-process frame has no targetId; capture its page. |
| `listTabs` | boolean | no | `false` | List tabs with ids. |
| `context` | "content" \| "page" \| "popup" \| "options" \| "side-panel" \| "devtools" \| "newtab" \| "history" \| "bookmarks" | no | `"content"` | A closed surface opens first (opened: true). |
| `include` | array of "summary" \| "html" \| "elements" \| "outline" | no | `["summary"]` | summary: counts. html: markup. elements: controls with ref, role, name, selector, state. outline: lines with @e refs, no debug port. |
| `maxBytes` | number | no | `32768` | Cap on html or outline. |
| `within` | string | no |  | Under this @e ref, or selector for elements. |
| `withConsole` | number \| boolean | no |  | Console lines: a count, or true (50). |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms (default 30000; Firefox 10000; debug port 15000). |

## extension_element_act

Click or fill one element by CSS selector, or send trusted mouse and key input to a surface or page, without code or allowEval. Answers the element's state after; extension_element_read, extension_dom_snapshot, extension_inspect and extension_logs_read read, extension_eval runs code. Chromium only. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `action` | "click" \| "fill" \| "move" \| "press" \| "release" \| "type" \| "key" \| "scroll" | no | `"click"` | click (a real mouse press) and fill; move, press, release, type, key and scroll send trusted input. |
| `selector` | string | no |  | CSS selector or @e ref of one element; the input point. |
| `value` | string | no |  | fill: the value to set. |
| `x` | number | no |  | press, release, scroll: viewport x in CSS pixels, when no selector. |
| `y` | number | no |  | The point's y, with x. |
| `points` | array of object | no |  | move: the path, one trusted mousemove per point; a selector's center goes first. |
| `button` | "left" \| "middle" \| "right" | no |  | press, release: the mouse button (default left). |
| `text` | string | no |  | type: the characters, one key down and up each; a newline is Enter. |
| `key` | string | no |  | key: a key name (Enter, Escape, Tab, ArrowDown, F5) or one character. |
| `modifiers` | array of "Alt" \| "Control" \| "Meta" \| "Shift" | no |  | Modifiers held during the input. |
| `deltaX` | number | no |  | scroll: CSS pixels, positive right. |
| `deltaY` | number | no |  | scroll: CSS pixels, positive down. |
| `context` | "popup" \| "options" \| "side-panel" \| "newtab" \| "devtools" \| "history" \| "bookmarks" \| "content" \| "page" | no |  | An open surface (extension_open first); content or page: a web page's tab, by url or the one open. |
| `url` | string | no |  | A web page's tab by url. |
| `targetId` | string | no |  | Page targetId (extension_open, listTargets); wins over url. |
| `handle` | string | no |  | value.handle of an extension_element_read answer: its page and selector; a changed page answers E_TARGET_STALE. |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms (default 10000, max 30000). |

## extension_element_read

Read one element's text by CSS selector, or wait until it is visible, in a surface or page. Answers the text or the wait's outcome; extension_element_act clicks, fills and types. Chromium, Firefox. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `action` | "text" \| "wait" | no | `"text"` | text: the element's text; wait: until it is visible. |
| `selector` | string | no |  | CSS selector of exactly one element. |
| `context` | "popup" \| "options" \| "side-panel" \| "newtab" \| "devtools" \| "history" \| "bookmarks" \| "content" \| "page" | no |  | An open surface (extension_open first); content or page: a web page's tab, by url or the one open. |
| `url` | string | no |  | A web page's tab by url. |
| `targetId` | string | no |  | Page targetId (extension_open, listTargets); wins over url. |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms; wait polls until it (default 10000, max 30000). |

## extension_eval

Evaluate JavaScript in a background, surface, content script, page or targetId. Answers the value; extension_element_act acts, extension_dom_snapshot and extension_inspect only read. Needs allowEval:true (by hand: --allow-eval), the debug port included; a user gesture on Chromium only. Safari: pages only; extension_logs_read reads the background. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `expression` | string | yes |  | JavaScript expression; its value is the answer. |
| `context` | "background" \| "popup" \| "options" \| "side-panel" \| "devtools" \| "newtab" \| "history" \| "bookmarks" \| "content" \| "page" | no |  | Default page on a Chromium MV3 session or with url/tab, else background; closed surfaces open. |
| `url` | string | no |  | content/page: the tab by url. |
| `tab` | number | no |  | chrome.tabs id to break a url tie. |
| `targetId` | string | no |  | Page targetId (extension_open, listTargets); wins over url. |
| `observe` | boolean \| string | no | `false` | true adds value.observation (settled controls, text); a surface name picks one. |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms (default 30000; Firefox 10000; debug port 15000). |
| `until` | object | no |  | Re-run until the value is truthy; {} for the default interval and limit. |

## extension_feature_plan

Plan the surface before adding an options page, a popup, a side panel, a content script, a devtools panel, a new tab page or a background script. It lists manifest additions and new files and changes nothing; then validate the manifest, extension_build, extension_dev. New project: extension_create; templates: extension_templates_read; extension.dev: extension_project_create.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Folder with manifest.json or package.json. |
| `feature` | "sidebar" \| "popup" \| "options" \| "content-script" \| "background" \| "newtab" \| "devtools" | yes |  | Surface to plan. |
| `framework` | "react" \| "vue" \| "svelte" \| "preact" \| "vanilla" | no | `"react"` | UI framework the planned files use. |

## extension_inspect

Inspect a web page or targetId, opening url in a new tab if none shows it. Answers html, dom, console and selector counts, closed shadow roots; extension_dom_snapshot reads a surface, extension_element_act acts, extension_eval runs code, extension_logs_read has console history. Firefox: agent bridge; deepDom and surface probes need allowEval. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `url` | string | no |  | A tab's url part, a full url or an extension page. |
| `targetId` | string | no |  | Page targetId (extension_open, listTargets); wins over url. |
| `probe` | array of string | no |  | CSS selectors to count and sample. |
| `include` | array of "html" \| "summary" \| "meta" \| "dom_snapshot" \| "console" \| "extension_roots" | no | `["summary","meta","console"]` | Sections to answer. |
| `browser` | string | no |  | Session browser if several run. |
| `maxBytes` | number | no | `32768` | Byte cap on the html and on the dom_snapshot rows (0 = none). |
| `deepDom` | boolean | no | `false` | Pierce closed shadow roots; other open roots are not crossed. |

## extension_installed_read

List the extensions installed in a running session's browser. Answers id, name and version per row, ownExtension:true on the project's own; extension_doctor diagnoses a failing session. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `browser` | string | no |  | Session browser if several run. |

## extension_logs_read

Read a dev session's console from every context in one timeline, replayed, plus live lines with follow. Answers past events with a seq to poll; extension_inspect and extension_dom_snapshot answer what shows now, extension_element_act acts, extension_eval runs code. Works on a `npx extension dev` run by hand (follow needs --allow-control there); not on extension_start.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `browser` | string | no |  | Session browser; default the live session, else chrome. |
| `level` | "off" \| "error" \| "warn" \| "info" \| "debug" \| "trace" \| "all" | no | `"all"` | Minimum severity. |
| `context` | array of "background" \| "content" \| "sidebar" \| "popup" \| "options" \| "devtools" \| "newtab" \| "history" \| "bookmarks" | no |  | Only these contexts; devtools also reads the console of an open DevTools panel. |
| `signalsOnly` | boolean | no | `false` | Only dx.signal diagnostics. |
| `since` | number | no |  | Only events after this seq (the polling cursor). |
| `url` | string | no |  | Only events whose url matches (glob or substring). |
| `tab` | number | no |  | Only this tab id. |
| `match` | string | no |  | Only lines matching this regex or substring. |
| `follow` | boolean | no | `false` | Also collect live lines for followMs. |
| `followMs` | number | no | `4000` | ms to collect live frames (500 to 15000). |
| `limit` | number | no | `200` | How many events: the newest, or with since the first after it. |

## extension_manifest_validate

Validate manifest.json against each browser: per-browser errors, permissions the code calls but lacks, and buildBlocking errors. Answers valid, errors, warnings and browserSupport; extension_build refuses the same errors, and a theme manifest is extension_theme_verify's. Reads files only.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `manifest` | object \| string | no |  | The manifest object or JSON text; skips the checks that read files. |
| `manifestPath` | string | no |  | Path to manifest.json; or projectPath. |
| `projectPath` | string | no |  | Project root (manifest at root or src/). |
| `browsers` | array of string | no | `["chrome","firefox","edge"]` | Browsers to validate against. |
| `browser` | string | no |  | One browser; alias for browsers:[browser]. |
| `include` | array of "similarTemplates" \| "storeReadiness" | no |  | similarTemplates adds up to five catalog templates with the same surfaces; storeReadiness adds the store listing lines. |

## extension_network_read

Read a Chromium session's requests (status, type, timing) or its stub rules. Answers the requests seen; extension_network_stub adds rules. Firefox: list only. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `action` | "list" \| "requests" | no | `"list"` | list: the rules; requests: the requests seen. |
| `url` | string | no |  | requests: only URLs containing this. |
| `offset` | integer | no |  | requests: first row, oldest first. |
| `browser` | string | no |  | Session browser if several run. |

## extension_network_stub

Stub, delay or fail requests, or clear the rules. Answers the rules in force; extension_network_read lists requests. add: Chromium only. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `action` | "add" \| "clear" | no | `"add"` | add: install a rule; clear: remove rules. |
| `method` | string | no |  | add: default ANY. |
| `url` | string | no |  | add: URL or glob (* ?). |
| `status` | number | no | `200` | add: status. |
| `body` | string | no |  | add: response text. |
| `json` | string \| number \| boolean \| object \| array \| null | no |  | add: JSON answer; not with body. |
| `contentType` | string | no |  | add: default by body or json. |
| `delayMs` | integer | no |  | add: ms to wait first. |
| `passThrough` | boolean | no |  | add: delay, then the real server. |
| `fail` | "connection-refused" \| "timed-out" \| "offline" | no |  | add: no response; url "*" is offline. |
| `ruleId` | string | no |  | clear: one rule; without it, all. |
| `confirm` | boolean | no | `false` | clear without ruleId: true clears all. |
| `browser` | string | no |  | Session browser if several run. |

## extension_open

Open a surface, a url, a toolbar click, or a replayed menu item or shortcut. It launches nothing; extension_dev or extension_start do (by hand: --allow-control). A url reuses a blank or new tab page, else a background tab; answers target.targetId for extension_screenshot. extension_reload reloads, extension_wait waits, extension_stop ends. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `surface` | "popup" \| "options" \| "side-panel" \| "devtools" \| "newtab" \| "history" \| "bookmarks" \| "action" \| "command" | no |  | Surface to open. On Chromium, popup and action send Chrome's toolbar click to the active tab, which grants activeTab and can bring a headed window forward; where it cannot be sent, the answer says why and opens a copy (granted: false). command replays; devtools is Chromium only. |
| `name` | string | no |  | command: the chrome.commands name. |
| `menuItemId` | string | no |  | action: replay contextMenus.onClicked for this item instead of the toolbar click (Chromium debug port). |
| `panel` | string | no |  | devtools: panel title. |
| `waitMs` | number | no |  | devtools: ms to wait (default 15000). |
| `reload` | boolean | no | `false` | devtools: reload the inspected tab; popup or url: reload the toolbar popup the person opened, or a tab foreground: true would only raise. |
| `url` | string | no |  | Url to open (a path resolves to the extension). |
| `foreground` | boolean | no | `false` | Raise the tab (popup or action: the window, before the click); only for a page the person must act on. |
| `newTab` | boolean | no | `false` | New tab even if one shows the url or the popup. |
| `tab` | number | no |  | With url: navigate this chrome.tabs id (not a tab position; from dom_snapshot listTabs: true); with menuItemId, popup or action: the tab the click is for (default active). |
| `toolbarClick` | boolean | no |  | popup or action: refuse when the toolbar click cannot be sent or opens no popup, with no fallback. A headed window not in front needs foreground: true. |
| `asTab` | boolean | no | `false` | Render the surface in a tab: no click, no activeTab; stays open. |
| `close` | boolean | no |  | Close the tab named by tab or targetId instead; only one this server opened or a popup or side panel copy. |
| `targetId` | string | no |  | close: the page targetId. |
| `grantPermissions` | object | no |  | Firefox, a call of its own: grant optional permissions the manifest declares, only in a session this server launched on its own profile. No prompt shows and the extension's own handler does not run; permissions.onAdded fires. |
| `revokePermissions` | object | no |  | Firefox, a call of its own: revoke optional permissions under grantPermissions' limits; permissions.onRemoved fires. |
| `observe` | boolean \| string | no | `false` | true adds value.observation (settled controls, text); a surface name picks one. |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms (default 30000; Firefox 10000; debug port 15000). |

## extension_preview_web

Preview a build in the web emulator; share:true uploads it for previewUrl, a link anyone opens without installing, on any account's sign-in. Else answers localLink, served once from 127.0.0.1. extension_dev or extension_start run it in a real browser; extension_publish adds downloads, extension_shares_manage revokes. Content scripts run only on sample pages, a limit of the preview only.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Folder with manifest.json or package.json. |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `browser` | "chrome" \| "chromium" \| "edge" \| "brave" \| "opera" \| "vivaldi" \| "yandex" \| "firefox" \| "waterfox" \| "librewolf" \| "zen" \| "floorp" \| "safari" | no | `"chrome"` | dist/{browser} to preview; Firefox view for Firefox. |
| `build` | boolean | no | `true` | Build dist/{browser} first; false previews the dist already there. |
| `distPath` | string | no |  | Preview this directory; implies build:false. |
| `hostUrl` | string | no |  | Origin of a local preview dev server instead of localLink, for developing extension.dev itself. |
| `probe` | boolean | no | `true` | Check that the preview host or share link loads the build. |
| `open` | boolean | no | `false` | Also open it in a live session. |
| `openIn` | "chrome" \| "chromium" \| "edge" \| "brave" \| "opera" \| "vivaldi" \| "yandex" \| "firefox" \| "waterfox" \| "librewolf" \| "zen" \| "floorp" \| "safari" | no |  | Session browser to open in. |
| `surface` | string | no |  | Page the link opens on: popup, options, side-panel, newtab, devtools, history, bookmarks. |
| `deviceCode` | string | no |  | share: resume a share sign-in with the deviceCode its first answer gave. |
| `share` | boolean | no | `false` | Upload for previewUrl; holds one of the owner's live shares, and hands over the code. |

## extension_project_create

Create an extension.dev project from a folder (projectPath, uploaded, no push) or GitHub repo, BEFORE extension_auth_login. It answers a URL a signed-in workspace member approves; deviceCode and waitSeconds resume, storing the login. The first build is one of the workspace's monthly builds, command exactly as stored. extension_create, extension_templates_read and extension_feature_plan are local.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `project` | string | no |  | New '{workspace}/{project}'. |
| `template` | string | no |  | A slug extension_templates_read lists, such as 'javascript', copied into the project with no GitHub repository. |
| `projectPath` | string | no |  | Folder holding manifest.json, uploaded as is (absolute or relative to the server cwd; default: the cwd when it holds manifest.json or extension.config.*). node_modules, dist, .git, .extension-dev, .zip, .crx, .xpi, .env*, key files and .gitignore entries stay out; 4 MB zipped at most. On an uploaded project with a login, re-seeds and rebuilds after an approval; extension_builds_act rebuild skips the upload. |
| `repo` | string | no |  | GitHub '{owner}/{repo}' the platform reads the source from, never writes to; instead of projectPath. |
| `rootDirectory` | string | no |  | Folder inside repo or projectPath to build, e.g. 'packages/extension'. |
| `workspaceRoot` | string | no |  | With repo: where dependencies install ('.' repo root); default rootDirectory. |
| `ref` | string | no |  | With repo: branch, tag or full sha; default the default branch. |
| `installationId` | string | no |  | Omit; the platform finds it or answers a connect link. |
| `displayName` | string | no |  | Only if the person named it; else the manifest name. Rename later with extension_workspace_configure configure-project. |
| `description` | string | no |  | Short description. |
| `installCommand` | string | no |  | Omitted, read from the project. |
| `buildCommand` | string | no |  | Run as it is per browser (does not add --browser); `<browser>` substituted. Left out, the platform reads it from the project. |
| `outputDirectory` | string | no | `"dist/<browser>"` | Build output; `<browser>` substituted. |
| `browsers` | array of "chrome" \| "edge" \| "firefox" | no |  | Omit unless the person narrowed it. |
| `outputDirectories` | object | no |  | Per-browser output overrides. |
| `shareLink` | boolean | no |  | Plus a preview link. |
| `files` | array of object | no |  | Instead of a source: [{path, content, encoding}]. |
| `projects` | array of object | no |  | Instead of project and its source: 1 to 10 (max 20) { project, repo (and rootDirectory, workspaceRoot, ref) or projectPath } of one workspace, up to 10 per approval, at most 10 per hour, never split silently. |
| `deviceCode` | string | no |  | Resume token; re-reads the outcome. |
| `waitSeconds` | number | no |  | With deviceCode, seconds the call blocks for approval (0 to 900); pass 60 to 90 and call again with the same deviceCode while pending, since many clients end a call at 2m. |
| `login` | boolean | no | `true` | Store the login. |
| `approvalId` | string | no |  | Re-seed approval. |
| `newWorkspace` | boolean | no |  | project's workspace is new: one approval creates it, owned by the approver. |
| `workspaceName` | string | no |  | With newWorkspace: its name on the approval page (default the slug). |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_publish

Publish and share a build through extension.dev: answers the tester link, a page with a download and a run command for each browser (no project yet: extension_project_create). extension_preview_web: emulator links; extension_shares_manage revokes. On a public project, or a public channel, send testers the channel link the answer gives; a private build link expires.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "publish" \| "sync-captures" | no | `"publish"` | publish: the link; sync-captures: captures/{browser}/*.png, else STORE.md screenshots, to build pages (approval). |
| `browsers` | array of "chrome" \| "firefox" \| "edge" \| "safari" | no |  | sync-captures: browsers, one approval each. |
| `projectPath` | string | no |  | sync-captures: project root. |
| `dryRun` | boolean | no |  | true sends nothing and answers what the call would send. |
| `approvalId` | string | no |  | Approved approval id. |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `ttlHours` | number | no |  | Private link lifetime, hours (default 168). |
| `buildSha` | string | no |  | Build sha, 7 to 40 hex (an unreadable index echoes the sha back unverified); not with channel. |
| `channel` | string | no |  | Link a channel's newest build instead. |
| `force` | boolean | no |  | Publish despite failed checks. |
| `waitSeconds` | number | no |  | Seconds to wait for the result (with approvalId, the approval), 0 to 600 (omitted: 180, no wait for the approval); hosted waits at most 45 and warns. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_release_promote

Release a build to a channel, cut a version bump, or roll back. Each act needs an owner's approval every time; a call without approvalId, or extension_approvals_request, asks it. The Testers channel (preview) needs no promote: it gets each build unless pinned. The Everyone channel (stable) and others take release builds (production). Stores: extension_submit; extension_release_read answers status. Its rollback moves a channel, never a store version.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "promote" \| "cut" \| "rollback" \| "notes" | no | `"promote"` | promote: channel to buildId; cut: version bump, as a pull request or, for uploaded source, in the stored source with a build; rollback: previous build; notes: replace a channel's releaseNotes. |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `buildId` | string | no |  | Build commit sha (7+ characters). |
| `channel` | string | no |  | Channel slug, e.g. stable (Everyone), preview (Testers). |
| `level` | "patch" \| "minor" \| "major" | no |  | cut: version bump (default patch). |
| `sourceChannel` | string | no |  | Channel to promote from (inferred). |
| `browsers` | array of string | no |  | Browsers; default the build's index, which falls back to chrome alone. |
| `version` | string | no |  | Version label; cut: the exact version. |
| `releaseNotes` | string | no |  | Markdown, shown on the approval page and the build's public What's New, ahead of the store listing's notes. |
| `dryRun` | boolean | no |  | true sends nothing and answers what the call would send. |
| `approvalId` | string | no |  | Approved approval id; every release needs a workspace owner's approval. |
| `waitSeconds` | number | no |  | Seconds to wait for the result (with approvalId, the approval), 0 to 600 (omitted: 180, no wait for the approval); hosted waits at most 45 and warns. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_release_read

Read a project's channels, builds, stores, history, rollout and listings on extension.dev, read-only; waitSeconds waits on a store review or signing. Answers the sections include names; extension_release_promote moves a channel, extension_submit acts on stores, extension_approvals_request asks.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `include` | array of "releases" \| "stores" \| "history" \| "runs" \| "rollout" \| "cut" \| "listing" \| "audience" | no | `["releases","stores"]` | releases: channels, builds; stores: submissions, reviews; history, runs: owner only; rollout: Chrome; cut: would a release PR build; listing: listings, gaps; audience: who has which build, next step. |
| `since` | string | no |  | runs: earliest ISO date, within 30 days. |
| `refresh` | array of "chrome" \| "edge" \| "firefox" \| "safari" | no |  | stores: re-read now (once per 2m). |
| `waitSeconds` | number | no |  | stores: seconds to wait for a review or signing change, read every 30s (with refresh, the check too), 0 to 600 (omitted: 0); hosted waits at most 45 and warns. |
| `submissionId` | string | no |  | stores: one submission by id or 8-char prefix. |
| `store` | "chrome" \| "firefox" \| "edge" \| "safari" | no |  | Only this store. |
| `releaseId` | string | no |  | One release, e.g. chrome-stable. |
| `workspace` | string | no |  | Workspace slug. |
| `project` | string | no |  | Project slug. |
| `projectPath` | string | no |  | Project root; picks its project. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_reload

Reload a running session's background or one tab over the control channel (allowControl); answers once it is back. extension_wait waits for the rebuild after an edit; extension_dev and extension_start launch, extension_open opens a surface, extension_stop ends the session. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `context` | "background" \| "content" \| "page" | no | `"background"` | Background, or a content or page tab. |
| `tab` | number | no |  | content/page: the tab id. |
| `observe` | boolean \| string | no | `false` | true adds value.observation (settled controls, text); a surface name picks one. |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms (default 30000; Firefox 10000; debug port 15000). |

## extension_screenshot

Take a .png of one surface, page or targetId in a live session, opening a closed surface or url (opened: true). Answers the picture inline (to 2.75 MB), its path, pixel size; extension_dom_snapshot reads it as text. Safari: pages only. Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `browser` | string | no |  | Session browser if several run. |
| `context` | "page" \| "window" \| "popup" \| "options" \| "side-panel" \| "devtools" \| "newtab" \| "history" \| "bookmarks" | no | `"page"` | page: tab by url; window: browser frame, popup (macOS); else that surface (devtools: retry if unanswered). |
| `url` | string | no |  | page: tab url substring. |
| `targetId` | string | no |  | Page targetId (extension_open, listTargets); wins over url. |
| `width` | number | no |  | Viewport width (CSS px). |
| `height` | number | no |  | Viewport height (CSS px). |
| `deviceScaleFactor` | number | no |  | Pixel ratio, 0.5 to 4. |
| `store` | "chrome" \| "firefox" \| "edge" \| "safari" \| "all" | no |  | Store listing size, for extension_submit sync-listing; an open popup or side panel joins the url page. |
| `browserCapture` | boolean | no |  | Capture for extension_publish sync-captures. |
| `path` | string | no |  | A .png or folder/ under projectPath or an MCP root. |
| `timeout` | number | no |  | Timeout ms (default 30000; Firefox 10000; debug port 15000). |

## extension_shares_manage

Create or extend an emulator preview link, or revoke a preview or build link; extension_shares_read lists them, extension_publish and extension_preview_web make them. Hosted acts may need approval (extension_approvals_request).

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `kind` | "build-link" \| "preview" \| "both" | no | `"both"` | revoke: build-link, preview or both. |
| `tokenId` | string | no |  | revoke: a build link's tokenId. |
| `links` | array of string | no |  | revoke: several, ids or URLs. |
| `action` | "create" \| "extend" \| "revoke" | no | `"create"` | create: share a build; extend: add days; revoke: for good. |
| `buildId` | string | no |  | create: build commit sha. |
| `browser` | string | no |  | create: browser (default chrome). |
| `artifactId` | string | no |  | The share's gen_... id. |
| `url` | string | no |  | Or any of its URLs. |
| `expiresInDays` | integer | no |  | Days from now (create, extend). |
| `approvalId` | string | no |  | The approved apr_ id, when the act needs one. |
| `projectPath` | string | no |  | Project root. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_shares_read

List a project's emulator preview links and build links on extension.dev. Answers each link and its status; extension_shares_manage creates and revokes, extension_publish makes build links.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `kind` | "build-link" \| "preview" \| "both" | no | `"both"` | build-link (extension_publish links), preview (emulator links) or both. |
| `action` | "list" | no | `"list"` | list: the project's links and their status. |
| `projectPath` | string | no |  | Project root. |
| `status` | "all" \| "live" | no | `"all"` | list: all links, or live for only those still open. |
| `limit` | number | no |  | 1 to 200 (default 100). |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_source_read

Read the source a project stores on extension.dev. Answers each file's path, size and sha256 and the treeSha; with paths, their contents; with versions, the kept trees; with to, it pulls the whole tree into a new or empty folder on this machine. extension_source_write sends changes back.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `paths` | array of string | no |  | Up to 50 relative paths to read. |
| `versions` | boolean | no |  | List the kept versions instead. |
| `to` | string | no |  | New or empty folder to pull the tree into. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_source_write

Change the source a project stores on extension.dev; answers the paths changed and the new treeSha. files adds or replaces, remove deletes, or from sends what a folder on this machine changes. Needs baseTreeSha from extension_source_read. A person approves each change at the hint's link, then call again with project and approvalId. Starts no build.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `files` | array of object | no |  | Files to add or replace. |
| `remove` | array of string | no |  | Stored entries to delete. |
| `from` | string | no |  | Folder to send in place of files and remove. |
| `baseTreeSha` | string | no |  | treeSha the change was made on. |
| `approvalId` | string | no |  | Once approved; alone, it writes the approved tree. |
| `restoreVersionId` | string | no |  | A kept version to put back. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_start

Run the PRODUCTION build in a browser, as users get it; no hot reload or extension_logs_read. Bridge verbs need allowControl:true: extension_open acts inside this session, the readers read it (Extension.js 4.1.34 or later; older is refused as engine-unsupported). Pick extension_dev while editing. extension_reload reloads, extension_wait follows wait:false, extension_stop ends. Answers its ports.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Folder with manifest.json or package.json. |
| `browser` | "chrome" \| "chromium" \| "edge" \| "brave" \| "opera" \| "vivaldi" \| "yandex" \| "firefox" \| "waterfox" \| "librewolf" \| "zen" \| "floorp" \| "chromium-based" \| "gecko-based" \| "firefox-based" | no | `"chrome"` | Target browser; *-based pairs with chromiumBinary or geckoBinary. |
| `build` | boolean | no | `true` | false: launch the existing dist. |
| `polyfill` | boolean | no | `false` | Cross-browser polyfill. |
| `port` | number | no |  | Engine --port; unused here. |
| `noBrowser` | boolean | no | `false` | Build only; the process ends with the build. |
| `allowControl` | boolean | no | `false` | Control channel for the bridge verbs. |
| `allowEval` | boolean | no | `false` | Enable extension_eval; implies allowControl. |
| `outputPath` | string | no |  | Unpacked directory to launch as is. |
| `replace` | boolean | no | `false` | Replace this project's session; else refused. |
| `isolated` | boolean | no | `false` | Throwaway headless run in a temp folder (4.1.36+); later calls and extension_stop use value.isolated.projectPath. |
| `wait` | boolean | no | `true` | Wait up to 45s; false: call extension_wait. |
| `idleMinutes` | number | no |  | Minutes idle before it ends; 0 never; default 30 headless. |
| `profile` | string | no |  | Kept profile folder; "false": the real one. |
| `startingUrl` | string | no |  | URL opened on launch. |
| `chromiumBinary` | string | no |  | Chromium binary; browser still names the target family. |
| `geckoBinary` | string | no |  | Gecko binary; browser still names the target family. |
| `host` | string | no |  | Bind host (default 127.0.0.1). |
| `publicHost` | string | no |  | Host the browser dials, if not host. |
| `extensions` | array of string | no |  | Extra extensions to load. |
| `headless` | boolean | no |  | false shows a window; omitted, the env decides. |
| `grantPermissions` | array of "microphone" \| "camera" \| "notifications" \| "geolocation" \| "clipboard" | no |  | Allowed for the extension before launch (Chromium). |

## extension_stop

Stop a dev or start session and its browser. Answers the server and browser pid it ended. extension_dev and extension_start launch sessions, extension_reload reloads one, extension_open and extension_wait need one live.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | no |  | Project root; optional with one live project started here. |
| `browser` | string | no |  | Session browser; default the only live one. |
| `all` | boolean | no | `false` | Stop every session; across projects needs confirm. |
| `confirm` | boolean | no | `false` | With all: confirm the listed stop. |
| `includeOtherServers` | boolean | no | `false` | With all: include other servers' sessions. |

## extension_storage_read

Read extension storage without eval. Answers a key's value, or the whole area as value.items beside value.area; extension_storage_write sets, removes or clears. Needs the control channel (on by default). Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `action` | "get" | no | `"get"` | get: a key, or the whole area with no key. |
| `area` | "local" \| "sync" \| "session" \| "managed" | no | `"local"` | local (this device), sync (the browser account), session (until restart) or managed (policy, read-only). |
| `key` | string | no |  | Key to read. |
| `observe` | boolean \| string | no | `false` | true adds value.observation (settled controls, text); a surface name picks one. |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms (default 30000; Firefox 10000; debug port 15000). |

## extension_storage_write

Write extension storage without eval. Answers the area read back; extension_storage_read reads. Needs the control channel (on by default). Needs a running session; extension_dev starts one.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Project root of an extension_dev, extension_start or hand-run CLI session. |
| `action` | "set" \| "remove" \| "clear" | no | `"set"` | set: one key; remove: key(s); clear: all. |
| `area` | "local" \| "sync" \| "session" | no | `"local"` | local (this device), sync (the browser account) or session (until restart). |
| `key` | string \| array | no |  | Key, or keys to remove. |
| `confirm` | boolean | no |  | clear needs true. |
| `value` | string \| number \| boolean \| object \| array \| null | no |  | Value to set; null or "": use valueJson. |
| `valueJson` | string | no |  | Value as JSON text; not with value. |
| `observe` | boolean \| string | no | `false` | true adds value.observation (settled controls, text); a surface name picks one. |
| `browser` | string | no |  | Session browser if several run. |
| `timeout` | number | no |  | Timeout ms (default 30000; Firefox 10000; debug port 15000). |

## extension_submission_read

Read store state. Answers preflight, status or a dry run; extension_approvals_request asks approvals; extension_submit runs them.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "preflight" \| "status" \| "dry-run" \| "reason" | no | `"preflight"` | preflight: what each store still needs; status: each store's verdict; dry-run: buildSha's store send rehearsed; reason: a rejection's store words, owner-approved. |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `browsers` | array of "chrome" \| "firefox" \| "edge" \| "safari" | no |  | The stores to read; without it, Chrome alone, and no other store is in the answer. |
| `buildSha` | string | no |  | A completed build's sha (extension_builds_read). |
| `version` | string | no |  | Label; default: manifest version. |
| `projectPath` | string | no |  | Folder with manifest.json or package.json. |
| `approvalId` | string | no |  | reason, once approved. |
| `detail` | boolean \| array | no |  | true or ["chrome"]: full readiness rows. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |
| `field` | string | no |  | preflight, one store: one STORE.md field, as chrome.summary. |

## extension_submit

Submit an extension.dev build to the stores. A call without approvalId, or extension_approvals_request, asks an owner to approve that exact act; the call carrying it runs it, every time; extension_release_read answers reviews, extension_release_promote channels. Uploads land least public (Chrome and Edge drafts, Firefox unlisted, Safari TestFlight) unless a saved store mode says otherwise. Asked to undo a store update, offer to rebuild the earlier source as a higher version with the usual approvals; it is a new version, not an undo. Taking an extension off the Chrome Web Store is done in Chrome's own developer dashboard; extension.dev cannot do it, so give no link and no steps.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "submit" \| "sync-listing" \| "patch-listing" \| "cancel" \| "rollout" \| "release" \| "publish" \| "review" \| "configure-store" \| "connect" \| "first-submission" \| "accept-agreement" \| "mint-signing" \| "listing-visibility" | no | `"submit"` | Without approvalId: the approval link, or a client showing it holds the call until approved; extension_submission_read answers 'preflight', 'status'. submit: buildSha to the stores. sync-listing: listing from STORE.md. patch-listing: named fields. publish (alias review): draft to review. release (Safari): approved version on sale. cancel: withdraw from review. rollout: Chrome rollout. connect: key-entry page. first-submission: first listing. mint-signing (Safari): signing assets. listing-visibility: hidden. |
| `project` | string | no |  | Stored '{workspace}/{project}' login, if several. |
| `workspace` | string | no |  | connect: a workspace's shared account. |
| `browsers` | array of "chrome" \| "firefox" \| "edge" \| "safari" | no |  | Stores; submit, publish, sync-listing take several per approval. |
| `buildSha` | string | no |  | A completed build's sha (extension_builds_read). |
| `version` | string | no |  | Label; default: manifest version. |
| `dryRun` | boolean | no |  | Omitted: submit dry runs, other actions run. true sends nothing (sync-listing: what it would write). false submits and stops at the draft under the default modes. |
| `projectPath` | string | no |  | sync-listing: project root, never uploaded. |
| `approvalId` | string | no |  | Once approved, same arguments; a real submission needs a workspace owner's approval every time. |
| `screenshots` | array of string | no |  | sync-listing: PNGs in projectPath. |
| `useBuild` | string | no |  | sync-listing: build sha for icons. |
| `listing` | object | no |  | patch-listing fields. |
| `detail` | boolean \| array | no |  | true or ["chrome"]: full readiness rows. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |
| `store` | "chrome" \| "firefox" \| "edge" \| "safari" | no |  | cancel, rollout, release, configure-store: one store. |
| `storeSettings` | object | no |  | configure-store: only what changes; publishing modes ask approval; Safari release mode: STORE.md `- Release:`; TestFlight contact: betaReviewContactName, Email, Phone. |
| `submissionId` | string | no |  | cancel, publish, release: submission; default newest. |
| `buildNumber` | integer | no |  | Safari publish, release: build number; default newest. |
| `deployPercentage` | number | no |  | rollout: new user share, 1-100. |
| `hidden` | boolean | no |  | true hides Firefox's listing, false shows it, omitted reads. |
| `connectSession` | string | no |  | connect: value.connectSession to wait on. |
| `replace` | boolean | no |  | connect: replaces a working key; first-submission: refills a stopped or done fill. |
| `waitSeconds` | number | no |  | Seconds to wait for the result (with approvalId, the approval), 0 to 600 (omitted: 180, no wait for the approval; connect, first-submission: 0; a guided connect: 180); hosted waits at most 45 and warns. |

## extension_templates_read

Browse the template catalog or read a template's files. Answers slugs with surfaces and framework, or file contents; extension_create makes a project from one, extension_feature_plan plans a surface, extension_project_create puts a folder on extension.dev. Slugs: 'javascript' (plain), 'typescript', shadcn 'sidebar-shadcn'; AI templates tag 'ai'.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "list" \| "source" | no | `"list"` | list searches; source reads one template's files. |
| `slug` | string | no |  | source: the template, e.g. 'content'. |
| `files` | array of string | no |  | source: paths to read; omit for the listing. |
| `query` | string | no |  | list: keywords or a natural phrase. |
| `surface` | "content" \| "sidebar" \| "newtab" \| "background" | no |  | list: surface; for a popup use query:'action'. |
| `surfaceMatch` | "any" \| "only" | no |  | list: 'only' keeps templates whose sole surface is surface, e.g. background-only. |
| `framework` | "react" \| "vue" \| "svelte" \| "preact" \| "" | no |  | list: UI framework; empty string is vanilla. |
| `tags` | array of string | no |  | list: tags, e.g. ['ai']. |
| `featured` | boolean | no |  | list: featured only. |
| `include` | array of "details" \| "urls" | no |  | list: details adds tags, difficulty, featured, useCases; urls adds repositoryUrl, catalogUrl, downloads. |
| `offset` | integer | no |  | list: a cut answer's nextOffset. |

## extension_theme_verify

Verify a Chrome or Firefox theme manifest. Answers the colors the browser paints, the keys it drops, colors a live session applied and what a person checks; extension_manifest_validate covers extension manifests.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `manifest` | object | no |  | Theme manifest object; or manifestPath. |
| `manifestPath` | string | no |  | Path to a theme manifest.json. |
| `browser` | "chrome" \| "firefox" | no |  | Default: from the manifest. |
| `themeEditorUrl` | string | no |  | share.themeEditorUrl from extension_preview_web share:true; named in the check left for a person. |
| `sendBack` | string | no |  | Theme editor send-back link or gen_ id: verifies it merged into manifest (pass it to keep name, version); answers files to write. |
| `takeIcons` | boolean | no | `false` | Takes the sent-back theme's icons; ask the person first. |

## extension_try

Run a published extension.dev build in a fresh local profile, no install. Answers the opened page, a screenshot and the sites and permissions it can reach; extension_dev runs a local project.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `project` | string | yes |  | Published "{workspace}/{project}". |
| `version` | string | no |  | Version or build sha; default newest. |
| `browser` | string | no | `"chrome"` | chrome, edge or firefox; safari is refused. |
| `url` | string | no |  | http(s) page to open. |
| `headless` | boolean | no | `true` | false opens a usable window. |
| `action` | "run" \| "close" | no | `"run"` | run launches; close ends this project's tries. |
| `idleMinutes` | number | no |  | Minutes idle before it ends; 0 never; default 30. |

## extension_wait

Wait for a session to be ready, or for the next rebuild. Needed only after wait:false, a ready.status not "ready", or noBrowser from extension_dev or extension_start. Answers port, controlPort and cdpPort or rdpPort. extension_reload reloads, extension_open shows a surface, extension_stop ends.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `projectPath` | string | yes |  | Folder with manifest.json or package.json. |
| `browser` | string | no |  | Session browser if several run. |
| `timeoutMs` | number | no | `45000` | Wait budget in ms, clamped 1000-50000; on starting, call again. |
| `timeout` | number | no |  | Deprecated alias of timeoutMs. |
| `for` | "ready" \| "rebuild" | no | `"ready"` | rebuild: the next compile and reload after an edit. |
| `since` | string | no |  | rebuild: ISO time a compile must follow. |

## extension_workspace_configure

Change or delete a project: settings, visibility, environment. configure-project sets displayName; rename-slug renames, old URLs redirect; workspace slugs are fixed. Approval: delete-project, rename-slug, public visibility or liveChannel. extension_workspace_read reads.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "set-visibility" \| "configure-project" \| "rename-slug" \| "set-environment" \| "delete-project" | no | `"set-visibility"` | The change to make. |
| `visibility` | "private" \| "public" | no |  | private: plain call under the owner's own token; public: approve page. |
| `settings` | object | no |  | configure-project: changed fields (displayName, description, url, supportUrl, branch, rootDirectory, workspaceRoot, buildPullRequests, ignoredBranches, runWhatsNew, runExtensionExecutables, pullRequestComments, commitComments, autoCreateGitHubRelease, liveChannel); displayName renames the project. |
| `repo` | string | no |  | configure-project: each project of owner/name; written on confirm. |
| `slug` | string | no |  | rename-slug: the new slug. |
| `variables` | array of object | no |  | set-environment: build variables to set. |
| `remove` | array of object | no |  | set-environment: variables to delete; two or more take confirm. |
| `confirm` | boolean | no | `false` | true deletes several items or writes a repo. |
| `approvalId` | string | no |  | set-visibility public, rename-slug, delete-project. |
| `workspace` | string | no |  | Slug. |
| `project` | string | no |  | The project to change. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_workspace_create

Create a missing extension.dev workspace, before extension_project_create; the personal workspace always exists. The first call answers a code and URL, and whoever approves becomes its owner; resume with deviceCode and waitSeconds.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `workspace` | string | yes |  | New slug (lowercase, digits, hyphens); your personal one exists. |
| `displayName` | string | no |  | Human name (default the slug). |
| `description` | string | no |  | Short description. |
| `developerUrl` | string | no |  | Public URL. |
| `deviceCode` | string | no |  | Resume token. |
| `waitSeconds` | number | no |  | With deviceCode, seconds the call blocks for approval (0 to 900); pass 60 to 90 and call again with the same deviceCode while pending, since many clients end a call at 2m. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## extension_workspace_read

Read the extension.dev workspace. Answers the sections asked; extension_workspace_configure changes settings, visibility and environment.

| input | type | required | default | description |
| --- | --- | --- | --- | --- |
| `action` | "info" \| "projects" \| "usage" \| "settings" | no | `"info"` | The section to answer. |
| `include` | array of "team" \| "members" \| "tokens" \| "apps" \| "activity" \| "environment" \| "storeAccounts" | no |  | Extra read-only sections to answer with the workspace. |
| `workspace` | string | no |  | Slug. |
| `project` | string | no |  | Stored login; for settings, the project. |
| `api` | string | no |  | API URL (EXTENSION_DEV_API_URL, else extension.dev). |

## Old names

These names are not listed. A call to one still answers, with a warning that names the tools it became.

| old name | now |
| --- | --- |
| `extension_add_feature` | `extension_feature_plan` |
| `extension_approvals` | `extension_approvals_read`, `extension_approvals_revoke` |
| `extension_auth` | `extension_auth_read`, `extension_auth_login` |
| `extension_browsers` | `extension_browsers_read`, `extension_browsers_install` |
| `extension_builds` | `extension_builds_read`, `extension_builds_download` |
| `extension_element` | `extension_element_read`, `extension_element_act` |
| `extension_list_extensions` | `extension_installed_read` |
| `extension_logs` | `extension_logs_read` |
| `extension_network` | `extension_network_read`, `extension_network_stub` |
| `extension_release_status` | `extension_release_read` |
| `extension_shares` | `extension_shares_read`, `extension_shares_manage` |
| `extension_storage` | `extension_storage_read`, `extension_storage_write` |
| `extension_submit_check` | `extension_approvals_request` |
| `extension_submit_read` | `extension_submission_read` |
| `extension_templates` | `extension_templates_read` |
| `extension_workspace` | `extension_workspace_read`, `extension_workspace_configure` |

