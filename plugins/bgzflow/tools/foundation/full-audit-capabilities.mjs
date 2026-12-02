import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { toolchainStatus } from './toolchain.mjs';
import { findLocalBrowserBinary } from './surface-proof.mjs';

// Startup capability self-check: what this machine can actually do for an audit, stated honestly.
// Every probe has its own timeout and a failed probe is a recorded reason, never a crash.

export const PROBE_TIMEOUT_MS = 6000;

// group: provider = a model CLI that can take delegated work; local-model = unlimited local reading;
// live-host = needed to probe or reach the real target host.
export const PROBES = [
  { id: 'node', args: ['--version'], group: 'runtime' },
  { id: 'git', args: ['--version'], group: 'runtime' },
  { id: 'pnpm', args: ['--version'], group: 'runtime' },
  { id: 'claude', args: ['--version'], group: 'provider' },
  { id: 'codex', args: ['--version'], group: 'provider' },
  { id: 'gemini', args: ['--version'], group: 'provider' },
  { id: 'ollama', args: ['--version'], group: 'local-model' },
  { id: 'gh', args: ['--version'], group: 'evidence' },
  { id: 'ssh', args: ['-V'], group: 'live-host' },
  { id: 'railway', args: ['--version'], group: 'live-host' },
  { id: 'wrangler', args: ['--version'], group: 'live-host' },
  { id: 'ffmpeg', args: ['-version'], group: 'media' },
];

/** Find a command on PATH without starting a process. */
export function locateBinary(name, env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['', ...String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  for (const dir of dirs) {
    const hit = exts.map(ext => path.join(dir, name + ext.toLowerCase())).find(isExistingFile);
    if (hit) return hit;
  }
  return '';
}

const ABSENT_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']);

function isExistingFile(candidate) {
  try { return fs.statSync(candidate).isFile(); }
  catch (error) {
    if (ABSENT_CODES.has(error.code)) return false;
    throw new Error('Could not inspect PATH entry ' + candidate + ': ' + error.message);
  }
}

/** Ask one binary for its version with a hard timeout. Resolves, never rejects. */
export function probeVersion(binary, args, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    const needsShell = /\.(cmd|bat)$/i.test(binary);
    if (/\.ps1$/i.test(binary)) { resolve({ version: '', reason: 'PowerShell shim; version not probed' }); return; }
    let output = '';
    let settled = false;
    const finish = result => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
    let child;
    try {
      child = needsShell
        ? spawn('"' + binary + '" ' + args.join(' '), { shell: true, windowsHide: true })
        : spawn(binary, args, { windowsHide: true });
    } catch (error) {
      resolve({ version: '', reason: 'could not start: ' + error.message });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish({ version: '', reason: 'version probe timed out after ' + timeoutMs + 'ms' });
    }, timeoutMs);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', error => finish({ version: '', reason: 'could not start: ' + error.message }));
    child.on('close', code => {
      const line = output.split(/\r?\n/).map(text => text.trim()).find(Boolean) || '';
      finish(line ? { version: line.slice(0, 80), reason: '' } : { version: '', reason: 'no version output (exit ' + code + ')' });
    });
  });
}

async function probeTool(probe, { locate, version, versions }) {
  const found = locate(probe.id);
  if (!found) return { id: probe.id, group: probe.group, available: false, path: '', version: '', reason: 'not found on PATH' };
  if (!versions) return { id: probe.id, group: probe.group, available: true, path: found, version: '', reason: 'version not probed' };
  const result = await version(found, probe.args);
  return { id: probe.id, group: probe.group, available: true, path: found, version: result.version, reason: result.reason };
}

function jevStatus(env, home) {
  if (env.TYPESAFE_API_KEY) return { available: true, reason: 'key present in environment (value not read into the audit)' };
  const keyFile = env.FAST_JEV_KEY_FILE || path.join(home, '.typesafe_key');
  if (fs.existsSync(keyFile)) return { available: true, reason: 'key file present (value not read into the audit)' };
  return { available: false, reason: 'no TypeSafe key in the environment and no key file' };
}

function toolchainSummary(status) {
  const wanted = ['knip', 'dependency-cruiser', 'jscpd', 'biome'];
  const tools = {};
  for (const name of wanted) {
    const info = status.tools?.[name];
    tools[name] = { available: Boolean(info?.ok), version: info?.found || '' };
  }
  return { installed: wanted.every(name => tools[name].available), tools };
}

const names = list => list.map(item => item.id).join(', ');

function hostAssessment(tools, hostMode) {
  const hostTools = tools.filter(tool => tool.group === 'live-host' && tool.available);
  if (!hostTools.length) {
    return { blocked: [{ what: 'live-host probe', why: 'no host access tool found', needs: 'one of: ssh access to the host, the Railway CLI, or the Cloudflare wrangler CLI, signed in to the target' }] };
  }
  const label = hostMode === 'real-run' ? 'real end-to-end run' : 'read-only live-host probe';
  return { local: [label + ' via ' + names(hostTools) + ' (present; sign-in to the target is not verified until first use)'] };
}

function providerAssessment(tools) {
  const providers = tools.filter(tool => tool.group === 'provider' && tool.available);
  const local = tools.filter(tool => tool.group === 'local-model' && tool.available);
  const out = { local: [], route: [], blocked: [] };
  if (local.length) out.route.push('bulk chunk reading -> local model runtime (' + names(local) + ')');
  if (providers.length >= 2) out.route.push('adversarial verification -> a different model family than the synthesiser (' + names(providers) + ' are present)');
  else if (providers.length === 1) out.route.push('adversarial verification -> only ' + names(providers) + ' is present; independence is reduced until a second authorised provider is added');
  else out.blocked.push({ what: 'delegated reading and independent verification', why: 'no model CLI found on PATH', needs: 'an authorised provider CLI (for example claude or codex), or name the workers with --workers' });
  return out;
}

/** Turn raw detections into the three honest lists: runs here, should route elsewhere, blocked. */
export function assessActivities(caps, { hostMode = 'probe' } = {}) {
  const tools = Object.values(caps.tools);
  const has = id => Boolean(caps.tools[id]?.available);
  const local = [];
  const route = [];
  const blocked = [];
  if (has('node')) local.push('deterministic scan, coverage ledger, report validation (node)');
  if (has('git')) local.push('tracked-file discovery and HEAD fingerprint (git)');
  else blocked.push({ what: 'git-based file discovery', why: 'git not found on PATH', needs: 'git installed; the engine falls back to a folder walk without it' });
  if (caps.toolchain.installed) local.push('dead-code, boundary, duplication and lint checks (knip, dependency-cruiser, jscpd, biome)');
  else blocked.push({ what: 'toolchain checks (knip, dependency-cruiser, jscpd, biome)', why: 'BGZFLOW toolchain is not fully installed', needs: 'run: bgz toolchain install' });
  if (caps.browser.available) local.push('real browser surface check (local browser binary)');
  else blocked.push({ what: 'real browser surface check', why: 'no Chrome or Edge binary found', needs: 'a local Chrome/Edge install, or route the check to a worker that has one' });
  if (has('gh')) local.push('pull request and CI history (gh)');
  if (caps.jev.available) local.push('optional Jev clustering of learning logs');
  for (const part of [hostAssessment(tools, hostMode), providerAssessment(tools)]) {
    local.push(...(part.local || []));
    route.push(...(part.route || []));
    blocked.push(...(part.blocked || []));
  }
  return { local, route, blocked };
}

/**
 * Detect what is available. `locate` and `version` can be replaced in tests; `versions: false` skips process starts.
 */
export async function detectCapabilities({ env = process.env, home = os.homedir(), locate, version, versions = true, hostMode = 'probe' } = {}) {
  const find = locate || (name => locateBinary(name, env));
  const ask = version || probeVersion;
  const results = await Promise.all(PROBES.map(probe => probeTool(probe, { locate: find, version: ask, versions })));
  const tools = {};
  for (const result of results) tools[result.id] = result;
  let toolchain;
  try { toolchain = toolchainSummary(toolchainStatus()); }
  catch (error) { toolchain = { installed: false, tools: {}, reason: 'toolchain status could not be read: ' + error.message }; }
  const browserPath = findLocalBrowserBinary();
  const caps = {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    tools,
    toolchain,
    browser: { available: Boolean(browserPath), path: browserPath },
    jev: jevStatus(env, home),
  };
  return { ...caps, ...assessActivities(caps, { hostMode }) };
}

/** Versions that go into the run fingerprint: a different tool set is a different run. */
export function toolVersions(caps) {
  const out = {};
  for (const tool of Object.values(caps.tools)) out[tool.id] = tool.available ? (tool.version || 'present') : 'missing';
  for (const [name, info] of Object.entries(caps.toolchain.tools || {})) out['toolchain:' + name] = info.available ? info.version : 'missing';
  out.browser = caps.browser.available ? 'present' : 'missing';
  out.jev = caps.jev.available ? 'present' : 'missing';
  return out;
}

function parseWorkerFlag(raw) {
  const out = { bulk: [], frontier: [] };
  for (const part of String(raw || '').split(';')) {
    const [key, list] = part.split('=');
    const role = String(key || '').trim().toLowerCase();
    if (!list || !(role in out)) continue;
    out[role] = list.split(',').map(name => name.trim()).filter(Boolean);
  }
  return out;
}

/**
 * Split the workload: cheap, unlimited or local high-context workers read chunks in bulk; frontier models
 * do the cross-boundary tracing, synthesis and adversarial verification. Names come from the user or from
 * what was detected, never from a built-in favourite.
 */
export function planWorkers({ caps, workers = '', chunkCount = 0 } = {}) {
  const named = parseWorkerFlag(workers);
  const detected = Object.values(caps.tools).filter(tool => tool.available);
  const frontier = named.frontier.length ? named.frontier : detected.filter(tool => tool.group === 'provider').map(tool => tool.id);
  const bulk = named.bulk.length ? named.bulk : detected.filter(tool => tool.group === 'local-model').map(tool => tool.id);
  const readers = bulk.length ? bulk : frontier;
  const notes = [];
  if (!bulk.length) notes.push('No cheap, unlimited or local worker was named or detected: frontier models would read every chunk. Name bulk workers with --workers "bulk=<name>,<name>;frontier=<name>".');
  if (!frontier.length) notes.push('No frontier worker was named or detected for tracing, synthesis and verification.');
  if (frontier.length === 1) notes.push('One frontier worker only: the adversarial check shares a model family with the synthesis.');
  const share = {};
  readers.forEach((reader, index) => {
    share[reader] = Math.floor(chunkCount / readers.length) + (index < chunkCount % readers.length ? 1 : 0);
  });
  return {
    source: named.bulk.length || named.frontier.length ? 'named by user' : 'detected on this machine',
    roles: {
      bulkReaders: bulk,
      tracer: frontier[0] || '',
      synthesiser: frontier[0] || '',
      adversarialVerifier: frontier[1] || frontier[0] || '',
    },
    readers,
    chunkShare: share,
    notes,
  };
}

/** Which reader takes which chunk: a plain round-robin over the readers. */
export function assignChunks(chunkIds, readers) {
  if (!readers.length) return {};
  const out = {};
  chunkIds.forEach((id, index) => { out[id] = readers[index % readers.length]; });
  return out;
}
