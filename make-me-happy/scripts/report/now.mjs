/** Primeira tela: o que está acontecendo, o que trava e o que falta para fechar. */
import { esc, inline } from './markdown.mjs';
import { AXES, HOOKS, HOOK_LABELS } from './load-pack.mjs';
import { chip, duration, icon, meter, pct, plural, taskState, when, STATE } from './ui.mjs';

export const AXIS_LABEL = { standards: 'Padrões do projeto', spec: 'Aderência ao spec', correctness: 'Correção e testes', final: 'Revisão final independente' };
const STEP_STATE = { done: 'ok', in_progress: 'run', failed: 'bad', skipped: 'waived', pending: 'todo', stale: 'stale' };
export const stepState = (s) => STEP_STATE[s.status] || 'todo';
const EVENT_STATE = { started: 'run', done: 'ok', failed: 'bad', blocked: 'blocked', waived: 'waived', info: 'todo' };
const RUNNING_FOR = 3 * 3600_000;
const SEVERE = ['critical', 'high'];

export const isOpen = (p) => p.meta.status !== 'closed';
const count = (p, status) => p.tasks.filter((t) => t.status === status).length;

const OLD = 'o código mudou depois; rodar de novo';
const GATE = {
  tasks: ['tasks', 'há task sem concluir'], 'red-green': ['tasks', 'há task pronta sem prova de teste'], worktrees: ['worktrees', 'falta integrar ou remover worktrees'],
  immutability: ['contratos', 'há contrato alterado, ou nenhum teste listado'], review: ['revisoes', 'aprovadas, mas com achado em aberto ou incompleto'],
};
const STEP_ROW = { setup: 'preparo', explore: 'preparo', planner: 'preparo', immutability: 'testes', review: 'revisoes', 'ui-acceptance': 'ui', score: 'cobertura', clean: 'worktrees', 'project-gates': 'gates', 'final-review': 'final', ci: 'ci' };
const SAY = [
  [/^architecture map/, 'falta o mapa de arquitetura'], [/^confirmed spec/, 'falta confirmar o spec'], [/^invalid task IDs/, 'plano inválido: código de task repetido ou dependência que não existe'],
  [/^UI scope unknown/, 'não se sabe se a mudança toca telas'], [/^touched UI/, 'a mudança toca telas e a conferência não foi concluída'],
  [/^worktree resources/, 'restam branches ou pastas da run'], [/^project gates/, 'falta cumprir, comprovar ou conferir de novo'], [/^canonical project/, 'falta conciliar o controle do projeto'],
  [/^final test suite/, 'resultado incompleto: faltam comando, aprovados ou falhas'], [/^coverage/, 'abaixo do mínimo ou sem medição válida'],
];
const HOOK_VERDICT = { INVALID: 'registro inválido', REJECT: 'reprovado', OPEN: 'sem conclusão', SKIP: 'pulado', MISSING: 'não executado' };
const evidenceRow = (file) => ({ 'tests.json': 'testes', 'coverage.json': 'cobertura', 'immutability.json': 'contratos' }[file] || (file.startsWith('reviews/') ? 'revisoes' : file.startsWith('hooks/ui-') ? 'ui' : 'hooks'));

/** O que o verificador ainda recusa, por linha da lista. Nenhum impedimento fica sem linha. */
function refusals(p) {
  const out = new Map(), s = p.score;
  if (!s || p.sealed) return out;
  const add = (row, text, stale = false) => out.set(row, [...(out.get(row) || []), { text, stale }]);
  for (const g of s.gates || []) if (!g.ok) add(...(GATE[g.id] || ['preparo', g.detail]));
  for (const h of s.hooks?.hooks || []) if (h.blocking) add(h.hook === 'ui-acceptance' ? 'ui' : 'hooks', `${HOOK_LABELS[h.hook] || h.hook}: ${HOOK_VERDICT[h.verdict] || h.verdict}`);
  for (const { step, reason } of s.blockers || []) {
    const file = reason.match(/^missing\/stale evidence: (.+)$/)?.[1];
    if (file) add(evidenceRow(file), OLD, true);
    else if (!/^(score \d|hooks failed)/.test(reason)) add(STEP_ROW[step] || 'preparo', SAY.find(([re]) => re.test(reason))?.[1] || reason);
  }
  return out;
}

/**
 * Cada exigência do fechamento, na ordem em que a run as resolve. Quem decide se está resolvida é o
 * verificador (score.mjs); os arquivos do pack só explicam em que ponto ela está.
 */
export function requirements(p) {
  const s = p.score, refused = refusals(p);
  const rows = [];
  const add = (id, label, state, text) => {
    const why = refused.get(id);
    if (why && ['ok', 'waived'].includes(state)) {
      const first = why.find((w) => !w.stale) || why[0];
      [state, text] = [first.stale ? 'stale' : 'blocked', first.text];
    } else if (s && !why && !['ok', 'waived'].includes(state) && (p.sealed || id !== 'preparo')) {
      [state, text] = p.sealed && ['todo', 'run'].includes(state) ? ['waived', 'sem registro nesta run'] : ['ok', p.sealed ? 'aceito no fechamento' : 'aceito pelo verificador'];
    }
    rows.push({ id, label, state, text });
  };
  const gate = (id) => (s?.gates || []).find((g) => g.id === id)?.ok;

  const total = p.tasks.length, done = count(p, 'DONE'), stuck = count(p, 'BLOCKED');
  const spec = p.meta.spec_status === 'confirmed' && p.meta.spec, map = ['atlas', 'manual', 'greenfield'].includes(p.hooksPack.archMap.source);
  add('preparo', 'Spec, mapa e plano', spec && map && total ? 'ok' : p.tasks.some((t) => t.status !== 'OPEN') ? 'blocked' : spec || map || total ? 'run' : 'todo',
    [!spec && 'falta confirmar o spec', !map && 'falta o mapa de arquitetura', !total && 'falta o plano'].filter(Boolean).join('; ') || 'spec confirmado, mapa e plano prontos');

  const weak = p.tasks.filter((t) => t.status === 'DONE' && !t.validation_ok).length;
  add('tasks', 'Tasks', !total ? 'todo' : stuck ? 'blocked' : done < total ? (done || count(p, 'IN_PROGRESS') ? 'run' : 'todo') : weak ? 'bad' : 'ok',
    !total ? 'ainda não planejadas' : [`${done} de ${total} prontas`, stuck && plural(stuck, 'bloqueada', 'bloqueadas'), weak && `${weak} sem prova de teste`].filter(Boolean).join(', '));

  const t = p.tests;
  add('testes', 'Suíte de testes', !t.present ? 'todo' : s?.tests_ok ? 'ok' : 'bad',
    !t.present ? 'roda depois de integrar as tasks' : t.failed ? plural(t.failed, 'teste falhou', 'testes falharam') : !s?.tests_ok ? 'resultado incompleto: faltam comando, aprovados ou falhas' : t.passed != null ? `${t.passed} passaram` : t.total != null ? `${t.total} executados, nenhuma falha` : 'passou');
  const c = p.coverage;
  add('cobertura', 'Cobertura', c.pct == null ? 'todo' : s?.coverage?.ok ? 'ok' : 'bad', c.pct == null ? `mínimo ${c.floor}%` : `${pct(c.pct)}, mínimo ${c.floor}%${c.ok && !s?.coverage?.ok ? ': medição inválida' : ''}`);
  const im = p.immutability;
  add('contratos', 'Contratos preservados', !im ? 'todo' : gate('immutability') ? 'ok' : 'bad', !im ? 'testes do que não pode mudar' : gate('immutability') ? plural(im.names.length, 'teste', 'testes') : GATE.immutability[1]);

  const votes = AXES.map((a) => p.reviews[a].verdict);
  const approved = votes.filter((v) => v === 'APPROVE').length;
  add('revisoes', 'Revisões', votes.includes('REJECT') || (approved === 3 && gate('review') === false) ? 'bad' : approved === 3 ? 'ok' : votes.some(Boolean) ? 'run' : 'todo',
    approved === 3 && gate('review') === false ? GATE.review[1] : `${approved} de 3 aprovadas`);

  const hookRows = p.hooksPack.verdict?.rows || p.hooksPack.verdict?.hooks || [];
  const others = HOOKS.filter((id) => id !== 'ui-acceptance');
  const ran = others.filter((id) => p.hooksPack.hooks[id].present);
  const rejected = ran.filter((id) => p.hooksPack.hooks[id].verdict === 'REJECT' && (hookRows.find((r) => r.hook === id)?.blocking ?? true));
  add('hooks', 'Hooks de verificação', rejected.length ? 'bad' : ran.length < others.length ? (ran.length ? 'run' : 'todo') : 'ok',
    rejected.length ? rejected.map((id) => HOOK_LABELS[id]).join(', ') : `${ran.length} de ${others.length} executados`);

  const ui = p.hooksPack.hooks['ui-acceptance'], scope = p.hooksPack.ui.scope;
  const off = scope.touched && scope.bypass && p.meta.ui_drive === 'off';
  add('ui', 'Aceitação de UI', ...(scope.touched === false ? ['waived', 'a mudança não toca telas'] : off ? ['waived', 'desligada pelo usuário']
    : ui.verdict === 'REJECT' ? ['bad', 'tela reprovada'] : ui.verdict === 'APPROVE' ? ['ok', 'telas conferidas no navegador'] : ui.verdict === 'OPEN' ? ['blocked', ui.summary || 'não foi possível concluir']
      : ['todo', scope.touched ? plural(scope.screens, 'tela a conferir', 'telas a conferir') : 'telas afetadas ainda não definidas']));

  const w = p.worktrees, slices = w?.slices || [];
  const left = slices.filter((x) => !(x.merged && x.removed)).length;
  add('worktrees', 'Integração e limpeza', w?.skipped ? 'waived' : !slices.length ? 'todo' : left ? 'run' : 'ok',
    w?.skipped ? 'sem worktrees nesta run' : !slices.length ? 'worktrees ainda não criadas' : left ? `${slices.filter((x) => x.merged).length} de ${slices.length} integradas` : `${slices.length} de ${slices.length} integradas e removidas`);

  const g = p.projectGates.gates, names = (rows) => rows.map((x) => x.name).join(', ');
  const broken = g.filter((x) => x.status === 'FAILED'), waiting = g.filter((x) => !['DONE', 'N/A', 'FAILED'].includes(x.status));
  const met = g.length - broken.length - waiting.length;
  add('gates', 'Gates do projeto', broken.length ? 'bad' : !p.projectGates.present ? 'todo' : waiting.length ? (met ? 'run' : 'todo') : 'ok',
    !g.length ? (p.projectGates.present ? 'nenhum registrado' : 'ainda não conferidos') : [`${met} de ${g.length} cumpridos`, broken.length && `falhou: ${names(broken)}`, waiting.length && `falta: ${names(waiting)}`].filter(Boolean).join('; '));

  const f = p.reviews.final, fr = s?.final_review;
  add('final', 'Revisão final', f.verdict === 'REJECT' ? 'bad' : f.verdict === 'APPROVE' ? (fr && !fr.ok ? 'stale' : 'ok') : p.sealed ? 'waived' : 'todo',
    f.present ? (f.verdict === 'APPROVE' && fr && !fr.ok ? fr.reasons[0] : `${f.verdict === 'REJECT' ? 'reprovada por ' : ''}${f.reviewer?.agent || 'revisor'}${f.reviewer?.llm ? ` (${f.reviewer.llm})` : ''}, rodada ${f.round ?? 1}`)
      : p.sealed ? 'run anterior a esta etapa' : p.meta.final_reviewer ? `será feita por ${p.meta.final_reviewer.agent_only ? 'outro agente' : p.meta.final_reviewer.llm}` : 'falta escolher quem revisa');

  const ci = s?.ci;
  add('ci', 'CI remoto', ...(ci?.ok ? (ci.waiver ? ['waived', `dispensado pelo usuário: ${ci.waiver.reason}`] : !ci.required ? ['waived', ci.reason || 'não exigido'] : ['ok', `verde em ${String(ci.sha).slice(0, 8)}`])
    : !ci?.status ? (p.sealed ? ['waived', 'run anterior a esta etapa'] : ['todo', p.meta.ci?.push ? 'espera o push da branch' : 'falta combinar se a run faz push e espera o CI'])
      : [ci.waiver || ['success', 'not-required'].includes(ci.status) ? 'stale' : ci.status === 'failure' ? 'bad' : ci.status === 'pending' ? 'run' : 'blocked', ci.reasons?.[0] || 'ainda não conferido']));
  return rows;
}
export const settled = (r) => ['ok', 'waived'].includes(r.state);

const STEP_HREF = { implement: 'panel-tasks', worktrees: 'q-worktrees', clean: 'q-worktrees', immutability: 'q-testes', 'ui-acceptance': 'q-ui', review: 'q-revisoes', score: 'q-score', 'project-gates': 'q-gates', 'final-review': 'q-final', ci: 'q-ci' };
function attention(p, reqs) {
  const items = [];
  const add = (state, text, href) => items.push({ state, text, href });
  if (p.meta.blocked_on) add('blocked', `Run bloqueada: ${typeof p.meta.blocked_on === 'string' ? p.meta.blocked_on : JSON.stringify(p.meta.blocked_on)}`);
  for (const t of p.tasks) {
    const reasons = t.progress?.blockers || [];
    if (t.status === 'BLOCKED' || (t.status === 'IN_PROGRESS' && reasons.length)) add('blocked', `${t.id} parada: ${reasons.join('; ') || t.title}`, `task-${t.id}`);
  }
  for (const x of p.steps) if (x.status === 'failed' && !x.inferred) add('bad', `Etapa com problema: ${x.label}${x.note ? `: ${x.note}` : ''}`, STEP_HREF[x.id] || 'q-preparo');
  for (const r of reqs) if (['bad', 'stale', 'blocked'].includes(r.state) && r.id !== 'tasks') add(r.state, `${r.label}: ${r.text}`, r.id === 'tasks' ? 'panel-tasks' : `q-${r.id}`);
  const weak = p.tasks.filter((t) => t.status === 'DONE' && !t.validation_ok);
  if (weak.length) add('bad', `Sem prova de teste: ${weak.slice(0, 5).map((t) => t.id).join(', ')}${weak.length > 5 ? ` e mais ${weak.length - 5}` : ''}`, `task-${weak[0].id}`);
  const unmet = (id) => !settled(reqs.find((r) => r.id === id));
  const blocking = (h) => (p.score?.hooks?.hooks || []).find((r) => r.hook === h)?.blocking ?? true;
  const sources = [
    ...AXES.filter(() => unmet('revisoes')).map((a) => [AXIS_LABEL[a], p.reviews[a], 'q-revisoes']),
    ...(unmet('final') ? [[AXIS_LABEL.final, p.reviews.final, 'q-final']] : []),
    // Achado que o usuário dispensou não trava mais nada.
    ...HOOKS.filter(blocking).map((h) => [HOOK_LABELS[h], p.hooksPack.hooks[h], h === 'ui-acceptance' ? 'q-ui' : 'q-hooks']),
  ];
  for (const [name, r, href] of sources) {
    const open = (r.findings || []).filter((f) => f.status === 'open' || (f.status === 'wontfix' && SEVERE.includes(f.severity)));
    if (open.length) add('bad', `${name}: ${open[0].title}${open.length > 1 ? ` (e mais ${open.length - 1})` : ''}`, href);
  }
  return items;
}

/** Trabalho anunciado como iniciado e ainda sem desfecho. Início e fim se casam por tipo e `id`. */
function running(p) {
  const open = new Map();
  for (const e of p.events) {
    if (!['tests', 'ui', 'review', 'ci', 'worktree'].includes(e.kind) || e.state === 'info') continue;
    // Teste sem `id` é a suíte final, a que o carimbo de tests.json encerra.
    const key = `${e.kind}:${e.id || e.task || (e.kind === 'tests' ? 'suite' : '')}`;
    if (e.state === 'started') { open.delete(key); open.set(key, e); }
    // O carimbo da revisão traz o eixo; quem anunciou sem `id` também é encerrado por ele.
    else if (!open.delete(key) && e.kind === 'review') open.delete('review:');
  }
  return [...open.values()].filter((e) => Date.parse(p.generatedAt) - Date.parse(e.at) < RUNNING_FOR);
}

export function currentStep(p) {
  const active = p.steps.filter((s) => s.status === 'in_progress'), failed = p.steps.find((s) => s.status === 'failed' && !s.inferred);
  return p.steps.find((s) => s.current) || active.filter((s) => !s.inferred).at(-1) || failed || active.at(-1) || p.steps.find((s) => ['pending', 'stale', 'failed'].includes(s.status)) || null;
}

/** O texto pode trazer links próprios; dentro de outro link, ficam só as palavras. */
const link = (href, inner) => (href ? `<a href="#${esc(href)}">${inner.replace(/<\/?a\b[^>]*>/g, '')}</a>` : `<span>${inner}</span>`);

export function feed(p, events) {
  const known = new Set(p.tasks.map((t) => t.id));
  return `<ol class="feed">${events.map((e) => `<li>${icon(EVENT_STATE[e.state])}<div class="feed-body"><div>${known.has(e.task) ? link(`task-${e.task}`, inline(e.text)) : inline(e.text)}</div>
    ${e.detail || e.by ? `<div class="muted small">${[e.detail, e.by && `por ${e.by}`].filter(Boolean).map(esc).join(' · ')}</div>` : ''}</div>
    <span class="feed-time">${when(e.at, { rel: true })}</span></li>`).join('')}</ol>`;
}

export function stepper(p) {
  const cur = isOpen(p) ? currentStep(p) : null;
  return `<ol class="steps" aria-label="Etapas da run">${p.steps.map((s) => {
    const st = stepState(s);
    return `<li class="step ${st}${s === cur ? ' current' : ''}"${s === cur ? ' aria-current="step"' : ''} title="${esc(`${s.label}: ${STATE[st][1]}`)}"><span class="seg"></span>${icon(st)}<span class="step-name">${esc(s.label)}</span><span class="sr">${esc(STATE[st][1])}</span></li>`;
  }).join('')}</ol>`;
}

export function headline(p) {
  if (!isOpen(p)) return p.sealed ? ['ok', 'Run fechada', 'Todas as verificações passaram. É o resultado do fechamento: mudanças posteriores no código não foram verificadas.'] : ['blocked', 'Fechada sem selo válido', 'Os registros mudaram depois do fechamento, ou a run é de uma versão antiga.'];
  if (p.score?.closable) return ['ok', 'Pronta para fechar', 'Nenhuma pendência. Falta executar o fechamento.'];
  const step = currentStep(p), stuck = count(p, 'BLOCKED');
  const doing = count(p, 'IN_PROGRESS');
  const text = p.tasks.length ? [`${count(p, 'DONE')} de ${p.tasks.length} tasks prontas`, doing && `${doing} em execução`, stuck && plural(stuck, 'bloqueada', 'bloqueadas')].filter(Boolean).join(', ') : 'As tasks ainda não foram planejadas';
  if (p.meta.blocked_on) return ['blocked', 'Run bloqueada', text];
  const name = step?.label.replace(/^[A-Z](?=[a-zà-ú])/, (c) => c.toLowerCase());
  if (step?.status === 'failed' && !step.inferred) return ['bad', `Com problema: ${name}`, step.note || text];
  return ['run', step ? `Em andamento: ${name}` : 'Em andamento', text];
}

function taskNow(t) {
  const who = t.authors.at(-1), g = t.progress;
  return `<article class="now-task ${taskState(t.status)}"><header>${icon(taskState(t.status))}<a href="#task-${esc(t.id)}"><code>${esc(t.id)}</code> ${esc(t.title)}</a></header>
    ${g ? `<p>${inline(g.summary)}</p>${g.blockers.length ? `<p class="small"><strong>Impedimento:</strong> ${g.blockers.map(inline).join('; ')}</p>` : ''}${g.next.length ? `<p class="small muted">A seguir: ${g.next.slice(0, 2).map(inline).join('; ')}</p>` : ''}` : '<p class="muted small">Sem relato do executor até agora.</p>'}
    <footer class="muted small">${[who?.agent && esc(`${who.agent}${who.llm ? ` (${who.llm})` : ''}`), t.worktree != null && `worktree ${esc(t.worktree)}`, g && `relato ${when(g.at, { rel: true })}`].filter(Boolean).join(' · ')}</footer></article>`;
}

export function now(p) {
  const reqs = requirements(p), open = isOpen(p);
  const alerts = open ? attention(p, reqs) : [];
  const doing = p.tasks.filter((t) => t.status === 'IN_PROGRESS');
  const done = count(p, 'DONE'), total = p.tasks.length;
  const ready = p.tasks.filter((t) => t.status === 'OPEN' && t.depends_on.every((d) => p.tasks.find((x) => x.id === d)?.status === 'DONE'));
  const approved = AXES.filter((a) => p.reviews[a].verdict === 'APPROVE').length;
  const req = (id) => reqs.find((r) => r.id === id);
  const tile = (href, label, value, sub, extra = '') => `<a class="tile" href="#${href}"><span class="tile-label">${esc(label)}</span><span class="tile-value">${value}</span>${extra}<span class="tile-sub">${sub}</span></a>`;
  const of = (n) => `<span class="of"> de ${n}</span>`;
  const t = p.tests, c = p.coverage;
  const tiles = `<div class="tiles">
    ${tile('panel-tasks', 'Tasks prontas', total ? `${done}${of(total)}` : '—', total ? esc([doing.length && `${doing.length} em execução`, count(p, 'OPEN') && `${count(p, 'OPEN')} a fazer`].filter(Boolean).join(', ') || 'todas concluídas') : 'ainda não planejadas', total ? meter(done, total, { state: done === total ? 'ok' : 'run', label: `${done} de ${total} tasks prontas` }) : '')}
    ${tile('q-testes', 'Suíte final', t.present && t.passed != null ? `${t.passed}${of(t.total ?? t.passed)}` : '—', `${icon(req('testes').state)} ${esc(t.present ? (t.failed ? plural(t.failed, 'falhou', 'falharam') : STATE[req('testes').state][1]) : 'ainda não rodou')}`)}
    ${tile('q-cobertura', 'Cobertura', esc(pct(c.pct)), `${icon(req('cobertura').state)} mínimo ${esc(c.floor)}%`, c.pct == null ? '' : meter(c.pct, 100, { state: c.ok && settled(req('cobertura')) ? 'ok' : c.ok ? 'run' : 'bad', floor: c.floor, label: `Cobertura ${pct(c.pct)}, mínimo ${c.floor}%` }))}
    ${tile('q-revisoes', 'Revisões aprovadas', `${approved}${of(3)}`, `${icon(req('final').state)} revisão final: ${esc(STATE[req('final').state][1].toLowerCase())}`)}
  </div>`;
  const busy = running(p);
  const shown = doing.slice(0, 6);
  const activity = open ? `<section class="card"><h2>Acontecendo agora</h2>
      ${busy.length ? feed(p, busy) : ''}
      ${shown.map(taskNow).join('')}${doing.length > shown.length ? `<p><a href="#panel-tasks">e mais ${doing.length - shown.length} em execução</a></p>` : ''}
      ${!doing.length && !busy.length ? `<p>Nenhuma task em execução.${currentStep(p) ? ` Etapa: <strong>${esc(currentStep(p).label)}</strong>.` : ''}${currentStep(p)?.note ? ` <span class="muted">${inline(currentStep(p).note)}</span>` : ''}</p>` : ''}
      ${p.meta.next_step ? `<p class="small muted">Próximo passo registrado: ${esc(p.meta.next_step)}</p>` : ''}
      ${ready.length ? `<h3>Próximas na fila</h3><ul class="queue">${ready.slice(0, 4).map((x) => `<li>${icon('todo')}<a href="#task-${esc(x.id)}"><code>${esc(x.id)}</code> ${esc(x.title)}</a></li>`).join('')}</ul>${ready.length > 4 ? `<p class="small muted">e mais ${ready.length - 4} liberadas</p>` : ''}` : ''}
    </section>` : '';
  const recent = p.events.slice(-8).reverse();
  const missing = reqs.filter((r) => !settled(r)).length;
  return `${alerts.length ? `<section class="card alert"><h2>Precisa de atenção <span class="count">${alerts.length}</span></h2><ul class="alerts">${alerts.slice(0, 6).map((a) => `<li>${icon(a.state)}${link(a.href, inline(a.text))}</li>`).join('')}</ul>
      ${alerts.length > 6 ? `<details class="more" id="more-alerts"><summary>mostrar mais ${alerts.length - 6}</summary><ul class="alerts">${alerts.slice(6).map((a) => `<li>${icon(a.state)}${link(a.href, inline(a.text))}</li>`).join('')}</ul></details>` : ''}</section>` : ''}
    ${tiles}
    <div class="cols"><div>${activity}
      <section class="card"><h2>Últimos acontecimentos</h2>${recent.length ? feed(p, recent) : '<p class="muted">Nada registrado ainda.</p>'}${p.events.length > recent.length ? '<p><a href="#panel-historico">ver o histórico completo</a></p>' : ''}</section></div>
    <section class="card"><h2>${open ? 'Para fechar a run' : 'Verificações do fechamento'}${open ? ` <span class="muted small">${missing ? `${missing === 1 ? 'falta' : 'faltam'} ${missing} de ${reqs.length}` : 'nada pendente'}</span>` : ''}</h2>
      <ul class="reqs">${reqs.map((r) => `<li class="${r.state}">${icon(r.state)}<div><a href="#${r.id === 'tasks' ? 'panel-tasks' : `q-${r.id}`}">${esc(r.label)}</a><span class="sr">: ${esc(STATE[r.state][1])}</span><div class="muted small">${esc(r.text)}</div></div></li>`).join('')}</ul></section></div>`;
}
export { chip, duration };
