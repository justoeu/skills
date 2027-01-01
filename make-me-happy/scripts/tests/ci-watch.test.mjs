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
import { artifactIdentity, captureEvidence, readJson, writeJson } from '../state-io.mjs';
import { resumeState } from '../resume.mjs';
import { initRun, stampFile } from '../run-meta.mjs';

const TOKEN = 'token-' + 'ficticio';
const cli = fileURLToPath(new URL('../ci-watch.mjs', import.meta.url));

/** Projeto com remoto em um Forgejo de mentira; `state.runs` é o que o servidor responde. */
async function setup(t, { workflows = true, sub = '' } = {}) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-ci-test-')));
  const state = { runs: [], statuses: [], auth: [], down: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    state.auth.push(req.headers.authorization);
    const send = (code, body) => { res.writeHead(code); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (state.down-- > 0) return send(502, {});
    if (req.headers.authorization !== `token ${TOKEN}`) return send(403, {});
    const p = url.pathname.replace('/api/v1/repos/o/r', '');
    if (state.gone) return send(404, {});
    if (p === '') return send(200, {});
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
  write(path.join(sub, 'spec.md'), 'x');
  write('a.mjs', 'export const a = 1;\n');
  if (workflows) write('.forgejo/workflows/ci.yml', 'on: push\n');
  const { dir } = initRun(path.join(root, sub), { spec: 'spec.md' });
  const push = () => { git('add', '-A', '--', '.', ':(exclude)docs/impl'); git('commit', '-qm', 'x', '--allow-empty'); git('push', '-q', 'origin', 'HEAD'); };
  process.env.FORGEJO_TOKEN = TOKEN;
  t.after(() => { delete process.env.FORGEJO_TOKEN; });
  // Prazo folgado: com a máquina carregada, 1 s vencia antes da segunda consulta e o vigia devolvia "pending".
  const watch = (o) => watchCi(dir, { seconds: 30, interval: 0.02, grace: 0, settle: 0, busy: 1, ...o });
  const gate = () => ciStatus(dir, captureEvidence(dir));
  const seal = () => {
    const meta = path.join(dir, 'run-meta.json');
    writeJson(meta, { ...readJson(meta), status: 'closed', finished_at: '2026-12-01T00:00:00Z' });
    writeJson(path.join(dir, 'closure.json'), { run_id: readJson(meta).run_id, artifact_hash: artifactIdentity(dir), closable: true });
  };
  const sendPack = () => { git('add', '-A'); git('commit', '-qm', 'pack'); git('push', '-q', 'origin', 'HEAD'); };
  return { root, dir, git, write, push, watch, gate, state, seal, sendPack };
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
  assert.match(s.gate().reasons.join(), /outro commit/);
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
  assert.match(none.gate().reason, /sem CI configurado/);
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
  await assert.rejects(s.watch({ final: true }), /depois do close/);
  s.seal();
  await assert.rejects(s.watch({ final: true }), /sem commit/, 'o pack ainda não foi enviado');
  const before = fs.readFileSync(path.join(s.dir, 'ci.json'), 'utf8');
  s.sendPack();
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
    if (route.includes('check-runs')) return { check_runs: [{ name: 'opcional', details_url: 'https://github.com/o/r/actions/runs/1/job/5', status: 'completed', conclusion: 'failure' }] };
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

test('monorepo, remoto com outro nome e CI que não é Actions não escapam do gate', async (t) => {
  const mono = await setup(t, { sub: 'apps/web' });
  assert.match(mono.gate().reasons.join(), /pergunte ao usuário/);
  const s = await setup(t);
  s.git('remote', 'rename', 'origin', 'forja');
  assert.match(s.gate().reasons.join(), /pergunte ao usuário/);
  assert.throws(() => chooseCi(s.dir, { push: 'yes', remote: 'origim' }), /forja/);
  assert.equal(chooseCi(s.dir, { push: 'yes' }).remote, 'forja', 'o único remoto é adotado');
  assert.match(s.gate().reasons.join(), /faça push/);
  const other = await setup(t, { workflows: false });
  other.write('.woodpecker.yml', 'steps: []\n');
  assert.match(other.gate().reasons.join(), /pergunte ao usuário/);
  chooseCi(other.dir, { push: 'yes' });
  other.push();
  other.state.statuses = [{ context: 'woodpecker', status: 'failure' }];
  assert.equal((await other.watch()).status, 'failure');
});

test('push combinado em projeto sem CI termina sozinho, com ou sem acesso ao servidor', async (t) => {
  const s = await setup(t, { workflows: false });
  chooseCi(s.dir, { push: 'yes' });
  assert.equal(s.gate().ok, false);
  s.push();
  assert.equal((await s.watch()).status, 'not-required');
  assert.deepEqual([s.gate().ok, s.gate().required], [true, false]);
  delete process.env.FORGEJO_TOKEN;
  assert.match((await s.watch()).note, /não consultado/);
});

test('verificação externa ou só parte dos workflows não vale como CI verde', async (t) => {
  const s = await setup(t);
  s.write('.forgejo/workflows/pr.yml', 'on: pull_request\n');
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  s.state.statuses = [{ context: 'deploy', status: 'success' }];
  assert.equal((await s.watch()).status, 'missing');
  s.state.runs = [{ status: 'success' }];
  assert.equal((await s.watch({ grace: 300, seconds: 0.2 })).status, 'pending', 'pr.yml ainda pode aparecer');
  setTimeout(() => { s.state.runs.push({ workflow_id: 'pr.yml', trigger_event: 'pull_request', status: 'failure' }); }, 100);
  assert.equal((await s.watch({ grace: 300 })).status, 'failure');
  s.state.runs.pop();
  assert.deepEqual((await s.watch()).not_seen, ['pr.yml']);
});

test('novo commit pede nova conferência, mesmo com os mesmos arquivos', async (t) => {
  const s = await setup(t);
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  s.state.runs = [{ status: 'success' }];
  await s.watch();
  assert.equal(s.gate().ok, true);
  s.push();
  assert.match(s.gate().reasons.join(), /outro commit/);
});

test('sem acesso, o usuário pode dispensar; desistir do push depois do vermelho também tem saída', async (t) => {
  const s = await setup(t);
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  s.state.gone = true;
  await assert.rejects(s.watch(), /não encontrado.*permissão/);
  waiveCi(s.dir, 'usuário conferiu por fora');
  assert.deepEqual([s.gate().ok, s.gate().status], [true, 'unverified']);
  s.state.gone = false;
  s.state.runs = [{ status: 'failure' }];
  await s.watch();
  s.write('a.mjs', 'export const a = 9;\n');
  chooseCi(s.dir, { push: 'no', reason: 'usuário envia depois' });
  assert.match(s.gate().reasons.join(), /dispensar/);
  waiveCi(s.dir, 'usuário envia depois');
  s.git('commit', '-qam', 'correção');
  assert.equal(s.gate().ok, true);
  assert.ok(readJson(path.join(s.dir, 'ci.json')).attempts.some((a) => a.status === 'failure'), 'o vermelho continua registrado');
});

test('a dispensa do fechamento vale para o commit do pack, mas não para uma falha nova', async (t) => {
  const s = await setup(t);
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  s.state.runs = [{ status: 'failure' }];
  await s.watch();
  waiveCi(s.dir, 'usuário aceitou');
  s.seal();
  s.sendPack();
  const state = () => resumeState(s.root).historical_pack.delivery;
  assert.equal(state().status, 'not-checked');
  assert.match((await s.watch({ final: true })).waiver.reason, /aceitou/);
  assert.equal(state().status, 'waived');
  s.state.runs = [{ status: 'failure', workflow_id: 'outro.yml' }];
  s.git('commit', '-q', '--allow-empty', '-m', 'novo');
  assert.equal(state().status, 'stale', 'outro commit depois da conferência');
  s.git('push', '-q', 'origin', 'HEAD');
  assert.equal((await s.watch({ final: true })).waiver, undefined);
  assert.equal(state().status, 'failure');
  waiveCi(s.dir, 'usuário aceitou o novo', { final: true });
  assert.equal(state().status, 'waived');
});

test('o vigia espera o pack ficar livre, e o acesso não muda de servidor', async (t) => {
  const s = await setup(t);
  chooseCi(s.dir, { push: 'yes' });
  s.push();
  s.state.runs = [{ status: 'success' }];
  const lock = path.join(s.dir, '.writer-lock');
  writeJson(path.join(lock, 'owner-x.json'), { pid: process.pid, token: 'x' });
  setTimeout(() => fs.rmSync(lock, { recursive: true, force: true }), 300);
  assert.equal((await s.watch({ busy: 10 })).status, 'success');
  const meta = path.join(s.dir, 'run-meta.json');
  writeJson(meta, { ...readJson(meta), ci: { ...readJson(meta).ci, host: 'forja.example' } });
  const asked = s.state.auth.length;
  await assert.rejects(s.watch(), /combinado para forja\.example/);
  assert.equal(s.state.auth.length, asked, 'nada foi enviado');
});

test('execução pulada, de outra branch, desconhecida ou do Gitea é lida pelo que é', async () => {
  const of = async (runs, { statuses = [], checks = [], forge = 'forgejo' } = {}) => summarize(await fetchChecks(
    async (route) => (route.startsWith('/actions/runs') ? { workflow_runs: runs } : route.includes('check-runs') ? { check_runs: checks } : { statuses }), forge, 'abc', 'feature/x'));
  const gh = (id, conclusion, o) => ({ id, workflow_id: 1, name: 'CI', event: 'pull_request', head_branch: 'feature/x', head_sha: 'abc', status: 'completed', conclusion, html_url: `https://github.com/o/r/actions/runs/${id}`, ...o });
  const lint = gh(9, 'success', { workflow_id: 2, event: 'push' });
  assert.equal(await of([gh(1, 'failure'), gh(2, 'skipped'), lint], { forge: 'github' }), 'failure');
  assert.equal(await of([gh(1, 'cancelled', { event: 'push' }), gh(2, 'skipped'), lint], { forge: 'github' }), 'failure');
  assert.equal(await of([gh(1, 'failure', { event: 'push' }), gh(2, 'success', { event: 'push', head_branch: 'main' })], { forge: 'github' }), 'failure');
  assert.equal(await of([lint], { forge: 'github', checks: [{ name: 'test', details_url: 'https://github.com/o/r/actions/runs/77/job/1', status: 'completed', conclusion: 'failure' }] }), 'failure');
  const run = { id: 40, index_in_repo: 1, workflow_id: 'lint.yml', trigger_event: 'push', prettyref: 'feature/x', commit_sha: 'abc', status: 'success', html_url: 'https://f/o/r/actions/runs/1' };
  assert.equal(await of([run], { statuses: [{ context: 'test (pull_request_target)', status: 'failure', target_url: '/o/r/actions/runs/2/jobs/0' }] }), 'failure');
  assert.equal(await of([run], { statuses: [{ context: 'lint', status: 'pending', target_url: '/o/r/actions/runs/1/jobs/0' }] }), 'success');
  const gitea = (id, file, status, conclusion) => ({ id, path: `${file}@refs/heads/feature/x`, event: 'push', head_branch: 'feature/x', head_sha: 'abc', status, conclusion });
  assert.equal(await of([gitea(1, 'ci.yml', 'completed', 'success')]), 'success');
  assert.equal(await of([gitea(1, 'ci.yml', 'completed', 'failure'), gitea(2, 'lint.yml', 'completed', 'success')]), 'failure');
  assert.equal(await of([gitea(1, 'ci.yml', 'in_progress', null), gitea(2, 'lint.yml', 'completed', 'success')]), 'pending');
});
