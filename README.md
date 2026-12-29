[npm-version-image]: https://img.shields.io/npm/v/%40extension.dev%2Fmcp.svg?labelColor=f4f4f5&color=1c1c1e
[npm-version-url]: https://www.npmjs.com/package/@extension.dev/mcp
[npm-downloads-image]: https://img.shields.io/npm/dm/%40extension.dev%2Fmcp.svg?labelColor=f4f4f5&color=1c1c1e
[npm-downloads-url]: https://www.npmjs.com/package/@extension.dev/mcp
[glama-image]: https://glama.ai/mcp/servers/extensiondev/mcp/badges/score.svg
[glama-url]: https://glama.ai/mcp/servers/extensiondev/mcp
[hosted-image]: https://img.shields.io/badge/Hosted_server-mcp.extension.dev%2Fmcp-1c1c1e?labelColor=f4f4f5
[hosted-url]: https://docs.extension.dev/tools/mcp/clients

[![Version][npm-version-image]][npm-version-url] [![Downloads][npm-downloads-image]][npm-downloads-url] [![Hosted server][hosted-image]][hosted-url] [![Glama][glama-image]][glama-url]

# extension.dev

> Build, run, debug, test and ship Chrome, Firefox, Edge and Safari extensions from your AI agent.

<img alt="Chrome, Edge, Firefox and Safari" align="right" src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/browsers.svg" width="34%" />

extension.dev is the MCP server for building browser extensions in Claude Code, Grok Build, VS Code, Codex, Antigravity and any MCP client. Your agent creates an extension, runs it, proves it works and ships it to four stores.

[Documentation](https://docs.extension.dev/tools/mcp) · [Tools](#tools) · [Skill](https://www.npmjs.com/package/@extension.dev/skill) · [Changelog](CHANGELOG.md) · [Troubleshooting](#troubleshooting) · [Discord](https://discord.gg/BRqbPDfPxb)

## Install

<!-- setup:start (generated from src/clients, run pnpm readme:clients) -->

**No install:** add `https://mcp.extension.dev/mcp` to any client that takes a remote MCP server and sign in to extension.dev when it asks. It works on your extension.dev projects, builds and releases, not on files on your machine.

**Local server**, which also builds, runs and inspects the extension on your machine:

```bash
claude mcp add extension-dev -- npx -y @extension.dev/mcp@latest --features=local,platform
```

Or install the `extension-dev` plugin, the MCP server pinned to one published version plus the `browser-extension` skill, in one step:

```
/plugin marketplace add extensiondev/skill
/plugin install extension-dev@extensiondev
```

One click installs either server in these clients:

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Client | Hosted server | Local server |
| --- | --- | --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/cursor-dark.svg"><img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/cursor-light.svg" width="24" height="24" alt=""></picture> | **Grok Build** | [![Hosted server in Grok Build](https://img.shields.io/badge/Hosted-Grok_Build-1c1c1e?style=flat-square&labelColor=f4f4f5)](https://cursor.com/en/install-mcp?name=extension-dev&config=eyJ1cmwiOiJodHRwczovL21jcC5leHRlbnNpb24uZGV2L21jcCJ9) | [![Install in Grok Build](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=extension-dev&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBleHRlbnNpb24uZGV2L21jcEBsYXRlc3QiLCItLWZlYXR1cmVzPWxvY2FsLHBsYXRmb3JtIl19) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/vscode.svg" width="24" height="24" alt=""> | **VS Code** | [![Hosted server in VS Code](https://img.shields.io/badge/Hosted-VS_Code-1c1c1e?style=flat-square&labelColor=f4f4f5)](https://insiders.vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%7B%22name%22%3A%22extension-dev%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fmcp.extension.dev%2Fmcp%22%7D) | [![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%7B%22name%22%3A%22extension-dev%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40extension.dev%2Fmcp%40latest%22%2C%22--features%3Dlocal%2Cplatform%22%5D%7D) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/kiro.svg" width="24" height="24" alt=""> | **Kiro** | [![Hosted server in Kiro](https://img.shields.io/badge/Hosted-Kiro-1c1c1e?style=flat-square&labelColor=f4f4f5)](https://kiro.dev/launch/mcp/add?name=extension-dev&config=%7B%22url%22%3A%22https%3A%2F%2Fmcp.extension.dev%2Fmcp%22%2C%22disabled%22%3Afalse%2C%22autoApprove%22%3A%5B%5D%7D) | [![Add to Kiro](https://kiro.dev/images/add-to-kiro.svg)](https://kiro.dev/launch/mcp/add?name=extension-dev&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40extension.dev%2Fmcp%40latest%22%2C%22--features%3Dlocal%2Cplatform%22%5D%2C%22disabled%22%3Afalse%2C%22autoApprove%22%3A%5B%5D%7D) |

Other clients take the same server as `.mcp.json`; every client's block, with a local-only form and the hosted server's, is on [Install in your client](https://docs.extension.dev/tools/mcp/clients).

```json
{
  "mcpServers": {
    "extension-dev": {
      "command": "npx",
      "args": [
        "-y",
        "@extension.dev/mcp@latest",
        "--features=local,platform"
      ]
    }
  }
}
```

<!-- setup:end -->

The local tools need no account; the platform tools, on with `--features=local,platform`, ask for a login the first time they reach extension.dev. Add `extras` (`--features=local,platform,extras`) to list `extension_theme_verify`, `extension_network_read` and `extension_network_stub`.

## Your first prompt

**Build it and prove it works**

> Create a Chrome and Firefox extension that highlights external links, run it, and prove the content script injected.

The agent scaffolds from a template, starts the dev session, a browser opens with the extension loaded, and `extension_assert` answers with a verdict instead of a guess.

**Then ship it**

> Submit this build to the Chrome Web Store and Firefox Add-ons as a dry run and tell me what is missing.

`extension_submit` defaults to a dry run, so nothing goes into review until a workspace owner approves the real submit.

## Ship to four stores

<p align="center"><img alt="Chrome Web Store" src="https://media.extension.land/logos/stores/chrome-web-store.png" width="64"> &nbsp; <img alt="Firefox Add-ons" src="https://media.extension.land/logos/stores/firefox-addons.png" width="64"> &nbsp; <img alt="Edge Add-ons" src="https://media.extension.land/logos/stores/microsoft-edge-addons.svg" width="64"> &nbsp; <img alt="App Store" src="https://media.extension.land/logos/stores/app-store.svg" width="64"></p>

`extension_submit` sends a built extension into review at the four stores through extension.dev, which holds your store credentials. It defaults to a dry run, and a real submit waits for a workspace owner to approve that exact act on extension.dev: the server never submits or publishes on its own. Reaching the App Store needs no Mac: the Safari lane signs with keys the platform holds encrypted at rest, under the same approval.

`extension_listing_save` saves the Chrome, Edge and Firefox listing text extension.dev holds, such as a description or categories, after a workspace owner approves the exact fields; a store gets it only when `extension_submit` sends a build. Safari's listing text goes on to App Store Connect when saved, so it is saved with `extension_submit {action: "patch-listing", browsers: ["safari"]}`.

The platform tools need a login once. You approve a code at [extension.dev/device](https://www.extension.dev/device); the project-scoped token stays on this machine, is never returned to the agent, and its answer states when the login ends. No project yet? Request access at [extension.dev](https://extension.dev).

```bash
npx -y @extension.dev/mcp@latest login --project <workspace>/<project>
```

Details under [Platform tools](https://docs.extension.dev/tools/mcp/platform).

## Watch it work

[![Asked to run the extension, the agent starts the dev session and Chrome opens with it loaded, from a real Claude Code session](https://media.extension.land/video/extension-dev/mcp/run.gif)](https://docs.extension.dev/tools/mcp/dev)

## What it does

Extensions fail silently, with content scripts that never inject and panels that never open, so these tools give the agent eyes on the live browser.

- **Ship**: validate the manifest cross-browser, build, share a preview, promote, submit
- **Scaffold** from 40+ [templates](https://templates.extension.dev), or add a popup, sidebar or content script
- **Run** the dev server with HMR in [every browser below](#browsers)
- **See** the live DOM, logs from every context, `chrome.storage`, the loaded extensions
- **Act**: evaluate code in any context, trigger the action button and commands, reload
- **Test**: `extension_assert` answers `pass`, `fail` or `inconclusive`, the last naming the evidence that would settle it

Every engine command runs the project's own engine when it has one, else the version this server pins ([Engine pinning](https://docs.extension.dev/tools/mcp#engine-pinning-for-scaffolds)).

## Supported AI agents

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Works in | How it connects |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/claude.svg" width="24" height="24" alt=""> | **Claude Code** | `claude mcp add` or the `extension-dev` plugin, [Install](#install) |
| <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/cursor-dark.svg"><img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/cursor-light.svg" width="24" height="24" alt=""></picture> | **Grok Build** | One-click link, [Install](#install) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/vscode.svg" width="24" height="24" alt=""> | **VS Code** | One-click link for Copilot agent mode, [Install](#install) |
| <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/openai-dark.svg"><img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/openai-light.svg" width="24" height="24" alt=""></picture> | **Codex** | `codex mcp add` or `~/.codex/config.toml`, [Install in your client](https://docs.extension.dev/tools/mcp/clients) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/antigravity.svg" width="24" height="24" alt=""> | **Antigravity** | `~/.gemini/config/mcp_config.json`, [Install in your client](https://docs.extension.dev/tools/mcp/clients) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/kiro.svg" width="24" height="24" alt=""> | **Kiro** | One-click link or `.kiro/settings/mcp.json`, [Install](#install) |
| <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/openai-dark.svg"><img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/openai-light.svg" width="24" height="24" alt=""></picture> | **ChatGPT** | The [hosted server](#hosted-server): on chatgpt.com/plugins, Add custom MCP server with the URL `https://mcp.extension.dev/mcp` and OAuth, then sign in. Custom server, not in OpenAI's directory yet |
| <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/devin-dark.svg"><img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/devin.svg" width="24" height="24" alt=""></picture> | **Devin Desktop** | `devin mcp add` or `~/.config/devin/mcp_config.json`, [Install in your client](https://docs.extension.dev/tools/mcp/clients) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/goose.svg" width="24" height="24" alt=""> | **goose** | The same `.mcp.json` block, [Install in your client](https://docs.extension.dev/tools/mcp/clients) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/opencode.svg" width="24" height="24" alt=""> | **OpenCode** | The same `.mcp.json` block, [Install in your client](https://docs.extension.dev/tools/mcp/clients) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/amp.svg" width="24" height="24" alt=""> | **Amp** | The same `.mcp.json` block, [Install in your client](https://docs.extension.dev/tools/mcp/clients) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/android-studio.svg" width="24" height="24" alt=""> | **Android Studio** | The [hosted server](#hosted-server), [Install in your client](https://docs.extension.dev/tools/mcp/clients) |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/gemini.svg" width="24" height="24" alt=""> | **Gemini CLI** | The block's `mcpServers` entry in `~/.gemini/settings.json`<br>Antigravity CLI replaced it for unpaid and Google One accounts on June 18, 2026 |

Any other MCP client takes the same `.mcp.json` block.

## Supported frameworks

| &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Build a browser extension with | Ask your agent |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/react.svg" width="24" height="24" alt=""> | **React** (2 templates) | "Create a React side panel extension and run it in Chrome" |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/preact.svg" width="24" height="24" alt=""> | **Preact** (1 template) | "Build a Preact new tab page and test it in Firefox" |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/vue.svg" width="24" height="24" alt=""> | **Vue** (1 template) | "Make a Vue popup that saves notes to chrome.storage" |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/svelte.svg" width="24" height="24" alt=""> | **Svelte** (1 template) | "Scaffold a Svelte content script that highlights links" |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/typescript.svg" width="24" height="24" alt=""> | **TypeScript** (1 template) | "Start a TypeScript DevTools panel and run it in Edge" |
| <img src="https://raw.githubusercontent.com/extensiondev/mcp/main/docs/logos/javascript.svg" width="24" height="24" alt=""> | **JavaScript** (10 templates) | "Add a popup to my plain JavaScript extension and ship it to Edge" |

Every template builds for Chrome, Edge and Firefox, and the same project ships to Safari through the [App Store lane](https://docs.extension.dev/tools/mcp/safari).

## Requirements

- Node 22.12 or later.
- A Chromium or Firefox browser, or `extension_browsers_install` installs one.
- macOS with Xcode only for a local Safari session; the App Store lane needs no Mac.
- An extension.dev login only for the platform tools.

## Browsers

<p align="center"><img alt="Google Chrome" src="https://media.extension.land/logos/browsers/chrome.svg" width="56"> &nbsp; <img alt="Chromium" src="https://media.extension.land/logos/browsers/chromium.svg" width="56"> &nbsp; <img alt="Microsoft Edge" src="https://media.extension.land/logos/browsers/edge.svg" width="56"> &nbsp; <img alt="Brave" src="https://media.extension.land/logos/browsers/brave.svg" width="56"> &nbsp; <img alt="Opera" src="https://media.extension.land/logos/browsers/opera.svg" width="56"> &nbsp; <img alt="Mozilla Firefox" src="https://media.extension.land/logos/browsers/firefox.svg" width="56"> &nbsp; <img alt="Apple Safari" src="https://media.extension.land/logos/browsers/safari.svg" width="56"></p>

`extension_dev` opens the extension in the browser you name. The Chromium family and Firefox get HMR, control, eval, inspect and assert, and so does any Chromium or Gecko binary by path. On macOS with Xcode, `browser: "safari"` builds the app, opens it, reloads it on every save and streams its logs; no eval, no `extension_inspect`, limits under [Safari](https://docs.extension.dev/tools/mcp/safari).

## Security

- **Local by default.** Every local tool runs on your machine. The control channel (`extension_storage_read`, `extension_storage_write`, `extension_reload`, `extension_open`, `extension_dom_snapshot`) is same machine, same user, on unless `extension_dev` is called with `allowControl: false`.
- **The eval gate.** `extension_eval` stays off until `extension_dev` is called with `allowEval: true`. A session never grows a gate on a second call: call `extension_dev` again with `replace: true` ([Session gates](https://docs.extension.dev/tools/mcp#session-gates)).

  <details><summary>Input that needs no gate</summary>

  `extension_element_act` clicks and fills one element and sends trusted mouse and keyboard input (move, press, release, type, key, scroll) that pages read as `isTrusted: true`, over the debug port with no gate, since it runs no caller code; `extension_element_read` reads one element's text or waits until it is visible.

  </details>

- **What leaves the machine.** Nothing until you ask, and [docs/network.json](docs/network.json) lists every host, what each receives and how to turn it off. A platform tool is answered by extension.dev's hosted lane at `mcp.extension.dev`, which gets a credential that lasts ten minutes, never the login. `--no-ship` refuses every call that puts something in front of other people.

  <details><summary>The full list</summary>

  Nothing until you ask. Of the local tools, `extension_docs_search` sends the query text to www.extension.dev with no login and reads the first matching page from extension.js.org or docs.extension.dev, the template tools read the catalog at registry.extension.land and the template files at raw.githubusercontent.com, api.github.com, codeload.github.com and github.com, and `extension_browsers_install` downloads a browser. A platform tool is answered by extension.dev's hosted lane at `mcp.extension.dev`: this server exchanges the stored login at www.extension.dev for a credential that lasts ten minutes and sends the lane that credential, the tool's arguments and the project ref, never the login, a file path or the `api` override. A store check or a listing sync also sends what it read from the project (the text of `STORE.md`, the manifest's name and description in each `_locales` language, the icon and screenshot sizes and digests, the git HEAD); a listing image is uploaded to www.extension.dev only when the listing write needs it. A shared preview uploads the build it just made, a project created from a folder uploads that folder, a capture sync uploads the capture files, and a login stores a project-scoped token locally. Signing in and out, a create and its device approval, a preview, a build download, a capture sync and a share create run on this machine. `--no-ship` refuses every call that puts something in front of other people.

  </details>

- **Approvals stay human.** A real submit, a channel promotion, a public visibility or channel, a slug rename and a share revoke are asked for by the act tool's own call with no `approvalId` (or ahead of time with `extension_approvals_request`), which answers `approval-required` with the approval link; a workspace owner approves the exact act on extension.dev, the act tool is called with the returned `approvalId`, and the server never approves anything itself. `extension_approvals_request` asks for the approval and runs nothing, annotated non-destructive; `extension_submit` and the other act tools run only the call that carries the approved id, annotated destructive.
- **Untrusted text** from pages, extensions and projects comes back inside an `<untrusted-data-ID>` fence, and every tool carries MCP annotations.
- **Report a vulnerability.** Use [private vulnerability reporting](https://github.com/extensiondev/mcp/security/advisories/new) on this repository, not a public issue. It reaches the maintainer directly.

## Telemetry

`extension_create` sends one `draft_seeded` event to `us.i.posthog.com` after a scaffold (template slug, source and commit, a random per-process id, never a path or a name), and the platform tools send a per-install id header. `EXTENSION_DEV_NO_TELEMETRY=1` or `DO_NOT_TRACK=1` stops both ([payload](https://docs.extension.dev/tools/mcp/flags#how-it-works)).

## Hosted server

`https://mcp.extension.dev/mcp` serves the platform over Streamable HTTP: a client connects with the URL alone and signs in at www.extension.dev through OAuth. It creates a project from a template, reads and writes its source and builds it, runs it in a real browser session in the cloud, follows builds and releases, and publishes, submits to the stores and shares build links, each of those three approved by a person. The [hosted tool list](https://docs.extension.dev/tools/mcp#hosted-server) is generated from what the server has switched on, and every hosted answer's `value.reach` says the same. Work on the files on your machine stays on the stdio server, which reaches the hosted tools too. Both register under the name `extension-dev`, so add the local server or the hosted one to a given client, not both. ChatGPT and Android Studio, which start no local server, connect this way only.

The hosted server lists the same four [prompts](#prompts-and-resources), with steps for a project stored on extension.dev: each takes `project` in place of `projectPath`, and a prompt is listed only when the server serves every tool it names. Of the documents it serves `extension-dev://reference/store-md` alone, and no skill.

```bash
claude mcp add --transport http extension-dev https://mcp.extension.dev/mcp
```

Every other client's hosted block is on [Install in your client](https://docs.extension.dev/tools/mcp/clients).

## Flags

| Flag | Same as | Effect |
| --- | --- | --- |
| `--features=<groups>` | `EXTENSION_DEV_FEATURES` | Tool groups, `local,platform` by default |
| `--no-ship` | `EXTENSION_DEV_NO_SHIP=1` | Refuses publishing and sharing |
| `--project=<workspace>/<project>` | `EXTENSION_DEV_PROJECT` | Refuses other projects |

A start with no flag lists the local and the platform tools, and `--features=local` lists the local tools alone; `extras`, off unless named, adds the theme check and the network stubs; a group named alone lists only its tools. `--no-ship` refuses publish, promote, a real submit, a store act (the listing sync included), a shared preview, and a share create or revoke.

| Environment variable | Effect |
| --- | --- |
| `EXTENSION_DEV_TOKEN` | An [access token](https://docs.extension.dev/tools/access-tokens) for CI, in place of the device login |
| `EXTENSION_DEV_NO_AUTO_OPEN=1` | Never opens the approval page in the default browser |
| `EXTENSION_DEV_NO_SKILL=1` | Serves no `browser-extension` skill, for a client with the plugin |
| `EXTENSION_DEV_NO_TELEMETRY=1` | Turns off the `draft_seeded` event and the per-install id header |
| `DO_NOT_TRACK=1` | Same as `EXTENSION_DEV_NO_TELEMETRY=1` |
| `EXTENSION_MCP_CLI_VERSION` | Engine version for a project with none, this release's pin by default |
| `EXTENSION_MCP_ENGINE_DIR` | Runs every engine command from a compiled engine checkout |
| `EXTENSION_MCP_ENGINE_BIN` | Runs every engine command from one bin file |
| `EXTENSION_DEV_API_URL` | Platform host, `https://www.extension.dev` by default |
| `EXTENSION_HEADLESS=1` | Every browser headless unless a call passes `headless: false` |
| `EXTENSION_BROWSER_FLAGS` | Extra browser flags; a `--headless` here counts as headless |
| `EXT_BROWSERS_CACHE_DIR` | Folder for the managed browsers, a per-user cache by default |
| `EXTENSION_MCP_SESSION_DIR` | Folder for the running sessions' state, the temp folder by default |
| `EXTENSION_TRY_DIR` | Folder for `extension_try` builds, the temp folder by default |
| `EXTENSION_ISOLATED_DIR` | Folder for isolated runs, the temp folder by default |
| `EXTENSION_KEEP_SOCKET_PROCESS=1` | On Linux, keeps Firefox's socket process with an engine before 4.3.0 |

Internal overrides for development and tests, not for normal use: `EXTENSION_DEV_CONSOLE_URL`, `EXTENSION_DEV_INSPECT_URL`, `EXTENSION_DEV_PREVIEW_URL`, `EXTENSION_DEV_USERLAND_URL`, `EXTENSION_DEV_REGISTRY_URL`, `EXTENSION_DEV_FORWARD_URL`, `EXTENSION_MEDIA_ORIGIN`, `EXTENSION_DEV_POSTHOG_HOST`, `EXTENSION_DEV_POSTHOG_KEY`, `EXTENSION_DEV_POSTHOG_KEY_NONPRODUCTION`, `EXTENSION_TEMPLATES_CATALOG_URL`, `EXTENSION_TEMPLATES_COMMIT`, `EXTENSION_DEV_APPROVAL_GATE`, `EXTENSION_MCP_BUILD_ID`, `EXTENSION_MCP_COMPILED_AT`, `EXTENSION_OUTPUT`, `EXTENSION_CREATE_TEMPLATE_REF`, `EXTENSION_VERBOSITY`, `EXTENSION_DEBUG`, `EXTENSION_AUTHOR_MODE`.

`login`, `logout`, `whoami` and `release promote` run headless; see [Server flags](https://docs.extension.dev/tools/mcp/flags).

## Tools

The local group scaffolds, builds, runs, inspects, drives and asserts; the platform group logs in, shares, promotes, submits, reads builds, releases and approvals, and runs a published build with `extension_try`; the extras group, off unless named, verifies a Chrome theme and stubs network responses. Every tool has a page under the [tool reference](https://docs.extension.dev/tools/mcp#reference), generated from the schema the server registers, with its inputs, whether it only reads, the gate it needs and a prompt that reaches for it.

## Prompts and resources

The server lists four prompts, starting points a client shows in its prompt menu. Each one tells the agent which tools to call, in order, and to call a change done only after seeing it work in a real browser.

| Prompt | Arguments | What it starts |
| --- | --- | --- |
| `create-extension` | `idea`, `browser` (optional) | A new extension from a template, run and proven in a browser |
| `verify-change` | `change`, `projectPath` and `browser` (optional) | A verdict on an edit, read from a live session |
| `debug-extension` | `symptom`, `projectPath` and `browser` (optional) | The cause of a content script, popup or background script that does nothing |
| `prepare-store-submission` | `stores` and `projectPath` (optional) | A store checklist that stops before anything goes to review |

It also serves four read-only documents from its own package, never from your project or the network.

| Resource | What it is |
| --- | --- |
| `extension-dev://reference/tools` | Every tool with its inputs, types and defaults |
| `extension-dev://reference/store-md` | The fields a `STORE.md` may carry |
| `extension-dev://reference/security` | The [Security](#security) section of this file |
| `extension-dev://changelog/current` | The [changelog](CHANGELOG.md) section of the running version |

The server also serves the `browser-extension` skill through the MCP [Skills extension](https://modelcontextprotocol.io/extensions/skills/overview) (`io.modelcontextprotocol/skills`), a copy of [`@extension.dev/skill`](https://www.npmjs.com/package/@extension.dev/skill) the package carries under `bundled/skills`. A client that loads skills from MCP servers lists it as `extension-dev:browser-extension`; any other client sees `skill://browser-extension/SKILL.md` as one more resource and can read its `references/` files beside it. `EXTENSION_DEV_NO_SKILL=1` turns it off; the `extension-dev` plugin, which installs the skill as a file, is the case for it.

## Pair with the skill

This server gives agents hands; [`@extension.dev/skill`](https://www.npmjs.com/package/@extension.dev/skill) gives them judgment: cross-browser rules, silent-failure gotchas, debugging playbooks and the store checklist.

```bash
npx skills add extensiondev/skill
```

## Questions

**How do I publish a Chrome extension from Claude Code or Cursor?**

Add the server with the line under [Install](#install), then ask the agent to submit the build. `extension_submit` defaults to a dry run, and a real submit waits for a workspace owner to approve it on extension.dev.

**Can an AI agent submit to the App Store without a Mac?**

Yes. The Safari lane signs with keys the platform holds encrypted at rest; only a local Safari session needs macOS with Xcode.

**Does it need an account?**

The local tools need none. The platform tools ask for an extension.dev login the first time they reach extension.dev.

## Troubleshooting

Every refusal carries an error code (`error.code`) and a top-level `hint` naming what to change or the next call. The five most common:

- **`E_TOOL_DISABLED`**: the tool's group is off, or the call reaches outside this machine in no-ship mode. Add the group the hint names (`platform` or `extras`) to `--features`, or drop `--no-ship`, in the client's config, then call again.
- **`approval-required`**: have a workspace owner approve the act at the link, then repeat the call with the same arguments and the returned `approvalId`.
- **`E_AUTH_REQUIRED`** or **`E_AUTH_EXPIRED`**: the login has ended. Run `extension_auth_login` (`project: "<workspace>/<project>"`), then call again.
- **`E_NO_SESSION`**: nothing is running. Start `extension_dev`, then `extension_wait` for ready.
- **`extension_eval` refused**: the session started without the gate. Call `extension_dev` again with `allowEval: true` and `replace: true`; reads need no eval.

`extension_doctor` names the broken leg of a session. After a new version lands a tool may answer `E_SERVER_STALE`: run `/mcp`, pick `extension-dev`, and call again. More under [When it fails](https://docs.extension.dev/tools/mcp#when-it-fails).

## Community

Help and feedback on [Discord](https://discord.gg/BRqbPDfPxb); templates at [templates.extension.dev](https://templates.extension.dev); issues at [extensiondev/mcp](https://github.com/extensiondev/mcp/issues).

## Privacy and support

- **Privacy policy:** [extension.dev/privacy](https://www.extension.dev/privacy).
- **Support:** [extension.dev/support](https://www.extension.dev/support) or [hello@extension.dev](mailto:hello@extension.dev).

## License

Apache-2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators. See [LICENSE](LICENSE).
