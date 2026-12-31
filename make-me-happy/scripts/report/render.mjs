/**
 * Página do relatório: um único HTML, com estilo e script embutidos. Função pura do pack
 * normalizado (load-pack.mjs). Só o mermaid vem da internet; sem ela, aparece a fonte do diagrama.
 */
import { esc } from './markdown.mjs';
import { JS } from './client.mjs';
import { CSS } from './style.mjs';
import { headline, isOpen, now, stepper } from './now.mjs';
import { history, plan, quality, tasks } from './details.mjs';
import { duration, icon, resetIds, when } from './ui.mjs';

const TABS = [['agora', 'Agora', now], ['tasks', 'Tasks', tasks], ['qualidade', 'Qualidade', quality], ['plano', 'Plano', plan], ['historico', 'Histórico', history]];

function freshness(p, versionFile) {
  const w = p.reportWatch, live = isOpen(p);
  const watched = Boolean(live && w?.running && w.run_id === p.meta.run_id && w.status === 'running');
  return `<div class="fresh small muted" id="report-refresh" data-generated-at="${esc(p.generatedAt)}" data-live="${live}" data-version-file="${esc(encodeURIComponent(versionFile))}" data-auto-refresh="${watched}"
      data-interval-ms="${Number.isFinite(w?.interval_ms) ? w.interval_ms : 600000}" data-storage-key="${esc(`mmh-report:${p.meta.run_id || p.dir}`)}">
    <span class="live${live ? ' on' : ''}"><i></i><span id="report-age">${live ? 'Atualizado' : 'Gerado'} ${when(p.generatedAt, { rel: true })}</span></span>
    ${watched && w.backend === 'native' && w.stale ? '<span>Sem ciclo nativo confirmado no intervalo esperado; confira a subtarefa.</span>' : ''}
    <button type="button" class="ghost" id="report-reload">Atualizar</button><button type="button" class="ghost" id="theme-btn" aria-label="Alternar tema claro e escuro">Tema</button></div>`;
}

function header(p, app, versionFile) {
  const m = p.meta, into = m.into || p.worktrees?.into;
  const [state, title, text] = headline(p);
  const spent = isOpen(p) ? null : duration(p.times.duration_ms);
  return `<header class="top"><div class="top-line"><div class="where"><strong>${esc(app)}</strong>${m.branch ? `<span class="muted small"><code>${esc(m.branch)}</code>${into && into !== m.branch ? ` → <code>${esc(into)}</code>` : ''}</span>` : ''}</div>${freshness(p, versionFile)}</div>
    <div class="hero">${icon(state)}<div><h1>${esc(title)}</h1><p>${esc(text)}${p.times.started_at ? ` · iniciada ${when(p.times.started_at, { rel: true })}${spent ? `, durou ${esc(spent)}` : ''}` : ''}</p></div></div>
    ${stepper(p)}</header>`;
}

export function renderReport(p, { versionFile = 'report-version.js' } = {}) {
  resetIds();
  const app = p.meta.app || p.repoRoot?.split('/').pop() || 'app';
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="color-scheme" content="light dark"/>
<title>${esc(headline(p)[1])} · ${esc(app)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
${header(p, app, versionFile)}
<nav class="tabs" role="tablist" aria-label="Seções do relatório">${TABS.map(([id, label], i) => `<button type="button" role="tab" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${i === 0}" tabindex="${i ? -1 : 0}" data-tab="${id}">${label}</button>`).join('')}</nav>
<main>
${TABS.map(([id, , body], i) => `<section class="panel" role="tabpanel" id="panel-${id}" aria-labelledby="tab-${id}" tabindex="0"${i ? ' hidden' : ''} data-panel="${id}">${body(p)}</section>`).join('\n')}
</main>
<footer class="foot">make-me-happy · gerado a partir de <code>${esc(p.dir)}</code></footer>
</div>
<script>${JS}</script>
</body>
</html>
`;
}
