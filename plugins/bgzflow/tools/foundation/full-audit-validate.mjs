import fs from 'node:fs';
import path from 'node:path';
import { auditPaths, readJsonFile } from './full-audit-store.mjs';
import { computeCoverage, loadAudit } from './full-audit-coverage.mjs';
import { checkSwarm, parseSwarm } from './full-audit-swarm.mjs';
import { verifyReportCodeQuotes } from './full-audit-architecture.mjs';

// Mechanical report gate. It rejects an audit report that skips a mandatory section, was written without
// full coverage, leaves a claim untagged, cites a line that does not exist, fabricates a quoted code
// block, ignores detected critical god files / build-time rewrites, certifies a host dependency from a
// local run, or plans parallel batches that touch the same file. It checks form and evidence pointers;
// it does not judge whether the conclusions are right.

export const MANDATORY_SECTIONS = [
  { key: 'diagnosis', title: 'Root Architectural Diagnosis', match: /root architectural diagnosis|architectural diagnosis/i },
  { key: 'target', title: 'Target Modular Architecture', match: /target modular architecture|target architecture|clean target/i },
  { key: 'trace', title: 'Button-to-host execution trace', match: /button.*host|execution trace/i },
  { key: 'deadWire', title: 'Dead-wire & unused-capability sweep', match: /dead[- ]wire|unused[- ]capabilit/i },
  { key: 'coupling', title: 'Duplicate-engine & coupling map', match: /duplicate[- ]engine|coupling map/i },
  { key: 'runtime', title: 'Real-host runtime capability probe', match: /runtime capability|real[- ]host/i },
  { key: 'recommendations', title: 'Recommendations', match: /^recommendations?\b/i },
  { key: 'falsification', title: 'Falsification / Counter-Evidence', match: /falsification|counter[- ]evidence/i },
  { key: 'swarm', title: 'Swarm-ready root-cause batches', match: /swarm|root[- ]cause batch/i },
];
const SCANNER_ARTIFACTS = new Set(['scan.json', 'findings.jsonl', 'scan.md', 'architecture-xray.json', 'architecture-xray.md', 'dead-wire-checklist.md', 'runtime-probe-plan.md', 'triage.json', 'triage.md', 'triage-input.jsonl', 'coverage.json', 'excluded.jsonl', 'worker-plan.json']);
const TAG = /\[(Observed|Source-backed|Inference|Unverified)\]/;
const WRONG_TAG = /\[(Verified|Confirmed|Fact|Proven|Assumed|Assumption|Likely|Certain|Known|Checked)\]/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\S/;
const CITATION = /(?<![\w/:.-])((?:[\w@.()[\]-]+\/)*[\w@.()[\]-]+\.[A-Za-z0-9]{1,8}):(-?\d+)(?:-(-?\d+))?\b/g;
const VAGUE_NEED = /^(n\/?a|tbd|unknown|none|todo|access|tools?|more access|\?+)$/i;
const LOCAL_HOST = /\b(local|localhost|mock|mocked|dev machine|my machine|laptop|unit test|ci runner)\b/i;
const LIST_CAP = 12;

function fenceMask(lines) {
  const mask = [];
  let inside = false;
  for (const line of lines) {
    const fence = /^\s*(```|~~~)/.test(line);
    mask.push(inside || fence);
    if (fence) inside = !inside;
  }
  return mask;
}

/** Split a markdown report into its H2 sections and mark which lines carry claims. */
export function parseReport(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const fenced = fenceMask(lines);
  const sections = [];
  lines.forEach((line, index) => {
    const heading = fenced[index] ? null : /^##\s+(.+?)\s*$/.exec(line);
    if (!heading) return;
    if (sections.length) sections[sections.length - 1].end = index;
    const spec = MANDATORY_SECTIONS.find(item => item.match.test(heading[1]));
    sections.push({ key: spec ? spec.key : '', title: heading[1], start: index, end: lines.length });
  });
  for (const section of sections) section.lines = lines.slice(section.start + 1, section.end);
  return { lines, fenced, sections, byKey: key => sections.find(section => section.key === key) };
}

function isTableRow(lines, index) {
  const line = lines[index];
  if (!/^\s*\|/.test(line) || /^\s*\|[\s:|-]+\|?\s*$/.test(line)) return false;
  return !/^\s*\|[\s:|-]+\|?\s*$/.test(lines[index + 1] || '');
}

/** Lines that state something: list items and table rows outside code fences and Allowed Files lists. */
function claimLines(report, exempt) {
  const out = [];
  report.lines.forEach((line, index) => {
    if (report.fenced[index] || exempt.has(index + 1)) return;
    const item = LIST_ITEM.test(line);
    if (!item && !isTableRow(report.lines, index)) return;
    if (item && /:\s*$/.test(line)) return;
    out.push({ n: index + 1, text: line });
  });
  return out;
}

const problem = (code, message, line = 0) => ({ code, message, line });

function listed(items, show = item => item) {
  const head = items.slice(0, LIST_CAP).map(show).join(', ');
  return items.length > LIST_CAP ? head + ', … (' + items.length + ' in total)' : head;
}

function checkSections(report) {
  return MANDATORY_SECTIONS.filter(spec => !report.byKey(spec.key))
    .map(spec => problem('missing-section:' + spec.key, 'Mandatory section is missing: "## ' + spec.title + '".'));
}

function checkFingerprint(report, manifest) {
  const match = /Audit fingerprint:\s*`?([0-9a-f]{64})`?/i.exec(report.lines.join('\n'));
  if (!match) return [problem('fingerprint-missing', 'The report does not state "Audit fingerprint: <64 hex>" from audit.json.')];
  if (match[1] !== manifest.fingerprint) return [problem('fingerprint-mismatch', 'The report cites fingerprint ' + match[1].slice(0, 12) + '… but this audit run is ' + manifest.fingerprint.slice(0, 12) + '…: it was written for a different run (different commit, scope, tools, model roles or skills).')];
  return [];
}

function checkCoverage(report, coverage) {
  const out = [];
  if (!coverage.ok) {
    out.push(problem('coverage-incomplete', 'Coverage is ' + coverage.percent + '% (' + coverage.totals.verifiedFiles + '/' + coverage.totals.files + ' files): '
      + coverage.unread.length + ' unread, ' + coverage.stale.length + ' stale, ' + coverage.missing.length + ' missing, ' + coverage.newFiles.length + ' new. A full audit report needs 100%.'));
  }
  if (!/Coverage:\s*100(?:\.0+)?\s*%/i.test(report.lines.join('\n'))) out.push(problem('coverage-not-stated', 'The report does not state "Coverage: 100%" with the file count from bgz audit coverage.'));
  return out;
}

function checkTags(claims) {
  const out = [];
  const untagged = claims.filter(claim => !TAG.test(claim.text));
  if (untagged.length) out.push(problem('untagged-claim', untagged.length + ' claim line(s) carry none of [Observed], [Source-backed], [Inference], [Unverified]: lines ' + listed(untagged, claim => claim.n) + '.', untagged[0].n));
  const wrong = claims.filter(claim => WRONG_TAG.test(claim.text));
  if (wrong.length) out.push(problem('unknown-bucket', 'Only the four evidence buckets are allowed; found other tags on lines ' + listed(wrong, claim => claim.n) + '.', wrong[0].n));
  const sourced = claims.filter(claim => /\[Source-backed\]/.test(claim.text));
  const noUrl = sourced.filter(claim => !/https?:\/\/\S+/.test(claim.text));
  const noDate = sourced.filter(claim => !/\b20\d{2}-\d{2}-\d{2}\b/.test(claim.text));
  if (noUrl.length) out.push(problem('source-missing-url', '[Source-backed] claims need a primary source URL on the same line: lines ' + listed(noUrl, claim => claim.n) + '.', noUrl[0].n));
  if (noDate.length) out.push(problem('source-missing-date', '[Source-backed] claims need the source date (YYYY-MM-DD) on the same line: lines ' + listed(noDate, claim => claim.n) + '.', noDate[0].n));
  const bare = claims.filter(claim => /\[Observed\]/.test(claim.text) && !/[\w)\]]\.[A-Za-z0-9]{1,8}:\d+|artifacts\/|`[^`]+`|VERIFIED-ON-HOST/.test(claim.text));
  if (bare.length) out.push(problem('observed-without-evidence', '[Observed] claims need a pointer (file:line, an artifacts/ file or a command in backticks): lines ' + listed(bare, claim => claim.n) + '.', bare[0].n));
  return out;
}

export function citationsIn(text, ledgerLines, codeExts, options = {}) {
  const valid = [];
  const bad = [];
  const citations = [];
  for (const match of text.matchAll(CITATION)) {
    const [, file, lineText, endText] = match;
    if (options.skipArtifacts !== false && file.startsWith('artifacts/')) continue;
    const line = Number(lineText);
    const end = endText === undefined ? line : Number(endText);
    citations.push({ file, line, end });
    if (ledgerLines.has(file)) {
      if (line >= 1 && end >= line && end <= ledgerLines.get(file)) valid.push(file + ':' + line);
      else bad.push(file + ':' + line + ' (file has ' + ledgerLines.get(file) + ' lines)');
    } else if (file.includes('/') || codeExts.has(path.extname(file).toLowerCase())) {
      bad.push(file + ':' + line + ' (not in the coverage ledger)');
    }
  }
  return { valid, bad, citations };
}

export function checkCitations(report, ledger) {
  const ledgerLines = new Map(ledger.files.map(file => [file.path, file.lines]));
  const codeExts = new Set(ledger.files.map(file => path.extname(file.path).toLowerCase()).filter(Boolean));
  const out = [];
  const bad = [];
  report.lines.forEach((line, index) => {
    if (report.fenced[index]) return;
    for (const item of citationsIn(line, ledgerLines, codeExts).bad) bad.push({ n: index + 1, item });
  });
  if (bad.length) out.push(problem('bad-citation', bad.length + ' file:line citation(s) do not exist: ' + listed(bad, entry => entry.item + ' at report line ' + entry.n) + '.', bad[0].n));
  const trace = report.byKey('trace');
  if (!trace) return out;
  const blocks = trace.lines.join('\n').split(/\n\s*\n/);
  const chains = blocks.filter(block => citationsIn(block, ledgerLines, codeExts).valid.length >= 3 && /->|→/.test(block));
  if (!chains.length) out.push(problem('trace-without-chain', 'The execution trace has no chain of at least three real file:line hops joined by "->".', trace.start + 1));
  else if (!chains.some(block => /\bhost\b/i.test(block))) out.push(problem('trace-chain-without-host', 'No trace chain reaches the live host: end each chain at the host step, or state it is UNVERIFIED.', trace.start + 1));
  return out;
}

/** The lines that can account for scanner items: the section itself plus any audit artifact it links to that the scanner did not write. */
function accountingLines(section, auditDir) {
  const lines = [...section.lines];
  const root = auditPaths(auditDir).root;
  for (const match of section.lines.join('\n').matchAll(/artifacts\/([\w./-]+)/g)) {
    if (SCANNER_ARTIFACTS.has(match[1])) continue;
    const file = path.resolve(root, 'artifacts', match[1]);
    if (!path.relative(root, file).startsWith('..') && fs.existsSync(file)) lines.push(...fs.readFileSync(file, 'utf8').split(/\r?\n/));
  }
  return lines;
}

/**
 * The item each tagged line is about: its first name after the bullet, table pipe and evidence tag.
 * A scanner item counts as accounted for only when it is the subject of a line, not when it is mentioned in passing.
 */
function subjectIndex(lines) {
  const subjects = new Set();
  for (const line of lines) {
    if (!TAG.test(line)) continue;
    const rest = line.replace(/^\s*(?:[-*+]|\d+[.)])?\s*\|?\s*/, '').replace(/^(?:\s*\[[^\]]+\]\s*|\s*[`*]+)+/, '');
    const match = /^[\w@./()[\]-]+/.exec(rest);
    if (match) subjects.add(match[0].replace(/[.,:;]+$/, ''));
  }
  return subjects;
}

function checkDeadWire(report, scan, auditDir) {
  const section = report.byKey('deadWire');
  if (!section) return [];
  const dead = scan.sections.deadWire;
  const subjects = subjectIndex(accountingLines(section, auditDir));
  const out = [];
  const missing = (label, names, code) => {
    const absent = names.filter(name => !subjects.has(name));
    if (absent.length) out.push(problem(code, absent.length + ' ' + label + ' have no tagged line of their own in the dead-wire sweep (one line per item, starting with its name): ' + listed(absent) + '.', section.start + 1));
  };
  missing('configured env var(s)', dead.envVars.filter(row => row.declaredIn.length).map(row => row.name), 'dead-wire-env-unaccounted');
  missing('MCP tool schema(s)', dead.mcpTools.map(tool => tool.name), 'dead-wire-mcp-unaccounted');
  missing('hardcoded-off flag(s)', dead.featureFlags.map(flag => flag.name), 'dead-wire-flag-unaccounted');
  if (!/MCP authoring|user[- ]AI/i.test(section.lines.join('\n'))) out.push(problem('dead-wire-no-mcp-authoring', 'The dead-wire sweep does not assess zero-cost user-AI MCP authoring opportunities (say what exists, or that none was found).', section.start + 1));
  return out;
}

function checkCoupling(report, scan, auditDir) {
  const section = report.byKey('coupling');
  if (!section) return [];
  const lines = accountingLines(section, auditDir);
  const text = lines.join('\n').toLowerCase();
  const subjects = subjectIndex(lines);
  const out = [];
  const engines = scan.sections.coupling.engines.filter(engine => engine.duplicate && !text.includes(engine.engine)).map(engine => engine.engine);
  if (engines.length) out.push(problem('coupling-engine-unaccounted', 'Duplicated engine(s) found by the scan are not in the coupling map: ' + listed(engines) + '.', section.start + 1));
  const importers = scan.sections.coupling.crossPackageImporters || [];
  const absent = importers.filter(file => !subjects.has(file));
  if (absent.length) out.push(problem('coupling-import-unaccounted', absent.length + ' file(s) with cross-package relative imports have no tagged line of their own in the coupling map: ' + listed(absent) + '.', section.start + 1));
  return out;
}

function fieldOf(line, name) {
  const match = new RegExp('\\b' + name + '\\s*=\\s*([^|]+)', 'i').exec(line);
  return match ? match[1].replace(/`/g, '').trim() : '';
}

function isEvidenceFile(auditDir, evidence) {
  if (!evidence) return false;
  const root = auditPaths(auditDir).root;
  const file = path.resolve(root, evidence);
  if (path.relative(root, file).startsWith('..')) return false;
  return fs.existsSync(file) && fs.statSync(file).size > 0;
}

function verifiedProblem(dep, line, auditDir) {
  const host = fieldOf(line, 'host');
  if (!host || LOCAL_HOST.test(host)) return problem('runtime-certified-from-local', '"' + dep + '" is marked VERIFIED-ON-HOST but host=' + (host || '(none)') + ' is not the real target host. Local or mock runs never certify a host dependency.');
  const evidence = fieldOf(line, 'evidence');
  if (!isEvidenceFile(auditDir, evidence)) return problem('runtime-evidence-missing', '"' + dep + '" is marked VERIFIED-ON-HOST but evidence=' + (evidence || '(none)') + ' is not a non-empty file inside the audit folder.');
  return null;
}

function runtimeLineProblem(dep, line, auditDir) {
  const declaredBlocked = /UNVERIFIED|BLOCKED/.test(line);
  if (/VERIFIED-ON-HOST/.test(line) && !declaredBlocked) return verifiedProblem(dep, line, auditDir);
  if (!declaredBlocked) return problem('runtime-dep-unaccounted', '"' + dep + '" has neither VERIFIED-ON-HOST proof nor an UNVERIFIED / BLOCKED declaration.');
  const needs = fieldOf(line, 'needs');
  if (needs.length < 8 || VAGUE_NEED.test(needs)) return problem('runtime-blocked-without-need', '"' + dep + '" is UNVERIFIED / BLOCKED but does not name the exact missing tool or access (needs=...).');
  return null;
}

function checkRuntime(report, scan, auditDir) {
  const section = report.byKey('runtime');
  if (!section) return [];
  const out = [];
  for (const dep of scan.sections.runtime.dependencies.map(item => item.dep)) {
    const head = new RegExp('^\\s*[-*|]\\s*`?' + dep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '`?\\s*[:|]', 'i');
    const at = section.lines.findIndex(line => head.test(line));
    if (at < 0) { out.push(problem('runtime-dep-unaccounted', 'Runtime dependency "' + dep + '" has no line in the runtime probe section.', section.start + 1)); continue; }
    const found = runtimeLineProblem(dep, section.lines[at], auditDir);
    if (found) out.push({ ...found, line: section.start + at + 2 });
  }
  const media = scan.sections.coupling.engines.some(engine => engine.engine === 'ffmpeg' || engine.engine === 'video-renderer');
  if (media && !section.lines.some(line => /\b(watch|watched|listen|listened)\b/i.test(line) && /VERIFIED-ON-HOST|UNVERIFIED|BLOCKED/.test(line))) {
    out.push(problem('media-output-not-checked', 'The product renders media: the runtime section needs an end-to-end watch/listen check of a real output, or an UNVERIFIED / BLOCKED declaration for it.', section.start + 1));
  }
  return out;
}

function checkFalsification(report) {
  const recommendations = report.byKey('recommendations');
  const falsification = report.byKey('falsification');
  if (!recommendations || !falsification) return [];
  const ids = [...new Set(recommendations.lines.filter(line => LIST_ITEM.test(line) || /^\s*\|/.test(line)).flatMap(line => [...line.matchAll(/\bR(\d+)\b/g)].map(match => 'R' + match[1])))];
  if (!ids.length) return [problem('no-recommendations', 'Recommendations must be labelled R1, R2, … so each one can be challenged.', recommendations.start + 1)];
  const out = [];
  for (const id of ids) {
    const lines = falsification.lines.filter(line => new RegExp('\\b' + id + '\\b').test(line));
    if (!lines.some(line => /disproof|disprove|counter[- ]evidence/i.test(line))) out.push(problem('falsification-missing:' + id, id + ' has no disproof attempt in the Falsification / Counter-Evidence section.', falsification.start + 1));
    if (!lines.some(line => /would overturn|overturned by/i.test(line))) out.push(problem('overturn-missing:' + id, id + ' does not state what evidence would overturn it.', falsification.start + 1));
  }
  return out;
}

function checkArchitectureDiagnosis(report, scan, auditDir) {
  const out = [];
  const arch = scan?.sections?.architecture;
  const diag = report.byKey('diagnosis');
  const target = report.byKey('target');
  if (diag && arch) {
    const diagText = accountingLines(diag, auditDir).join('\n');
    const missingGods = (arch.criticalGodFiles || []).filter(g => !diagText.includes(g.path)).map(g => g.path + ' (' + g.lines + ' lines)');
    if (missingGods.length) {
      out.push(problem('diagnosis-god-file-unaccounted', missingGods.length + ' critical god file(s) (>=2,000 lines) are not diagnosed in Root Architectural Diagnosis: ' + listed(missingGods) + '.', diag.start + 1));
    }
    const missingPatches = (arch.buildTimePatches || []).filter(p => !diagText.includes(p.file)).map(p => p.file);
    if (missingPatches.length) {
      out.push(problem('diagnosis-build-patch-unaccounted', missingPatches.length + ' build-time rewrite script(s) are not addressed in Root Architectural Diagnosis: ' + listed(missingPatches) + '.', diag.start + 1));
    }
    const missingTables = (arch.sharedTableWriters || []).slice(0, 10).filter(t => !diagText.toLowerCase().includes(t.table.toLowerCase())).map(t => t.table);
    if (missingTables.length) {
      out.push(problem('diagnosis-shared-table-unaccounted', missingTables.length + ' shared database table write conflict(s) are not addressed in Root Architectural Diagnosis: ' + listed(missingTables) + '.', diag.start + 1));
    }
  }
  if (target) {
    const targetText = accountingLines(target, auditDir).join('\n');
    if (!/\b(delete|remove|retire|simplify|drop|replace)\b/i.test(targetText)) {
      out.push(problem('target-missing-delete-test', 'Target Modular Architecture must explicitly state what to delete, retire, or simplify (the deletion test).', target.start + 1));
    }
  }
  return out;
}

function loadScan(auditDir) {
  const file = path.join(auditPaths(auditDir).artifacts, 'scan.json');
  return fs.existsSync(file) ? readJsonFile(file, 'Scan result') : null;
}

/** Validate a report against its audit folder. Returns { ok, errors, checked }. */
export function validateReport(auditDir, reportPath) {
  let text;
  try { text = fs.readFileSync(reportPath, 'utf8'); }
  catch (error) { throw new Error('Report could not be read at ' + reportPath + ' (' + error.code + ').'); }
  const { manifest, ledger } = loadAudit(auditDir);
  const report = parseReport(text);
  const coverage = computeCoverage(auditDir);
  const scan = loadScan(auditDir);
  const swarmSection = report.byKey('swarm');
  const swarm = swarmSection ? parseSwarm(swarmSection.lines, swarmSection.start + 1) : { waves: [], finalVerification: 0, allowedLines: new Set() };
  const claims = claimLines(report, swarm.allowedLines);
  const errors = [
    ...checkSections(report),
    ...checkFingerprint(report, manifest),
    ...checkCoverage(report, coverage),
    ...checkTags(claims),
    ...checkCitations(report, ledger),
    ...verifyReportCodeQuotes(manifest.target, report.lines),
    ...checkFalsification(report),
    ...(swarmSection ? checkSwarm(swarm) : []),
  ];
  if (!scan) errors.push(problem('scan-missing', 'artifacts/scan.json is missing: run bgz audit scan before validating a report.'));
  else if (scan.fingerprint !== manifest.fingerprint) errors.push(problem('scan-stale', 'artifacts/scan.json belongs to a different run fingerprint: run bgz audit scan again.'));
  else errors.push(...checkArchitectureDiagnosis(report, scan, auditDir), ...checkDeadWire(report, scan, auditDir), ...checkCoupling(report, scan, auditDir), ...checkRuntime(report, scan, auditDir));
  return {
    ok: errors.length === 0,
    errors,
    checked: { claims: claims.length, sections: report.sections.length, coveragePercent: coverage.percent, waves: swarm.waves.length },
  };
}

export function renderValidation(result, limit = 40) {
  if (result.ok) {
    return 'REPORT PASSES THE MECHANICAL GATE (' + result.checked.claims + ' tagged claims, coverage ' + result.checked.coveragePercent + '%, ' + result.checked.waves + ' wave(s)). This checks form and evidence pointers, not whether the conclusions are right.';
  }
  const lines = ['REPORT REJECTED: ' + result.errors.length + ' problem(s)'];
  for (const error of result.errors.slice(0, limit)) lines.push('- [' + error.code + ']' + (error.line ? ' line ' + error.line + ':' : '') + ' ' + error.message);
  if (result.errors.length > limit) lines.push('… ' + (result.errors.length - limit) + ' more');
  return lines.join('\n');
}
