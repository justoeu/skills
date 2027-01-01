#!/usr/bin/env node
// Gera report.html a partir de um FINDINGS.json, ao lado dele.
//
// Uso: node build-report.mjs <caminho do FINDINGS.json> [saída.html]
//
// Duas decisões que valem explicar:
//   1. O veredito vem do MESMO `verify()` da apuração — o HTML não recalcula
//      nada, então não pode discordar do exit code.
//   2. Tudo é escapado. Este relatório renderiza payloads, `<form>` de ataque e
//      URLs hostis como TEXTO; se um deles virar HTML, o relatório de segurança
//      é ele próprio um XSS armazenado.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isCli, verify, LENSES, OWASP_TOP10_BY_LENS, CWE_BY_LENS } from './verify-findings.mjs';

const WSTG_BY_LENS = { ssrf: 'WSTG-INPV-19', csrf: 'WSTG-SESS-05', sqli: 'WSTG-INPV-05' };
const LENS_TITLE = {
  ssrf: 'SSRF — o atacante escolhe para onde o servidor liga',
  csrf: 'CSRF — um site terceiro age como o seu usuário logado',
  sqli: 'SQLi — dado de usuário vira estrutura de query',
};
const SEVERITY_ORDER = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const OPEN_STATUSES = ['confirmado', 'candidato', 'aceito'];

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const field = (label, value, mono = false) =>
  value === undefined || value === null || value === ''
    ? ''
    : `<div class="f"><span class="k">${esc(label)}</span><span class="v${mono ? ' mono' : ''}">${esc(value)}</span></div>`;

function anchors(f) {
  return [f.cwe, f.owasp_top10, f.asvs, f.wstg]
    .filter(Boolean)
    .map((a) => `<span class="tag">${esc(a)}</span>`)
    .join('');
}

/** Falta um fato que não está no fonte: é hipótese, e não defeito com aquela severidade. */
const isPending = (f) => f.status === 'candidato' && Boolean(f.blocked_fact);

function findingCard(f) {
  const sev = esc(f.severity);
  return `
<article class="card ${esc(f.status)}" id="${esc(f.id)}">
  <header>
    <span class="id">${esc(f.id)}</span>
    ${isPending(f) ? '' : `<span class="sev ${sev}">${sev}</span>`}
    <span class="st">${isPending(f) ? 'validação pendente' : esc(f.status)}</span>
    ${anchors(f)}
  </header>
  <h4>${esc(f.title)}</h4>
  ${field('fonte', f.source, true)}
  ${field('guarda', f.guard, true)}
  ${field('sink', f.sink, true)}
  ${field('caminho', f.path)}
  ${field('impacto', f.impact)}
  ${field('prova (vermelho antes)', f.proof, true)}
  ${field('teste da correção', f.fix_test, true)}
  ${field('fato que falta', f.blocked_fact)}
  ${field('como verificar', f.validation_plan)}
  ${field('aceito por', f.accepted_by)}
  ${field('justificativa', f.accepted_reason)}
  ${field('nota', f.cwe_note)}
</article>`;
}

function refutedRow(f) {
  return `
<li id="${esc(f.id)}">
  <span class="id">${esc(f.id)}</span> ${anchors(f)}
  <div class="what">${esc(f.title)}</div>
  <div class="why">${esc(f.refuted_reason)}</div>
</li>`;
}

function countBy(findings, key) {
  return findings.reduce((acc, f) => {
    const k = f[key] ?? '—';
    acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {});
}

export function render(pack) {
  const { errors, summary } = verify(pack);
  const findings = Array.isArray(pack.findings) ? pack.findings : [];
  const pass = errors.length === 0;
  const byStatus = countBy(findings, 'status');
  const open = findings.filter((f) => OPEN_STATUSES.includes(f.status));
  const openBySev = countBy(open.filter((f) => !isPending(f)), 'severity');
  const pending = open.filter(isPending).length;
  const session = pack.session && typeof pack.session === 'object' ? pack.session : {};

  const lensSections = LENSES.map((lens) => {
    const ofLens = findings.filter((f) => f.lens === lens);
    if (ofLens.length === 0) return '';
    const opened = ofLens
      .filter((f) => OPEN_STATUSES.includes(f.status))
      .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));
    const refuted = ofLens.filter((f) => f.status === 'refutado');
    const fixed = ofLens.filter((f) => f.status === 'corrigido');
    return `
<section class="lens" id="lens-${lens}">
  <h2>${esc(LENS_TITLE[lens] ?? lens)}</h2>
  <p class="anchor">${esc(CWE_BY_LENS[lens].join(' · '))} · <b>${esc(OWASP_TOP10_BY_LENS[lens])}</b> · ${esc(WSTG_BY_LENS[lens])}</p>
  ${opened.length ? opened.map(findingCard).join('') : '<p class="none">Nenhum achado em aberto nesta lente.</p>'}
  ${fixed.length ? `
  <h3>Corrigidos</h3>${fixed.map(findingCard).join('')}` : ''}
  ${refuted.length ? `
  <details class="refuted">
    <summary>${refuted.length} refutado(s) — ausência de defeito, com a evidência que derrubou cada um</summary>
    <ul>${refuted.map(refutedRow).join('')}</ul>
  </details>` : ''}
</section>`;
  }).join('');

  const hardening = Array.isArray(pack.hardening) && pack.hardening.length
    ? `
<section id="hardening">
  <h2>Endurecimento registrado — sem caminho de ataque hoje</h2>
  <p class="none">Nada aqui tem fonte → guarda → sink completo. Fica escrito para não se perder.</p>
  <ul class="hard">${pack.hardening.map((h) => `
    <li><span class="id">${esc(h.id)}</span> <span class="st">${esc(h.status ?? '')}</span> <b>${esc(h.title)}</b><div class="why">${esc(h.note ?? '')}</div></li>`).join('')}
  </ul>
</section>` : '';

  const rounds = Array.isArray(pack.rounds) && pack.rounds.length
    ? `
<section id="rounds">
  <h2>Rodadas</h2>
  <table><thead><tr><th>#</th><th>Data</th><th>Lentes</th><th>Nota</th></tr></thead><tbody>${pack.rounds.map((r) => `
    <tr><td>${esc(r.round)}</td><td>${esc(r.date)}</td><td>${esc((r.lenses ?? []).join(', '))}</td><td>${esc(r.why ?? r.guard_verdict ?? '')}</td></tr>`).join('')}
  </tbody></table>
</section>` : '';

  const errorList = pass ? '' : `
<ul class="errors">${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>websec — ${esc(pack.scope ?? 'FINDINGS')}</title>
<style>
:root{--bg:#fafaf8;--fg:#1a1a1a;--mut:#666;--line:#ddd;--card:#fff;--mono:ui-monospace,SFMono-Regular,Menlo,monospace;
 --crit:#7a0000;--high:#b23a00;--med:#8a6d00;--low:#3a5f8a;--pass:#1d6b3a;--fail:#8a1d1d;--tag:#eef;--tagfg:#334}
@media(prefers-color-scheme:dark){:root{--bg:#121212;--fg:#e8e8e8;--mut:#9a9a9a;--line:#333;--card:#1c1c1c;--tag:#243;--tagfg:#cde}}
*{box-sizing:border-box}body{margin:0;padding:2rem 1.25rem 4rem;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;max-width:64rem;margin-inline:auto}
h1{font-size:1.6rem;margin:0 0 .25rem}h2{font-size:1.2rem;margin:2.5rem 0 .5rem;padding-top:1rem;border-top:1px solid var(--line)}h4{margin:.5rem 0 .25rem;font-size:1.02rem}
.meta{color:var(--mut);font-size:.9rem}.mono{font-family:var(--mono);font-size:.86em;word-break:break-word}
.verdict{display:inline-block;padding:.2rem .6rem;border-radius:4px;font-weight:700;color:#fff}.verdict.PASS{background:var(--pass)}.verdict.FAIL{background:var(--fail)}
.errors{background:color-mix(in srgb,var(--fail) 12%,var(--card));border:1px solid var(--fail);padding:.75rem 1rem 0.75rem 2rem;border-radius:6px;font-family:var(--mono);font-size:.85em}
table{border-collapse:collapse;width:100%;font-size:.92rem}th,td{text-align:left;padding:.4rem .6rem;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mut);font-weight:600}
.counts{display:flex;gap:.75rem;flex-wrap:wrap;margin:.75rem 0}.counts div{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:.5rem .9rem;min-width:7rem}.counts b{display:block;font-size:1.5rem}
.card{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--line);border-radius:6px;padding:.75rem 1rem;margin:.75rem 0}
.card.confirmado{border-left-color:var(--crit)}.card.corrigido{border-left-color:var(--pass)}.card.candidato{border-left-color:var(--high)}.card.aceito{border-left-color:var(--med)}
.card header{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;font-size:.85rem}.id{font-family:var(--mono);font-weight:700}.st{color:var(--mut)}
.sev{padding:.05rem .45rem;border-radius:3px;color:#fff;font-weight:700;font-size:.78rem}.sev.CRITICAL{background:var(--crit)}.sev.HIGH{background:var(--high)}.sev.MEDIUM{background:var(--med)}.sev.LOW{background:var(--low)}
.tag{background:var(--tag);color:var(--tagfg);padding:.05rem .4rem;border-radius:3px;font-family:var(--mono);font-size:.78rem}
.f{display:grid;grid-template-columns:11rem 1fr;gap:.5rem;padding:.2rem 0;border-top:1px dashed var(--line);font-size:.92rem}.f .k{color:var(--mut)}.f .v{white-space:pre-wrap;word-break:break-word}
.anchor{color:var(--mut);font-family:var(--mono);font-size:.85rem;margin:0 0 .5rem}.none{color:var(--mut);font-style:italic}
details.refuted{margin:1rem 0}details.refuted summary{cursor:pointer;color:var(--mut)}details.refuted ul,ul.hard{list-style:none;padding:0;margin:.5rem 0}details.refuted li,ul.hard li{padding:.5rem 0;border-top:1px dashed var(--line);font-size:.92rem}
.what{margin:.2rem 0}.why{color:var(--mut);white-space:pre-wrap;word-break:break-word;font-size:.9rem}
@media print{body{padding:0}details.refuted{open:true}details.refuted summary{display:none}}
</style>
</head>
<body>
<h1>SSRF · CSRF · SQLi — bateria focada</h1>
<p class="meta"><span class="mono">${esc(pack.scope ?? '')}</span>${pack.date ? ` · ${esc(pack.date)}` : ''}</p>
<p><span class="verdict ${pass ? 'PASS' : 'FAIL'}">${pass ? 'PASS' : 'FAIL'}</span> <span class="meta">apuração por <code>verify-findings.mjs</code> — ${pass ? 'nenhum CRITICAL/HIGH em aberto e todo achado com caminho, prova ou ratificador' : `${errors.length} erro(s); o HTML não altera o exit code`}</span></p>
${errorList}

<section id="summary">
  <div class="counts">
    <div><b data-count="confirmado">${byStatus.confirmado ?? 0}</b>confirmado</div>
    <div><b data-count="corrigido">${byStatus.corrigido ?? 0}</b>corrigido</div>
    <div><b data-count="candidato">${byStatus.candidato ?? 0}</b>candidato</div>
    <div><b data-count="refutado">${byStatus.refutado ?? 0}</b>refutado</div>
    <div><b data-count="aceito">${byStatus.aceito ?? 0}</b>aceito (risco assumido)</div>
  </div>
  <p class="meta"><code>refutado</code> e <code>aceito</code> ficam em colunas separadas de propósito: somá-los mentiria sobre a postura de risco. Em aberto por severidade: ${['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((s) => `<span class="sev ${s}">${s}</span> ${openBySev[s] ?? 0}`).join(' &nbsp; ')}${pending ? ` · validação pendente: <b>${pending}</b>` : ''}${summary ? ` · CRITICAL/HIGH abertos: <b>${summary.abertosGraves}</b>` : ''}</p>
</section>

<section id="session">
  <h2>Passo 0 — o terreno que justifica cada "não se aplica"</h2>
  <table><tbody>
    <tr><th>Como a sessão viaja</th><td>${esc(session.auth_transport)}</td></tr>
    <tr><th>Saída com URL de usuário</th><td>${esc(String(session.outbound_user_urls))}</td></tr>
    <tr><th>Role do banco</th><td>${esc(session.db_roles)}</td></tr>
  </tbody></table>
</section>

<section id="anchoring">
  <h2>Ancoragem OWASP</h2>
  <table><thead><tr><th>Lente</th><th>CWE</th><th>OWASP Top 10</th><th>WSTG</th></tr></thead><tbody>${LENSES.map((l) => `
    <tr><td><code>${l}</code></td><td class="mono">${esc(CWE_BY_LENS[l].join(' · '))}</td><td><b>${esc(OWASP_TOP10_BY_LENS[l])}</b></td><td class="mono">${esc(WSTG_BY_LENS[l])}</td></tr>`).join('')}
  </tbody></table>
</section>

${lensSections}
${hardening}
${rounds}
</body>
</html>
`;
}

function main(argv) {
  const [input, output] = argv;
  if (!input) {
    process.stderr.write('uso: node build-report.mjs <FINDINGS.json> [report.html]\n');
    return 2;
  }
  let pack;
  try {
    pack = JSON.parse(readFileSync(input, 'utf8'));
  } catch (err) {
    process.stderr.write(`websec: não consegui ler ${input}: ${err.message}\n`);
    return 2;
  }
  const target = output ?? join(dirname(input), 'report.html');
  writeFileSync(target, render(pack));
  const { errors } = verify(pack);
  process.stdout.write(`websec: report.html escrito em ${target} (${errors.length === 0 ? 'PASS' : `FAIL, ${errors.length} erro(s)`})\n`);
  return 0;
}

if (isCli(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
