import { describe, expect, it, vi } from "vitest";

import { noteClientOfCall, noteConnectedClient } from "../lib/connected-client";
import {
  parseSafariDriverHelp,
  safariAgentCheck,
  safariAutomationHint,
  safariDriverCandidates,
} from "../lib/safari-automation";

const SAFARI_26_HELP = `Usage: safaridriver [options]
\t-h, --help                Prints out this usage information.
\t--version                 Prints out version information and exits.
\t-p, --port                Port number the driver should use.
\t-b, --bidi                Port number the driver should use to listen for incoming
\t                          WebSocket connections.
\t--enable                  Applies configuration changes so that subsequent WebDriver
\t                          sessions will run without further authentication.
\t--diagnose                Causes safaridriver to log diagnostic information.`;

const SAFARI_27_HELP = `${SAFARI_26_HELP}
\t--mcp                     Starts a Model Context Protocol server over standard input and output.`;

describe("parseSafariDriverHelp", () => {
  it("reads the Safari 26 driver as BiDi-capable and MCP-less", () => {
    expect(parseSafariDriverHelp(SAFARI_26_HELP)).toEqual({
      mcp: false,
      bidi: true,
    });
  });

  it("reads the Safari 27 driver as MCP-capable", () => {
    expect(parseSafariDriverHelp(SAFARI_27_HELP)).toEqual({
      mcp: true,
      bidi: true,
    });
  });

  it("does not mistake prose for a flag", () => {
    expect(
      parseSafariDriverHelp("safaridriver speaks mcp when asked to").mcp,
    ).toBe(false);
  });
});

describe("safariDriverCandidates", () => {
  (process.platform === "win32" ? it.skip : it)("prefers the driver bundled beside the Safari binary, then the system one", () => {
    expect(
      safariDriverCandidates(
        "/Applications/Safari Technology Preview.app/Contents/MacOS/Safari Technology Preview",
      ),
    ).toEqual([
      "/Applications/Safari Technology Preview.app/Contents/MacOS/safaridriver",
      "/usr/bin/safaridriver",
    ]);
  });

  it("falls back to the system driver alone without a Safari binary", () => {
    expect(safariDriverCandidates(null)).toEqual(["/usr/bin/safaridriver"]);
  });
});

describe("safariAutomationHint", () => {
  it("points at the doctor's safari-agent check for the setup step instead of repeating it when MCP is available", () => {
    const ready = { safaridriver: "/usr/bin/safaridriver", mcp: true, bidi: true };
    const hint = safariAutomationHint(ready);

    expect(hint).toContain("extension_doctor's safari-agent check gives its setup step");
    expect(hint).not.toContain("Allow remote automation");
    expect(safariAgentCheck(ready, null).remediation).toContain("Allow remote automation");
  });

  it("names the version floor when the driver predates MCP", () => {
    const hint = safariAutomationHint({
      safaridriver: "/usr/bin/safaridriver",
      mcp: false,
      bidi: true,
    });
    expect(hint).toContain("Safari 27");
    expect(hint).not.toContain("claude mcp add");
    expect(hint).not.toMatch(/enable only/);
    expect(hint).toMatch(/WebDriver automation window/);
    expect(hint).toContain('extension_eval context: "page"');
    expect(hint).toMatch(/background and the extension's own surfaces .* out of reach/);
  });
});

describe("safariAgentCheck", () => {
  const ready = { safaridriver: "/usr/bin/safaridriver", mcp: true, bidi: true };

  it("hands a Codex client the codex add command, read from the client that connected", () => {
    noteClientOfCall({ getClientVersion: () => ({ name: "codex-mcp-client", version: "0.1.0" }) }, {});

    const check = safariAgentCheck(ready);
    noteConnectedClient(null);

    expect(check.status).toBe("info");
    expect(check.remediation).toContain('codex mcp add safari-mcp -- "/usr/bin/safaridriver" --mcp');
    expect(check.remediation).not.toContain("claude mcp add");
  });

  it("hands a Claude Code client the claude add command, from the per-request clientInfo", () => {
    noteClientOfCall({ getClientVersion: () => undefined }, { envelope: { "io.modelcontextprotocol/clientInfo": { name: "claude-code", version: "2.0.0" } } });

    const check = safariAgentCheck(ready);
    noteConnectedClient(null);

    expect(check.status).toBe("info");
    expect(check.remediation).toContain('claude mcp add safari-mcp -- "/usr/bin/safaridriver" --mcp');
  });

  it("gives an unknown client the plain command and args, never one app's command", () => {
    noteClientOfCall({ getClientVersion: () => ({ name: "some-new-agent", version: "1" }) }, {});

    const check = safariAgentCheck(ready);
    noteConnectedClient(null);

    expect(check.status).toBe("info");
    expect(check.remediation).toContain('a server named safari-mcp in your MCP client\'s configuration with command "/usr/bin/safaridriver" and args ["--mcp"]');
    expect(check.remediation).not.toMatch(/\b(claude|codex|grok|devin|amp) mcp add\b/);
  });

  it("warns without the add command when the driver predates MCP", () => {
    const check = safariAgentCheck({ safaridriver: "/usr/bin/safaridriver", mcp: false, bidi: true }, "codex");

    expect(check.status).toBe("warn");
    expect(check.remediation).not.toContain("mcp add");
  });
});

describe("the client that connected after a reload", () => {
  it("is read by a reloaded build's fresh copy of the module, not lost with the old one (1681)", async () => {
    noteClientOfCall({ getClientVersion: () => ({ name: "cursor-vscode", version: "1.0.0" }) }, {});
    vi.resetModules();
    const reloaded = await import("../lib/connected-client");

    expect(reloaded.connectedClient()).toBe("cursor");
    noteConnectedClient(null);
    expect(reloaded.connectedClient()).toBeNull();
  });
});
