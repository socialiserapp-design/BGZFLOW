import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { installToolchain, toolchainStatus, runStandardCheck, runAllStandardChecks, fixChangedFiles } from './toolchain.mjs';
import { resetBaseline } from './baseline.mjs';
import { runMutationCheck } from './mutation-runner.mjs';

const USAGE = [
  'Usage: bgz toolchain <command>',
  '',
  '  install',
  '  status',
  '  run --code-dir <dir> [--base <ref>] [--field <name>] [--json]',
  '  mutate --cwd <dir> [--files <a,b>] [--base <ref>] [--test-cmd <cmd>] [--min-score <n>] [--json]',
  '  fix --cwd <dir> [--base <ref>]',
  '  baseline-reset --field <name> --reason <text> --cwd <dir>',
].join('\n');

function parseFlags(args) {
  const opts = { codeDir: '', base: '', field: '', json: false, reason: '', cwd: '', files: '', testCmd: '', minScore: 60, help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = () => {
      const value = args[i + 1];
      if (value == null || value.startsWith('--')) throw new Error('Missing value for ' + arg);
      i += 1;
      return value;
    };
    if (arg === '--code-dir') opts.codeDir = next();
    else if (arg === '--base') opts.base = next();
    else if (arg === '--field') opts.field = next();
    else if (arg === '--reason') opts.reason = next();
    else if (arg === '--cwd') opts.cwd = next();
    else if (arg === '--files') opts.files = next();
    else if (arg === '--test-cmd') opts.testCmd = next();
    else if (arg === '--min-score') opts.minScore = Number(next());
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--')) throw new Error('Unknown option: ' + arg);
    else throw new Error('Unexpected argument: ' + arg);
  }
  return opts;
}

export async function runToolchainCli(args = [], deps = {}) {
  const write = deps.write || deps.stdout || console.log;
  const writeErr = deps.stderr || console.error;
  const command = String(args[0] || '').trim();
  try {
    if (!command || command === 'help' || command === '--help' || command === '-h') {
      write(USAGE);
      return 0;
    }
    const opts = parseFlags(args.slice(1));
    if (opts.help) {
      write(USAGE);
      return 0;
    }
    if (command === 'install') {
      const result = installToolchain({ log: line => write(line) });
      write('toolchain installed: ' + result.dir);
      return result.installed ? 0 : 1;
    }
    if (command === 'status') {
      const status = toolchainStatus();
      if (opts.json) write(JSON.stringify(status, null, 2));
      else {
        write('toolchain ' + (status.installed ? 'installed' : 'not installed') + ' (manifest v' + status.manifestVersion + ')');
        for (const [name, info] of Object.entries(status.tools)) {
          write('  ' + name + ': ' + (info.found || 'missing') + ' (wanted ' + info.wanted + ') ' + (info.ok ? 'ok' : 'NOT OK'));
        }
        for (const [name, info] of Object.entries(status.packages || {})) {
          if (status.tools[name]) continue;
          write('  ' + name + ': ' + (info.found || 'missing') + ' (wanted ' + info.wanted + ') ' + (info.ok ? 'ok' : 'NOT OK'));
        }
      }
      return status.installed ? 0 : 1;
    }
    if (command === 'run') {
      const codeDir = path.resolve(opts.codeDir || process.cwd());
      let result;
      if (opts.field) {
        result = runStandardCheck(opts.field, { codeDir, baseRef: opts.base });
      } else {
        result = runAllStandardChecks({ codeDir, baseRef: opts.base });
      }
      if (opts.json) {
        write(JSON.stringify(result, null, 2));
      } else if (Array.isArray(result.checks)) {
        write('overall: ' + (result.ok ? 'pass' : 'fail'));
        for (const check of result.checks) {
          write(check.field + ': ' + check.status + ' (new ' + check.newCount + ', known ' + check.knownCount + ')' + (check.reason ? ' - ' + check.reason : ''));
        }
      } else {
        write(result.field + ': ' + result.status + ' (new ' + result.newCount + ', known ' + result.knownCount + ')' + (result.reason ? ' - ' + result.reason : ''));
      }
      const allPassed = Array.isArray(result.checks)
        ? result.ok
        : (result.status === 'pass' || result.status === 'skipped' || result.status === 'off');
      return allPassed ? 0 : 1;
    }
    if (command === 'fix') {
      fixChangedFiles({ cwd: path.resolve(opts.cwd || process.cwd()), base: opts.base, log: line => write(line) });
      return 0;
    }
    if (command === 'mutate') {
      const files = opts.files ? opts.files.split(',').map(s => s.trim()).filter(Boolean) : [];
      const result = runMutationCheck({
        cwd: path.resolve(opts.cwd || opts.codeDir || process.cwd()),
        files,
        base: opts.base,
        testCmd: opts.testCmd,
        minScore: Number.isFinite(opts.minScore) ? opts.minScore : 60,
      });
      if (opts.json) write(JSON.stringify(result, null, 2));
      else {
        write('mutation: ' + result.status + ' — ' + result.reason);
        for (const s of (result.survivors || []).slice(0, 10)) {
          write(`  UNCAUGHT ${s.file}:${s.line} [${s.mutator}] -> ${s.replacement}`);
        }
      }
      return result.ok ? 0 : 1;
    }
    if (command === 'baseline-reset') {
      if (!opts.field) throw new Error('baseline-reset requires --field <name>');
      const cwd = path.resolve(opts.cwd || process.cwd());
      const outcome = resetBaseline(opts.field, { baselineDir: path.join(cwd, '.bgzflow', 'baselines'), reason: opts.reason });
      write('baseline reset for ' + outcome.field + ' at ' + outcome.at);
      return 0;
    }
    writeErr('Unknown toolchain command: ' + command);
    writeErr(USAGE);
    return 1;
  } catch (error) {
    writeErr(error && error.message ? error.message : 'toolchain command failed');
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
  process.exitCode = await runToolchainCli(process.argv.slice(2));
}