import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initRun, updateTask } from '../run-meta.mjs';
import { writeJson } from '../state-io.mjs';
import { buildDiffFacts } from '../hooks.mjs';
import { runE2e } from '../ui-acceptance.mjs';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function mkdtemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('report-native.mjs executes CLI even when invoked through a symlinked skill root', () => {
  const tmp = mkdtemp('mmh-symlink-');
  try {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    const { dir } = initRun(repo, { kind: 'feature' });
    const linkRoot = path.join(tmp, 'linked-scripts');
    fs.symlinkSync(SCRIPTS, linkRoot);

    const res = spawnSync(
      process.execPath,
      [
        path.join(linkRoot, 'report-native.mjs'),
        'prepare',
        '--dir',
        dir,
        '--kind',
        'schedule',
        '--provider',
        'schedule',
      ],
      { encoding: 'utf8' },
    );
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.backend, 'native');
    assert.equal(parsed.status, 'starting');
    assert.ok(parsed.token);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('updateTask reports actionable schema hint when task_id is provided instead of id', () => {
  const tmp = mkdtemp('mmh-task-schema-');
  try {
    const { dir } = initRun(tmp, { kind: 'feature' });
    writeJson(path.join(dir, 'TASKS.json'), {
      kind: 'feature',
      spec: '',
      tasks: [{ id: 'T-001', title: 'Exemplo', worktree: 1, status: 'OPEN', version: 0 }],
    });
    assert.throws(
      () => updateTask(dir, { task_id: 'T-001', expected_version: 0, patch: { status: 'DONE' } }),
      /found 'task_id' — use 'id'/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worktrees.mjs runTestCmd handles verbose test output exceeding 1 MiB without ENOBUFS', () => {
  const tmp = mkdtemp('mmh-wt-buf-');
  try {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(git('init', '-b', 'main').status, 0);
    assert.equal(git('config', 'user.email', 'test@example.com').status, 0);
    assert.equal(git('config', 'user.name', 'Test').status, 0);
    fs.writeFileSync(path.join(repo, 'README.md'), 'ok\n');
    assert.equal(git('add', 'README.md').status, 0);
    assert.equal(git('commit', '-m', 'init').status, 0);
    assert.equal(git('checkout', '-b', 'feature/buf').status, 0);

    const { dir } = initRun(repo, { kind: 'feature', worktree_n: 1 });
    const noisyCmd = `${JSON.stringify(process.execPath)} -e "process.stdout.write('x'.repeat(1500000))"`;
    const res = spawnSync(
      process.execPath,
      [
        path.join(SCRIPTS, 'worktrees.mjs'),
        'add',
        '--root',
        repo,
        '--count',
        '1',
        '--into',
        'feature/buf',
        '--out',
        dir,
        '--test-cmd',
        noisyCmd,
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    assert.equal(res.status, 0, res.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('diff-facts acha as rotas num diff maior que 1 MiB e não trata falha como "nenhuma rota"', () => {
  const tmp = mkdtemp('mmh-diff-buf-');
  try {
    const git = (...args) => {
      const r = spawnSync('git', args, { cwd: tmp, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-m', 'init');
    const base = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(tmp, 'dados.txt'), 'linha de dado\n'.repeat(130_000));
    fs.writeFileSync(path.join(tmp, 'rotas.js'), "router.get('/a', a)\nrouter.post('/b', b)\n");
    git('add', '.');
    git('commit', '-m', 'big');
    assert.deepEqual(buildDiffFacts(tmp, base).routes.map((r) => [r.file, r.line]), [['rotas.js', 1], ['rotas.js', 2]]);

    const gitFn = (_root, args) =>
      args.includes('-U0') ? { status: null, out: '', err: 'ENOBUFS' } : { status: 0, out: '', err: '' };
    assert.throws(() => buildDiffFacts(tmp, base, 'HEAD', { gitFn }), /git diff falhou: ENOBUFS/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('run-e2e verde com mais de 1 MiB de saída continua verde, e a causa da falha fica registrada', () => {
  const tmp = mkdtemp('mmh-e2e-buf-');
  try {
    const node = JSON.stringify(process.execPath);
    const green = runE2e(tmp, tmp, { cmd: `${node} -e "console.log('x'.repeat(1800000)); console.log('fim')"` });
    assert.equal(green.ok, true);
    assert.equal(green.error, undefined);
    assert.match(green.log, /fim/);
    const slow = runE2e(tmp, tmp, { cmd: `${node} -e "setTimeout(() => {}, 60000)"`, timeoutMs: 200 });
    assert.deepEqual([slow.ok, slow.error], [false, 'ETIMEDOUT']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
