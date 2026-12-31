import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from '../state-io.mjs';
import { recordReview, detectClis, isSecretFile } from '../final-review.mjs';
import { JUIZ, FILES, reply, repo } from './helpers/final-review-repo.mjs';

test('--base cobre o PR a partir do ancestral comum', (t) => {
  const { dir, git, write, commit, prepare, check } = repo(t);
  git('checkout', '-q', 'main');
  write('src/outro.mjs', 'export const o = 1;\n');
  commit('main avançou');
  git('checkout', '-q', 'feature/x');
  assert.deepEqual(prepare({ base: 'main' }).files, FILES, 'arquivo novo da main não aparece como removido');
  git('-c', 'user.name=t', 'merge', '-q', '--no-edit', 'main');
  assert.deepEqual(prepare({ base: 'main' }).files, FILES, 'main integrada não entra na revisão');
  recordReview(dir, reply(), JUIZ);
  assert.equal(check().ok, true);
  assert.throws(() => prepare({ base: 'HEAD' }), /já contém o commit/);
  const tasks = path.join(dir, 'TASKS.json');
  writeJson(tasks, { tasks: readJson(tasks).tasks.map(({ commits, ...task }) => task) });
  assert.throws(() => prepare({ base: 'HEAD~1' }), /já contém commits/, 'mesmo sem commits nas tasks');
  assert.throws(() => prepare({ base: 'nao-existe' }), /base inválida/);
});

test('--base inclui commits do PR anteriores à run', (t) => {
  const { dir, git, prepare } = repo(t);
  const meta = path.join(dir, 'run-meta.json');
  writeJson(meta, { ...readJson(meta), base: git('rev-parse', 'HEAD') });
  assert.throws(() => prepare(), /nenhum arquivo do produto mudou/);
  assert.deepEqual(prepare({ base: 'main' }).files, FILES);
});

test('run sem commit inicial ou sem Git também exige leitura', (t) => {
  const greenfield = repo(t, { noBase: true });
  assert.deepEqual(greenfield.prepare().files, ['.gitignore', 'spec.md', ...FILES].filter(Boolean).sort());
  const plain = repo(t, { noGit: true });
  const p = plain.prepare();
  assert.deepEqual([p.files, fs.existsSync(path.join(p.dir, 'diff.patch')), fs.existsSync(path.join(p.dir, 'repo/src/a.mjs'))], [FILES, false, true]);
  assert.throws(() => recordReview(plain.dir, reply({ files_reviewed: [] }), JUIZ), /incompleta/);
  // As tasks podem errar ou omitir nomes: vale o retrato do início da run.
  const file = path.join(plain.dir, 'TASKS.json');
  const doc = readJson(file);
  writeJson(file, { tasks: [{ ...doc.tasks[0], files: ['src/', 'src/noov.mjs'] }] });
  plain.write('src/sub/x.mjs', 'export const x = 1;\n');
  fs.rmSync(path.join(plain.root, 'spec.md'));
  plain.write('spec.md', 'contrato novo');
  fs.rmSync(path.join(plain.root, '.gitignore'));
  const q = plain.prepare();
  assert.deepEqual([q.files, q.removed, q.skippable], [['.gitignore', 'spec.md', ...FILES, 'src/sub/x.mjs'], ['.gitignore'], ['.gitignore']]);
  // Run aberta antes do retrato: a lista das tasks, se todas existirem; senão, tudo, com aviso.
  fs.rmSync(path.join(plain.dir, 'baseline.json'));
  assert.match(plain.prepare().warning, /T-1/);
  assert.ok(plain.prepare().files.includes('spec.md'));
  writeJson(file, { tasks: [{ ...doc.tasks[0], files: ['./src/a.mjs'] }] });
  assert.deepEqual(plain.prepare().files, ['src/a.mjs']);
});

test('código chamado de vendor ou de binário não é dispensável; binário de verdade é', (t) => {
  const { prepare } = repo(t, { change: ({ write }) => {
    write('src/vendor/vendor.service.ts', 'export {};\n');
    write('third/vendor/modules.txt', '# x\n');
    write('third/vendor/lib.go', 'package x\n');
    write('.gitattributes', 'src/novo.mjs -diff\n');
    write('logo.bin', Buffer.from([1, 0, 2]));
  } });
  const p = prepare();
  assert.deepEqual(p.skippable, ['logo.bin', 'third/vendor/lib.go', 'third/vendor/modules.txt']);
  assert.match(fs.readFileSync(path.join(p.dir, 'diff.patch'), 'utf8'), /\+export const n = 1/);
});

test('nomes de arquivo de segredo ficam retidos; exemplos e código, não', () => {
  for (const f of ['.env', 'app/.env.production', 'prod.env', '.envrc', '.npmrc', 'home/id_ed25519', 'tls/server.key', 'aws-credentials.json',
    '.aws/credentials', '.git-credentials', '.htpasswd', '.docker/config.json', 'infra/prod.tfvars', 'terraform.tfstate', 'service-account-prod.json', 'k8s/secrets.yaml', 'secrets/db.yml'])
    assert.equal(isSecretFile(f), true, f);
  for (const f of ['.env.example', 'src/secrets.service.ts', 'src/token.ts', 'docs/credentials.md', 'src/env.mjs', 'src/secrets/index.ts', 'config.json'])
    assert.equal(isSecretFile(f), false, f);
});

test('cópia para o revisor não leva segredo, ignorado, link, .git nem pack, inclusive em subpasta e removido', (t) => {
  for (const sub of ['', 'packages/x']) {
    const { dir, root, git, write, commit, prepare } = repo(t, { sub, change: ({ write: put, root: at }) => {
      put('certs/app.pem', 'conteudo-ficticio\n');
      put('com espaço/ação.mjs', 'export {};\n');
      fs.symlinkSync(os.tmpdir(), path.join(at, 'atalho'));
    } });
    write('local/nota.txt', 'só local');
    const p = prepare();
    assert.deepEqual(p.omitted, ['certs/app.pem']);
    assert.deepEqual(p.files, ['atalho', 'certs/app.pem', 'com espaço/ação.mjs', ...FILES]);
    const all = fs.readdirSync(p.dir, { recursive: true }).map(String);
    assert.ok(!all.some((f) => /(^|\/)(\.git|app\.pem|local|make-me-happy|atalho)(\/|$)/.test(f)), all.join());
    const patch = fs.readFileSync(path.join(p.dir, 'diff.patch'), 'utf8');
    assert.match(patch, /\+export const a = 2/);
    assert.doesNotMatch(patch, /conteudo-ficticio/);
    assert.equal(fs.readFileSync(path.join(p.dir, 'spec.md'), 'utf8'), 'contrato');
    const meta = path.join(dir, 'run-meta.json');
    writeJson(meta, { ...readJson(meta), base: git('rev-parse', 'HEAD') });
    fs.rmSync(path.join(root, 'certs/app.pem'));
    commit('remove certificado');
    const removed = prepare();
    assert.deepEqual([removed.files, removed.omitted], [['certs/app.pem'], ['certs/app.pem']]);
    assert.doesNotMatch(fs.readFileSync(path.join(removed.dir, 'diff.patch'), 'utf8'), /conteudo-ficticio/);
    write('src/a.mjs', 'não commitado');
    assert.throws(() => prepare(), /commite antes.*src\/a\.mjs/);
  }
});

test('detect só olha o PATH', (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-bin-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'grok'), '', { mode: 0o644 });
  assert.deepEqual(detectClis({ PATH: bin }), ['codex']);
});

test('remover vendor/ não obriga a ler cada arquivo apagado; código apagado, sim', (t) => {
  const { root, dir, git, write, commit, prepare } = repo(t, { change: ({ write }) => {
    write('third/vendor/modules.txt', '# x\n');
    for (let i = 0; i < 30; i++) write(`third/vendor/p/f${i}.go`, 'package p // vendorizado\n');
    write('src/velho.mjs', 'export const antigo = 1;\n');
    write('velho.bin', Buffer.from([1, 0, 2]));
    write('grande.bin', Buffer.alloc(9 * 1024 * 1024));
  } });
  const meta = path.join(dir, 'run-meta.json');
  writeJson(meta, { ...readJson(meta), base: git('rev-parse', 'HEAD') });
  for (const f of ['third', 'src/velho.mjs', 'velho.bin', 'grande.bin']) fs.rmSync(path.join(root, f), { recursive: true });
  write('src/novo2.mjs', 'export const z = 1;\n');
  commit('remove vendor');
  const p = prepare();
  assert.deepEqual(p.files.filter((f) => !p.skippable.includes(f)), ['src/novo2.mjs', 'src/velho.mjs']);
  const patch = fs.readFileSync(path.join(p.dir, 'diff.patch'), 'utf8');
  assert.match(patch, /-export const antigo/);
  assert.doesNotMatch(patch, /vendorizado/);
  assert.ok(p.removed.includes('third/vendor/modules.txt') && !p.removed.includes('src/velho.mjs'), 'o revisor sabe o que saiu do patch');
});

test('apagar só o manifesto não torna dispensável o código que ficou em vendor/', (t) => {
  const { root, dir, git, write, commit, prepare } = repo(t, { change: ({ write }) => {
    write('vendor/modules.txt', '# x\n');
    write('vendor/lib/x.go', 'package lib\n');
  } });
  const meta = path.join(dir, 'run-meta.json');
  writeJson(meta, { ...readJson(meta), base: git('rev-parse', 'HEAD') });
  fs.rmSync(path.join(root, 'vendor/modules.txt'));
  write('vendor/lib/x.go', 'package lib // agora é nosso\n');
  commit('assume vendor');
  assert.deepEqual(prepare().skippable.includes('vendor/lib/x.go'), false);
});
