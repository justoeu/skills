import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  compose, configure, dropMessage, findRun, forbiddenContent, lastChannel, markPosted, markSeen, parseTs, readSlack,
  registerAgent,
} from '../slack-thread.mjs';
import { resumeState } from '../resume.mjs';
import { redactPack } from '../redact.mjs';
import { closeRun, initRun } from '../run-meta.mjs';
import { artifactIdentity, withPackLock, withSlackLock, writeJson } from '../state-io.mjs';
import { completePack } from './helpers/complete-pack.mjs';

const CLI = fileURLToPath(new URL('../slack-thread.mjs', import.meta.url));
const WORKTREES = fileURLToPath(new URL('../worktrees.mjs', import.meta.url));
const STATE_IO = new URL('../state-io.mjs', import.meta.url).href;
const TS = '1767142800.000100';
const REPLY = '1767142900.000200';
const CHANNEL = { channelId: 'C0D0TESTE1', channelName: '#agentes' };
/** Link como o Slack devolve: a resposta traz thread_ts; a mensagem de canal, não. */
const link = (ts, thread, channel = CHANNEL.channelId) =>
  `https://x.slack.com/archives/${channel}/p${ts.replace('.', '')}${thread ? `?thread_ts=${thread}&cid=${channel}` : ''}`;
const ORACLE = { name: 'Oráculo', role: 'oracle', scope: 'Conduz e integra', llm: 'Claude' };

function pack(t, name = 'run-a', at = '2026-12-30T10:00:00Z') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-slack-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, dir: packIn(root, name, at) };
}
function packIn(root, name, at) {
  const dir = path.join(root, 'docs/impl/make-me-happy', name);
  writeJson(path.join(dir, 'run-meta.json'), {
    run_id: name, app: 'loja', branch: 'feature/x', spec: 'docs/x.md', spec_status: 'confirmed',
    repo_root: root, status: 'in_progress', updated_at: at,
  });
  writeJson(path.join(dir, 'TASKS.json'), { tasks: [{ id: 'T-001', status: 'OPEN' }] });
  return dir;
}
function opened(t) {
  const run = pack(t);
  configure(run.dir, CHANNEL);
  registerAgent(run.dir, ORACLE);
  const root = compose(run.dir, { from: 'Oráculo', type: 'ABERTURA', text: 'Cancelar pedidos concluídos' });
  markPosted(run.dir, { id: root.id, ts: link(TS) });
  return { ...run, opening: root };
}
function seal(dir) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'run-meta.json'), 'utf8'));
  // O close real troca a raiz por um marcador antes de selar.
  writeJson(path.join(dir, 'run-meta.json'), { ...meta, status: 'closed', repo_root: '<repo>' });
  writeJson(path.join(dir, 'closure.json'), { run_id: meta.run_id, closable: true, artifact_hash: artifactIdentity(dir) });
}
function gitRepo(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-slack-git-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  git('init', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-m', 'init');
  git('checkout', '-b', 'feature/x');
  return { root, git };
}

test('uma run abre uma thread e toda mensagem seguinte vai nela', (t) => {
  const { dir, opening } = opened(t);
  assert.equal(opening.thread_ts, null);
  assert.match(opening.message, /^\*\*\[Oráculo · oracle · Claude\] ABERTURA\*\*/);
  for (const detail of ['Cancelar pedidos concluídos', 'loja', 'feature/x', 'docs/x.md', 'run-a'])
    assert.ok(opening.message.includes(detail), detail);

  const next = compose(dir, { from: 'Oráculo', type: 'PEDIDO', task: 'T-001', text: 'Quem assume?' });
  assert.equal(next.thread_ts, TS);
  assert.equal(next.channel_id, 'C0D0TESTE1');
  assert.match(next.message, /PEDIDO · T-001/);
  assert.throws(() => compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'de novo' }), /já existe/);
  assert.throws(() => configure(dir, { ...CHANNEL, channelId: 'C0D0OUTRO1' }), /canal não muda/);
});

test('sem thread aberta nenhuma mensagem vai solta para o canal', (t) => {
  const { dir } = pack(t);
  assert.throws(() => compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'oi' }), /canal não definido/);
  configure(dir, CHANNEL);
  registerAgent(dir, ORACLE);
  assert.throws(() => compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'oi' }), /abra a thread/);
  compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo' });
  assert.throws(() => compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo' }), /ABERTURA pendente/);
});

test('cada agente tem nome único, papel e escopo', (t) => {
  const { dir } = opened(t);
  assert.throws(() => compose(dir, { from: 'Bigorna-1', type: 'ANDAMENTO', text: 'oi' }), /não registrado/);
  const agent = { name: 'Bigorna-1', role: 'implementer', scope: 'T-001, servidor', llm: 'Codex' };
  registerAgent(dir, agent);
  registerAgent(dir, { ...agent, scope: 'T-001 e T-002' });
  assert.throws(() => registerAgent(dir, { ...agent, llm: 'Claude' }), /nome em uso/);
  assert.throws(() => registerAgent(dir, { ...agent, name: 'Régua', scope: ' ' }), /scope obrigatório/);
  assert.throws(() => registerAgent(dir, { ...agent, name: 'Oráculo] FIM' }), /não aceitam/);
  const agents = readSlack(dir).agents;
  assert.deepEqual(agents.map((a) => [a.name, a.scope]), [['Oráculo', 'Conduz e integra'], ['Bigorna-1', 'T-001 e T-002']]);
});

test('mensagem não enviada continua pendente até a confirmação', (t) => {
  const { dir } = opened(t);
  const m = compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'meio do caminho' });
  assert.deepEqual(readSlack(dir).messages.map((x) => x.id), [m.id]);
  assert.throws(() => markPosted(dir, { id: m.id, ts: 'ontem' }), /link inválido/);
  assert.equal(readSlack(dir).messages.length, 1);
  markPosted(dir, { id: m.id, ts: link(REPLY, TS) });
  assert.equal(readSlack(dir).messages.length, 0);
  assert.equal(readSlack(dir).thread_ts, TS, 'resposta não troca a thread');
  assert.throws(() => markPosted(dir, { id: m.id, ts: link(REPLY, TS) }), /não encontrada/);
});

test('segredo e dado pessoal são recusados sem aparecer no erro nem no estado', (t) => {
  const { dir } = opened(t);
  const samples = [
    ['chave privada', '-----BEGIN RSA PRIVATE KEY-----'],
    ['token', `use xoxb-${'1'.repeat(12)}`],
    ['token', `sk_live_${'a1'.repeat(12)}`],
    ['token', `npm_${'a1'.repeat(18)}`],
    ['token', `AIza${'a1'.repeat(17)}b`],
    ['webhook do Slack', 'https://hooks.slack.com/services/T000/B000/abc'],
    ['chave da AWS', `AKIA${'A'.repeat(16)}`],
    ['JWT', `eyJ${'a'.repeat(10)}.${'b'.repeat(10)}.${'c'.repeat(10)}`],
    ['cabeçalho de autorização', `Authorization: Basic ${'z'.repeat(12)}`],
    ['cabeçalho de autorização', 'authorization: abc123def'],
    ['credencial', 'DB_PASSWORD=trocar123'],
    ['credencial', 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENG'],
    ['credencial', 'SECRET_KEY=abc123def456'],
    ['credencial', 'DB_PASS=trocar123'],
    ['credencial', 'PRIVATE_KEY=abc123def456'],
    ['credencial', 'JWT_SECRET=somenteletras'],
    ['credencial', '"password": "trocar123"'],
    ['credencial', 'a senha é trocar123'],
    ['credencial', 'a senha é trocar123'.normalize('NFD')],
    ['credencial', '**Senha do banco:** trocar123'],
    ['credencial', 'spring.datasource.password=somenteletras'],
    ['credencial', 'spring.datasource.password = somenteletras'],
    ['credencial', 'DB_PASSWORD = "somenteletras"'],
    ['credencial', '"password": "somenteletras"'],
    ['credencial', 'password: somenteletras'],
    ['credencial', '"password": "admin"'],
    ['credencial', 'api_key: somenteletras'],
    ['credencial', 'DB_PASSWORD=admin'],
    ['credencial', "password => 'abc123def'"],
    ['credencial', 'senha: 12345'],
    ['credencial', 'a senha é 12345'],
    ['credencial', 'senha: token: abc123def'],
    ['cookie', 'Cookie: SESSION=abc123def456'],
    ['cookie', "curl -H 'Cookie: theme=dark; SESSION=abcdefghij'"],
    ['URL com credencial', 'postgres://app:segredo1@db/loja'],
    ['URL com credencial', 'redis://:senha@h'],
    ['CPF', 'paciente 123.456.789-09'],
    ['CPF', 'paciente 12345678909'],
    ['CPF', 'cpf 12345678900'],
    ['telefone', 'ligar para (11) 98888-7777'],
    ['telefone', 'ligar para 11 98888-7777'],
    ['telefone', '+5511988887777'],
    ['e-mail', 'fulano@exemplo.com.br'],
    ['e-mail', 'fulano@123milhas.com'],
  ];
  for (const [label, text] of samples) {
    assert.throws(
      () => compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text }),
      (e) => e.message.includes(label) && !e.message.includes(text),
      `${label}: ${text}`,
    );
  }
  assert.equal(readSlack(dir).messages.length, 0);
});

test('texto técnico legítimo não é recusado', () => {
  for (const ok of [
    'o token expira em 30 min', 'senha: [PROTECTED]', 'DB_PASSWORD=${DB_PASSWORD}', 'DB_PASSWORD=$DB_PASSWORD', 'token: ***',
    'commit c6322980d2 em git@servidor.exemplo.com', 'versão 0.212.0 às 19:07', 'RecordPiiToStringRatchetTest falhou',
    'senha: obrigatório', 'senha: obrigatório.', 'token: inválido', 'Segredo: nenhum', 'password: string', 'password: string|null',
    'Authorization: ausente', 'Authorization: Bearer <token>', 'react@19.2.0-beta', 'password: varchar(255) not null',
    'password: @NotBlank', 'tokens: 150000 usados', 'pass: 178/178', 'secretaria: 1199999', 'Senha: 8 a 64 caracteres',
    'POSTGRES_PASSWORD_FILE=/etc/app/pg', 'https://user:***@host/x', 'run 19876543210 da CI', 'ts 1767142800.000100',
    'npm_config_minimum_release_age ausente', 'linhas 12 1000-2000', 'a senha é bcrypt/argon2id', 'o segredo é AES-256/GCM',
    'JWT_SECRET=obrigatória', 'token: 178/178', 'actions/checkout@v4.2.2-beta', 'senha: trocada ontem', 'token: renovado', 'token: 30min',
    'password: @Size(min=8, max=64)', 'token=xxxxxxxx', 'WHERE token = :token', 'password = req.body.password',
    'Set-Cookie: SESSION=; Max-Age=0', 'Set-Cookie: SESSION=<id>; Path=/; SameSite=Strict; Secure',
  ]) assert.equal(forbiddenContent(ok), null, ok);
});

test('caminho da máquina sai relativo e não há menção ao canal inteiro', (t) => {
  const { dir, root } = opened(t);
  const m = compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: `veja ${root}/src/a.js e ${os.homedir()}/b` });
  assert.ok(m.message.includes('veja src/a.js e ~/b'));
  assert.ok(!m.message.includes(root));
  for (const text of ['@channel atenção', '@here', '<!everyone> oi'])
    assert.throws(() => compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text }), /menção/);
});

test('texto, tipo, tamanho e task são conferidos', (t) => {
  const { dir } = opened(t);
  const send = (extra) => compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'ok', ...extra });
  assert.throws(() => send({ type: 'GRITO' }), /tipo inválido/);
  assert.throws(() => send({ text: '  ' }), /texto obrigatório/);
  assert.throws(() => send({ text: 'a'.repeat(5000) }), /limite é 4500/);
  assert.throws(() => send({ text: 'token: expirou' }), /escreva em frase/, 'o erro diz como reescrever');
  assert.throws(() => send({ task: 'T-999' }), /task desconhecida/);
  assert.match(send({ type: 'PEDIDO', task: 'T-001' }).message, /PEDIDO · T-001/);
});

test('FIM só sai com a run fechada e selada', (t) => {
  const { dir } = opened(t);
  assert.throws(() => compose(dir, { from: 'Oráculo', type: 'FIM', text: 'pronto' }), /só depois do close/);
  compose(dir, { from: 'Oráculo', type: 'PAUSA', text: 'volto amanhã' });
  seal(dir);
  assert.match(compose(dir, { from: 'Oráculo', type: 'FIM', text: 'pronto' }).message, /FIM/);
});

test('FIM não mostra a pasta da máquina, mesmo com o repo fora da home', (t) => {
  const { dir, root } = opened(t);
  seal(dir);
  const m = compose(dir, { from: 'Oráculo', type: 'FIM', text: `relatório em ${dir}/report.html` });
  assert.ok(!m.message.includes(root), m.message);
  assert.ok(m.message.includes('em docs/impl/make-me-happy/run-a/report.html'));
});

test('cada agente guarda até onde leu e o cursor não volta', (t) => {
  const { dir } = opened(t);
  registerAgent(dir, { name: 'Lupa', role: 'correctness-reviewer', scope: 'revisão', llm: 'Codex' });
  markSeen(dir, { from: 'Lupa', ts: '1767142900.000200' });
  assert.equal(markSeen(dir, { from: 'Lupa', ts: TS }).seen_ts, '1767142900.000200');
  assert.equal(readSlack(dir).agents.find((a) => a.name === 'Oráculo').seen_ts, null);
});

test('ts aceita o link da mensagem, inclusive o de resposta', () => {
  assert.equal(parseTs('https://x.slack.com/archives/C1/p1767142800000100'), TS);
  assert.equal(parseTs('https://x.slack.com/archives/C1/p1767142800000100?thread_ts=1767000000.000001&cid=C1'), TS);
  assert.throws(() => parseTs('https://x.slack.com/archives/C1'), /ts inválido/);
});

test('retomada devolve a mesma thread; canal anterior é só sugestão', (t) => {
  const { root, dir } = opened(t);
  assert.deepEqual(resumeState(root).slack, {
    enabled: true, channel_id: 'C0D0TESTE1', channel_name: 'agentes', thread_ts: TS, pending: 0,
  });
  const newer = packIn(root, 'run-b', '2026-12-30T12:00:00Z');
  assert.equal(resumeState(root).slack, null, 'run nova ainda não perguntou o canal');
  configure(newer, { off: true, reason: 'sem Slack hoje' });
  assert.equal(resumeState(root).slack.enabled, false);
  assert.throws(() => registerAgent(newer, ORACLE), /desligado/);
  assert.deepEqual(lastChannel(root), { channel_id: 'C0D0TESTE1', channel_name: 'agentes' });
  assert.ok(dir);
});

test('CLI lê o texto pela entrada padrão, sem o shell interpretar', (t) => {
  const { dir } = opened(t);
  const text = 'rode `npm test` e veja $HOME';
  const ok = spawnSync('node', [CLI, 'compose', '--dir', dir, '--from', 'Oráculo', '--type', 'ANDAMENTO', '--text-file', '-'],
    { input: text, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(JSON.parse(ok.stdout).message.endsWith(text));
  for (const args of [['status'], ['nada', '--dir', dir], ['status', '--dir', os.tmpdir()]])
    assert.equal(spawnSync('node', [CLI, ...args], { encoding: 'utf8' }).status, 1, args.join(' '));
});

test('a conversa anda enquanto a suíte de testes segura o pack', (t) => {
  const { dir } = opened(t);
  withPackLock(dir, () => {
    compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'suíte rodando' });
    markSeen(dir, { from: 'Oráculo', ts: REPLY });
  });
  assert.equal(readSlack(dir).messages.length, 1);
  assert.equal(readSlack(dir).agents[0].seen_ts, REPLY);

  // Mesma prova pelo caminho real: a mensagem sai de dentro do comando de teste do add.
  const { root } = gitRepo(t);
  const run = initRun(root, { kind: 'feature' }).dir;
  configure(run, CHANNEL);
  registerAgent(run, ORACLE);
  const say = `"${process.execPath}" "${CLI}" compose --dir "${run}" --from Oráculo --type ABERTURA --text objetivo`;
  const add = spawnSync(process.execPath, [WORKTREES, 'add', '--root', root, '--count', '1', '--out', run, '--test-cmd', say], { encoding: 'utf8' });
  assert.equal(add.status, 0, add.stderr);
  assert.equal(readSlack(run).messages.length, 1);
});

test('texto grande é recusado sem esperar o lock e o filtro não cresce com o quadrado', (t) => {
  const { dir } = opened(t);
  const big = 'x'.repeat(90_000);
  withSlackLock(dir, () => {
    const refuse = (action) => assert.throws(action, /limite é/);
    refuse(() => compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: big }));
    refuse(() => registerAgent(dir, { ...ORACLE, scope: big }));
    refuse(() => registerAgent(dir, { ...ORACLE, llm: big }));
    refuse(() => configure(dir, { off: true, reason: big }));
    refuse(() => dropMessage(dir, { id: 1, reason: big }));
  });
  for (const unit of ['x', 'a-', 'a.', 'A_', 'a+a', 'senha ', `eyJ-`]) {
    const start = performance.now();
    forbiddenContent(unit.repeat(90_000 / unit.length));
    assert.ok(performance.now() - start < 3000, `lento com ${unit}`);
  }
  const start = performance.now();
  forbiddenContent(`senha=${'!'.repeat(90_000)}x`);
  assert.ok(performance.now() - start < 3000, 'lento com pontuação');
});

test('mensagens simultâneas de vários agentes não se perdem', async (t) => {
  const { dir } = opened(t);
  const send = (i) => new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, 'compose', '--dir', dir, '--from', 'Oráculo', '--type', 'ANDAMENTO', '--text', `m${i}`]);
    let err = '';
    p.stderr.on('data', (c) => { err += c; });
    p.on('close', (code) => resolve({ code, err }));
  });
  const sent = await Promise.all(Array.from({ length: 12 }, (_, i) => send(i)));
  assert.deepEqual(sent.filter((r) => r.code !== 0), []);
  const { messages } = readSlack(dir);
  assert.equal(new Set(messages.map((m) => m.id)).size, 12);
  assert.equal(new Set(messages.map((m) => m.text)).size, 12);
});

test('soltar o lock sob disputa não falha nem apaga o dono seguinte', async (t) => {
  const { dir } = opened(t);
  const counter = path.join(dir, 'contador');
  fs.writeFileSync(counter, '0');
  const code = `
    import fs from 'node:fs';
    import { withSlackLock } from ${JSON.stringify(STATE_IO)};
    const [, dir, file] = process.argv;
    for (let i = 0; i < 25; i += 1) withSlackLock(dir, () => fs.writeFileSync(file, String(Number(fs.readFileSync(file, 'utf8')) + 1)));`;
  const run = () => new Promise((resolve) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code, dir, counter]);
    let err = '';
    p.stderr.on('data', (c) => { err += c; });
    p.on('close', (status) => resolve(status ? err : null));
  });
  const errors = await Promise.all(Array.from({ length: 12 }, run));
  assert.deepEqual(errors.filter(Boolean), []);
  assert.equal(fs.readFileSync(counter, 'utf8'), '300');
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.slack-lock')), []);
});

test('lock ocupado do Slack espera pouco e depois avisa', (t) => {
  const { dir } = opened(t);
  withSlackLock(dir, () => assert.throws(() => withSlackLock(dir, () => {}, 100), /slack\.json writer busy/));
  withSlackLock(dir, () => {}, 0);
});

test('close espera a mensagem que está sendo gravada e a redige', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-slack-close-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeJson(path.join(root, 'TASKS.json'), { tasks: [{ id: 'T-1', title: 'x', status: 'DONE', worktree: 1, tests_added: 1, red_green: true,
    red: { ok: false, command: 'a', output_excerpt: 'b' }, green: { ok: true, command: 'a', output_excerpt: 'b' } }] });
  writeJson(path.join(root, 'worktrees.json'), { skipped: true, reason: 'fixture' });
  writeJson(path.join(root, 'coverage.json'), { pct: 95 });
  writeJson(path.join(root, 'immutability.json'), { green: true, tests: ['contrato'] });
  for (const axis of ['standards', 'spec', 'correctness'])
    writeJson(path.join(root, `reviews/${axis}.json`), { axis, verdict: 'APPROVE', findings: [] });
  // Pack fora da árvore do produto: o slack.json não pode entrar no hash do código.
  const product = path.join(root, 'produto');
  fs.mkdirSync(product);
  fs.writeFileSync(path.join(product, 'spec.md'), 'contrato');
  writeJson(path.join(root, 'run-meta.json'), { repo_root: product });
  completePack(root);
  configure(root, CHANNEL);
  const writer = `
    import fs from 'node:fs';
    import { withSlackLock, readJson, writeJson } from ${JSON.stringify(STATE_IO)};
    const file = process.argv[1] + '/slack.json';
    withSlackLock(process.argv[1], () => {
      const state = readJson(file);
      fs.writeSync(1, 'ready');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      writeJson(file, { ...state, messages: [{ id: 1, text: 'veja ' + process.argv[2] + '/x' }] });
    });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', writer, root, os.homedir()], { stdio: ['ignore', 'pipe', 'inherit'] });
  const done = new Promise((resolve) => child.on('close', resolve));
  await new Promise((resolve) => child.stdout.once('data', resolve));
  closeRun(root);
  assert.equal(await done, 0);
  assert.deepEqual(readSlack(root).messages, [{ id: 1, text: 'veja ~/x' }]);
});

test('a redação do pack não entra na pasta de lock de quem está esperando', (t) => {
  const { dir } = opened(t);
  const waiting = path.join(dir, '.slack-lock-9-x', 'owner-9-x.json');
  writeJson(waiting, { nota: os.homedir() });
  assert.ok(redactPack(dir, {}).every((f) => !f.includes('lock')));
  assert.ok(fs.readFileSync(waiting, 'utf8').includes(os.homedir()));
});

test('repetir config com mensagem pendente não apaga a pendência nem libera outra ABERTURA', (t) => {
  const { dir, root } = pack(t);
  configure(dir, CHANNEL);
  registerAgent(dir, ORACLE);
  configure(dir, { ...CHANNEL, channelId: 'C0D0OUTRO1' });
  configure(dir, CHANNEL);
  const open = () => compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo' });
  const first = open();
  for (const channelId of ['C0D0TESTE1', 'C0D0OUTRO1'])
    assert.throws(() => configure(dir, { ...CHANNEL, channelId }), /pendente.*posted.*drop/);
  assert.throws(open, /ABERTURA pendente/);
  assert.equal(resumeState(root).slack.pending, 1);
  assert.equal(readSlack(dir).messages[0].id, first.id);
});

test('posted confere canal, thread e se o link é mesmo o da mensagem', (t) => {
  const { dir } = pack(t);
  configure(dir, CHANNEL);
  registerAgent(dir, ORACLE);
  const root = compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo' });
  const other = '1767000000.000001';
  assert.throws(() => markPosted(dir, { id: root.id, ts: TS }), /link inválido/);
  assert.throws(() => markPosted(dir, { id: root.id, ts: link(TS, null, 'C0D0OUTRO1') }), /outro canal/);
  assert.throws(() => markPosted(dir, { id: root.id, ts: link(TS, other) }), /outra thread/);
  assert.equal(readSlack(dir).thread_ts, null, 'link recusado não abre a thread');
  markPosted(dir, { id: root.id, ts: link(TS) });

  const m = compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'meio' });
  const refuse = (ts, reason) => assert.throws(() => markPosted(dir, { id: m.id, ts }), reason);
  refuse(REPLY, /link inválido/);
  refuse(`https://exemplo.com/archives/${CHANNEL.channelId}/p1767142900000200?thread_ts=${TS}`, /link inválido/);
  refuse(link(REPLY, TS, 'C0D0OUTRO1'), /outro canal/);
  refuse(link(REPLY, other), /outra thread/);
  refuse(link(REPLY), /solta no canal/);
  refuse(link(TS), /link da ABERTURA/);
  refuse(link(TS, TS), /link da ABERTURA/);
  assert.equal(readSlack(dir).messages.length, 1);
  const ok = spawnSync('node', [CLI, 'posted', '--dir', dir, '--id', String(m.id), '--link', link(REPLY, TS)], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).pending, 0);
});

test('sem o link, posted aceita o ts e o thread_ts lidos na thread', (t) => {
  const { dir } = pack(t);
  configure(dir, CHANNEL);
  registerAgent(dir, ORACLE);
  const other = '1767000000.000001';
  const root = compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo' });
  assert.throws(() => markPosted(dir, { id: root.id, ts: TS, thread: other }), /outra thread/);
  assert.equal(markPosted(dir, { id: root.id, ts: TS, thread: TS }).thread_ts, TS);

  const m = compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'meio' });
  const refuse = (place, reason) => assert.throws(() => markPosted(dir, { id: m.id, ...place }), reason);
  refuse({ ts: REPLY }, /link inválido.*não é motivo para reenviar/);
  refuse({ ts: REPLY, thread: 'ontem' }, /ts inválido/);
  refuse({ ts: REPLY, thread: other }, /outra thread/);
  refuse({ ts: TS, thread: TS }, /link da ABERTURA.*não é motivo para reenviar/);
  refuse({ ts: link(REPLY, other), thread: TS }, /outra thread/);
  const ok = spawnSync('node', [CLI, 'posted', '--dir', dir, '--id', String(m.id), '--ts', REPLY, '--thread', TS], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readSlack(dir).messages.length, 0);
});

test('mensagem que não saiu é descartada com motivo e libera outra ABERTURA', (t) => {
  const { dir } = pack(t);
  configure(dir, CHANNEL);
  registerAgent(dir, ORACLE);
  const lost = compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'texto que não saiu' });
  assert.throws(() => dropMessage(dir, { id: lost.id, reason: ' ' }), /reason obrigatório/);
  assert.throws(() => dropMessage(dir, { id: 99, reason: 'x' }), /não encontrada/);
  assert.throws(() => dropMessage(dir, { id: lost.id, reason: 'senha: trocar123' }), /credencial/);
  assert.deepEqual(dropMessage(dir, { id: lost.id, reason: 'não está no canal' }), { id: lost.id, pending: 0 });
  const [record] = readSlack(dir).dropped;
  assert.equal(record.reason, 'não está no canal');
  assert.ok(!JSON.stringify(readSlack(dir)).includes('texto que não saiu'));
  configure(dir, { ...CHANNEL, channelId: 'C0D0OUTRO1' });
  assert.equal(readSlack(dir).dropped.length, 1, 'trocar o canal conserva o registro do descarte');
  const again = compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo' });
  assert.notEqual(again.id, lost.id, 'o id descartado não volta');
});

test('Slack fora do ar no meio da run desliga com motivo e volta para a mesma thread', (t) => {
  const { dir, root } = opened(t);
  const m = compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'não enviada' });
  assert.throws(() => configure(dir, { off: true }), /--reason/);
  configure(dir, { off: true, reason: 'Slack fora do ar' });
  assert.deepEqual(resumeState(root).slack, {
    enabled: false, reason: 'Slack fora do ar', channel_id: CHANNEL.channelId, channel_name: 'agentes', thread_ts: TS, pending: 1,
  });
  assert.throws(() => compose(dir, { from: 'Oráculo', type: 'ANDAMENTO', text: 'x' }), /desligado/);
  assert.throws(() => configure(dir, { ...CHANNEL, channelId: 'C0D0OUTRO1' }), /canal não muda/);
  configure(dir, CHANNEL);
  const state = readSlack(dir);
  assert.equal(state.reason, undefined);
  assert.deepEqual([state.enabled, state.thread_ts, state.messages[0].id], [true, TS, m.id]);
});

test('PEDIDO, ASSUMO e ENTREGA aceitam trabalho que não é task do plano', (t) => {
  const { dir } = opened(t);
  for (const type of ['PEDIDO', 'ASSUMO', 'ENTREGA']) {
    const m = compose(dir, { from: 'Oráculo', type, text: 'Explorar o cancelamento, só leitura' });
    assert.ok(m.message.includes(`] ${type}**`), m.message);
  }
});

test('ABERTURA diz a branch de integração', (t) => {
  const { root, git } = gitRepo(t);
  git('checkout', 'main');
  const { dir } = initRun(root, { kind: 'feature' });
  configure(dir, CHANNEL);
  registerAgent(dir, ORACLE);
  const open = (into) => compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo', into });
  assert.throws(() => open('main'), /branch principal/);
  const first = open('feature/cancelar');
  assert.ok(first.message.includes('integração:** `feature/cancelar`'), first.message);
  dropMessage(dir, { id: first.id, reason: 'teste' });
  const undecided = open();
  assert.ok(undecided.message.includes('integração:** a definir'), undecided.message);
  dropMessage(dir, { id: undecided.id, reason: 'teste' });
  writeJson(path.join(dir, 'worktrees.json'), { into: 'feature/gravada', slices: [] });
  assert.ok(open().message.includes('`feature/gravada`'));
});

test('outra worktree acha o canal anterior e a run dona da thread', (t) => {
  const { root, git } = gitRepo(t);
  const { dir } = initRun(root, { kind: 'feature' });
  configure(dir, CHANNEL);
  registerAgent(dir, ORACLE);
  markPosted(dir, { id: compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo' }).id, ts: link(TS) });
  git('add', '.');
  git('commit', '-m', 'pack');
  const other = path.join(root, '.worktrees', 'participante');
  git('worktree', 'add', '-b', 'feature/y', other, 'main');
  const copy = path.join(root, '.worktrees', 'com-copia');
  git('worktree', 'add', '-b', 'feature/z', copy, 'feature/x');

  assert.deepEqual(lastChannel(other), { channel_id: CHANNEL.channelId, channel_name: 'agentes' });
  for (const from of [other, copy, root])
    for (const url of [link(TS), link(REPLY, TS), link(REPLY, TS).replace('&', '&amp;')])
      assert.equal(findRun(from, url).dir, dir, 'sempre o pack do Oráculo, nunca a cópia');
  assert.throws(() => findRun(other, link(REPLY)), /peça ao Oráculo/);
  const cli = spawnSync('node', [CLI, 'find', '--root', other, '--link', link(TS)], { encoding: 'utf8' });
  assert.equal(JSON.parse(cli.stdout).thread_ts, TS, cli.stderr);
});

test('ler a thread depois do fechamento não suja o pack commitado', (t) => {
  const { dir } = opened(t);
  seal(dir);
  const before = fs.readFileSync(path.join(dir, 'slack.json'), 'utf8');
  assert.deepEqual(markSeen(dir, { from: 'Oráculo', ts: REPLY }), { from: 'Oráculo', seen_ts: REPLY, saved: false });
  assert.equal(fs.readFileSync(path.join(dir, 'slack.json'), 'utf8'), before);
});

test('conversa de uma run aberta não impede o add de outra; o resto do pack impede', (t) => {
  const { root, git } = gitRepo(t);
  const previous = initRun(root, { kind: 'feature' }).dir;
  configure(previous, CHANNEL);
  registerAgent(previous, ORACLE);
  git('add', '.');
  git('commit', '-m', 'pack pausado');
  markSeen(previous, { from: 'Oráculo', ts: REPLY });
  assert.match(git('status', '--porcelain'), /slack\.json/);
  const { dir } = initRun(root, { kind: 'feature' });
  const add = () => spawnSync(process.execPath, [WORKTREES, 'add', '--root', root, '--count', '1', '--out', dir], { encoding: 'utf8' });
  fs.writeFileSync(path.join(previous, 'nota.md'), 'trabalho a preservar\n');
  const refused = add();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /nota\.md/);
  assert.doesNotMatch(refused.stderr, /slack\.json/);
  fs.rmSync(path.join(previous, 'nota.md'));
  const ok = add();
  assert.equal(ok.status, 0, ok.stderr);
});

test('slack.json de versão antiga, sem as listas, não derruba a retomada', (t) => {
  const { root, dir } = pack(t);
  writeJson(path.join(dir, 'slack.json'), { enabled: true, channel_id: CHANNEL.channelId, channel_name: 'agentes' });
  assert.deepEqual(resumeState(root).slack, {
    enabled: true, channel_id: CHANNEL.channelId, channel_name: 'agentes', thread_ts: null, pending: 0,
  });
  registerAgent(dir, ORACLE);
  assert.equal(compose(dir, { from: 'Oráculo', type: 'ABERTURA', text: 'objetivo' }).id, 1);
});
