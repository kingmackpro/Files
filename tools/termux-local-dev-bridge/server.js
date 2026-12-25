#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

const configuredRoot = process.env.DEV_BRIDGE_ROOT;
if (!configuredRoot) {
  console.error("DEV_BRIDGE_ROOT is required; set it to one trusted project directory.");
  process.exit(2);
}
const ROOT = await fs.realpath(path.resolve(configuredRoot));
const MAX_FILE = 256 * 1024;
const MAX_OUTPUT = 32 * 1024;
const BLOCKED_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".ssh", ".gnupg", ".aws"]);
const BLOCKED_NAMES = [/^\\.env($|\\.)/i, /\\.(pem|key|p12|pfx|keystore)$/i, /(^|\\.)(id_rsa|id_ed25519)$/i, /credentials/i, /secrets?/i];

function blocked(rel) {
  return rel.split(/[\\\\/]+/).filter(Boolean).some(part =>
    BLOCKED_DIRS.has(part) || BLOCKED_NAMES.some(rx => rx.test(part))
  );
}
function relativePath(value) {
  if (typeof value !== "string" || !value || path.isAbsolute(value) || value.includes("\\0")) {
    throw new Error("Provide a non-empty relative project path.");
  }
  const rel = path.normalize(value);
  if (rel === ".." || rel.startsWith(".." + path.sep)) throw new Error("Path escapes project root.");
  if (blocked(rel)) throw new Error("Access to this path is blocked.");
  return rel;
}
async function inside(value, allowMissing = false) {
  const rel = relativePath(value);
  const target = path.resolve(ROOT, rel);
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) throw new Error("Path escapes project root.");
  try {
    const real = await fs.realpath(target);
    if (real !== ROOT && !real.startsWith(ROOT + path.sep)) throw new Error("Symlinks outside project root are blocked.");
    if (blocked(path.relative(ROOT, real))) throw new Error("Access to this path is blocked.");
    return { rel, target: real };
  } catch (e) {
    if (!allowMissing || e.code !== "ENOENT") throw e;
    const parent = await fs.realpath(path.dirname(target));
    if (parent !== ROOT && !parent.startsWith(ROOT + path.sep)) throw new Error("Parent directory escapes project root.");
    return { rel, target };
  }
}
const text = value => ({ content: [{ type: "text", text: String(value) }] });

async function walk(dir, prefix = "", out = [], depth = 0) {
  if (depth > 5 || out.length >= 500) return out;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a,b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (out.length >= 500) break;
    const rel = prefix ? prefix + "/" + ent.name : ent.name;
    if (blocked(rel) || ent.isSymbolicLink()) continue;
    out.push((ent.isDirectory() ? "DIR  " : "FILE ") + rel);
    if (ent.isDirectory()) await walk(path.join(dir, ent.name), rel, out, depth + 1);
  }
  return out;
}

const server = new McpServer({ name: "termux-local-dev-bridge", version: "1.0.0" });

server.registerTool("project_info", {
  description: "Show the configured project root and its top-level entries.",
  inputSchema: {}
}, async () => {
  const entries = (await fs.readdir(ROOT)).filter(x => !blocked(x)).slice(0, 100);
  return text(JSON.stringify({ root: ROOT, entries }, null, 2));
});

server.registerTool("list_files", {
  description: "List project files, skipping secret paths, dependency folders, and symlinks.",
  inputSchema: { path: z.string().optional().default(".") }
}, async ({ path: rel }) => {
  const target = rel === "." ? ROOT : (await inside(rel)).target;
  if (!(await fs.stat(target)).isDirectory()) throw new Error("Path is not a directory.");
  return text((await walk(target, rel === "." ? "" : rel)).join("\n") || "(empty)");
});

server.registerTool("read_file", {
  description: "Read a UTF-8 text file within the project (maximum 256 KiB).",
  inputSchema: { path: z.string() }
}, async ({ path: rel }) => {
  const target = (await inside(rel)).target;
  const stat = await fs.stat(target);
  if (!stat.isFile()) throw new Error("Path is not a regular file.");
  if (stat.size > MAX_FILE) throw new Error("File exceeds 256 KiB.");
  return text(await fs.readFile(target, "utf8"));
});

server.registerTool("write_file", {
  description: "Create or replace a UTF-8 file within the project. Parent directories must already exist.",
  inputSchema: {
    path: z.string(),
    content: z.string().max(MAX_FILE),
    overwrite: z.boolean().optional().default(false)
  }
}, async ({ path: rel, content, overwrite }) => {
  const { target } = await inside(rel, true);
  try {
    const st = await fs.lstat(target);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error("Target must be a regular file, not a symlink.");
    if (!overwrite) throw new Error("File exists; set overwrite=true to replace it.");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  await fs.writeFile(target, content, { encoding: "utf8", flag: overwrite ? "w" : "wx" });
  return text("Wrote " + rel + " (" + Buffer.byteLength(content, "utf8") + " bytes).");
});

function validateCommand(command, args) {
  if (!Array.isArray(args) || args.length > 20 || args.some(x => typeof x !== "string" || x.length > 500)) {
    throw new Error("Invalid command arguments.");
  }
  const joined = args.join(" ");
  if (/[;&|$<>\n\r]/.test(joined)) throw new Error("Shell metacharacters are not allowed.");
  if (command === "git") {
    if (!["status", "status --short", "diff", "diff --stat", "log --oneline -n 10"].includes(joined)) {
      throw new Error("Allowed Git commands: status, status --short, diff, diff --stat, log --oneline -n 10.");
    }
  } else if (command === "node") {
    if (args.length !== 2 || args[0] !== "--check") throw new Error("Only node --check <file> is allowed.");
    relativePath(args[1]);
  } else if (command === "npm") {
    if (args.length !== 2 || args[0] !== "run" || !["test", "build", "lint", "check"].includes(args[1])) {
      throw new Error("Only npm run test|build|lint|check is allowed.");
    }
  } else {
    throw new Error("Allowed commands: git, node, npm.");
  }
}

server.registerTool("run_command", {
  description: "Run allowlisted checks. npm scripts execute project code with Termux app permissions; only use trusted projects.",
  inputSchema: {
    command: z.string(),
    args: z.array(z.string()).default([]),
    timeout_ms: z.number().int().min(1000).max(60000).optional().default(20000)
  }
}, async ({ command, args, timeout_ms }) => {
  validateCommand(command, args);
  const child = spawn(command, args, {
    cwd: ROOT, shell: false,
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  const append = chunk => { if (output.length < MAX_OUTPUT) output += chunk.toString("utf8").slice(0, MAX_OUTPUT - output.length); };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  const status = await new Promise(resolve => {
    const timer = setTimeout(() => { child.kill("SIGTERM"); resolve({ code: null, timedOut: true }); }, timeout_ms);
    child.on("error", e => { clearTimeout(timer); resolve({ code: null, error: e.message }); });
    child.on("close", code => { clearTimeout(timer); resolve({ code, timedOut: false }); });
  });
  return text(JSON.stringify({ command, args, ...status, output }, null, 2));
});

server.registerTool("git_status", {
  description: "Show Git status for the configured project.",
  inputSchema: {}
}, async () => {
  const child = spawn("git", ["status", "--short"], { cwd: ROOT, shell: false });
  let out = "";
  child.stdout.on("data", c => out += c.toString());
  child.stderr.on("data", c => out += c.toString());
  const code = await new Promise(resolve => child.on("close", resolve));
  return text("exit=" + code + "\n" + out);
});

server.registerTool("git_diff", {
  description: "Show the unstaged Git diff, truncated to 32 KiB.",
  inputSchema: {}
}, async () => {
  const child = spawn("git", ["diff"], { cwd: ROOT, shell: false });
  let out = "";
  const append = c => { if (out.length < MAX_OUTPUT) out += c.toString().slice(0, MAX_OUTPUT - out.length); };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  const code = await new Promise(resolve => child.on("close", resolve));
  return text("exit=" + code + "\n" + out);
});

await server.connect(new StdioServerTransport());
