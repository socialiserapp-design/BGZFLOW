import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

const MKT_ROOT = path.join(os.homedir(), '.bgzflow', 'marketplaces', 'bgzflow-2-8-5', 'plugins', 'bgzflow');
const TARGETS = [
  { name: 'agy', root: path.join(os.homedir(), '.gemini', 'config', 'plugins', 'bgzflow-2-8-5'), agyRootHooks: true },
  { name: 'claude', root: path.join(os.homedir(), '.claude', 'plugins', 'cache', 'bgzflow-2-8-5', 'bgzflow', '2.8.5'), agyRootHooks: false },
  { name: 'codex', root: path.join(os.homedir(), '.codex', 'plugins', 'cache', 'bgzflow-2-8-5', 'bgzflow', '2.8.5'), agyRootHooks: false },
  { name: 'claude-legacy', root: path.join(os.homedir(), '.claude', 'bgzflow-plugin', 'release-2.8.5'), agyRootHooks: false },
];

const activeTargets = () => TARGETS.filter(t => fs.existsSync(t.root));

// Whole folders are copied recursively: tools/foundation carries every engine module and its tests,
// and the audit skill travels with its references/ and agents/ so every host reads the same method.
const SYNC_DIRS = ['hooks', 'tools/foundation', 'agents', 'skills/bg-full-spectrum-audit'];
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
  for (const item of collectSyncPairs().pairs) {
    fs.mkdirSync(path.dirname(item.dst), { recursive: true });
    fs.copyFileSync(item.src, item.dst);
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
  return { ok: mismatches.length === 0, checkedCount, mismatches };
}

const isCliEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isCliEntry) {
  const res = syncBgzflowInstalls();
  console.log(JSON.stringify(res));
  if (!res.ok) process.exitCode = 1;
}
