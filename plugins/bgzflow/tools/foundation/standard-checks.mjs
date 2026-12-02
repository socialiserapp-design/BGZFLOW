import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SOURCE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.swift', '.kt', '.go', '.rs']);
const TEXT_CONFIG_EXT = new Set([...SOURCE_EXT, '.json', '.yml', '.yaml', '.toml', '.sh', '.ps1', '.sql', '.html', '.css', '.md']);
const DIFF_MAX_BUFFER = 256 * 1024 * 1024;
const GIT_TIMEOUT_MS = 120000;
const UNTRACKED_MAX_BYTES = 1024 * 1024;
export const MAX_CHANGE_FILES = 2000;
export const MAX_CHANGE_ADDED_LINES = 200000;

export function isSourcePath(relPath) {
  return SOURCE_EXT.has(path.extname(String(relPath || '')).toLowerCase());
}

export function isGeneratedOrVendoredPath(relPath) {
  const p = String(relPath || '').replace(/\\/g, '/').toLowerCase();
  if (!p) return false;
  if (/(^|\/)(node_modules|dist|build)\//.test(p)) return true;
  if (p.startsWith('node_modules/') || p.startsWith('dist/') || p.startsWith('build/')) return true;
  if (p.includes('.min.')) return true;
  if (p.endsWith('.lock') || p.endsWith('.snap')) return true;
  if (/(^|\/)\.bgzflow\//.test(p)) return true;
  if (/(^|\/)(__generated__|generated|vendor|vendored)\//.test(p)) return true;
  if (/\.generated\.[a-z0-9]+$/.test(p)) return true;
  return false;
}

// A credential file that git tracks or does not ignore. Example and template files are allowed.
export function isEnvFilePath(relPath) {
  const base = String(relPath || '').replace(/\\/g, '/').toLowerCase().split('/').pop();
  if (base !== '.env' && !base.startsWith('.env.')) return false;
  return !/\.(example|sample|template|dist|defaults)$/.test(base);
}

export function isSensitivePath(relPath) {
  const p = String(relPath || '').replace(/\\/g, '/').toLowerCase();
  if (!p) return false;
  const base = p.split('/').pop();
  if (base === '.env' || base.startsWith('.env.')) return true;
  return /\.(pem|key|p12|pfx)$/.test(p);
}

export function scanFileSizeFindings(changedFiles = [], { maxLines = 800 } = {}) {
  const findings = [];
  for (const f of changedFiles) {
    if (!f || !isSourcePath(f.path) || isGeneratedOrVendoredPath(f.path)) continue;
    const grew = Number(f.added || 0) > Number(f.removed || 0);
    if (Number.isFinite(f.lines) && f.lines > maxLines && grew) {
      findings.push({
        rule: 'fileSize',
        file: f.path,
        line: f.lines,
        message: 'file has ' + f.lines + ' lines, limit ' + maxLines + ', and grew in this change',
      });
    }
  }
  return findings;
}

function git(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: DIFF_MAX_BUFFER });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout: String(res.stdout || ''),
    stderr: String(res.stderr || ''),
    error: res.error ? { code: res.error.code || '', message: String(res.error.message || '') } : null,
  };
}

function gitFailure(res) {
  if (res.error) return 'git diff failed: ' + (res.error.code || res.error.message);
  if (!res.ok) return 'git diff failed with exit code ' + String(res.status);
  return '';
}

function resolveBase(cwd, explicitBase) {
  if (explicitBase) {
    const check = git(cwd, ['rev-parse', '--verify', '--quiet', explicitBase]);
    return check.ok ? { base: String(check.stdout || '').trim(), reason: '' } : { base: '', reason: 'base ref not found: ' + explicitBase };
  }
  for (const ref of ['origin/main', 'main', 'master']) {
    const exists = git(cwd, ['rev-parse', '--verify', '--quiet', ref]);
    if (!exists.ok) continue;
    const mb = git(cwd, ['merge-base', 'HEAD', ref]);
    if (mb.ok && String(mb.stdout || '').trim()) return { base: String(mb.stdout || '').trim(), reason: '' };
  }
  return { base: '', reason: 'no base ref found (origin/main, main, master)' };
}

function parseDiff(text, files, sensitive) {
  let cur = null;
  let newLine = 0;
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('diff --git ')) { cur = null; continue; }
    if (line.startsWith('+++ ')) {
      const raw = line.slice(4).trim();
      if (raw === '/dev/null') { cur = null; continue; }
      const rel = raw.replace(/^b\//, '');
      if (isGeneratedOrVendoredPath(rel)) { cur = null; continue; }
      if (isSensitivePath(rel)) { sensitive.add(rel); cur = null; continue; }
      if (!files.has(rel)) files.set(rel, { path: rel, added: 0, removed: 0, addedLines: [], lines: undefined });
      cur = files.get(rel);
      continue;
    }
    if (line.startsWith('--- ')) continue;
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) { newLine = Number(m[1]); continue; }
    if (!cur) continue;
    if (line.startsWith('+')) {
      cur.added += 1;
      cur.addedLines.push({ file: cur.path, line: newLine, text: line.slice(1) });
      newLine += 1;
    } else if (line.startsWith('-')) {
      cur.removed += 1;
    } else if (line.startsWith(' ')) {
      newLine += 1;
    }
  }
}

function numstatTotals(text) {
  let files = 0;
  let added = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    files += 1;
    const count = Number(parts[0]);
    if (Number.isFinite(count)) added += count;
  }
  return { files, added };
}

function countLines(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) return undefined;
    const text = fs.readFileSync(filePath, 'utf8');
    if (text === '') return 0;
    const parts = text.split(/\r?\n/);
    return parts[parts.length - 1] === '' ? parts.length - 1 : parts.length;
  } catch {
    return undefined;
  }
}

function isTextOrSourcePath(relPath) {
  return TEXT_CONFIG_EXT.has(path.extname(String(relPath || '')).toLowerCase());
}

function tooLarge(reason, base) {
  return { skipped: true, gitRepo: true, hard: true, tooLarge: true, reason, base, files: [], addedLines: [], sensitiveFiles: [] };
}

function failed(reason, base) {
  return { skipped: true, gitRepo: true, hard: true, tooLarge: false, reason, base, files: [], addedLines: [], sensitiveFiles: [] };
}

export function collectChangeSet(codeDir, { base = '', maxFiles = MAX_CHANGE_FILES, maxAddedLines = MAX_CHANGE_ADDED_LINES } = {}) {
  const cwd = path.resolve(codeDir);
  const inside = git(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || String(inside.stdout || '').trim() !== 'true') {
    return { skipped: true, gitRepo: false, hard: false, tooLarge: false, reason: 'code directory is not a git repository', base: '', files: [], addedLines: [], sensitiveFiles: [] };
  }
  const explicitBase = String(base || '').trim();
  let resolved = resolveBase(cwd, explicitBase);
  if (!resolved.base && explicitBase) return failed(resolved.reason, '');
  if (!resolved.base) {
    const head = git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (!head.ok) return { skipped: true, gitRepo: true, hard: false, tooLarge: false, reason: 'no base ref found (origin/main, main, master)', base: '', files: [], addedLines: [], sensitiveFiles: [] };
    resolved = { base: String(head.stdout || '').trim(), reason: '' };
  }
  const shortBase = resolved.base.slice(0, 12);
  const limitFiles = Number.isFinite(Number(maxFiles)) && Number(maxFiles) > 0 ? Number(maxFiles) : MAX_CHANGE_FILES;
  const limitLines = Number.isFinite(Number(maxAddedLines)) && Number(maxAddedLines) > 0 ? Number(maxAddedLines) : MAX_CHANGE_ADDED_LINES;

  const committedStat = git(cwd, ['diff', '--numstat', resolved.base + '..HEAD']);
  const committedFailure = gitFailure(committedStat);
  if (committedFailure) return failed(committedFailure, resolved.base);
  const workingStat = git(cwd, ['diff', '--numstat', 'HEAD']);
  const workingFailure = gitFailure(workingStat);
  if (workingFailure) return failed(workingFailure, resolved.base);
  const committedTotals = numstatTotals(committedStat.stdout);
  const workingTotals = numstatTotals(workingStat.stdout);
  const fileCount = committedTotals.files + workingTotals.files;
  const addedCount = committedTotals.added + workingTotals.added;
  if (fileCount > limitFiles || addedCount > limitLines) {
    return tooLarge('change since ' + shortBase + ' is too large to check (' + fileCount + ' files, ' + addedCount + ' added lines): pass --base <commit where this work started>', resolved.base);
  }

  const committed = git(cwd, ['diff', '--no-color', '-U0', resolved.base + '..HEAD']);
  const committedDiffFailure = gitFailure(committed);
  if (committedDiffFailure) return failed(committedDiffFailure, resolved.base);
  const working = git(cwd, ['diff', '--no-color', '-U0', 'HEAD']);
  const workingDiffFailure = gitFailure(working);
  if (workingDiffFailure) return failed(workingDiffFailure, resolved.base);

  const files = new Map();
  const sensitive = new Set();
  parseDiff(committed.stdout, files, sensitive);
  parseDiff(working.stdout, files, sensitive);

  const untracked = git(cwd, ['ls-files', '--others', '--exclude-standard']);
  // New files that git cannot list are never treated as checked.
  if (!untracked.ok) {
    const why = untracked.error ? (untracked.error.code || untracked.error.message) : 'exit code ' + String(untracked.status);
    return failed('git could not list new files: ' + why, resolved.base);
  }
  {
    const baseTime = git(cwd, ['show', '-s', '--format=%ct', resolved.base]);
    const baseMs = baseTime.ok ? Number(String(baseTime.stdout || '').trim()) * 1000 : 0;
    const candidates = [];
    for (const rel of String(untracked.stdout || '').split(/\r?\n/)) {
      if (!rel || files.has(rel)) continue;
      if (isGeneratedOrVendoredPath(rel)) continue;
      if (!isTextOrSourcePath(rel) && !isSensitivePath(rel)) continue;
      let stat = null;
      try { stat = fs.statSync(path.join(cwd, rel)); } catch { continue; }
      if (!stat.isFile() || !(stat.mtimeMs > baseMs)) continue;
      if (isSensitivePath(rel)) { sensitive.add(rel); continue; }
      if (stat.size > UNTRACKED_MAX_BYTES) continue;
      candidates.push(rel);
    }
    if (candidates.length > limitFiles) {
      // Name the folder that holds most of them: it is usually output that belongs in .gitignore.
      const byFolder = new Map();
      for (const rel of candidates) {
        const folder = rel.split('/').slice(0, -1).slice(0, 2).join('/') || '.';
        byFolder.set(folder, (byFolder.get(folder) || 0) + 1);
      }
      const [topFolder, topCount] = [...byFolder.entries()].sort((a, b) => b[1] - a[1])[0];
      return tooLarge('change since ' + shortBase + ' is too large to check (' + candidates.length + ' untracked files, ' + topCount + ' under ' + topFolder + '): commit the new work, or add output folders to .gitignore', resolved.base);
    }
    for (const rel of candidates) {
      let text = '';
      try { text = fs.readFileSync(path.join(cwd, rel), 'utf8'); } catch { continue; }
      const parts = text.split(/\r?\n/);
      const count = parts[parts.length - 1] === '' ? parts.length - 1 : parts.length;
      const addedLines = [];
      for (let i = 0; i < count; i++) addedLines.push({ file: rel, line: i + 1, text: parts[i] });
      files.set(rel, { path: rel, added: count, removed: 0, addedLines, lines: count });
    }
  }

  const list = Array.from(files.values());
  for (const f of list) {
    if (f.lines === undefined) f.lines = countLines(path.join(cwd, f.path));
  }
  const addedLines = [];
  for (const f of list) {
    for (const line of f.addedLines) addedLines.push(line);
  }
  // Credential files are never read here: only their names are reported.
  // isNew is false when the base already tracked the file, so an old practice never blocks new work.
  const sensitiveFiles = [...sensitive]
    .filter(rel => fs.existsSync(path.join(cwd, rel)))
    .map(rel => ({ path: rel, isNew: !git(cwd, ['cat-file', '-e', resolved.base + ':' + rel]).ok }));
  return { skipped: false, gitRepo: true, hard: false, tooLarge: false, reason: '', base: resolved.base, files: list, addedLines, sensitiveFiles };
}