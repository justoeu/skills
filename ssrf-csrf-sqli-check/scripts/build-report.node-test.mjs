#!/usr/bin/env node
// Testes do gerador de report.html. Rode: node --test build-report.node-test.mjs
//
// O relatório renderiza CAMINHOS DE ATAQUE — payloads, `<form>`, `<script>`,
// URLs hostis — como texto. Se um deles virar HTML, o relatório de segurança é
// ele próprio um XSS armazenado. Por isso o primeiro teste é de escape.

import assert from 'node:assert/strict';
import test from 'node:test';
import { render } from './build-report.mjs';

const session = { auth_transport: 'cookie', outbound_user_urls: false, db_roles: 'unica' };

const finding = (overrides = {}) => ({
  id: 'CSRF-01',
  lens: 'csrf',
  severity: 'MEDIUM',
  status: 'confirmado',
  cwe: 'CWE-352',
  owasp_top10: 'A01:2021',
  wstg: 'WSTG-SESS-05',
  title: 'Login CSRF',
  source: 'a.go:1 — corpo',
  guard: 'b.go:2 — ausente',
  sink: 'c.go:3 — Set-Cookie',
  path: 'POST /login',
  impact: 'sessão plantada',
  proof: 'x_test.go::TestA',
  fix_test: 'x_test.go::TestB',
  ...overrides,
});

const pack = (findings, overrides = {}) => ({
  scope: 'full — corpus inteiro @ abc123',
  date: '2026-09-06',
  session,
  findings,
  ...overrides,
});

test('escapa HTML em todo campo de achado', () => {
  const hostile = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const html = render(pack([finding({
    title: hostile, path: hostile, impact: hostile, source: hostile + ':1',
    refuted_reason: hostile,
  })]));
  // A invariante é "nenhum `<` de conteúdo sobrevive cru" — não "a substring
  // do payload não aparece". Ela APARECE, escapada: `&lt;img src=x onerror=…&gt;`
  // é texto inerte. A primeira versão deste teste procurava `onerror=alert` e
  // reprovava um gerador correto.
  assert.ok(!html.includes('<script>alert(1)'), 'title/path/impact vazaram como HTML');
  assert.ok(!html.includes('<img src=x'), 'tag de conteúdo vazou como HTML');
  assert.ok(html.includes('&lt;script&gt;'), 'o payload tem de aparecer, escapado');
  assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'), 'o payload inteiro tem de sobreviver como texto');
});

test('escapa HTML também no cabeçalho (scope, session)', () => {
  const html = render(pack([finding()], {
    scope: '<b>x</b>',
    session: { ...session, auth_transport: '<i>cookie</i>' },
  }));
  assert.ok(!html.includes('<b>x</b>'));
  assert.ok(!html.includes('<i>cookie</i>'));
});

test('mostra o veredito do verificador — PASS quando o pack é válido', () => {
  const html = render(pack([finding()]));
  assert.match(html, /PASS/);
});

test('mostra FAIL e lista os erros quando o pack é inválido', () => {
  const { proof, ...semProva } = finding();
  const html = render(pack([semProva]));
  assert.match(html, /FAIL/);
  assert.match(html, /exige `proof`|exige &#96;proof&#96;|proof/);
});

test('conta por status e mantém refutado e aceito em colunas separadas', () => {
  const html = render(pack([
    finding(),
    finding({ id: 'CSRF-R1', status: 'refutado', refuted_reason: 'host é const em f.go:1' }),
    finding({ id: 'CSRF-R2', status: 'refutado', refuted_reason: 'idem f.go:2' }),
    finding({ id: 'CSRF-02', status: 'aceito', accepted_reason: 'risco baixo', accepted_by: 'Fulano' }),
  ]));
  // Os números aparecem em células distintas, nunca somados.
  assert.match(html, /data-count="confirmado">1</);
  assert.match(html, /data-count="refutado">2</);
  assert.match(html, /data-count="aceito">1</);
  assert.doesNotMatch(html, /data-count="fechados">4</);
});

test('agrupa por lente e mostra a ancoragem OWASP', () => {
  const html = render(pack([
    finding(),
    finding({ id: 'SQLI-01', lens: 'sqli', cwe: 'CWE-89', owasp_top10: 'A03:2021' }),
  ]));
  assert.match(html, /A01:2021/);
  assert.match(html, /A03:2021/);
  assert.match(html, /CWE-352/);
  assert.match(html, /CWE-89/);
});

test('refutados ficam colapsados; confirmados e candidatos ficam abertos', () => {
  const html = render(pack([
    finding(),
    finding({ id: 'CSRF-R1', status: 'refutado', refuted_reason: 'motivo em f.go:1' }),
  ]));
  // O refutado vive dentro de um <details> sem `open`; o confirmado, não.
  const refutedIdx = html.indexOf('CSRF-R1');
  const before = html.slice(0, refutedIdx);
  assert.ok(/<details(?![^>]*\bopen\b)[^>]*>(?:(?!<\/details>)[\s\S])*$/.test(before),
    'CSRF-R1 deveria estar dentro de um <details> colapsado');
});

test('pack vazio de achados renderiza sem quebrar', () => {
  const html = render(pack([]));
  assert.match(html, /PASS/);
  assert.match(html, /0/);
});

test('renderiza a seção de endurecimento quando presente', () => {
  const html = render(pack([finding()], {
    hardening: [{ id: 'H-1', title: 'Nenhum http.Client define CheckRedirect', note: 'sem host escolhível hoje', status: 'aberto' }],
  }));
  assert.match(html, /CheckRedirect/);
  assert.match(html, /H-1/);
});

test('renderiza as rodadas quando presentes', () => {
  const html = render(pack([finding()], {
    rounds: [{ round: 1, date: '2026-09-05', lenses: ['ssrf', 'csrf', 'sqli'] }, { round: 2, date: '2026-09-06', lenses: ['csrf'] }],
  }));
  assert.match(html, /2026-09-06/);
});

test('validação pendente mostra o fato e o plano, sem severidade; corrigido sai dos abertos', () => {
  const html = render(pack([
    finding({ id: 'CSRF-02', status: 'candidato', severity: 'MEDIUM', blocked_fact: 'cabeçalho do proxy', validation_plan: 'ver o edge' }),
    finding({ id: 'CSRF-03', status: 'corrigido', severity: 'HIGH' }),
  ]));
  const card = html.slice(html.indexOf('id="CSRF-02"'), html.indexOf('</article>', html.indexOf('id="CSRF-02"')));
  assert.match(card, /validação pendente[\s\S]*cabeçalho do proxy[\s\S]*ver o edge/);
  assert.doesNotMatch(card, /class="sev/);
  assert.match(html, /<h3>Corrigidos<\/h3>[\s\S]*CSRF-03/);
  assert.match(html, /CRITICAL\/HIGH abertos: <b>0<\/b>/);
});
