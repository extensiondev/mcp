// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import fs from "node:fs";
import path from "node:path";

import { PROJECT_PATH } from "../lib/common-schema";
import { getTemplateBySlug, listTemplates } from "../lib/templates-cache";
import {
  PINNED_COMMIT,
  templateCatalogUrl,
} from "../lib/template-artifact-source";
import { envelope } from "../lib/envelope";
import { findProjectManifest, jsonReadFailure, manifestNotFoundMessage } from "../lib/manifest-path";
import { bareManifestKey as bareKey, surfacePresence } from "../lib/surface-presence";

import type { SurfacePresence } from "../lib/surface-presence";

const COMMAND = "extension_feature_plan";

const EXAMPLES_TREE_BASE = `https://github.com/extension-js/templates/tree/${PINNED_COMMIT}/examples`;

export const schema = {
  name: "extension_feature_plan",
  description:
    "Plan the surface before adding an options page, a popup, a side panel, a content script, a devtools panel, a new tab page or a background script. It lists manifest additions and new files and changes nothing; then validate the manifest, extension_build, extension_dev. New project: extension_create; templates: extension_templates_read; extension.dev: extension_project_create.",
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: PROJECT_PATH,
      feature: {
        type: "string",
        enum: [
          "sidebar",
          "popup",
          "options",
          "content-script",
          "background",
          "newtab",
          "devtools",
        ],
        description: "Surface to plan.",
      },
      framework: {
        type: "string",
        enum: ["react", "vue", "svelte", "preact", "vanilla"],
        default: "react",
        description: "UI framework the planned files use.",
      },
    },
    required: ["projectPath", "feature"],
  },
};

export const FEATURE_TEMPLATE_MAP: Record<string, Record<string, string>> = {
  sidebar: {
    react: "sidebar-shadcn",
    vanilla: "sidebar",
    vue: "vue",
    svelte: "svelte",
    preact: "preact",
  },
  "content-script": {
    react: "content-react",
    vue: "content-vue",
    svelte: "content-svelte",
    preact: "content-preact",
    vanilla: "content",
  },
  popup: {
    react: "action",
    vanilla: "action",
    vue: "action",
    svelte: "action",
    preact: "action",
  },
  newtab: {
    react: "newtab-react",
    vue: "newtab-vue",
    svelte: "newtab-svelte",
    preact: "newtab-preact",
    vanilla: "newtab",
  },
  background: {
    react: "javascript",
    vanilla: "javascript",
    vue: "javascript",
    svelte: "javascript",
    preact: "javascript",
  },
};

function usesTypeScript(projectPath: string, srcDir: string): boolean {
  if (fs.existsSync(path.join(projectPath, "tsconfig.json"))) return true;

  const pending = [srcDir];

  for (let dir = pending.pop(); dir; dir = pending.pop()) {
    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;

      if (entry.isDirectory()) pending.push(path.join(dir, entry.name));
      else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) return true;
    }
  }

  return false;
}

const manifestAdditions = (
  contentScript: string,
  backgroundScript: string,
): Record<string, Record<string, unknown>> => ({
  sidebar: {
    "chromium:side_panel": { default_path: "sidebar/index.html" },
    "firefox:sidebar_action": { default_panel: "sidebar/index.html" },
    "chromium:permissions": ["sidePanel"],
  },
  popup: {
    "chromium:action": {
      default_popup: "action/index.html",
      default_title: "Extension Popup",
    },
    "firefox:browser_action": {
      default_popup: "action/index.html",
      default_title: "Extension Popup",
    },
  },
  "content-script": {
    content_scripts: [
      {
        matches: ["<all_urls>"],
        js: [contentScript],
        css: ["content/styles.css"],
      },
    ],
  },
  newtab: {
    chrome_url_overrides: { newtab: "newtab/index.html" },
  },
  options: {
    options_ui: { page: "options/index.html", open_in_tab: true },
  },
  background: {
    background: {
      "chromium:service_worker": backgroundScript,
      "firefox:scripts": [backgroundScript],
    },
  },
  devtools: {
    devtools_page: "devtools/index.html",
  },
});

function presentEnvelope(feature: string, framework: string, manifestRel: string, present: SurfacePresence): string {
  const missing = present.files.filter((f) => !f.exists);
  const keys = Object.keys(present.manifest).join(", ");
  const more = feature === "content-script" ? " A second content script for other pages is a new content_scripts entry with its own matches and files, added by hand." : "";
  const instructions = missing.length
    ? [
        `1. Create the file${missing.length === 1 ? "" : "s"} ${manifestRel} already names: ${missing.map((f) => f.path).join(", ")}`,
        "2. Validate the manifest with extension_manifest_validate, then call extension_build: the build is what compiles the files just written",
      ]
    : [];

  return envelope({
    ok: true,
    command: COMMAND,
    status: missing.length ? "partly-present" : "already-present",
    value: {
      feature,
      framework,
      present,
      manifestUpdates: {},
      filesToCreate: missing.map((f) => ({ path: f.path, hint: `Named by ${keys} in ${manifestRel}`, exists: false })),
      conflicts: [],
      manifestConflicts: [],
      manifestMerged: [],
      manifestReadable: true,
      instructions,
    },
    warnings: [],
    hint: missing.length
      ? `The project already declares this surface (${keys} in ${manifestRel}); only the ${missing.length} missing file${missing.length === 1 ? "" : "s"} above would be new, and the manifest stays as it is.${more}`
      : `The project already has this surface: ${manifestRel} declares ${keys} and every file it names exists, so there is nothing to add. To change it, edit ${present.files.map((f) => f.path).join(", ")}.${more}`,
  });
}

export async function handler(args: {
  projectPath: string;
  feature: string;
  framework?: string;
}): Promise<string> {
  const framework = args.framework ?? "react";
  const projectPath = path.resolve(args.projectPath);
  const manifestPath = findProjectManifest(projectPath);

  if (!manifestPath) {
    return envelope({
      ok: false,
      command: COMMAND,
      status: "manifest-not-found",
      error: {
        code: "E_MANIFEST_NOT_FOUND",
        message: manifestNotFoundMessage(projectPath),
      },
      hint: "Ensure projectPath points to an extension project with one manifest.json at its root, in src/ or in one folder below it",
    });
  }

  const srcDir = path.dirname(manifestPath);
  const srcRel = path.relative(projectPath, srcDir).split(path.sep).join("/");
  const at = (rel: string): string => (srcRel ? `${srcRel}/${rel}` : rel);
  const manifestRel = at("manifest.json");

  const FEATURE_DIR: Record<string, string> = {
    "content-script": "content",
    popup: "action",
  };
  const featureDir = FEATURE_DIR[args.feature] ?? args.feature;

  let templateSlug: string | undefined = FEATURE_TEMPLATE_MAP[args.feature]?.[framework];
  let referenceNote: string | undefined;

  if (!templateSlug) {
    try {
      const carriers = await listTemplates({ surface: featureDir });
      const exact = carriers.find((t) => (t.uiFramework || "vanilla") === framework);
      const pick = exact ?? carriers[0];

      if (pick) {
        templateSlug = pick.slug;

        if (!exact) {
          referenceNote = `No ${framework} template in the catalog ships the ${featureDir} surface; ${pick.slug} (${pick.uiFramework || "vanilla"}) is referenced for the surface wiring only.`;
        }
      }
    } catch {
      referenceNote = `The template catalog could not be read, so whether a template ships the ${featureDir} surface is unknown.`;
    }
  }

  const template = templateSlug
    ? await getTemplateBySlug(templateSlug)
    : undefined;
  const referenceFiles = template?.keyFiles ?? template?.files ?? [];

  const typed = usesTypeScript(projectPath, srcDir);
  const plainExt = typed ? "ts" : "js";
  const jsxExt = typed ? "tsx" : "jsx";
  const scriptExt =
    framework === "react" || framework === "preact" ? jsxExt : plainExt;
  const componentExt =
    framework === "vue" ? "vue" : framework === "svelte" ? "svelte" : jsxExt;
  const COMPONENT_BASE: Record<string, string> = {
    content: "Content",
    sidebar: "Sidebar",
    action: "Action",
    newtab: "NewTab",
    options: "Options",
    devtools: "DevTools",
    background: "Background",
  };
  const componentBase =
    COMPONENT_BASE[featureDir] ??
    featureDir.charAt(0).toUpperCase() + featureDir.slice(1);

  const filesToCreate: Array<{ path: string; hint: string }> = [];
  const manifestUpdates: Record<string, unknown> = {
    ...(manifestAdditions(`content/scripts.${plainExt}`, `background.${plainExt}`)[args.feature] ?? {}),
  };

  if (
    ["sidebar", "popup", "newtab", "options", "devtools"].includes(args.feature)
  ) {
    filesToCreate.push(
      { path: at(`${featureDir}/index.html`), hint: "HTML entry point" },
      {
        path: at(`${featureDir}/scripts.${scriptExt}`),
        hint:
          framework === "vanilla"
            ? "Script entry point"
            : `${framework} mount point`,
      },
      { path: at(`${featureDir}/styles.css`), hint: "Stylesheet" },
    );

    if (framework !== "vanilla") {
      filesToCreate.push({
        path: at(`${featureDir}/${componentBase}App.${componentExt}`),
        hint: `Main ${framework} component`,
      });

      if (framework === "vue" && typed) {
        filesToCreate.push({
          path: at(`${featureDir}/shims-vue.d.ts`),
          hint: "Vue SFC type shim (lets TS import .vue components)",
        });
      }
    }
  }

  if (args.feature === "content-script") {
    filesToCreate.push(
      {
        path: at(`content/scripts.${plainExt}`),
        hint:
          framework === "vanilla"
            ? "Content script entry point"
            : `${framework} content-script mount point`,
      },
      { path: at("content/styles.css"), hint: "Content script styles" },
    );

    if (framework !== "vanilla") {
      filesToCreate.push({
        path: at(`content/ContentApp.${componentExt}`),
        hint: `Main ${framework} component mounted by the content script`,
      });

      if (framework === "vue" && typed) {
        filesToCreate.push({
          path: at("content/shims-vue.d.ts"),
          hint: "Vue SFC type shim (lets TS import .vue components)",
        });
      }
    }
  }

  if (args.feature === "background") {
    filesToCreate.push({
      path: at(`background.${plainExt}`),
      hint: "Background service worker / script",
    });
  }

  const conflicts = filesToCreate.filter((f) =>
    fs.existsSync(path.join(projectPath, f.path)),
  );

  let manifestKeys: string[] | null = null;
  let manifestUnreadable: string | undefined;
  let current: Record<string, unknown> = {};

  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");

    current = parsed as Record<string, unknown>;
    manifestKeys = Object.keys(current);
  } catch (err) {
    manifestUnreadable = jsonReadFailure(err, manifestPath);
  }

  const declared = manifestKeys ? surfacePresence(args.feature, current, srcDir, projectPath) : null;

  if (declared) return presentEnvelope(args.feature, framework, manifestRel, declared);

  const merged: string[] = [];

  for (const [key, value] of Object.entries(manifestUpdates)) {
    if (!Array.isArray(value)) continue;

    const prefixed = current[key];
    const bare = current[bareKey(key)];
    const existing = Array.isArray(prefixed) ? prefixed : Array.isArray(bare) ? bare : null;
    if (!existing) continue;

    manifestUpdates[key] = [...existing, ...value.filter((v) => !existing.includes(v))];
    merged.push(key);
  }

  const manifestConflicts = manifestKeys
    ? Object.keys(manifestUpdates).filter(
        (key) => !merged.includes(key) && manifestKeys.some((present) => bareKey(present) === bareKey(key)),
      )
    : [];
  const safe = conflicts.length === 0 && manifestConflicts.length === 0 && !manifestUnreadable;

  const conflictHint = `Warning: ${conflicts.length} file(s) already exist and would be overwritten.`;
  const manifestConflictHint = `Warning: ${manifestRel} already declares ${manifestConflicts.join(", ")}; the manifest additions above would replace ${manifestConflicts.length === 1 ? "it" : "them"}, so merge by hand instead of pasting.`;
  const manifestUnreadableHint = `${manifestRel} could not be parsed (${manifestUnreadable}), so which keys the additions would replace is unknown.`;

  const steps: string[][] = [
    [`Add these fields to your ${manifestRel}:\n${JSON.stringify(manifestUpdates, null, 2)}`],
    ["Create the following files in your project:", ...filesToCreate.map((f) => `   - ${f.path} (${f.hint})`)],
    ...(args.feature === "sidebar"
      ? [[`Add background.${plainExt} to handle sidebar open: chromium uses chrome.sidePanel.setPanelBehavior, firefox uses browser.sidebarAction.open()`]]
      : []),
    [
      templateSlug
        ? `Reference template source: ${EXAMPLES_TREE_BASE}/${templateSlug}/src`
        : "No catalog template ships this surface yet: build from the manifest additions and file hints above",
    ],
    [
      "Validate the manifest with extension_manifest_validate, then call extension_build for each target browser (browser: \"firefox\" for Firefox): the validator reads only the manifest, and the build is what compiles the scripts just written. Once it builds, ask the person \"Want me to open it in Chrome so you can try it?\" and, on yes, call extension_dev yourself with headless: false; do not hand them a shell command",
    ],
  ];

  return envelope({
    ok: true,
    command: COMMAND,
    status: safe ? "planned" : "planned-with-conflicts",
    value: {
      feature: args.feature,
      framework,
      ...(templateSlug
        ? {
            referenceTemplate: {
              slug: templateSlug,
              repositoryUrl: `${EXAMPLES_TREE_BASE}/${templateSlug}`,
              catalogUrl: templateCatalogUrl(templateSlug),
              referenceFiles: referenceFiles.filter(
                (f: string) =>
                  f.includes(featureDir) || f.includes("manifest"),
              ),
            },
          }
        : {}),
      manifestUpdates,
      filesToCreate: filesToCreate.map((f) => ({
        ...f,
        exists: fs.existsSync(path.join(projectPath, f.path)),
      })),
      conflicts: conflicts.map((c) => c.path),
      manifestConflicts,
      manifestMerged: merged,
      manifestReadable: manifestKeys !== null,
      instructions: steps.flatMap(([head, ...rest], i) => [`${i + 1}. ${head}`, ...rest]),
    },
    warnings: [
      ...(referenceNote ? [referenceNote] : []),
      ...(merged.length ? [`${merged.join(", ")} already declared values; the additions above merge them with the new entries, so paste the merged list.`] : []),
      ...(conflicts.length ? [conflictHint] : []),
      ...(manifestConflicts.length ? [manifestConflictHint] : []),
      ...(manifestUnreadable ? [manifestUnreadableHint] : []),
    ],
    ...(safe ? { hint: "No conflicts detected. Safe to create all files." } : {}),
  });
}
