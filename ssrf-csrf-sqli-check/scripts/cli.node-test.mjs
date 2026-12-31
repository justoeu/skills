#!/usr/bin/env node
// Os scripts são chamados por symlink nos hosts. Rode: node cli.node-test.mjs
//
// Um verificador que sai 0 sem rodar é pior que nenhum: aprova qualquer pack.

import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

test('por symlink, em caminho com espaço e acento, os scripts rodam de verdade', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'websec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'com espaço'));
  const link = join(dir, 'com espaço', 'ação');
  symlinkSync(dirname(fileURLToPath(import.meta.url)), link);
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{"findings":"lixo"}');
  const run = (script) => spawnSync(process.execPath, [join(link, script), bad], { encoding: 'utf8' });
  assert.equal(run('verify-findings.mjs').status, 1);
  writeFileSync(bad, '{"findings":[]}');
  run('build-report.mjs');
  assert.ok(existsSync(join(dir, 'report.html')));
});

test('importar os módulos fora de um arquivo não falha', () => {
  const url = new URL('./build-report.mjs', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-'], { input: `await import(${JSON.stringify(url)});`, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
