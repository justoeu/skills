import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../../', import.meta.url);
const read = (file) => fs.readFileSync(new URL(file, ROOT), 'utf8');

test('SKILL e README declaram a mesma versão', () => {
  const [, version] = read('SKILL.md').match(/^ {2}version: (\S+)$/m);
  assert.ok(read('README.md').includes(`**Version ${version}**`));
});

test('todo papel sabe como falar na thread', () => {
  for (const file of fs.readdirSync(new URL('agents/', ROOT)))
    assert.match(read(`agents/${file}`), /references\/slack-thread\.md/, file);
});

test('os comandos citados no protocolo do Slack existem no script', () => {
  const cli = fileURLToPath(new URL('scripts/slack-thread.mjs', ROOT));
  const usage = spawnSync(process.execPath, [cli, 'x'], { encoding: 'utf8' }).stderr;
  const commands = usage.match(/slack-thread\.mjs (\S+)/)[1].split('|');
  const doc = read('references/slack-thread.md');
  const cited = new Set([...doc.matchAll(/^node "\$T" (\w+)/gm)].map((m) => m[1]));
  assert.ok(cited.size >= 6, [...cited].join());
  assert.deepEqual([...cited].filter((c) => !commands.includes(c)), []);
  for (const command of commands) assert.ok(new RegExp(`\\b${command}\\b`).test(doc + read('SKILL.md')), command);
});

test('links relativos dos documentos apontam para arquivos e seções que existem', () => {
  const slug = (title) => title.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const docs = ['SKILL.md', ...['agents', 'references', 'catalogs'].flatMap((d) => fs.readdirSync(new URL(`${d}/`, ROOT)).map((f) => `${d}/${f}`))];
  for (const doc of docs)
    for (const [, target] of read(doc).matchAll(/\]\((?!https?:)([^)\s]+)\)/g)) {
      const [file, anchor] = target.split('#');
      const url = file ? new URL(file, new URL(doc, ROOT)) : new URL(doc, ROOT);
      assert.ok(fs.existsSync(url), `${doc}: ${target}`);
      if (anchor) {
        const titles = [...fs.readFileSync(url, 'utf8').matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1]));
        assert.ok(titles.includes(decodeURIComponent(anchor)), `${doc}: ${target}`);
      }
    }
});
