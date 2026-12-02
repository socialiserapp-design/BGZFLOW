import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { discoverCatalog } from './catalog.mjs';
import { selectRoute } from './router.mjs';
import { ownedPath, writeOwnedFile } from '../../hooks/lib/owned-path.mjs';
import { selectAdrsForTask } from './adr.mjs';

/**
 * Safely load user and project runner overlay configurations.
 */
export function loadRunnerOverlayConfig(targetCwd) {
  const merged = {
    defaultRunner: undefined,
    defaultModel: undefined,
    defaultEffort: undefined,
    runners: {}
  };

  const readConfig = (filePath) => {
    try {
      if (fs.existsSync(filePath)) {
        const text = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(text);
      }
    } catch {}
    return null;
  };

  // User config: ~/.bgzflow/config.json
  const userConfig = readConfig(path.join(os.homedir(), '.bgzflow', 'config.json'));
  if (userConfig && typeof userConfig === 'object') {
    if (typeof userConfig.defaultRunner === 'string') merged.defaultRunner = userConfig.defaultRunner;
    if (typeof userConfig.defaultModel === 'string') merged.defaultModel = userConfig.defaultModel;
    if (typeof userConfig.defaultEffort === 'string') merged.defaultEffort = userConfig.defaultEffort;
    if (userConfig.runners && typeof userConfig.runners === 'object') {
      merged.runners = { ...userConfig.runners };
    }
  }

  // Project config: <targetCwd>/.bgzflow/config.json
  if (targetCwd) {
    const projConfig = readConfig(path.join(targetCwd, '.bgzflow', 'config.json'));
    if (projConfig && typeof projConfig === 'object') {
      if (typeof projConfig.defaultRunner === 'string') merged.defaultRunner = projConfig.defaultRunner;
      if (typeof projConfig.defaultModel === 'string') merged.defaultModel = projConfig.defaultModel;
      if (typeof projConfig.defaultEffort === 'string') merged.defaultEffort = projConfig.defaultEffort;
      if (projConfig.runners && typeof projConfig.runners === 'object') {
        merged.runners = { ...merged.runners, ...projConfig.runners };
      }
    }
  }

  return merged;
}

/**
 * Cross-platform executable resolver checking PATH and fallback paths.
 */
export function resolveExecutable(name, fallbackPaths = []) {
  if (!name || typeof name !== 'string') {
    return { exe: name || '', available: false };
  }

  if (path.isAbsolute(name) || name.includes(path.sep) || (process.platform === 'win32' && name.includes('/'))) {
    if (fs.existsSync(name)) {
      return { exe: path.resolve(name), available: true };
    }
  }

  const isWin = process.platform === 'win32';
  const pathExt = isWin
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').map(ext => ext.toLowerCase())
    : [''];

  const pathDirs = (process.env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean);

  for (const dir of pathDirs) {
    const candidate = path.join(dir, name);
    if (!isWin) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { exe: candidate, available: true };
        }
      } catch {}
    } else {
      const hasExt = pathExt.some(ext => ext && name.toLowerCase().endsWith(ext));
      if (hasExt) {
        if (fs.existsSync(candidate)) return { exe: candidate, available: true };
      } else {
        for (const ext of pathExt) {
          const withExt = candidate + ext;
          if (fs.existsSync(withExt)) return { exe: withExt, available: true };
        }
      }
    }
  }

  for (const fb of fallbackPaths) {
    if (fb && typeof fb === 'string' && fs.existsSync(fb)) {
      return { exe: fb, available: true };
    }
  }

  return { exe: name, available: false };
}

function isRunnableFile(filePath, isWin) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (!isWin) {
      try {
        fs.accessSync(filePath, fs.constants.X_OK);
      } catch {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function windowsPathExts(env = process.env) {
  const raw = env?.PATHEXT ?? env?.PathExt ?? '.EXE;.CMD;.BAT;.COM';
  const exts = String(raw)
    .split(';')
    .map(ext => ext.trim().toLowerCase())
    .filter(Boolean)
    .map(ext => (ext.startsWith('.') ? ext : `.${ext}`));
  return exts.length ? exts : ['.exe', '.cmd', '.bat', '.com'];
}

function resolveCandidateInDir(dir, binName, isWin, pathExts) {
  if (!dir) return null;
  const candidate = path.join(dir, binName);
  if (!isWin) {
    return isRunnableFile(candidate, false) ? path.resolve(candidate) : null;
  }
  const lower = binName.toLowerCase();
  if (pathExts.some(ext => lower.endsWith(ext))) {
    return isRunnableFile(candidate, true) ? path.resolve(candidate) : null;
  }
  for (const ext of pathExts) {
    const withExt = candidate + ext;
    if (isRunnableFile(withExt, true)) {
      return path.resolve(withExt);
    }
  }
  return null;
}

/**
 * Cross-platform CLI executable resolver supporting Windows .cmd/.exe/.bat shims,
 * injected PATH overrides, npm global prefix directories, and where.exe/which fallback.
 */
export function resolveAgentExecutable(binName, env = process.env) {
  if (!binName || typeof binName !== 'string' || !binName.trim()) {
    return null;
  }
  const trimmed = binName.trim();
  const activeEnv = env || process.env;
  const isWin = process.platform === 'win32';
  const pathExts = isWin ? windowsPathExts(activeEnv) : [];

  if (path.isAbsolute(trimmed) || trimmed.includes('/') || (isWin && trimmed.includes('\\'))) {
    if (!isWin) {
      return isRunnableFile(trimmed, false) ? path.resolve(trimmed) : null;
    }
    const lower = trimmed.toLowerCase();
    if (pathExts.some(ext => lower.endsWith(ext))) {
      return isRunnableFile(trimmed, true) ? path.resolve(trimmed) : null;
    }
    if (isRunnableFile(trimmed, true)) {
      return path.resolve(trimmed);
    }
    for (const ext of pathExts) {
      if (isRunnableFile(trimmed + ext, true)) {
        return path.resolve(trimmed + ext);
      }
    }
    return null;
  }

  const rawPath = activeEnv.PATH ?? activeEnv.Path ?? '';
  const pathDirs = String(rawPath)
    .split(path.delimiter)
    .map(d => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  const npmDirs = [];
  const npmPrefix = activeEnv.npm_config_prefix || activeEnv.NPM_CONFIG_PREFIX || activeEnv.PREFIX;
  if (npmPrefix) {
    npmDirs.push(npmPrefix);
    if (!isWin) npmDirs.push(path.join(npmPrefix, 'bin'));
  }
  if (isWin && activeEnv.APPDATA) {
    npmDirs.push(path.join(activeEnv.APPDATA, 'npm'));
  }
  if (isWin && activeEnv.LOCALAPPDATA) {
    npmDirs.push(path.join(activeEnv.LOCALAPPDATA, 'npm'));
  }
  if (activeEnv === process.env) {
    npmDirs.push(path.dirname(process.execPath));
  }

  const seen = new Set();
  const searchDirs = [];
  for (const dir of [...pathDirs, ...npmDirs]) {
    if (!dir) continue;
    const key = isWin ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    searchDirs.push(dir);
  }

  for (const dir of searchDirs) {
    const hit = resolveCandidateInDir(dir, trimmed, isWin, pathExts);
    if (hit) return hit;
  }

  if (activeEnv === process.env && pathDirs.length > 0) {
    try {
      const lookupCmd = isWin ? 'where.exe' : 'which';
      const res = spawnSync(lookupCmd, [trimmed], {
        env: activeEnv,
        encoding: 'utf8',
        windowsHide: true
      });
      if (res.status === 0 && res.stdout) {
        const lines = res.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        for (const line of lines) {
          if (isWin && !pathExts.some(ext => line.toLowerCase().endsWith(ext))) continue;
          if (isRunnableFile(line, isWin)) {
            return path.resolve(line);
          }
        }
      }
    } catch {}
  }

  return null;
}

/**
 * Tokenize a command line string respecting single and double quotes.
 */
export function tokenizeCommand(commandStr) {
  if (!commandStr || typeof commandStr !== 'string') return [];
  const tokens = [];
  const regex = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let match;
  while ((match = regex.exec(commandStr)) !== null) {
    const token = match[1] !== undefined ? match[1] : match[2] !== undefined ? match[2] : match[3];
    tokens.push(token);
  }
  return tokens;
}

/**
 * Substitute variables into runner arguments array with empty placeholder and flag pruning.
 * Variables supported: {briefFile}, {promptFile}, {prompt}, {workerDir}, {cwd}, {reportFile}, {model}, {effort}.
 * When model/effort is empty, prunes preceding flag (-m, --model, -e, --effort, etc.), inline flags (--model={model}), and {model}/{effort}.
 */
export function substituteRunnerArgs(argsArray = [], vars = {}) {
  const hasModel = Boolean(vars.model && String(vars.model).trim());
  const hasEffort = Boolean(vars.effort && String(vars.effort).trim());

  const modelFlags = new Set(['-m', '--model', '-model', '--m']);
  const effortFlags = new Set(['-e', '--effort', '-effort', '--variant', '--reasoning-effort']);

  const out = [];
  for (let i = 0; i < argsArray.length; i++) {
    const raw = argsArray[i];
    if (typeof raw !== 'string') continue;

    // Check preceding model flag
    if (!hasModel && modelFlags.has(raw)) {
      if (i + 1 < argsArray.length && (argsArray[i + 1] === '{model}' || argsArray[i + 1] === '')) {
        i++; // skip both flag and placeholder
        continue;
      }
    }

    // Check inline model flag e.g. --model={model}
    if (!hasModel && /^(--model|-m|--m)=\{model\}$/i.test(raw)) {
      continue;
    }

    // Check standalone {model} placeholder when empty
    if (!hasModel && (raw === '{model}' || raw === '')) {
      continue;
    }

    // Check preceding effort flag
    if (!hasEffort && effortFlags.has(raw)) {
      if (i + 1 < argsArray.length && (argsArray[i + 1] === '{effort}' || argsArray[i + 1] === '')) {
        i++; // skip both flag and placeholder
        continue;
      }
    }

    // Check preceding codex reasoning effort flag e.g. -c model_reasoning_effort={effort}
    if (!hasEffort && raw === '-c') {
      if (i + 1 < argsArray.length && (argsArray[i + 1].includes('{effort}') || argsArray[i + 1].startsWith('model_reasoning_effort='))) {
        i++; // skip both
        continue;
      }
    }

    // Check inline effort flag e.g. --effort={effort}, --variant={effort}, --reasoning-effort={effort}
    if (!hasEffort && /^(--effort|--variant|--reasoning-effort|-e)=\{effort\}$/i.test(raw)) {
      continue;
    }

    // Check standalone {effort} placeholder when empty
    if (!hasEffort && (raw === '{effort}' || raw === '')) {
      continue;
    }

    // Substitute variables
    let token = raw;
    const brief = vars.briefFile || '';
    const prompt = vars.prompt !== undefined ? vars.prompt : (vars.promptFile ? '' : brief);
    const promptFile = vars.promptFile || brief;
    const workerDir = vars.workerDir || '';
    const cwd = vars.cwd || '';
    const reportFile = vars.reportFile || '';
    const model = vars.model || '';
    const effort = vars.effort || '';

    token = token
      .replaceAll('{briefFile}', brief)
      .replaceAll('{promptFile}', promptFile)
      .replaceAll('{prompt}', prompt)
      .replaceAll('{workerDir}', workerDir)
      .replaceAll('{cwd}', cwd)
      .replaceAll('{reportFile}', reportFile)
      .replaceAll('{model}', model)
      .replaceAll('{effort}', effort);

    out.push(token);
  }

  return out;
}

/**
 * Local deterministic scorer for ranking skills.
 */
export function rankSkillsLocally(task = '', catalog = [], maxSkills = 3) {
  const taskText = String(task || '');
  const taskLower = taskText.toLowerCase();
  const taskWords = new Set(taskLower.match(/[a-z0-9]+/g) || []);

  const DOMAIN_RULES = [
    {
      pattern: /\b(mobile|expo|ios|android|simulator|react native|safe area|screen)\b/gi,
      skills: ['bg-expo-testing', 'design-native'],
      baseBoost: 20
    },
    {
      pattern: /\b(ui|ux|css|layout|design|colour|color|typography|animation|motion|component)\b/gi,
      skills: ['bg-personal-product-design', 'design-direction', 'control-ui'],
      baseBoost: 15
    },
    {
      pattern: /\b(bug|error|fix|crash|broken|slow|leak|hang|fail)\b/gi,
      skills: ['diagnosing-bugs', 'autopsy', 'tdd'],
      baseBoost: 12
    },
    {
      pattern: /\b(coupling|dependency|refactor|architecture|feature folder|modular|boundary|linter)\b/gi,
      skills: ['architect'],
      baseBoost: 15
    },
    {
      pattern: /\b(test|verify|e2e|prove|regression|check)\b/gi,
      skills: ['bg-outcome-evals', 'verify-this', 'principle-prove-it-works'],
      baseBoost: 18
    },
    {
      pattern: /\b(deploy|release|ship|rollback|live)\b/gi,
      skills: ['bg-check-it-before-release', 'bg-ship-and-recover'],
      baseBoost: 15
    },
    {
      pattern: /\b(review|audit|break|challenge|security)\b/gi,
      skills: ['interrogate'],
      baseBoost: 15
    }
  ];

  const isBuildFixRefactor = /\b(build|fix|refactor|repair|implement|create|add|patch|solve)\b/i.test(taskLower);
  const scored = [];

  for (const skill of catalog) {
    if (skill.name === 'bg-orchestrator' || skill.name === 'swarm_monitor') continue;
    let score = 0;
    const nameLower = skill.name.toLowerCase();

    if (skill.origin === 'bgzflow') {
      score += 10;
    }

    if (taskLower.includes(nameLower)) {
      score += 20;
    }

    const stems = nameLower.split('-').filter(s => s.length > 2 && s !== 'bg');
    for (const stem of stems) {
      if (taskWords.has(stem) || taskLower.includes(stem)) {
        score += 6;
      }
    }

    const nameWords = nameLower.split(/[-_\s]+/).filter(w => w.length > 1);
    for (const w of nameWords) {
      if (taskWords.has(w)) {
        score += 5;
      }
    }

    if (skill.description) {
      const descWords = new Set((skill.description.toLowerCase().match(/[a-z0-9]+/g) || []).filter(w => w.length > 3));
      for (const w of descWords) {
        if (taskWords.has(w)) {
          score += 1.5;
        }
      }
    }

    for (const rule of DOMAIN_RULES) {
      const matches = taskLower.match(rule.pattern);
      if (matches && rule.skills.includes(skill.name)) {
        score += rule.baseBoost + (matches.length - 1) * 5;
      }
    }

    if (isBuildFixRefactor && skill.name === 'principle-prove-it-works') {
      score += 10;
    }

    scored.push({ skill, score });
  }

  scored.sort((a, b) => b.score - a.score);

  let selected = scored.map(s => s.skill);

  if (isBuildFixRefactor) {
    const verificationSkills = ['principle-prove-it-works', 'tdd', 'bg-outcome-evals', 'verify-this'];
    const topSlice = selected.slice(0, maxSkills);
    const hasVerification = topSlice.some(s => verificationSkills.includes(s.name));

    if (!hasVerification) {
      const candIdx = selected.findIndex(s => s.name === 'principle-prove-it-works' || s.name === 'tdd');
      if (candIdx !== -1) {
        const cand = selected[candIdx];
        selected.splice(candIdx, 1);
        if (selected.length >= maxSkills) {
          selected.splice(maxSkills - 1, 0, cand);
        } else {
          selected.push(cand);
        }
      }
    }
  }

  return {
    mode: 'local-deterministic',
    skills: selected.slice(0, maxSkills)
  };
}

/**
 * Select worker skills supporting Jev routing and graceful fallback to local scoring.
 */
export async function selectWorkerSkills({ task = '', projectRoot, pluginRoot, maxSkills = 3, liveJev = false, decide, roots } = {}) {
  if (!pluginRoot) {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    pluginRoot = path.resolve(__dirname, '../..');
  }

  const rawCatalog = discoverCatalog({ roots, projectRoot, pluginRoot });
  const byName = new Map();
  for (const s of rawCatalog) {
    if (s.name === 'bg-orchestrator' || s.name === 'swarm_monitor') continue;
    if (!byName.has(s.name) || s.origin === 'bgzflow') {
      byName.set(s.name, s);
    }
  }
  const catalog = [...byName.values()];

  if (liveJev === true || typeof decide === 'function') {
    try {
      const budgetCalls = Math.max(32, Math.ceil(catalog.length / 20) + 8);
      const res = await selectRoute(
        { request: task, stage: 'worker', catalog, budget: { maxCalls: budgetCalls, timeoutMs: 8000 } },
        ...(decide ? [{ decide }] : [])
      );
      if (res && Array.isArray(res.selected) && res.selected.length > 0 && res.status !== 'fallback') {
        const filtered = res.selected.filter(s => s.name !== 'bg-orchestrator' && s.name !== 'swarm_monitor');
        if (filtered.length > 0) {
          return {
            mode: 'jev',
            skills: filtered.slice(0, maxSkills)
          };
        }
      }
    } catch {
      // Fallback seamlessly to local deterministic
    }
  }

  return rankSkillsLocally(task, catalog, maxSkills);
}

const VALID_DISPATCH_KINDS = new Set(['bugfix', 'contract', 'job', 'feature']);
let briefCounter = 0;

/**
 * Normalize and validate dispatch task kind.
 */
export function normalizeDispatchKind(kind) {
  if (kind == null || kind === '') return 'feature';
  const norm = String(kind).trim().toLowerCase();
  if (!VALID_DISPATCH_KINDS.has(norm)) {
    throw new Error(`Invalid dispatch kind "${kind}". Expected one of: bugfix, contract, job, feature.`);
  }
  return norm;
}

/**
 * Sanitize a worker or item identifier into a safe filename stem.
 */
export function sanitizeWorkerName(name, fallback = 'worker') {
  const cleaned = String(name || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

/**
 * Build the short 1-line CLI bootstrap pointer so multi-KB briefs never hit argv limits.
 */
export function buildBootstrapPointer(briefPath) {
  return `Read and execute the task brief at ${briefPath}. Follow all 5 quality gates before reporting done.`;
}

function quoteWinCmdArg(value) {
  return '"' + String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/"/g, '\\"') + '"';
}

function ensureOwnedBriefFile(targetCwd, workerName, content) {
  const safeName = sanitizeWorkerName(workerName, 'worker');
  const briefsDir = ownedPath(targetCwd, '.bgzflow/briefs', { directory: true, create: true });
  if (!briefsDir) {
    throw new Error(`Refusing unsafe brief directory inside ${targetCwd}: .bgzflow/briefs`);
  }
  const briefFile = ownedPath(targetCwd, `.bgzflow/briefs/${safeName}.md`);
  if (!briefFile) {
    throw new Error(`Refusing unsafe brief file path inside ${targetCwd}: .bgzflow/briefs/${safeName}.md`);
  }
  writeOwnedFile(briefFile, content);
  return { briefFile, safeName };
}

function isPathInsideDir(filePath, parentDir) {
  try {
    if (!filePath || !parentDir || !fs.existsSync(filePath) || !fs.existsSync(parentDir)) return false;
    const realFile = fs.realpathSync.native(filePath);
    const realDir = fs.realpathSync.native(parentDir);
    const rel = path.relative(realDir, realFile);
    return Boolean(rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function readErrorTail(errFile, maxBytes = 500) {
  try {
    if (!errFile || !fs.existsSync(errFile)) return '';
    const raw = fs.readFileSync(errFile, 'utf8').trim();
    if (!raw) return '';
    return raw.length > maxBytes ? raw.slice(-maxBytes) : raw;
  } catch {
    return '';
  }
}

const ENGINEERING_STANDARD_BRIEF = `## Engineering Standard
- Design health: name each argument a changed call passes by position, timing or value; any such link that crosses a module boundary fails.
- Design health: list the changed imports and calls; a deep import, a cycle or a second path to the same supplier fails.
- Design health: name the modules and jobs in the diff; more than one feature module or hidden shared state fails.
- No empty catch, no secrets, no file past the size limit, no dead or duplicated code, formatter and linter clean.
- Your handback must state the result of each design health test.
- These checks run automatically on added lines when the lead verifies the work.
`;
/**
 * Generate structured worker brief embedding Done Means, the 5 Mandatory Quality Gates,
 * exact verify-gates command, and strict return contract.
 */
export function buildWorkerBrief({
  task = '',
  targetCwd,
  cwd,
  bgzCli,
  itemId,
  kind = 'feature',
  doneMeans = '',
  workerName,
  skills = []
} = {}) {
  const resolvedCwd = targetCwd ? path.resolve(targetCwd) : (cwd ? path.resolve(cwd) : process.cwd());
  const normKind = normalizeDispatchKind(kind);
  const slug = String(task || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24).replace(/^-|-$/g, '') || 'task';
  const safeWorkerName = sanitizeWorkerName(workerName || itemId || slug, 'worker');
  const safeItemId = sanitizeWorkerName(itemId || workerName || slug, 'task-item');
  const resolvedBgzCli = bgzCli || path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'bgz.mjs');
  const doneText = typeof doneMeans === 'string' && doneMeans.trim()
    ? doneMeans.trim()
    : 'Deliver the requested outcome with real end-to-end verification passing all applicable gates.';

  const skillSections = (Array.isArray(skills) ? skills : []).map((s, idx) => {
    return `### ${idx + 1}. ${s.name}
${s.description || 'No description provided.'}
- Path: \`${s.path}\``;
  }).join('\n\n');

  const verifyCmd = `node "${resolvedBgzCli}" verify-gates --item ${safeItemId} --kind ${normKind} --cwd "${resolvedCwd}"`;
  let adrSection = '';
  try {
    const adrBlock = selectAdrsForTask(resolvedCwd, { task, doneMeans });
    if (adrBlock) adrSection = `## Architecture Decision Records (why things are built this way)\n${adrBlock}\n\n`;
  } catch { /* Design records are optional context and never block a brief. */ }
  let kindVerifyGuidance = `Run after finishing (and for bugfix tasks, run \`--record-before\` first before editing):\n\`${verifyCmd}\``;
  if (normKind === 'bugfix') {
    kindVerifyGuidance = `1. **BEFORE editing code**, run \`--record-before\` to prove the failing baseline with the exact test ID:\n   \`node "${resolvedBgzCli}" verify-gates --item ${safeItemId} --kind bugfix --cwd "${resolvedCwd}" --record-before --test-cmd "<failing-test-cmd>" --test-id "<test-id>"\`\n2. **AFTER fixing**, verify all gates pass at your fix commit:\n   \`${verifyCmd}\``;
  } else if (normKind === 'contract') {
    kindVerifyGuidance = `Verify producer and all consumer paths against the shared schema:\n\`${verifyCmd}\`\n(Pass \`--producer "<producer-path>" --consumers "<consumer1,consumer2>"\` when checking cross-surface schemas.)`;
  } else if (normKind === 'job') {
    kindVerifyGuidance = `Verify visible error sink and fire-drill failure check:\n\`${verifyCmd}\`\n(Pass \`--alarm "<error-sink>" --fire-drill-cmd "<fire-drill-cmd>"\` for background jobs or webhooks.)`;
  }

  return `# Worker Brief: ${task}

- Item ID: \`${safeItemId}\`
- Kind: \`${normKind}\`
- Worker: \`${safeWorkerName}\`

## Done Means
${doneText}

## Target Working Directory
\`${resolvedCwd}\`

## Selected Skills
The following skills were selected for this task:

${skillSections}

Workers MUST read each selected \`SKILL.md\` before proceeding.

${adrSection}## 5 Mandatory Quality Gates
1. **Clean Code Check** (\`cleanCode\`): Configured project linter and typecheck must pass.
2. **Shared Contract Match** (\`sharedContract\`): Verify producer and all consumer surfaces match.
3. **Permanent Bug Lock** (\`bugLock\`): For bugfixes, prove the regression test fails before the fix (\`--record-before\`), then passes at the fix commit with the same test ID.
4. **Live Proof & Branch Match** (\`liveAndParity\`): Commit must be reachable on the target release branch with real Built / Reached / Used evidence.
5. **Silent-Failure Alarm** (\`failureAlarm\`): For background jobs or webhooks, verify a visible error sink and passing fire-drill check.

${ENGINEERING_STANDARD_BRIEF}
## Gate Verification Command
${kindVerifyGuidance}

## Mandatory Vertical-Slice Verification Rules
1. Work in small, user-observable vertical slices: **build one outcome, test that exact outcome, fix it, then continue**.
2. **failing-before / passing-after**: capture baseline failure or missing behavior before editing, and verify real passing state after.
3. **cleanup-worktree**: clean up isolated worktrees when done; do not leave junk temp folders.
4. Do not touch live plugin directories or external systems without permission.

## Strict Return Contract
Report back with ALL of the following:
- **Summary of real outcome**: plain-English outcome summary (NO raw file paths, CLI flags, git SHAs, SQL, UUIDs, or code symbols in founder-facing summary).
- **Git commit SHA**: exact commit hash containing the verified change.
- **verify-gates output**: command result and recorded evidence receipt.
- **Mentor line (<=20 words)**: one plain-English sentence (\`What protected you here: ...\`) <=20 words explaining which gate protected the product.
`;
}

function buildRunnerCommandSpec({
  runnerName,
  runnerCmd,
  overlay = {},
  briefFile,
  workerDir,
  targetCwd,
  reportFile,
  model,
  effort,
  maxTurns = 80
}) {
  const bootstrapPrompt = buildBootstrapPointer(briefFile);
  const templateVars = {
    briefFile,
    promptFile: briefFile,
    prompt: bootstrapPrompt,
    workerDir,
    cwd: targetCwd,
    model: model || '',
    effort: effort || '',
    reportFile
  };

  if (runnerCmd) {
    const tokens = tokenizeCommand(runnerCmd);
    return {
      ok: true,
      runner: 'custom',
      exe: tokens[0] || '',
      args: substituteRunnerArgs(tokens.slice(1), templateVars)
    };
  }

  const customDef = overlay?.runners?.[runnerName];
  if (customDef && typeof customDef === 'object') {
    const vars = {
      ...templateVars,
      model: model || customDef.model || '',
      effort: effort || customDef.effort || ''
    };
    let exe = customDef.exe || runnerName;
    let rawArgs = customDef.args || [];
    if (customDef.template) {
      const tokens = tokenizeCommand(customDef.template);
      exe = tokens[0] || runnerName;
      rawArgs = tokens.slice(1);
    }
    return {
      ok: true,
      runner: runnerName,
      exe,
      args: substituteRunnerArgs(rawArgs, vars),
      ...(customDef.env && typeof customDef.env === 'object' ? { env: customDef.env } : {})
    };
  }

  const norm = String(runnerName || '').toLowerCase();
  if (norm === 'claude') {
    return {
      ok: true,
      runner: 'claude',
      exe: 'claude',
      args: [
        '-p', bootstrapPrompt,
        '--output-format', 'text',
        ...(model ? ['--model', model] : [])
      ]
    };
  }
  if (norm === 'codex') {
    return {
      ok: true,
      runner: 'codex',
      exe: 'codex',
      args: [
        'exec',
        '-C', targetCwd,
        ...(model ? ['-m', model] : []),
        ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
        ...(process.platform === 'win32' ? ['-c', 'windows.sandbox=unelevated'] : []),
        bootstrapPrompt
      ]
    };
  }
  if (norm === 'gemini') {
    return {
      ok: true,
      runner: 'gemini',
      exe: 'gemini',
      args: [
        '-p', bootstrapPrompt,
        ...(model ? ['-m', model] : [])
      ]
    };
  }
  if (norm === 'opencode') {
    return {
      ok: true,
      runner: 'opencode',
      exe: 'opencode',
      args: [
        'run',
        '--pure',
        '--dir', targetCwd,
        ...(model ? ['-m', model] : []),
        ...(effort ? ['--variant', effort] : []),
        '--format', 'json',
        bootstrapPrompt
      ],
      env: { OPENCODE_DISABLE_AUTOUPDATE: '1' }
    };
  }
  if (norm === 'grok') {
    return {
      ok: true,
      runner: 'grok',
      exe: 'grok',
      args: [
        '--prompt-file', briefFile,
        '--always-approve',
        '--max-turns', String(maxTurns || 80),
        '--cwd', targetCwd,
        '--output-format', 'plain',
        ...(model ? ['-m', model] : []),
        ...(effort ? ['--reasoning-effort', effort] : [])
      ]
    };
  }
  return { ok: false, reason: 'unsupported-runner', runner: runnerName };
}

/**
 * Build worker dispatch packet: default in-project .bgzflow/dispatches, .bgzflow/briefs/<worker>.md,
 * worker-env.json, report.md, launchCommands.
 */
export async function buildWorkerDispatchPacket({
  task = '',
  cwd,
  outDir,
  maxSkills = 3,
  liveJev = false,
  pluginRoot,
  projectRoot,
  decide,
  roots,
  useTempDir = false,
  model,
  effort,
  kind = 'feature',
  doneMeans = '',
  itemId,
  workerName
} = {}) {
  const targetCwd = cwd ? path.resolve(cwd) : process.cwd();
  const normKind = normalizeDispatchKind(kind);
  const slug = String(task || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24).replace(/^-|-$/g, '') || 'task';
  const safeWorkerName = workerName
    ? sanitizeWorkerName(workerName, 'worker')
    : sanitizeWorkerName(`${slug}-${Date.now()}-${++briefCounter}`, 'worker');
  const safeItemId = sanitizeWorkerName(itemId || workerName || slug, safeWorkerName);

  let workerDir = '';
  let readOnlyTarget = false;
  if (outDir) {
    workerDir = path.resolve(outDir);
    fs.mkdirSync(workerDir, { recursive: true });
  } else if (useTempDir === true) {
    workerDir = path.resolve(os.tmpdir(), `bgz-worker-${Date.now()}-${slug}`);
    fs.mkdirSync(workerDir, { recursive: true });
  } else {
    workerDir = path.resolve(targetCwd, '.bgzflow', 'dispatches', `bgz-worker-${Date.now()}-${slug}`);
    try {
      fs.mkdirSync(workerDir, { recursive: true });
    } catch (err) {
      if (['EACCES', 'EROFS', 'EPERM'].includes(err?.code)) {
        readOnlyTarget = true;
        workerDir = path.resolve(os.tmpdir(), `bgz-worker-${Date.now()}-${slug}`);
        fs.mkdirSync(workerDir, { recursive: true });
      } else {
        throw err;
      }
    }
  }

  const tmpDir = path.join(workerDir, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });

  const reportFile = path.join(workerDir, 'report.md');

  const resolvedPluginRoot = pluginRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const bgzCli = path.join(resolvedPluginRoot, 'tools', 'foundation', 'bgz.mjs');
  const selection = await selectWorkerSkills({ task, projectRoot, pluginRoot: resolvedPluginRoot, maxSkills, liveJev, decide, roots });

  const briefContent = buildWorkerBrief({
    task,
    targetCwd,
    bgzCli,
    itemId: safeItemId,
    kind: normKind,
    doneMeans,
    workerName: safeWorkerName,
    skills: selection.skills
  });

  let briefFile = '';
  if (!readOnlyTarget && fs.existsSync(targetCwd)) {
    try {
      ({ briefFile } = ensureOwnedBriefFile(targetCwd, safeWorkerName, briefContent));
    } catch (err) {
      if (['EACCES', 'EROFS', 'EPERM'].includes(err?.code)) {
        briefFile = path.join(workerDir, 'brief.md');
        fs.writeFileSync(briefFile, briefContent, 'utf8');
      } else {
        throw err;
      }
    }
  } else {
    briefFile = path.join(workerDir, 'brief.md');
    fs.writeFileSync(briefFile, briefContent, 'utf8');
  }

  const workerBriefCopy = path.join(workerDir, 'brief.md');
  if (path.resolve(workerBriefCopy) !== path.resolve(briefFile)) {
    try {
      fs.writeFileSync(workerBriefCopy, briefContent, 'utf8');
    } catch {}
  }

  const envFile = path.join(workerDir, 'worker-env.json');
  fs.writeFileSync(envFile, JSON.stringify({
    BGZFLOW_WORKER: '1',
    TMP: tmpDir,
    TEMP: tmpDir
  }, null, 2), 'utf8');

  // Load configuration overlay for model/effort defaults
  const overlay = loadRunnerOverlayConfig(targetCwd);
  const effectiveModel = model || process.env.BGZFLOW_WORKER_MODEL || overlay.defaultModel || undefined;
  const effectiveEffort = effort || process.env.BGZFLOW_WORKER_EFFORT || overlay.defaultEffort || undefined;

  const grokFallback = path.join(os.homedir(), '.grok', 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok');
  const resolvedGrok = resolveExecutable('grok', [grokFallback]);

  const commonSpecOpts = {
    overlay,
    briefFile,
    workerDir,
    targetCwd,
    reportFile,
    model: effectiveModel,
    effort: effectiveEffort
  };

  const launchCommands = {
    subagent: {
      action: 'spawn_subagent',
      role: `Worker: ${slug}`,
      promptFile: briefFile,
      prompt: buildBootstrapPointer(briefFile),
      cwd: targetCwd,
      env: { BGZFLOW_WORKER: '1' }
    }
  };

  for (const r of ['claude', 'codex', 'gemini', 'opencode', 'grok']) {
    const spec = buildRunnerCommandSpec({ runnerName: r, ...commonSpecOpts });
    const entry = {
      exe: r === 'grok' ? resolvedGrok.exe : spec.exe,
      args: spec.args,
      ...(spec.env ? { env: spec.env } : {})
    };
    launchCommands[r] = entry;
  }

  // Add custom runners defined in overlay
  if (overlay.runners && typeof overlay.runners === 'object') {
    for (const rName of Object.keys(overlay.runners)) {
      const spec = buildRunnerCommandSpec({ runnerName: rName, ...commonSpecOpts });
      if (spec.ok) {
        launchCommands[rName] = {
          exe: spec.exe,
          args: spec.args,
          ...(spec.env ? { env: spec.env } : {})
        };
      }
    }
  }

  return {
    ok: true,
    mode: selection.mode,
    selectedSkills: selection.skills.map(s => ({ name: s.name, path: s.path })),
    briefFile,
    workerBriefPath: briefFile,
    workerName: safeWorkerName,
    itemId: safeItemId,
    kind: normKind,
    doneMeans: typeof doneMeans === 'string' ? doneMeans : '',
    reportFile,
    workerDir,
    tempDir: tmpDir,
    targetCwd,
    launchCommands
  };
}

/**
 * Launch dispatched worker runner detached or dryRun with Windows .cmd shim handling
 * and bounded launch health verification.
 */
export async function launchDispatchedWorker({
  packet,
  cwd,
  runner,
  runnerCmd,
  model,
  effort,
  maxTurns = 80,
  dryRun = false,
  spawnImpl = spawn,
  env = process.env,
  healthCheckMs = 150
} = {}) {
  if (!packet || typeof packet !== 'object') {
    return { ok: false, launched: false, reason: 'missing-packet', pid: null, exitCode: null };
  }

  const activeEnv = env || process.env;
  const targetCwd = cwd ? path.resolve(cwd) : packet.targetCwd || process.cwd();
  const overlay = loadRunnerOverlayConfig(targetCwd);

  const effectiveModel = model || activeEnv.BGZFLOW_WORKER_MODEL || overlay.defaultModel || undefined;
  const effectiveEffort = effort || activeEnv.BGZFLOW_WORKER_EFFORT || overlay.defaultEffort || undefined;

  let effectiveRunner = runner;
  if (!effectiveRunner && !runnerCmd) {
    effectiveRunner = activeEnv.BGZFLOW_WORKER_RUNNER || overlay.defaultRunner || undefined;
  }

  if (effectiveRunner === true || (!effectiveRunner && !runnerCmd)) {
    const candidates = ['claude', 'codex', 'gemini', 'opencode', 'grok'];
    let autoPicked = null;
    for (const c of candidates) {
      let resolved = resolveAgentExecutable(c, activeEnv);
      if (!resolved && c === 'grok' && activeEnv === process.env) {
        const grokFallback = path.join(os.homedir(), '.grok', 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok');
        resolved = resolveAgentExecutable(grokFallback, activeEnv);
      }
      if (resolved) {
        autoPicked = c;
        break;
      }
    }
    if (!autoPicked) {
      return {
        ok: false,
        launched: false,
        reason: 'no-runner-configured',
        error: 'CLI executable not found: no supported worker CLI is available on PATH',
        pid: null,
        exitCode: null
      };
    }
    effectiveRunner = autoPicked;
  }

  const reportFile = packet.reportFile || path.join(packet.workerDir || targetCwd, 'report.md');
  let briefPath = packet.briefFile;
  let promptContent = packet.briefContent || '';
  if (!promptContent && briefPath) {
    try {
      promptContent = fs.readFileSync(briefPath, 'utf8');
    } catch {
      promptContent = '';
    }
  }

  // Always ensure .bgzflow/briefs/<safeWorkerName>.md exists inside targetCwd via ownedPath
  if (fs.existsSync(targetCwd)) {
    const canonicalBriefsDir = path.join(targetCwd, '.bgzflow', 'briefs');
    if (!briefPath || !isPathInsideDir(briefPath, canonicalBriefsDir)) {
      const safeName = sanitizeWorkerName(
        packet.workerName || packet.itemId || (packet.workerDir ? path.basename(packet.workerDir) : 'worker'),
        'worker'
      );
      const textToWrite = promptContent || (briefPath ? `Task brief reference: ${briefPath}\n` : '');
      ({ briefFile: briefPath } = ensureOwnedBriefFile(targetCwd, safeName, textToWrite));
    }
  }

  const spec = buildRunnerCommandSpec({
    runnerName: effectiveRunner,
    runnerCmd,
    overlay,
    briefFile: briefPath,
    workerDir: packet.workerDir || path.dirname(reportFile),
    targetCwd,
    reportFile,
    model: effectiveModel,
    effort: effectiveEffort,
    maxTurns
  });

  if (!spec.ok) {
    return {
      ok: false,
      launched: false,
      reason: spec.reason || 'unsupported-runner',
      runner: effectiveRunner,
      pid: null,
      exitCode: null,
      error: `Unsupported runner: ${effectiveRunner}`
    };
  }

  const { exe, args, runner: chosenRunner } = spec;
  const childEnv = {
    ...activeEnv,
    ...(process.platform === 'win32' && !activeEnv.SystemRoot && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {}),
    ...(spec.env || {}),
    BGZFLOW_WORKER: '1',
    TMP: packet.tempDir || os.tmpdir(),
    TEMP: packet.tempDir || os.tmpdir()
  };

  let resolvedExe = resolveAgentExecutable(exe, activeEnv);
  if (!resolvedExe && chosenRunner === 'grok' && activeEnv === process.env) {
    const grokFallback = path.join(os.homedir(), '.grok', 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok');
    resolvedExe = resolveAgentExecutable(grokFallback, activeEnv);
  }

  if (dryRun === true) {
    return {
      ok: true,
      launched: false,
      dryRun: true,
      runner: chosenRunner,
      command: resolvedExe || exe,
      args,
      briefFile: briefPath,
      reportFile
    };
  }

  if (!resolvedExe) {
    return {
      ok: false,
      launched: false,
      reason: 'cli-not-found',
      error: `CLI executable not found: ${exe}`,
      runner: chosenRunner,
      pid: null,
      exitCode: null,
      briefFile: briefPath,
      reportFile
    };
  }

  const reportDir = path.dirname(reportFile);
  fs.mkdirSync(reportDir, { recursive: true });

  const errLogFile = reportFile + '.err';
  let stdoutFd = 'ignore';
  let stderrFd = 'ignore';
  try {
    stdoutFd = fs.openSync(reportFile, 'a');
    stderrFd = fs.openSync(errLogFile, 'a');
  } catch {}

  const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedExe);
  const spawnCommand = isWinBatch ? (activeEnv.ComSpec || process.env.ComSpec || 'cmd.exe') : resolvedExe;
  const spawnArgs = isWinBatch
    ? ['/d', '/s', '/c', `"${[quoteWinCmdArg(resolvedExe), ...args.map(quoteWinCmdArg)].join(' ')}"`]
    : args;
  const spawnOpts = {
    cwd: targetCwd,
    env: childEnv,
    detached: true,
    windowsHide: true,
    ...(isWinBatch ? { windowsVerbatimArguments: true } : {}),
    stdio: ['ignore', stdoutFd, stderrFd]
  };

  let child;
  let syncError = null;
  try {
    child = spawnImpl(spawnCommand, spawnArgs, spawnOpts);
  } catch (err) {
    syncError = err;
  } finally {
    if (typeof stdoutFd === 'number') {
      try { fs.closeSync(stdoutFd); } catch {}
    }
    if (typeof stderrFd === 'number') {
      try { fs.closeSync(stderrFd); } catch {}
    }
  }

  if (syncError) {
    return {
      ok: false,
      launched: false,
      reason: 'spawn-error',
      runner: chosenRunner,
      pid: null,
      exitCode: null,
      error: syncError.message || String(syncError),
      briefFile: briefPath,
      reportFile,
      workerDir: packet.workerDir
    };
  }

  const health = await new Promise((resolve) => {
    let settled = false;
    let exited = false;
    let exitCode = null;

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (typeof child?.removeListener === 'function') {
        child.removeListener('exit', onExit);
        child.removeListener('error', onError);
      }
      if (typeof child?.on === 'function' && (!child.listenerCount || child.listenerCount('error') === 0)) {
        child.on('error', () => {});
      }
      resolve(outcome);
    };

    const onError = (err) => {
      finish({
        launched: false,
        reason: 'spawn-error',
        pid: child?.pid ?? null,
        exitCode: null,
        error: err?.message || String(err)
      });
    };

    const onExit = (code, signal) => {
      exited = true;
      exitCode = code;
      if (code !== 0 || signal != null) {
        const errTail = readErrorTail(errLogFile);
        const detail = signal ? `signal ${signal}` : `code ${code}`;
        finish({
          launched: false,
          reason: 'early-exit',
          pid: child?.pid ?? null,
          exitCode: code ?? 1,
          error: `Worker exited immediately (${detail})${errTail ? `: ${errTail}` : ''}`
        });
      } else {
        finish({
          launched: Boolean(child?.pid),
          reason: child?.pid ? null : 'missing-pid',
          pid: child?.pid ?? null,
          exitCode: 0,
          error: child?.pid ? null : 'Worker process did not receive a PID'
        });
      }
    };

    if (typeof child?.on === 'function') {
      child.on('error', onError);
      child.on('exit', onExit);
    }

    const windowMs = Number.isFinite(healthCheckMs) && healthCheckMs >= 0 ? healthCheckMs : 150;
    const timer = setTimeout(() => {
      if (!child?.pid) {
        finish({
          launched: false,
          reason: 'missing-pid',
          pid: null,
          exitCode: exited ? exitCode : null,
          error: 'Worker process did not receive a PID'
        });
        return;
      }
      finish({
        launched: true,
        reason: null,
        pid: child.pid,
        exitCode: exited ? exitCode : null,
        error: null
      });
    }, windowMs);
    timer.unref?.();
  });

  child?.unref?.();

  const launchRecord = {
    runner: chosenRunner,
    model: effectiveModel || 'provider-default',
    pid: health.pid,
    launched: health.launched,
    exitCode: health.exitCode,
    ...(health.error ? { error: health.error } : {}),
    startedAt: new Date().toISOString(),
    briefFile: briefPath,
    reportFile
  };

  if (packet.workerDir) {
    try {
      fs.writeFileSync(path.join(packet.workerDir, 'launch.json'), JSON.stringify(launchRecord, null, 2), 'utf8');
    } catch {}
  }

  return {
    ok: health.launched,
    launched: health.launched,
    ...(health.reason ? { reason: health.reason } : {}),
    ...(health.error ? { error: health.error } : {}),
    runner: chosenRunner,
    pid: health.pid,
    exitCode: health.exitCode,
    briefFile: briefPath,
    reportFile,
    workerDir: packet.workerDir
  };
}

/**
 * Find reparse points (symlinks, NTFS junctions) inside targetDir, deepest first.
 */
export function findReparsePoints(targetDir) {
  const abs = path.resolve(targetDir);
  const found = new Set();

  function walk(currentDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      let isReparse = false;
      try {
        const stat = fs.lstatSync(fullPath);
        if (stat.isSymbolicLink() || (typeof stat.fileAttributes === 'number' && (stat.fileAttributes & 0x400) !== 0)) {
          isReparse = true;
        }
      } catch {
        continue;
      }

      if (isReparse) {
        found.add(fullPath);
      } else if (entry.isDirectory()) {
        walk(fullPath);
      }
    }
  }

  walk(abs);

  if (process.platform === 'win32') {
    try {
      const res = spawnSync('cmd.exe', ['/d', '/s', '/c', `dir /AL /B /S "${abs}"`], {
        encoding: 'utf8',
        windowsHide: true
      });
      if (res.stdout) {
        const lines = res.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        for (const line of lines) {
          try {
            const stat = fs.lstatSync(line);
            if (stat.isSymbolicLink() || (typeof stat.fileAttributes === 'number' && (stat.fileAttributes & 0x400) !== 0) || stat.isDirectory() || stat.isFile()) {
              found.add(path.resolve(line));
            }
          } catch {}
        }
      }
    } catch {}
  }

  return Array.from(found).sort((a, b) => b.length - a.length);
}

/**
 * Remove ONLY the link itself without touching target directory contents.
 */
export function unlinkReparsePoint(linkPath) {
  const abs = path.resolve(linkPath);
  let stat;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    return;
  }
  if (process.platform === 'win32') {
    const res = spawnSync('cmd.exe', ['/d', '/s', '/c', `rmdir "${abs}"`], {
      windowsHide: true,
      encoding: 'utf8'
    });
    if (res.status === 0 && !fs.existsSync(abs)) {
      return;
    }
    try {
      fs.unlinkSync(abs);
    } catch {
      spawnSync('cmd.exe', ['/d', '/s', '/c', `del /f /q "${abs}"`], { windowsHide: true });
    }
  } else {
    try {
      fs.unlinkSync(abs);
    } catch {
      try {
        fs.rmdirSync(abs);
      } catch {}
    }
  }
}

/**
 * Validate whether a target path is safe for deletion.
 * Protects filesystem root, homedir, system directories, temp roots, and project roots.
 * When allowTempDir is true, allows strict descendants inside os.tmpdir() or OS temp roots (e.g. macOS /var/folders/..., Linux /var/tmp/...).
 */
export function isSafeCleanupTarget(target, { allowTempDir = false } = {}) {
  if (!target || typeof target !== 'string' || !target.trim()) {
    return { ok: false, reason: 'invalid-target' };
  }

  const abs = path.resolve(target);

  // Normalize path with forward slashes and lowercased
  const norm = abs.toLowerCase().replace(/\\/g, '/');
  // Strip drive letter for POSIX pattern matching on Windows
  const stripDrive = (s) => s.replace(/^[a-z]:/i, '');
  const normNoDrive = stripDrive(norm);

  // 1. Refuse drive root or filesystem root
  const parsed = path.parse(abs);
  if (parsed.root.toLowerCase().replace(/\\/g, '/') === norm || norm === '/' || normNoDrive === '/' || !normNoDrive) {
    return { ok: false, reason: 'refuse-drive-root' };
  }

  // 2. Refuse user homedir (case-insensitive)
  const homeNorm = path.resolve(os.homedir()).toLowerCase().replace(/\\/g, '/');
  if (norm === homeNorm || norm === homeNorm + '/' || normNoDrive === stripDrive(homeNorm) || normNoDrive === stripDrive(homeNorm) + '/') {
    return { ok: false, reason: 'refuse-homedir' };
  }

  // 3. Collect temp roots
  const rawTmpRoots = [os.tmpdir()];
  try {
    const realTmp = fs.realpathSync.native ? fs.realpathSync.native(os.tmpdir()) : fs.realpathSync(os.tmpdir());
    if (realTmp) rawTmpRoots.push(realTmp);
  } catch {}
  // Add common POSIX temp roots
  rawTmpRoots.push('/tmp', '/var/tmp', '/var/folders', '/private/var/folders', '/private/tmp');

  const tmpRoots = rawTmpRoots.map(r => path.resolve(r).toLowerCase().replace(/\\/g, '/'));
  const tmpRootsNoDrive = tmpRoots.map(stripDrive);

  // 4. Refuse temp roots themselves (never delete /tmp, /var/tmp, /var/folders, etc.)
  for (let i = 0; i < tmpRoots.length; i++) {
    const tr = tmpRoots[i];
    const trNd = tmpRootsNoDrive[i];
    if (norm === tr || norm === tr + '/' || normNoDrive === trNd || normNoDrive === trNd + '/') {
      return { ok: false, reason: 'refuse-temp-root' };
    }
  }

  // Check if target is a strict descendant of an allowed temp root
  const isTempDescendant = tmpRoots.some(tr => norm.startsWith(tr + '/')) ||
                           tmpRootsNoDrive.some(trNd => trNd.length > 1 && normNoDrive.startsWith(trNd + '/'));

  // 5. Refuse system directories
  const rawSysDirs = [
    process.env.SystemRoot,
    process.env['ProgramFiles'],
    process.env['ProgramFiles(x86)'],
    '/bin', '/sbin', '/usr', '/etc', '/var', '/private', '/private/var', '/dev', '/proc', '/sys', '/root'
  ].filter(Boolean);

  const sysDirs = rawSysDirs.map(d => path.resolve(d).toLowerCase().replace(/\\/g, '/'));
  const sysDirsNoDrive = sysDirs.map(stripDrive);

  for (let i = 0; i < sysDirs.length; i++) {
    const sd = sysDirs[i];
    const sdNd = sysDirsNoDrive[i];

    // Refuse system root itself unconditionally
    if (norm === sd || norm === sd + '/' || normNoDrive === sdNd || normNoDrive === sdNd + '/') {
      return { ok: false, reason: 'refuse-system-dir' };
    }

    // If target is inside a system directory (e.g. /var/log or /var/folders/...)
    if (norm.startsWith(sd + '/') || (sdNd.length > 1 && normNoDrive.startsWith(sdNd + '/'))) {
      // EXCEPTION: When allowTempDir is enabled and target is a strict descendant of an allowed temp root
      if (allowTempDir && isTempDescendant) {
        // Allowed temp descendant
        continue;
      }
      return { ok: false, reason: 'refuse-system-dir' };
    }
  }

  // 6. Refuse project metadata directories (.bgzflow root, dispatches root, .git root)
  const baseName = process.platform === 'win32' ? path.basename(abs).toLowerCase() : path.basename(abs);
  const parentBase = process.platform === 'win32' ? path.basename(path.dirname(abs)).toLowerCase() : path.basename(path.dirname(abs));

  if (baseName === '.bgzflow') {
    return { ok: false, reason: 'refuse-bgzflow-root' };
  }
  if (baseName === 'dispatches' && parentBase === '.bgzflow') {
    return { ok: false, reason: 'refuse-dispatches-root' };
  }
  if (baseName === '.git') {
    return { ok: false, reason: 'refuse-git-dir' };
  }

  return { ok: true, abs };
}

/**
 * Safe worktree cleanup with junction unlinking before deletion.
 */
export function cleanupWorktree({ target, forceAbandoned = false, background = false, allowTempDir = false } = {}) {
  const safety = isSafeCleanupTarget(target, { allowTempDir });
  if (!safety.ok) {
    return safety;
  }
  const abs = safety.abs;
  const baseName = process.platform === 'win32' ? path.basename(abs).toLowerCase() : path.basename(abs);

  if (!fs.existsSync(abs)) {
    return { ok: false, reason: 'target-missing' };
  }

  // Explicit bare git directory guard (HEAD, config, objects)
  if (
    fs.existsSync(path.join(abs, 'HEAD')) &&
    fs.existsSync(path.join(abs, 'config')) &&
    fs.existsSync(path.join(abs, 'objects'))
  ) {
    return { ok: false, reason: 'refuse-git-dir' };
  }

  // Refuse primary git repo (.git is a directory, not a worktree file)
  const gitDir = path.join(abs, '.git');
  let isPrimaryGit = false;
  try {
    const stat = fs.lstatSync(gitDir);
    if (stat.isDirectory()) {
      isPrimaryGit = true;
    }
  } catch {}

  if (isPrimaryGit) {
    const isAllowedPrefix = /^(bgz-worker-|ops-worker-|wt-)/i.test(baseName);
    if (!allowTempDir || !isAllowedPrefix) {
      return { ok: false, reason: 'refuse-primary-git-dir' };
    }
  }

  // Check dirty worktree
  if (fs.existsSync(gitDir) && !forceAbandoned) {
    try {
      const statusRes = spawnSync('git', ['-C', abs, 'status', '--porcelain'], {
        encoding: 'utf8',
        windowsHide: true
      });
      if (statusRes.status === 0 && statusRes.stdout && statusRes.stdout.trim().length > 0) {
        return { ok: false, reason: 'dirty-worktree' };
      }
    } catch {}
  }

  // Detached background cleanup
  if (background) {
    const thisModule = fileURLToPath(import.meta.url).replace(/\\/g, '/');
    const script = `import { cleanupWorktree } from ${JSON.stringify(thisModule)}; cleanupWorktree({ target: ${JSON.stringify(abs)}, forceAbandoned: ${Boolean(forceAbandoned)}, allowTempDir: ${Boolean(allowTempDir)}, background: false });`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
    return { ok: true, background: true, pid: child.pid };
  }

  // Unlink all reparse points before recursive removal
  const reparsePoints = findReparsePoints(abs);
  let unlinkedCount = 0;
  for (const rp of reparsePoints) {
    unlinkReparsePoint(rp);
    unlinkedCount++;
  }

  // Check if .git was a worktree file
  let gitWorktreeDir = null;
  try {
    const stat = fs.lstatSync(gitDir);
    if (stat.isFile()) {
      const content = fs.readFileSync(gitDir, 'utf8').trim();
      if (content.startsWith('gitdir:')) {
        gitWorktreeDir = content.replace(/^gitdir:\s*/, '').trim();
      }
    }
  } catch {}

  // Delete abs
  if (process.platform === 'win32') {
    spawnSync('cmd.exe', ['/d', '/s', '/c', `rd /s /q "${abs}"`], { windowsHide: true });
  }
  if (fs.existsSync(abs)) {
    try {
      fs.rmSync(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {}
  }

  if (gitWorktreeDir) {
    try {
      const commonDir = path.resolve(gitWorktreeDir, '../..');
      spawnSync('git', ['--git-dir', commonDir, 'worktree', 'prune'], { windowsHide: true });
    } catch {}
  }

  if (fs.existsSync(abs)) {
    return { ok: false, reason: 'removal-failed', target: abs };
  }

  return { ok: true, removed: abs, unlinkedCount };
}

/**
 * Sweep expired temp directories and in-project .bgzflow/dispatches matching prefix and age cutoff.
 */
export function sweepTempDirs({
  root = os.tmpdir(),
  cwd,
  maxAgeHours = 12,
  prefixes = ['bgz-worker-', 'bgz-tmp-']
} = {}) {
  const removed = [];
  const skipped = [];
  const cutoff = Date.now() - maxAgeHours * 3600 * 1000;

  const sweepDirectory = (targetDir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(targetDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const isMatchingPrefix = prefixes.some(p => entry.name.startsWith(p));
      if (!isMatchingPrefix) continue;

      const fullPath = path.join(targetDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoff) {
          const res = cleanupWorktree({ target: fullPath, forceAbandoned: true, allowTempDir: true });
          if (res.ok) {
            removed.push(fullPath);
          } else {
            skipped.push(fullPath);
          }
        } else {
          skipped.push(fullPath);
        }
      } catch {
        skipped.push(fullPath);
      }
    }
  };

  if (root && fs.existsSync(root)) {
    sweepDirectory(root);
  }

  if (cwd) {
    const dispatchesDir = path.resolve(cwd, '.bgzflow', 'dispatches');
    if (fs.existsSync(dispatchesDir)) {
      sweepDirectory(dispatchesDir);
    }
  }

  return { ok: true, removed, skipped };
}

export function parseCliArgs(args = []) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const eqIdx = key.indexOf('=');
      if (eqIdx !== -1) {
        const k = key.slice(0, eqIdx);
        const v = key.slice(eqIdx + 1);
        flags[k] = v;
      } else if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        flags[key] = args[++i];
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

/**
 * CLI dispatcher for orchestrator subcommands.
 * Returns integer exit code (0 for success, 1 for error, 2 for help).
 */
export async function runDispatchCli(subcommand, args = [], { write = console.log } = {}) {
  const { flags, positional } = parseCliArgs(args);

  switch (subcommand) {
    case 'dispatch': {
      try {
        const task = flags.task || positional[0] || '';
        const cwd = flags.cwd || process.cwd();
        const outDir = flags['out-dir'] || flags.outDir;
        const maxSkills = Number(flags['max-skills'] || flags.maxSkills || 3);
        const liveJev = flags['live-jev'] === true || flags.liveJev === true || flags['live-jev'] === 'true';
        const useTempDir = flags.temp === true || flags['temp'] === 'true';
        const model = flags.model;
        const effort = flags.effort;
        const kind = flags.kind || 'feature';
        const doneMeans = flags['done-means'] || flags.doneMeans || '';
        const itemId = flags.item || flags['item-id'] || flags.itemId;
        const workerName = flags['worker-name'] || flags.workerName || flags.worker;

        const packet = await buildWorkerDispatchPacket({
          task,
          cwd,
          outDir,
          maxSkills,
          liveJev,
          useTempDir,
          model,
          effort,
          kind,
          doneMeans,
          itemId,
          workerName
        });

        if (flags.launch || flags['runner-cmd']) {
          const runner = typeof flags.launch === 'string' ? flags.launch : (flags.launch === true ? undefined : undefined);
          const runnerCmd = flags['runner-cmd'] || flags.runnerCmd;
          const maxTurns = flags['max-turns'] ? Number(flags['max-turns']) : 80;
          const dryRun = flags['dry-run'] === true || flags.dryRun === true || flags['dry-run'] === 'true';

          const launch = await launchDispatchedWorker({
            packet,
            cwd,
            runner,
            runnerCmd,
            model,
            effort,
            maxTurns,
            dryRun
          });
          const combined = { ...packet, launch };
          write(JSON.stringify(combined, null, 2));
          return combined.ok !== false && launch.ok !== false ? 0 : 1;
        }

        write(JSON.stringify(packet, null, 2));
        return packet.ok !== false ? 0 : 1;
      } catch (err) {
        write(JSON.stringify({ ok: false, error: err.message }, null, 2));
        return 1;
      }
    }
    case 'route-worker': {
      try {
        const task = flags.task || positional[0] || '';
        const maxSkills = Number(flags['max-skills'] || flags.maxSkills || 3);
        const liveJev = flags['live-jev'] === true || flags.liveJev === true || flags['live-jev'] === 'true';
        const projectRoot = flags['project-root'] || flags.projectRoot;
        const pluginRoot = flags['plugin-root'] || flags.pluginRoot;
        const res = await selectWorkerSkills({ task, projectRoot, pluginRoot, maxSkills, liveJev });
        write(JSON.stringify(res, null, 2));
        return (res.skills && res.skills.length > 0) || res.ok !== false ? 0 : 1;
      } catch (err) {
        write(JSON.stringify({ ok: false, error: err.message }, null, 2));
        return 1;
      }
    }
    case 'cleanup-worktree': {
      try {
        const target = flags.target || positional[0];
        const forceAbandoned = flags.force === true || flags.forceAbandoned === true;
        const background = flags.background === true;
        const allowTempDir = flags['allow-temp'] === true || flags.allowTempDir === true;
        const res = cleanupWorktree({ target, forceAbandoned, background, allowTempDir });
        write(JSON.stringify(res, null, 2));
        return res.ok ? 0 : 1;
      } catch (err) {
        write(JSON.stringify({ ok: false, error: err.message }, null, 2));
        return 1;
      }
    }
    case 'sweep-temp': {
      try {
        const root = flags.root || os.tmpdir();
        const cwd = flags.cwd;
        const maxAgeHours = Number(flags['max-age-hours'] || flags.maxAgeHours || 12);
        const prefixes = flags.prefixes ? flags.prefixes.split(',') : ['bgz-worker-', 'bgz-tmp-'];
        const res = sweepTempDirs({ root, cwd, maxAgeHours, prefixes });
        write(JSON.stringify(res, null, 2));
        return res.ok ? 0 : 1;
      } catch (err) {
        write(JSON.stringify({ ok: false, error: err.message }, null, 2));
        return 1;
      }
    }
    default: {
      const help = {
        usage: 'bgz-orchestrator <subcommand> [options]',
        subcommands: ['dispatch', 'route-worker', 'cleanup-worktree', 'sweep-temp']
      };
      write(JSON.stringify(help, null, 2));
      return 2;
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [subcommand, ...cliArgs] = process.argv.slice(2);
  runDispatchCli(subcommand, cliArgs)
    .then((code) => {
      process.exit(typeof code === 'number' ? code : 0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
