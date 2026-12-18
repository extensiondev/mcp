// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

export interface TemplateMeta {
  slug: string;
  name: string;
  title?: string;
  version: string;
  manifest_version: number;
  description: string;
  uiContext: string[];
  surfaces: string[];
  entrypoints: string[];
  uiFramework: string;
  css: string;
  configFiles: string[];
  hasBackground: boolean;
  hasEnv: boolean;
  permissions: string[];
  host_permissions: string[];
  optional_permissions: string[];
  featured: boolean;
  tags?: string[];
  difficulty?: "beginner" | "intermediate" | "advanced";
  timeToFirstSuccessMinutes?: number;
  firstSteps?: string[];
  useCases?: string[];
  docsUrl?: string;
  files: string[];
  browsers: string[];
  screenshot: string | null;
  icon: string | null;
  downloads?: Record<string, string>;
  repositoryUrl?: string;
  project?: { workspace: string; slug: string; buildId: string | null };
  sources?: { base: string; files: Record<string, unknown> };
  integrity?: Record<string, unknown>;
  aiPromptExamples?: string[];
  aiRecommendFor?: string[];
  patternExplanation?: string;
  keyFiles?: string[];
  shelf?: string;
}

export interface TemplateOrigin {
  repo: string;
  commit: string;
  dir: string;
}

export interface TemplatesMetaV2 {
  version: "2";
  sourceRepo: string;
  generatorVersion: string;
  commit: string;
  generatedAt: string;
  templates: TemplateMeta[];
}

export interface TemplatesCatalogV1 {
  schema: "templates-catalog/v1";
  source: { repo: string; commit: string };
  generatedAt: string;
  workspace: string;
  templates: TemplateMeta[];
}

export type TemplatesCatalog = TemplatesMetaV2 | TemplatesCatalogV1;

export interface ReadyContract {
  status: "starting" | "ready" | "error" | "stopped";
  message?: string;
  errors?: string[];
  code?: string;
  browserExitCode?: number | null;
  browserExitedAt?: string;
  command: "dev" | "start" | "preview" | "build";
  browser: string;
  runId?: string;
  startedAt?: string;
  distPath?: string;
  manifestPath?: string;
  port?: number | null;
  host?: string;
  controlPort?: number | null;
  toolchainVersion?: string;
  instanceId?: string;
  cdpPort?: number;
  cdpFaultCode?: string;
  cdpFaultMessage?: string;
  rdpPort?: number;
  rdpPortError?: string;
  webdriverPort?: number;
  webdriverSessionId?: string;
  webdriverUnavailableReason?: string;
  webdriverRequestPath?: string;
  pid?: number;
  pidStartedAt?: string;
  ts?: string;
  compiledAt?: string | null;
  executorAttachedAt?: string;
  executorDetachedAt?: string;
  reloadedAt?: string;
  reloadKind?: string;
  reloadLabel?: string;
  runtime?: string;
  profilePath?: string;
  profileReused?: boolean;
  browserPid?: number | null;
  browserStartedAt?: string;
  binary?: string;
  launcherPid?: number;
  launcherStartedAt?: string;
  extensionId?: string;
  extensionIdSource?: string;
  browserUpNotAttachedAt?: string;
  browserUpNotAttachedWaitMs?: number;
  browserUpNotAttachedHint?: string;
}

export interface ProcessInfo {
  pid: number;
  processStartedAt?: string;
  processStartTicks?: number;
  bootId?: string;
  browser: string;
  port?: number;
  projectPath: string;
  command: "dev" | "start" | "preview";
  noBrowser?: boolean;
  profileReused?: boolean;
  customProfile?: boolean;
  serverPid?: number;
  serverStartedAt?: string;
  serverStartTicks?: number;
  browserPid?: number;
  browserStartedAt?: string;
  browserStartTicks?: number;
  launcherPid?: number;
  launcherStartedAt?: string;
  launcherStartTicks?: number;
  headless?: boolean;
  idleMinutes?: number | null;
  allowControl?: boolean;
  allowEval?: boolean;
  enableExtension?: boolean;
  developmentTeam?: string;
  appName?: string;
  logPath?: string;
}

