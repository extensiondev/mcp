import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeEach } from "vitest";

import "./fixtures/login-store-guard";

import { outcomeClock } from "../lib/act-outcome";
import { installLocalKernelHooks } from "../lib/local-kernel-hooks";
import { safariEnableProbes } from "../lib/safari-enable-probes";
import { xcodeTeamsReader } from "../lib/xcode-teams";

process.env.EXTENSION_MCP_SESSION_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "mcp-test-session-markers-"),
);

process.env.EXTENSION_DEV_NO_TELEMETRY = "1";

process.env.npm_config_cache = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-test-npm-cache-"));

if (process.platform !== "win32") process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-test-config-"));
else {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-test-appdata-"));
  process.env.APPDATA = appData;
  process.env.LOCALAPPDATA = appData;
}

installLocalKernelHooks();

xcodeTeamsReader.read = async () => null;

safariEnableProbes.platform = () => "test";

let started = Date.now();
let slept = 0;
outcomeClock.now = () => started + slept;

outcomeClock.sleep = async (ms: number) => {
  slept += ms;
};

beforeEach(() => {
  started = Date.now();
  slept = 0;
});

if (process.platform === "win32") {
  beforeEach(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-test-appdata-"));
    process.env.APPDATA = dir;
    process.env.LOCALAPPDATA = dir;
  });
}
