import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ownedPath, writeOwnedFile } from '../../hooks/lib/owned-path.mjs';
import { sanitize } from '../../hooks/lib/secrets.mjs';
import {
  GATE_NAMES,
  safeItemId,
  sha256Text,
  shaMatches,
  readGateEvidence,
  validateEvidenceRecord,
  validateRootCause,
} from './orchestrator-linter.mjs';
import { readBoard, writeBoard, renderProject } from './board.mjs';
import { collectChangeSet, scanFileSizeFindings } from './standard-checks.mjs';
import { toolchainStatus, runStandardCheck } from './toolchain.mjs';
import { hasUiSurfaceChanges, verifySurfaceProofReceipt } from './surface-proof.mjs';

const VALID_KINDS = new Set(['bugfix', 'contract', 'job', 'feature']);
const GATE_ALIASES = {
  cleancode: 'cleanCode',
  lint: 'cleanCode',
  lintpass: 'cleanCode',
  sharedcontract: 'sharedContract',
  contract: 'sharedContract',
  contractcheck: 'sharedContract',
  buglock: 'bugLock',
  regressiontest: 'bugLock',
  test: 'bugLock',
  liveandparity: 'liveAndParity',
  deployparity: 'liveAndParity',
  live: 'liveAndParity',
  failurealarm: 'failureAlarm',
  alarm: 'failureAlarm',
  rootcause: 'rootCause',
  trace: 'rootCause',
  wiretrace: 'rootCause',
};

const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;
const NO_CODE_PROJECT = 'cleanCode: no code project found in the code folder: pass --code-dir <folder> or set gates.codeDir; for work with no code use --na cleanCode:<reason>';

function normalizeGateName(raw) {
  const key = String(raw || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  return GATE_ALIASES[key] || '';
}

function normalizeCliArgs(args = []) {
  const out = [];
  for (const arg of args) {
    if (typeof arg === 'string' && arg.startsWith('--') && arg.includes('=') && arg !== '--') {
      const idx = arg.indexOf('=');
      out.push(arg.slice(0, idx), arg.slice(idx + 1));
    } else {
      out.push(arg);
    }
  }
  return out;
}

function parseNaSpec(rawSpec, targetMap) {
  if (!nonEmpty(rawSpec)) return;
  const parts = String(rawSpec).split(/,(?=\s*[A-Za-z][A-Za-z_-]*\s*:)/);
  for (const part of parts) {
    const idx = part.indexOf(':');
    if (idx < 0) throw new Error('Invalid --na entry (expected gate:reason): ' + part);
    const gate = normalizeGateName(part.slice(0, idx));
    if (!gate) throw new Error('Unknown gate name in --na: ' + part.slice(0, idx).trim());
    const reason = part.slice(idx + 1).trim();
    if (!reason) throw new Error('Empty reason for --na ' + gate + ': explicit reason is required.');
    targetMap[gate] = reason;
  }
}

export function parseVerifyGatesArgs(args = []) {
  const list = normalizeCliArgs(args);
  if (list[0] === 'verify-gates') list.shift();
  const opts = {
    cwd: '',
    codeDir: '',
    item: '',
    kind: 'feature',
    kindExplicit: false,
    base: '',
    beforeSha: '',
    rootCauseFile: '',
    trace: '',
    designVerdict: '',
    reference: '',
    traceAuthor: '',
    testCmd: '',
    testId: '',
    recordBefore: false,
    producer: '',
    consumers: [],
    alarm: '',
    fireDrillCmd: '',
    na: {},
    mentor: '',
    check: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    const next = () => {
      const val = list[i + 1];
      if (val == null || val.startsWith('--')) throw new Error('Missing value for ' + arg);
      i += 1;
      return val;
    };
    if (arg === '--cwd') opts.cwd = next();
    else if (arg === '--code-dir') opts.codeDir = next();
    else if (arg === '--item') opts.item = next();
    else if (arg === '--kind') {
      opts.kind = next().trim().toLowerCase();
      opts.kindExplicit = true;
    } else if (arg === '--base') opts.base = next();
    else if (arg === '--before-sha') opts.beforeSha = next();
    else if (arg === '--root-cause-file') opts.rootCauseFile = next();
    else if (arg === '--trace') opts.trace = next();
    else if (arg === '--design-verdict') opts.designVerdict = next();
    else if (arg === '--reference') opts.reference = next();
    else if (arg === '--trace-author') opts.traceAuthor = next();
    else if (arg === '--test-cmd') opts.testCmd = next();
    else if (arg === '--test-id') opts.testId = next();
    else if (arg === '--record-before') opts.recordBefore = true;
    else if (arg === '--producer') opts.producer = next();
    else if (arg === '--consumers') {
      const items = next().split(',').map(s => s.trim()).filter(Boolean);
      opts.consumers.push(...items);
    } else if (arg === '--alarm') opts.alarm = next();
    else if (arg === '--fire-drill-cmd') opts.fireDrillCmd = next();
    else if (arg === '--na') parseNaSpec(next(), opts.na);
    else if (arg === '--mentor') opts.mentor = next();
    else if (arg === '--check') opts.check = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--') continue;
    else if (arg.startsWith('--')) throw new Error('Unknown option: ' + arg);
    else throw new Error('Unexpected argument: ' + arg);
  }
  return opts;
}

function realProject(cwd) {
  const dir = nonEmpty(cwd) ? cwd : process.cwd();
  const root = fs.realpathSync.native(dir);
  if (!fs.statSync(root).isDirectory()) throw new Error('Project cwd must be a directory.');
  return root;
}

function readGateConfig(root, board) {
  const boardGates = board && typeof board.gatesConfig === 'object' && board.gatesConfig && !Array.isArray(board.gatesConfig)
    ? board.gatesConfig
    : {};
  let configGates = {};
  const cfgPath = ownedPath(root, '.bgzflow/config.json');
  if (cfgPath && fs.existsSync(cfgPath)) {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    if (parsed && typeof parsed === 'object' && parsed.gates && typeof parsed.gates === 'object' && !Array.isArray(parsed.gates)) {
      configGates = parsed.gates;
    }
  }
  const merged = { ...boardGates, ...configGates };
  if (!nonEmpty(merged.releaseRef) && nonEmpty(board?.releaseRef)) {
    merged.releaseRef = board.releaseRef;
  }
  return merged;
}

function getGitHeadSha(root) {
  const res = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  if (res.error || res.status !== 0) return '';
  return String(res.stdout || '').trim();
}

function boundTail(rawText, limit = 1000) {
  const clean = sanitize(String(rawText || '')).trim();
  if (clean.length <= limit) return clean;
  return clean.slice(-limit);
}

function runShellCheck(root, gate, command, headSha, extra = {}) {
  const res = spawnSync(command, {
    cwd: root,
    shell: true,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const combined = [res.stdout || '', res.stderr || '', res.error ? res.error.message : ''].filter(Boolean).join('\n');
  const outputTail = boundTail(combined);
  const exitCode = res.error
    ? (typeof res.status === 'number' && res.status !== 0 ? res.status : 1)
    : (typeof res.status === 'number' ? res.status : 1);
  return {
    gate,
    status: exitCode === 0 ? 'pass' : 'fail',
    command,
    exitCode,
    sha: headSha || 'no-git',
    recordedAt: new Date().toISOString(),
    outputTailHash: sha256Text(outputTail),
    outputTail,
    ...extra,
  };
}

function checkReleaseParity(root, headSha, releaseRef) {
  const verify = spawnSync('git', ['rev-parse', '--verify', '--quiet', releaseRef], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  if (verify.error || verify.status !== 0) {
    const outputTail = boundTail('Unknown releaseRef: ' + releaseRef + '\n' + (verify.stderr || ''));
    return {
      gate: 'liveAndParity',
      status: 'fail',
      command: 'git merge-base --is-ancestor ' + headSha + ' ' + releaseRef,
      exitCode: typeof verify.status === 'number' && verify.status !== 0 ? verify.status : 1,
      sha: headSha,
      releaseRef,
      recordedAt: new Date().toISOString(),
      outputTailHash: sha256Text(outputTail),
      outputTail,
    };
  }

  const res = spawnSync('git', ['merge-base', '--is-ancestor', headSha, releaseRef], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  const outputTail = boundTail([res.stdout || '', res.stderr || '', res.error ? res.error.message : ''].filter(Boolean).join('\n'));
  const exitCode = res.error ? 1 : (typeof res.status === 'number' ? res.status : 1);
  return {
    gate: 'liveAndParity',
    status: exitCode === 0 ? 'pass' : 'fail',
    command: 'git merge-base --is-ancestor ' + headSha + ' ' + releaseRef,
    exitCode,
    sha: headSha,
    releaseRef,
    recordedAt: new Date().toISOString(),
    outputTailHash: sha256Text(outputTail),
    outputTail,
  };
}

function verifyRepoFile(root, relPath) {
  if (!nonEmpty(relPath)) return { ok: false, error: 'Empty path' };
  const checked = ownedPath(root, relPath.trim());
  if (!checked || !fs.existsSync(checked)) {
    return { ok: false, error: 'Declared contract surface does not exist inside repo: ' + relPath };
  }
  return { ok: true, resolved: checked };
}

function writeEvidenceFile(root, itemId, evidence) {
  const evidenceDir = ownedPath(root, '.bgzflow/evidence', { directory: true, create: true });
  if (!evidenceDir) throw new Error('Refusing unsafe .bgzflow/evidence directory.');
  const evidencePath = ownedPath(root, '.bgzflow/evidence/' + itemId + '.json');
  if (!evidencePath) throw new Error('Refusing unsafe evidence path for ' + itemId);
  writeOwnedFile(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
  return evidencePath;
}

function findBoardMatches(board, itemId) {
  const matches = [];
  if (!board || typeof board !== 'object') return matches;
  if (Array.isArray(board.workers)) {
    for (const w of board.workers) {
      if (w && typeof w === 'object' && (w.itemId === itemId || w.id === itemId)) matches.push({ section: 'workers', item: w });
    }
  }
  for (const key of ['liveAndWatch', 'readyToSwitchOn', 'recentDone']) {
    const list = board[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object' && item.id === itemId) matches.push({ section: key, item });
    }
  }
  return matches;
}

function updateBoardDigest(root, itemId, digest, mentorLine) {
  const board = readBoard(root);
  if (!board) return { boardUpdated: false, trackerRendered: false };
  const matches = findBoardMatches(board, itemId);
  for (const { item } of matches) {
    item.gates = digest;
    if (nonEmpty(mentorLine)) item.mentorLine = mentorLine.trim();
  }
  if (matches.length > 0) {
    writeBoard(root, board);
  }
  const outName = nonEmpty(board.primaryTracker) ? path.basename(board.primaryTracker.trim().replace(/\\/g, '/')) : 'TRACKER.html';
  const rendered = renderProject(root, { out: outName });
  return { boardUpdated: matches.length > 0, trackerRendered: Boolean(rendered.ok), renderError: rendered.ok ? null : rendered.lint };
}

function buildCompactDigest(kind, sha, gates, naReasons) {
  const digest = {
    kind,
    sha: sha || '',
    cleanCode: gates.cleanCode,
    sharedContract: gates.sharedContract,
    bugLock: gates.bugLock,
    liveAndParity: gates.liveAndParity,
    failureAlarm: gates.failureAlarm,
    ...(gates.rootCause ? { rootCause: gates.rootCause } : {}),
  };
  if (naReasons && Object.keys(naReasons).length > 0) {
    digest.naReasons = { ...naReasons };
  }
  return digest;
}

function normalizeNaInput(rawNa) {
  if (!rawNa) return {};
  if (typeof rawNa === 'string') {
    const out = {};
    parseNaSpec(rawNa, out);
    return out;
  }
  if (typeof rawNa === 'object' && !Array.isArray(rawNa)) {
    const out = {};
    for (const [k, v] of Object.entries(rawNa)) {
      const gate = normalizeGateName(k);
      if (!gate) throw new Error('Unknown gate name in na: ' + k);
      if (!nonEmpty(v)) throw new Error('Empty reason for na ' + gate);
      out[gate] = String(v).trim();
    }
    return out;
  }
  return {};
}

function runCheckMode(root, itemId, opts, board, cfg, headSha) {
  const evidence = readGateEvidence(root, itemId);
  const errors = [];
  if (!evidence || evidence.__invalid) {
    return {
      ok: false,
      itemId,
      kind: opts.kind,
      sha: headSha || '',
      gates: {},
      errors: ['Missing or invalid evidence file at .bgzflow/evidence/' + itemId + '.json'],
    };
  }

  const integrity = validateEvidenceRecord(evidence, { headSha, checkHeadSha: Boolean(headSha) });
  if (!integrity.ok) errors.push(...integrity.problems);

  const kind = String(opts.kindExplicit ? opts.kind : (evidence.kind || opts.kind || 'feature')).trim().toLowerCase();
  const evGates = evidence.gates && typeof evidence.gates === 'object' ? evidence.gates : {};
  const naReasons = evidence.naReasons && typeof evidence.naReasons === 'object' ? evidence.naReasons : {};

  const rootCause = validateRootCause(root, evidence, { kind, base: opts.base || cfg.baseRef, codeRoot: opts.codeDir || cfg.codeDir ? path.resolve(root, opts.codeDir || cfg.codeDir) : undefined });
  errors.push(...rootCause.problems);
  if (rootCause.required && evGates.rootCause !== 'pass') errors.push('rootCause requires a passing verified trace.');

  let naCount = 0;
  for (const gateName of GATE_NAMES) {
    const val = String(evGates[gateName] || '').trim().toLowerCase();
    if (val === 'fail' || val === 'pending' || val === 'recorded-before') {
      errors.push('Gate ' + gateName + ' is ' + val + ' (not verified).');
    }
    if (val === 'n/a') {
      if (gateName !== 'rootCause') naCount += 1;
      if (!nonEmpty(naReasons[gateName])) {
        errors.push('Gate ' + gateName + ' is n/a without naReason.');
      }
    }
  }
  if (naCount / (GATE_NAMES.length - 1) > 0.6) {
    errors.push('More than 60% of gates (' + naCount + '/' + (GATE_NAMES.length - 1) + ') marked n/a.');
  }
  if (kind === 'bugfix' && String(evGates.bugLock || '').trim().toLowerCase() === 'n/a') {
    errors.push('bugfix cannot mark bugLock as n/a.');
  }
  if (kind === 'contract' && String(evGates.sharedContract || '').trim().toLowerCase() === 'n/a') {
    errors.push('contract cannot mark sharedContract as n/a.');
  }
  if (kind === 'job' && String(evGates.failureAlarm || '').trim().toLowerCase() === 'n/a') {
    errors.push('job cannot mark failureAlarm as n/a.');
  }

  if (kind === 'bugfix') {
    const fb = evidence.failedBefore;
    const pa = evidence.passesAfter;
    if (!fb || fb.exitCode === 0 || !nonEmpty(fb.testId)) {
      errors.push('bugfix evidence lacks valid non-zero failedBefore receipt.');
    }
    if (!pa || pa.exitCode !== 0 || !nonEmpty(pa.testId)) {
      errors.push('bugfix evidence lacks valid zero-exit passesAfter receipt.');
    }
    if (fb && pa && fb.testId !== pa.testId) {
      errors.push('bugfix testId mismatch between failedBefore (' + fb.testId + ') and passesAfter (' + pa.testId + ').');
    }
    if (pa && headSha && !shaMatches(pa.sha, headSha)) {
      errors.push('bugfix passesAfter sha (' + (pa.sha || 'none') + ') does not match HEAD (' + headSha + ').');
    }
  }

  if (kind === 'contract') {
    if (evGates.sharedContract !== 'pass' && nonEmpty(cfg.contract)) {
      errors.push('contract requires passing sharedContract.');
    }
    if (nonEmpty(evidence.producer) && !verifyRepoFile(root, evidence.producer).ok) {
      errors.push('Declared producer file missing: ' + evidence.producer);
    }
    if (Array.isArray(evidence.consumers)) {
      for (const c of evidence.consumers) {
        if (!verifyRepoFile(root, c).ok) errors.push('Declared consumer file missing: ' + c);
      }
    }
  }

  if (kind === 'job') {
    if (evGates.failureAlarm !== 'pass' || !nonEmpty(evidence.alarmSink)) {
      errors.push('job requires passing failureAlarm and non-empty alarmSink.');
    }
  }

  if (nonEmpty(cfg.releaseRef) && headSha) {
    const parity = checkReleaseParity(root, headSha, cfg.releaseRef.trim());
    if (!parity.status || parity.status !== 'pass') {
      errors.push('HEAD (' + headSha + ') is not reachable from releaseRef (' + cfg.releaseRef + ').');
    }
  }

  if (board) {
    const matches = findBoardMatches(board, itemId);
    for (const { item } of matches) {
      if (!item.gates) continue;
      if (nonEmpty(item.gates.sha) && nonEmpty(evidence.sha) && !shaMatches(evidence.sha, item.gates.sha)) {
        errors.push('Board digest sha (' + item.gates.sha + ') does not match evidence sha (' + evidence.sha + ').');
      }
      for (const gateName of GATE_NAMES) {
        const claimed = String(item.gates[gateName] || '').trim().toLowerCase();
        if (claimed === 'pass' && evGates[gateName] !== 'pass') {
          errors.push('Board claims pass on ' + gateName + ' but evidence has ' + (evGates[gateName] || 'missing') + '.');
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    itemId,
    kind,
    sha: evidence.sha || headSha || '',
    gates: evGates,
    errors,
    warnings: [],
    evidencePath: path.join(root, '.bgzflow', 'evidence', itemId + '.json'),
  };
}

export async function runVerifyGates(input = {}) {
  const opts = {
    cwd: input.cwd || '',
    codeDir: input.codeDir || '',
    item: input.item || '',
    kind: String(input.kind || 'feature').trim().toLowerCase(),
    kindExplicit: Boolean(input.kindExplicit || input.kind),
    base: input.base || '',
    beforeSha: input.beforeSha || '',
    rootCauseFile: input.rootCauseFile || '',
    rootCause: input.rootCause,
    trace: input.trace || '',
    designVerdict: input.designVerdict || '',
    reference: input.reference || '',
    traceAuthor: input.traceAuthor || '',
    testCmd: input.testCmd || '',
    testId: input.testId || '',
    recordBefore: Boolean(input.recordBefore),
    producer: input.producer || '',
    consumers: Array.isArray(input.consumers)
      ? input.consumers.map(s => String(s).trim()).filter(Boolean)
      : (nonEmpty(input.consumers) ? String(input.consumers).split(',').map(s => s.trim()).filter(Boolean) : []),
    alarm: input.alarm || '',
    fireDrillCmd: input.fireDrillCmd || '',
    na: normalizeNaInput(input.na),
    mentor: input.mentor || '',
    check: Boolean(input.check),
  };

  if (!VALID_KINDS.has(opts.kind)) {
    throw new Error('Invalid --kind "' + opts.kind + '". Expected bugfix, contract, job, or feature.');
  }
  const itemId = safeItemId(opts.item);
  if (!itemId) {
    throw new Error('Valid --item <id> (alphanumeric, ., _, -) is required.');
  }

  const root = realProject(opts.cwd);
  const board = readBoard(root);
  const cfg = readGateConfig(root, board);
  const headSha = getGitHeadSha(root);

  if (opts.check) {
    return runCheckMode(root, itemId, opts, board, cfg, headSha);
  }

  const existing = readGateEvidence(root, itemId);
  const existingValid = existing && !existing.__invalid ? existing : null;
  let rootCauseEvidence = opts.rootCause || existingValid?.rootCause;
  if (opts.rootCauseFile) {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(root, opts.rootCauseFile), 'utf8').replace(/^\uFEFF/, ''));
    rootCauseEvidence = parsed.rootCause || parsed;
  }
  if (opts.trace || opts.designVerdict || opts.reference || opts.traceAuthor) {
    rootCauseEvidence = {
      trace: Array.isArray(opts.trace) ? opts.trace : String(opts.trace).split(',').map(value => value.trim()).filter(Boolean),
      designVerdict: opts.designVerdict,
      reference: opts.reference,
      author: opts.traceAuthor,
    };
  }


  if (opts.recordBefore) {
    const testCmd = nonEmpty(opts.testCmd) ? opts.testCmd.trim() : (nonEmpty(cfg.test) ? cfg.test.trim() : '');
    if (!testCmd) {
      return {
        ok: false,
        itemId,
        kind: opts.kind,
        sha: headSha || 'no-git',
        gates: {},
        failedBefore: null,
        errors: ['--record-before requires --test-cmd or configured gates.test.'],
        warnings: [],
      };
    }
    const testId = nonEmpty(opts.testId) ? opts.testId.trim() : ('cmd:' + testCmd);
    const beforeSha = nonEmpty(opts.beforeSha) ? opts.beforeSha.trim() : (nonEmpty(opts.base) ? opts.base.trim() : (headSha || 'no-git'));
    const check = runShellCheck(root, 'bugLock:before', testCmd, beforeSha, { testId });
    if (check.exitCode === 0) {
      return {
        ok: false,
        itemId,
        kind: opts.kind,
        sha: beforeSha,
        gates: { ...(existingValid?.gates || {}), bugLock: 'fail' },
        failedBefore: null,
        errors: ['Baseline test for --record-before exited 0; a bugfix baseline must fail (non-zero) before the fix.'],
        warnings: [],
      };
    }
    const failedBefore = {
      testId,
      command: testCmd,
      exitCode: check.exitCode,
      sha: beforeSha,
      recordedAt: check.recordedAt,
      outputTailHash: check.outputTailHash,
      outputTail: check.outputTail,
    };
    const nextGates = {
      cleanCode: existingValid?.gates?.cleanCode || 'unconfigured',
      sharedContract: existingValid?.gates?.sharedContract || 'unconfigured',
      bugLock: 'pending',
      liveAndParity: existingValid?.gates?.liveAndParity || 'unconfigured',
      failureAlarm: existingValid?.gates?.failureAlarm || 'unconfigured',
      rootCause: existingValid?.gates?.rootCause || 'pending',
    };
    const evidence = {
      schema: 1,
      itemId,
      kind: opts.kind,
      sha: beforeSha,
      recordedAt: check.recordedAt,
      gates: nextGates,
      ...(rootCauseEvidence ? { rootCause: rootCauseEvidence } : {}),
      rootCauseBase: opts.base || cfg.baseRef || '',
      naReasons: existingValid?.naReasons || {},
      failedBefore,
      checks: [...(Array.isArray(existingValid?.checks) ? existingValid.checks.filter(c => c && c.gate !== 'bugLock:before') : []), check],
    };
    const evidencePath = writeEvidenceFile(root, itemId, evidence);
    const digest = buildCompactDigest(opts.kind, beforeSha, nextGates, evidence.naReasons);
    const boardState = updateBoardDigest(root, itemId, digest, opts.mentor);
    return {
      ok: true,
      itemId,
      kind: opts.kind,
      sha: beforeSha,
      gates: nextGates,
      failedBefore,
      evidencePath,
      ...boardState,
      errors: [],
      warnings: [],
    };
  }

  const checks = [];
  const gates = {};
  const naReasons = {};
  const errors = [];
  const warnings = [];
  const sha = headSha || 'no-git';

  // Gate 1: cleanCode (engineering standard)
  const lintCmd = nonEmpty(cfg.lint) ? cfg.lint.trim() : '';
  const typeCmd = nonEmpty(cfg.typecheck) ? cfg.typecheck.trim() : '';
  const STANDARD_FIELDS = ['lint', 'format', 'complexity', 'silentFailure', 'boundaries', 'deadCode', 'duplication', 'secrets', 'security'];
  const PROJECT_EXTRA_FIELDS = ['format', 'boundaries', 'deadCode', 'complexity', 'security'];
  const TOOLCHAIN_ONLY_FIELDS = new Set(['silentFailure', 'secrets']);
  const cleanCodeInfo = { ran: [], notWired: [], builtin: {}, standard: [] };
  for (const field of PROJECT_EXTRA_FIELDS) {
    if (!nonEmpty(cfg[field])) cleanCodeInfo.notWired.push(field);
  }
  const toolchainOffMap = cfg.toolchainOff && typeof cfg.toolchainOff === 'object' && !Array.isArray(cfg.toolchainOff) ? cfg.toolchainOff : {};
  const toolchainOffReason = (field) => (typeof toolchainOffMap[field] === 'string' && toolchainOffMap[field].trim()) ? toolchainOffMap[field].trim() : '';
  const builtinOffMap = cfg.builtinOff && typeof cfg.builtinOff === 'object' && !Array.isArray(cfg.builtinOff) ? cfg.builtinOff : {};
  const builtinOffReason = (name) => (typeof builtinOffMap[name] === 'string' && builtinOffMap[name].trim()) ? builtinOffMap[name].trim() : '';
  const blankStandard = (reason) => STANDARD_FIELDS.map(field => {
    const why = toolchainOffReason(field);
    return {
      field,
      source: why ? 'off' : 'toolchain',
      status: why ? 'off' : 'skipped',
      newCount: 0,
      knownCount: 0,
      baselineCreated: false,
      reason: why || reason,
    };
  });
  const markBuiltinSkipped = (reason) => {
    const why = builtinOffReason('fileSize');
    cleanCodeInfo.builtin.fileSize = why
      ? { status: 'off', findings: 0, reason: why }
      : { status: 'skipped', findings: 0, reason };
  };

  const codeDirRaw = nonEmpty(opts.codeDir) ? opts.codeDir.trim() : (nonEmpty(cfg.codeDir) ? cfg.codeDir.trim() : '');
  let codeRoot = root;
  let codeDirError = '';
  let uiChangedFiles = [];
  if (codeDirRaw) {
    const resolvedCodeDir = path.resolve(root, codeDirRaw);
    try {
      if (!fs.existsSync(resolvedCodeDir) || !fs.statSync(resolvedCodeDir).isDirectory()) {
        codeDirError = 'cleanCode code directory does not exist: ' + codeDirRaw;
      } else {
        codeRoot = fs.realpathSync.native(resolvedCodeDir);
      }
    } catch {
      codeDirError = 'cleanCode code directory is not usable: ' + codeDirRaw;
    }
  }

  if (codeDirError) {
    gates.cleanCode = 'fail';
    errors.push(codeDirError);
    cleanCodeInfo.standard = blankStandard('code directory is not usable');
    markBuiltinSkipped('code directory is not usable');
  } else if (opts.na.cleanCode) {
    if (lintCmd || typeCmd) {
      errors.push('Cannot mark cleanCode as n/a when lint or typecheck is configured.');
    }
    gates.cleanCode = 'n/a';
    naReasons.cleanCode = opts.na.cleanCode;
    cleanCodeInfo.standard = blankStandard('cleanCode marked n/a');
    markBuiltinSkipped('cleanCode marked n/a');
  } else {
    const projectFields = [];
    if (lintCmd && !toolchainOffReason('lint')) projectFields.push(['lint', lintCmd]);
    if (typeCmd && !toolchainOffReason('typecheck')) projectFields.push(['typecheck', typeCmd]);
    for (const field of PROJECT_EXTRA_FIELDS) {
      if (!nonEmpty(cfg[field]) || toolchainOffReason(field)) continue;
      projectFields.push([field, cfg[field].trim()]);
    }
    const cleanReceipts = [];
    const projectResults = new Map();
    const secondsByField = new Map();
    let failedField = '';
    for (const [field, command] of projectFields) {
      const startedAt = Date.now();
      const receipt = runShellCheck(codeRoot, 'cleanCode:' + field, command, sha);
      secondsByField.set(field, (Date.now() - startedAt) / 1000);
      cleanReceipts.push(receipt);
      cleanCodeInfo.ran.push(field);
      projectResults.set(field, receipt);
      if (receipt.exitCode !== 0 && !failedField) failedField = field;
    }
    checks.push(...cleanReceipts);

    const maxFileLines = Number.isFinite(Number(cfg.maxFileLines)) && Number(cfg.maxFileLines) > 0 ? Number(cfg.maxFileLines) : 800;
    const baseForChecks = nonEmpty(opts.base)
      ? opts.base.trim()
      : (nonEmpty(opts.beforeSha) ? opts.beforeSha.trim() : (nonEmpty(cfg.baseRef) ? cfg.baseRef.trim() : ''));
    const changeSet = collectChangeSet(codeRoot, {
      base: baseForChecks,
      maxFiles: cfg.maxChangeFiles,
      maxAddedLines: cfg.maxChangeAddedLines,
    });
    uiChangedFiles = (changeSet?.files || []).map(f => f.path);
    const gatherFailed = changeSet.skipped && Boolean(changeSet.hard);
    // No code project: nothing to check, nothing configured. A git repository with changes is still checked first.
    const noCodeProject = projectFields.length === 0
      && !fs.existsSync(path.join(codeRoot, 'package.json'))
      && (changeSet.gitRepo === false || changeSet.files.length === 0);
    if (gatherFailed) {
      gates.cleanCode = 'fail';
      errors.push('cleanCode change checks failed: ' + changeSet.reason);
    } else if (noCodeProject) {
      gates.cleanCode = 'fail';
      errors.push(NO_CODE_PROJECT);
    }
    const baselineDir = path.join(root, '.bgzflow', 'baselines');
    const fileSizeOff = builtinOffReason('fileSize');
    let fileSizeFindings = [];
    if (changeSet.skipped) {
      if (fileSizeOff) {
        cleanCodeInfo.builtin.fileSize = { status: 'off', findings: 0, reason: fileSizeOff };
      } else if (gatherFailed) {
        cleanCodeInfo.builtin.fileSize = { status: 'fail', findings: 0, reason: changeSet.reason };
      } else {
        cleanCodeInfo.builtin.fileSize = { status: 'skipped', findings: 0, reason: changeSet.reason };
        warnings.push('cleanCode built-in checks skipped: ' + changeSet.reason);
      }
    } else if (fileSizeOff) {
      cleanCodeInfo.builtin.fileSize = { status: 'off', findings: 0, reason: fileSizeOff };
    } else {
      fileSizeFindings = scanFileSizeFindings(changeSet.files, { maxLines: maxFileLines });
      cleanCodeInfo.builtin.fileSize = { status: fileSizeFindings.length ? 'fail' : 'pass', findings: fileSizeFindings.length };
    }

    const projectSet = new Set(projectFields.map(([field]) => field));
    const toolchainFields = STANDARD_FIELDS.filter(field => !toolchainOffReason(field) && (TOOLCHAIN_ONLY_FIELDS.has(field) || !projectSet.has(field)));
    const toolchainResults = new Map();
    let toolchainMissing = false;
    if (gatherFailed) {
      toolchainMissing = false;
    } else if (toolchainFields.length > 0 && !toolchainStatus().installed) {
      toolchainMissing = true;
      errors.push('standard toolchain not installed: run bgz toolchain install');
    } else if (toolchainFields.length > 0) {
      for (const field of toolchainFields) {
        const startedAt = Date.now();
        const result = runStandardCheck(field, {
          codeDir: codeRoot,
          gatesConfig: cfg,
          changeSet,
          baseRef: baseForChecks,
          baselineDir,
        });
        secondsByField.set(field, (Date.now() - startedAt) / 1000);
        toolchainResults.set(field, result);
      }
    }

    const standard = [];
    const seconds = field => Math.round((secondsByField.get(field) || 0) * 1000) / 1000;
    for (const field of STANDARD_FIELDS) {
      const why = toolchainOffReason(field);
      if (why) {
        standard.push({ field, source: 'off', status: 'off', newCount: 0, knownCount: 0, baselineCreated: false, reason: why, seconds: seconds(field) });
      } else if (projectSet.has(field)) {
        const receipt = projectResults.get(field);
        const ok = Boolean(receipt && receipt.exitCode === 0);
        standard.push({
          field,
          source: 'project',
          status: ok ? 'pass' : 'fail',
          newCount: 0,
          knownCount: 0,
          baselineCreated: false,
          reason: ok ? '' : 'project command exited ' + String(receipt ? receipt.exitCode : ''),
          seconds: seconds(field),
        });
      } else if (toolchainMissing) {
        standard.push({ field, source: 'toolchain', status: 'error', newCount: 0, knownCount: 0, baselineCreated: false, reason: 'standard toolchain not installed: run bgz toolchain install', seconds: seconds(field) });
      } else {
        const result = toolchainResults.get(field) || { source: 'toolchain', status: gatherFailed ? 'skipped' : 'error', newCount: 0, knownCount: 0, baselineCreated: false, reason: gatherFailed ? changeSet.reason : 'check did not run' };
        standard.push({
          field,
          source: result.source || 'toolchain',
          status: result.status,
          newCount: Number(result.newCount) || 0,
          knownCount: Number(result.knownCount) || 0,
          baselineCreated: Boolean(result.baselineCreated),
          reason: result.reason || '',
          seconds: seconds(field),
        });
      }
    }
    cleanCodeInfo.standard = standard;

    const allCommandsPass = !failedField && cleanReceipts.every(r => r.exitCode === 0);
    const standardFailures = standard.filter(entry => entry.source === 'toolchain' && (entry.status === 'fail' || entry.status === 'error'));
    if (!allCommandsPass) {
      gates.cleanCode = 'fail';
      errors.push(failedField ? ('cleanCode ' + failedField + ' check failed.') : 'cleanCode check failed.');
    }
    for (const entry of (gatherFailed ? [] : standardFailures)) {
      gates.cleanCode = 'fail';
      const result = toolchainResults.get(entry.field);
      const findings = Array.isArray(result && result.findings) ? result.findings : [];
      const listed = findings.slice(0, 10).map(f => String(f.file || '') + ':' + String(f.line || 0) + ' ' + String(f.rule || '')).join('; ');
      const detail = entry.status === 'error'
        ? (entry.reason || 'check failed')
        : (listed || entry.reason || 'check failed');
      const fixHint = (entry.field === 'format' || entry.field === 'lint')
        ? '; run: bgz toolchain fix --cwd ' + codeRoot
        : '';
      errors.push('cleanCode ' + entry.field + ' check failed: ' + detail + fixHint);
    }
    for (const entry of standard) {
      if (entry.baselineCreated) warnings.push(entry.field + ' baseline recorded: ' + entry.knownCount + ' known findings');
    }
    if (fileSizeFindings.length > 0) {
      gates.cleanCode = 'fail';
      const listed = fileSizeFindings.slice(0, 10).map(f => f.rule + ' at ' + f.file + ':' + f.line).join('; ');
      errors.push('cleanCode fileSize check failed: ' + listed);
    }
    if (allCommandsPass && !standardFailures.length && fileSizeFindings.length === 0 && gates.cleanCode !== 'fail') gates.cleanCode = 'pass';
  }
  // Gate 2: sharedContract
  const contractCmd = nonEmpty(cfg.contract) ? cfg.contract.trim() : '';
  const producer = nonEmpty(opts.producer) ? opts.producer.trim() : '';
  const consumers = opts.consumers.slice();
  const hasContractInputs = opts.kind === 'contract' || Boolean(producer) || consumers.length > 0 || Boolean(contractCmd);
  if (hasContractInputs) {
    if (opts.kind === 'contract' && opts.na.sharedContract) {
      gates.sharedContract = 'fail';
      errors.push('contract items cannot mark sharedContract as n/a.');
    } else {
      const pathFailures = [];
      if (producer) {
        const res = verifyRepoFile(root, producer);
        if (!res.ok) pathFailures.push(res.error);
      }
      for (const c of consumers) {
        const res = verifyRepoFile(root, c);
        if (!res.ok) pathFailures.push(res.error);
      }
      if (opts.kind === 'contract' && !producer && consumers.length === 0 && !contractCmd) {
        pathFailures.push('contract items require --producer/--consumers or configured gates.contract.');
      }
      if (pathFailures.length > 0) {
        gates.sharedContract = 'fail';
        errors.push(...pathFailures);
        const tail = boundTail(pathFailures.join('\n'));
        checks.push({
          gate: 'sharedContract',
          status: 'fail',
          command: contractCmd || 'verify-contract-paths',
          exitCode: 1,
          sha,
          recordedAt: new Date().toISOString(),
          outputTailHash: sha256Text(tail),
          outputTail: tail,
        });
      } else if (contractCmd) {
        const cReceipt = runShellCheck(root, 'sharedContract', contractCmd, sha, { producer, consumers });
        checks.push(cReceipt);
        gates.sharedContract = cReceipt.exitCode === 0 ? 'pass' : 'fail';
        if (gates.sharedContract === 'fail') errors.push('sharedContract check command failed.');
      } else {
        gates.sharedContract = 'unconfigured';
        warnings.push('sharedContract check command (gates.contract) is not configured.');
      }
    }
  } else if (opts.na.sharedContract) {
    gates.sharedContract = 'n/a';
    naReasons.sharedContract = opts.na.sharedContract;
  } else {
    gates.sharedContract = 'unconfigured';
  }

  // Gate 3: bugLock
  const effectiveTestCmd = nonEmpty(opts.testCmd) ? opts.testCmd.trim() : (nonEmpty(cfg.test) ? cfg.test.trim() : '');
  let failedBefore = existingValid?.failedBefore || null;
  let passesAfter = null;
  if (opts.kind === 'bugfix') {
    if (opts.na.bugLock) {
      gates.bugLock = 'fail';
      errors.push('bugfix items cannot mark bugLock as n/a.');
    } else if (!effectiveTestCmd) {
      gates.bugLock = 'fail';
      errors.push('bugfix requires --test-cmd or configured gates.test.');
    } else {
      const testId = nonEmpty(opts.testId) ? opts.testId.trim() : ('cmd:' + effectiveTestCmd);
      const afterCheck = runShellCheck(root, 'bugLock:after', effectiveTestCmd, sha, { testId });
      checks.push(afterCheck);
      passesAfter = {
        testId,
        command: effectiveTestCmd,
        exitCode: afterCheck.exitCode,
        sha,
        recordedAt: afterCheck.recordedAt,
        outputTailHash: afterCheck.outputTailHash,
        outputTail: afterCheck.outputTail,
      };
      const fbHashOk = failedBefore && (!failedBefore.outputTailHash || failedBefore.outputTailHash === sha256Text(failedBefore.outputTail || ''));
      if (!failedBefore || failedBefore.exitCode === 0 || !nonEmpty(failedBefore.testId) || !fbHashOk) {
        gates.bugLock = 'fail';
        errors.push('bugfix requires a valid failing baseline receipt (--record-before) before passing.');
      } else if (failedBefore.testId !== passesAfter.testId) {
        gates.bugLock = 'fail';
        errors.push('bugLock testId mismatch: failedBefore=' + failedBefore.testId + ', passesAfter=' + passesAfter.testId);
      } else if (afterCheck.exitCode !== 0) {
        gates.bugLock = 'fail';
        errors.push('bugfix regression test still failing (exitCode ' + afterCheck.exitCode + ').');
      } else {
        gates.bugLock = 'pass';
      }
    }
  } else if (effectiveTestCmd) {
    const testId = nonEmpty(opts.testId) ? opts.testId.trim() : ('cmd:' + effectiveTestCmd);
    const tCheck = runShellCheck(root, 'bugLock', effectiveTestCmd, sha, { testId });
    checks.push(tCheck);
    gates.bugLock = tCheck.exitCode === 0 ? 'pass' : 'fail';
    if (gates.bugLock === 'fail') errors.push('Test command failed for bugLock.');
  } else if (opts.na.bugLock) {
    gates.bugLock = 'n/a';
    naReasons.bugLock = opts.na.bugLock;
  } else {
    gates.bugLock = 'unconfigured';
    warnings.push('bugLock is unconfigured (no gates.test configured).');
  }

  // Gate 4: liveAndParity
  const matches = board ? findBoardMatches(board, itemId) : [];
  const liveMatch = matches.find(m => m.section === 'liveAndWatch')?.item || matches[0]?.item || null;
  const inLiveAndWatch = matches.some(m => m.section === 'liveAndWatch');
  const liveProblems = [];
  if (liveMatch) {
    if (liveMatch.status === 'built-only') liveProblems.push('board item status is built-only');
    if (liveMatch.used === false) liveProblems.push('board item marks used: false');
    if (inLiveAndWatch) {
      if (!nonEmpty(liveMatch.builtAt) && !nonEmpty(liveMatch.built)) liveProblems.push('missing builtAt');
      if (!nonEmpty(liveMatch.reachedAt) && !nonEmpty(liveMatch.reached)) liveProblems.push('missing reachedAt');
      if (liveMatch.used !== true && !nonEmpty(liveMatch.usedAt)) liveProblems.push('missing usedAt or used: true');
    }
  }
  let uiSurfaceVerified = false;
  if (opts.kind === 'feature' && !opts.na.liveAndParity && hasUiSurfaceChanges(uiChangedFiles)) {
    const surf = verifySurfaceProofReceipt(root, itemId);
    if (!surf.ok) {
      liveProblems.push(`UI/surface files changed without verified real-surface proof (${surf.reason}). Run: bgz surface-check --item ${itemId} --url <url>`);
    } else {
      uiSurfaceVerified = true;
      const tail = boundTail(`surface:${surf.receipt.surface} shots=${Object.keys(surf.receipt.screenshots || {}).length} errors=0`);
      checks.push({
        gate: 'liveAndParity:surface',
        status: 'pass',
        command: 'bgz surface-check',
        exitCode: 0,
        sha,
        recordedAt: surf.receipt.recordedAt,
        outputTailHash: sha256Text(tail),
        outputTail: tail,
      });
    }
  }
  const releaseRef = nonEmpty(cfg.releaseRef) ? cfg.releaseRef.trim() : '';
  if (liveProblems.length > 0) {
    gates.liveAndParity = 'fail';
    errors.push('liveAndParity failed board proof: ' + liveProblems.join(', '));
    const tail = boundTail(liveProblems.join('; '));
    checks.push({
      gate: 'liveAndParity',
      status: 'fail',
      command: 'board-live-proof',
      exitCode: 1,
      sha,
      recordedAt: new Date().toISOString(),
      outputTailHash: sha256Text(tail),
      outputTail: tail,
    });
  } else if (headSha && releaseRef) {
    const parity = checkReleaseParity(root, headSha, releaseRef);
    checks.push(parity);
    gates.liveAndParity = parity.status;
    if (gates.liveAndParity === 'fail') {
      errors.push('Commit ' + headSha + ' is not reachable from releaseRef ' + releaseRef + '.');
    }
  } else if (uiSurfaceVerified) {
    gates.liveAndParity = 'pass';
  } else if (opts.na.liveAndParity) {
    gates.liveAndParity = 'n/a';
    naReasons.liveAndParity = opts.na.liveAndParity;
  } else {
    gates.liveAndParity = 'unconfigured';
    warnings.push('liveAndParity is unconfigured (no git HEAD or releaseRef configured).');
  }

  // Gate 5: failureAlarm
  const alarmSink = nonEmpty(opts.alarm) ? opts.alarm.trim() : (nonEmpty(cfg.alarmSink) ? cfg.alarmSink.trim() : '');
  const fireDrillCmd = nonEmpty(opts.fireDrillCmd)
    ? opts.fireDrillCmd.trim()
    : (nonEmpty(cfg.fireDrillCmd) ? cfg.fireDrillCmd.trim() : (nonEmpty(cfg.fireDrill) ? cfg.fireDrill.trim() : ''));
  if (opts.kind === 'job') {
    if (opts.na.failureAlarm) {
      gates.failureAlarm = 'fail';
      errors.push('job items cannot mark failureAlarm as n/a.');
    } else if (!alarmSink) {
      gates.failureAlarm = 'fail';
      errors.push('job items require a non-empty --alarm or configured gates.alarmSink.');
    } else if (fireDrillCmd) {
      const fdCheck = runShellCheck(root, 'failureAlarm', fireDrillCmd, sha, { alarmSink });
      checks.push(fdCheck);
      gates.failureAlarm = fdCheck.exitCode === 0 ? 'pass' : 'fail';
      if (gates.failureAlarm === 'fail') errors.push('failureAlarm fire-drill command failed.');
    } else {
      const tail = boundTail(alarmSink);
      checks.push({
        gate: 'failureAlarm',
        status: 'pass',
        command: 'alarm-sink-configured',
        exitCode: 0,
        sha,
        alarmSink,
        recordedAt: new Date().toISOString(),
        outputTailHash: sha256Text(tail),
        outputTail: tail,
      });
      gates.failureAlarm = 'pass';
    }
  } else if (fireDrillCmd) {
    if (!alarmSink) {
      gates.failureAlarm = 'fail';
      errors.push('fire-drill-cmd requires a non-empty --alarm or configured gates.alarmSink.');
    } else {
      const fdCheck = runShellCheck(root, 'failureAlarm', fireDrillCmd, sha, { alarmSink });
      checks.push(fdCheck);
      gates.failureAlarm = fdCheck.exitCode === 0 ? 'pass' : 'fail';
      if (gates.failureAlarm === 'fail') errors.push('failureAlarm fire-drill command failed.');
    }
  } else if (opts.na.failureAlarm) {
    gates.failureAlarm = 'n/a';
    naReasons.failureAlarm = opts.na.failureAlarm;
  } else if (alarmSink) {
    const tail = boundTail(alarmSink);
    checks.push({
      gate: 'failureAlarm',
      status: 'pass',
      command: 'alarm-sink-configured',
      exitCode: 0,
      sha,
      alarmSink,
      recordedAt: new Date().toISOString(),
      outputTailHash: sha256Text(tail),
      outputTail: tail,
    });
    gates.failureAlarm = 'pass';
  } else {
    gates.failureAlarm = 'unconfigured';
  }

  // Gate 6: wire trace, foundation verdict and independent reference.
  const rootCauseBase = opts.base || opts.beforeSha || cfg.baseRef || existingValid?.rootCauseBase || '';
  const rootCauseRecord = {
    kind: opts.kind, sha, rootCause: rootCauseEvidence,
    rootCauseBase, naReasons: { rootCause: opts.na.rootCause },
    gates: { rootCause: opts.na.rootCause ? 'n/a' : (rootCauseEvidence ? 'pass' : '') },
  };
  const rootCauseResult = validateRootCause(root, rootCauseRecord, { codeRoot, current: true });
  if (opts.na.rootCause) {
    gates.rootCause = rootCauseResult.ok ? 'n/a' : 'fail';
    naReasons.rootCause = opts.na.rootCause;
  } else if (rootCauseEvidence || rootCauseResult.required) {
    gates.rootCause = rootCauseResult.ok ? 'pass' : 'fail';
    const tail = boundTail(rootCauseResult.problems.join('\n') || 'Trace citations, verdict, reference and author verified.');
    checks.push({
      gate: 'rootCause', status: gates.rootCause, exitCode: rootCauseResult.ok ? 0 : 1,
      command: 'verify-wire-trace', sha, recordedAt: new Date().toISOString(),
      outputTail: tail, outputTailHash: sha256Text(tail),
    });
  }
  errors.push(...rootCauseResult.problems);

  const naCount = GATE_NAMES.filter(g => g !== 'rootCause' && gates[g] === 'n/a').length;
  if (naCount / (GATE_NAMES.length - 1) > 0.6) {
    errors.push('More than 60% of gates (' + naCount + '/' + (GATE_NAMES.length - 1) + ') cannot be marked n/a.');
  }

  const evidence = {
    schema: 1,
    itemId,
    kind: opts.kind,
    sha,
    recordedAt: new Date().toISOString(),
    gates,
    naReasons,
    cleanCode: cleanCodeInfo,
    standard: cleanCodeInfo.standard,
    ...(rootCauseEvidence ? { rootCause: rootCauseEvidence } : {}),
    rootCauseBase: rootCauseResult.base,
    rootCauseRequired: rootCauseResult.required,
    ...(codeDirRaw ? { rootCauseCodeDir: codeDirRaw } : {}),
    ...(failedBefore ? { failedBefore } : {}),
    ...(passesAfter ? { passesAfter } : {}),
    ...(producer ? { producer } : {}),
    ...(consumers.length ? { consumers } : {}),
    ...(alarmSink ? { alarmSink } : {}),
    ...(releaseRef ? { releaseRef } : {}),
    ...(nonEmpty(opts.mentor) ? { mentorLine: opts.mentor.trim() } : {}),
    checks,
  };

  const evidencePath = writeEvidenceFile(root, itemId, evidence);
  const digest = buildCompactDigest(opts.kind, sha, gates, naReasons);
  const boardState = updateBoardDigest(root, itemId, digest, opts.mentor);
  if (boardState.renderError) {
    errors.push('Tracker render failed: ' + boardState.renderError.errors.map(e => e.message).join('; '));
  }

  const hasFail = Object.values(gates).some(v => v === 'fail');
  return {
    ok: errors.length === 0 && !hasFail,
    itemId,
    kind: opts.kind,
    sha,
    gates,
    naReasons,
    cleanCode: cleanCodeInfo,
    standard: cleanCodeInfo.standard,
    ...(failedBefore ? { failedBefore } : {}),
    ...(passesAfter ? { passesAfter } : {}),
    checks,
    evidencePath,
    ...boardState,
    errors,
    warnings,
  };
}

function formatSummary(res) {
  const parts = GATE_NAMES.map(g => g + '=' + (res.gates?.[g] || 'unknown'));
  const lines = [
    (res.ok ? 'OK' : 'FAIL') + ' ' + res.itemId + ' (' + res.kind + (res.sha ? ' @ ' + res.sha.slice(0, 12) : '') + '): ' + parts.join(', '),
  ];
  for (const w of res.warnings || []) lines.push('warn: ' + w);
  for (const e of res.errors || []) lines.push('error: ' + e);
  if (res.cleanCode) {
    lines.push('cleanCode ran: ' + (res.cleanCode.ran.length ? res.cleanCode.ran.join(', ') : 'none'));
    lines.push('cleanCode notWired: ' + (res.cleanCode.notWired.length ? res.cleanCode.notWired.join(', ') : 'none'));
    const b = Object.entries(res.cleanCode.builtin || {}).map(([name, v]) => name + '=' + v.status + (v.findings ? '(' + v.findings + ')' : '') + (v.reason ? ' (' + v.reason + ')' : ''));
    lines.push('cleanCode builtin: ' + (b.length ? b.join(', ') : 'none'));
    const s = (res.cleanCode.standard || []).map(e => e.field + '=' + e.status + '/' + e.source + (e.reason ? ' (' + e.reason + ')' : ''));
    lines.push('cleanCode standard: ' + (s.length ? s.join(', ') : 'none'));
  }
  return lines.join('\n');
}

export async function runVerifyGatesCli(args = [], deps = {}) {
  const write = deps.write || deps.stdout || console.log;
  const writeErr = deps.stderr || console.error;
  try {
    const opts = parseVerifyGatesArgs(args);
    if (opts.help) {
      write('Usage: bgz verify-gates --item <id> [--kind bugfix|contract|job|feature] [--cwd <dir>] [--code-dir <dir>] [--record-before] [--test-cmd <cmd>] [--test-id <id>] [--base <sha>] [--root-cause-file <json> | --trace <file:line,...> --design-verdict <keep|untangle|replace> --reference <ref> --trace-author <order-writer|reviewer|lead>] [--producer <path>] [--consumers <p1,p2>] [--alarm <sink>] [--fire-drill-cmd <cmd>] [--na <gate:reason>] [--mentor <line>] [--check] [--json]');
      write('--base <sha> marks the commit where the work started; line checks only cover lines added since it (default: merge-base with the main branch).');
      return 0;
    }
    if (!opts.cwd && deps.cwd) opts.cwd = deps.cwd;
    const result = await runVerifyGates(opts);
    if (opts.json) write(JSON.stringify(result, null, 2));
    else write(formatSummary(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    writeErr(error && error.message ? error.message : 'verify-gates failed.');
    return 1;
  }
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try { return pathToFileURL(path.resolve(entry)).href === import.meta.url; }
  catch { return false; }
}

if (isDirectRun()) {
  process.exitCode = await runVerifyGatesCli(process.argv.slice(2));
}
