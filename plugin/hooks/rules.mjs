// Rules for the TS-01 gate: which tool calls are held for approval.
//
// A rule is { id, tool, match, why }. `tool` is a regular expression for the
// whole tool name. `match` is a regular expression searched in the call's
// text: the command for Bash, the file path for file tools, and the input as
// JSON for everything else.
//
// The user's file, ~/.claude/ts01-gate.json, can add rules under "hold",
// silence defaults under "allow", and set "mode": "strict" to hold every call
// that is not read-only. Rules marked `locked` cannot be allowed away: they
// guard the gate's own files.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CONFIG_NAME = "ts01-gate.json";
export const configPath = () => join(homedir(), ".claude", CONFIG_NAME);

const FILE_TOOLS = "Write|Edit|MultiEdit|NotebookEdit";
// A command starts the line or follows ; & | ( ` or $( .
const CMD = "(?:^|[;&|(`]|\\$\\()\\s*(?:sudo\\s+)?(?:\\S+=\\S*\\s+)*";

// A command built only from programs that read. Anything that could write or
// start another program (a redirect, a substitution, an unknown word) is not.
const READERS = /^(?:(?:cd|cat|head|tail|grep|ls|wc|diff|stat)(?:\s|$)|git\s+(?:diff|show|log|status|blame)(?:\s|$))/;
const onlyReads = (tool, text) =>
  tool === "Bash" && !/[>`(]|--output/.test(text) && text.split(/[;&|\n]+/).map((s) => s.trim()).filter(Boolean).every((s) => READERS.test(s));

export const DEFAULTS = Object.freeze([
  // The gate's own switches.
  { id: "gate-files", locked: true, tool: `Bash|${FILE_TOOLS}`, match: "ts01-gate|\\bpair\\.mjs|hooks/(?:keychain|gate|rules|scope)\\.mjs|\\.claude/settings[^/]*\\.json|hooks/hooks\\.json", unless: onlyReads, why: "Changes the gate's own rules or Claude Code settings" },

  // Deleting.
  { id: "rm", tool: "Bash", match: `${CMD}rm\\s+(?:\\S+\\s+)*?(?:-[a-zA-Z]*[rRf][a-zA-Z]*|--recursive|--force)(?:\\s|$)`, why: "Deletes files" },
  { id: "find-delete", tool: "Bash", match: "\\bfind\\b.*\\s-delete\\b", why: "Deletes files" },
  { id: "git-clean", tool: "Bash", match: "\\bgit\\s+(?:\\S+\\s+)*?clean\\s+(?:\\S+\\s+)*?-[a-zA-Z]*f", why: "Deletes untracked files" },
  { id: "disk", tool: "Bash", match: `${CMD}(?:dd\\s+.*\\bof=|mkfs|shred\\s|diskutil\\s+erase)`, why: "Overwrites a disk or file" },

  // Git history and shared branches.
  { id: "force-push", tool: "Bash", match: "\\bgit\\s+(?:\\S+\\s+)*?push\\b.*(?:\\s--force(?:-with-lease)?\\b|\\s-[a-zA-Z]*f\\b|\\s\\+\\S+|\\s--delete\\b|\\s--mirror\\b)", why: "Rewrites or deletes a remote branch" },
  { id: "reset-hard", tool: "Bash", match: "\\bgit\\s+(?:\\S+\\s+)*?reset\\s+(?:\\S+\\s+)*?--hard\\b", why: "Throws away local changes" },
  { id: "branch-delete", tool: "Bash", match: "\\bgit\\s+(?:\\S+\\s+)*?branch\\s+(?:\\S+\\s+)*?(?:-D\\b|--delete\\s+--force\\b)", why: "Deletes a branch" },
  { id: "pr-merge", tool: "Bash", match: "\\bgh\\s+(?:pr\\s+merge|repo\\s+delete|release\\s+(?:create|delete))\\b", why: "Merges, releases or deletes on GitHub" },

  // Deploying and publishing.
  { id: "deploy", tool: "Bash", match: "\\b(?:wrangler(?:@\\S+)?\\s+(?:\\S+\\s+)*?(?:deploy|publish)|vercel\\b.*\\s--prod\\b|netlify\\s+deploy\\b.*--prod\\b|firebase\\s+deploy|fly(?:ctl)?\\s+deploy|serverless\\s+deploy|cdk\\s+(?:deploy|destroy)|pulumi\\s+(?:up|destroy)|terraform\\s+(?:apply|destroy)|kubectl\\s+(?:apply|delete|replace)|helm\\s+(?:install|upgrade|uninstall)|docker\\s+push)\\b", why: "Deploys or changes live infrastructure" },
  { id: "publish", tool: "Bash", match: "\\b(?:(?:npm|pnpm|yarn|bun)\\s+publish|cargo\\s+publish|twine\\s+upload|gem\\s+push|pod\\s+trunk\\s+push)\\b", why: "Publishes a package" },

  // Databases.
  { id: "sql-drop", tool: ".*", match: "\\b(?:drop\\s+(?:table|database|schema|index)|truncate\\s+table)\\b", flags: "i", why: "Drops or empties database tables" },
  { id: "sql-delete-all", tool: ".*", match: "\\bdelete\\s+from\\s+[\\w.\"`\\[\\]]+\\s*(?:;|\"|'|$)", flags: "i", why: "Deletes every row of a table" },

  // Sending, paying and deleting through connected tools.
  { id: "mcp-send", tool: "mcp__.*(?:send|post|publish|reply|forward|invite|share|schedule)[^_]*(?:_.*)?", match: "", why: "Sends or publishes for you" },
  { id: "mcp-pay", tool: "mcp__.*(?:pay|purchase|buy|checkout|order|transfer|refund|charge|subscribe)[^_]*(?:_.*)?", match: "", why: "Spends or moves money" },
  { id: "mcp-delete", tool: "mcp__.*(?:delete|remove|trash|destroy|drop|merge|deploy)[^_]*(?:_.*)?", match: "", why: "Deletes, merges or deploys through a connected tool" },
]);

// Tools that only read. Strict mode lets these through.
const READ_ONLY = /^(?:Read|Grep|Glob|LS|NotebookRead|TodoWrite|TodoRead|WebSearch|WebFetch|Task|Agent|ToolSearch|Skill|AskUserQuestion|ExitPlanMode|EnterPlanMode)$/;

/** The text a rule is matched against, and the text the approver reads. */
export function callText(tool, input = {}) {
  if (tool === "Bash" && typeof input.command === "string") return input.command;
  if (new RegExp(`^(?:${FILE_TOOLS})$`).test(tool)) return String(input.file_path ?? input.notebook_path ?? "");
  return JSON.stringify(input);
}

function compile(rule) {
  if (!rule || typeof rule !== "object") throw new Error("a rule must be an object");
  const tool = new RegExp(`^(?:${rule.tool ?? ".*"})$`);
  const match = new RegExp(rule.match ?? "", rule.flags === "i" ? "i" : "");
  return { ...rule, toolRe: tool, matchRe: match };
}

const hits = (rule, tool, text) => rule.toolRe.test(tool) && rule.matchRe.test(text) && !(rule.locked && rule.unless?.(tool, text));

/**
 * Read the user's rules. A missing file means defaults. A file that cannot be
 * read as rules turns strict mode on, so a broken file never opens the gate.
 */
export function loadConfig(path = configPath()) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return parseConfig({});
    return { ...parseConfig({ mode: "strict" }), broken: `cannot read ${CONFIG_NAME}` };
  }
  try {
    return parseConfig(JSON.parse(raw));
  } catch (e) {
    return { ...parseConfig({ mode: "strict" }), broken: `${CONFIG_NAME} is not valid: ${e.message}` };
  }
}

export function parseConfig(cfg) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new Error("rules must be an object");
  if (cfg.mode !== undefined && cfg.mode !== "rules" && cfg.mode !== "strict") throw new Error('mode must be "rules" or "strict"');
  for (const k of ["hold", "allow"]) if (cfg[k] !== undefined && !Array.isArray(cfg[k])) throw new Error(`${k} must be a list`);
  const t = Number(cfg.timeout_s ?? 300);
  if (!Number.isFinite(t)) throw new Error("timeout_s must be a number");
  return {
    mode: cfg.mode ?? "rules",
    hold: [...DEFAULTS, ...(cfg.hold ?? []).map((r, i) => ({ id: `user-${i + 1}`, why: "Matches one of your rules", ...r, locked: false }))].map(compile),
    allow: (cfg.allow ?? []).map(compile),
    timeoutS: Math.min(Math.max(t, 1), 300),
  };
}

/** Returns null to let the call through, or { id, why } to hold it. */
export function evaluate(tool, input, config) {
  const text = callText(tool, input);
  const locked = config.hold.find((r) => r.locked && hits(r, tool, text));
  if (locked) return { id: locked.id, why: locked.why };
  if (config.allow.some((r) => hits(r, tool, text))) return null;
  const rule = config.hold.find((r) => hits(r, tool, text));
  if (rule) return { id: rule.id, why: rule.why };
  if (config.mode === "strict" && !READ_ONLY.test(tool)) return { id: "strict", why: config.broken ?? "Strict mode holds every action that can change something" };
  return null;
}
