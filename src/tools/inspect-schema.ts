// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import {
  SESSION_BROWSER,
  SESSION_PROJECT_PATH,
} from "../lib/common-schema";
import { LIVE_SESSION_CLAUSE } from "../lib/live-session-words";
import { HTML_DEFAULT_MAX_BYTES } from "../lib/html-cap";
import { TARGET_ID_PROPERTY } from "../lib/target-pick";

export const schema = {
  name: "extension_inspect",
  description:
    `Inspect a web page or targetId, opening url in a new tab if none shows it. Answers html, dom, console and selector counts, closed shadow roots; extension_dom_snapshot reads a surface, extension_element_act acts, extension_eval runs code, extension_logs_read has console history. Firefox: agent bridge; deepDom and surface probes need allowEval. ${LIVE_SESSION_CLAUSE}`,
  inputSchema: {
    type: "object" as const,
    properties: {
      projectPath: SESSION_PROJECT_PATH,
      url: {
        type: "string",
        description:
          "A tab's url part, a full url or an extension page.",
      },
      targetId: TARGET_ID_PROPERTY,
      probe: {
        type: "array",
        items: { type: "string" },
        description:
          "CSS selectors to count and sample.",
      },
      include: {
        type: "array",
        items: {
          type: "string",
          enum: [
            "html",
            "summary",
            "meta",
            "dom_snapshot",
            "console",
            "extension_roots",
          ],
        },
        default: ["summary", "meta", "console"],
        description: "Sections to answer.",
      },
      browser: SESSION_BROWSER,
      maxBytes: {
        type: "number",
        default: HTML_DEFAULT_MAX_BYTES,
        description: "Byte cap on the html and on the dom_snapshot rows (0 = none).",
      },
      deepDom: {
        type: "boolean",
        default: false,
        description:
          "Pierce closed shadow roots; other open roots are not crossed.",
      },
    },
    required: ["projectPath"],
  },
};
