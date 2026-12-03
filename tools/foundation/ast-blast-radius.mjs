import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Fast deterministic (<80ms) local AST / symbol / 1-hop caller blast-radius analyzer.
// Zero runtime npm dependencies:
//   - Automatically detects optional MIT/Apache-2.0 accelerators (`ast-grep` / `sg`) when installed.
//   - Always provides a deterministic zero-dep built-in JS/TS/Python/Go/Rust symbol & caller scanner
//     so PreToolUse / PostToolUse can auto-inject unread 1-hop callers + exported signatures
//     without requiring the user to ever say "read the code".

const CODE_EXT_RE = /\.(?:[cm]?[jt]sx?|py|go|rs)$/i;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.bgzflow', 'coverage', '.tmp', '__pycache__', 'target']);

const EXPORT_PATTERNS = [
  /^\s*export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/gm,
  /^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/gm,
  /^\s*export\s+(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/gm,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/gm,
  /^\s*class\s+([A-Za-z_]\w*)\s*[:(]/gm,
  /^\s*pub\s+(?:async\s+)?fn\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/gm,
  /^\s*func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)\s*\(([^)]*)\)/gm,
];

/**
 * Extract exported/public symbols and line numbers deterministically from a source file.
 */
export function extractFileSymbols(filePath) {
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return [];
  const text = fs.readFileSync(filePath, 'utf8');
  const symbols = [];
  const seen = new Set();
  for (const re of EXPORT_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const name = m[1];
      if (!name || name.length < 2 || seen.has(name)) continue;
      seen.add(name);
      const line = text.slice(0, m.index).split('\n').length;
      const sig = m[0].trim().replace(/\s+/g, ' ').slice(0, 110);
      symbols.push({ name, line, signature: sig });
      if (symbols.length >= 40) return symbols;
    }
  }
  return symbols;
}

/**
 * Detect whether optional MIT accelerator `ast-grep` (`sg`) is installed locally.
 */
export function detectInstalledAccelerators() {
  const found = [];
  for (const bin of ['ast-grep', 'sg']) {
    const res = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 1500 });
    if (res.status === 0 && /ast-grep/i.test(`${res.stdout}${res.stderr}`)) {
      found.push({ name: 'ast-grep', bin, version: String(res.stdout || res.stderr).trim().slice(0, 60) });
      break;
    }
  }
  return found;
}

/**
 * Scan workspace files (bounded for <80ms latency) to find 1-hop callers & importers
 * of the target file's basename or exported symbols.
 */
export function findOneHopBlastRadius(targetFile, {
  rootDir = process.cwd(),
  maxFilesScanned = 450,
  maxCallers = 12,
  maxBytesPerFile = 180_000,
} = {}) {
  const absTarget = path.resolve(rootDir, targetFile);
  if (!fs.existsSync(absTarget) || !fs.statSync(absTarget).isFile()) {
    return { target: absTarget, symbols: [], callers: [], filesScanned: 0 };
  }
  const symbols = extractFileSymbols(absTarget);
  const baseNoExt = path.basename(absTarget, path.extname(absTarget));
  const symbolNames = symbols.map(s => s.name).filter(n => n.length >= 4).slice(0, 20);
  const tokenPattern = [baseNoExt, ...symbolNames]
    .filter(Boolean)
    .map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  if (!tokenPattern) return { target: absTarget, symbols, callers: [], filesScanned: 0 };
  const matchRe = new RegExp(`\\b(?:${tokenPattern})\\b`);

  const callers = [];
  let filesScanned = 0;

  const walk = (dir, depth = 0) => {
    if (depth > 8 || filesScanned >= maxFilesScanned || callers.length >= maxCallers) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (filesScanned >= maxFilesScanned || callers.length >= maxCallers) return;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) walk(path.join(dir, entry.name), depth + 1);
        continue;
      }
      if (!entry.isFile() || !CODE_EXT_RE.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (path.resolve(full).toLowerCase() === absTarget.toLowerCase()) continue;
      filesScanned += 1;
      try {
        const st = fs.statSync(full);
        if (st.size > maxBytesPerFile) continue;
        const content = fs.readFileSync(full, 'utf8');
        if (!matchRe.test(content)) continue;
        const lines = content.split(/\r?\n/);
        const hitLines = [];
        for (let i = 0; i < lines.length && hitLines.length < 3; i++) {
          if (matchRe.test(lines[i])) hitLines.push({ line: i + 1, text: lines[i].trim().slice(0, 100) });
        }
        if (hitLines.length) {
          callers.push({
            file: path.relative(rootDir, full).replace(/\\/g, '/'),
            hits: hitLines,
          });
        }
      } catch { /* skip unreadable files */ }
    }
  };
  walk(path.resolve(rootDir));

  return {
    target: path.relative(rootDir, absTarget).replace(/\\/g, '/'),
    symbols: symbols.slice(0, 12),
    callers,
    filesScanned,
  };
}

/**
 * Format a compact (<500 char) blast-radius context block for hook auto-injection.
 */
export function renderBlastRadiusHint(radius, unreadFiles = null) {
  if (!radius || (!radius.callers?.length && !radius.symbols?.length)) return '';
  const unreadCallers = unreadFiles
    ? radius.callers.filter(c => unreadFiles.has(c.file))
    : radius.callers;
  if (!unreadCallers.length) return '';
  const callerList = unreadCallers
    .slice(0, 5)
    .map(c => `${c.file}:${c.hits[0]?.line || 1}`)
    .join(', ');
  const symList = (radius.symbols || []).slice(0, 5).map(s => s.name).join(', ');
  return `BGZFLOW Blast-Radius (${radius.target}): unread 1-hop callers [${callerList}]${symList ? `; exported symbols [${symList}]` : ''}. Inspect affected callers before finalising the change.`;
}
