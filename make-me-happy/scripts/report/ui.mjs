/** Peças de texto e estado usadas por todas as seções do relatório. */
import { esc, renderMarkdown } from './markdown.mjs';

/** Estado → ícone e nome. Cor nunca aparece sozinha. */
export const STATE = {
  ok: ['✓', 'Pronto'], bad: ['✕', 'Com problema'], stale: ['↻', 'Refazer'], blocked: ['!', 'Bloqueado'],
  run: ['', 'Em andamento'], todo: ['', 'A fazer'], waived: ['–', 'Dispensado'],
};
const CODE = {
  DONE: ['ok', 'Pronta'], IN_PROGRESS: ['run', 'Em andamento'], OPEN: ['todo', 'A fazer'], BLOCKED: ['blocked', 'Bloqueada'],
  APPROVE: ['ok', 'Aprovada'], REJECT: ['bad', 'Reprovada'], SKIP: ['waived', 'Dispensada'], UNVERIFIED: ['blocked', 'Sem conclusão'],
  PASS: ['ok', 'Passou'], FAIL: ['bad', 'Falhou'], FAILED: ['bad', 'Falhou'], 'N/A': ['waived', 'Não se aplica'], 'DONE?': ['todo', 'Sem veredito claro'],
  FIXED: ['ok', 'Corrigido'], WITHDRAWN: ['waived', 'Retirado'], WONTFIX: ['waived', 'Não será corrigido'], ACCEPTED: ['waived', 'Aceito'],
};
export const TASK_GROUPS = ['IN_PROGRESS', 'BLOCKED', 'OPEN', 'DONE'];
const SEVERITY = { critical: ['bad', 'crítica'], high: ['bad', 'alta'], medium: ['blocked', 'média'], low: ['todo', 'baixa'], info: ['todo', 'informativa'] };

export const cls = (...xs) => xs.filter(Boolean).join(' ');
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export const icon = (state) => `<span class="ico ${state}" aria-hidden="true">${STATE[state]?.[0] ?? ''}</span>`;
export const chip = (state, text = STATE[state]?.[1]) => `<span class="chip ${state}">${icon(state)}${esc(text)}</span>`;
/** Código do pack (DONE, APPROVE…) em português. Código desconhecido aparece como veio. */
export function codeChip(code, override = {}) {
  const key = String(code || '').toUpperCase();
  const [state, text] = override[key] || CODE[key] || ['todo', String(code || 'Sem registro')];
  return chip(state, text);
}
export const taskState = (status) => (CODE[status] || ['todo'])[0];
export const taskLabel = (status) => (CODE[status] || [null, status])[1];
export const severity = (s) => { const [state, text] = SEVERITY[s] || ['todo', s]; return `<span class="sev ${state}">${esc(text)}</span>`; };
export const tag = (text) => `<span class="tag">${esc(text)}</span>`;

const utc = (d) => d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
/** O navegador troca pelo horário local; sem script, fica em UTC. `rel` mostra "há 3 min". */
export function when(iso, { rel = false } = {}) {
  const d = new Date(iso ?? NaN);
  if (Number.isNaN(d.getTime())) return iso ? esc(iso) : '';
  return `<time datetime="${d.toISOString()}"${rel ? ' data-rel' : ''}>${utc(d)}</time>`;
}
export function duration(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  const m = Math.round(ms / 60000);
  if (m < 1) return 'menos de 1 min';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}
export const pct = (v) => (v == null ? '—' : `${Math.round(v * 100) / 100}%`);

export function meter(value, max, { state = 'run', floor = null, label } = {}) {
  const w = (v) => `${Math.max(0, Math.min(100, max ? (v / max) * 100 : 0)).toFixed(2)}%`;
  return `<div class="meter ${state}" role="img" aria-label="${esc(label)}"><span class="fill" style="width:${w(value)}"></span>${floor != null ? `<span class="floor" style="left:${w(floor)}"></span>` : ''}</div>`;
}

export function empty(title, { file, by, hint } = {}) {
  return `<div class="empty" role="note"><strong>${esc(title)}</strong>: ainda não registrado.
    ${hint ? `<span>${esc(hint)}</span>` : ''}
    ${file ? `<span class="muted small">Virá de <code>${esc(file)}</code>${by ? `, escrito por ${esc(by)}` : ''}.</span>` : ''}</div>`;
}

export const md = (text, opts) => `<div class="prose">${renderMarkdown(text, opts).html}</div>`;

let uid = 0;
export const resetIds = () => { uid = 0; };
export const nextId = (p) => `${p}-${++uid}`;

export function highlightJson(value) {
  let text;
  if (typeof value === 'string') {
    try { text = JSON.stringify(JSON.parse(value), null, 2); } catch { return esc(value); }
  } else text = JSON.stringify(value, null, 2) ?? 'null';
  return esc(text).replace(
    /(&quot;(?:[^&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false)\b|\bnull\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g,
    (m, str, colon, bool, n) => {
      if (str) return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`;
      return `<span class="${bool ? 'j-bool' : n ? 'j-num' : 'j-null'}">${m}</span>`;
    },
  );
}
export function codeBlock(value, { label } = {}) {
  const id = nextId('code');
  return `<div class="codebox"><div class="codebox-bar"><span>${esc(label || '')}</span><button type="button" class="ghost" data-copy="${id}" aria-label="Copiar ${esc(label || 'conteúdo')}">Copiar</button></div>
    <pre class="code" id="${id}"><code>${highlightJson(value)}</code></pre></div>`;
}
/** `id` fixo: é por ele que a página reabre o bloco depois de recarregar. */
export function listOf(items, { id, limit = 8, label = 'itens' }) {
  const li = (x) => `<li><code>${esc(x)}</code></li>`;
  if (items.length <= limit) return `<ul class="tags">${items.map(li).join('')}</ul>`;
  return `<ul class="tags">${items.slice(0, limit).map(li).join('')}</ul>
    <details class="more" id="${esc(id)}"><summary>mostrar todos os ${items.length} ${esc(label)}</summary><ul class="tags">${items.slice(limit).map(li).join('')}</ul></details>`;
}
export function bars(rows, { floor = null, max = 100, unit = '%', label } = {}) {
  if (!rows.length) return '';
  return `<div class="bars" role="list" aria-label="${esc(label)}">${rows.map((r) => {
    const below = floor != null && r.value < floor;
    return `<div class="bar" role="listitem"><span class="bar-label" title="${esc(r.name)}">${esc(r.name)}${r.sub ? ` <span class="muted">${esc(r.sub)}</span>` : ''}</span>
      ${meter(r.value, max, { state: r.state || (floor == null ? 'run' : below ? 'bad' : 'ok'), floor, label: `${r.name}: ${r.value}${unit}` })}
      <span class="bar-val">${below ? icon('bad') : ''}${esc(unit === '%' ? pct(r.value) : r.value + unit)}</span></div>`;
  }).join('')}</div>`;
}
