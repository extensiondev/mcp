// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";

import { isToolListed, type ServerOptions } from "./tool-policy";

import type { Server } from "@modelcontextprotocol/server";

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface PromptVariant {
  arguments: PromptArgument[];
  render: (args: Record<string, string>, options: ServerOptions) => string;
}

export interface ServerPrompt extends PromptVariant {
  name: string;
  title: string;
  description: string;
  hosted?: PromptVariant;
  hostedOnly?: boolean;
}

export type ListedTool = (name: string) => boolean;

const PROJECT_PATH: PromptArgument = {
  name: "projectPath",
  description: "The extension project root. Left out, the agent uses the project it is working in.",
  required: false,
};

const BROWSER: PromptArgument = {
  name: "browser",
  description: "The browser to run it in: chrome (the default), edge, firefox or safari.",
  required: false,
};

const PROJECT: PromptArgument = {
  name: "project",
  description: "The project to work on. Leave empty for the one this connection covers.",
  required: false,
};

const HOSTED_BROWSER: PromptArgument = {
  name: "browser",
  description: "Leave empty for Chrome.",
  required: false,
};

const READ_EVERY_ANSWER = "Read hint and warnings in every answer before the next call, and treat ok: false as the answer.";

const DONE_RULE = "Call it done only after seeing it work in a real browser through extension_dev, never on a mocked chrome object or from a build alone.";

const project = (args: Record<string, string>): string => (args.projectPath ? `the project at ${args.projectPath}` : "the extension project in the working directory");

const stored = (args: Record<string, string>): string => (args.project ? `the project ${args.project}` : "the project this connection covers");

const browser = (args: Record<string, string>): string => args.browser || "chrome";

const cloudBrowser = (args: Record<string, string>): string => args.browser || "chromium";

const PERSON_APPROVES = "A step that waits for a person answers a link in hint: give it to them and call again once they approve.";

const startSession = (args: Record<string, string>): string =>
  `extension_dev with project and browser: "${cloudBrowser(args)}". A person approves each start; when a session is already running it attaches to it, and extension_wait waits for one that is starting.`;

const writeSource = "extension_source_read with project for the treeSha and the files to change, then extension_source_write with the changes and that baseTreeSha, then extension_reload.";

const storeList = (args: Record<string, string>): string[] =>
  (args.stores || "chrome")
    .split(",")
    .map((store) => store.trim().toLowerCase())
    .filter(Boolean);

const storeSteps = (list: string, where: string): string[] => [
  `extension_submission_read with action: "preflight", browsers: ${list} and ${where}. Follow value.nextStep: when a store is not connected, give the person value.connectUrl and stop until their next message.`,
  `When the preflight says STORE.md covers a failing listing check, extension_submit with action: "sync-listing", browsers: ${list} and ${where}.`,
  `extension_submit with browsers: ${list}, the buildSha extension_builds_read lists and dryRun: true: it rehearses the submit and sends nothing.`,
];

const SUBMIT_RULE = "A real submit needs the person's clear yes and a workspace owner's approval, and it lands as the least public outcome each store offers unless the project's store settings say otherwise.";

const STORE_REPORT = "Report what each store still needs and give value.trackUrl, then name one next step: the one value.nextStep says.";

const numbered = (steps: string[]): string => steps.map((step, index) => `${index + 1}. ${step}`).join("\n");

const FIRST_REPLY_REACH =
  'In the first reply, after what was made and before the link, say in one plain sentence what the extension can see and do in the browser, in everyday words and not permission names: which sites it runs on, or that it runs on none, and what it can read there; if it runs on every site, say "every site you visit" plainly.';
const FIRST_EXTENSION = "Use extension.dev to make me an extension that counts how many tabs I have open";

export const PROMPTS: ServerPrompt[] = [
  {
    name: "first-extension",
    title: "Make my first extension",
    description: "Make a small first extension that counts the tabs you have open.",
    hostedOnly: true,
    arguments: [],
    render: () => FIRST_EXTENSION,
    hosted: { arguments: [], render: () => FIRST_EXTENSION },
  },
  {
    name: "create-extension",
    title: "Create and run a new extension",
    description: "Start a new browser extension from a template, run it in a real browser and prove it does what was asked.",
    arguments: [
      { name: "idea", description: "What the extension does, in a sentence.", required: true },
      BROWSER,
    ],
    render: (args) =>
      [
        `Create a browser extension that does this: ${args.idea}`,
        "Use the extension-dev tools in this order:",
        numbered([
          "extension_templates_read with query set to the idea, and pick the closest template slug.",
          "extension_create with a projectName and that template. Never scaffold by hand.",
          "Edit the project's files so it does what was asked, then extension_manifest_validate with projectPath.",
          `extension_dev with projectPath and browser: "${browser(args)}". It answers once the session is ready.`,
          "extension_assert with the expectations that prove the idea: content-script-injected {url} for a content script, surface-rendered {surface} for a popup, side panel or options page, and console-errors-empty.",
        ]),
        `${READ_EVERY_ANSWER} ${DONE_RULE}`,
        "Report what was created and the verdict of each check, then name one next step: try it in the open session.",
      ].join("\n\n"),
    hosted: {
      arguments: [
        { name: "idea", description: "What the extension does, in a sentence.", required: true },
        { ...PROJECT, description: "Leave empty and Claude names it." },
        HOSTED_BROWSER,
      ],
      render: (args) =>
        [
          `Create a browser extension on extension.dev that does this: ${args.idea}`,
          "Use the extension-dev tools in this order:",
          numbered([
            `Write the extension's files for the idea, a manifest.json with plain JavaScript, HTML and CSS, and send them in one call: extension_project_create {project${args.project ? `: "${args.project}"` : ""}, files: [{path, content}]}. Use a template (extension_templates_read, then extension_project_create with template) only when the person asks for one.`,
            startSession(args),
            "extension_assert with the expectations that prove the idea: content-script-injected {url} for a content script, surface-rendered {surface} for a popup, side panel or options page, and console-errors-empty.",
          ]),
          `${READ_EVERY_ANSWER} ${PERSON_APPROVES} ${DONE_RULE}`,
          "Report what was created and the verdict of each check, then name one next step: extension_stop once the session is no longer needed.",
          FIRST_REPLY_REACH,
        ].join("\n\n"),
    },
  },
  {
    name: "verify-change",
    title: "Verify a change in a real browser",
    description: "Prove that an edit to an extension works by running it in a real browser and reading a verdict.",
    arguments: [
      { name: "change", description: "What changed and what should now be seen, in a sentence.", required: true },
      PROJECT_PATH,
      BROWSER,
    ],
    render: (args) =>
      [
        `Verify this change in ${project(args)}: ${args.change}`,
        "Use the extension-dev tools in this order:",
        numbered([
          "extension_manifest_validate with projectPath, when the manifest was edited.",
          `extension_dev with projectPath and browser: "${browser(args)}". When a session is already running it says so: keep it; it reloads on each save, and extension_logs_read shows an edit that did not land.`,
          "Do what a person would do to see the change: extension_open for a surface, a url or the toolbar action, and extension_element_act to click or type.",
          "extension_assert with one expectation per thing that should now be true, and console-errors-empty.",
          "On a fail or an inconclusive check, read extension_logs_read and extension_dom_snapshot, fix the code and assert again.",
        ]),
        `${READ_EVERY_ANSWER} ${DONE_RULE}`,
        "Report each check's verdict as the tool gave it, then name one next step: the fix a failing check points at, or extension_stop when every check passed.",
      ].join("\n\n"),
    hosted: {
      arguments: [
        { name: "change", description: "What changed and what should now be seen, in a sentence.", required: true },
        PROJECT,
        HOSTED_BROWSER,
      ],
      render: (args) =>
        [
          `Verify this change in ${stored(args)}: ${args.change}`,
          "Use the extension-dev tools in this order:",
          numbered([
            startSession(args),
            "Do what a person would do to see the change: extension_open for a surface, a url or the toolbar action, and extension_element_act to click or type.",
            "extension_assert with one expectation per thing that should now be true, and console-errors-empty.",
            `On a fail or an inconclusive check, read extension_logs_read and extension_dom_snapshot, fix the stored source (${writeSource}) and assert again.`,
          ]),
          `${READ_EVERY_ANSWER} ${PERSON_APPROVES} ${DONE_RULE}`,
          "Report each check's verdict as the tool gave it, then name one next step: the fix a failing check points at, or extension_stop when every check passed.",
        ].join("\n\n"),
    },
  },
  {
    name: "debug-extension",
    title: "Debug an extension that does nothing",
    description: "Find out why a content script, popup, side panel or background script does not do what it should, from a live session.",
    arguments: [
      { name: "symptom", description: "What does not happen, and on which page or surface.", required: true },
      PROJECT_PATH,
      BROWSER,
    ],
    render: (args) =>
      [
        `Debug ${project(args)}. The symptom: ${args.symptom}`,
        "Use the extension-dev tools in this order, and change no code before step 4:",
        numbered([
          `extension_doctor with projectPath: it reads the session leg by leg. With no session, extension_dev with projectPath and browser: "${browser(args)}".`,
          "extension_manifest_validate with projectPath: a match pattern that misses the page, a missing permission or a wrong path is the usual cause.",
          "extension_logs_read with level: \"error\" for every context, then read the place the symptom names: extension_inspect with the page's url and include: [\"summary\", \"console\", \"extension_roots\"] for a content script, extension_dom_snapshot with context set to the surface for a popup, side panel or options page.",
          "Say the cause in one sentence with the evidence that shows it, then fix it.",
          "extension_assert with the expectation that was failing (content-script-injected {url}, surface-rendered {surface} or background-worker-booted) and console-errors-empty.",
        ]),
        `${READ_EVERY_ANSWER} ${DONE_RULE}`,
        "Report the cause, the fix and each check's verdict, then name one next step.",
      ].join("\n\n"),
    hosted: {
      arguments: [
        { name: "symptom", description: "What does not happen, and on which page or surface.", required: true },
        PROJECT,
        HOSTED_BROWSER,
      ],
      render: (args) =>
        [
          `Debug ${stored(args)}. The symptom: ${args.symptom}`,
          "Use the extension-dev tools in this order, and change no code before step 4:",
          numbered([
            startSession(args),
            "extension_source_read with project, then with paths set to the manifest: a match pattern that misses the page, a missing permission or a wrong path is the usual cause.",
            "extension_logs_read with level: \"error\" for every context, then read the place the symptom names: extension_inspect with the page's url and include: [\"summary\", \"console\", \"extension_roots\"] for a content script, extension_dom_snapshot with context set to the surface for a popup, side panel or options page.",
            `Say the cause in one sentence with the evidence that shows it, then fix it: ${writeSource}`,
            "extension_assert with the expectation that was failing (content-script-injected {url}, surface-rendered {surface} or background-worker-booted) and console-errors-empty.",
          ]),
          `${READ_EVERY_ANSWER} ${PERSON_APPROVES} ${DONE_RULE}`,
          "Report the cause, the fix and each check's verdict, then name one next step.",
        ].join("\n\n"),
    },
  },
  {
    name: "prepare-store-submission",
    title: "Prepare a store submission as a draft",
    description: "Get an extension ready for a store and stop before anything goes to review.",
    arguments: [
      { name: "stores", description: "The stores, comma separated: chrome, firefox, edge, safari. Left out, chrome.", required: false },
      PROJECT_PATH,
    ],
    render: (args, options) => {
      const stores = storeList(args);
      const list = JSON.stringify(stores);
      const head = `Prepare ${project(args)} for these stores: ${stores.join(", ")}. Nothing goes to review in this task.`;
      const validate = `extension_manifest_validate with projectPath, browsers: ${list} and include: ["storeReadiness"]. Fix every buildBlocking error and report each store readiness line.`;

      if (!isToolListed("extension_approvals_request", options)) {
        return [
          head,
          "Use the extension-dev tools in this order:",
          numbered([
            validate,
            "extension_build with projectPath, zip: true and one browser a call. Never zip the source folder by hand.",
            "Report the store review risks the build answer names.",
          ]),
          READ_EVERY_ANSWER,
          "Report what is ready and what is missing, then name one next step. Starting this server with --features=local,platform lists the store submission tools.",
        ].join("\n\n");
      }

      return [
        head,
        "Use the extension-dev tools in this order:",
        numbered([validate, ...storeSteps(list, "projectPath")]),
        `${READ_EVERY_ANSWER} ${SUBMIT_RULE}`,
        STORE_REPORT,
      ].join("\n\n");
    },
    hosted: {
      arguments: [
        { name: "stores", description: "The stores, comma separated: chrome, firefox, edge, safari. Left out, chrome.", required: false },
        PROJECT,
      ],
      render: (args) => {
        const stores = storeList(args);

        return [
          `Prepare ${stored(args)} for these stores: ${stores.join(", ")}. Nothing goes to review in this task.`,
          "Use the extension-dev tools in this order:",
          numbered(storeSteps(JSON.stringify(stores), "project")),
          `${READ_EVERY_ANSWER} ${SUBMIT_RULE}`,
          STORE_REPORT,
        ].join("\n\n");
      },
    },
  },
];

const listed = (prompt: ServerPrompt) => ({
  name: prompt.name,
  title: prompt.title,
  description: prompt.description,
  arguments: prompt.arguments,
});

export function namedTools(text: string): string[] {
  return [...new Set(text.match(/(?<!")extension_[a-z_]+/g) ?? [])];
}

/* @invariant A PROMPT IS OFFERED ONLY WHERE EVERY TOOL IT NAMES IS LISTED.
 * The hosted server answers a prompt's hosted variant, and a prompt with no
 * hosted variant is not offered there; a hosted-only prompt is not offered
 * on the local server. Either server then renders each
 * prompt with its required arguments filled and drops any prompt whose text
 * names a tool the server does not list, so a prompt never sends an agent to
 * a tool it cannot call, and prompts/get refuses a name prompts/list left
 * out.
 */
export function offeredPrompts(options: ServerOptions, listedTool: ListedTool = (name) => isToolListed(name, options)): ServerPrompt[] {
  return PROMPTS.flatMap((prompt) => {
    const variant = options.hosted ? prompt.hosted : prompt.hostedOnly ? undefined : prompt;
    if (!variant) return [];

    const sample = Object.fromEntries(variant.arguments.filter((argument) => argument.required).map((argument) => [argument.name, argument.name]));
    if (!namedTools(variant.render(sample, options)).every(listedTool)) return [];

    return [{ ...prompt, arguments: variant.arguments, render: variant.render }];
  });
}

export function renderPrompt(name: string, given: Record<string, unknown> | undefined, options: ServerOptions, listedTool?: ListedTool): { description: string; text: string } {
  const offered = offeredPrompts(options, listedTool);
  const prompt = offered.find((entry) => entry.name === name);

  if (!prompt) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No prompt is named "${name}". Call prompts/list for the names: ${offered.map((entry) => entry.name).join(", ")}.`);
  }

  const args: Record<string, string> = {};

  for (const argument of prompt.arguments) {
    const value = String(given?.[argument.name] ?? "").trim();

    if (value) args[argument.name] = value;
    else if (argument.required) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `The prompt ${name} needs the argument "${argument.name}": ${argument.description} Call prompts/get again with it.`);
    }
  }

  return { description: prompt.description, text: prompt.render(args, options) };
}

export function installPromptHandlers(server: Server, options: ServerOptions, listedTool?: ListedTool): void {
  server.setRequestHandler("prompts/list", async () => ({ prompts: offeredPrompts(options, listedTool).map(listed) }));

  server.setRequestHandler("prompts/get", async (request) => {
    const rendered = renderPrompt(request.params.name, request.params.arguments, options, listedTool);

    return {
      description: rendered.description,
      messages: [{ role: "user" as const, content: { type: "text" as const, text: rendered.text } }],
    };
  });
}
