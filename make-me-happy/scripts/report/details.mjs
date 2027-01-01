/** Abas de detalhe: tasks, qualidade, plano e histórico. */
import { esc, inline, renderMarkdown } from './markdown.mjs';
import { AXES, HOOKS, HOOK_LABELS } from './load-pack.mjs';
import { AXIS_LABEL, feed, requirements, settled, stepState } from './now.mjs';
import { STATE, TASK_GROUPS, bars, chip, codeBlock, codeChip, duration, empty, icon, listOf, md, meter, pct, plural, severity, taskLabel, taskState, when } from './ui.mjs';

const kv = (label, value) => (value ? `<div class="kv"><span class="k">${esc(label)}</span><div>${value}</div></div>` : '');
const plain = (items) => `<ul class="plain">${items.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`;
const allText = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const more = (id, title, body, open = false) => `<details class="more" id="${esc(id)}"${open ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
const table = (head, rows) => `<div class="table"><table><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const row = (head, ...cells) => `<tr><th scope="row">${head}</th>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const pre = (text) => `<pre class="code"><code>${esc(text)}</code></pre>`;
const command = (cmd) => (cmd ? `<p class="small"><code>$ ${esc(cmd)}</code></p>` : '');

// ---------- tasks ----------

function evidence(label, e, state) {
  if (!e) return `<div class="evi"><strong>${esc(label)}</strong> <span class="muted small">não registrado</span></div>`;
  return `<div class="evi"><div>${icon(state)} <strong>${esc(label)}</strong>${e.test ? ` <code>${esc(e.test)}</code>` : ''}${e.file ? ` <span class="muted small">${esc(e.file)}</span>` : ''}</div>
    ${command(e.command)}${e.output ? pre(e.output) : ''}${e.text ? `<p class="small">${inline(e.text)}</p>` : ''}</div>`;
}
const VALIDATION = { check: 'Checagem', characterization: 'Comportamento preservado', 'red-green': 'Teste antes e depois' };

function proof(t) {
  const by = (e) => (e?.ok === true ? 'ok' : e?.ok === false ? 'bad' : 'todo');
  const said = (e, pass = 'passou', fail = 'falhou') => (!e ? '' : e.ok === true ? `: ${pass}` : e.ok === false ? `: ${fail}` : ': sem resultado registrado');
  if (t.validation === 'check')
    return `${t.validation_reason ? `<p class="small">${inline(t.validation_reason)}</p>` : ''}${t.checks.length ? t.checks.map((c, i) => evidence(`Checagem ${i + 1}${said(c)}`, c, by(c))).join('') : evidence('Checagem', null)}`;
  if (t.validation === 'characterization') return evidence(`Antes${said(t.before)}`, t.before, by(t.before)) + evidence(`Depois${said(t.after)}`, t.after, by(t.after));
  // Falhar antes da mudança é o resultado esperado; passar é que seria problema.
  const r = t.reversal;
  return evidence(`Antes${said(t.red, 'passou, mas deveria falhar', 'falhou, como esperado')}`, t.red, { true: 'bad', false: 'ok' }[t.red?.ok] || 'todo') + evidence(`Depois${said(t.green)}`, t.green, by(t.green))
    + (r ? `<div class="evi">${icon(r.done ? 'ok' : 'todo')} <strong>${r.done ? 'Sem a mudança, o teste volta a falhar' : 'Reversão não executada'}</strong>${r.text ? `<p class="small">${inline(r.text)}</p>` : ''}${r.output ? pre(r.output) : ''}</div>` : '');
}

function taskRow(t, ids) {
  const search = [t.id, t.title, t.description, ...t.files, ...t.refs, t.red?.test || ''].join(' ').toLowerCase();
  const g = t.progress;
  const facts = [
    t.worktree != null && `worktree ${t.worktree}`, t.authors.at(-1)?.agent, t.tests_added > 0 && plural(t.tests_added, 'teste', 'testes'),
    t.files.length > 0 && plural(t.files.length, 'arquivo', 'arquivos'),
  ].filter(Boolean);
  return `<details class="task" id="task-${esc(t.id)}" data-status="${esc(t.status)}" data-wt="${esc(t.worktree ?? '')}" data-search="${esc(search)}">
    <summary>${icon(taskState(t.status))}<code class="tid">${esc(t.id)}</code><span class="ttitle">${esc(t.title)}</span><span class="tfacts muted small">${facts.map(esc).join(' · ')}</span>${t.status === 'DONE' && !t.validation_ok ? chip('bad', 'Sem prova de teste') : ''}<span class="sr">${esc(taskLabel(t.status))}</span></summary>
    <div class="task-body">
      ${g ? `<aside class="report"><strong>Relato do executor</strong> <span class="muted small">${when(g.at, { rel: true })}, ainda não validado</span><p>${inline(g.summary)}</p>
        ${[['completed', 'Feito'], ['next', 'A seguir'], ['blockers', 'Impedimentos'], ['files', 'Arquivos']].filter(([k]) => g[k].length).map(([k, label]) => kv(label, plain(g[k]))).join('')}</aside>` : ''}
      ${t.description ? md(t.description) : ''}
      ${t.acceptance.length ? kv('Aceite', plain(t.acceptance)) : ''}
      ${t.status !== 'OPEN' ? `<h4>${esc(VALIDATION[t.validation])} ${t.validation_ok ? chip('ok', 'Provado') : t.status === 'DONE' ? chip('bad', 'Incompleto') : chip('todo', 'Pendente')}</h4><div class="evis">${proof(t)}</div>` : ''}
      ${t.evidenceText ? kv('Evidência', inline(t.evidenceText)) : ''}
      ${t.tests.length ? kv('Testes', listOf(t.tests, { id: `task-${t.id}-tests`, label: 'testes' })) : ''}
      ${t.files.length ? kv('Arquivos', listOf(t.files, { id: `task-${t.id}-files`, label: 'arquivos' })) : ''}
      ${t.commits.length ? kv('Commits', `<ul class="plain">${t.commits.map((c) => `<li><code>${esc(c.sha.slice(0, 10))}</code> ${esc(c.message || '')}</li>`).join('')}</ul>`) : ''}
      ${t.depends_on.length ? kv('Depende de', t.depends_on.map((d) => (ids.has(d) ? `<a href="#task-${esc(d)}"><code>${esc(d)}</code></a>` : `<code>${esc(d)}</code> (não existe)`)).join(' ')) : ''}
      ${t.refs.length ? kv('Referências', t.refs.map((r) => `<code>${esc(r)}</code>`).join(' ')) : ''}
      ${t.authors.length ? kv('Feita por', esc(t.authors.map((a) => `${a.agent}${a.llm ? ` (${a.llm})` : ''}`).join(', '))) : ''}
      ${t.notes ? kv('Notas', md(t.notes)) : ''}
    </div></details>`;
}

export function tasks(p) {
  if (!p.tasks.length) return `<div class="card"><h2>Tasks</h2>${empty('Lista de tasks', { file: 'TASKS.json', by: 'planner', hint: 'Aparece quando o planejamento terminar.' })}</div>`;
  const known = [...new Set([...TASK_GROUPS, ...p.tasks.map((t) => t.status)])], ids = new Set(p.tasks.map((t) => t.id));
  const statuses = known.filter((s) => p.tasks.some((t) => t.status === s));
  const trees = [...new Set(p.tasks.map((t) => t.worktree).filter((x) => x != null))].sort((a, b) => a - b);
  return `<div class="filters" role="search">
      <label class="sr" for="task-q">Buscar tasks</label><input id="task-q" type="search" placeholder="Buscar por código, título ou arquivo" autocomplete="off"/>
      <label class="sr" for="task-status">Situação</label><select id="task-status"><option value="">Todas as situações</option>${known.map((s) => `<option value="${esc(s)}">${esc(taskLabel(s))} (${p.tasks.filter((t) => t.status === s).length})</option>`).join('')}</select>
      ${trees.length > 1 ? `<label class="sr" for="task-wt">Worktree</label><select id="task-wt"><option value="">Todas as worktrees</option>${trees.map((w) => `<option value="${esc(w)}">Worktree ${esc(w)}</option>`).join('')}</select>` : ''}
      <button type="button" class="ghost" id="task-expand">Abrir todas</button><span class="muted small" id="task-count" aria-live="polite"></span></div>
    ${statuses.map((s) => {
      const rows = p.tasks.filter((t) => t.status === s);
      return `<section class="group"><h2>${esc(taskLabel(s))} <span class="count">${rows.length}</span></h2>${rows.map((t) => taskRow(t, ids)).join('')}</section>`;
    }).join('')}
    <p class="muted" id="task-none" hidden>Nenhuma task corresponde ao filtro.</p>`;
}

// ---------- qualidade ----------

function findings(list) {
  if (!list.length) return '';
  return `<ul class="findings">${list.map((f) => {
    const facts = [
      f.rule, f.kind, f.canonical && `fonte canônica: ${f.canonical}`, f.owasp, f.catalog, f.source && `fonte: ${f.source}`,
      f.spec_ref && `spec ${f.spec_ref}`, f.arch_ref, f.count, f.followup && 'proposta para depois, não bloqueia',
    ].filter(Boolean);
    return `<li><div class="f-head">${severity(f.severity)}<strong>${esc(f.title)}</strong>${codeChip(f.status, { OPEN: ['bad', 'Em aberto'] })}</div>
      ${f.file ? `<div class="small"><code>${esc(f.file)}${f.line != null ? `:${esc(f.line)}` : ''}</code></div>` : ''}${f.description ? `<div class="small">${inline(f.description)}</div>` : ''}
      ${f.fix ? `<div class="small muted">Correção: ${inline(String(f.fix))}</div>` : ''}${facts.length ? `<div class="small muted">${facts.map(esc).join(' · ')}</div>` : ''}</li>`;
  }).join('')}</ul>`;
}

function reviewBlock(p, a) {
  const r = p.reviews[a];
  if (!r.present) return `<div class="sub">${empty(AXIS_LABEL[a], { file: `reviews/${a}.json`, by: a === 'final' ? 'revisor independente' : `${a}-reviewer` })}</div>`;
  const mode = a === 'final' && { 'other-llm': 'outro LLM', 'other-agent': 'outro agente, mesmo LLM' }[p.score?.final_review?.mode];
  const who = r.reviewer ? `<p class="small"><strong>${esc(r.reviewer.agent)}</strong> (${esc(r.reviewer.llm)})${mode ? `, ${mode}` : ''}, ${plural(r.files_reviewed, 'arquivo lido', 'arquivos lidos')}${r.files_skipped.length ? `, ${plural(r.files_skipped.length, 'dispensado', 'dispensados')} com motivo` : ''}</p>
    ${r.fallback_reason ? `<p class="small muted">Por que não outro LLM: ${inline(r.fallback_reason)}</p>` : ''}` : '';
  return `<div class="sub" id="rv-${a}"><h3>${esc(AXIS_LABEL[a])} ${codeChip(r.verdict)}${r.round > 1 ? `<span class="muted small">rodada ${esc(r.round)}</span>` : ''}</h3>
    ${who}${r.summary ? `<p>${inline(r.summary)}</p>` : ''}
    ${r.rounds.length > 1 ? `<ol class="rounds">${r.rounds.map((x) => `<li><span class="muted small">Rodada ${esc(x.round)}</span> ${codeChip(x.verdict)}${x.findings.length ? ` <span class="muted small">${plural(x.findings.length, 'achado', 'achados')}</span>` : ''}${x.summary && x.summary !== r.summary ? `<div class="small">${inline(x.summary)}</div>` : ''}</li>`).join('')}</ol>` : ''}
    ${findings(r.findings) || (r.structured ? '<p class="muted small">Sem achados.</p>' : '')}
    ${r.md ? more(`md-${a}`, 'Texto completo da revisão', md(r.md, { headingOffset: 2, idPrefix: `rv-${a}-` }), !r.structured) : ''}</div>`;
}

function prepBody(p) {
  const a = p.hooksPack.archMap, d = p.hooksPack.diffFacts;
  const source = { atlas: 'atlas do projeto', manual: 'levantado à mão', greenfield: 'projeto novo', pending: 'pendente' }[a.source] || a.source;
  const status = { confirmed: 'confirmado', draft: 'rascunho' }[p.spec.status] || p.spec.status;
  return `${kv('Spec', p.spec.path ? `<code>${esc(p.spec.path)}</code> ${esc(status || '')}` : 'ainda não definido')}
    ${kv('Mapa de arquitetura', a.present ? esc([source, a.style, a.libs && plural(a.libs, 'biblioteca', 'bibliotecas'), a.adrs && plural(a.adrs, 'decisão registrada', 'decisões registradas'), a.containers && plural(a.containers, 'componente', 'componentes')].filter(Boolean).join(', ')) : 'ainda não registrado')}
    ${kv('Plano', p.tasks.length ? `${plural(p.tasks.length, 'task', 'tasks')}${p.meta.kind || p.tasksDoc?.kind ? `, ${esc(p.meta.kind || p.tasksDoc.kind)}` : ''}` : 'ainda sem tasks')}
    ${kv('Mudança até agora', d.present ? esc([plural(d.files, 'arquivo', 'arquivos'), plural(d.commits, 'commit', 'commits'), plural(d.depsNew, 'dependência nova', 'dependências novas'), plural(d.routes, 'rota', 'rotas'), plural(d.migrations, 'migração', 'migrações')].join(', ')) : '')}
    ${kv('Commit de partida', p.meta.head ? `<code>${esc(String(p.meta.head).slice(0, 10))}</code>` : '')}`;
}

function testsBody(p) {
  const t = p.tests;
  if (!t.present) return `${empty('Suíte final', { file: 'tests.json', by: 'orquestrador', hint: 'Roda sobre o código já integrado.' })}${command(t.cmd)}${t.log ? `<p class="small">${inline(t.log)}</p>` : ''}`;
  const facts = [['Passaram', t.passed], ['Falharam', t.failed], ['Pulados', t.skipped], ['Total', t.total], ['Duração', t.duration_s != null ? `${t.duration_s}s` : null]].filter(([, v]) => v != null);
  const suites = t.suites.map((s) => ({ name: s.name, value: s.passed || 0, sub: s.failed ? plural(s.failed, 'falha', 'falhas') : '', state: s.failed ? 'bad' : 'ok' }));
  return `<dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>${command(t.cmd)}
    ${bars(suites, { max: Math.max(1, ...t.suites.map((s) => (s.passed || 0) + (s.failed || 0))), unit: '', label: 'Testes que passaram por suíte' })}
    ${t.log ? more('test-log', 'Saída da suíte', pre(t.log)) : ''}`;
}

function coverageBody(p) {
  const c = p.coverage;
  if (c.pct == null && !c.present) return empty('Cobertura', { file: 'coverage.json', by: 'orquestrador', hint: `O mínimo desta run é ${c.floor}%.` });
  const rows = c.breakdown.map((r) => ({ name: r.name, value: r.pct, sub: r.covered != null && r.total != null ? `${r.covered}/${r.total}` : '' }));
  return `${meter(c.pct ?? 0, 100, { state: c.ok ? 'ok' : 'bad', floor: c.floor, label: `Cobertura ${pct(c.pct)}, mínimo ${c.floor}%` })}
    ${kv('Ferramenta', esc(c.tool || ''))}${kv('Relatório', c.report ? `<code>${esc(c.report)}</code>` : '')}${kv('Medida', c.measured_at ? when(c.measured_at) : '')}
    ${[...c.scope, ...(c.history ? [c.history] : [])].map((s) => `<p class="small muted">${inline(s)}</p>`).join('')}
    ${bars(rows, { floor: c.floor, label: 'Cobertura por módulo' })}`;
}

function contractsBody(p) {
  const im = p.immutability;
  if (!im) return empty('Testes de contrato', { file: 'immutability.json', by: 'immutability', hint: 'Provam que o que já existia não mudou.' });
  return `${command(im.command)}${im.names.length ? listOf(im.names, { id: 'im-names', label: 'testes de contrato', limit: 10 }) : ''}
    ${im.notes.map((n) => more(`im-${n.key}`, esc(n.key), typeof n.value === 'string' ? md(n.value) : allText(n.value) ? plain(n.value) : codeBlock(n.value, { label: n.key }))).join('')}`;
}

const DEP_STATE = { ok: 'ok', current: 'ok', deprecated: 'bad', incompatible: 'bad', unsupported: 'bad' };
function hookBlock(p, id) {
  const h = p.hooksPack.hooks[id];
  if (!h.present) return `<div class="sub"><h3>${esc(HOOK_LABELS[id])} ${chip('todo', 'Não executado')}</h3></div>`;
  const deps = h.deps.map((d) => row(`<code>${esc(d.name)}</code>`, esc(d.current || '—'), esc(d.latest || '—'), chip(DEP_STATE[d.state] || 'todo', d.state)));
  return `<div class="sub"><h3>${esc(HOOK_LABELS[id])} ${codeChip(h.verdict, { OPEN: ['blocked', 'Sem conclusão'] })}${h.round > 1 ? `<span class="muted small">rodada ${esc(h.round)}</span>` : ''}</h3>
    ${h.summary ? `<p>${inline(h.summary)}</p>` : ''}
    ${deps.length ? more(`deps-${id}`, plural(deps.length, 'dependência', 'dependências'), table(['Dependência', 'Declarada', 'Última', 'Estado'], deps)) : ''}
    ${findings(h.findings)}</div>`;
}
function hooksBody(p) {
  const waivers = p.hooksPack.waivers;
  return `${HOOKS.filter((id) => id !== 'ui-acceptance').map((id) => hookBlock(p, id)).join('')}
    ${waivers.length ? `<div class="sub"><h3>Dispensados pelo usuário</h3><ul class="plain">${waivers.map((w) => `<li><strong>${esc(w.hook)} ${esc(w.finding)}</strong>: ${inline(w.reason)}</li>`).join('')}</ul></div>` : ''}`;
}

function uiBody(p) {
  const { scope, boot, e2e, journeys, gallery } = p.hooksPack.ui;
  const rows = journeys.map((j) => row(esc(j.screen), codeChip(j.verdict), j.steps_ok != null ? `${esc(j.steps_ok)} de ${esc(j.steps_total)}` : '—', esc(j.console), esc(j.network)));
  return `${hookBlock(p, 'ui-acceptance')}${kv('Escopo', esc(scope.how || ''))}
    ${boot.present ? kv('Aplicação', `<code>${esc(boot.cmd || '—')}</code> ${boot.ok === true ? chip('ok', 'No ar') : boot.ok === false ? chip('bad', 'Não subiu') : ''}`) : ''}
    ${e2e.present ? kv('Ponta a ponta', `<code>${esc(e2e.cmd || '—')}</code> ${e2e.ok ? chip('ok', 'Passou') : chip('bad', 'Falhou')}`) : ''}
    ${rows.length ? table(['Tela', 'Resultado', 'Passos', 'Erros no console', 'Erros de rede'], rows) : ''}
    ${gallery.length ? more('ui-shots', plural(gallery.length, 'captura de tela', 'capturas de tela'), `<div class="shots">${gallery.map((g) => `<figure><img src="${g.data}" alt="${esc(g.name)}" loading="lazy"/><figcaption>${esc(g.name)}</figcaption></figure>`).join('')}</div>`) : ''}`;
}

function worktreesBody(p) {
  const w = p.worktrees;
  if (w?.skipped) return `<p>${esc(w.reason || 'A run trabalhou direto na branch.')}</p>`;
  if (!w?.slices?.length) return empty('Worktrees', { file: 'worktrees.json', by: 'worktrees.mjs' });
  const yes = (v) => (v ? chip('ok', 'Sim') : chip('todo', 'Não'));
  return table(['Worktree', 'Branch', 'Tasks prontas', 'Integrada', 'Removida'], w.slices.map((s) => {
    const mine = p.tasks.filter((t) => String(t.worktree) === String(s.index));
    return row(esc(s.index), `<code>${esc(s.branch || '—')}</code>`, `${mine.filter((t) => t.status === 'DONE').length} de ${mine.length}`, yes(s.merged), yes(s.removed));
  }));
}

function gatesBody(p) {
  const g = p.projectGates;
  const rows = g.gates.map((x) => row(esc(x.name), codeChip(x.status, { DONE: ['ok', 'Cumprido'], OPEN: ['todo', 'Pendente'] }), x.source ? `<code>${esc(x.source)}</code>` : '—',
    `${x.evidence ? inline(String(x.evidence)) : '—'}${x.command ? `<div><code>${esc(x.command)}</code></div>` : ''}`));
  return `${g.inferred ? '<p class="muted small">Lista deduzida das revisões extras: project-gates.json não existe.</p>' : ''}${g.note ? `<p class="small">${inline(g.note)}</p>` : ''}
    ${rows.length ? table(['Gate', 'Situação', 'De onde vem', 'Evidência'], rows) : empty('Gates do projeto', { file: 'project-gates.json', by: 'orquestrador', hint: 'O que CLAUDE.md, AGENTS.md e CONTRIBUTING.md pedem.' })}
    ${p.extraReviews.map((r) => more(`extra-${r.name}`, `${esc(r.title)} ${r.verdict ? codeChip(r.verdict) : ''}`, md(r.md, { headingOffset: 2, idPrefix: `xr-${r.name}-` }))).join('')}`;
}

function ciBody(p) {
  const ci = p.score?.ci, d = p.ci;
  const checks = Array.isArray(d?.checks) ? d.checks : [], failed = Array.isArray(d?.failed) ? d.failed : [];
  const state = { success: ['ok', 'Passou'], failure: ['bad', 'Falhou'], pending: ['run', 'Em execução'], skipped: ['waived', 'Pulado'] };
  return `${ci?.waiver ? `<p>Dispensado pelo usuário: ${inline(ci.waiver.reason)}</p>` : ''}${ci?.reasons?.length ? plain(ci.reasons) : ''}
    ${d ? '' : empty('CI remoto', { file: 'ci.json', by: 'vigia de CI', hint: ci?.reason || 'Conferido depois do push.' })}
    ${d?.sha ? kv('Commit', `<code>${esc(String(d.sha).slice(0, 10))}</code>${d.branch ? ` em <code>${esc(d.branch)}</code>` : ''}`) : ''}
    ${d?.checked_at ? kv('Conferido', when(d.checked_at, { rel: true })) : ''}
    ${/^https?:\/\//.test(d?.url || '') ? kv('Execução', `<a href="${esc(d.url)}" rel="noopener noreferrer">abrir no servidor</a>`) : ''}
    ${checks.length ? `<ul class="plain checks">${checks.map((c) => `<li>${chip(...(state[c.state] || ['todo', c.state]))} ${esc(c.name)}</li>`).join('')}</ul>` : ''}
    ${failed.filter((f) => f?.log).map((f, i) => more(`ci-log-${i}`, `Log de ${esc(f.name)}`, pre(Array.isArray(f.log) ? f.log.join('\n') : f.log))).join('')}`;
}

const POINTS = { tasks: 'Todas as tasks prontas', 'red-green': 'Prova de teste por task', immutability: 'Contratos preservados', review: 'Três revisões aprovadas', worktrees: 'Worktrees integradas e removidas' };
function scoreBody(s) {
  return `<p class="muted small">Cinco critérios de 2 pontos. Dez pontos não bastam: a run só fecha com todas as verificações acima resolvidas.</p>
    ${table(['Critério', 'Pontos', 'Registro'], (s.gates || []).map((g) => {
      const detail = String(g.detail ?? '');
      return row(esc(POINTS[g.id] || g.id), `${icon(g.ok ? 'ok' : 'todo')} ${g.ok ? 2 : 0} de 2`, esc(detail.length > 160 ? `${detail.slice(0, 159)}…` : detail));
    }))}
    ${s.blockers?.length ? more('raw-blockers', 'Pendências como o verificador as registra', plain(s.blockers.map((b) => b.reason))) : ''}`;
}

const section = (id, title, text, body, { state, open = false } = {}) => `<details class="sec" id="${id}"${open ? ' open' : ''}>
    <summary>${state ? icon(state) : ''}<span class="sec-title">${esc(title)}</span><span class="muted small sec-text">${esc(text)}</span>${state ? `<span class="small">${esc(STATE[state][1])}</span>` : ''}</summary><div class="sec-body">${body}</div></details>`;

export function quality(p) {
  const body = {
    preparo: prepBody, testes: testsBody, cobertura: coverageBody, contratos: contractsBody, revisoes: (x) => AXES.map((a) => reviewBlock(x, a)).join(''),
    hooks: hooksBody, ui: uiBody, worktrees: worktreesBody, gates: gatesBody, final: (x) => reviewBlock(x, 'final'), ci: ciBody,
  };
  const s = p.score;
  return requirements(p).filter((r) => body[r.id]).map((r) => section(`q-${r.id}`, r.label, r.text, body[r.id](p), { state: r.state, open: ['bad', 'blocked'].includes(r.state) })).join('')
    + (s ? section('q-score', 'Pontuação', `${s.score} de 10`, scoreBody(s), { state: s.closable ? 'ok' : 'todo' }) : '');
}

// ---------- plano ----------

function diagram(source, title, n) {
  const id = `mmd-${n}`;
  const button = (attr, label, text) => `<button type="button" class="ghost" ${attr} aria-label="${label}">${text}</button>`;
  return `<figure class="mmd" data-mermaid="${id}"><figcaption><strong>${esc(title)}</strong><span class="mmd-tools">${button('data-zoom="in"', 'Aumentar', '+')}${button('data-zoom="out"', 'Diminuir', '−')}${button('data-zoom="reset"', 'Tamanho original', '100%')}${button('data-full', 'Tela cheia', '⛶')}</span></figcaption>
    <div class="mmd-stage" tabindex="0" aria-label="Diagrama ${esc(title)}, arraste para mover"><div class="mmd-canvas" id="${id}"><p class="muted">Desenhando…</p></div></div>
    <details class="more" id="${id}-box"><summary>Fonte do diagrama</summary><pre class="code"><code id="${id}-src">${esc(source)}</code></pre></details></figure>`;
}

function payloadsBody(p) {
  const pl = p.payloads;
  if (!pl.present) return empty('Entradas e saídas', { file: 'payloads.json', by: 'planner' });
  const context = pl.context.map((c) => kv(c.key, allText(c.value) ? plain(c.value) : typeof c.value === 'string' ? inline(c.value) : codeBlock(c.value, { label: c.key }))).join('');
  return `${pl.items.length ? '' : '<p class="muted">O spec não define entrada nem saída.</p>'}${context}
    ${pl.items.map((it, i) => `<details class="payload" id="payload-${i + 1}"><summary>${it.method ? `<span class="tag">${esc(it.method)}</span>` : ''}${it.path ? `<code>${esc(it.path)}</code>` : ''}<strong>${esc(it.name)}</strong>${it.responses.filter((r) => r.status != null).map((r) => `<span class="tag">${esc(r.status)}</span>`).join('')}</summary><div class="sec-body">
      ${it.notes.length ? plain(it.notes) : ''}<div class="pair">${it.request != null ? codeBlock(it.request, { label: 'Entrada' }) : ''}${it.responses.map((r) => codeBlock(r.body, { label: `Saída${r.status != null ? ` ${r.status}` : ''}${r.note ? ` · ${r.note}` : ''}` })).join('')}</div>
      ${it.refs.length ? kv('Referências', it.refs.map((r) => `<code>${esc(r)}</code>`).join(' ')) : ''}
      ${it.extra ? `<details class="more" id="payload-${i + 1}-extra"><summary>Outros campos</summary>${codeBlock(it.extra, { label: 'Outros campos' })}</details>` : ''}</div></details>`).join('')}`;
}

function specDoc(text, id) {
  const r = renderMarkdown(text, { idPrefix: `sdd-${id}-` });
  const toc = r.toc.filter((h) => h.level === 2 || h.level === 3);
  return `${toc.length > 3 ? `<nav class="toc" aria-label="Sumário"><ul>${toc.slice(0, 60).map((h) => `<li class="l${h.level}"><a href="#${esc(h.id)}">${esc(h.text)}</a></li>`).join('')}</ul></nav>` : ''}<div class="prose">${r.html}</div>`;
}

export function plan(p) {
  const s = p.spec;
  const diagrams = [...(p.flow?.trim() ? [['Fluxo da mudança', p.flow]] : []), ...p.diagrams.map((d) => [d.name, d.source])];
  const status = { confirmed: 'confirmado', draft: 'rascunho' }[s.status] || s.status;
  const summary = s.summary ? specDoc(s.summary, 'summary') : s.draft ? specDoc(s.draft, 'draft') : empty('Resumo do spec', { file: 'spec-summary.md', by: 'planner', hint: s.fullError });
  return section('plan-spec', 'O que foi pedido', [s.path, status, s.section].filter(Boolean).join(' · '), summary, { open: true })
    + section('plan-flow', 'Fluxo', diagrams.length ? plural(diagrams.length, 'diagrama', 'diagramas') : 'sem diagrama',
      diagrams.length ? `<p class="muted small">O desenho usa uma biblioteca da internet; sem conexão, aparece o texto do diagrama.</p>${diagrams.map(([title, src], i) => diagram(src, title, i + 1)).join('')}` : empty('Diagrama', { file: 'flow.mmd', by: 'planner' }), { open: diagrams.length > 0 })
    + section('plan-payloads', 'Entradas e saídas', p.payloads.items.length ? plural(p.payloads.items.length, 'exemplo', 'exemplos') : 'nenhum exemplo', payloadsBody(p))
    + (s.full ? section('plan-full', 'Spec completo', s.path, specDoc(s.full, 'full')) : '');
}

// ---------- histórico ----------

const MAX_EVENTS = 400;
export function history(p) {
  const events = [...p.events].reverse();
  const notes = [p.meta.scope, p.meta.note, p.meta.notes, p.meta.delivery_note].filter((x) => typeof x === 'string' && x.trim());
  const steps = p.steps.map((s) => row(esc(s.label), chip(stepState(s), s.status === 'done' ? 'Concluída' : STATE[stepState(s)][1]), when(s.started_at) || '—',
    s.started_at && s.finished_at && s.finished_at !== s.started_at ? esc(duration(Date.parse(s.finished_at) - Date.parse(s.started_at))) : '—', s.note ? inline(s.note) : ''));
  return `<section class="card"><h2>Acontecimentos <span class="count">${events.length}</span></h2>${events.length ? feed(p, events.slice(0, MAX_EVENTS)) : '<p class="muted">Nada registrado ainda.</p>'}
      ${events.length > MAX_EVENTS ? `<p class="muted small">Aqui estão os ${MAX_EVENTS} mais recentes; os demais ficam em events.jsonl.</p>` : ''}</section>
    <section class="card"><h2>Etapas</h2>${table(['Etapa', 'Situação', 'Início', 'Duração', 'Observação'], steps)}</section>
    ${notes.length ? `<section class="card"><h2>Notas da run</h2>${notes.map((n) => `<p>${inline(n)}</p>`).join('')}</section>` : ''}
    ${p.warnings.length ? section('warnings', 'Registros fora do formato', plural(p.warnings.length, 'aviso', 'avisos'), `<ul class="plain">${p.warnings.map((w) => `<li><code>${esc(w.file)}</code> ${esc(w.msg)}</li>`).join('')}</ul>`, { state: 'blocked' }) : ''}`;
}
