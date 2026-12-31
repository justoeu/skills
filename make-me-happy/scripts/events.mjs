/**
 * Histórico da run (`events.jsonl`): uma linha por acontecimento, para o relatório mostrar o que
 * mudou e quando. É informativo: não entra no selo nem na evidência, e falhar aqui nunca
 * desfaz o que já foi gravado.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson } from './state-io.mjs';
import { redactValue } from './redact.mjs';

export const EVENTS_FILE = 'events.jsonl';
export const EVENT_KINDS = ['run', 'step', 'task', 'progress', 'tests', 'coverage', 'review', 'hook', 'ui', 'gate', 'worktree', 'score', 'ci'];
export const EVENT_STATES = ['started', 'done', 'failed', 'blocked', 'waived', 'info'];
const MAX_TEXT = 300;
const MAX_READ = 4 * 1024 * 1024;

const clip = (v) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s;
};

/** Acrescenta ao histórico. Não exige lock: cada evento é uma única escrita no fim do arquivo. */
export function appendEvent(dir, event, { closing = false } = {}) {
  try {
    if (typeof event === 'function') event = event();
    if (!event) return null;
    if (!EVENT_KINDS.includes(event.kind)) throw new Error(`kind inválido: ${event.kind}; use ${EVENT_KINDS.join('|')}`);
    const state = event.state || 'info';
    if (!EVENT_STATES.includes(state)) throw new Error(`state inválido: ${state}; use ${EVENT_STATES.join('|')}`);
    if (!clip(event.text)) throw new Error('text é obrigatório');
    const meta = readJson(path.join(dir, 'run-meta.json'));
    // Pack fechado é histórico: só o próprio fechamento ainda entra.
    if (!meta?.run_id || (meta.status === 'closed' && !closing)) return null;
    const line = redactValue({
      at: event.at || new Date().toISOString(), run_id: meta.run_id, kind: event.kind, state, text: clip(event.text),
      ...(clip(event.detail) && { detail: clip(event.detail) }),
      ...(event.task && { task: String(event.task) }), ...(clip(event.id) && { id: clip(event.id) }), ...(clip(event.by) && { by: clip(event.by) }),
    }, { repoRoot: path.isAbsolute(meta.repo_root || '') ? meta.repo_root : null });
    fs.appendFileSync(path.join(dir, EVENTS_FILE), `${JSON.stringify(line)}\n`);
    return line;
  } catch (e) {
    console.error(`WARN ${EVENTS_FILE}: ${e.message}`);
    return null;
  }
}

/** Do mais antigo para o mais novo. Linha cortada ou de outra run é ignorada. */
export function readEvents(dir, runId) {
  const file = path.join(dir, EVENTS_FILE);
  let raw;
  try {
    const { size } = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    try {
      const length = Math.min(size, MAX_READ);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      raw = buffer.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || e.run_id !== runId || !EVENT_KINDS.includes(e.kind) || !EVENT_STATES.includes(e.state)) continue;
    if (typeof e.text !== 'string' || !Number.isFinite(Date.parse(e.at))) continue;
    out.push(e);
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * Registra e refaz o HTML em outro processo. Para os scripts que o próprio gerador importa
 * (score, hooks, final-review): importá-lo de volta criaria um ciclo.
 */
export function publishEvent(dir, event) {
  const meta = readJson(path.join(dir, 'run-meta.json'));
  // Pack fechado pode já estar em um commit: refazer a página o deixaria modificado.
  if (!meta?.run_id || meta.status === 'closed') return;
  appendEvent(dir, event);
  const builder = fileURLToPath(new URL('./build-report.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [builder, '--dir', dir, '--after-event'], { encoding: 'utf8' });
  if (r.stderr?.trim()) console.error(r.stderr.trim());
}

// ---------- textos ----------

const STEP_NAME = {
  explore: 'Spec', planner: 'Planejamento', worktrees: 'Worktrees', implement: 'Implementação',
  immutability: 'Testes finais', 'ui-acceptance': 'Aceitação de UI', review: 'Revisões e hooks', score: 'Pontuação',
  clean: 'Limpeza', 'project-gates': 'Gates do projeto', 'final-review': 'Revisão final', ci: 'CI remoto',
};
export { STEP_NAME };
const VERDICT = { APPROVE: ['done', 'aprovou'], REJECT: ['failed', 'reprovou'], SKIP: ['waived', 'dispensada'], OPEN: ['blocked', 'sem conclusão'] };
const AXIS = { standards: 'Padrões', spec: 'Spec', correctness: 'Correção', final: 'fechamento (revisor independente)' };

export function stepEvent(step, status, note) {
  const [state, verb] = { in_progress: ['started', 'começou'], done: ['done', 'concluída'], failed: ['failed', 'com problema'], skipped: ['waived', 'dispensada'] }[status];
  return { kind: 'step', state, text: `${STEP_NAME[step]}: ${verb}`, detail: note };
}

/** O que mudou numa task. Sem mudança que interesse ao leitor, não há evento. */
export function taskEvent(before, after) {
  const by = Array.isArray(after.authors) ? after.authors.map((a) => a?.agent).filter(Boolean).at(-1) : undefined;
  const base = { kind: 'task', task: after.id, by };
  if (before.status !== after.status) {
    const [state, verb] = {
      IN_PROGRESS: ['started', before.status === 'DONE' ? 'reaberta' : before.status === 'BLOCKED' ? 'retomada' : 'iniciada'],
      DONE: ['done', 'concluída'], BLOCKED: ['blocked', 'bloqueada'], OPEN: ['info', 'voltou para a fila'],
    }[after.status] || ['info', 'atualizada'];
    return { ...base, state, text: `${after.id} ${verb}: ${after.title || ''}`, detail: after.status === 'DONE' && after.tests_added ? `${after.tests_added} teste(s) adicionado(s)` : undefined };
  }
  for (const key of ['green', 'after', 'red', 'before'])
    if (after[key] && (!before[key] || outcome(before[key]) !== outcome(after[key]))) return { ...base, ...proofEvent(after.id, key, after[key]) };
  return null;
}

/** Resultado de uma prova: passou, falhou ou não diz (null). */
export const outcome = (p) =>
  p?.ok === false || Number(p?.exit_code) > 0 || Number(p?.failed) > 0 ? false : p?.ok === true || p?.exit_code === 0 ? true : null;
/** O que uma prova da task mostrou, pelo resultado dela e não por ela existir. */
export function proofEvent(id, key, proof) {
  const ok = outcome(proof);
  const [state, text] = {
    red: { false: ['info', 'teste falhando antes da mudança, como esperado'], true: ['blocked', 'o teste já passava antes da mudança: não prova nada'] },
    green: { true: ['done', 'teste passando depois da mudança'], false: ['failed', 'teste ainda falha depois da mudança'] },
    before: { true: ['info', 'comportamento atual registrado antes da mudança'], false: ['failed', 'a checagem do comportamento atual falhou'] },
    after: { true: ['done', 'comportamento preservado depois da mudança'], false: ['failed', 'o comportamento mudou: a checagem falhou depois da mudança'] },
  }[key][ok] || ['info', `prova registrada sem resultado (${key})`];
  return { kind: 'task', task: id, state, text: `${id}: ${text}` };
}

/** Evento de um resultado carimbado: testes, cobertura, revisão, hook ou gates. */
export function resultEvent(file, doc) {
  const rel = file.replace(/\\/g, '/').replace(/^\.\//, '');
  if (rel === 'tests.json') {
    const n = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
    const [passed, failed, total] = [n(doc.passed), n(doc.failed), n(doc.total)];
    const counts = [passed != null ? `${passed} passaram` : total != null && `${total} executados`, failed != null && `${failed} falharam`].filter(Boolean).join(', ');
    if (doc.ok === true && !failed && (failed == null || !(passed || total))) return { kind: 'tests', state: 'blocked', text: 'Suíte de testes: resultado incompleto', detail: counts };
    const ok = doc.ok === true && !failed;
    return { kind: 'tests', state: ok ? 'done' : 'failed', text: `Suíte de testes ${ok ? 'passou' : 'falhou'}${counts && `: ${counts}`}` };
  }
  if (rel === 'coverage.json') return { kind: 'coverage', state: 'info', text: `Cobertura medida: ${doc.pct ?? '?'}%` };
  if (rel === 'immutability.json') {
    const ok = doc.green === true && !(Number(doc.failed) > 0) && ![doc.tests, doc.suite].flat().some((x) => outcome(x) === false || x?.green === false);
    return { kind: 'tests', id: 'contratos', state: ok ? 'done' : 'failed', text: `Testes de contrato: ${ok ? 'nada que existia mudou' : 'falharam'}` };
  }
  if (rel === 'project-gates.json' || rel === 'tracking.json') {
    const rows = [doc.gates, doc.files].find(Array.isArray) || [];
    const open = rows.filter((g) => !['DONE', 'N/A'].includes(g?.status)).length;
    return { kind: 'gate', state: open ? 'info' : 'done', text: `${rel === 'tracking.json' ? 'Controle do projeto' : 'Gates do projeto'}: ${rows.length - open} de ${rows.length} concluído(s)` };
  }
  const [, folder, name] = rel.match(/^(reviews|hooks)\/([\w-]+)\.json$/) || [];
  if (!folder) return null;
  if (name === 'ui-scope') return { kind: 'ui', state: 'info', text: doc.ui_touched === false ? 'Aceitação de UI: a mudança não toca telas' : 'Aceitação de UI: telas a conferir definidas' };
  const verdict = VERDICT[String(doc.verdict || '').toUpperCase()];
  if (!verdict) return null;
  const open = (Array.isArray(doc.findings) ? doc.findings : []).filter((f) => f && (!f.status || /^open$/i.test(f.status))).length;
  const label = folder === 'reviews' ? `Revisão de ${AXIS[name] || name}` : `Hook ${name}`;
  return { kind: folder === 'reviews' ? 'review' : name === 'ui-acceptance' ? 'ui' : 'hook', id: folder === 'reviews' ? name : undefined, state: verdict[0], text: `${label}: ${verdict[1]}`,
    detail: [doc.round && `rodada ${doc.round}`, open && `${open} achado(s) em aberto`].filter(Boolean).join(' · ') };
}

export const ciWaiverEvent = (doc) => ({ kind: 'ci', state: 'waived', text: 'CI dispensado pelo usuário', detail: doc.waiver.reason });
export function ciEvent(doc) {
  const [state, text] = {
    success: ['done', 'CI verde'], failure: ['failed', 'CI vermelho'], pending: ['started', 'CI em execução'],
    missing: ['blocked', 'Nenhuma execução de CI apareceu'], 'not-required': ['waived', 'Projeto sem CI exigido'], unverified: ['blocked', 'CI sem como conferir'],
  }[doc.status] || ['info', `CI: ${doc.status}`];
  return { kind: 'ci', state, text, detail: [doc.sha && String(doc.sha).slice(0, 8), ...(doc.failed || []).map((f) => f.name), doc.waiver && 'já dispensado pelo usuário'].filter(Boolean).join(' · ') };
}
