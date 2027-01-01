import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appendEvent, ciEvent, ciWaiverEvent, publishEvent, readEvents, resultEvent, taskEvent, EVENTS_FILE } from '../events.mjs';
import { initRun, recordStep, stampFile, updateTask } from '../run-meta.mjs';
import { writeTaskProgress } from '../task-progress.mjs';
import { artifactIdentity, captureEvidence, readJson, withPackLock, writeJson } from '../state-io.mjs';
import { VERSION_FILE } from '../build-report.mjs';

const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = (script, ...args) => spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { encoding: 'utf8' });
const html = (dir) => fs.readFileSync(path.join(dir, 'report.html'), 'utf8');
const texts = (dir) => readEvents(dir, readJson(path.join(dir, 'run-meta.json')).run_id).map((e) => e.text);

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-events-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'spec.md'), 'Export CSV.');
  const { dir, meta } = initRun(root, { spec: 'spec.md' });
  writeJson(path.join(dir, 'TASKS.json'), { tasks: [{ id: 'T-001', title: 'Exportar CSV', status: 'OPEN', version: 0 }] });
  return { root, dir, meta };
}

test('starting, proving, finishing and testing a task each reach the page without a manual build', (t) => {
  const { dir } = fixture(t);
  const shows = (text) => { assert.ok(texts(dir).includes(text), `${text}\n${texts(dir).join('\n')}`); assert.ok(html(dir).includes(text), `page: ${text}`); };
  recordStep(dir, 'implement', 'in_progress');
  shows('Implementação: começou');
  updateTask(dir, { id: 'T-001', expected_version: 0, patch: { status: 'IN_PROGRESS' } });
  shows('T-001 iniciada: Exportar CSV');
  writeTaskProgress(dir, { id: 'T-001', expected_version: 1, summary: 'Cabeçalho pronto' });
  shows('T-001: Cabeçalho pronto');
  updateTask(dir, { id: 'T-001', expected_version: 1, patch: { red: { ok: false, command: 'npm test', output_excerpt: 'falhou' } } });
  shows('T-001: teste falhando antes da mudança, como esperado');
  updateTask(dir, { id: 'T-001', expected_version: 2, patch: { status: 'DONE', tests_added: 2 } });
  shows('T-001 concluída: Exportar CSV');
  const snapshot = captureEvidence(dir);
  writeJson(path.join(dir, 'tests.json'), { cmd: 'npm test', ok: true, passed: 12, failed: 0, total: 12 });
  stampFile(dir, 'tests.json', snapshot);
  shows('Suíte de testes passou: 12 passaram, 0 falharam');
  writeJson(path.join(dir, 'reviews/spec.json'), { axis: 'spec', verdict: 'REJECT', round: 1, findings: [{ id: 'S-1', severity: 'high', title: 'Falta o cabeçalho', status: 'open' }] });
  stampFile(dir, path.join(dir, 'reviews/spec.json'), snapshot);
  shows('Revisão de Spec: reprovou');
});

test('commands that the generator itself imports also publish their events', (t) => {
  const { dir } = fixture(t);
  const score = cli('score.mjs', '--dir', dir);
  assert.equal(score.status, 1);
  assert.ok(JSON.parse(score.stdout).blockers.length);
  const verdict = cli('hooks.mjs', 'verdict', '--dir', dir);
  assert.equal(verdict.status, 1);
  const choose = cli('final-review.mjs', 'choose', '--dir', dir, '--host', 'Claude', '--llm', 'GPT (Codex)');
  assert.equal(choose.status, 0, choose.stderr);
  for (const text of ['Pontuação', 'Hooks:', 'Revisão final combinada com GPT (Codex)']) {
    assert.ok(texts(dir).some((x) => x.startsWith(text)), text);
    assert.ok(html(dir).includes(text), `page: ${text}`);
  }
});

test('a refused close is recorded, and repeating a step without change is not', (t) => {
  const { dir } = fixture(t);
  assert.equal(cli('run-meta.mjs', 'close', '--dir', dir).status, 1);
  assert.ok(texts(dir).some((x) => /^Fechamento recusado: \d+ pendência/.test(x)));
  recordStep(dir, 'planner', 'done', { note: '1 task' });
  const before = texts(dir).length;
  recordStep(dir, 'planner', 'done', { note: '1 task' });
  assert.equal(texts(dir).length, before);
});

test('announced work appears as running until its outcome arrives', (t) => {
  const { dir } = fixture(t);
  const event = (...args) => cli('run-meta.mjs', 'event', '--dir', dir, ...args);
  const running = () => { const page = html(dir), at = page.indexOf('Acontecendo agora'); return page.slice(at, page.indexOf('Últimos acontecimentos')); };
  assert.equal(event('--kind', 'tests', '--state', 'started', '--text', 'Suíte completa em execução').status, 0);
  assert.match(running(), /Suíte completa em execução/);
  assert.equal(event('--kind', 'tests', '--state', 'failed', '--text', 'Suíte completa falhou').status, 0);
  assert.doesNotMatch(running(), /Suíte completa/);
  for (const bad of [['--kind', 'x', '--text', 'y'], ['--kind', 'tests', '--state', 'x', '--text', 'y'], ['--kind', 'tests']]) assert.equal(event(...bad).status, 1);
});

test('the log stays out of evidence and seal, hides machine paths and stops when the run closes', (t) => {
  const { root, dir, meta } = fixture(t);
  const identity = artifactIdentity(dir), evidence = captureEvidence(dir);
  appendEvent(dir, { kind: 'ci', state: 'info', text: `log em ${root}/src/a.js`, detail: os.homedir() + '/x' });
  assert.equal(artifactIdentity(dir), identity);
  assert.equal(captureEvidence(dir).source_hash, evidence.source_hash);
  const saved = readEvents(dir, meta.run_id).at(-1);
  assert.equal(saved.text, 'log em src/a.js');
  assert.equal(saved.detail, '~/x');
  writeJson(path.join(dir, 'run-meta.json'), { ...meta, status: 'closed' });
  const size = fs.statSync(path.join(dir, EVENTS_FILE)).size;
  assert.equal(appendEvent(dir, { kind: 'tests', state: 'done', text: 'tarde demais' }), null);
  assert.equal(fs.statSync(path.join(dir, EVENTS_FILE)).size, size);
});

test('a truncated line, another run and unknown kinds never reach the page', (t) => {
  const { dir, meta } = fixture(t);
  const line = (o) => JSON.stringify({ at: new Date().toISOString(), run_id: meta.run_id, kind: 'run', state: 'info', text: 'x', ...o });
  fs.appendFileSync(path.join(dir, EVENTS_FILE), [line({ run_id: 'other', text: 'de outra run' }), line({ kind: 'x', text: 'tipo estranho' }), line({ at: 'ontem', text: 'sem data' }), line({ text: '<img src=x onerror=alert(1)>' }), '{"at":"20'].join('\n'));
  recordStep(dir, 'planner', 'in_progress');
  assert.doesNotMatch(html(dir), /de outra run|tipo estranho|sem data|<img src=x/);
  assert.match(html(dir), /&lt;img src=x/);
});

test('the version file next to the page changes with it, so an open page knows when to reload', (t) => {
  const { dir } = fixture(t);
  const versions = () => [fs.readFileSync(path.join(dir, VERSION_FILE), 'utf8').match(/"(.+)"/)[1], html(dir).match(/data-generated-at="([^"]+)"/)[1]];
  const [first, shown] = versions();
  assert.equal(first, shown);
  assert.match(html(dir), /data-live="true"/);
  recordStep(dir, 'planner', 'in_progress');
  const [second, now] = versions();
  assert.equal(second, now);
  assert.notEqual(second, first);
});

test('a result waits for another process that is rendering instead of being refused', async (t) => {
  const { dir } = fixture(t);
  const ready = path.join(dir, 'ready');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import fs from 'node:fs'; import { withPackLock } from ${JSON.stringify(path.join(SCRIPTS, 'state-io.mjs'))};
    withPackLock(${JSON.stringify(dir)}, () => { fs.writeFileSync(${JSON.stringify(ready)}, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200); });`]);
  const exit = new Promise((resolve) => child.once('exit', resolve));
  while (!fs.existsSync(ready)) await new Promise((r) => { setTimeout(r, 20); });
  updateTask(dir, { id: 'T-001', expected_version: 0, patch: { status: 'IN_PROGRESS' } });
  assert.equal(await exit, 0);
  assert.match(html(dir), /data-status="IN_PROGRESS"/);
  // Lock deste mesmo processo não se resolve esperando.
  const start = Date.now();
  withPackLock(dir, () => assert.throws(() => recordStep(dir, 'planner', 'done'), /writer busy/));
  assert.ok(Date.now() - start < 5000);
});

test('texts say what changed in plain words', () => {
  const task = (before, after) => taskEvent({ id: 'T-1', ...before }, { id: 'T-1', title: 'Frete', ...after })?.text ?? null;
  assert.equal(task({ status: 'DONE' }, { status: 'IN_PROGRESS' }), 'T-1 reaberta: Frete');
  assert.equal(task({ status: 'BLOCKED' }, { status: 'IN_PROGRESS' }), 'T-1 retomada: Frete');
  assert.equal(task({ status: 'IN_PROGRESS' }, { status: 'BLOCKED' }), 'T-1 bloqueada: Frete');
  assert.equal(task({ status: 'DONE' }, { status: 'DONE', notes: 'x' }), null);
  assert.equal(resultEvent('tests.json', { ok: true, passed: 3, failed: 1 }).state, 'failed');
  assert.equal(resultEvent('reviews/final.json', { verdict: 'APPROVE' }).state, 'done');
  assert.equal(resultEvent('validation-start.json', {}), null);
});

test('events say what the proof showed, not that a proof exists', (t) => {
  const before = { id: 'T-1', status: 'IN_PROGRESS' };
  const said = (patch, from = before) => { const e = taskEvent(from, { ...from, ...patch }); return [e.state, e.text]; };
  assert.deepEqual(said({ red: { ok: true } }), ['blocked', 'T-1: o teste já passava antes da mudança: não prova nada']);
  assert.deepEqual(said({ green: { ok: false } }), ['failed', 'T-1: teste ainda falha depois da mudança']);
  assert.deepEqual(said({ green: { ok: true } }, { ...before, green: { ok: false } }), ['done', 'T-1: teste passando depois da mudança']);
  assert.deepEqual(said({ green: { exit_code: 1 } }), ['failed', 'T-1: teste ainda falha depois da mudança']);
  assert.equal(taskEvent({ ...before, green: { ok: true } }, { ...before, green: { ok: true, output: 'mais texto' } }), null);
  const { dir } = fixture(t);
  assert.equal(texts(dir).filter((x) => x.startsWith('Run iniciada')).length, 1);
  assert.equal((html(dir).split('Últimos acontecimentos')[1].split('</section>')[0].match(/Run iniciada/g) || []).length, 1);
});

test('a malformed result neither fails the stamp nor counts resolved findings as open', (t) => {
  const { dir } = fixture(t);
  writeJson(path.join(dir, 'project-gates.json'), { gates: { lint: { status: 'DONE' } } });
  stampFile(dir, 'project-gates.json', captureEvidence(dir));
  assert.ok(texts(dir).includes('Gates do projeto: 0 de 0 concluído(s)'));
  const e = resultEvent('reviews/spec.json', { verdict: 'APPROVE', round: 2, findings: [{ status: 'wontfix' }, { status: 'withdrawn' }, { status: 'fixed' }] });
  assert.deepEqual([e.detail, e.id], ['rodada 2', 'spec']);
});

test('CI turning red after a waiver is still recorded as red', () => {
  const doc = { status: 'failure', sha: 'a'.repeat(40), failed: [{ name: 'lint' }], waiver: { reason: 'aceito' } };
  assert.deepEqual([ciEvent(doc).state, ciEvent(doc).text, ciEvent(doc).detail], ['failed', 'CI vermelho', 'aaaaaaaa · lint · já dispensado pelo usuário']);
  assert.equal(ciWaiverEvent(doc).state, 'waived');
});

test('a UI check that breaks reports its end', (t) => {
  const { root, dir } = fixture(t);
  fs.mkdirSync(path.join(dir, 'ui/drive'), { recursive: true });
  writeJson(path.join(dir, 'ui/drive/a.spec.json'), { screen: 'a', base_url: 'https://example.com', steps: [] });
  const r = cli('ui-acceptance.mjs', 'drive', '--all', '--root', root, '--out', dir, '--dir', dir);
  assert.equal(r.status, 1, r.stderr);
  assert.ok(texts(dir).includes('A conferência das telas parou com erro'), texts(dir).join('\n'));
});

test('while a worktree runs its tests the page says so and other writers keep working', async (t) => {
  const { root, dir } = fixture(t);
  const git = (...a) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: root }).status, 0, a.join(' '));
  git('init', '-q', '-b', 'main'); git('add', 'spec.md'); git('commit', '-qm', 'base'); git('checkout', '-qb', 'feature/x');
  const go = path.join(root, '..', `${path.basename(root)}-go`), up = `${go}-up`;
  t.after(() => { for (const f of [go, up]) fs.rmSync(f, { force: true }); });
  const child = spawn(process.execPath, [path.join(SCRIPTS, 'worktrees.mjs'), 'add', '--root', root, '--count', '1', '--into', 'feature/x', '--out', dir,
    '--test-cmd', `touch '${up}'; n=0; while [ ! -f '${go}' ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; child.stderr.on('data', (c) => { err += c; });
  const exit = new Promise((resolve) => child.on('exit', resolve));
  for (const until = Date.now() + 20000; !fs.existsSync(up) && Date.now() < until;) await new Promise((r) => setTimeout(r, 50));
  assert.match(html(dir).split('Últimos acontecimentos')[0], /Criando worktrees e rodando os testes/);
  withPackLock(dir, () => {}); // sem espera: o lock do pack está livre durante a suíte
  updateTask(dir, { id: 'T-001', expected_version: 0, patch: { status: 'IN_PROGRESS' } });
  fs.writeFileSync(go, '');
  assert.equal(await exit, 0, err);
  assert.match(texts(dir).at(-1), /Worktrees criadas/);
  assert.doesNotMatch(html(dir).split('Últimos acontecimentos')[0], /Criando worktrees/);
  git('add', '.gitignore'); git('commit', '-qm', 'ignore');
  const merged = cli('worktrees.mjs', 'merge', '--root', root, '--index', '1', '--out', dir);
  assert.equal(merged.status, 0, merged.stderr);
  assert.equal(texts(dir).at(-1), 'Worktree 1 integrada, sem comando de teste configurado');
});

test('the score waits for the page being rebuilt and tells a busy pack from a refusal', (t) => {
  const { dir } = fixture(t);
  const hold = spawn(process.execPath, ['--input-type=module', '-e', `import { withPackLock } from ${JSON.stringify(new URL('../state-io.mjs', import.meta.url).href)}; withPackLock(${JSON.stringify(dir)}, () => { console.log('ok'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); });`], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => hold.stdout.once('data', () => {
    try {
      const r = cli('score.mjs', '--dir', dir);
      assert.equal(r.status, 1);
      assert.equal(JSON.parse(r.stdout).closable, false);
      resolve();
    } catch (e) { reject(e); }
  }));
});

test('a closed pack is not rewritten by later commands', (t) => {
  const { dir } = fixture(t);
  const meta = readJson(path.join(dir, 'run-meta.json'));
  writeJson(path.join(dir, 'run-meta.json'), { ...meta, status: 'closed' });
  const before = html(dir);
  publishEvent(dir, { kind: 'worktree', state: 'done', text: 'Worktrees removidas' });
  assert.equal(html(dir), before);
});

test('a commit made while the integration tests run is neither lost nor reported as integrated', (t) => {
  const { root, dir } = fixture(t);
  const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git(root, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(root, '.gitignore'), '.worktrees/\n');
  git(root, 'add', 'spec.md', '.gitignore'); git(root, 'commit', '-qm', 'base'); git(root, 'checkout', '-qb', 'feature/x');
  const save = (second) => writeJson(path.join(dir, 'TASKS.json'), { tasks: [{ id: 'T-001', title: 'a', status: 'DONE', worktree: 1 }, { id: 'T-002', title: 'b', status: second, worktree: 1 }] });
  save('IN_PROGRESS');
  const wt = (...a) => cli('worktrees.mjs', ...a, '--root', root, '--out', dir);
  assert.equal(wt('add', '--count', '1', '--into', 'feature/x').status, 0);
  const slice = readJson(path.join(dir, 'worktrees.json')).slices[0].dir;
  fs.writeFileSync(path.join(slice, 'a.txt'), 'a'); git(slice, 'add', '.'); git(slice, 'commit', '-qm', 'T-001');
  // O "executor" termina a segunda task enquanto a suíte roda na raiz.
  const script = path.join(root, '..', `${path.basename(root)}-suite.mjs`);
  t.after(() => fs.rmSync(script, { force: true }));
  fs.writeFileSync(script, `import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
    const slice = ${JSON.stringify(slice)}, tasks = ${JSON.stringify(path.join(dir, 'TASKS.json'))};
    if (fs.realpathSync(process.cwd()) === fs.realpathSync(${JSON.stringify(root)}) && !fs.existsSync(slice + '/b.txt')) {
      fs.writeFileSync(slice + '/b.txt', 'b');
      const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: slice });
      git('add', '.'); git('commit', '-qm', 'T-002');
      const doc = JSON.parse(fs.readFileSync(tasks)); doc.tasks[1].status = 'DONE'; fs.writeFileSync(tasks, JSON.stringify(doc));
    }`);
  const first = wt('merge', '--index', '1', '--test-cmd', `node '${script}'`);
  assert.equal(first.status, 0, first.stderr);
  const row = () => readJson(path.join(dir, 'worktrees.json')).slices[0];
  assert.deepEqual([row().merged, row().partial_merge, fs.existsSync(slice)], [false, true, true]);
  assert.match(texts(dir).at(-1), /integrada em parte, com testes passando: há commits novos a integrar/);
  const second = wt('merge', '--index', '1', '--test-cmd', `node '${script}'`);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual([row().merged, row().removed, fs.existsSync(path.join(root, 'b.txt'))], [true, true, true]);
});

test('a worktree command refused because another one is running does not end it on the page', (t) => {
  const { root, dir } = fixture(t);
  publishEvent(dir, { kind: 'worktree', state: 'started', id: 'sync-1', text: 'Atualizando a worktree 1' });
  const lock = path.join(dir, '.worktrees-lock');
  fs.mkdirSync(lock); writeJson(path.join(lock, 'owner-x.json'), { pid: process.pid, token: 'x' });
  const r = cli('worktrees.mjs', 'sync', '--index', '1', '--root', root, '--out', dir);
  assert.equal(r.status, 1); assert.match(r.stderr, /worktrees writer busy/);
  assert.equal(texts(dir).at(-1), 'Atualizando a worktree 1');
});

test('stamped results describe what the verifier would accept', () => {
  const said = (file, doc) => { const e = resultEvent(file, doc); return [e.state, e.text]; };
  assert.deepEqual(said('tests.json', { ok: true, failed: 0, total: 12 }), ['done', 'Suíte de testes passou: 12 executados, 0 falharam']);
  assert.deepEqual(said('tests.json', { ok: true, passed: 12 }), ['blocked', 'Suíte de testes: resultado incompleto']);
  assert.deepEqual(said('immutability.json', { green: true, failed: 2 }), ['failed', 'Testes de contrato: falharam']);
  assert.deepEqual(said('immutability.json', { green: true, tests: ['a'] }), ['done', 'Testes de contrato: nada que existia mudou']);
});

test('the event command refuses a closed pack', (t) => {
  const { dir } = fixture(t);
  writeJson(path.join(dir, 'run-meta.json'), { ...readJson(path.join(dir, 'run-meta.json')), status: 'closed' });
  const before = [html(dir), fs.readFileSync(path.join(dir, EVENTS_FILE), 'utf8')];
  assert.equal(cli('run-meta.mjs', 'event', '--dir', dir, '--kind', 'run', '--state', 'done', '--text', 'x').status, 1);
  assert.deepEqual([html(dir), fs.readFileSync(path.join(dir, EVENTS_FILE), 'utf8')], before);
});
