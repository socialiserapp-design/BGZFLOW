import fs from 'node:fs';
import path from 'node:path';
import { auditPaths, readJsonFile, redact, sha256, spillArtifact, writeJsonFile } from './full-audit-store.mjs';
import { buildLedger } from './full-audit-ledger.mjs';

// Learning logs, the coverage gate and the end-of-run triage.
// A chunk counts as read only when a worker has written down what it learned about every file in it,
// and a file counts as covered only while its content still matches what that worker read.

export const EVIDENCE_BUCKETS = ['Observed', 'Source-backed', 'Inference', 'Unverified'];
const MIN_SUMMARY_CHARS = 40;
const MIN_NOTE_CHARS = 36;
const PLACEHOLDER_NOTE = /^(n\/?a|todo|tbd|ok|read|done|same|see above|nothing|none|no issues?(?: found)?|looks? (?:good|fine|ok)|standard (?:file|module|utils?)|utility file|helper file|handles? logic|-+|\.+)$/i;

export function loadAudit(auditDir) {
  const paths = auditPaths(auditDir);
  return {
    paths,
    manifest: readJsonFile(paths.manifest, 'Audit manifest'),
    ledger: readJsonFile(paths.ledger, 'Coverage ledger'),
    chunks: readJsonFile(paths.chunks, 'Chunk list').chunks,
  };
}

function chunkFilePaths(chunk) {
  return [...new Set(chunk.files.map(segment => segment.path))];
}

/** A blank learning log for one chunk: every file a worker must account for is already listed. */
export function logTemplate(auditDir, chunkId) {
  const { chunks } = loadAudit(auditDir);
  const chunk = chunks.find(item => item.id === chunkId);
  if (!chunk) throw new Error('No chunk "' + chunkId + '" in this audit. Chunk ids look like c0001; see chunks.json.');
  const files = {};
  for (const rel of chunkFilePaths(chunk)) files[rel] = '';
  return {
    summary: '',
    files,
    findings: [{ class: '', file: '', line: 0, claim: '', bucket: 'Observed' }],
    questions: [],
  };
}

function noteProblems(chunk, notes) {
  const problems = [];
  const paths = chunkFilePaths(chunk);
  const texts = [];
  for (const rel of paths) {
    const note = String(notes?.[rel] || '').trim();
    if (note.length < MIN_NOTE_CHARS || PLACEHOLDER_NOTE.test(note)) problems.push('files["' + rel + '"] needs a real note on what the file does (at least ' + MIN_NOTE_CHARS + ' characters).');
    else texts.push(note.toLowerCase());
  }
  if (paths.length > 1 && texts.length === paths.length && new Set(texts).size === 1) {
    problems.push('Every file has the same note; write what each file actually does.');
  }
  return problems;
}

function findingProblems(findings, lineCounts) {
  const problems = [];
  findings.forEach((finding, index) => {
    const where = 'findings[' + index + ']';
    if (!String(finding.claim || '').trim()) problems.push(where + ' has no claim.');
    if (!EVIDENCE_BUCKETS.includes(finding.bucket)) problems.push(where + ' bucket must be one of: ' + EVIDENCE_BUCKETS.join(', ') + '.');
    if (!lineCounts.has(finding.file)) problems.push(where + ' cites "' + finding.file + '", which is not in the coverage ledger.');
    else if (finding.line && (finding.line < 1 || finding.line > lineCounts.get(finding.file))) problems.push(where + ' cites ' + finding.file + ':' + finding.line + ' but the file has ' + lineCounts.get(finding.file) + ' lines.');
  });
  return problems;
}

function hashChunkFiles(target, chunk) {
  const hashes = {};
  for (const rel of chunkFilePaths(chunk)) {
    try { hashes[rel] = sha256(fs.readFileSync(path.join(target, rel))); }
    catch (error) { throw new Error('Chunk file ' + rel + ' could not be read (' + error.code + '). If it was removed, run bgz audit init --refresh.'); }
  }
  return hashes;
}

const realFindings = list => (Array.isArray(list) ? list : []).filter(finding => finding && String(finding.claim || finding.file || '').trim());

/**
 * Record what a worker learned from one chunk. Rejects a log that skips a file or carries no content,
 * and stores the hash of each file as it was when read.
 */
export function logChunk(auditDir, { chunk: chunkId, worker = '', model = '', log = {} } = {}) {
  const { paths, manifest, ledger, chunks } = loadAudit(auditDir);
  const chunk = chunks.find(item => item.id === chunkId);
  if (!chunk) throw new Error('No chunk "' + chunkId + '" in this audit. Chunk ids look like c0001; see chunks.json.');
  if (!String(worker).trim()) throw new Error('log-chunk needs --worker <name> so every log names who read the chunk.');
  const findings = realFindings(log.findings);
  const lineCounts = new Map(ledger.files.map(file => [file.path, file.lines]));
  const problems = [];
  if (String(log.summary || '').trim().length < MIN_SUMMARY_CHARS) problems.push('summary needs at least ' + MIN_SUMMARY_CHARS + ' characters on what this chunk does and how it connects.');
  problems.push(...noteProblems(chunk, log.files), ...findingProblems(findings, lineCounts));
  if (problems.length) return { ok: false, chunk: chunkId, problems };

  const file = path.join(paths.logs, chunkId + '.json');
  const previous = fs.existsSync(file) ? readJsonFile(file, 'Learning log') : null;
  const record = {
    chunk: chunkId,
    worker: String(worker).trim(),
    model: String(model || '').trim(),
    loggedAt: new Date().toISOString(),
    revision: previous ? (previous.revision || 1) + 1 : 1,
    summary: String(log.summary).trim(),
    files: Object.fromEntries(chunkFilePaths(chunk).map(rel => [rel, String(log.files[rel]).trim()])),
    fileHashes: hashChunkFiles(manifest.target, chunk),
    findings: findings.map(finding => ({
      class: String(finding.class || 'unclassified').trim().toLowerCase(),
      file: finding.file,
      line: Number(finding.line) || 0,
      claim: redact(finding.claim, 400),
      bucket: finding.bucket,
    })),
    questions: (Array.isArray(log.questions) ? log.questions : []).map(question => String(question).trim()).filter(Boolean),
  };
  writeJsonFile(file, record);
  return { ok: true, chunk: chunkId, revision: record.revision, files: Object.keys(record.files).length, findings: record.findings.length };
}

export function readLogs(auditDir) {
  const { logs } = auditPaths(auditDir);
  if (!fs.existsSync(logs)) return [];
  return fs.readdirSync(logs).filter(name => name.endsWith('.json')).sort().map(name => readJsonFile(path.join(logs, name), 'Learning log'));
}

function fileStatus(rel, owners, logsByChunk, currentHash) {
  if (currentHash === undefined) return { state: 'missing', reason: 'no longer on disk or no longer owned source; run bgz audit init --refresh' };
  for (const chunkId of owners) {
    const log = logsByChunk.get(chunkId);
    if (!log) return { state: 'unread', reason: 'chunk ' + chunkId + ' has no learning log' };
    if (log.fileHashes[rel] !== currentHash) return { state: 'stale', reason: 'changed after ' + log.worker + ' read it in ' + chunkId + '; re-read and log that chunk again' };
  }
  return { state: 'verified', reason: '' };
}

/**
 * Coverage gate. Re-reads the target, so a file edited, added or removed mid-audit is caught.
 * ok is true only at 100%: every ledger file verified, nothing new, nothing missing.
 */
export function computeCoverage(auditDir) {
  const { manifest, ledger, chunks } = loadAudit(auditDir);
  const now = buildLedger(manifest.target, { ...manifest.options, auditDir });
  const currentHash = new Map(now.files.map(file => [file.path, file.sha256]));
  const logsByChunk = new Map(readLogs(auditDir).map(log => [log.chunk, log]));
  const owners = new Map();
  for (const chunk of chunks) {
    for (const segment of chunk.files) {
      if (!owners.has(segment.path)) owners.set(segment.path, new Set());
      owners.get(segment.path).add(chunk.id);
    }
  }
  const buckets = { verified: [], unread: [], stale: [], missing: [] };
  let verifiedLines = 0;
  for (const file of ledger.files) {
    const status = fileStatus(file.path, owners.get(file.path) || [], logsByChunk, currentHash.get(file.path));
    buckets[status.state].push(status.state === 'verified' ? file.path : { path: file.path, reason: status.reason });
    if (status.state === 'verified') verifiedLines += file.lines;
  }
  const ledgerPaths = new Set(ledger.files.map(file => file.path));
  const newFiles = now.files.filter(file => !ledgerPaths.has(file.path)).map(file => file.path);
  const total = ledger.files.length + newFiles.length;
  const percent = total ? Math.floor((buckets.verified.length / total) * 10000) / 100 : 0;
  const ok = total > 0 && buckets.verified.length === total;
  return {
    ok,
    percent,
    fingerprint: manifest.fingerprint,
    checkedAt: new Date().toISOString(),
    totals: { files: total, verifiedFiles: buckets.verified.length, lines: ledger.totals.lines, verifiedLines, chunks: chunks.length, loggedChunks: logsByChunk.size },
    unread: buckets.unread,
    stale: buckets.stale,
    missing: buckets.missing,
    newFiles,
  };
}

export function renderCoverage(coverage, limit = 10) {
  const lines = [
    'Coverage: ' + coverage.percent + '% (' + coverage.totals.verifiedFiles + '/' + coverage.totals.files + ' files, '
      + coverage.totals.verifiedLines + '/' + coverage.totals.lines + ' lines, ' + coverage.totals.loggedChunks + '/' + coverage.totals.chunks + ' chunks logged)',
  ];
  const section = (label, items, show) => {
    if (!items.length) return;
    lines.push(label + ': ' + items.length);
    for (const item of items.slice(0, limit)) lines.push('  - ' + show(item));
    if (items.length > limit) lines.push('  … ' + (items.length - limit) + ' more in artifacts/coverage.json');
  };
  section('Unread', coverage.unread, item => item.path + ' (' + item.reason + ')');
  section('Stale (edited mid-audit)', coverage.stale, item => item.path + ' (' + item.reason + ')');
  section('Missing', coverage.missing, item => item.path + ' (' + item.reason + ')');
  section('New files not in the ledger (run bgz audit init --refresh)', coverage.newFiles, item => item);
  lines.push(coverage.ok ? 'COVERAGE COMPLETE' : 'COVERAGE INCOMPLETE: the audit cannot be reported as complete.');
  return lines.join('\n');
}

const claimKey = claim => String(claim).toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

function readLabels(labelsFile) {
  if (!labelsFile) return new Map();
  let text;
  try { text = fs.readFileSync(labelsFile, 'utf8'); }
  catch (error) { throw new Error('Classifier labels file could not be read at ' + labelsFile + ' (' + error.code + ').'); }
  const labels = new Map();
  text.split(/\r?\n/).filter(Boolean).forEach((line, index) => {
    let row;
    try { row = JSON.parse(line); }
    catch (error) { throw new Error('Classifier labels line ' + (index + 1) + ' is not valid JSON: ' + error.message); }
    if (row?.id && row.cluster) labels.set(String(row.id), String(row.cluster).trim().toLowerCase());
  });
  return labels;
}

function clusterItems(items) {
  const clusters = new Map();
  for (const item of items) {
    if (!clusters.has(item.cluster)) clusters.set(item.cluster, { cluster: item.cluster, count: 0, chunks: new Set(), files: new Set(), seen: new Map() });
    const cluster = clusters.get(item.cluster);
    cluster.count += 1;
    cluster.chunks.add(item.chunk);
    cluster.files.add(item.file);
    const key = claimKey(item.claim);
    if (cluster.seen.has(key)) cluster.seen.get(key).repeats += 1;
    else cluster.seen.set(key, { id: item.id, claim: item.claim, file: item.file, line: item.line, bucket: item.bucket, repeats: 1 });
  }
  return [...clusters.values()]
    .map(cluster => ({
      cluster: cluster.cluster,
      count: cluster.count,
      distinctClaims: cluster.seen.size,
      chunks: [...cluster.chunks].sort(),
      files: cluster.files.size,
      top: [...cluster.seen.values()].sort((a, b) => b.repeats - a.repeats).slice(0, 3),
    }))
    .sort((a, b) => b.count - a.count || a.cluster.localeCompare(b.cluster));
}

/**
 * End-of-run triage: fold every learning log into a compact clustered index.
 * Clustering is by the class each reader assigned. An optional labels file (one {"id","cluster"} JSON per line,
 * produced by Jev or any classifier from artifacts/triage-input.jsonl) replaces those classes.
 */
export function triageLogs(auditDir, { labelsFile = '' } = {}) {
  const logs = readLogs(auditDir);
  const labels = readLabels(labelsFile);
  const items = [];
  const questions = new Map();
  for (const log of logs) {
    log.findings.forEach((finding, index) => {
      const id = log.chunk + '#' + (index + 1);
      items.push({ id, chunk: log.chunk, cluster: labels.get(id) || finding.class || 'unclassified', ...finding });
    });
    for (const question of log.questions) {
      const key = claimKey(question);
      if (!questions.has(key)) questions.set(key, { question, chunks: [] });
      questions.get(key).chunks.push(log.chunk);
    }
  }
  const clusters = clusterItems(items);
  const triage = {
    fingerprint: loadAudit(auditDir).manifest.fingerprint,
    logs: logs.length,
    findings: items.length,
    classifier: labels.size ? 'labels file (' + labels.size + ' labels)' : 'reader-assigned classes',
    clusters,
    questions: [...questions.values()],
  };
  const artifacts = [
    spillArtifact(auditDir, 'triage-input.jsonl', items.map(item => JSON.stringify({ id: item.id, class: item.class, claim: item.claim, file: item.file })).join('\n') + '\n'),
    spillArtifact(auditDir, 'triage.json', triage),
    spillArtifact(auditDir, 'triage.md', renderTriage(triage, Infinity)),
  ];
  return { ...triage, artifacts };
}

export function renderTriage(triage, limit = 25) {
  const lines = ['Triage: ' + triage.findings + ' finding(s) from ' + triage.logs + ' log(s) in ' + triage.clusters.length + ' cluster(s) [' + triage.classifier + ']'];
  for (const cluster of triage.clusters.slice(0, limit)) {
    lines.push('- ' + cluster.cluster + ': ' + cluster.count + ' (' + cluster.distinctClaims + ' distinct, ' + cluster.files + ' file(s), chunks ' + cluster.chunks.slice(0, 6).join(',') + (cluster.chunks.length > 6 ? ',…' : '') + ')');
    const first = cluster.top[0];
    if (first) lines.push('    e.g. [' + first.bucket + '] ' + first.claim.slice(0, 140) + ' (' + first.file + ':' + first.line + ')');
  }
  if (triage.clusters.length > limit) lines.push('… ' + (triage.clusters.length - limit) + ' more clusters in artifacts/triage.json');
  if (triage.questions.length) lines.push('Open questions: ' + triage.questions.length + ' (artifacts/triage.json)');
  return lines.join('\n');
}
