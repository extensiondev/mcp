# extension.dev, Claude Code Integration

Drop-in instructions, rules, and example prompts for building browser extensions with the [extension.dev](https://www.extension.dev) platform using Claude Code.

**Looking for the MCP server?** See the root [`README.md`](../README.md).

## What's here

```
claude/
  CLAUDE.md               Drop-in Claude Code instructions for any extension project
  ARCHITECTURE.md         How the template, CLAUDE.md, and MCP layers connect
  rules/
    extension-dev.md      Core rules: project structure, manifest, commands
    cross-browser.md      Cross-browser manifest field mapping
  reference/
    mcp-tools.md          MCP tool reference, generated from the server's schemas (pnpm docs:tools); read on demand, never a rule
    store-md-fields.md    STORE.md lines the preflight and sync-listing read, per store, with section and limit; generated from the parser (pnpm docs:tools)
  examples/
    create-extension.md   Example prompt: scaffold and customize an extension
    add-sidebar.md        Example prompt: add a sidebar panel to an existing extension
```

## Quick start

Copy `CLAUDE.md` into any extension project:

```bash
cp node_modules/@extension.dev/mcp/claude/CLAUDE.md ~/my-extension/.claude/CLAUDE.md
```

Claude Code will automatically pick up the instructions and know how to:

- Browse the template catalog via `templates-meta.json`
- Scaffold extensions with `npx extension create --template=<slug>`
- Read example source from the catalog to learn patterns
- Work with the `manifest.json` cross-browser format
- Run dev/build/preview commands
- Handle Chromium vs Firefox differences

## How it connects to the examples repo

The template catalog is read from the registry at `registry.extension.land/extension-dev/catalog/latest.json` first, refusing any catalog cut at a commit other than the pin, and from the pinned commit of the [examples repo](https://github.com/extension-js/templates) as the fallback, with a bundled snapshot when neither answers. It is the single source of truth for:

- **CLAUDE.md**, references it so Claude knows all available templates
- **MCP tools**, `extension_templates_read` fetches and queries it at runtime
- **`extension create`**, resolves template slugs to repo URLs via the same naming convention

When a new template is added to the examples repo, all three layers pick it up automatically.

## License

Apache-2.0
