import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  stripAnsi,
  scrubPaths,
  containsCommitPrefix,
  containsHostPath,
  runSandboxedNodeTest,
} from '../cot-proxy-eval.mjs';

test('cot-proxy-eval scrubs host paths, ANSI codes, and detects commit leakage', () => {
  const ansi = '\x1b[31mFAIL\x1b[0m in C:\\Users\\Alice\\secret-repo\\src\\a.js';
  assert.equal(stripAnsi(ansi), 'FAIL in C:\\Users\\Alice\\secret-repo\\src\\a.js');
  const scrubbed = scrubPaths(ansi, ['C:\\Users\\Alice\\secret-repo']);
  assert.doesNotMatch(scrubbed, /Alice/);
  assert.equal(containsHostPath(scrubbed), false);
  assert.equal(containsHostPath('C:\\Users\\Bob\\work\\file.mjs'), true);
  assert.equal(containsCommitPrefix('Merged fix adcc3b9a14 today', ['adcc3b9a14b7e84f']), true);
  assert.equal(containsCommitPrefix('Clean output with no hash', ['adcc3b9a14b7e84f']), false);
});

test('runSandboxedNodeTest executes a passing test under Node --permission and blocks host filesystem reads', t => {
  const sandbox = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-eval-sbx-'));
  const sandboxTmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'bgz-eval-tmp-'));
  const outsideSecret = path.join(fs.realpathSync.native(os.tmpdir()), `bgz-outside-${Date.now()}.txt`);
  fs.writeFileSync(outsideSecret, 'TOP_SECRET_HOST_FILE');
  t.after(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
    fs.rmSync(sandboxTmp, { recursive: true, force: true });
    fs.rmSync(outsideSecret, { force: true });
  });

  // 1. Clean self-contained test inside sandbox passes
  fs.writeFileSync(
    path.join(sandbox, 'ok.test.mjs'),
    `import test from 'node:test'; import assert from 'node:assert/strict'; test('math', () => assert.equal(2 + 2, 4));\n`
  );
  const okRes = runSandboxedNodeTest(sandbox, sandboxTmp, 'ok.test.mjs');
  assert.equal(okRes.ok, true);

  // 2. Test attempting to read an outside host file is denied by Node --permission
  fs.writeFileSync(
    path.join(sandbox, 'escape.test.mjs'),
    `import test from 'node:test'; import fs from 'node:fs'; test('read host', () => { fs.readFileSync(${JSON.stringify(outsideSecret)}, 'utf8'); });\n`
  );
  const escRes = runSandboxedNodeTest(sandbox, sandboxTmp, 'escape.test.mjs');
  assert.equal(escRes.ok, false);
  assert.match(`${escRes.stdout}\n${escRes.stderr}`, /ERR_ACCESS_DENIED|Access to this API has been restricted/i);
});
