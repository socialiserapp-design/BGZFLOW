import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { postToolUseCapturesReads } from '../../hooks/lib/read-ledger.mjs';

const MKT_ROOT = path.join(os.homedir(), '.bgzflow', 'marketplaces', 'bgzflow-2-8-5', 'plugins', 'bgzflow');
const TARGETS = [
  { name: 'agy', root: path.join(os.homedir(), '.gemini', 'config', 'plugins', 'bgzflow-2-8-5'), agyRootHooks: true },
  { name: 'claude', root: path.join(os.homedir(), '.claude', 'plugins', 'cache', 'bgzflow-2-8-5', 'bgzflow', '2.8.5'), agyRootHooks: false },
  { name: 'codex', root: path.join(os.homedir(), '.codex', 'plugins', 'cache', 'bgzflow-2-8-5', 'bgzflow', '2.8.5'), agyRootHooks: false },
  { name: 'claude-legacy', root: path.join(os.homedir(), '.claude', 'bgzflow-plugin', 'release-2.8.5'), agyRootHooks: false },
];

const activeTargets = () => TARGETS.filter(t => fs.existsSync(t.root));

// Whole folders are copied recursively so every host reads the exact same hooks, tools, agents, and skills.
const SYNC_DIRS = [
  'hooks',
  'tools/foundation',
  'tools/training',
  'agents',
  'skills/bg-full-spectrum-audit',
  'skills/bg-marketing-system',
  'skills/local-lora-flywheel',
];
const SYNC_FILES = [
  'skills/bg-zero-defect-gate/SKILL.md',
  'skills/bg-orchestrator/SKILL.md',
  'skills/architect/SKILL.md',
  'skills/deslop/SKILL.md',
  'skills/bg-plain-english-builder/SKILL.md',
  'skills/whats-missing/SKILL.md',
  'skills/diagnosing-bugs/SKILL.md',
  'skills/bg-plain-english-builder/references/question-round.md',
];

export const AGY_POST_TOOL_MATCHER = '^(?:(?:[A-Za-z0-9_-]+[.:])?(?:read_file|view_file|view_file_outline|view_code_item|read_text_file|read_multiple_files|get_code_snippet|Read|run_command|write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|apply_patch|invoke_subagent|swarm|Bash|Shell|PowerShell|exec_command|Write|Edit|MultiEdit|Agent|Task)|mcp__.*)$';
export const HOST_POST_TOOL_MATCHER = '^(?:(?:[A-Za-z0-9_-]+[.:])?(?:Read|read_file|view_file|view_file_outline|view_code_item|read_text_file|read_multiple_files|get_code_snippet|Bash|PowerShell|Shell|exec_command|Write|Edit|MultiEdit|apply_patch|Agent|Task)|mcp__.*)$';

export function ensureReadCaptureInHookManifest(root, agyRootHooks = false) {
  const manifestPath = agyRootHooks ? path.join(root, 'hooks.json') : path.join(root, 'hooks', 'hooks.json');
  if (!fs.existsSync(manifestPath) || postToolUseCapturesReads(root)) return false;
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const entries = agyRootHooks ? parsed?.['bgzflow-foundation']?.PostToolUse : parsed?.hooks?.PostToolUse;
  if (!Array.isArray(entries) || !entries.length) return false;
  entries[0].matcher = agyRootHooks ? AGY_POST_TOOL_MATCHER : HOST_POST_TOOL_MATCHER;
  fs.writeFileSync(manifestPath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  return true;
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function listFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

function collectRelPaths() {
  const rels = [];
  for (const dir of SYNC_DIRS) {
    for (const rel of listFiles(path.join(MKT_ROOT, dir))) {
      const fullRel = `${dir}/${rel}`;
      if (fullRel !== 'hooks/hooks.json') rels.push(fullRel);
    }
  }
  for (const rel of SYNC_FILES) {
    if (fs.existsSync(path.join(MKT_ROOT, rel))) rels.push(rel);
  }
  return rels;
}

function collectSyncPairs() {
  const pairs = [];
  const targets = activeTargets();
  const rels = collectRelPaths();
  for (const fullRel of rels) {
    const src = path.join(MKT_ROOT, fullRel);
    for (const t of targets) {
      pairs.push({ rel: fullRel, src, dst: path.join(t.root, fullRel), label: `${t.name}:${fullRel}` });
    }
  }
  const hooksJsonSrc = path.join(MKT_ROOT, 'hooks', 'hooks.json');
  if (fs.existsSync(hooksJsonSrc)) {
    for (const t of targets.filter(x => !x.agyRootHooks)) {
      pairs.push({ rel: 'hooks/hooks.json', src: hooksJsonSrc, dst: path.join(t.root, 'hooks', 'hooks.json'), label: `${t.name}:hooks/hooks.json` });
    }
  }
  return { pairs, checkedCount: rels.length };
}

export function syncBgzflowInstalls() {
  ensureReadCaptureInHookManifest(MKT_ROOT, false);
  for (const item of collectSyncPairs().pairs) {
    fs.mkdirSync(path.dirname(item.dst), { recursive: true });
    fs.copyFileSync(item.src, item.dst);
  }
  for (const t of activeTargets()) {
    ensureReadCaptureInHookManifest(t.root, t.agyRootHooks);
  }
  return verifyBgzflowSync();
}

export function verifyBgzflowSync() {
  const { pairs, checkedCount } = collectSyncPairs();
  const mismatches = [];
  for (const item of pairs) {
    if (!fs.existsSync(item.dst) || sha256(item.dst) !== sha256(item.src)) {
      mismatches.push(item.label);
    }
  }
  if (fs.existsSync(MKT_ROOT) && !postToolUseCapturesReads(MKT_ROOT)) {
    mismatches.push('mkt:hooks/hooks.json(missing-read-matcher)');
  }
  for (const t of activeTargets()) {
    if (!postToolUseCapturesReads(t.root)) {
      mismatches.push(`${t.name}:${t.agyRootHooks ? 'hooks.json' : 'hooks/hooks.json'}(missing-read-matcher)`);
    }
  }
  return { ok: mismatches.length === 0, checkedCount, mismatches };
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isCliEntry) {
  const res = syncBgzflowInstalls();
  console.log(JSON.stringify(res));
  if (!res.ok) process.exitCode = 1;
}
