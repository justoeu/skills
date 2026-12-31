import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as lib from '../lib-findings.mjs';
import { findingHash, stableId } from '../pack-state.mjs';

const scripts = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = (name, ...args) => {
  const r = spawnSync(process.execPath, [path.join(scripts, `${name}.mjs`), ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${name}: ${r.stdout}\n${r.stderr}`);
  return r;
};

function pack(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'deep-audit-identity-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'repo'), dir = path.join(base, 'pack');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"fixture","version":"1.0.0"}');
  for (const a of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x']])
    assert.equal(spawnSync('git', a, { cwd: root }).status, 0);
  run('init-run', '--root', root, '--full', '--out', dir);
  const merge = (list, agent = 'cerbero') => {
    fs.writeFileSync(path.join(dir, `agent-${agent}.json`), JSON.stringify(list));
    const r = run('merge-findings', '--dir', dir);
    return { list: JSON.parse(fs.readFileSync(path.join(dir, 'FINDINGS.json'), 'utf8')), stderr: r.stderr };
  };
  return { base, dir, merge };
}

const dep = (extra) => ({ agent: 'Prisma', lens: 'deps', path: 'package-lock.json', severity: 'HIGH', confidence: 'high', evidence: 'e', ...extra });
const authz = (title, extra) => ({ agent: 'Cérbero', lens: 'security', category: 'authz', path: 'src/a.js', severity: 'HIGH', confidence: 'high', evidence: title, title, ...extra });

test('pacotes e CVEs distintos do mesmo manifesto continuam separados', (t) => {
  const { list } = pack(t).merge([
    dep({ category: 'cve', package: 'a', title: 'CVE-2026-0001 em a' }),
    dep({ category: 'cve', package: 'a', title: 'outra falha', advisory: 'cve-2026-0002' }),
    dep({ category: 'cve', package: 'b', title: 'CVE-2026-0001 em b' }),
    dep({ category: 'outdated_stable', package: 'a', line: 0, title: 'a atrasado' }),
    dep({ category: 'outdated_stable', package: 'b', line: 0, title: 'b atrasado' }),
  ], 'prisma');
  assert.equal(list.length, 5);
});

test('sem linha, títulos diferentes não se fundem; com linha, a fusão fica registrada', (t) => {
  const p = pack(t);
  assert.equal(p.merge([authz('GET orders sem posse'), authz('DELETE users sem posse')]).list.length, 2);
  const { list, stderr } = p.merge([authz('sem posse', { line: 4, severity: 'MEDIUM' }), authz('IDOR em orders', { line: 4 })]);
  const kept = list.find((f) => f.line === 4);
  assert.equal(kept.title, 'IDOR em orders');
  assert.deepEqual(kept.merged_from.map((m) => [m.title, m.severity]), [['sem posse', 'MEDIUM']]);
  assert.match(stderr, /títulos diferentes/);
  assert.equal(p.merge([authz('sem posse', { line: 4, severity: 'MEDIUM' }), authz('IDOR em orders', { line: 4 })]).list.find((f) => f.line === 4).merged_from.length, 1, 'refazer o merge não acumula');
});

test('ID com linha não depende do título, e GHSA e CVE da mesma falha contam uma vez', () => {
  assert.equal(stableId(authz('a', { line: 4 })), stableId(authz('b', { line: 4 })));
  const cve = { category: 'cve', package: 'a' };
  assert.equal(stableId(dep({ ...cve, title: 'x', advisory: 'CVE-2026-0001' })), stableId(dep({ ...cve, title: 'GHSA-aaaa-bbbb-cccc / CVE-2026-0001' })));
});

const VALUE = 'valor' + 'Ficticio99';
const secret = (snippet, extra) => ({ agent: 'Cérbero', lens: 'security', category: 'hardcoded-secret', severity: 'HIGH', confidence: 'high', path: 'src/c.js', line: 3, title: 'segredo no código', snippet, ...extra });

test('valor de segredo não chega ao FINDINGS, aos relatórios nem às cópias publicadas', (t) => {
  const p = pack(t);
  const { list, stderr } = p.merge([secret(`const apiKey = '${VALUE}'`, { evidence: `usa ${VALUE} na linha 3`, test_red_green: { name: `sem ${VALUE}`, assert_before: 'a', assert_after: 'b' } })]);
  assert.match(list[0].snippet, /^const apiKey .*omitido/);
  assert.match(stderr, /agent-cerbero\.json/);
  assert.ok(!stderr.includes(VALUE));
  const published = path.join(p.base, 'docs');
  run('sync-progress', '--dir', p.dir, '--publish', published);
  for (const dir of [p.dir, published])
    for (const f of fs.readdirSync(dir).filter((x) => !x.startsWith('agent-')))
      if (fs.statSync(path.join(dir, f)).isFile()) assert.ok(!fs.readFileSync(path.join(dir, f), 'utf8').includes(VALUE), f);
});

test('formas comuns de segredo são omitidas, e repetir a limpeza não muda o resultado', () => {
  for (const s of [`KEY=${VALUE}`, `  password: ${VALUE}`, `"token": "${VALUE}"`, `Authorization: Bearer ${VALUE}`, `mysql -p${VALUE}`, `login(user, "${VALUE}")`]) {
    const once = lib.normalizeFinding(secret(s));
    assert.ok(!JSON.stringify(once).includes(VALUE), s);
    assert.deepEqual(lib.normalizeFinding(once), once);
    assert.equal(findingHash(once), findingHash(secret(s)));
  }
  const token = 'gh' + 'p_' + 'a1'.repeat(18);
  const other = lib.normalizeFinding(authz('x', { line: 1, evidence: `log mostra ${token} e db://user:${VALUE}@host/x` }));
  assert.ok(!JSON.stringify(other).includes(token) && !JSON.stringify(other).includes(VALUE));
  const plain = authz('x', { line: 1, snippet: "const url = 'https://a.b/c?d=1'" });
  assert.equal(lib.normalizeFinding(plain).snippet, plain.snippet, 'achado comum não é alterado');
});

test('advisory fora de CVE, campo antes do título, e pacote sem linha', (t) => {
  const cve = { category: 'cve', package: 'a' };
  const { list } = pack(t).merge([
    dep({ ...cve, advisory: 'RUSTSEC-2026-0001', title: 'x' }), dep({ ...cve, advisory: 'RUSTSEC-2026-0002', title: 'x' }),
    dep({ ...cve, advisory: 'GHSA-aaaa-bbbb-cccc', title: 'bypass de CVE-2020-0001' }), dep({ ...cve, advisory: 'GHSA-dddd-eeee-ffff', title: 'bypass de CVE-2020-0001' }),
    dep({ ...cve, title: 'sem id 1' }), dep({ ...cve, title: 'sem id 2' }),
    dep({ category: 'abandoned', line: 1, title: 'a abandonado' }), dep({ category: 'abandoned', line: 1, title: 'b abandonado' }),
  ], 'prisma');
  assert.equal(list.length, 8);
  const lib2 = { category: 'misuse', package: 'libx' };
  assert.notEqual(stableId(authz('GET', lib2)), stableId(authz('DELETE', lib2)));
  const old = { category: 'outdated_stable', package: 'a', line: 5 };
  assert.equal(stableId(dep({ ...old, title: 'atrasado, corrige CVE-2026-0001' })), stableId(dep({ ...old, title: 'atrasado' })));
});

test('defeito novo fundido em achado refutado reabre; título novo sem linha gera aviso', (t) => {
  const p = pack(t), a = authz('A', { line: 4 });
  const [first] = p.merge([a]).list;
  run('sync-progress', '--dir', p.dir, '--refute', first.id, '--evidence', 'há guarda em src/a.js');
  assert.equal(p.merge([a]).list[0].status, 'refuted');
  assert.equal(p.merge([a, authz('B', { line: 4 })]).list[0].status, 'open');
  p.merge([authz('descrito assim')]);
  assert.match(p.merge([authz('descrito de outro jeito')]).stderr, /não reapareceu/);
});

const clean = (f) => JSON.stringify(lib.normalizeFinding(f));
test('segredo fora do lugar esperado também é omitido', () => {
  const plain = 'segredoficticio';
  for (const f of [
    secret(`mysql -p${VALUE} --host=db`),
    secret(undefined, { evidence: `const apiKey = '${VALUE}'` }),
    secret(`const apiKey ${lib.REDACTED}`, { evidence: `apiKey: ${VALUE}` }),
    secret(`${VALUE}==`),
    secret(`apiKey = '${VALUE}'`, { category: 'secret-exposure' }),
    secret(`apiKey = '${VALUE}'`, { category: 'info-disclosure', cwe: 'CWE-200' }),
  ]) assert.ok(!clean(f).includes(VALUE), JSON.stringify(f));
  assert.ok(!clean(secret(`mysql -p${plain} banco`)).includes(plain), 'sem dígito, aspas nem sinal de igual');
  assert.ok(!clean(secret(`DB_PASSWORD=${plain}`, { evidence: `o valor ${plain} está no arquivo` })).includes(plain));
});

test('omitir não altera campos estruturais, identidade nem texto comum', () => {
  const f = lib.normalizeFinding(secret("connect('security', 'high', 'HIGH', 'hardcoded-secret')", { fix: 'ler o secret do ambiente' }));
  assert.deepEqual([f.category, f.severity, f.confidence, f.fix], ['hardcoded-secret', 'HIGH', 'high', 'ler o secret do ambiente']);
  assert.equal(stableId(f), stableId(secret(undefined)));
  const evidence = 'o arquivo começa com -----BEGIN PRIVATE KEY----- e npm_config_ignore_scripts usa sk-chasing-dot-before, que aparece depois';
  assert.equal(lib.normalizeFinding(authz('x', { line: 1, evidence })).evidence, evidence);
  const kind = 'PRIVATE' + ' KEY';
  const pem = `-----BEGIN ${kind}-----\n${'Ab1/'.repeat(16)}\n-----END ${kind}-----`;
  assert.ok(!clean(authz('x', { line: 1, evidence: pem })).includes('Ab1/'));
});

test('limpeza é linear em texto longo', () => {
  const started = process.hrtime.bigint();
  for (const s of ['a'.repeat(60000), "'".repeat(60000), `-----BEGIN PRIVATE KEY-----${'\n'.repeat(60000)}`, 'password'.repeat(7000), 'key:'.repeat(15000)])
    lib.normalizeFinding(secret(s.slice(0, 60000), { evidence: s }));
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 8000);
});

test('refutar segredo sem linha citando o nome da variável mantém ID, título e desfecho', (t) => {
  const p = pack(t);
  const found = [
    secret(undefined, { line: 0, title: 'STRIPE_KEY_V2 versionada', evidence: 'a chave (`STRIPE_KEY_V2`) está em (`src/config.ts`), ver `DB_PASSWORD`' }),
    secret(undefined, { line: 0, title: 'SENDGRID_KEY versionada', evidence: 'a chave (`SENDGRID_KEY`) está no arquivo' }),
    secret(undefined, { line: 0, title: 'mailerKeyV2 versionada', evidence: 'está no arquivo' }),
  ];
  const { list } = p.merge(found);
  assert.deepEqual(list.map((f) => f.title).sort(), ['SENDGRID_KEY versionada', 'STRIPE_KEY_V2 versionada', 'mailerKeyV2 versionada']);
  assert.match(list.find((f) => /STRIPE/.test(f.title)).evidence, /src\/config\.ts.*DB_PASSWORD/);
  for (const f of list) run('sync-progress', '--dir', p.dir, '--refute', f.id, '--evidence', `é só o nome (\`${f.title.split(' ')[0]}\`), lido do cofre em runtime`);
  run('lint-findings', '--dir', p.dir);
  for (const again of [p.merge(found).list, p.merge(found).list])
    assert.deepEqual(again.map((f) => [f.id, f.title, f.status, f.detector_missing]), list.map((f) => [f.id, f.title, 'refuted', undefined]));
  run('lint-findings', '--dir', p.dir);
});

test('valor conhecido só por um dos achados fundidos não aparece no outro', (t) => {
  const { list } = pack(t).merge([secret(`apiKey='${VALUE}'`), secret(undefined, { title: 'chave exposta', evidence: `o ${VALUE} vai para produção` })]);
  assert.equal(list.length, 1);
  assert.equal(list[0].merged_from.length, 1);
  assert.ok(!JSON.stringify(list).includes(VALUE));
});

test('nomes, caminhos e palavras comuns continuam legíveis', () => {
  const env = lib.normalizeFinding(secret('const apiKey = process.env.API_KEY', { fix: 'usar process.env.API_KEY sem fallback' }));
  assert.equal(env.fix, 'usar process.env.API_KEY sem fallback');
  const word = lib.normalizeFinding(secret("connect('main', 'valor')", { impact: 'remaining domain' }));
  assert.equal(word.impact, 'remaining domain');
  assert.deepEqual(lib.normalizeFinding(word), word);
  for (const evidence of [`senha: ${VALUE}`, `o valor "${VALUE}" está na linha 1`, `mysql -p${VALUE}, senha: ${VALUE}.`])
    assert.ok(!clean(secret(undefined, { evidence })).includes(VALUE), evidence);
  assert.ok(!clean(secret(`mysql -p${VALUE}`, { evidence: `usa ${VALUE}` })).includes(VALUE));
});

test('atribuição sem aspas é omitida no snippet de qualquer achado de segurança', () => {
  const cut = (snippet) => lib.normalizeFinding(authz('x', { line: 1, category: 'weak-crypto', snippet })).snippet;
  for (const s of [`API_KEY=${VALUE}`, `password: ${VALUE}`, 'DB_PASSWORD=segredoficticio', 'password: segredoficticio']) assert.match(cut(s), /omitido›$/, s);
  for (const s of ['password: string', 'token = getToken2(user)', 'secret = process.env.SECRET2', 'max_tokens: 4096', 'if (token === other)', 'token: AccessToken'])
    assert.equal(cut(s), s);
});
