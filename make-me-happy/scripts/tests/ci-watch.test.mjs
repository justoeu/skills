import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chooseCi, fetchChecks, summarize, waiveCi, watchCi } from '../ci-watch.mjs';
import { ciStatus, parseRemote, readDelivery } from '../ci-gate.mjs';
import { captureEvidence, readJson } from '../state-io.mjs';
import { initRun, stampFile } from '../run-meta.mjs';

const TOKEN = 'token-' + 'ficticio';
const cli = fileURLToPath(new URL('../ci-watch.mjs', import.meta.url));

/** Projeto com remoto em um Forgejo de mentira; `state.runs` é o que o servidor responde. */
async function setup(t, { workflows = true } = {}) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-ci-test-')));
  const state = { runs: [], statuses: [], auth: [], down: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    state.auth.push(req.headers.authorization);
    const send = (code, body) => { res.writeHead(code); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (state.down-- > 0) return send(502, {});
    if (req.headers.authorization !== `token ${TOKEN}`) return send(403, {});
    const p = url.pathname.replace('/api/v1/repos/o/r', '');
    if (p === '/actions/runs') return send(200, { workflow_runs: state.runs.map((r, i) => ({ id: i + 1, workflow_id: 'ci.yml', trigger_event: 'push', html_url: `http://ci/${i + 1}`, commit_sha: url.searchParams.get('head_sha'), ...r })) });
    if (p.endsWith('/status')) return send(200, { statuses: state.statuses });
    if (p.endsWith('/jobs')) return send(200, [{ id: 7, name: 'testes', status: 'failure' }, { id: 8, name: 'lint', status: 'success' }]);
    if (p === '/actions/jobs/7/logs') return send(200, 'linha 1\nAssertionError: esperado 2');
    return send(404, {});
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(top, { recursive: true, force: true }); });
  const root = path.join(top, 'repo');
  fs.mkdirSync(root);
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const write = (f, body) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), body); };
  spawnSync('git', ['init', '-q', '--bare', path.join(top, 'bare')]);
  const address = `http://127.0.0.1:${server.address().port}/o/r.git`;
  git('init', '-q', '-b', 'feature/x');
  git('remote', 'add', 'origin', address);
  git('config', `url.${path.join(top, 'bare')}.insteadOf`, address);
  write('spec.md', 'x');
  write('a.mjs', 'export const a = 1;\n');
  if (workflows) write('.forgejo/workflows/ci.yml', 'on: push\n');
  const { dir } = initRun(root, { spec: 'spec.md' });
  const push = () => { git('add', '-A', '--', '.', ':(exclude)docs/impl'); git('commit', '-qm', 'x', '--allow-empty'); git('push', '-q', 'origin', 'HEAD'); };
  process.env.FORGEJO_TOKEN = TOKEN;
  t.after(() => { delete process.env.FORGEJO_TOKEN; });
  const watch = (o) => watchCi(dir, { seconds: 1, interval: 0.02, grace: 0, ...o });
  const gate = () => ciStatus(dir, captureEvidence(dir));
  return { root, dir, git, write, push, watch, gate, state };
}

test('o gate exige a escolha, o push e o CI verde do código atual', async (t) => {
  const s = await setup(t);
  assert.match(s.gate().reasons.join(), /pergunte ao usuário/);
  chooseCi(s.dir, { push: 'yes' });
  assert.match(s.gate().reasons.join(), /faça push/);
  await assert.rejects(s.watch(), /entre na branch/);
  s.push();
  s.git('commit', '-qm', 'local', '--allow-empty');
  await assert.rejects(s.watch(), /faça push antes/);
  s.push();
  s.state.runs = [{ status: 'running' }];
  setTimeout(() => { s.state.runs = [{ status: 'success' }]; }, 150);
  const doc = await s.watch();
  assert.equal(doc.status, 'success');
  assert.equal(s.gate().ok, true);
  for (const f of ['ci.json', path.join(s.dir, 'ci.json')]) assert.throws(() => stampFile(s.dir, f, captureEvidence(s.dir)), /ci-watch/);
  s.write('a.mjs', 'export const a = 2;\n');
  assert.match(s.gate().reasons.join(), /outro código/);
  await assert.rejects(s.watch(), /sem commit/);
  assert.ok(!JSON.stringify(readJson(path.join(s.dir, 'run-meta.json'))).includes(TOKEN));
});

test('vermelho traz o job e o log, bloqueia, e só a decisão do usuário dispensa', async (t) => {
  const s = await setup(t);
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  s.state.runs = [{ status: 'failure' }, { workflow_id: 'outro.yml', status: 'running' }];
  const doc = await s.watch();
  assert.equal(doc.status, 'failure');
  assert.match(doc.failed[0].name, /ci\.yml.*testes/);
  assert.match(fs.readFileSync(doc.failed[0].log, 'utf8'), /AssertionError/);
  assert.match(s.gate().reasons.join(), /vermelho.*testes/);
  chooseCi(s.dir, { push: 'no', reason: 'mudei de ideia' });
  assert.equal(s.gate().ok, false, 'trocar a escolha não apaga o vermelho');
  waiveCi(s.dir, 'usuário aceitou: runner fora do ar');
  assert.equal(s.gate().ok, true);
  chooseCi(s.dir, { push: 'yes' });
  s.write('a.mjs', 'export const a = 3;\n');
  s.push();
  assert.equal(s.gate().ok, false, 'a dispensa não vale para outro código');
  s.state.runs = [{ status: 'success' }];
  assert.deepEqual((await s.watch()).attempts.map((a) => a.status), ['failure']);
});

test('sem execução não é verde; pendente devolve o controle; queda do servidor é tolerada', async (t) => {
  const s = await setup(t);
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  assert.equal((await s.watch({ grace: 300, seconds: 0.1 })).status, 'pending');
  assert.equal((await s.watch()).status, 'missing');
  assert.match(s.gate().reasons.join(), /nenhuma execução/);
  s.state.runs = [{ status: 'waiting' }];
  assert.equal((await s.watch({ seconds: 0.1 })).status, 'pending');
  s.state.runs = [{ status: 'success' }];
  s.state.down = 2;
  assert.equal((await s.watch()).status, 'success');
  process.env.FORGEJO_TOKEN = 'errado';
  await assert.rejects(s.watch(), (e) => /recusou o acesso/.test(e.message) && !e.message.includes('errado'));
});

test('sem push combinado, sem remoto ou sem workflow, o gate diz por que não se aplica', async (t) => {
  const none = await setup(t, { workflows: false });
  assert.match(none.gate().reason, /sem workflow/);
  none.git('remote', 'remove', 'origin');
  assert.match(none.gate().reason, /sem remoto/);
  const s = await setup(t);
  assert.throws(() => chooseCi(s.dir, { push: 'no' }), /--reason/);
  chooseCi(s.dir, { push: 'no', reason: 'usuário vai enviar depois' });
  assert.deepEqual([s.gate().ok, s.gate().required], [true, false]);
});

test('--final confere o último push fora do pack, e o commit que só tem o pack herda o verde', async (t) => {
  const s = await setup(t);
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  s.state.runs = [{ status: 'success' }];
  await s.watch();
  const before = fs.readFileSync(path.join(s.dir, 'ci.json'), 'utf8');
  s.git('add', '-A');
  s.git('commit', '-qm', 'pack');
  s.git('push', '-q', 'origin', 'HEAD');
  s.state.runs = [];
  assert.match((await s.watch({ final: true })).note, /só o pack mudou/);
  s.state.runs = [{ status: 'failure' }];
  assert.equal((await s.watch({ final: true })).status, 'failure');
  const id = readJson(path.join(s.dir, 'run-meta.json')).run_id;
  assert.equal(readDelivery(s.root, id).status, 'failure');
  assert.equal(fs.readFileSync(path.join(s.dir, 'ci.json'), 'utf8'), before);
});

test('última execução vale: rerun, cancelada por outra mais nova e verificação externa', async () => {
  const api = (runs, statuses = []) => async (route) => (route.startsWith('/actions/runs') ? { workflow_runs: runs } : { statuses });
  const run = (id, status, o) => ({ id, workflow_id: 'ci.yml', trigger_event: 'push', commit_sha: 'abc', status, ...o });
  const of = async (...args) => summarize(await fetchChecks(api(...args), 'forgejo', 'abc'));
  assert.equal(await of([run(1, 'failure'), run(2, 'success')]), 'success');
  assert.equal(await of([run(1, 'cancelled'), run(2, 'success', { trigger_event: 'pull_request' })]), 'success');
  assert.equal(await of([run(1, 'cancelled')]), 'failure');
  assert.equal(await of([run(1, 'success', { commit_sha: 'outro' })]), 'missing');
  assert.equal(await of([run(1, 'skipped')]), 'missing');
  assert.equal(await of([run(1, 'success')], [{ context: 'sonar', status: 'failure' }]), 'failure');
  assert.equal(await of([run(1, 'success')], [{ context: 'ci', status: 'pending', target_url: '/o/r/actions/runs/1' }]), 'success');
  const gh = (o) => async (route) => {
    if (route.startsWith('/actions/runs')) return { workflow_runs: [{ id: 1, workflow_id: 9, event: 'push', name: 'CI', head_sha: 'abc', ...o }] };
    if (route.includes('check-runs')) return { check_runs: [{ name: 'opcional', app: { slug: 'github-actions' }, status: 'completed', conclusion: 'failure' }] };
    return { statuses: [] };
  };
  const github = async (o) => summarize(await fetchChecks(gh(o), 'github', 'abc'));
  assert.equal(await github({ status: 'completed', conclusion: 'success' }), 'success', 'job com continue-on-error não reprova o workflow');
  assert.equal(await github({ status: 'completed', conclusion: 'action_required' }), 'failure');
  assert.equal(await github({ status: 'in_progress', conclusion: null }), 'pending');
});

test('endereços de remoto e códigos de saída', async (t) => {
  assert.deepEqual(parseRemote('git@github.com:o/r.git'), { host: 'github.com', slug: 'o/r', forge: 'github', origin: 'https://github.com' });
  assert.equal(parseRemote('ssh://git@forge.example:2222/o/r.git').origin, 'https://forge.example');
  assert.equal(parseRemote('https://user:x@forge.example:8443/o/r').origin, 'https://forge.example:8443');
  assert.equal(parseRemote('/tmp/bare'), null);
  const s = await setup(t);
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  s.state.runs = [{ status: 'failure' }];
  const code = await new Promise((done) => {
    const p = spawn(process.execPath, [cli, 'watch', '--dir', s.dir, '--for', '1'], { env: { ...process.env, FORGEJO_TOKEN: TOKEN } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (c) => done([c, out]));
  });
  assert.equal(code[0], 1, code[1]);
  assert.ok(!code[1].includes(TOKEN));
});
