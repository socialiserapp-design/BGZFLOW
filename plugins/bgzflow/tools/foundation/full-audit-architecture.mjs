import fs from 'node:fs';
import path from 'node:path';
import { GOD_FILE_CRITICAL_LINES, GOD_FILE_WARN_LINES, packageOf } from './full-audit-ledger.mjs';
import { TEST_FILE_RE, isJsLike } from './full-audit-detectors.mjs';

// 10x Principal-Engineer structural X-Ray: god files, shared DB table writers, build-time code
// rewriting, duplicate routes, dead/unimported source files, and verbatim code-quote verification.

const ENTRY_BASENAME_RE = /^(?:index|main|app|server|worker|cli|entry|start|boot|page|layout|loading|error|not-found|route|middleware|instrumentation|_app|_document|App|Main)\.[cm]?[jt]sx?$|\.config\.[cm]?[jt]s$|\.d\.ts$/i;
const ENTRY_DIR_RE = /(?:^|\/)(?:bin|pages|app|routes|screens|scripts|release|migrations|supabase\/functions)\//i;
const IMPORTABLE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

function featureBucketOf(rel, dirs) {
  const parts = rel.split('/');
  if (parts.length >= 2 && ['features', 'apps', 'packages', 'services', 'server', 'modules', 'domains'].includes(parts[0].toLowerCase())) {
    return parts[0] + '/' + parts[1];
  }
  return packageOf(rel, dirs) || parts[0] || '(root)';
}

function resolveRelImport(fromFile, spec, known) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const swapped = base.replace(/\.(js|mjs|cjs)$/, '');
  const cands = [base, ...IMPORTABLE_EXT.map(ext => base + ext), ...IMPORTABLE_EXT.map(ext => base + '/index' + ext)];
  if (swapped !== base) cands.push(swapped + '.ts', swapped + '.tsx');
  for (const cand of cands) {
    if (known.has(cand)) return cand;
  }
  return '';
}

function buildInboundSet(ledger, imports) {
  const known = new Set(ledger.files.map(file => file.path));
  const inbound = new Set();
  for (const item of imports) {
    const hit = resolveRelImport(item.file, item.spec, known);
    if (hit) inbound.add(hit);
  }
  return inbound;
}

function summarizeGodFiles(ledger, state) {
  const byFile = new Map();
  const bump = (file, key, val = 1) => {
    if (!byFile.has(file)) byFile.set(file, { exports: 0, routes: 0, tables: new Set(), paidAi: 0, godFunctions: 0 });
    const row = byFile.get(file);
    if (key === 'tables') row.tables.add(val);
    else row[key] += val;
  };
  for (const item of state.entries) if (item.kind === 'http' || item.kind === 'http-file') bump(item.file, 'routes');
  for (const [name, sites] of state.exports) for (const s of sites) bump(s.file, 'exports');
  for (const item of state.tableWrites || []) bump(item.file, 'tables', item.table);
  for (const item of state.paidAi) bump(item.file, 'paidAi');
  for (const item of state.godFunctions || []) bump(item.file, 'godFunctions');

  const godFiles = [];
  const findings = [];
  for (const file of ledger.files) {
    if (!isJsLike(file.path) || TEST_FILE_RE.test(file.path) || file.lines < GOD_FILE_WARN_LINES) continue;
    const stats = byFile.get(file.path) || { exports: 0, routes: 0, tables: new Set(), paidAi: 0, godFunctions: 0 };
    const severity = file.lines >= GOD_FILE_CRITICAL_LINES ? 'critical' : 'high';
    const row = {
      path: file.path,
      lines: file.lines,
      bytes: file.bytes,
      severity,
      exports: stats.exports,
      routes: stats.routes,
      tablesWritten: [...stats.tables].sort(),
      paidAiCalls: stats.paidAi,
      godFunctions: stats.godFunctions,
    };
    godFiles.push(row);
    findings.push({
      class: 'god-file',
      kind: severity === 'critical' ? 'critical-god-file' : 'oversized-module',
      file: file.path,
      line: 1,
      evidence: file.lines + ' lines (' + Math.round(file.bytes / 1024) + ' KB)',
      detail: 'God file (' + file.lines + ' lines, ' + stats.routes + ' route(s), ' + stats.tables.size + ' DB table write(s), ' + stats.godFunctions + ' oversized function(s)): diagnose mixed responsibilities and design a strangler-fig split before adding more code.',
      lines: file.lines,
      severity,
    });
  }
  return { godFiles: godFiles.sort((a, b) => b.lines - a.lines), findings };
}

function summarizeSharedTableWriters(state, dirs) {
  const byTable = new Map();
  for (const item of state.tableWrites || []) {
    if (TEST_FILE_RE.test(item.file)) continue;
    const owner = featureBucketOf(item.file, dirs);
    if (!byTable.has(item.table)) byTable.set(item.table, { owners: new Set(), sites: [] });
    const row = byTable.get(item.table);
    row.owners.add(owner);
    row.sites.push({ file: item.file, line: item.line, op: item.op, owner });
  }
  const conflicts = [];
  const findings = [];
  for (const [table, data] of byTable) {
    if (data.owners.size < 2) continue;
    const owners = [...data.owners].sort();
    conflicts.push({ table, owners, siteCount: data.sites.length, sites: data.sites.slice(0, 12) });
    findings.push({
      class: 'shared-table-writer',
      kind: 'multi-feature-table-write',
      file: data.sites[0].file,
      line: data.sites[0].line,
      evidence: 'table "' + table + '" written by ' + owners.join(', '),
      detail: 'Table "' + table + '" is mutated by ' + owners.length + ' separate modules (' + owners.join(', ') + '): enforce one authoritative writer behind a single module interface.',
      table,
      owners,
    });
  }
  return { sharedTableWriters: conflicts.sort((a, b) => b.owners.length - a.owners.length || b.siteCount - a.siteCount), findings };
}

function summarizeDuplicateRoutes(state) {
  const byRoute = new Map();
  for (const entry of state.entries) {
    if (entry.kind !== 'http') continue;
    if (!byRoute.has(entry.name)) byRoute.set(entry.name, []);
    byRoute.get(entry.name).push({ file: entry.file, line: entry.line });
  }
  const duplicates = [];
  const findings = [];
  for (const [route, sites] of byRoute) {
    const files = [...new Set(sites.map(s => s.file))];
    if (files.length < 2) continue;
    duplicates.push({ route, files, sites: sites.slice(0, 8) });
    findings.push({
      class: 'duplicate-route',
      kind: 'route-defined-multiple-files',
      file: sites[0].file,
      line: sites[0].line,
      evidence: route + ' in ' + files.slice(0, 4).join(', '),
      detail: 'Route "' + route + '" is defined in ' + files.length + ' files (' + files.slice(0, 4).join(', ') + '): clarify which server/module actually owns it and delete dead copies.',
      route,
    });
  }
  return { duplicateRoutes: duplicates.sort((a, b) => b.files.length - a.files.length), findings };
}

function summarizeDeadFiles(ledger, state) {
  const inbound = buildInboundSet(ledger, state.imports);
  const dead = [];
  for (const file of ledger.files) {
    if (!isJsLike(file.path) || TEST_FILE_RE.test(file.path)) continue;
    const base = path.posix.basename(file.path);
    if (ENTRY_BASENAME_RE.test(base) || ENTRY_DIR_RE.test(file.path)) continue;
    if (!inbound.has(file.path)) dead.push({ path: file.path, lines: file.lines });
  }
  return dead.sort((a, b) => b.lines - a.lines);
}

/** Build the 10x Principal Engineer structural X-Ray from ledger + scan state. */
export function buildArchitectureXray({ ledger, state, dirs }) {
  const gods = summarizeGodFiles(ledger, state);
  const tables = summarizeSharedTableWriters(state, dirs);
  const routes = summarizeDuplicateRoutes(state);
  const deadFiles = summarizeDeadFiles(ledger, state);
  const buildTimePatches = (state.buildPatches || []).slice(0, 50);
  const xray = {
    godFiles: gods.godFiles,
    criticalGodFiles: gods.godFiles.filter(item => item.severity === 'critical'),
    godFunctions: (state.godFunctions || []).sort((a, b) => b.lines - a.lines).slice(0, 100),
    buildTimePatches,
    sharedTableWriters: tables.sharedTableWriters,
    duplicateRoutes: routes.duplicateRoutes,
    deadUnimportedFiles: deadFiles.slice(0, 200),
    deadUnimportedCount: deadFiles.length,
  };
  return { xray, findings: [...gods.findings, ...tables.findings, ...routes.findings] };
}

/** Concise 1-page Principal Engineer X-Ray printed first before models judge anything. */
export function renderArchitectureXray(xray) {
  const lines = ['# Architecture X-Ray (Deterministic Structural Map)', ''];
  lines.push('## God Files (>= 600 lines, non-test code): ' + xray.godFiles.length + ' (' + xray.criticalGodFiles.length + ' critical >= 2,000 lines)');
  if (!xray.godFiles.length) lines.push('- None detected.');
  for (const g of xray.godFiles.slice(0, 20)) {
    lines.push('- [' + g.severity.toUpperCase() + '] ' + g.path + ' — ' + g.lines + ' lines (' + g.routes + ' routes, ' + g.tablesWritten.length + ' DB tables written, ' + g.godFunctions + ' functions >=120 lines)');
  }
  lines.push('', '## Build-Time / Deploy-Time Source Rewrites: ' + xray.buildTimePatches.length);
  if (!xray.buildTimePatches.length) lines.push('- None detected.');
  for (const bp of xray.buildTimePatches.slice(0, 15)) {
    lines.push('- ' + bp.file + ':' + bp.line + ' [' + bp.kind + '] — inspect what actually ships vs repo source!');
  }
  lines.push('', '## Shared Database Table Write Conflicts (2+ modules mutating same table): ' + xray.sharedTableWriters.length);
  if (!xray.sharedTableWriters.length) lines.push('- None detected.');
  for (const t of xray.sharedTableWriters.slice(0, 20)) {
    lines.push('- ' + t.table + ': written by ' + t.owners.length + ' modules (' + t.owners.join(', ') + ') across ' + t.siteCount + ' site(s)');
  }
  lines.push('', '## Duplicate HTTP Routes: ' + xray.duplicateRoutes.length);
  if (!xray.duplicateRoutes.length) lines.push('- None detected.');
  for (const r of xray.duplicateRoutes.slice(0, 15)) {
    lines.push('- ' + r.route + ': defined in ' + r.files.join(', '));
  }
  lines.push('', '## Potentially Dead / Unimported Source Files: ' + xray.deadUnimportedCount);
  for (const d of xray.deadUnimportedFiles.slice(0, 20)) {
    lines.push('- ' + d.path + ' (' + d.lines + ' lines)');
  }
  return lines.join('\n') + '\n';
}

const QUOTE_HEADER_RE = /^\s*(?:\/\/|#|\/\*|<!--)?\s*(?:file:\s*)?((?:[\w@.()[\]-]+\/)*[\w@.()[\]-]+\.[A-Za-z0-9]{1,8}):(\d+)(?:-\d+)?\b/i;

/**
 * Verify that verbatim code blocks tagged with `// path/to/file.ts:42` actually match real source
 * lines on disk. Catches hallucinated or paraphrased code quotes mechanically.
 */
export function verifyReportCodeQuotes(targetDir, reportLines) {
  const problems = [];
  let i = 0;
  while (i < reportLines.length) {
    if (!/^\s*(```|~~~)/.test(reportLines[i])) { i += 1; continue; }
    const startIdx = i;
    i += 1;
    const block = [];
    while (i < reportLines.length && !/^\s*(```|~~~)/.test(reportLines[i])) {
      block.push(reportLines[i]);
      i += 1;
    }
    i += 1; // skip closing fence
    if (block.length < 2) continue;
    const header = QUOTE_HEADER_RE.exec(block[0]);
    if (!header) continue;
    const rel = header[1].replace(/\\/g, '/');
    const abs = path.resolve(targetDir, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const sourceText = fs.readFileSync(abs, 'utf8');
    const normalizedSource = sourceText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const sourceSet = new Set(normalizedSource);
    const codeLines = block.slice(1).map(l => l.trim()).filter(l => l.length >= 12 && !/^(\.\.\.|\/\/|#|\/\*|\*)/.test(l));
    if (!codeLines.length) continue;
    const missing = codeLines.filter(line => !sourceSet.has(line) && !sourceText.includes(line));
    if (missing.length > Math.floor(codeLines.length * 0.5)) {
      problems.push({
        code: 'fabricated-code-quote',
        line: startIdx + 1,
        message: 'Quoted code block citing ' + rel + ':' + header[2] + ' does not match the real file on disk (' + missing.length + '/' + codeLines.length + ' lines not found). Read and quote the actual source.',
      });
    }
  }
  return problems;
}
