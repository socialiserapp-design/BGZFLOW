import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_TRACKER_PORT = 4789;
const MAX_HUB_BYTES = 512 * 1024;

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function bgzHomeDir() {
  return path.join(os.homedir(), '.bgzflow');
}

function serverStatePath() {
  return path.join(bgzHomeDir(), 'tracker-server.json');
}

export function resolveTrackerPort() {
  const envPort = Number(process.env.BGZFLOW_TRACKER_PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) return envPort;
  const cfg = readJsonSafe(path.join(bgzHomeDir(), 'config.json'));
  const cfgPort = Number(cfg?.trackerPort);
  return Number.isInteger(cfgPort) && cfgPort > 0 && cfgPort < 65536 ? cfgPort : DEFAULT_TRACKER_PORT;
}

export function resolveMirrorDir() {
  const cfg = readJsonSafe(path.join(bgzHomeDir(), 'config.json'));
  if (typeof cfg?.trackerMirrorDir === 'string' && cfg.trackerMirrorDir.trim()) {
    const custom = path.resolve(cfg.trackerMirrorDir.trim());
    if (fs.existsSync(custom) && fs.statSync(custom).isDirectory()) return custom;
  }
  const icloud = path.join(os.homedir(), 'iCloudDrive', 'Trackers');
  return fs.existsSync(icloud) && fs.statSync(icloud).isDirectory() ? icloud : '';
}

export function deriveMirrorPrefix(projectRoot) {
  const board = projectRoot ? readJsonSafe(path.join(projectRoot, '.bgzflow', 'board.json')) : null;
  const rawName = typeof board?.project === 'string' && board.project.trim()
    ? board.project.trim()
    : path.basename(projectRoot || 'Project');
  const firstWord = rawName.split(/[^A-Za-z0-9]+/).find(Boolean) || 'Project';
  return firstWord.charAt(0).toUpperCase() + firstWord.slice(1);
}

function pickLanIpv4() {
  const virtualRe = /vethernet|wsl|hyper-v|docker|loopback/i;
  const ips = Object.entries(os.networkInterfaces())
    .filter(([name]) => !virtualRe.test(name))
    .flatMap(([, addrs]) => addrs || [])
    .filter(info => info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.'))
    .map(info => info.address);
  return ips.find(ip => ip.startsWith('192.168.') || ip.startsWith('10.')) || ips[0] || '127.0.0.1';
}

export function resolveTrackerHost() {
  const envHost = String(process.env.BGZFLOW_TRACKER_HOST || '').trim();
  if (envHost) return envHost;
  const cfg = readJsonSafe(path.join(bgzHomeDir(), 'config.json'));
  const cfgHost = typeof cfg?.trackerHost === 'string' ? cfg.trackerHost.trim() : '';
  return cfgHost || pickLanIpv4();
}

export function buildTrackerHttpUrl(filePath = '', { port = resolveTrackerPort(), host = resolveTrackerHost() } = {}) {
  const base = `http://${host}:${port}`;
  if (!filePath || typeof filePath !== 'string') return `${base}/`;
  return `${base}/view?path=${encodeURIComponent(path.resolve(filePath))}`;
}

function stampOpenAllHub(mirrorDir) {
  const hubPath = path.join(mirrorDir, '0-Open-All-Trackers.html');
  if (!fs.existsSync(hubPath) || fs.statSync(hubPath).size > MAX_HUB_BYTES) return;
  const now = new Date();
  const iso = now.toISOString();
  const human = iso.replace('T', ' ').slice(0, 19) + ' UTC';
  let html = fs.readFileSync(hubPath, 'utf8');
  html = html.replace(
    /<strong\s+id="syncStamp"\s+data-synced-at="[^"]*">[^<]*<\/strong>/i,
    `<strong id="syncStamp" data-synced-at="${iso}">${human}</strong>`,
  );
  fs.writeFileSync(hubPath, html, 'utf8');
}

function copyTargetFile(src, dst, force) {
  if (!fs.existsSync(src)) return false;
  if (!force && fs.existsSync(dst) && fs.statSync(src).mtimeMs <= fs.statSync(dst).mtimeMs) return false;
  fs.copyFileSync(src, dst);
  return true;
}

export function mirrorTrackerToUserFolder(tracker, { force = false } = {}) {
  const mirrorDir = resolveMirrorDir();
  if (!mirrorDir || !tracker?.filePath || !fs.existsSync(tracker.filePath)) {
    return { mirrored: false, mirrorDir: '', files: [] };
  }
  const prefix = deriveMirrorPrefix(tracker.root);
  const targets = [path.join(mirrorDir, `${prefix}-Tracker.html`)];
  const commandVariant = path.join(mirrorDir, `${prefix}-Command.html`);
  if (fs.existsSync(commandVariant)) targets.push(commandVariant);

  const updated = [];
  for (const dst of targets) {
    try {
      if (copyTargetFile(tracker.filePath, dst, force)) updated.push(dst);
    } catch { /* ignore transient cloud lock */ }
  }
  if (updated.length) {
    try { stampOpenAllHub(mirrorDir); } catch { /* hub stamp optional */ }
  }
  return { mirrored: updated.length > 0, mirrorDir, files: updated };
}

function isSameDir(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

export function isAllowedTrackerPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false;
  const abs = path.resolve(rawPath.trim());
  if (!/\.html?$/i.test(abs) || !fs.existsSync(abs)) return false;
  let realFile = '';
  try {
    if (!fs.statSync(abs).isFile()) return false;
    realFile = fs.realpathSync.native(abs);
  } catch {
    return false;
  }
  const mirrorDir = resolveMirrorDir();
  const parent = path.dirname(realFile);
  if (mirrorDir && isSameDir(parent, mirrorDir)) return true;
  if (fs.existsSync(path.join(parent, '.bgzflow', 'board.json'))) return true;
  return fs.existsSync(path.join(parent, '..', '.bgzflow', 'board.json'));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function ensureTrackerServerRunning({ port = resolveTrackerPort(), bgzCliPath = path.join(HERE, 'bgz.mjs') } = {}) {
  const urlBase = `http://127.0.0.1:${port}`;
  const state = readJsonSafe(serverStatePath());
  if (state && state.port === port && isPidAlive(state.pid)) {
    return { ok: true, running: true, started: false, pid: state.pid, port, urlBase };
  }
  try {
    const child = spawn(process.execPath, [bgzCliPath, 'tracker-server', '--serve', '--port', String(port)], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return { ok: true, running: true, started: true, pid: child.pid || 0, port, urlBase };
  } catch (error) {
    return { ok: false, running: false, started: false, pid: 0, port, urlBase, error: error?.message || 'spawn failed' };
  }
}

function renderFallbackHubHtml(mirrorDir) {
  const files = mirrorDir && fs.existsSync(mirrorDir)
    ? fs.readdirSync(mirrorDir).filter(f => /\.html?$/i.test(f) && f !== '0-Open-All-Trackers.html')
    : [];
  const items = files.map(f => `<li><a href="/${encodeURIComponent(f)}">${f}</a></li>`).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Live Trackers</title></head><body><h1>Project Trackers</h1><ul>${items || '<li>No mirrored trackers found yet.</li>'}</ul></body></html>`;
}

function sendText(res, status, contentType, body) {
  res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  res.end(body);
}

function handleHubRequest(res) {
  const mirrorDir = resolveMirrorDir();
  const hubPath = mirrorDir ? path.join(mirrorDir, '0-Open-All-Trackers.html') : '';
  if (hubPath && fs.existsSync(hubPath)) {
    sendText(res, 200, 'text/html; charset=utf-8', fs.readFileSync(hubPath, 'utf8'));
    return;
  }
  sendText(res, 200, 'text/html; charset=utf-8', renderFallbackHubHtml(mirrorDir));
}

function handleViewQuery(res, reqUrl) {
  const target = reqUrl.searchParams.get('path') || '';
  if (!isAllowedTrackerPath(target)) {
    sendText(res, 403, 'text/plain; charset=utf-8', 'Forbidden: path is not a registered project tracker.');
    return;
  }
  sendText(res, 200, 'text/html; charset=utf-8', fs.readFileSync(path.resolve(target), 'utf8'));
}

function handleMirrorFileRequest(res, pathname) {
  const mirrorDir = resolveMirrorDir();
  const relName = decodeURIComponent(pathname.slice(1));
  if (!mirrorDir || relName.includes('/') || relName.includes('\\')) {
    sendText(res, 404, 'text/plain; charset=utf-8', 'Not found.');
    return;
  }
  const candidate = path.join(mirrorDir, relName);
  if (!isAllowedTrackerPath(candidate)) {
    sendText(res, 404, 'text/plain; charset=utf-8', 'Tracker file not found.');
    return;
  }
  sendText(res, 200, 'text/html; charset=utf-8', fs.readFileSync(candidate, 'utf8'));
}

function isPrivateClientIp(rawAddr = '') {
  const ip = String(rawAddr || '').replace(/^::ffff:/, '');
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  return /^172\.(?:1[6-9]|2\d|3[01])\./.test(ip);
}

const CORE_SYNC_RE = /^(?:0-Open-All-Trackers|.*-Command|.*-Tracker)\.html$/i;

function listSyncableTrackerFiles(mirrorDir) {
  if (!mirrorDir || !fs.existsSync(mirrorDir)) return [];
  return fs.readdirSync(mirrorDir).filter(name => {
    if (!CORE_SYNC_RE.test(name)) return false;
    try { return fs.statSync(path.join(mirrorDir, name)).isFile(); } catch { return false; }
  });
}

function mirrorFingerprint(mirrorDir, files) {
  return files.map(name => {
    try { return `${name}:${Math.floor(fs.statSync(path.join(mirrorDir, name)).mtimeMs)}`; } catch { return `${name}:0`; }
  }).sort().join('|');
}

function pushFilesToMacbook(mirrorDir, files, onDone) {
  if (process.platform !== 'win32' || !files.length) { onDone(false); return; }
  const tarProc = spawn('tar', ['-C', mirrorDir, '-cf', '-', ...files], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const sshProc = spawn('ssh', [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=4', 'macbook',
    'mkdir -p ~/Library/Mobile\\ Documents/com~apple~CloudDocs/Trackers && tar -xf - -C ~/Library/Mobile\\ Documents/com~apple~CloudDocs/Trackers',
  ], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  let settled = false;
  const finish = ok => { if (!settled) { settled = true; onDone(ok); } };
  tarProc.stdout.pipe(sshProc.stdin);
  tarProc.on('error', () => finish(false));
  sshProc.on('error', () => finish(false));
  sshProc.on('close', code => finish(code === 0));
}

function createMacbookAutoSync(mirrorDir) {
  const state = { lastFingerprint: '', lastSyncedAt: '', inFlight: false, timer: null };
  const runSync = (force = false) => {
    if (state.inFlight || !mirrorDir) return;
    const files = listSyncableTrackerFiles(mirrorDir);
    const fp = mirrorFingerprint(mirrorDir, files);
    if (!force && (!files.length || fp === state.lastFingerprint)) return;
    state.inFlight = true;
    pushFilesToMacbook(mirrorDir, files, ok => {
      state.inFlight = false;
      if (ok) {
        state.lastFingerprint = fp;
        state.lastSyncedAt = new Date().toISOString();
      }
    });
  };
  const schedule = () => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => { state.timer = null; runSync(false); }, 2500);
  };
  if (mirrorDir && fs.existsSync(mirrorDir)) {
    try {
      const watcher = fs.watch(mirrorDir, (_ev, name) => {
        if (!name || CORE_SYNC_RE.test(String(name))) schedule();
      });
      watcher.on('error', () => { /* periodic fallback remains active */ });
    } catch { /* periodic fallback remains active */ }
    setInterval(() => runSync(false), 30000).unref();
    runSync(true);
  }
  return state;
}

export function startTrackerHttpServer({ port = resolveTrackerPort() } = {}) {
  const mirrorDir = resolveMirrorDir();
  const macSync = createMacbookAutoSync(mirrorDir);
  const server = http.createServer((req, res) => {
    if (!isPrivateClientIp(req.socket?.remoteAddress)) {
      sendText(res, 403, 'text/plain; charset=utf-8', 'Forbidden: local private network only.');
      return;
    }
    const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (reqUrl.pathname === '/health') {
      sendText(res, 200, 'application/json; charset=utf-8', JSON.stringify({
        ok: true,
        pid: process.pid,
        port,
        host: resolveTrackerHost(),
        macbookSyncedAt: macSync.lastSyncedAt || null,
      }));
      return;
    }
    if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') {
      handleHubRequest(res);
      return;
    }
    if (reqUrl.pathname === '/view') {
      handleViewQuery(res, reqUrl);
      return;
    }
    handleMirrorFileRequest(res, reqUrl.pathname);
  });

  return new Promise((resolve, reject) => {
    server.on('error', err => reject(err));
    server.listen(port, '0.0.0.0', () => {
      fs.mkdirSync(bgzHomeDir(), { recursive: true });
      fs.writeFileSync(serverStatePath(), JSON.stringify({ pid: process.pid, port, host: resolveTrackerHost(), startedAt: new Date().toISOString() }) + '\n', 'utf8');
      resolve(server);
    });
  });
}

async function waitForHealth(port, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
      if (res.ok) return true;
    } catch { /* retrying startup */ }
    await new Promise(r => setTimeout(r, 120));
  }
  return false;
}

const ACTION_FLAGS = {
  '--serve': 'serve',
  '--ensure': 'ensure',
  '--stop': 'stop',
  '--sync': 'sync',
  '--status': 'status',
};

function parseServerCliArgs(args = []) {
  const opts = { action: 'status', port: resolveTrackerPort(), cwd: process.cwd(), json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (ACTION_FLAGS[a]) opts.action = ACTION_FLAGS[a];
    else if (a === '--json') opts.json = true;
    else if (a === '--port' && args[i + 1]) opts.port = Number(args[++i]) || opts.port;
    else if (a === '--cwd' && args[i + 1]) opts.cwd = path.resolve(args[++i]);
  }
  return opts;
}

function resolveTrackerFileInDir(dir) {
  const board = readJsonSafe(path.join(dir, '.bgzflow', 'board.json'));
  const raw = board?.primaryTracker;
  const name = typeof raw === 'string' && raw.trim() ? path.basename(raw.trim()) : 'TRACKER.html';
  return { root: dir, filePath: path.join(dir, name), exists: fs.existsSync(path.join(dir, name)) };
}

function handleStopAction(opts) {
  const state = readJsonSafe(serverStatePath());
  if (state && isPidAlive(state.pid)) {
    try { process.kill(state.pid); } catch { /* ignore */ }
  }
  try { fs.unlinkSync(serverStatePath()); } catch { /* ignore */ }
  console.log(opts.json ? JSON.stringify({ ok: true, stopped: true }) : 'Tracker server stopped.');
  return 0;
}

function handleSyncAction(opts) {
  const res = mirrorTrackerToUserFolder(resolveTrackerFileInDir(opts.cwd), { force: true });
  console.log(opts.json ? JSON.stringify(res) : `Mirrored=${res.mirrored} files=${res.files.length}`);
  return 0;
}

async function handleEnsureAction(opts) {
  const alreadyHealthy = await waitForHealth(opts.port, 300);
  const started = alreadyHealthy
    ? { ok: true, running: true, started: false, urlBase: `http://127.0.0.1:${opts.port}`, port: opts.port }
    : ensureTrackerServerRunning({ port: opts.port });
  const healthy = alreadyHealthy || await waitForHealth(opts.port, 2500);
  const out = { ...started, healthy };
  console.log(opts.json ? JSON.stringify(out) : `Tracker server ${healthy ? 'healthy' : 'pending'} at ${started.urlBase}/`);
  return healthy ? 0 : 1;
}

function handleStatusAction(opts) {
  const state = readJsonSafe(serverStatePath());
  const running = Boolean(state && isPidAlive(state.pid));
  const payload = { running, pid: state?.pid || 0, port: state?.port || opts.port, mirrorDir: resolveMirrorDir() };
  console.log(opts.json ? JSON.stringify(payload) : `Tracker server running=${running}`);
  return 0;
}

const CLI_ACTIONS = {
  serve: async opts => { await startTrackerHttpServer({ port: opts.port }); await new Promise(() => {}); return 0; },
  stop: handleStopAction,
  sync: handleSyncAction,
  ensure: handleEnsureAction,
  status: handleStatusAction,
};

export async function runTrackerServerCli(args = []) {
  const opts = parseServerCliArgs(args);
  const handler = CLI_ACTIONS[opts.action] || handleStatusAction;
  return handler(opts);
}
