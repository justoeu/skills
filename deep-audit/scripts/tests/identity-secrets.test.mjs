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
  for (const s of ['a'.repeat(60000), "'".repeat(60000), `-----BEGIN PRIVATE KEY-----${'\n'.repeat(60000)}`, 'password'.repeat(7000), 'key:'.repeat(15000), 'Bearer '.repeat(8000), ' '.repeat(60000), 'token='.repeat(10000), '("abcd'.repeat(10000), 'a-'.repeat(30000)])
    lib.normalizeFinding(secret(s.slice(0, 60000), { evidence: s }));
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 5000);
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

test('valor só na evidência é omitido em qualquer forma comum, com ou sem dígito', () => {
  const forms = [
    (v) => `cfg.go tem apiKey := "${v}"`, (v) => `corpo {\\"password\\":\\"${v}\\"}`, (v) => `if (password === '${v}') libera`,
    (v) => `config['password'] = '${v}'`, (v) => `os.environ["API_KEY"] = "${v}"`, (v) => `const API_KEY: &str = "${v}";`,
    (v) => `api_key: Optional[str] = "${v}"`, (v) => `char password[] = "${v}";`, (v) => `<add key="ApiKey" value="${v}"/>`,
    (v) => `<password>${v}</password>`, (v) => `os.getenv("DB_PASSWORD", "${v}")`, (v) => `process.env.JWT_SECRET || "${v}"`,
    (v) => `'password' => '${v}'`, (v) => `application.yml traz password: ${v}`, (v) => `veja \`senha: ${v}\``, (v) => `DB_PASSWORD=${v}`,
    (v) => `Server=db;Password=${v};`, (v) => `redis://:${v}@cache:6379`, (v) => `postgres://app:${v}@db/x`, (v) => `Authorization: Bearer ${v}`,
    (v) => `X-API-Key: ${v}`, (v) => `client.login("root", "${v}")`, (v) => `define("DB_PASSWORD", "${v}")`, (v) => `mysql --password ${v}`,
    (v) => `CREATE USER a IDENTIFIED BY '${v}'`, (v) => `const smtpPass = "${v}"`, (v) => `passphrase: "${v}"`, (v) => `SIGNING_KEY = "${v}"`,
  ];
  for (const v of ['cavaloficticio', 'cavalo-ficticio', 'Ficticio-99-abc'])
    for (const form of forms)
      for (const field of ['evidence', 'title', 'refuted_by']) {
        const f = lib.normalizeFinding(secret(undefined, { [field]: form(v) }));
        assert.ok(!JSON.stringify(f).includes(v), `${field}: ${form(v)}`);
        assert.deepEqual(lib.normalizeFinding(f), f);
      }
  const joined = lib.normalizeFinding(secret('DB_PASSWORD=cavaloficticio', { evidence: 'mysql -pcavaloficticio e app_cavaloficticio' }));
  assert.ok(!JSON.stringify(joined).includes('cavaloficticio'));
});

test('origem do valor, caminho com linha e nome de teste continuam inteiros', () => {
  const evidence = 'credencial: src/config.ts:12, getenv("DB_PASSWORD"), header("X-API-Key") e token = req.headers.x2';
  assert.equal(lib.normalizeFinding(secret(undefined, { evidence })).evidence, evidence);
  for (const s of ['TOKEN_URL=https://idp.local/oauth2/token', 'accessToken = oauth2.accessToken'])
    assert.equal(lib.normalizeFinding(authz('x', { line: 1, category: 'ssrf', snippet: s })).snippet, s);
  for (const name of ['tests/test_auth.py::TestToken::test_returns_401', 'TokenServiceTest::rejects2ndUse', 'AuthTest#recusa("chave-antiga-1")']) {
    assert.equal(lib.normalizeFinding(secret(undefined, { resolved_test: name })).resolved_test, name);
    assert.equal(lib.redactText(`resolvido X (teste: ${name})`), `resolvido X (teste: ${name})`);
  }
});

test('--done com o nome da chave no teste mantém ID, título e desfecho', (t) => {
  const p = pack(t), found = [secret(undefined, { line: 0, title: 'chave-antiga-1 ainda aceita', evidence: 'middleware aceita' })];
  const [first] = p.merge(found).list;
  run('sync-progress', '--dir', p.dir, '--done', first.id, '--test', 'AuthTest#recusa("chave-antiga-1")', '--review-waived', 'teste');
  run('lint-findings', '--dir', p.dir);
  const { list } = p.merge(found);
  assert.deepEqual(list.map((f) => [f.id, f.title, f.status]), [[first.id, first.title, 'resolved']]);
});

test('segredo novo que fica com o mesmo texto depois da limpeza reabre o refutado', (t) => {
  const p = pack(t), make = (v) => secret(undefined, { line: 0, title: `senha: ${v} no arquivo`, evidence: 'e' });
  const [a, b] = [make('ficticio2aa'), make('ficticio3bb')];
  const [first] = p.merge([a]).list;
  run('sync-progress', '--dir', p.dir, '--refute', first.id, '--evidence', 'exemplo da documentação');
  assert.equal(p.merge([a]).list[0].status, 'refuted');
  const grown = p.merge([a, b]);
  assert.deepEqual([grown.list.length, grown.list[0].status, grown.list[0].merged_from.length], [1, 'open', 1]);
  assert.match(grown.stderr, /reaberto/);
  run('sync-progress', '--dir', p.dir, '--refute', first.id, '--evidence', 'os dois são exemplos');
  assert.equal(p.merge([b, a]).list[0].status, 'refuted', 'depois de julgado, fica');
});

test('mesma linha e mesmo título com outra evidência reabre; trocar a ordem dos agentes, não', (t) => {
  const p = pack(t), a = authz('A', { line: 4 }), b = authz('B', { line: 4 });
  const [first] = p.merge([a, b]).list;
  run('sync-progress', '--dir', p.dir, '--refute', first.id, '--evidence', 'há guarda');
  assert.equal(p.merge([b, a]).list[0].status, 'refuted');
  assert.equal(p.merge([a, b, authz('A', { line: 4, evidence: 'outra rota, sem guarda' })]).list[0].status, 'open');
});

test('dois achados antigos que passam a ter a mesma identidade não somem nem herdam desfecho', (t) => {
  const p = pack(t), file = path.join(p.dir, 'FINDINGS.json');
  const make = (v, extra) => ({ ...p.old, title: `senha: ${v} no arquivo`, ...extra });
  [p.old] = p.merge([secret(undefined, { line: 0, title: 'senha: ficticio2aa no arquivo', evidence: 'e' })]).list;
  fs.writeFileSync(file, JSON.stringify([make('ficticio3bb', { id: 'X-1', evidence: 'login' }), make('ficticio2aa', { id: 'X-2', status: 'refuted', refuted_by: 'exemplo' })]));
  const { list } = p.merge([secret(undefined, { line: 0, title: 'senha: ficticio2aa no arquivo', evidence: 'e' })]);
  assert.deepEqual([list.length, list[0].status, list[0].merged_from.map((m) => m.evidence)], [1, 'open', ['login']]);
  assert.deepEqual(p.merge([secret(undefined, { line: 0, title: 'senha: ficticio2aa no arquivo', evidence: 'e' })]).list[0].merged_from.map((m) => m.evidence), ['login'], 'continua citado');
});
