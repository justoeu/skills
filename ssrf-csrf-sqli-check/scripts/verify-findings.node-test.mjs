#!/usr/bin/env node
// Testes do verificador. Rode: node verify-findings.node-test.mjs
//
// O verificador é o que impede o modelo de se auto-aprovar — então ele próprio
// precisa de teste, senão a garantia é só uma alegação.

import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from './verify-findings.mjs';

const session = { auth_transport: 'cookie', outbound_user_urls: true, db_roles: 'separadas' };

const finding = (overrides = {}) => ({
  id: 'SQLI-01',
  lens: 'sqli',
  severity: 'MEDIUM',
  status: 'confirmado',
  title: 'ORDER BY montado por Sprintf',
  cwe: 'CWE-89',
  owasp_top10: 'A03:2021',
  source: 'internal/http/list.go:40 — query string `sort`',
  guard: 'internal/http/list.go:44 — nenhuma validação',
  sink: 'internal/store/list.go:88 — fmt.Sprintf na query',
  path: 'GET /items?sort=1;DROP → identificador cru na query',
  impact: 'leitura de colunas de outra tabela',
  proof: 'internal/store/list_test.go::TestRejectsUnknownSort',
  ...overrides,
});

const pack = (findings, overrides = {}) => ({
  scope: 'delta origin/main...HEAD',
  session,
  findings,
  ...overrides,
});

test('aceita um pack completo', () => {
  const { errors, summary } = verify(pack([finding()]));
  assert.deepEqual(errors, []);
  assert.equal(summary.porStatus.confirmado, 1);
  assert.equal(summary.abertosGraves, 0);
});

test('aceita lista vazia — "nada achado" é resultado legítimo', () => {
  assert.deepEqual(verify(pack([])).errors, []);
});

test('exige o reconhecimento do passo 0', () => {
  const { errors } = verify({ scope: 'x', findings: [] });
  assert.ok(errors.some((e) => e.includes('`session` ausente')));
});

test('exige cada chave do reconhecimento', () => {
  const { errors } = verify(pack([], { session: { auth_transport: 'cookie' } }));
  assert.ok(errors.some((e) => e.includes('outbound_user_urls')));
  assert.ok(errors.some((e) => e.includes('db_roles')));
});

test('recusa achado sem caminho de ataque', () => {
  const { errors } = verify(pack([finding({ path: '' })]));
  assert.ok(errors.some((e) => e.includes('exige `path`')));
});

test('recusa fonte/guarda/sink sem file:line', () => {
  const { errors } = verify(pack([finding({ sink: 'algum lugar do store' })]));
  assert.ok(errors.some((e) => e.includes('`sink` precisa citar file:line')));
});

test('recusa prova que não nomeia um teste', () => {
  const { errors } = verify(pack([finding({ proof: 'coberto por testes' })]));
  assert.ok(errors.some((e) => e.includes('`proof` precisa nomear o teste')));
});

test('recusa evidência vazia de conteúdo', () => {
  const { errors } = verify(pack([finding({ impact: 'talvez' })]));
  assert.ok(errors.some((e) => e.includes('vazio de conteúdo')));
});

test('confirmado exige prova', () => {
  const { errors } = verify(pack([finding({ proof: '' })]));
  assert.ok(errors.some((e) => e.includes('exige `proof`')));
});

test('refutado exige motivo, não prova', () => {
  const refutado = finding({ status: 'refutado', proof: '', refuted_reason: 'sink usa placeholder $1' });
  assert.deepEqual(verify(pack([refutado])).errors, []);
});

test('aceito exige justificativa e ratificador com nome', () => {
  const semNome = finding({ status: 'aceito', accepted_reason: 'rota interna', accepted_by: 'equipe' });
  const { errors } = verify(pack([semNome]));
  assert.ok(errors.some((e) => e.includes('nomear uma pessoa')));

  const comNome = finding({ status: 'aceito', accepted_reason: 'rota interna', accepted_by: 'Fulano de Tal' });
  assert.deepEqual(verify(pack([comNome])).errors, []);
});

test('CRITICAL/HIGH em aberto reprova a saída', () => {
  const { errors } = verify(pack([finding({ severity: 'HIGH' })]));
  assert.ok(errors.some((e) => e.includes('CRITICAL/HIGH em aberto')));
});

test('CRITICAL refutado ou aceito NÃO bloqueia', () => {
  const refutado = finding({ severity: 'CRITICAL', status: 'refutado', refuted_reason: 'inalcançável: rota removida' });
  assert.deepEqual(verify(pack([refutado])).errors, []);
});

test('refutado e aceito ficam em colunas separadas', () => {
  const { summary } = verify(pack([
    finding({ id: 'A', status: 'refutado', refuted_reason: 'usa placeholder' }),
    finding({ id: 'B', status: 'aceito', accepted_reason: 'CLI de operador', accepted_by: 'Fulano de Tal' }),
  ]));
  assert.equal(summary.porStatus.refutado, 1);
  assert.equal(summary.porStatus.aceito, 1);
});

test('recusa id repetido', () => {
  const { errors } = verify(pack([finding(), finding()]));
  assert.ok(errors.some((e) => e.includes('id repetido')));
});

test('recusa lente e severidade inventadas', () => {
  const { errors } = verify(pack([finding({ lens: 'xss', severity: 'URGENTE' })]));
  assert.ok(errors.some((e) => e.includes('lens inválida')));
  assert.ok(errors.some((e) => e.includes('severity inválida')));
});

// ---------------------------------------------------------------------------
// Ancoragem OWASP. Um achado que não diz a QUAL classe reconhecida pertence é
// um achado que só existe dentro desta skill: ninguém consegue cruzá-lo com um
// relatório de pentest, com um requisito de compliance, ou com o Cheat Sheet
// que descreve as defesas e os bypasses conhecidos daquela classe.
//
// Estes campos são apurados por CÓDIGO pelo mesmo motivo que `file:line` já é:
// o que o verificador não exige vira opcional na prática, e o que é opcional
// deixa de ser preenchido no primeiro dia corrido.
// ---------------------------------------------------------------------------

test('exige `cwe` em todo achado', () => {
  const { cwe, ...semCwe } = finding();
  const { errors } = verify(pack([semCwe]));
  assert.ok(errors.some((e) => e.includes('cwe')), errors.join(' | '));
});

test('exige `owasp_top10` em todo achado', () => {
  const { owasp_top10, ...semTop10 } = finding();
  const { errors } = verify(pack([semTop10]));
  assert.ok(errors.some((e) => e.includes('owasp_top10')), errors.join(' | '));
});

test('recusa categoria do Top 10 inventada', () => {
  const { errors } = verify(pack([finding({ owasp_top10: 'A11:2021' })]));
  assert.ok(errors.some((e) => e.includes('owasp_top10')));
});

// A lente JÁ determina a categoria: SQLi é A03, CSRF é A01 (para onde o CSRF
// foi movido em 2021), SSRF é A10. Uma divergência aqui não é uma opinião
// diferente — é erro de digitação ou de recorte, e passaria despercebida num
// relatório que ninguém relê.
test('exige que a categoria do Top 10 case com a lente', () => {
  const { errors } = verify(pack([finding({ lens: 'sqli', owasp_top10: 'A10:2021' })]));
  assert.ok(errors.some((e) => e.includes('owasp_top10')), errors.join(' | '));
});

test('aceita a categoria correta de cada lente', () => {
  const casos = [
    { lens: 'sqli', owasp_top10: 'A03:2021', cwe: 'CWE-89' },
    { lens: 'csrf', owasp_top10: 'A01:2021', cwe: 'CWE-352' },
    { lens: 'ssrf', owasp_top10: 'A10:2021', cwe: 'CWE-918' },
  ];
  for (const [i, c] of casos.entries()) {
    const { errors } = verify(pack([finding({ id: `X-${i}`, ...c })]));
    assert.deepEqual(errors, [], `${c.lens}: ${errors.join(' | ')}`);
  }
});

test('recusa CWE fora do formato', () => {
  const { errors } = verify(pack([finding({ cwe: '89' })]));
  assert.ok(errors.some((e) => e.includes('cwe')));
});

// Um CWE que não pertence à lente é a mesma classe de erro que a categoria
// trocada: CWE-79 (XSS) num achado de SQLi significa que alguém recortou o
// achado errado, ou que a lente saiu do escopo dela sem dizer.
test('recusa CWE que não pertence à lente', () => {
  const { errors } = verify(pack([finding({ lens: 'sqli', cwe: 'CWE-79' })]));
  assert.ok(errors.some((e) => e.includes('cwe')), errors.join(' | '));
});

test('aceita os CWE irmãos documentados de cada lente', () => {
  const irmaos = [
    { lens: 'csrf', owasp_top10: 'A01:2021', cwe: 'CWE-1275' },
    { lens: 'csrf', owasp_top10: 'A01:2021', cwe: 'CWE-384' },
    { lens: 'csrf', owasp_top10: 'A01:2021', cwe: 'CWE-1385' },
    { lens: 'sqli', owasp_top10: 'A03:2021', cwe: 'CWE-943' },
    { lens: 'ssrf', owasp_top10: 'A10:2021', cwe: 'CWE-441' },
  ];
  for (const [i, c] of irmaos.entries()) {
    const { errors } = verify(pack([finding({ id: `S-${i}`, ...c })]));
    assert.deepEqual(errors, [], `${c.cwe}: ${errors.join(' | ')}`);
  }
});

// ASVS e WSTG ficam OPCIONAIS de propósito: são úteis quando existe o
// requisito exato, e inventar um número preciso é pior que não citar nenhum.
// Mas se vier, tem de estar no formato — "V4 mais ou menos" não serve a
// ninguém que vá conferir.
test('ASVS e WSTG são opcionais', () => {
  const { errors } = verify(pack([finding()]));
  assert.deepEqual(errors, []);
});

test('recusa ASVS fora do formato quando presente', () => {
  const { errors } = verify(pack([finding({ asvs: 'secao 4' })]));
  assert.ok(errors.some((e) => e.includes('asvs')));
});

test('recusa WSTG fora do formato quando presente', () => {
  const { errors } = verify(pack([finding({ wstg: 'testar sessao' })]));
  assert.ok(errors.some((e) => e.includes('wstg')));
});

test('aceita ASVS e WSTG bem formados', () => {
  const { errors } = verify(pack([finding({ asvs: 'V5.3.4', wstg: 'WSTG-INPV-05' })]));
  assert.deepEqual(errors, []);
});

// A ancoragem vale para TODO status. Uma refutação também pertence a uma
// classe: "conferimos CWE-918 aqui e não existe" é uma informação; "não achamos
// nada" não é.
test('refutado também precisa de ancoragem', () => {
  const { cwe, ...semCwe } = finding({ status: 'refutado', refuted_reason: 'host é const em foo.go:10' });
  const { errors } = verify(pack([semCwe]));
  assert.ok(errors.some((e) => e.includes('cwe')), errors.join(' | '));
});

test('grave corrigido com teste fecha; confirmado ou aceito, não', () => {
  const grave = (o) => verify(pack([finding({ severity: 'HIGH', ...o })])).errors;
  const fix_test = 'internal/store/list_test.go::TestRejectsUnknownSort';
  assert.deepEqual(grave({ status: 'corrigido', fix_test }), []);
  assert.ok(grave({ status: 'corrigido' }).some((e) => e.includes('fix_test')));
  assert.ok(grave({ status: 'corrigido', fix_test, proof: 'testado' }).some((e) => e.includes('proof')));
  assert.ok(grave({ status: 'confirmado', fix_test }).some((e) => e.includes('em aberto')));
  assert.ok(grave({ status: 'aceito', accepted_reason: 'rota interna', accepted_by: 'Fulano de Tal' }).some((e) => e.includes('em aberto')));
});

test('validação pendente exige o fato e o plano, e só cabe em candidato', () => {
  const of = (o) => verify(pack([finding(o)])).errors;
  const both = { blocked_fact: 'comportamento do proxy', validation_plan: 'ver a configuração do edge' };
  assert.deepEqual(of({ status: 'candidato', ...both }), []);
  assert.ok(of({ status: 'candidato', blocked_fact: 'x do proxy' }).some((e) => e.includes('andam juntos')));
  assert.ok(of({ status: 'confirmado', ...both }).some((e) => e.includes('só cabe')));
});
