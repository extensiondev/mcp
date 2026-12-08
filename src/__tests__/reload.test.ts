// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reloadFrame, stampExecutorAttached, stampExecutorDetached } from "./fixtures/engine-answers";
import { startFakeChrome } from "./fixtures/fake-chrome";
import { writeModernContract } from "./fixtures/ready-contract";

import type * as ActModule from "../lib/act";
import type * as ObserveModule from "../lib/observe-surface";

const act = vi.hoisted(() => ({
  calls: [] as Array<{ cli: string[]; projectPath: string; timeout: number | undefined; tool: string | undefined }>,
  reply: "" as string,
  onCall: null as null | (() => void),
}));
vi.mock("../lib/act", async (importOriginal) => {
  const actual = await importOriginal<typeof ActModule>();

  return {
    ...actual,
    runActVerb: async (cli: string[], projectPath: string, timeout?: number, tool?: string) => {
      act.calls.push({ cli, projectPath, timeout, tool });
      act.onCall?.();

      return act.reply;
    },
  };
});

const session = vi.hoisted(() => ({ browser: "chrome", asked: [] as Array<string | undefined> }));
vi.mock("../lib/session-browser", () => ({
  ambiguousSessionRefusal: () => null,
  resolveSessionBrowser: (_projectPath: string, explicit: string | undefined) => {
    session.asked.push(explicit);

    return { browser: explicit ?? session.browser, source: explicit ? "explicit" : "session" };
  },
}));

const observe = vi.hoisted(() => ({
  picks: [] as Array<Record<string, unknown>>,
  answer: {
    elements: [{ role: "button", name: "Save", selector: "#save" }],
    elementCount: 1,
    elementsTruncated: false,
    settled: true,
    url: "chrome-extension://x/popup.html",
    title: "Popup",
    scope: "interactive" as const,
    text: "Save",
  },
}));
vi.mock("../lib/observe-surface", async (importOriginal) => {
  const actual = await importOriginal<typeof ObserveModule>();

  return {
    ...actual,
    observeAfterAct: async (frame: Record<string, any>, ask: { on: boolean; context?: string }, pick: Record<string, unknown>) => {
      if (!ask.on || frame.ok !== true) return;

      observe.picks.push(ask.context ? { ...pick, context: ask.context } : pick);
      actual.attachObservation(
        frame,
        { observation: observe.answer, waitedMs: 1_500, target: { kind: "cdp", port: 9222, targetId: "pop", url: observe.answer.url, label: "the popup" } },
        ask.context ?? (pick.context as string | undefined),
      );
    },
  };
});

const reload = await import("../tools/reload");

const ATTACHED_AT = "2026-10-07T12:00:00.000Z";
let projectPath = "";
let contractFile = "";

beforeEach(() => {
  act.calls.length = 0;
  act.onCall = null;
  observe.picks.length = 0;
  act.reply = JSON.stringify(reloadFrame());
  session.browser = "chrome";
  session.asked.length = 0;
  projectPath = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-reload-"));
  contractFile = writeModernContract(projectPath, "zen", {
    runtime: "attached",
    executorAttachedAt: ATTACHED_AT,
    ts: ATTACHED_AT,
  });
});

afterEach(() => {
  fs.rmSync(projectPath, { recursive: true, force: true });
});

const parsed = (out: string) => JSON.parse(out) as { ok: boolean; status: string; value: Record<string, unknown>; warnings: string[]; hint?: string };

describe("extension_reload hands the reload verb to the engine as it was asked", () => {
  it("is registered as extension_reload and names the control channel it needs", () => {
    expect(reload.schema.name).toBe("extension_reload");
    expect(reload.schema.description).toContain("control channel (allowControl)");
    expect(reload.schema.inputSchema.required).toEqual(["projectPath"]);
    expect((reload.schema.inputSchema.properties.context as { default: string }).default).toBe("background");
  });

  it("reloads the background by default, on the session's own browser, naming extension_reload as the owner", async () => {
    session.browser = "zen";

    act.onCall = () => {
      setTimeout(() => stampExecutorDetached(contractFile), 10);
      setTimeout(() => stampExecutorAttached(contractFile), 40);
    };

    await reload.handler({ projectPath });

    expect(act.calls).toHaveLength(1);
    expect(act.calls[0].cli).toEqual(["reload", projectPath, "--browser", "zen"]);
    expect(act.calls[0].projectPath).toBe(projectPath);
    expect(act.calls[0].timeout).toBeUndefined();
    expect(act.calls[0].tool).toBe("extension_reload");
    expect(session.asked).toEqual([undefined]);
  });

  it("passes context, tab, an explicit browser and the timeout through commonFlags, and hands a tab reload back as it came", async () => {
    act.reply = JSON.stringify(reloadFrame(7));

    const out = await reload.handler({
      projectPath,
      context: "content",
      tab: 7,
      browser: "edge",
      timeout: 1500,
    });

    expect(out).toBe(act.reply);
    expect(act.calls[0].cli).toEqual([
      "reload",
      projectPath,
      "--context",
      "content",
      "--tab",
      "7",
      "--browser",
      "edge",
      "--timeout",
      "1500",
    ]);

    expect(act.calls[0].timeout).toBe(1500);
    expect(session.asked).toEqual(["edge"]);
  });

  it("1573: names the tab it picked when no tab was given", async () => {
    const listed = JSON.stringify({ ok: true, command: "extension_dom_snapshot", status: "ok", value: [{ id: 3, url: "chrome://extensions/" }, { id: 9, url: "https://en.wikipedia.org/wiki/Web_browser", title: "Web browser", active: true }], error: null, warnings: [] });

    act.onCall = () => {
      act.reply = act.calls.length === 1 ? JSON.stringify(reloadFrame(9)) : listed;
    };

    const out = parsed(await reload.handler({ projectPath, context: "page" }));

    expect(out.value).toMatchObject({ reloaded: 9, url: "https://en.wikipedia.org/wiki/Web_browser", title: "Web browser" });
    expect(out.hint).toContain("No tab was given, so the active tab 9 was reloaded: https://en.wikipedia.org/wiki/Web_browser.");
    expect(act.calls[1].cli).toContain("--list-tabs");
  });

  it("returns a refusal from the engine as it came, without rewording it", async () => {
    act.reply = JSON.stringify({
      ok: false,
      command: "extension_reload",
      status: "failed",
      value: null,
      error: { code: "E_SESSION_NOT_FOUND", name: "CliError", message: "No active control channel found for chrome." },
      warnings: [],
    });

    const out = await reload.handler({ projectPath, context: "page", tab: 2 });

    expect(out).toBe(act.reply);
    expect(act.calls[0].cli).toEqual(["reload", projectPath, "--context", "page", "--tab", "2", "--browser", "chrome"]);
  });
});

describe("a background reload waits for the contract to show the executor back", () => {
  it("answers once ready.json flips detached then attached, and says what it read", async () => {
    session.browser = "zen";

    act.onCall = () => {
      setTimeout(() => stampExecutorDetached(contractFile, "2026-10-07T12:00:01.000Z"), 10);
      setTimeout(() => stampExecutorAttached(contractFile, "2026-10-07T12:00:01.300Z"), 60);
    };

    const out = parsed(await reload.handler({ projectPath }));

    expect(out.ok).toBe(true);
    expect(out.status).toBe("ok");
    expect(out.value.reloading).toBe(true);
    expect(out.value.reattached).toBe(true);
    expect(out.value.reattachWatch).toBe("reattached");
    expect(out.value.detachedAt).toBe("2026-10-07T12:00:01.000Z");
    expect(out.value.attachedTs).toBeUndefined();
    expect(out.value.reattachedMs).toBeGreaterThanOrEqual(40);
    expect(out.value.reattachedMs).toBeLessThan(5_000);
    expect(out.hint).toContain("detached at 2026-10-07T12:00:01.000Z and attached again");
    expect(out.hint).toMatch(/attached again (under 1s|\d+s) after the engine answered reloading/);
    expect(out.warnings).toEqual([]);
  });

  it("proves a reattach the poll was too slow to see detached by the contract's ts moving", async () => {
    session.browser = "zen";

    act.onCall = () => {
      stampExecutorDetached(contractFile, "2026-10-07T12:00:01.000Z");
      stampExecutorAttached(contractFile, "2026-10-07T12:00:01.010Z");
    };

    const out = parsed(await reload.handler({ projectPath }));

    expect(out.value.reattached).toBe(true);
    expect(out.value.detachedAt).toBeUndefined();
    expect(out.hint).toMatch(/^ready.json stamped the executor attached again (under 1s|\d+s) after/);
  });

  it("dates the reattach when it was seen, not by the contract ts the engine leaves at the first attach", async () => {
    session.browser = "zen";

    const patch = (edit: (contract: Record<string, unknown>) => void) => {
      const contract = JSON.parse(fs.readFileSync(contractFile, "utf8")) as Record<string, unknown>;
      edit(contract);
      fs.writeFileSync(contractFile, JSON.stringify(contract));
    };

    patch((contract) => {
      contract.executorAttachedAt = "2026-10-07T12:00:00.000Z";
      contract.ts = "2026-10-07T12:00:00.000Z";
    });

    const detachedAt = new Date().toISOString();

    act.onCall = () => {
      setTimeout(() => patch((contract) => Object.assign(contract, { runtime: "detached", executorDetachedAt: detachedAt })), 10);
      setTimeout(() => patch((contract) => {
        contract.runtime = "attached";
        delete contract.executorDetachedAt;
      }), 60);
    };

    const out = parsed(await reload.handler({ projectPath }));

    expect(out.value.reattachWatch).toBe("reattached");
    expect(out.value.detachedAt).toBe(detachedAt);
    expect(out.value.attachedTs).toBeUndefined();
    expect(Date.parse(String(out.value.reattachedAt))).toBeGreaterThan(Date.parse(detachedAt));
  });

  it("answers status reloading with the detach stamp when the new background has not come back in the budget", async () => {
    session.browser = "zen";

    act.onCall = () => {
      setTimeout(() => stampExecutorDetached(contractFile, "2026-10-07T12:00:02.000Z"), 10);
    };

    const out = parsed(await reload.handler({ projectPath, timeout: 150 }));

    expect(out.ok).toBe(true);
    expect(out.status).toBe("reloading");
    expect(out.value.reattached).toBe(false);
    expect(out.value.reattachWatch).toBe("still-detached");
    expect(out.value.detachedAt).toBe("2026-10-07T12:00:02.000Z");
    expect(out.value.reattachedMs).toBeGreaterThanOrEqual(150);
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toContain("stamped the executor detached at 2026-10-07T12:00:02.000Z, but it had not attached again");
    expect(out.warnings[0]).toContain("extension_assert answers inconclusive");
    expect(act.calls[0].cli).toContain("--timeout");
  });

  it("1697: warns that a background reload proves nothing while two service workers share the background url", async () => {
    const id = "abcdefghijklmnopabcdefghijklmnop";
    const worker = `chrome-extension://${id}/background/service_worker.js`;
    const chrome = await startFakeChrome([{ id: "SW1", type: "service_worker", url: worker }, { id: "SW2", type: "service_worker", url: worker }], () => undefined);

    try {
      const chromeContract = writeModernContract(projectPath, "chrome", { runtime: "attached", executorAttachedAt: ATTACHED_AT, ts: ATTACHED_AT, cdpPort: chrome.port, extensionId: id });

      act.onCall = () => {
        setTimeout(() => stampExecutorDetached(chromeContract), 10);
        setTimeout(() => stampExecutorAttached(chromeContract), 40);
      };

      const split = parsed(await reload.handler({ projectPath }));

      expect(split.ok).toBe(true);
      expect(split.warnings.join(" ")).toContain(`2 at ${worker}`);
      expect(split.warnings.join(" ")).toContain("No SW");

      chrome.targets.pop();

      const single = parsed(await reload.handler({ projectPath }));

      expect(single.warnings.join(" ")).not.toContain("No SW");
    } finally {
      await chrome.close();
    }
  });

  it("says the reload was not observed when ready.json never changes", async () => {
    const out = parsed(await reload.handler({ projectPath, browser: "zen", timeout: 100 }));

    expect(out.status).toBe("ok");
    expect(out.value.reattached).toBeNull();
    expect(out.value.reattachWatch).toBe("unobserved");
    expect(out.warnings[0]).toContain('ready.json did not change in the');
    expect(out.warnings[0]).toContain('runtime still "attached", ts unchanged');
    expect(out.warnings[0]).toContain("The old background may still be running");
  });

  it("says the reattach was not watched when there is no contract to read", async () => {
    fs.rmSync(contractFile);

    const out = parsed(await reload.handler({ projectPath, browser: "zen", timeout: 100 }));

    expect(out.value.reattached).toBeNull();
    expect(out.value.reattachWatch).toBe("unreadable");
    expect(out.warnings[0]).toContain("could not read ready.json for zen before the call");
  });

  it("caps the watch at five seconds whatever timeout the call carries", async () => {
    session.browser = "zen";

    act.onCall = () => {
      setTimeout(() => stampExecutorDetached(contractFile), 10);
      setTimeout(() => stampExecutorAttached(contractFile), 30);
    };

    const out = parsed(await reload.handler({ projectPath, timeout: 60_000 }));

    expect(out.value.reattached).toBe(true);
    expect(out.value.reattachedMs).toBeLessThan(5_000);
  });
});

describe("ledger 396: a reload of an extension_start session says it does not pick up a rebuild", () => {
  it("names the controlled copy it reloaded, copyRefreshed false, and points to extension_dev", async () => {
    session.browser = "zen";
    const copy = path.join(projectPath, "dist", "extension-js", "zen", "controlled");
    contractFile = writeModernContract(projectPath, "zen", { command: "start", distPath: copy, runtime: "attached", executorAttachedAt: ATTACHED_AT, ts: ATTACHED_AT });

    act.onCall = () => {
      setTimeout(() => stampExecutorDetached(contractFile, "2026-10-07T12:00:01.000Z"), 10);
      setTimeout(() => stampExecutorAttached(contractFile, "2026-10-07T12:00:01.300Z"), 60);
    };

    const out = parsed(await reload.handler({ projectPath }));

    expect(out.value.reloadedCopy).toBe(copy);
    expect(out.value.copyRefreshed).toBe(false);
    expect(out.warnings.join(" ")).toContain("never reads a rebuilt build folder");
    expect(out.warnings.join(" ")).toContain("extension_dev");
  });

  it("says nothing of a copy on a dev session", async () => {
    session.browser = "zen";

    act.onCall = () => {
      setTimeout(() => stampExecutorDetached(contractFile, "2026-10-07T12:00:01.000Z"), 10);
      setTimeout(() => stampExecutorAttached(contractFile, "2026-10-07T12:00:01.300Z"), 60);
    };

    const out = parsed(await reload.handler({ projectPath }));

    expect(out.value.reloadedCopy).toBeUndefined();
    expect(out.warnings).toEqual([]);
  });
});

describe("extension_reload observe", () => {
  it("reads the popup after a background reload only when asked, a named surface when observe names one, and the tab after a tab reload", async () => {
    act.reply = JSON.stringify(reloadFrame());

    const plain = parsed(await reload.handler({ projectPath }));
    expect(plain.value.observation).toBeUndefined();
    expect(observe.picks).toEqual([]);

    const popup = parsed(await reload.handler({ projectPath, observe: true }));
    expect(popup.value.observation).toEqual(observe.answer);
    expect(popup.value.reloading).toBe(true);
    expect(observe.picks[0]).toMatchObject({ projectPath, browser: "chrome", context: "popup" });

    await reload.handler({ projectPath, observe: "options" });
    expect(observe.picks[1]).toMatchObject({ context: "options" });

    act.reply = JSON.stringify(reloadFrame(7));
    const tab = parsed(await reload.handler({ projectPath, context: "page", tab: 7, observe: true }));
    expect(tab.value.observation).toEqual(observe.answer);
    expect(observe.picks[2]).toMatchObject({ tab: 7 });
    expect(observe.picks[2]).not.toHaveProperty("context", "popup");
    expect(reload.schema.inputSchema.properties.observe.type).toEqual(["boolean", "string"]);
  }, 15_000);
});
