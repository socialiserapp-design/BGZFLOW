import fs from 'node:fs';
import path from 'node:path';
import { isGeneratedOrVendoredPath, isSensitivePath } from './standard-checks.mjs';
import { ENGINE_VERSION, canonicalJson, countLines, runGit, sha256 } from './full-audit-store.mjs';

// Master Coverage Ledger: every owned source file in scope with its SHA-256 and line count,
// sliced into dependency-aware reading chunks. Nothing is dropped silently: a file that is not
// in the ledger is listed with the reason it was left out.

export const CHUNK_LIMITS = { min: 500, target: 1000, max: 1500 };
export const DEFAULT_MAX_FILE_BYTES = 1500000;
// Source code files (e.g. a 44,000-line server god file) are NEVER silently dropped at 1.5 MB.
export const DEFAULT_MAX_CODE_BYTES = 25000000;
export const GOD_FILE_WARN_LINES = 600;
export const GOD_FILE_CRITICAL_LINES = 2000;

const SOURCE_CODE_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.swift', '.kt', '.go', '.rs', '.java', '.rb', '.php', '.cs',
  '.c', '.cc', '.cpp', '.h', '.m', '.dart', '.sql', '.sh', '.ps1', '.cmd', '.bat', '.vue', '.svelte',
]);
const DATA_OR_STYLE_EXT = new Set(['.css', '.scss', '.html', '.json', '.yml', '.yaml', '.toml', '.graphql', '.prisma', '.tf']);
const CODE_EXT = new Set([...SOURCE_CODE_EXT, ...DATA_OR_STYLE_EXT]);
const TEST_PATH_RE = /(?:^|\/)(?:__tests__|tests?|__mocks__|fixtures|mocks|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const DOC_EXT = new Set(['.md', '.mdx', '.txt', '.rst']);
const CODE_BASENAMES = new Set(['dockerfile', 'procfile', 'makefile', '.env.example', '.env.sample', '.env.template']);
const LOCKFILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'npm-shrinkwrap.json', 'composer.lock', 'cargo.lock', 'poetry.lock']);
const WALK_SKIP_DIRS = new Set(['.git', 'node_modules', '.expo', '.next', '.turbo', '.cache', 'coverage']);
const IMPORTABLE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const IMPORT_RE = /(?:from\s+|require\(\s*|import\(\s*|import\s+)(['"`])(\.{1,2}\/[^'"`\n]+)\1/g;

const toPosix = value => String(value).replace(/\\/g, '/');

function walkFolder(root, skipDir) {
  const out = [];
  const visit = dir => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (error) { throw new Error('Could not list folder ' + dir + ' (' + error.code + '). Check read access to the audit target.'); }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!WALK_SKIP_DIRS.has(entry.name) && full !== skipDir && !fs.existsSync(path.join(full, '.git'))) visit(full);
      } else if (entry.isFile()) {
        out.push(toPosix(path.relative(root, full)));
      }
    }
  };
  visit(root);
  return out;
}

/** List candidate files: git's own view when the target is a git work tree, a folder walk otherwise. */
export function discoverFiles(target, { auditDir = '' } = {}) {
  const walked = diagnostic => ({ source: 'walk', files: walkFolder(target, path.resolve(auditDir)), untracked: [], diagnostic });
  const inside = runGit(target, ['rev-parse', '--show-toplevel'], { timeoutMs: 15000 });
  if (!inside.ok) return walked('not a git work tree (' + inside.reason + '); used a folder walk');
  const tracked = runGit(target, ['ls-files', '-z', '--cached']);
  if (!tracked.ok) return walked(tracked.reason + '; used a folder walk instead');
  const others = runGit(target, ['ls-files', '-z', '--others', '--exclude-standard']);
  const split = out => out.split('\0').filter(Boolean).map(toPosix);
  return {
    source: 'git',
    files: split(tracked.stdout),
    untracked: others.ok ? split(others.stdout) : [],
    diagnostic: others.ok ? '' : others.reason + '; untracked files could not be listed and are not in the ledger',
  };
}

function matchesAny(rel, patterns) {
  return patterns.some(pattern => rel === pattern || rel.startsWith(pattern.replace(/\/?$/, '/')));
}

function extensionKind(rel) {
  const base = rel.split('/').pop().toLowerCase();
  const ext = path.extname(base);
  if (CODE_BASENAMES.has(base) || CODE_EXT.has(ext)) return 'code';
  if (DOC_EXT.has(ext)) return 'doc';
  return '';
}

/** Decide by path alone whether a file belongs in the ledger. Returns '' to keep it, or the exclusion reason. */
export function pathExclusion(rel, { includeDocs = false, exclude = [] } = {}) {
  const base = rel.split('/').pop().toLowerCase();
  if (matchesAny(rel, exclude)) return 'excluded-by-flag';
  if (isSensitivePath(rel) && !CODE_BASENAMES.has(base)) return 'secret-file';
  if (LOCKFILES.has(base)) return 'lockfile';
  if (isGeneratedOrVendoredPath(rel)) return 'generated-or-vendored';
  const kind = extensionKind(rel);
  if (!kind) return 'not-source';
  if (kind === 'doc' && !includeDocs) return 'docs';
  return '';
}

function isOwnedSourceCode(rel) {
  return SOURCE_CODE_EXT.has(path.extname(String(rel || '')).toLowerCase());
}

function readOwnedFile(target, rel, maxFileBytes) {
  const full = path.join(target, rel);
  let stat;
  try { stat = fs.statSync(full); }
  catch (error) { return { reason: error.code === 'ENOENT' ? 'missing-on-disk' : 'unreadable:' + error.code }; }
  if (!stat.isFile()) return { reason: 'not-a-file' };
  // Never silently drop real source code files (such as massive god files) under the data-file size cap.
  const limit = isOwnedSourceCode(rel) ? Math.max(maxFileBytes, DEFAULT_MAX_CODE_BYTES) : maxFileBytes;
  if (stat.size > limit) return { reason: 'oversize' };
  const buffer = fs.readFileSync(full);
  if (buffer.subarray(0, 8000).includes(0)) return { reason: 'binary' };
  return { buffer };
}

/**
 * Resolve a relative import to a ledger path. `known` maps each path to itself so the returned string is
 * the ledger's own copy: a string built from the import text would keep that whole file's text in memory.
 */
function resolveImport(fromFile, spec, known) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const swapped = base.replace(/\.(js|mjs|cjs)$/, '');
  const candidates = [base, ...IMPORTABLE_EXT.map(ext => base + ext), ...IMPORTABLE_EXT.map(ext => base + '/index' + ext)];
  if (swapped !== base) candidates.push(swapped + '.ts', swapped + '.tsx');
  for (const candidate of candidates) {
    const hit = known.get(candidate);
    if (hit) return hit;
  }
  return '';
}

function resolvedImports(rel, text, known) {
  const out = new Set();
  for (const spec of relativeImports(text)) {
    const hit = resolveImport(rel, spec, known);
    if (hit) out.add(hit);
  }
  return [...out];
}

/** Relative imports of one file, as written. */
export function relativeImports(text) {
  const out = [];
  for (const match of text.matchAll(IMPORT_RE)) out.push(match[2]);
  return out;
}

/**
 * Build the ledger for a target folder.
 * Returns files (path, sha256, lines, bytes, kind), the exclusions with reasons, and the import graph.
 */
/** Apply --scope and the path rules to the discovered list. Returns the paths worth reading. */
function selectCandidates(paths, { scope, exclude, includeDocs }, excluded) {
  const candidates = [];
  let outOfScope = 0;
  for (const rel of paths) {
    if (scope.length && !matchesAny(rel, scope)) { outOfScope += 1; continue; }
    const reason = pathExclusion(rel, { includeDocs, exclude });
    if (reason) excluded.push({ path: rel, reason });
    else candidates.push(rel);
  }
  return { candidates, outOfScope };
}

export function buildLedger(target, { scope = [], exclude = [], includeDocs = false, trackedOnly = false, maxFileBytes = DEFAULT_MAX_FILE_BYTES, auditDir = '' } = {}) {
  const discovered = discoverFiles(target, { auditDir });
  const listed = trackedOnly ? discovered.files : [...discovered.files, ...discovered.untracked];
  const files = [];
  const excluded = [];
  const { candidates, outOfScope } = selectCandidates(listed.sort(), { scope, exclude, includeDocs }, excluded);
  const known = new Map(candidates.map(rel => [rel, rel]));
  const imports = {};
  for (const rel of candidates) {
    const read = readOwnedFile(target, rel, maxFileBytes);
    if (read.reason) { excluded.push({ path: rel, reason: read.reason }); known.delete(rel); continue; }
    const text = read.buffer.toString('utf8');
    files.push({ path: rel, sha256: sha256(read.buffer), lines: countLines(text), bytes: read.buffer.length, kind: extensionKind(rel) });
    if (!IMPORTABLE_EXT.includes(path.extname(rel).toLowerCase())) continue;
    const resolved = resolvedImports(rel, text, known);
    if (resolved.length) imports[rel] = resolved;
  }
  for (const rel of Object.keys(imports)) imports[rel] = imports[rel].filter(dep => known.has(dep));
  const byReason = {};
  for (const item of excluded) byReason[item.reason] = (byReason[item.reason] || 0) + 1;
  const godFiles = files
    .filter(file => isOwnedSourceCode(file.path) && !TEST_PATH_RE.test(file.path) && file.lines >= GOD_FILE_WARN_LINES)
    .map(file => ({
      path: file.path,
      lines: file.lines,
      bytes: file.bytes,
      severity: file.lines >= GOD_FILE_CRITICAL_LINES ? 'critical' : 'high',
    }))
    .sort((a, b) => b.lines - a.lines);
  return {
    source: discovered.source,
    diagnostic: discovered.diagnostic,
    files,
    godFiles,
    excluded,
    excludedByReason: byReason,
    outOfScope,
    untracked: trackedOnly ? 0 : discovered.untracked.length,
    untrackedSkipped: trackedOnly ? discovered.untracked.length : 0,
    imports,
    totals: {
      files: files.length,
      lines: files.reduce((sum, file) => sum + file.lines, 0),
      bytes: files.reduce((sum, file) => sum + file.bytes, 0),
      godFiles: godFiles.length,
      criticalGodFiles: godFiles.filter(item => item.severity === 'critical').length,
    },
  };
}

/** One digest for the whole ledger content, used in the run fingerprint. */
export function ledgerDigest(files) {
  return sha256(files.map(file => file.path + ':' + file.sha256).sort().join('\n'));
}

function packageRoots(files) {
  return new Set(files.filter(file => file.path.endsWith('/package.json')).map(file => path.posix.dirname(file.path)));
}

/** The package a file belongs to: nearest folder holding a package.json, else its top-level folder. */
export function packageOf(rel, roots) {
  let dir = rel;
  for (let cut = dir.lastIndexOf('/'); cut > 0; cut = dir.lastIndexOf('/')) {
    dir = dir.slice(0, cut);
    if (roots.has(dir)) return dir;
  }
  return rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : '';
}

function compareText(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Order files so each one sits next to what it imports, package by package. */
export function dependencyOrder(files, imports) {
  const roots = packageRoots(files);
  const group = new Map(files.map(file => [file.path, packageOf(file.path, roots)]));
  const visited = new Set();
  const order = [];
  const visit = start => {
    const stack = [start];
    while (stack.length) {
      const rel = stack.pop();
      if (visited.has(rel)) continue;
      visited.add(rel);
      order.push(rel);
      const next = (imports[rel] || []).filter(dep => !visited.has(dep) && group.get(dep) === group.get(rel));
      for (const dep of next.reverse()) stack.push(dep);
    }
  };
  const keyed = files.map(file => ({ file, key: group.get(file.path) + '\0' + file.path }));
  const sorted = keyed.sort((a, b) => compareText(a.key, b.key)).map(item => item.file);
  for (const file of sorted) visit(file.path);
  return { order, group };
}

function segmentsOf(file, max) {
  if (file.lines <= max) return [{ path: file.path, startLine: 1, endLine: file.lines, lines: file.lines, toEnd: true }];
  const parts = Math.ceil(file.lines / max);
  const size = Math.ceil(file.lines / parts);
  const out = [];
  for (let start = 1; start <= file.lines; start += size) {
    const end = Math.min(file.lines, start + size - 1);
    out.push({ path: file.path, startLine: start, endLine: end, lines: end - start + 1, toEnd: end === file.lines });
  }
  return out;
}

function packSegments(segments, group, limits) {
  const chunks = [];
  let current = { lines: 0, files: [] };
  const close = () => {
    if (current.files.length) chunks.push(current);
    current = { lines: 0, files: [] };
  };
  let lastGroup = null;
  for (const segment of segments) {
    const groupNow = group.get(segment.path);
    const overflow = current.lines > 0 && current.lines + segment.lines > limits.max;
    const packageEnded = lastGroup !== null && groupNow !== lastGroup && current.lines >= limits.min;
    if (overflow || packageEnded) close();
    current.files.push(segment);
    current.lines += segment.lines;
    lastGroup = groupNow;
    if (current.lines >= limits.target) close();
  }
  close();
  const last = chunks[chunks.length - 1];
  const previous = chunks[chunks.length - 2];
  if (previous && last.lines < limits.min && previous.lines + last.lines <= limits.max) {
    previous.files.push(...last.files);
    previous.lines += last.lines;
    chunks.pop();
  }
  return chunks;
}

/**
 * Slice the ledger into reading chunks of roughly 500 to 1,500 lines. A file longer than the maximum is
 * split into line ranges; each chunk records which other chunks hold the files it imports.
 */
export function sliceChunks(files, imports = {}, limits = CHUNK_LIMITS, { firstNumber = 1 } = {}) {
  const { order, group } = dependencyOrder(files, imports);
  const byPath = new Map(files.map(file => [file.path, file]));
  const segments = order.flatMap(rel => segmentsOf(byPath.get(rel), limits.max));
  const packed = packSegments(segments, group, limits);
  const chunkOfFile = new Map();
  const chunks = packed.map((chunk, index) => {
    const id = 'c' + String(firstNumber + index).padStart(4, '0');
    for (const segment of chunk.files) if (!chunkOfFile.has(segment.path)) chunkOfFile.set(segment.path, id);
    return { id, lines: chunk.lines, package: group.get(chunk.files[0].path) || '(root)', files: chunk.files };
  });
  for (const chunk of chunks) {
    const related = new Set();
    for (const segment of chunk.files) {
      for (const dep of imports[segment.path] || []) {
        const owner = chunkOfFile.get(dep);
        if (owner && owner !== chunk.id) related.add(owner);
      }
    }
    chunk.related = [...related].sort().slice(0, 8);
  }
  return chunks;
}

/**
 * Group owned files into vertical subsystem slices (by feature/app/package) so strong auditors read
 * complete subsystems end-to-end instead of isolated 1,000-line fragments.
 */
export function buildVerticalSlices(files, imports = {}) {
  const roots = packageRoots(files);
  const bySlice = new Map();
  const sliceKeyOf = rel => {
    const parts = rel.split('/');
    if (parts.length >= 2 && ['features', 'apps', 'packages', 'services', 'server', 'modules', 'domains'].includes(parts[0].toLowerCase())) {
      return parts[0] + '/' + parts[1];
    }
    return packageOf(rel, roots) || '(root)';
  };
  for (const file of files) {
    const key = sliceKeyOf(file.path);
    if (!bySlice.has(key)) bySlice.set(key, { name: key, files: [], godFiles: [], lines: 0, externalDeps: new Set() });
    const slice = bySlice.get(key);
    slice.files.push(file.path);
    slice.lines += file.lines;
    if (isOwnedSourceCode(file.path) && !TEST_PATH_RE.test(file.path) && file.lines >= GOD_FILE_WARN_LINES) {
      slice.godFiles.push({ path: file.path, lines: file.lines, severity: file.lines >= GOD_FILE_CRITICAL_LINES ? 'critical' : 'high' });
    }
  }
  for (const slice of bySlice.values()) {
    const own = new Set(slice.files);
    for (const rel of slice.files) {
      for (const dep of imports[rel] || []) {
        if (!own.has(dep)) slice.externalDeps.add(sliceKeyOf(dep));
      }
    }
  }
  return [...bySlice.values()]
    .map((slice, index) => ({
      id: 's' + String(index + 1).padStart(3, '0'),
      name: slice.name,
      fileCount: slice.files.length,
      lines: slice.lines,
      godFiles: slice.godFiles.sort((a, b) => b.lines - a.lines),
      externalDeps: [...slice.externalDeps].sort(),
      files: slice.files.sort(),
    }))
    .sort((a, b) => b.godFiles.length - a.godFiles.length || b.lines - a.lines);
}

/**
 * Run fingerprint: HEAD, content, scope, tools, model roles and skills. Two runs are comparable only when
 * the fingerprints match; the components say which part differs when they do not.
 */
export function computeFingerprint({ head = '', dirty = false, content = '', scope = {}, tools = {}, roles = {}, skills = {} } = {}) {
  const components = {
    head: sha256(String(head) + '|' + (dirty ? 'dirty' : 'clean')),
    content: String(content),
    scope: sha256(canonicalJson(scope)),
    tools: sha256(canonicalJson(tools)),
    roles: sha256(canonicalJson(roles)),
    skills: sha256(canonicalJson(skills)),
    engine: String(ENGINE_VERSION),
  };
  return { fingerprint: sha256(canonicalJson(components)), components };
}

export function compareFingerprints(a, b) {
  if (!a || !b || !a.components || !b.components) return { same: false, differing: ['missing fingerprint record'] };
  const differing = Object.keys({ ...a.components, ...b.components }).filter(key => a.components[key] !== b.components[key]);
  return { same: a.fingerprint === b.fingerprint && differing.length === 0, differing };
}

/** HEAD commit and whether the work tree has uncommitted changes. Fails open with the reason recorded. */
export function readHead(target) {
  const head = runGit(target, ['rev-parse', 'HEAD'], { timeoutMs: 15000 });
  if (!head.ok) return { head: '', dirty: false, diagnostic: head.reason };
  const status = runGit(target, ['status', '--porcelain', '--untracked-files=no'], { timeoutMs: 60000 });
  return { head: head.stdout.trim(), dirty: status.ok ? status.stdout.trim().length > 0 : false, diagnostic: status.ok ? '' : status.reason };
}
