import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { artifactIdentity, captureEvidence, readJson, writeJson } from '../state-io.mjs';
import { buildReport } from '../build-report.mjs';
import { scorePack } from '../score.mjs';
import { aggregateVerdict } from '../hooks.mjs';
import { completePack } from './helpers/complete-pack.mjs';

const hooksCli = fileURLToPath(new URL('../hooks.mjs', import.meta.url));
const proof = (extra) => ({ command: 't', output: 'x', ...extra });

function pack(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-false-green-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const defaults = {
    'TASKS.json': { tasks: [{ id: 'T-1', title: 'x', status: 'DONE', red_green: true, tests_added: 1, red: proof({ ok: false }), green: proof({ ok: true }) }] },
    'immutability.json': { green: true, tests: ['contrato'] },
    'worktrees.json': { skipped: true },
    'coverage.json': { pct: 99, floor: 90, tool: 'fixture' },
    ...Object.fromEntries(['standards', 'spec', 'correctness'].map((a) => [`reviews/${a}.json`, { axis: a, verdict: 'APPROVE', findings: [] }])),
  };
  for (const [name, doc] of Object.entries({ ...defaults, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeJson(path.join(dir, name), doc);
  }
  return completePack(dir);
}

test('pack completo de referência fecha', (t) => {
  const s = scorePack(pack(t));
  assert.deepEqual([s.closable, s.blockers], [true, []]);
});

test('suíte sem teste executado, sem contagem ou com contagem impossível não fecha', (t) => {
  for (const counts of [{ passed: 0, total: 0 }, { total: 3, skipped: 3 }, {}, { passed: 5, total: 2 }, { passed: 1, total: 1, failed: 1 }]) {
    const s = scorePack(pack(t, { 'tests.json': { cmd: 't', ok: true, failed: 0, ...counts } }));
    assert.equal(s.closable, false, JSON.stringify(counts));
    assert.match(s.blockers.map((b) => b.reason).join(), /without executed tests/);
  }
});

test('GREEN reprovado e contrato vermelho não valem como prova', (t) => {
  const task = (red, green) => ({ 'TASKS.json': { tasks: [{ id: 'T-1', title: 'x', status: 'DONE', red_green: true, tests_added: 1, red: proof(red), green: proof(green) }] } });
  const failed = (files) => scorePack(pack(t, files)).gates.filter((g) => !g.ok).map((g) => g.id);
  const bad = [[{ ok: false }, { ok: false }], [{ ok: false }, {}], [{}, { ok: true }], [{ ok: true }, { ok: true }], [{ ok: false }, { ok: true, exit_code: 1 }], [{ ok: false }, { ok: true, failed: 1 }]];
  for (const [red, green] of bad) assert.deepEqual(failed(task(red, green)), ['red-green'], JSON.stringify([red, green]));
  assert.deepEqual(failed(task({ exit_code: 1 }, { exit_code: 0 })), []);
  for (const extra of [{ tests: ['a', { name: 'b', green: false }] }, { tests: ['a'], failed: 2 }, { tests: [{ name: 'a', status: 'failed' }] }])
    assert.deepEqual(failed({ 'immutability.json': { green: true, ...extra } }), ['immutability'], JSON.stringify(extra));
});

test('hook semântico sem revisão bloqueia; só o usuário libera, e só aquela lacuna', (t) => {
  for (const hook of ['security', 'arch-alignment', 'reinvention', 'performance', 'overengineering'])
    for (const verdict of ['OPEN', 'SKIP']) {
      const s = scorePack(pack(t, { [`hooks/${hook}.json`]: { hook, verdict, summary: 'agente não executou', findings: [] } }));
      assert.equal(s.closable, false, `${hook} ${verdict}`);
      assert.match(s.blockers.map((b) => b.reason).join(), new RegExp(`${hook}=${verdict}`));
    }
  const open = { hook: 'security', verdict: 'OPEN', summary: 'agente não executou', findings: [] };
  const dir = pack(t, { 'hooks/security.json': open });
  const waive = (...args) => spawnSync(process.execPath, [hooksCli, 'waive', '--dir', dir, '--finding', '@verdict', '--reason', 'decisão do usuário', ...args], { encoding: 'utf8' });
  assert.notEqual(waive('--hook', 'performance').status, 0, 'hook aprovado não tem lacuna a liberar');
  assert.equal(waive('--hook', 'security').status, 0);
  assert.equal(aggregateVerdict(dir).verdict, 'PASS');
  writeJson(path.join(dir, 'hooks/security.json'), { ...readJson(path.join(dir, 'hooks/security.json')), summary: 'outro motivo' });
  assert.equal(aggregateVerdict(dir).verdict, 'FAIL');
});

test('waive de todos os achados não dispensa a revisão que não aconteceu', (t) => {
  const finding = { id: 'S-1', severity: 'low', title: 'x', status: 'open' };
  const dir = pack(t, { 'hooks/security.json': { hook: 'security', verdict: 'OPEN', findings: [finding] } });
  assert.equal(spawnSync(process.execPath, [hooksCli, 'waive', '--dir', dir, '--hook', 'security', '--finding', '*', '--reason', 'aceito']).status, 0);
  assert.equal(aggregateVerdict(dir).verdict, 'FAIL');
});

test('pack selado pela regra antiga continua fechado no score e no relatório; sem selo, não', (t) => {
  const dir = pack(t, {
    'TASKS.json': { tasks: [{ id: 'T-1', title: 'x', status: 'DONE', red_green: true, tests_added: 1, red: proof(), green: proof({ ok: false }) }] },
    'tests.json': { cmd: 't', ok: true, failed: 0 },
    'immutability.json': { green: true, tests: [{ name: 'a', green: false }] },
    'hooks/security.json': { hook: 'security', verdict: 'OPEN', findings: [] },
  });
  for (const f of ['reviews/final.json', 'reviews/final-scope.json']) fs.rmSync(path.join(dir, f));
  assert.equal(scorePack(dir, { historical: true }).closable, false);
  const metaFile = path.join(dir, 'run-meta.json');
  writeJson(metaFile, { ...readJson(metaFile), status: 'closed' });
  writeJson(path.join(dir, 'closure.json'), { run_id: 'fixture-run', closable: true, at: '2026-10-01T00:00:00Z', evidence: captureEvidence(dir), artifact_hash: artifactIdentity(dir) });
  const s = scorePack(dir, { historical: true });
  assert.deepEqual([s.closable, s.score, s.blockers], [true, 10, []]);
  const { html } = buildReport(dir);
  assert.match(html, /Run fechada/);
  assert.doesNotMatch(html, /Fechada sem selo válido/);
});

test('registry fora do ar continua sem bloquear, e pack fechado mantém a regra antiga', (t) => {
  assert.equal(scorePack(pack(t, { 'hooks/deps-freshness.json': { hook: 'deps-freshness', verdict: 'OPEN', findings: [] } })).closable, true);
  const dir = pack(t, { 'hooks/security.json': { hook: 'security', verdict: 'OPEN', findings: [] } });
  assert.deepEqual([aggregateVerdict(dir).verdict, aggregateVerdict(dir, { sealed: true }).verdict], ['FAIL', 'PASS']);
});
