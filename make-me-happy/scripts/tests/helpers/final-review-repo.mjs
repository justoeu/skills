import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { initRun } from '../../run-meta.mjs';
import { captureEvidence, writeJson } from '../../state-io.mjs';
import { chooseReviewer, finalReviewStatus, prepareReview, recordReview } from '../../final-review.mjs';

export const CLAUDE = { agent: 'Bigorna-1', llm: 'Claude Opus' };
export const JUIZ = { agent: 'Juiz', llm: 'GPT (Codex)' };
export const FILES = ['src/a.mjs', 'src/novo.mjs'];
export const reply = (extra = {}) => ({ verdict: 'APPROVE', summary: 'ok', findings: [], files_reviewed: FILES, ...extra });
export const HIGH = { id: 'R-1', severity: 'high', title: 'quebra' };

export function repo(t, { authors = [CLAUDE], change, sub = '', choice = { host: 'Claude', llm: 'GPT (Codex)' }, noBase, noGit } = {}) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-final-')));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const root = path.join(top, sub);
  const git = (...args) => {
    if (noGit) return '';
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: top, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const write = (file, body) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), body);
  };
  const commit = (message) => {
    git('add', '-A', '--', '.', ':(exclude,glob)**/make-me-happy/**');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'local/\n');
  write('spec.md', 'contrato');
  write('src/a.mjs', 'export const a = 1;\n');
  if (!noBase) commit('base');
  git('checkout', '-q', '-b', 'feature/x');
  const { dir } = initRun(root, { spec: 'spec.md' });
  if (noBase) commit('primeiro commit');
  write('src/a.mjs', 'export const a = 2;\n');
  write('src/novo.mjs', 'export const n = 1;\n');
  change?.({ write, git, root });
  const sha = commit('feature');
  writeJson(path.join(dir, 'TASKS.json'), { tasks: [{ id: 'T-1', title: 'x', status: 'DONE', version: 0, files: FILES, commits: [{ sha }], ...(authors && { authors }) }] });
  if (choice) chooseReviewer(dir, choice);
  const prepare = (options) => {
    const p = prepareReview(dir, options);
    t.after(() => fs.rmSync(p.dir, { recursive: true, force: true }));
    return p;
  };
  const check = () => finalReviewStatus(dir, captureEvidence(dir));
  const review = (r, who = JUIZ, fallbackReason) => {
    prepare();
    recordReview(dir, r, { ...who, fallbackReason });
    return check();
  };
  return { root, dir, write, git, commit, prepare, check, review };
}
