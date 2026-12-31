import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stampFile, updateTask } from '../run-meta.mjs';
import { registerAgent } from '../slack-thread.mjs';
import { attachEvidence, captureEvidence, readJson, writeJson } from '../state-io.mjs';
import { scorePack } from '../score.mjs';
import { buildReport } from '../build-report.mjs';
import { llmFamily, independence, parseReply, recordReview, chooseReviewer } from '../final-review.mjs';
import { CLAUDE, JUIZ, FILES, HIGH, reply, repo } from './helpers/final-review-repo.mjs';

test('fornecedor vem do modelo, não da ferramenta', () => {
  const families = {
    claude: ['Claude Opus 5.6', 'sonnet', 'Claude Code', 'Google Antigravity (Claude)'],
    openai: ['Codex', 'GPT-5', 'GPT (Codex)', 'openai/o3', 'copilot gpt-5'],
    gemini: ['OpenCode com Gemini', 'Gemma 3'],
    glm: ['Claude Code (GLM-5)', 'Codex (GLM-5)'],
    cohere: ['cohere/command-r'],
    minimax: ['opencode/minimax-m2', 'openrouter/minimax/m2'],
    cursor: ['cursor/composer-2'],
  };
  for (const [family, names] of Object.entries(families)) for (const n of names) assert.equal(llmFamily(n), family, n);
  for (const n of ['OpenCode', 'Google Antigravity', 'copilot', 'Windsurf', 'Kilo Code', 'desconhecido', 'the OpenCode agent', '', null])
    assert.equal(llmFamily(n), null, String(n));
});

test('independência é apurada pelos autores', () => {
  assert.equal(independence(JUIZ, [CLAUDE]).mode, 'other-llm');
  assert.equal(independence({ agent: 'Juiz', llm: 'Sonnet' }, [CLAUDE]).mode, 'other-agent');
  assert.equal(independence(JUIZ, [CLAUDE, { agent: 'Bigorna-2', llm: 'Codex' }]).mode, 'other-agent');
  assert.match(independence({ agent: 'bigorna-1 ', llm: 'GPT' }, [CLAUDE]).reason, /implementou/);
});

test('outro LLM que leu tudo aprova; sem revisão, não', (t) => {
  const { dir, check, review } = repo(t);
  assert.match(check().reasons.join(), /não executada/);
  assert.ok(scorePack(dir).blockers.some((b) => b.step === 'final-review'));
  const status = review(reply());
  assert.deepEqual([status.ok, status.mode, status.reasons], [true, 'other-llm', []]);
  assert.ok(!scorePack(dir).blockers.some((b) => b.step === 'final-review'));
  assert.match(buildReport(dir).html, /Revisão final independente[\s\S]*Juiz[\s\S]*outro LLM/);
});

test('mesmo LLM exige outro agente e motivo; agent-only usa o motivo da escolha', (t) => {
  const { dir, review } = repo(t);
  const other = { agent: 'Juiz', llm: 'Claude Sonnet' };
  assert.match(review(reply(), other).reasons.join(), /fallback_reason/);
  const accepted = review(reply(), other, 'Codex sem login');
  assert.deepEqual([accepted.ok, accepted.mode], [true, 'other-agent']);
  assert.match(review(reply(), CLAUDE, 'sem outro').reasons.join(), /Bigorna-1 implementou/);
  chooseReviewer(dir, { host: 'Claude', agentOnly: true, reason: 'código não sai daqui' });
  assert.equal(review(reply(), other).ok, true);
  assert.equal(readJson(path.join(dir, 'reviews/final.json')).fallback_reason, 'código não sai daqui');
});

test('só o LLM autorizado pelo usuário recebe e revisa o código', (t) => {
  assert.throws(() => repo(t, { choice: null }).prepare(), /pergunte ao usuário/);
  const { dir, check, review } = repo(t, { choice: { host: 'Claude', agentOnly: true, reason: 'usuário recusou' } });
  assert.throws(() => review(reply()), /GPT \(Codex\) não foi autorizado/);
  chooseReviewer(dir, { host: 'Claude', llm: 'GPT' });
  assert.equal(review(reply()).ok, true);
  chooseReviewer(dir, { host: 'Claude', llm: 'Grok' });
  assert.match(check().reasons.join(), /não foi autorizado/);
  chooseReviewer(dir, { host: 'Claude', llm: 'GPT' });
  for (const llm of ['openrouter/openai/gpt-5', 'GPT-5 (OpenRouter)', 'GPT-5 via OpenRouter', 'GitHub Copilot (GPT-5)', 'GPT-5 (Together AI)', 'azure_ai/gpt-5', 'github_copilot/gpt-5'])
    assert.throws(() => review(reply(), { agent: 'Juiz', llm }), /não foi autorizado.*autorizado: .*direto\/openai/, llm);
  chooseReviewer(dir, { host: 'Claude', llm: 'together/openai/gpt-5' });
  assert.equal(review(reply(), { agent: 'Juiz', llm: 'GPT-5 (Together.ai)' }).ok, true, 'o mesmo destino, escrito de outro jeito');
  chooseReviewer(dir, { host: 'Claude', llm: 'GPT' });
  assert.throws(() => chooseReviewer(dir, { host: 'Claude', llm: 'ollama/phi4' }), /intermediário\/fornecedor\/modelo/);
});

test('Oráculo e implementer registrado na thread não revisam', (t) => {
  const { dir, check, review } = repo(t);
  assert.match(review(reply(), { agent: 'Oráculo', llm: 'GPT' }).reasons.join(), /Oráculo conduz/, 'sem Slack');
  writeJson(path.join(dir, 'slack.json'), { enabled: true, agents: [
    { name: 'Maestro', role: 'oracle', llm: 'Claude' }, { name: 'Bigorna-9', role: 'implementer', llm: 'Codex' },
  ] });
  assert.match(review(reply(), { agent: 'Maestro', llm: 'GPT' }).reasons.join(), /Oráculo conduz/);
  assert.match(review(reply(), { agent: 'Bigorna-9', llm: 'GPT' }).reasons.join(), /Bigorna-9 implementou/);
  assert.equal(review(reply(), JUIZ, 'único disponível').mode, 'other-agent');
  writeJson(path.join(dir, 'slack.json'), { enabled: true, agents: [{ name: 'Bigorna-9', role: 'implementer', llm: 'OpenCode' }] });
  assert.match(check().reasons.join(), /Bigorna-9 \(thread\)/);
  const register = (name, llm) => registerAgent(dir, { name, role: 'implementer', scope: 'x', llm });
  assert.throws(() => register('Bigorna-8', 'OpenCode'), /modelo/);
  register('Bigorna-9', 'GLM-5 (OpenCode)');
  assert.doesNotMatch(check().reasons.join(), /thread/, 'registro antigo pode ser completado');
  assert.throws(() => register('Bigorna-9', 'Claude'), /nome em uso/);
});

test('sem autores registrados não há como provar independência; correção não apaga autor', (t) => {
  for (const authors of [null, [], [{ agent: 'Bigorna-1', llm: 'OpenCode' }]])
    assert.match(repo(t, { authors }).review(reply()).reasons.join(), /sem authors.*T-1/);
  const { dir, review } = repo(t);
  const patch = (authors, v) => updateTask(dir, { id: 'T-1', expected_version: v, patch: { authors } });
  assert.deepEqual(patch([{ agent: 'Bigorna-2', llm: 'Gemini' }], 0).authors.map((a) => a.agent), ['Bigorna-1', 'Bigorna-2']);
  assert.throws(() => patch([{ agent: 'X', llm: 'OpenCode' }], 1), /modelo/);
  assert.match(review(reply(), { ...CLAUDE, llm: 'GPT' }).reasons.join(), /Bigorna-1 implementou/);
  const file = path.join(dir, 'TASKS.json');
  const doc = readJson(file);
  doc.tasks[0].authors = [{ agent: 'Bigorna-1', llm: 'OpenCode' }];
  writeJson(file, doc);
  assert.deepEqual(patch([CLAUDE], 1).authors, [CLAUDE], 'autor sem modelo pode ser completado');
  const fix = updateTask(dir, { id: 'T-1', expected_version: 2, patch: { files: ['src/a.mjs', 'src/c.mjs'], commits: [{ sha: 'f'.repeat(40) }] } });
  assert.deepEqual([fix.files, fix.commits.length], [['src/novo.mjs', 'src/a.mjs', 'src/c.mjs'], 2], 'a correção acrescenta arquivos e commits');
});

test('código-fonte sem leitura é recusado; só gerado, binário ou retido se dispensa, com motivo', (t) => {
  const { review } = repo(t, { change: ({ write }) => write('package-lock.json', '{}\n') });
  const skip = (file, reason) => [{ file, reason }];
  assert.throws(() => review(reply()), /incompleta.*package-lock\.json/);
  assert.throws(() => review(reply({ files_skipped: skip('package-lock.json') })), /incompleta/);
  assert.throws(() => review(reply({ files_reviewed: [FILES[0], 'package-lock.json'], files_skipped: skip(FILES[1], 'sem tempo') })), /incompleta.*novo\.mjs/);
  assert.equal(review(reply({ files_skipped: skip('package-lock.json', 'gerado') })).ok, true);
});

test('gate não confia em final.json editado à mão', (t) => {
  const { dir, check, review } = repo(t);
  const file = path.join(dir, 'reviews/final.json');
  for (const edit of [{ verdict: 'REJECT' }, { findings: [{ ...HIGH, status: 'open' }] }, { files_reviewed: [] }]) {
    fs.rmSync(file, { force: true });
    assert.equal(review(reply()).ok, true);
    writeJson(file, { ...readJson(file), ...edit });
    const reasons = check().reasons.join();
    assert.match(reasons, /carimbo/);
    assert.match(reasons, /veredito|achado aberto|incompleta/);
  }
  fs.rmSync(file);
  assert.equal(review(reply()).ok, true);
  fs.rmSync(path.join(dir, 'reviews/final-scope.json'));
  assert.match(check().reasons.join(), /escopo ausente/);
  review(reply());
  const scopeFile = path.join(dir, 'reviews/final-scope.json');
  writeJson(scopeFile, { ...readJson(scopeFile), files: [FILES[0]] });
  assert.match(check().reasons.join(), /carimbo/);
  assert.throws(() => recordReview(dir, reply({ files_reviewed: [FILES[0]] }), JUIZ), /foi alterado/);
});

test('aprovação antiga não revive com prepare novo, nem com stamp', (t) => {
  const { dir, write, commit, prepare, check, review } = repo(t);
  assert.equal(review(reply()).ok, true);
  write('src/a.mjs', 'export const a = 9;\n');
  commit('mudança posterior');
  prepare();
  assert.match(check().reasons.join(), /anterior à última alteração/);
  assert.throws(() => stampFile(dir, 'reviews/final.json', captureEvidence(dir)), /prepare e record/);
  for (const f of ['reviews//final.json', path.join(dir, 'reviews/final.json')]) assert.throws(() => stampFile(dir, f, captureEvidence(dir)), /prepare e record/);
  const file = path.join(dir, 'reviews/final.json');
  writeJson(file, attachEvidence(dir, readJson(file), captureEvidence(dir)));
  assert.match(check().reasons.join(), /anterior à última alteração/, 'carimbo refeito à mão também não vale');
});

test('código alterado depois do prepare recusa a gravação; depois da revisão, a invalida', (t) => {
  const { dir, write, commit, prepare, check, review } = repo(t);
  prepare();
  write('src/a.mjs', 'export const a = 3;\n');
  assert.throws(() => recordReview(dir, reply(), JUIZ), /changed during verification/);
  commit('correção');
  assert.equal(review(reply()).ok, true);
  write('src/a.mjs', 'export const a = 4;\n');
  assert.match(check().reasons.join(), /anterior à última alteração/);
});

test('achado anterior só sai corrigido ou retirado com motivo pelo revisor', (t) => {
  const { dir, prepare, review } = repo(t);
  assert.equal(review(reply({ verdict: 'REJECT', findings: [HIGH] })).ok, false);
  assert.match(buildReport(dir).html, /Revisão final independente votou REJECT/);
  const next = prepare({ response: path.join(dir, 'TASKS.md').replace('TASKS.md', 'TASKS.json') });
  assert.equal(readJson(path.join(next.dir, 'previous.json')).findings[0].id, 'R-1');
  assert.ok(fs.existsSync(path.join(next.dir, 'response.md')));
  assert.throws(() => review(reply()), /sem solução: R-1/);
  assert.throws(() => review(reply({ findings: [{ ...HIGH, status: 'wontfix' }] })), /sem solução/);
  assert.throws(() => review(reply({ findings: [{ ...HIGH, status: 'withdrawn' }] })), /exige reason/);
  assert.throws(() => review(reply({ findings: [{ ...HIGH, severity: 'low', status: 'wontfix' }] })), /rebaixado: R-1/);
  assert.throws(() => review(reply({ findings: [{ ...HIGH, status: 'fixed', title: 'outro assunto' }] })), /outro título: R-1/);
  assert.equal(review(reply({ findings: [{ ...HIGH, status: 'withdrawn', reason: 'o chamador valida' }] })).ok, true);
  assert.equal(review(reply({ findings: [{ ...HIGH, status: 'fixed' }] })).ok, true);
  const doc = readJson(path.join(dir, 'reviews/final.json'));
  assert.deepEqual([doc.round, doc.rounds.map((r) => r.verdict)], [3, ['REJECT', 'APPROVE', 'APPROVE']]);
  assert.match(fs.readFileSync(path.join(dir, 'reviews/final.md'), 'utf8'), /VERDICT: APPROVE/);
});

test('resposta malformada ou incoerente é recusada antes de gravar', (t) => {
  assert.deepEqual(parseReply('Pronto:\n```json\n{"verdict":"APPROVE"}\n```\n'), { verdict: 'APPROVE' });
  assert.throws(() => parseReply('tudo certo, aprovado'), /não é um objeto JSON/);
  const { dir, review, prepare } = repo(t);
  assert.throws(() => recordReview(dir, reply(), JUIZ), /execute prepare/);
  prepare();
  const cases = [
    [{ findings: null }, /findings deve ser uma lista/], [{ files_reviewed: undefined }, /files_reviewed/], [{ verdict: 'OK' }, /verdict/],
    [{ findings: [{ ...HIGH, id: 1 }] }, /sem id em texto/], [{ findings: [HIGH, { ...HIGH, title: 'outro' }] }, /id repetido: R-1/],
    [{ findings: [{ ...HIGH, severity: 'grave' }] }, /severity/], [{ findings: [{ ...HIGH, status: 'ok' }] }, /status/], [{ verdict: 'REJECT' }, /REJECT sem achado/],
  ];
  for (const [extra, error] of cases) assert.throws(() => recordReview(dir, reply(extra), JUIZ), error);
  assert.throws(() => recordReview(dir, reply(), { agent: 'Juiz', llm: 'OpenCode' }), /modelo/);
  assert.equal(fs.existsSync(path.join(dir, 'reviews/final.json')), false);
  assert.throws(() => chooseReviewer(dir, { host: 'Claude', agentOnly: true }), /--reason/);
  assert.throws(() => chooseReviewer(dir, { llm: 'GPT' }), /--host/);
  assert.equal(review(reply()).ok, true);
});

test('JSON fora do formato vira motivo de bloqueio, não exceção', (t) => {
  const { dir, check } = repo(t);
  for (const agents of [{}, [null]]) {
    writeJson(path.join(dir, 'slack.json'), { enabled: true, agents });
    assert.equal(check().ok, false);
  }
  writeJson(path.join(dir, 'TASKS.json'), { tasks: {} });
  assert.equal(scorePack(dir).closable, false);
});
