// A página não pode ser mais otimista nem mais pessimista que o verificador.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildReport } from '../build-report.mjs';
import { closeRun } from '../run-meta.mjs';
import { readJson, writeJson } from '../state-io.mjs';
import { findingFingerprint } from '../hooks.mjs';
import { loadPack } from '../report/load-pack.mjs';
import { headline, now, requirements, settled } from '../report/now.mjs';
import { tasks as tasksPanel } from '../report/details.mjs';
import { inline, renderMarkdown } from '../report/markdown.mjs';
import { completePack } from './helpers/complete-pack.mjs';

const proof = (ok) => ({ command: 't', output: 'x', ok });
const task = (extra) => ({ id: 'T-1', title: 'x', status: 'DONE', red_green: true, tests_added: 1, red: proof(false), green: proof(true), authors: [{ agent: 'Bigorna-1', llm: 'Claude' }], ...extra });
const review = (axis, extra) => ({ axis, verdict: 'APPROVE', findings: [], ...extra });

function pack(t, files = {}, after = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-truth-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const defaults = {
    'TASKS.json': { tasks: [task()] },
    'immutability.json': { green: true, tests: ['contrato'] },
    'worktrees.json': { skipped: true },
    'coverage.json': { pct: 99, floor: 90, tool: 'fixture' },
    ...Object.fromEntries(['standards', 'spec', 'correctness'].map((a) => [`reviews/${a}.json`, review(a)])),
  };
  for (const [name, doc] of Object.entries({ ...defaults, ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeJson(path.join(dir, name), doc);
  }
  completePack(dir);
  after(dir);
  return dir;
}
const edit = (file, change) => (dir) => {
  const f = path.join(dir, file);
  writeJson(f, { ...readJson(f, {}), ...change });
};
const drop = (file) => (dir) => fs.rmSync(path.join(dir, file));
const row = (p, id) => requirements(p).find((r) => r.id === id);

const REFUSED = {
  'mapa de arquitetura pendente': ['preparo', { 'hooks/arch-map.json': { source: 'pending' } }],
  'spec em rascunho': ['preparo', { 'run-meta.json': { spec_status: 'draft' } }],
  'dependência inexistente': ['preparo', { 'TASKS.json': { tasks: [task({ depends_on: ['T-9'] })] } }],
  'task sem prova': ['tasks', { 'TASKS.json': { tasks: [task({ green: proof(false) })] } }],
  'suíte sem falhas declaradas': ['testes', { 'tests.json': { cmd: 't', ok: true, passed: 12 } }],
  'suíte sem comando': ['testes', { 'tests.json': { ok: true, passed: 12, failed: 0, total: 12 } }],
  'cobertura impossível': ['cobertura', { 'coverage.json': { pct: 150, floor: 90, tool: 'x' } }],
  'contrato com falha': ['contratos', { 'immutability.json': { green: true, failed: 2, tests: ['a'] } }],
  'contrato sem teste': ['contratos', { 'immutability.json': { green: true, tests: [] } }],
  'achado médio aberto em revisão aprovada': ['revisoes', { 'reviews/standards.json': review('standards', { findings: [{ id: 'S-1', severity: 'medium', title: 'ACHADO-MEDIO', status: 'open' }] }) }],
  'hook sem conclusão': ['hooks', { 'hooks/security.json': { hook: 'security', verdict: 'OPEN', findings: [] } }],
  'escopo de UI sem carimbo': ['ui', {}, edit('hooks/ui-scope.json', { nota: 'alterado' })],
  'escopo de UI desconhecido': ['ui', { 'hooks/ui-scope.json': { ui_touched: null } }],
  'UI desligada sem dispensa no escopo': ['ui', { 'run-meta.json': { ui_drive: 'off' }, 'hooks/ui-scope.json': { ui_touched: true }, 'hooks/ui-acceptance.json': { hook: 'ui-acceptance', verdict: 'OPEN', findings: [] } }],
  'aceitação de UI malformada': ['ui', { 'hooks/ui-scope.json': { ui_touched: true }, 'hooks/ui-acceptance.json': { hook: 'ui-acceptance', verdict: 'APPROVE' } }],
  'gate do projeto pendente': ['gates', { 'project-gates.json': { gates: [{ name: 'GATE-LINT', status: 'OPEN' }] } }],
  'controle do projeto não conciliado': ['gates', {}, drop('tracking.json')],
  'revisão final ausente': ['final', {}, drop('reviews/final.json')],
  'testes de antes da última mudança': ['testes', {}, edit('tests.json', { evidence: { run_id: 'outra' } })],
};
for (const [name, [id, files, after]] of Object.entries(REFUSED))
  test(`o que impede o fechamento aparece na primeira tela: ${name}`, (t) => {
    const p = loadPack(pack(t, files, after));
    assert.equal(p.score.closable, false, 'o cenário precisa impedir o fechamento');
    assert.equal(settled(row(p, id)), false, JSON.stringify(row(p, id)));
    assert.doesNotMatch(now(p), /nada pendente/);
  });

const ACCEPTED = {
  'pack completo': {},
  'suíte com total e sem aprovados': { 'tests.json': { cmd: 't', ok: true, failed: 0, total: 12 } },
  'UI desligada com dispensa no escopo': { 'run-meta.json': { ui_drive: 'off' }, 'hooks/ui-scope.json': { ui_touched: true, bypass: true } },
  'achado baixo que não será corrigido': { 'reviews/spec.json': review('spec', { findings: [{ id: 'S-1', severity: 'low', title: 'nome', status: 'wontfix', reason: 'convenção' }] }) },
};
for (const [name, files] of Object.entries(ACCEPTED))
  test(`o que o verificador aceita não vira pendência: ${name}`, (t) => {
    const p = loadPack(pack(t, files));
    assert.deepEqual(p.score.blockers, []);
    assert.deepEqual(requirements(p).filter((r) => !settled(r)), []);
    assert.match(now(p), /nada pendente/);
    assert.doesNotMatch(now(p), /Precisa de atenção/);
    assert.equal(headline(p)[1], 'Pronta para fechar');
  });

test('sem tasks, o preparo não aparece pronto', (t) => {
  const p = loadPack(pack(t, { 'TASKS.json': { tasks: [] } }));
  assert.deepEqual([row(p, 'preparo').state, row(p, 'preparo').text], ['run', 'falta o plano']);
});

test('achado médio aberto e gate pendente são citados pelo nome na primeira tela', (t) => {
  const p = loadPack(pack(t, { 'reviews/standards.json': REFUSED['achado médio aberto em revisão aprovada'][1]['reviews/standards.json'], 'project-gates.json': { gates: [{ name: 'GATE-LINT', status: 'OPEN' }] } }));
  assert.match(now(p), /ACHADO-MEDIO/);
  assert.match(now(p), /GATE-LINT/);
});

test('achado de hook dispensado pelo usuário não é alerta', (t) => {
  const finding = { id: 'SEC-1', severity: 'high', title: 'Token no log', status: 'open', file: 'a.mjs' };
  const hook = { hook: 'security', verdict: 'REJECT', findings: [finding] };
  const waivers = { waivers: [{ hook: 'security', finding: 'SEC-1', fingerprint: findingFingerprint('security', finding), reason: 'aceito', at: new Date().toISOString() }] };
  assert.match(now(loadPack(pack(t, { 'hooks/security.json': hook }))), /Precisa de atenção[\s\S]*Token no log/);
  const p = loadPack(pack(t, { 'hooks/security.json': hook, 'hooks/waivers.json': waivers }));
  assert.equal(p.score.closable, true);
  assert.doesNotMatch(now(p), /Precisa de atenção/);
});

test('etapa registrada como falha aparece no título e na atenção, com o motivo', (t) => {
  const p = loadPack(pack(t, { 'run-meta.json': { steps: { worktrees: { status: 'failed', note: 'conflito ao integrar a fatia 2' } } }, 'TASKS.json': { tasks: [task({ status: 'IN_PROGRESS' })] } }));
  assert.deepEqual(headline(p).slice(0, 2), ['bad', 'Com problema: worktrees']);
  assert.match(now(p), /Precisa de atenção[\s\S]*conflito ao integrar a fatia 2/);
});

test('dispensa de CI vale para o commit dispensado, e o fechamento conserva a decisão do usuário', (t) => {
  const p = loadPack(pack(t));
  p.score.ci = { ok: false, required: true, status: 'failure', waiver: { reason: 'aceitou' }, reasons: ['CI conferido sobre outro commit'] };
  p.score.blockers = [{ step: 'ci', reason: 'CI conferido sobre outro commit' }];
  assert.deepEqual([row(p, 'ci').state, row(p, 'ci').text], ['stale', 'CI conferido sobre outro commit']);
  const dir = pack(t, { 'run-meta.json': { ci: { push: false, reason: 'usuário pediu sem push' } } });
  closeRun(dir);
  const closed = loadPack(dir);
  assert.equal(closed.sealed, true);
  assert.match(row(closed, 'ci').text, /decisão do usuário: usuário pediu sem push/);
});

test('trabalhos em paralelo começam e terminam cada um por si', (t) => {
  const p = loadPack(pack(t));
  const at = (s) => new Date(Date.parse(p.generatedAt) - 60_000 + s * 1000).toISOString();
  const ev = (s, kind, state, text, id) => ({ at: at(s), kind, state, text, id });
  p.events = [ev(1, 'tests', 'started', 'Testes da worktree 1', 'wt-1'), ev(2, 'tests', 'started', 'Testes da worktree 2', 'wt-2'), ev(3, 'tests', 'info', 'Código congelado')];
  const doing = () => now(p).split('Últimos acontecimentos')[0];
  assert.match(doing(), /worktree 1[\s\S]*worktree 2/);
  p.events.push(ev(4, 'tests', 'done', 'Worktree 1 passou', 'wt-1'));
  assert.doesNotMatch(doing(), /Testes da worktree 1/);
  assert.match(doing(), /Testes da worktree 2/);
  p.events = [ev(1, 'review', 'started', 'Revisão anunciada sem id'), ev(2, 'review', 'done', 'Revisão de Spec: aprovou', 'spec')];
  assert.doesNotMatch(doing(), /Revisão anunciada/);
  for (const id of [undefined, 'suite']) {
    p.events = [ev(1, 'tests', 'started', 'Suíte final rodando', id), ev(2, 'tests', 'done', 'Testes de contrato', 'contratos')];
    assert.match(doing(), /Suíte final rodando/);
    p.events.push(ev(3, 'tests', 'done', 'Suíte passou'));
    assert.doesNotMatch(doing(), /Suíte final rodando/);
  }
});

test('prova da task diz em texto o que aconteceu', (t) => {
  const panel = (extra) => tasksPanel(loadPack(pack(t, { 'TASKS.json': { tasks: [task(extra)] } })));
  assert.match(panel({}), /Antes: falhou, como esperado[\s\S]*Depois: passou/);
  assert.match(panel({ red: proof(true), green: proof(false) }), /Antes: passou, mas deveria falhar[\s\S]*Depois: falhou/);
  assert.match(panel({ green: { command: 't', output: 'x' } }), /ico todo"[^>]*><\/span> <strong>Depois: sem resultado registrado/);
  assert.match(panel({ validation: 'check', kind: 'docs', validation_reason: 'texto', checks: [proof(false)] }), /Checagem 1: falhou/);
});

test('link perigoso ou sem destino não vira link', (t) => {
  for (const url of ['javascript:alert(1', '\u0001javascript:alert%281%29', 'java\u0000script:x', 'data:text/html,x']) assert.doesNotMatch(inline(`[k](${url})`), /<a /, JSON.stringify(url));
  assert.match(inline('[k](https://x.y/z)'), /<a href="https:\/\/x\.y\/z"/);
  const doc = renderMarkdown('## Requisitos\n\n## Não fazer\n\n> veja [lista](#requisitos), [não](#não-fazer) e [nada](#sumiu)', { idPrefix: 'sdd-' }).html;
  assert.match(doc, /<a href="#sdd-requisitos">lista<\/a>, <a href="#sdd-nao-fazer">não<\/a> e nada/);
  const p = loadPack(pack(t, { 'TASKS.json': { tasks: [task({ depends_on: ['T-9'] })] } }));
  p.events = [{ at: p.generatedAt, kind: 'task', state: 'info', task: 'T-9', text: 'some' }, { at: p.generatedAt, kind: 'task', state: 'info', task: 'T-1', text: 'segui o [RFC](https://x.y/rfc) aqui' }];
  assert.doesNotMatch(now(p) + tasksPanel(p), /#task-T-9/);
  assert.match(now(p), /<a href="#task-T-1">segui o RFC aqui<\/a>/);
});

test('todo bloco que abre tem id fixo e único, para continuar aberto depois da recarga', (t) => {
  const files = Array.from({ length: 12 }, (_, i) => `src/${i}.mjs`);
  const dir = pack(t, {
    'TASKS.json': { tasks: [task({ files })] }, 'payloads.json': [{ name: 'criar', request: { a: 1 }, response: { b: 2 } }, { name: 'cancelar', request: { a: 1 }, response: {} }],
  }, (d) => fs.writeFileSync(path.join(d, 'flow.mmd'), 'graph TD; A-->B'));
  const { html } = buildReport(dir);
  assert.deepEqual(html.match(/<details(?![^>]*\bid=)[^>]*>/g), null);
  const ids = [...html.split('<script>')[0].matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, ids.filter((x, i) => ids.indexOf(x) !== i).join());
  assert.match(html, /id="task-T-1-files"/);
  assert.match(html, /id="payload-2"/);
});

test('dois relatórios na mesma pasta não avisam um pelo outro', (t) => {
  const dir = pack(t), out = path.join(dir, 'saida');
  fs.mkdirSync(out);
  for (const n of ['a', 'b']) {
    const { html } = buildReport(dir, { out: path.join(out, `${n}.html`) });
    assert.match(html, new RegExp(`data-version-file="${n}\\.version\\.js"`));
  }
  assert.deepEqual(fs.readdirSync(out).sort(), ['a.html', 'a.version.js', 'b.html', 'b.version.js']);
});
