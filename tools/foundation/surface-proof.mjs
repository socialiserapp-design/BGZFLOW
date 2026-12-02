import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const UI_EXT_RE = /\.(?:tsx|jsx|vue|svelte|css|scss)$/i;
const UI_DIR_RE = /(?:^|\/)(?:screens|components|pages|views|ui|renderer)\//i;
const TEST_FILE_RE = /(?:^|\/)(?:__tests__|tests?|fixtures|mocks)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_IMAGE_BYTES = 1024;
const MIN_VIEW_DIM = 200;

function safeItemSlug(itemId) {
  return String(itemId || 'surface').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 64) || 'surface';
}

export function hasUiSurfaceChanges(files = []) {
  for (const raw of Array.isArray(files) ? files : []) {
    const rel = String(raw || '').replace(/\\/g, '/');
    if (!rel || rel.startsWith('.bgzflow/') || TEST_FILE_RE.test(rel)) continue;
    if (!rel.includes('/') && /TRACKER.*\.html$/i.test(rel)) continue;
    if (UI_EXT_RE.test(rel) || UI_DIR_RE.test(rel)) return true;
  }
  return false;
}

function parseJpegSize(buf) {
  let i = 2;
  while (i + 8 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xc0 || marker === 0xc2) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const segLen = buf.readUInt16BE(i + 2);
    if (segLen < 2) break;
    i += 2 + segLen;
  }
  return { width: 0, height: 0 };
}

function parseImageMeta(buf) {
  if (buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG)) {
    return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    const dim = parseJpegSize(buf);
    return { format: 'jpeg', width: dim.width, height: dim.height };
  }
  if (buf.length >= 16 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { format: 'webp', width: 0, height: 0 };
  }
  return null;
}

export function inspectImageFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, error: `Screenshot file not found: ${filePath}` };
  }
  const st = fs.statSync(filePath);
  if (!st.isFile() || st.size < MIN_IMAGE_BYTES) {
    return { ok: false, bytes: st.size, error: `Screenshot file too small (${st.size} bytes): ${filePath}` };
  }
  const buf = fs.readFileSync(filePath);
  const meta = parseImageMeta(buf);
  if (!meta) {
    return { ok: false, bytes: st.size, error: `File is not a valid PNG, JPEG, or WebP screenshot: ${filePath}` };
  }
  if (meta.format === 'png' && (meta.width < MIN_VIEW_DIM || meta.height < MIN_VIEW_DIM)) {
    return { ok: false, ...meta, bytes: st.size, error: `PNG screenshot too small (${meta.width}x${meta.height}): ${filePath}` };
  }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { ok: true, file: path.resolve(filePath), ...meta, bytes: st.size, sha256, mtimeMs: st.mtimeMs, error: '' };
}

function browserCandidates() {
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    return [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ];
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
}

export function findLocalBrowserBinary() {
  for (const candidate of browserCandidates()) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return '';
}

function launchBrowserForCdp(binPath, userDataDir, { headed = false, timeoutMs = 12000 } = {}) {
  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    ...(headed ? [] : ['--headless=new']),
    'about:blank',
  ];
  const child = spawn(binPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`Browser CDP did not start within ${timeoutMs}ms. Stderr: ${stderr.slice(0, 300)}`));
    }, timeoutMs);
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr);
      if (match) {
        clearTimeout(timer);
        resolve({ child, port: Number(match[1]) });
      }
    });
  });
}

async function openPageWebSocket(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`CDP target list failed with status ${res.status}`);
  const list = await res.json();
  const target = (Array.isArray(list) ? list : []).find(t => t?.type === 'page' && t.webSocketDebuggerUrl);
  if (target) return target.webSocketDebuggerUrl;
  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
  if (!created.ok) throw new Error(`CDP target creation failed with status ${created.status}`);
  const tab = await created.json();
  if (!tab?.webSocketDebuggerUrl) throw new Error('CDP page target has no webSocketDebuggerUrl.');
  return tab.webSocketDebuggerUrl;
}

function connectCdpSocket(wsUrl, timeoutMs = 8000) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  ws.addEventListener('message', ev => {
    const msg = JSON.parse(String(ev.data || '{}'));
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message || 'error'}`));
      else entry.resolve(msg.result || {});
      return;
    }
    if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params || {});
    }
  });

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP WebSocket handshake timed out after ${timeoutMs}ms`)), timeoutMs);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP WebSocket connection error')); }, { once: true });
  });

  const send = (method, params = {}, callTimeout = 15000) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP call ${method} timed out`)); }, callTimeout);
    pending.set(id, { resolve, reject, timer, method });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const on = (event, fn) => {
    if (!listeners.has(event)) listeners.set(event, []);
    listeners.get(event).push(fn);
  };

  return ready.then(() => ({ send, on, close: () => { try { ws.close(); } catch { /* ignore */ } } }));
}

function attachErrorCollectors(cdp) {
  const state = { consoleErrors: [], pageErrors: [], httpErrors: [], viewport: 'desktop' };
  cdp.on('Runtime.consoleAPICalled', p => {
    if (p.type !== 'error') return;
    const text = (p.args || []).map(a => a.value ?? a.description ?? a.type).join(' ');
    state.consoleErrors.push(`[${state.viewport}] ${text}`);
  });
  cdp.on('Runtime.exceptionThrown', p => {
    const desc = p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'Uncaught exception';
    state.pageErrors.push(`[${state.viewport}] ${desc}`);
  });
  cdp.on('Network.responseReceived', p => {
    const status = Number(p.response?.status) || 0;
    const isBad = status >= 500 || (p.type === 'Document' && status >= 400);
    if (isBad) state.httpErrors.push(`[${state.viewport}] HTTP ${status} ${p.response?.url || ''}`);
  });
  return state;
}

async function captureViewportShot(cdp, collector, url, vp, outPath) {
  collector.viewport = vp.name;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.scale,
    mobile: vp.mobile,
  });
  let settled = false;
  const loaded = new Promise(resolve => {
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve(); } }, 12000);
    cdp.on('Page.loadEventFired', () => {
      if (!settled) { settled = true; clearTimeout(timer); resolve(); }
    });
  });
  await cdp.send('Page.navigate', { url });
  await loaded;
  await new Promise(r => setTimeout(r, 450));
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
  return inspectImageFile(outPath);
}

function cleanupBrowserSession(child, userDataDir) {
  try { child?.kill('SIGKILL'); } catch { /* already exited */ }
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* temp cleanup best-effort */ }
}

function evidencePaths(projectRoot, itemId) {
  const slug = safeItemSlug(itemId);
  const evidenceDir = path.join(path.resolve(projectRoot), '.bgzflow', 'evidence');
  return {
    slug,
    receiptPath: path.join(evidenceDir, `surface-${slug}.json`),
    shotsDir: path.join(evidenceDir, 'screenshots'),
  };
}

export async function runRealBrowserCheck({ url, itemId = 'surface', projectRoot = process.cwd(), headed = false } = {}) {
  const binPath = findLocalBrowserBinary();
  if (!binPath) throw new Error('No local Chrome or Edge browser binary found for surface verification.');
  if (!url) throw new Error('A target --url is required for real browser surface verification.');

  const { slug, receiptPath, shotsDir } = evidencePaths(projectRoot, itemId);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgz-cdp-'));
  let child = null;
  let cdp = null;
  try {
    const launched = await launchBrowserForCdp(binPath, userDataDir, { headed });
    child = launched.child;
    const wsUrl = await openPageWebSocket(launched.port);
    cdp = await connectCdpSocket(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    const errors = attachErrorCollectors(cdp);
    const desktopMeta = await captureViewportShot(cdp, errors, url, { name: 'desktop', width: 1440, height: 900, scale: 1, mobile: false }, path.join(shotsDir, `${slug}-desktop.png`));
    const mobileMeta = await captureViewportShot(cdp, errors, url, { name: 'mobile', width: 390, height: 844, scale: 2, mobile: true }, path.join(shotsDir, `${slug}-mobile.png`));
    const ok = desktopMeta.ok && mobileMeta.ok && !errors.consoleErrors.length && !errors.pageErrors.length && !errors.httpErrors.length;
    const receipt = {
      schema: 1,
      itemId,
      surface: 'web',
      url,
      recordedAt: new Date().toISOString(),
      consoleErrors: errors.consoleErrors,
      pageErrors: errors.pageErrors,
      httpErrors: errors.httpErrors,
      screenshots: { desktop: desktopMeta, mobile: mobileMeta },
      visualAudit: null,
      ok,
    };
    fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
    fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    return receipt;
  } finally {
    cdp?.close();
    cleanupBrowserSession(child, userDataDir);
  }
}

export function recordExternalScreenshots({ itemId = 'surface', projectRoot = process.cwd(), surface = 'mobile', screenshotPaths = [] } = {}) {
  const { receiptPath } = evidencePaths(projectRoot, itemId);
  const shots = [];
  for (const p of screenshotPaths) {
    const meta = inspectImageFile(path.resolve(projectRoot, p));
    if (!meta.ok) throw new Error(meta.error);
    shots.push(meta);
  }
  if (!shots.length) throw new Error('Provide at least one real screenshot path via --record-screenshots.');
  const receipt = {
    schema: 1,
    itemId,
    surface,
    recordedAt: new Date().toISOString(),
    consoleErrors: [],
    pageErrors: [],
    httpErrors: [],
    screenshots: Object.fromEntries(shots.map((s, idx) => [`shot${idx + 1}`, s])),
    visualAudit: null,
    ok: true,
  };
  fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  return receipt;
}

export function recordVisualAudit({ itemId = 'surface', projectRoot = process.cwd(), reviewer = 'independent', verdict = 'pass', notes = '' } = {}) {
  const { receiptPath } = evidencePaths(projectRoot, itemId);
  if (!fs.existsSync(receiptPath)) throw new Error(`No surface receipt found at ${receiptPath}`);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  const hashes = {};
  for (const [k, s] of Object.entries(receipt.screenshots || {})) {
    const meta = inspectImageFile(s.file);
    if (!meta.ok || meta.sha256 !== s.sha256) throw new Error(`Screenshot ${k} missing or changed since capture.`);
    hashes[k] = meta.sha256;
  }
  receipt.visualAudit = { reviewer, verdict: String(verdict).toLowerCase(), notes, auditedAt: new Date().toISOString(), screenshotHashes: hashes };
  receipt.ok = receipt.ok && receipt.visualAudit.verdict === 'pass';
  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  return receipt;
}

function validateReceiptScreenshots(receipt) {
  const entries = Object.entries(receipt.screenshots || {});
  if (!entries.length) return 'no screenshots recorded';
  for (const [label, shot] of entries) {
    const meta = inspectImageFile(shot?.file);
    if (!meta.ok) return `screenshot "${label}" invalid (${meta.error})`;
    if (shot.sha256 && meta.sha256 !== shot.sha256) return `screenshot "${label}" hash mismatch on disk`;
  }
  return '';
}

export function verifySurfaceProofReceipt(projectRoot, itemId, { requireVisualAudit = false } = {}) {
  const { receiptPath } = evidencePaths(projectRoot, itemId);
  if (!fs.existsSync(receiptPath)) return { ok: false, reason: 'missing surface receipt' };
  let receipt;
  try { receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')); }
  catch { return { ok: false, reason: 'unreadable surface receipt' }; }
  if (!receipt.ok) return { ok: false, reason: 'surface check failed' };
  if (receipt.consoleErrors?.length || receipt.pageErrors?.length || receipt.httpErrors?.length) {
    return { ok: false, reason: 'console, page, or HTTP errors recorded' };
  }
  const shotErr = validateReceiptScreenshots(receipt);
  if (shotErr) return { ok: false, reason: shotErr };
  if (requireVisualAudit && receipt.visualAudit?.verdict !== 'pass') {
    return { ok: false, reason: 'visual audit verdict is not pass' };
  }
  return { ok: true, receipt, reason: '' };
}

const SURFACE_VALUE_OPTS = {
  '--item': 'item', '--url': 'url', '--cwd': 'cwd', '--surface': 'surface',
  '--record-screenshots': 'shots', '--visual-audit': 'audit', '--reviewer': 'reviewer', '--notes': 'notes',
};

function parseSurfaceArgs(args = []) {
  const opts = { item: 'surface', url: '', cwd: process.cwd(), surface: 'mobile', shots: '', audit: '', reviewer: 'independent', notes: '', verify: false, headed: false, json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (SURFACE_VALUE_OPTS[a] && args[i + 1]) opts[SURFACE_VALUE_OPTS[a]] = args[++i];
    else if (a === '--verify') opts.verify = true;
    else if (a === '--headed') opts.headed = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

export async function runSurfaceCheckCli(args = []) {
  const opts = parseSurfaceArgs(args);
  let res;
  if (opts.verify) {
    res = verifySurfaceProofReceipt(opts.cwd, opts.item, { requireVisualAudit: Boolean(opts.audit) });
  } else if (opts.audit) {
    res = recordVisualAudit({ itemId: opts.item, projectRoot: opts.cwd, reviewer: opts.reviewer, verdict: opts.audit, notes: opts.notes });
  } else if (opts.shots) {
    const list = opts.shots.split(',').map(s => s.trim()).filter(Boolean);
    res = recordExternalScreenshots({ itemId: opts.item, projectRoot: opts.cwd, surface: opts.surface, screenshotPaths: list });
  } else {
    res = await runRealBrowserCheck({ url: opts.url, itemId: opts.item, projectRoot: opts.cwd, headed: opts.headed });
  }
  console.log(opts.json ? JSON.stringify(res, null, 2) : `surface-check ok=${res.ok} item=${opts.item}`);
  return res.ok ? 0 : 1;
}
