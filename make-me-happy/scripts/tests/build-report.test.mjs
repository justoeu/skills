import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildReport } from '../build-report.mjs';
import { loadPack, normalizePayloads, coverageBreakdown } from '../report/load-pack.mjs';
import { renderMarkdown } from '../report/markdown.mjs';
import { recordStep } from '../run-meta.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'build-report.mjs');
const NOW = new Date('2026-10-01T12:00:00Z');
const PANELS = ['agora', 'tasks', 'qualidade', 'plano', 'historico'];

function makePack(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-report-'));
  for (const [rel, body] of Object.entries(files)) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}

function build(dir) {
  return buildReport(dir, { out: path.join(dir, 'out', 'report.html'), now: NOW });
}

/** Text of one tab panel, so assertions are scoped to the section they test. */
function panel(html, id) {
  const start = html.indexOf(`id="panel-${id}"`);
  assert.notEqual(start, -1, `panel ${id} missing`);
  const end = html.indexOf('role="tabpanel"', start + 20);
  return html.slice(start, end === -1 ? html.indexOf('</main>') : end);
}

/** Um bloco recolhível (q-testes, plan-flow…) até o próximo do mesmo nível. */
function block(html, id) {
  const start = html.indexOf(`<details class="sec" id="${id}"`);
  assert.notEqual(start, -1, `block ${id} missing`);
  const next = [html.indexOf('<details class="sec"', start + 20), html.indexOf('role="tabpanel"', start)].filter((n) => n > 0);
  return html.slice(start, next.length ? Math.min(...next) : undefined);
}

const FULL = {
  'run-meta.json': {
    app: 'Demo', branch: 'feat/demo', into: 'feature/demo', head: 'abc1234', kind: 'feature', loop: 'full',
    worktree_n: 2, spec: 'docs/spec.md', spec_status: 'confirmed', coverage_floor: 90, status: 'closed',
    test_cmd: 'npm test', started_at: '2026-10-01T08:00:00Z', finished_at: '2026-10-01T10:30:00Z',
    steps: {
      explore: { status: 'skipped', started_at: '2026-10-01T08:00:00Z', finished_at: '2026-10-01T08:00:00Z' },
      planner: { status: 'done', started_at: '2026-10-01T08:00:00Z', finished_at: '2026-10-01T08:20:00Z', note: '2 tasks' },
      worktrees: { status: 'done', started_at: '2026-10-01T08:20:00Z', finished_at: '2026-10-01T08:22:00Z' },
      implement: { status: 'done', started_at: '2026-10-01T08:22:00Z', finished_at: '2026-10-01T09:40:00Z' },
      immutability: { status: 'done', started_at: '2026-10-01T09:40:00Z', finished_at: '2026-10-01T09:50:00Z' },
      review: { status: 'done', started_at: '2026-10-01T09:50:00Z', finished_at: '2026-10-01T10:20:00Z' },
      score: { status: 'done', started_at: '2026-10-01T10:20:00Z', finished_at: '2026-10-01T10:21:00Z' },
      clean: { status: 'done', started_at: '2026-10-01T10:21:00Z', finished_at: '2026-10-01T10:22:00Z' },
      'project-gates': { status: 'in_progress', started_at: '2026-10-01T10:22:00Z' },
    },
  },
  'spec-summary.md': '# Demo spec\n\nGoal: cap ids.\n\n## Contracts\n\n| route | limit |\n|---|---|\n| `POST /x` | 200 |\n\n```json\n{"ids": [1]}\n```\n',
  'TASKS.json': {
    kind: 'feature',
    spec: 'docs/spec.md',
    tasks: [
      {
        id: 'T-001', title: 'Cap ids at 200', slice: 'jobs', worktree: 1, status: 'DONE', depends_on: [], refs: ['RF-01'],
        tests_added: 2, red_green: true, immutability: true,
        red: { ok: false, test: 'TestCapRejects201', file: 'jobs_test.go', command: 'go test -run TestCap', output_excerpt: 'expected 400, got 200', at: '2026-10-01T08:30:00Z' },
        green: { ok: true, command: 'go test -run TestCap', output_excerpt: 'ok jobs 0.41s', at: '2026-10-01T08:40:00Z' },
        reversal: { done: true, output_excerpt: 'reverted → FAIL expected 400' },
        tests: ['TestCapRejects201', 'TestCapAccepts200'],
        files: ['jobs.go', 'jobs_test.go'],
        commits: [{ sha: 'deadbeef01', message: 'fix(jobs): cap ids' }],
      },
      {
        id: 'T-002', title: 'Document the cap', slice: 'docs', worktree: 2, status: 'DONE', depends_on: ['T-001'], refs: [],
        tests_added: 1, red_green: true, immutability: false,
        red: { ok: false, command:'test docs', test: 'TestDocMentionsCap', output_excerpt: 'doc lacks "200"' },
        green: { ok: true, command:'test docs', output_excerpt: 'ok' },
        reversal: { done: false, note: 'pure addition' },
        tests: ['TestDocMentionsCap'], files: ['docs/api.md'], commits: [{ sha: 'cafebabe02', message: 'docs: cap' }],
      },
    ],
  },
  'flow.mmd': 'flowchart LR\n  A["client"] --> B["POST /x"]\n',
  'diagrams/T-001.mmd': 'sequenceDiagram\n  C->>S: POST /x\n',
  'payloads.json': [
    {
      name: 'over the cap', kind: 'http', method: 'POST', path: '/api/x', request: { ids: [1, 2] },
      responses: [{ status: 400, body: { error: 'validacao' } }, { status: 200, body: { deleted: 2 } }],
      notes: ['no DELETE'], tasks: ['T-001'],
    },
  ],
  'worktrees.json': { into: 'feature/demo', slices: [{ index: 1, branch: 'mmh/slice-1', merged: true, removed: true }, { index: 2, branch: 'mmh/slice-2', merged: true, removed: true }] },
  'immutability.json': {
    green: true, command: 'go test -run Contract',
    tests: [{ name: 'ContractShape#list', task: 'T-001', file: 'c_test.go', kind: 'golden', green: true }],
    tasks_covered: ['T-001'],
  },
  'tests.json': { cmd: 'npm test', ok: true, total: 120, passed: 118, failed: 0, skipped: 2, duration_s: 41.5, suites: [{ name: 'backend', passed: 80, failed: 0 }, { name: 'web', passed: 38, failed: 0 }], log: 'all green' },
  'coverage.json': { pct: 93.5, floor: 90, tool: 'c8', report: 'coverage/index.html', scope: 'diff', modules: [{ name: 'internal/jobs', pct: 97.1, covered: 34, total: 35 }, { name: 'web/src', pct: 88.2, covered: 15, total: 17 }] },
  'reviews/standards.md': '# Standards\n\nok\n\nVERDICT: APPROVE\n',
  'reviews/standards.json': { axis: 'standards', verdict: 'APPROVE', round: 1, summary: 'clean', findings: [], rounds: [{ round: 1, verdict: 'APPROVE', findings: [] }] },
  'reviews/spec.md': 'VERDICT: APPROVE\n',
  'reviews/spec.json': { axis: 'spec', verdict: 'APPROVE', round: 1, findings: [] },
  'reviews/correctness.md': '# Correctness\n\nround 2\n\nVERDICT: APPROVE\n',
  'reviews/correctness.json': {
    axis: 'correctness', verdict: 'APPROVE', round: 2, summary: 'fixed after round 1',
    findings: [{ id: 'C-1', severity: 'high', title: 'T-002 had no red test', file: 'docs_test.go', line: 12, status: 'fixed', round: 1, fixed_in_round: 2, fix: 'commit cafebabe02' }],
    rounds: [
      { round: 1, verdict: 'REJECT', at: '2026-10-01T10:00:00Z', findings: [{ id: 'C-1', severity: 'high', title: 'T-002 had no red test', status: 'open' }] },
      { round: 2, verdict: 'APPROVE', at: '2026-10-01T10:15:00Z', findings: [] },
    ],
  },
  'project-gates.json': { gates: [
    { name: 'security-review', source: 'CLAUDE.md §2', status: 'DONE', evidence: 'reviews/repo-security.md' },
    { name: 'docs i18n sweep', source: 'AGENTS.md', status: 'OPEN', evidence: 'not run' },
  ] },
};

test('empty pack: every section renders and says what is still missing', () => {
  const { html, warnings } = build(makePack({}));
  for (const id of PANELS) assert.match(html, new RegExp(`id="panel-${id}"`));
  assert.match(panel(html, 'tasks'), /ainda não registrado[\s\S]*TASKS\.json[\s\S]*planner/);
  for (const [id, file] of [['q-testes', 'tests.json'], ['q-cobertura', 'coverage.json'], ['q-contratos', 'immutability.json'], ['q-revisoes', 'reviews/standards.json'],
    ['q-revisoes', 'reviews/correctness.json'], ['q-gates', 'project-gates.json'], ['q-final', 'reviews/final.json'], ['plan-spec', 'spec-summary.md'], ['plan-flow', 'flow.mmd'], ['plan-payloads', 'payloads.json']])
    assert.ok(block(html, id).includes(file), `${id} names ${file}`);
  assert.ok(warnings.some((w) => w.file === 'run-meta.json'));
});

test('run in progress: the first screen says what is happening, what is stuck and what is missing', () => {
  const dir = makePack({
    'run-meta.json': { run_id: 'r1', app: 'Half', branch: 'feat/h', kind: 'feature', status: 'in_progress', next_step: 'review', steps: { implement: { status: 'in_progress', started_at: '2026-10-01T11:00:00Z' } } },
    'TASKS.json': { tasks: [
      { id: 'T-001', title: 'Only task', worktree: 1, status: 'IN_PROGRESS', version: 0, tests_added: 0, authors: [{ agent: 'Hermes', llm: 'GPT (Codex)' }] },
      { id: 'T-002', title: 'Stuck task', worktree: 2, status: 'BLOCKED', version: 0 },
      { id: 'T-003', title: 'Next task', worktree: 1, status: 'OPEN', version: 0 },
      { id: 'T-004', title: 'Waits for one', worktree: 1, status: 'OPEN', version: 0, depends_on: ['T-001'] },
    ] },
    'progress/T-001.json': { run_id: 'r1', id: 'T-001', task_version: 0, at: '2026-10-01T11:30:00Z', summary: 'Parser pronto', next: ['Rodar testes'] },
    'progress/T-002.json': { run_id: 'r1', id: 'T-002', task_version: 0, at: '2026-10-01T11:31:00Z', summary: 'Parada', blockers: ['Falta decidir o limite'] },
    'flow.mmd': 'flowchart LR\n  A --> B\n',
  });
  const { html } = build(dir);
  const now = panel(html, 'agora');
  assert.match(html, /0 de 4 tasks prontas, 1 em execução, 1 bloqueada/);
  assert.match(now, /Precisa de atenção[\s\S]*T-002 parada: Falta decidir o limite/);
  assert.match(now, /Acontecendo agora[\s\S]*Only task[\s\S]*Parser pronto[\s\S]*Hermes \(GPT \(Codex\)\)/);
  const queue = now.slice(now.indexOf('Próximas na fila'), now.indexOf('Últimos acontecimentos'));
  assert.match(queue, /Next task/);
  assert.doesNotMatch(queue, /Waits for one/);
  assert.match(now, /Próximo passo registrado: review/);
  assert.match(panel(html, 'tasks'), /id="task-T-001" data-status="IN_PROGRESS"/);
  assert.match(block(html, 'plan-flow'), /data-mermaid=[\s\S]*A --&gt; B/);
  // O que ainda não começou é pendência, e não falha.
  const steps = html.slice(html.indexOf('class="steps"'), html.indexOf('role="tablist"'));
  assert.doesNotMatch(steps, /step bad|step stale/);
  assert.doesNotMatch(now.slice(now.indexOf('Para fechar a run')), /class="(bad|stale)"/);
});

test('a finished step whose result no longer holds is shown as work to redo', () => {
  const dir = makePack({ ...FULL, 'run-meta.json': { ...FULL['run-meta.json'], status: 'in_progress' } });
  const pack = loadPack(dir, { now: NOW });
  assert.equal(pack.steps.find((s) => s.id === 'review').status, 'stale');
  const { html } = build(dir);
  assert.match(panel(html, 'agora'), /Suíte de testes: o código mudou depois; rodar de novo/);
  assert.match(block(html, 'q-testes'), /Refazer/);
});

test('full canonical pack: every section uses the data, zero schema warnings', () => {
  const dir = makePack(FULL);
  const { html, warnings } = build(dir);
  assert.deepEqual(warnings, []);

  const head = html.slice(0, html.indexOf('role="tablist"'));
  assert.match(head, /feat\/demo[\s\S]*feature\/demo/);
  assert.match(head, /durou 2 h 30 min/);
  // meta diz closed, mas não há selo: a página não pode dizer que está tudo certo.
  assert.match(head, /Fechada sem selo válido/);

  const now = panel(html, 'agora');
  assert.match(now, /Tasks prontas<\/span><span class="tile-value">2<span class="of"> de 2</);
  assert.match(now, /93\.5%/);
  assert.match(now, /Revisões aprovadas<\/span><span class="tile-value">3<span class="of"> de 3</);

  const list = panel(html, 'tasks');
  assert.match(list, /id="task-q"/);
  assert.match(list, /expected 400, got 200/);
  assert.match(list, /Sem a mudança, o teste volta a falhar/);
  assert.match(list, /deadbeef01/);
  assert.match(list, /worktree 1/);
  assert.match(list, /TestCapRejects201/);

  const spec = block(html, 'plan-spec');
  assert.match(spec, /<h1 id="sdd-summary-demo-spec">/);
  assert.match(spec, /<table>/);
  assert.match(spec, /confirmado/);
  const flow = block(html, 'plan-flow');
  assert.equal((flow.match(/data-mermaid=/g) || []).length, 2);
  assert.match(flow, /sequenceDiagram/);
  const pl = block(html, 'plan-payloads');
  assert.match(pl, />POST</);
  assert.match(pl, /\/api\/x/);
  assert.match(pl, />200<[\s\S]*Saída 400/);
  assert.match(pl, /<span class="j-key">&quot;ids&quot;<\/span>/);
  assert.match(pl, /data-copy=/);

  assert.match(block(html, 'q-testes'), /Passaram<\/dt><dd>118</);
  assert.match(block(html, 'q-cobertura'), /internal\/jobs[\s\S]*class="floor"/);
  assert.match(block(html, 'q-contratos'), /ContractShape#list/);
  assert.match(block(html, 'q-worktrees'), /mmh\/slice-1/);
  const rv = block(html, 'q-revisoes');
  assert.match(rv, /T-002 had no red test/);
  assert.match(rv, /docs_test\.go:12/);
  assert.match(rv, /Rodada 1<\/span>[\s\S]*Reprovada[\s\S]*Rodada 2<\/span>[\s\S]*Aprovada/);
  assert.match(rv, /Corrigido/);
  const sc = block(html, 'q-score');
  assert.equal((sc.match(/2 de 2/g) || []).length, 5);
  assert.match(sc, /10 de 10/);
  assert.match(sc, /A fazer/);
  assert.equal(loadPack(dir).score.closable, false);
  assert.match(block(html, 'q-gates'), /1 de 2 cumpridos[\s\S]*docs i18n sweep[\s\S]*Pendente/);
  assert.match(panel(html, 'historico'), /<time datetime="2026-10-01T08:00:00.000Z">2026-10-01 08:00 UTC<\/time>[\s\S]*2 tasks/);
});

test('legacy pack shapes are adapted with warnings instead of rendering empty', () => {
  const longSuite = Array.from({ length: 40 }, (_, i) => `LegacyContractTest${i}`);
  const dir = makePack({
    'run-meta.json': { app: 'Old', branch: 'b', kind: 'refactor', status: 'closed' },
    'TASKS.json': { tasks: [{ id: 'T-001', title: 'old', status: 'DONE', tests_added: 1, red_green: true, worktree: 1, red_test: 'TestOld', findings: ['SEC-1'] }] },
    'payloads.json': { schedule_update_payload: { mode: 'interval' }, checks: ['compose keeps network'] },
    'immutability.json': { green: true, suite: longSuite },
    'reviews/standards.md': '# S\n\n## Hard\n\n1. thing\n\nVERDICT: APPROVE\n',
    'reviews/repo-security.md': '# Security\n\nOverall: PASS\n',
    'score.json': { score: 10, max: 10, closable: true, coverage: { pct: 95, floor: 90, ok: true }, gates: [{ id: 'immutability', ok: true, detail: 'CachedContractA, CachedContractB', items: ['CachedContractA', 'CachedContractB'] }] },
  });
  const { html, warnings } = build(dir);
  assert.ok(warnings.some((w) => w.file === 'payloads.json'));
  assert.ok(warnings.some((w) => w.file === 'reviews/standards.json'));
  const pl = block(html, 'plan-payloads');
  assert.match(pl, /schedule_update_payload/);
  assert.match(pl, /compose keeps network/);
  const sc = block(html, 'q-score');
  const pack = loadPack(dir);
  assert.deepEqual(pack.immutability.names, longSuite);
  assert.deepEqual(pack.score.gates.find((g) => g.id === 'immutability').items, longSuite);
  assert.equal(pack.score.closable, false);
  assert.notEqual(pack.score.score, 10);
  assert.equal(pack.coverage.pct, null);
  assert.match(sc, /40 contract test\(s\) green/);
  assert.doesNotMatch(sc, /CachedContract/);
  assert.doesNotMatch(sc, /LegacyContractTest0, LegacyContractTest1/);
  assert.match(block(html, 'q-contratos'), /mostrar todos os 40 testes de contrato/);
  assert.match(block(html, 'q-revisoes'), /Texto completo da revisão/);
  assert.match(block(html, 'q-gates'), /Security[\s\S]*Cumprido/);
  assert.match(panel(html, 'tasks'), /TestOld/);
});

test('check and characterization tasks render their own evidence and agree with the score', () => {
  const dir = makePack({
    'run-meta.json': { app: 'Modes', branch: 'feature/cart', kind: 'feature', status: 'in_progress' },
    'TASKS.json': { tasks: [
      { id: 'T-DOCS', title: 'Document cart total', kind: 'docs', status: 'DONE', validation: 'check', tests_added: 0,
        validation_reason: 'Runnable documentation example, no product behavior change',
        checks: [{ command: 'node example.mjs', output_excerpt: 'total = 2500', ok: true }] },
      { id: 'T-REFACTOR', title: 'Move existing subtotal', kind: 'refactor', status: 'DONE', validation: 'characterization', tests_added: 1,
        before: { command: 'npm test -- subtotal', output_excerpt: 'before: 3 contracts pass', ok: true },
        after: { command: 'npm test -- subtotal', output_excerpt: 'after: 3 contracts pass', ok: true } },
    ] },
  });
  const { html, warnings } = build(dir);
  const pack = loadPack(dir);
  assert.equal(pack.score.gates.find((g) => g.id === 'red-green').ok, true);
  assert.ok(pack.tasks.every((t) => t.validation_ok));
  assert.deepEqual(warnings.filter((w) => w.file === 'TASKS.json'), []);
  const body = panel(html, 'tasks');
  for (const text of [/Runnable documentation example/, /node example\.mjs/, /total = 2500/, /Antes: passou<[\s\S]*before: 3 contracts pass/, /Depois: passou<[\s\S]*after: 3 contracts pass/, /Comportamento preservado <span class="chip ok">/, /Checagem <span class="chip ok">/])
    assert.match(body, text);
  assert.doesNotMatch(body, /falhou, como esperado|não registrado|Incompleto/);
});

test('invalid check and characterization evidence warns without requesting a synthetic RED', () => {
  const dir = makePack({
    'TASKS.json': { tasks: [
      { id: 'T-DOCS', kind: 'docs', status: 'DONE', validation: 'check', checks: [{ command: 'check', output_excerpt: 'ok', ok: true }] },
      { id: 'T-REFACTOR', status: 'DONE', validation: 'characterization',
        before: { command: 'test', output_excerpt: 'failed', ok: false }, after: { command: 'test', output_excerpt: 'passed', ok: true } },
    ] },
  });
  const { html, warnings } = build(dir);
  assert.equal(loadPack(dir).score.gates.find((g) => g.id === 'red-green').ok, false);
  const taskWarnings = warnings.filter((w) => w.file === 'TASKS.json');
  assert.equal(taskWarnings.length, 2);
  assert.ok(taskWarnings.some((w) => /checks válidos/.test(w.msg)));
  assert.ok(taskWarnings.some((w) => /caracterização válida/.test(w.msg)));
  assert.ok(taskWarnings.every((w) => !/RED/.test(w.msg)));
  assert.equal((panel(html, 'tasks').match(/Sem prova de teste/g) || []).length, 2);
  assert.match(panel(html, 'agora'), /Sem prova de teste: T-DOCS, T-REFACTOR/);
});

test('unapplied result files cannot override or enrich canonical task state', () => {
  const dir = makePack({
    'TASKS.json': { tasks: [
      { id: 'T-001', title: 'Current task', version: 2, status: 'OPEN', tests_added: 0, red_green: false, commits: [] },
      { id: 'T-002', title: 'Current docs task', version: 2, kind: 'docs', validation: 'check', status: 'DONE',
        validation_reason: 'Docs only', checks: [{ command: 'check current docs', output_excerpt: 'current example passed', ok: true }] },
    ] },
    'results/T-001.json': { id: 'T-001', status: 'DONE', tests_added: 99, red_green: true,
      red: { ok: false, command: 'old command', output_excerpt: 'STALE RED' }, green: { ok: true, command: 'old command', output_excerpt: 'STALE GREEN' }, commits: ['stalecommit'] },
    'results/T-002-0.json': { id: 'T-002', expected_version: 0, patch: { status: 'BLOCKED', checks: [] } },
  });
  const pack = loadPack(dir);
  const first = pack.tasks[0];
  assert.equal(first.status, 'OPEN');
  assert.equal(first.tests_added, 0);
  assert.equal(first.red_green, false);
  assert.equal(first.red, null);
  assert.equal(first.green, null);
  assert.deepEqual(first.commits, []);
  assert.equal(pack.tasks[1].status, 'DONE');
  assert.equal(pack.tasks[1].validation_ok, true);
  const { html } = build(dir);
  assert.doesNotMatch(html, /STALE RED|STALE GREEN|stalecommit/);
  assert.match(panel(html, 'tasks'), /current example passed/);
});

test('review KPI does not count SKIP as approval', () => {
  const dir = makePack({ ...FULL, 'reviews/spec.json': { axis: 'spec', verdict: 'SKIP', findings: [] } });
  const { html } = build(dir);
  assert.match(panel(html, 'agora'), /Revisões aprovadas<\/span><span class="tile-value">2<span class="of"> de 3</);
  assert.equal(loadPack(dir).score.gates.find((g) => g.id === 'review').ok, false);
});

test('malformed JSON warns and never crashes', () => {
  const dir = makePack({ 'TASKS.json': '{not json', 'coverage.json': '[1,' });
  const { html, warnings } = build(dir);
  assert.ok(warnings.some((w) => w.file === 'TASKS.json' && /JSON inválido/.test(w.msg)));
  assert.ok(warnings.some((w) => w.file === 'coverage.json'));
  assert.match(panel(html, 'tasks'), /ainda não registrado/);
});

test('pack content is escaped (no script injection, no javascript: links)', () => {
  const dir = makePack({
    'run-meta.json': { app: '<img src=x onerror=alert(1)>', branch: 'b', kind: 'k', status: 'closed' },
    'TASKS.json': { tasks: [{ id: 'T-1', title: '<script>alert(1)</script>', status: 'OPEN' }] },
    'spec-summary.md': '[x](javascript:alert(1)) <b>raw</b>',
    'flow.mmd': 'flowchart LR\n A["</code><script>alert(2)</script>"]\n',
  });
  const { html } = build(dir);
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('mermaid has an offline fallback and tabs are keyboard accessible', () => {
  const { html } = build(makePack(FULL));
  assert.match(html, /cdn\.jsdelivr\.net\/npm\/mermaid@11/);
  assert.match(html, /sem conexão/i);
  assert.match(html, /role="tablist"/);
  assert.match(html, /aria-controls="panel-qualidade"/);
  assert.match(html, /ArrowRight/);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.doesNotMatch(html, /<link[^>]+stylesheet/);
});

test('CLI writes --out and prints warnings on stderr', () => {
  const dir = makePack({ 'TASKS.json': { tasks: [{ id: 'T-1', title: 'a', status: 'DONE' }] } });
  const out = path.join(dir, 'elsewhere', 'r.html');
  const r = spawnSync(process.execPath, [CLI, '--dir', dir, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), out);
  assert.ok(fs.existsSync(out));
  assert.match(r.stderr, /WARN TASKS\.json: T-1: DONE sem evidência RED/);
  assert.equal(fs.existsSync(path.join(dir, 'report.html')), false);
});

test('normalizePayloads maps legacy dict/response_NNN shapes', () => {
  const r = normalizePayloads({
    payloads: [{ contract: 'POST /api/auth/tokens', request: { name: 'x' }, response_201: { id: 7 }, response_409_too_many: { error: 'x' } }],
    error_envelope: { shape: '{}' },
  });
  assert.equal(r.items[0].method, 'POST');
  assert.equal(r.items[0].path, '/api/auth/tokens');
  assert.deepEqual(r.items[0].responses.map((x) => x.status), [201, 409]);
  assert.equal(r.context[0].key, 'error_envelope');
  assert.equal(r.canonical, false);
});

test('coverageBreakdown reads modules, fractions and nested pct fields', () => {
  const rows = coverageBreakdown({
    pct: 90, statements: '18/20', go: { covered: 9, total: 10 },
    frontend: { statements_pct: 91.2 }, backend: { notable: { 'internal/a': 99 } },
  });
  const by = Object.fromEntries(rows.map((r) => [r.name, r.pct]));
  assert.equal(by.statements, 90);
  assert.equal(by.go, 90);
  assert.equal(by['frontend · statements'], 91.2);
  assert.equal(by['internal/a'], 99);
});

test('markdown renderer: headings get ids, tables and code are rendered', () => {
  const { html, toc } = renderMarkdown('# Título Á\n\n| a | b |\n|---|---|\n| `x|y` | 2 |\n\n```js\nconst a = 1 < 2;\n```\n- [x] feito\n');
  assert.equal(toc[0].id, 'titulo-a');
  assert.match(html, /<td><code>x\|y<\/code><\/td>/);
  assert.match(html, /const a = 1 &lt; 2;/);
  assert.match(html, /class="check on"/);
});

test('run-meta step records timestamps that the timeline reads', () => {
  const dir = makePack({ 'run-meta.json': { app: 'a', branch: 'b', kind: 'feature', status: 'in_progress' } });
  recordStep(dir, 'planner', 'in_progress', { now: new Date('2026-10-01T08:00:00Z') });
  recordStep(dir, 'planner', 'done', { now: new Date('2026-10-01T08:15:00Z'), note: '3 tasks' });
  assert.throws(() => recordStep(dir, 'bogus', 'done'), /unknown step/);
  assert.throws(() => recordStep(dir, 'planner', 'maybe'), /unknown status/);
  const pack = loadPack(dir, { now: NOW });
  const planner = pack.steps.find((s) => s.id === 'planner');
  assert.equal(planner.status, 'done');
  assert.equal(planner.inferred, false);
  assert.equal(planner.started_at, '2026-10-01T08:00:00.000Z');
  assert.equal(planner.finished_at, '2026-10-01T08:15:00.000Z');
  assert.equal(planner.note, '3 tasks');
  assert.equal(pack.steps.find((s) => s.id === 'review').inferred, true);
});
