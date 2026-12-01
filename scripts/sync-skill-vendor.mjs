// ███╗   ███╗ ██████╗██████╗
// ████╗ ████║██╔════╝██╔══██╗
// ██╔████╔██║██║     ██████╔╝
// ██║╚██╔╝██║██║     ██╔═══╝
// ██║ ╚═╝ ██║╚██████╗██║
// ╚═╝     ╚═╝ ╚═════╝╚═╝
// Apache License 2.0 (c) 2026 Cezar Augusto and the extension.dev collaborators

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { skillEntry } from "@modelcontextprotocol/server/ext/skills";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");

const REPOSITORY = "github.com/extensiondev/skill";
const SKILLS = ["browser-extension"];
const PIN_FILE = "skill-pin.json";
const MAX_FILE_BYTES = 100_000;
const MAX_SKILL_BYTES = 400_000;
const SYNC_COMMAND = "node scripts/sync-skill-vendor.mjs --source <skill checkout>";

function option(name) {
  const at = process.argv.indexOf(`--${name}`);

  return at >= 0 ? process.argv[at + 1] : undefined;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function git(source, args) {
  const ran = spawnSync("git", ["-C", source, ...args], { maxBuffer: 64 * 1024 * 1024 });

  return ran.status === 0 ? ran.stdout : null;
}

function linkedFiles(text, from) {
  const out = [];

  for (const match of text.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(match[1]) || match[1].startsWith("/")) continue;

    const target = path.posix.normalize(path.posix.join(path.posix.dirname(from), match[1]));

    if (!target.startsWith("..")) out.push(target);
  }

  return out;
}

function skillFilesAt(source, commit, name) {
  const base = `skills/${name}`;
  const files = new Map();
  const queue = ["SKILL.md"];

  while (queue.length > 0) {
    const rel = queue.shift();

    if (files.has(rel)) continue;

    const bytes = git(source, ["show", `${commit}:${base}/${rel}`]);

    if (bytes === null) {
      if (rel === "SKILL.md") throw new Error(`Commit ${commit} of ${source} has no ${base}/SKILL.md; pass --commit with a commit of ${REPOSITORY} that carries the skill.`);

      throw new Error(`${base}/SKILL.md at commit ${commit} links ${rel}, which that commit does not carry; fix the link in the skill repository, then run ${SYNC_COMMAND} again.`);
    }

    files.set(rel, bytes);

    if (rel.endsWith(".md")) queue.push(...linkedFiles(bytes.toString("utf8"), rel));
  }

  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}

function filesUnder(root, dir = root) {
  const out = [];

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) out.push(...filesUnder(root, full));
    else out.push(path.relative(root, full).split(path.sep).join("/"));
  }

  return out.sort();
}

function frontmatterField(text, field) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const line = block ? new RegExp(`^${field}:[ \\t]*(.+)$`, "m").exec(block[1]) : null;

  return line ? line[1].trim().replace(/^(["'])(.*)\1$/, "$2") : "";
}

function metadataVersion(text) {
  const found = /^metadata:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+version:[ \t]*(.+)$/m.exec(text);

  return found ? found[1].trim().replace(/^(["'])(.*)\1$/, "$2") : "";
}

async function servedRefusal(name, dir, files) {
  try {
    await skillEntry(name, Object.fromEntries(files.map((rel) => [rel, fs.readFileSync(path.join(dir, rel))])));

    return "";
  } catch (error) {
    const lines = String(error instanceof Error ? error.message : error).split("\n").map((line) => line.trim()).filter(Boolean);

    return (lines.length > 1 ? lines.slice(1) : lines).join("; ");
  }
}

async function problemsOf(vendorDir, source) {
  const pinPath = path.join(vendorDir, PIN_FILE);
  const inside = path.relative(pkgRoot, vendorDir);
  const where = (rel) => path.join(inside.startsWith("..") ? vendorDir : inside, rel).split(path.sep).join("/");
  const problems = [];

  if (!fs.existsSync(pinPath)) return [`${where(PIN_FILE)} is missing, so the vendored skill names no commit of ${REPOSITORY}; run ${SYNC_COMMAND} to write it.`];

  const pin = JSON.parse(fs.readFileSync(pinPath, "utf8"));
  const short = String(pin.commit).slice(0, 7);
  const resync = `run ${SYNC_COMMAND} --commit ${short} to copy it again, since a hand edit here is lost at the next sync.`;
  const sourceHolds = Boolean(source) && git(source, ["cat-file", "-e", `${pin.commit}^{commit}`]) !== null;

  for (const [name, skill] of Object.entries(pin.skills)) {
    const dir = path.join(vendorDir, name);
    const onDisk = fs.existsSync(dir) ? filesUnder(dir) : [];
    const pinned = Object.keys(skill.files);
    let total = 0;

    for (const rel of onDisk.filter((file) => !pinned.includes(file))) {
      problems.push(`${where(`${name}/${rel}`)} is not a file of the skill at commit ${short} of ${REPOSITORY}; delete it, or ${resync}`);
    }

    for (const rel of pinned) {
      const file = path.join(dir, rel);

      if (!fs.existsSync(file)) {
        problems.push(`${where(`${name}/${rel}`)} is missing though commit ${short} of ${REPOSITORY} carries it; ${resync}`);
        continue;
      }

      const bytes = fs.readFileSync(file);
      const upstream = sourceHolds ? git(source, ["show", `${pin.commit}:skills/${name}/${rel}`]) : null;
      total += bytes.length;

      if (sha256(bytes) !== skill.files[rel].sha256 || bytes.length !== skill.files[rel].size || (upstream !== null && !upstream.equals(bytes))) {
        problems.push(`${where(`${name}/${rel}`)} differs from commit ${short} of ${REPOSITORY}; ${resync}`);
      }

      if (!rel.endsWith(".md") || !Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes)) {
        problems.push(`${where(`${name}/${rel}`)} is not a UTF-8 Markdown file, the only kind of file a client loads from a served skill; take it out of the skill in the skill repository, then run ${SYNC_COMMAND} again.`);
      }

      if (bytes.length > MAX_FILE_BYTES) {
        problems.push(`${where(`${name}/${rel}`)} is ${bytes.length} bytes, over the ${MAX_FILE_BYTES} bytes Claude Code loads per file of a served skill; shorten or split it in the skill repository, then run ${SYNC_COMMAND} again.`);
      }
    }

    if (total > MAX_SKILL_BYTES) {
      problems.push(`${where(name)} is ${total} bytes, over the ${MAX_SKILL_BYTES} bytes Claude Code loads per served skill; shorten it in the skill repository, then run ${SYNC_COMMAND} again.`);
    }

    const manifest = path.join(dir, "SKILL.md");
    const named = fs.existsSync(manifest) ? frontmatterField(fs.readFileSync(manifest, "utf8"), "name") : name;

    if (named !== name) {
      problems.push(`${where(`${name}/SKILL.md`)} names the skill "${named}" in its frontmatter, and a served skill's folder and name have to match; rename one in the skill repository, then run ${SYNC_COMMAND} again.`);
    }

    const refusal = fs.existsSync(manifest) ? await servedRefusal(name, dir, onDisk) : "";

    if (refusal) {
      problems.push(`${where(`${name}/SKILL.md`)} is a skill the server would refuse to serve (${refusal}); fix its frontmatter in the skill repository, then run ${SYNC_COMMAND} again.`);
    }
  }

  return problems;
}

async function check(vendorDir, source) {
  const problems = await problemsOf(vendorDir, source);

  if (problems.length === 0) return true;

  const more = problems.length > 1 ? ` (${problems.length - 1} more: ${problems.slice(1).map((problem) => problem.split(" ")[0]).join(", ")})` : "";

  process.stderr.write(`${problems[0]}${more}\n`);

  return false;
}

async function sync(vendorDir, source, rev) {
  const resolved = git(source, ["rev-parse", "--verify", `${rev}^{commit}`]);

  if (resolved === null) throw new Error(`${source} is not a checkout of ${REPOSITORY} that holds ${rev}; pass --source with the skill checkout and --commit with a commit it has fetched.`);

  const commit = resolved.toString("utf8").trim();
  const pin = { repository: `https://${REPOSITORY}`, commit, skills: {} };

  for (const name of SKILLS) {
    const files = skillFilesAt(source, commit, name);
    const dir = path.join(vendorDir, name);

    fs.rmSync(dir, { recursive: true, force: true });

    for (const [rel, bytes] of files) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), bytes);
    }

    pin.skills[name] = {
      version: metadataVersion(files.get("SKILL.md").toString("utf8")),
      bytes: [...files.values()].reduce((sum, bytes) => sum + bytes.length, 0),
      files: Object.fromEntries([...files].map(([rel, bytes]) => [rel, { sha256: sha256(bytes), size: bytes.length }])),
    };

    process.stderr.write(`synced ${name}: ${files.size} files, ${pin.skills[name].bytes} bytes\n`);
  }

  fs.writeFileSync(path.join(vendorDir, PIN_FILE), `${JSON.stringify(pin, null, 2)}\n`, "utf8");
  process.stderr.write(`Vendored commit ${commit} of ${REPOSITORY} into ${vendorDir}\n`);

  return check(vendorDir, source);
}

async function main() {
  const vendorDir = path.resolve(option("vendor") ?? path.join(pkgRoot, "bundled/skills"));
  const named = option("source");
  const source = path.resolve(named ?? path.join(pkgRoot, "../skill"));

  if (process.argv.includes("--check")) return check(vendorDir, named || fs.existsSync(path.join(source, ".git")) ? source : "");

  return sync(vendorDir, source, option("commit") ?? "origin/main");
}

try {
  process.exitCode = (await main()) ? 0 : 1;
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
