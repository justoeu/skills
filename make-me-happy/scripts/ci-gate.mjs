/**
 * Gate do CI remoto: a run só fecha com o CI verde sobre o código atual, ou com a decisão do usuário registrada.
 * Só lê o pack e o Git; quem consulta o servidor é ci-watch.mjs. Ver references/ci-watch.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson, validEvidence } from './state-io.mjs';

export const CI_FILE = 'ci.json';
const text = (v) => (typeof v === 'string' ? v.trim() : '');

export function git(root, args, options = {}) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, ...options });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Endereço do remoto: servidor, dono/projeto e tipo. SSH e HTTPS dão o mesmo resultado; null = não reconhecido. */
export function parseRemote(url) {
  const raw = text(url);
  const m = raw.match(/^(https?|ssh):\/\/(?:[^/@]*@)?([^/:]+)(:\d+)?\/(.+)$/) || raw.match(/^()(?:[^/@:]+@)?([^/:]+)()?:(?!\/)(.+)$/);
  if (!m) return null;
  const [, scheme, host, port = '', rest] = m;
  const slug = rest.replace(/\/+$/, '').replace(/\.git$/, '');
  if (!/^[^/]+\/[^/]+$/.test(slug)) return null;
  const http = scheme === 'http' || scheme === 'https';
  return { host: host.toLowerCase(), slug, forge: host.toLowerCase() === 'github.com' ? 'github' : 'forgejo', origin: `${http ? scheme : 'https'}://${host.toLowerCase()}${http ? port : ''}` };
}

/** Remoto pelo nome. `insteadOf` pode trocar o endereço por um que não é do servidor; aí vale o configurado. */
export const remoteOf = (root, name = 'origin') =>
  parseRemote(git(root, ['remote', 'get-url', name])) || parseRemote(git(root, ['config', '--get', `remote.${name}.url`]));

/** Arquivos de workflow que o servidor deste remoto executa. */
export function workflowFiles(root, forge) {
  const dirs = forge === 'github' ? ['.github'] : ['.forgejo', '.gitea', '.github'];
  for (const d of dirs) {
    const dir = path.join(root, d, 'workflows');
    const found = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => `${d}/workflows/${f}`) : [];
    if (found.length) return found; // o Forgejo usa só o primeiro diretório que existir
  }
  return [];
}

/** Situação do gate. `current` é a evidência do código atual. required:false sempre traz o motivo. */
export function ciStatus(dir, current) {
  const meta = readJson(path.join(dir, 'run-meta.json'), {});
  const choice = meta.ci || null;
  const doc = readJson(path.join(dir, CI_FILE), null);
  const status = { ok: false, required: true, status: doc?.status || null, sha: doc?.sha || null, url: doc?.url || null, reasons: [] };
  const free = (reason) => ({ ...status, ok: true, required: false, reason });
  // CI já vermelho não some porque a escolha mudou: aí é `waive`, com motivo.
  if (choice?.push === false && !doc) return free(`sem push nesta run, por decisão do usuário: ${choice.reason}`);
  if (!doc) {
    const root = meta.repo_root;
    const name = choice?.remote || 'origin';
    if (!root || !fs.existsSync(root) || !git(root, ['config', '--get', `remote.${name}.url`])) return free('projeto sem remoto Git');
    const remote = remoteOf(root, name);
    if (remote && !workflowFiles(root, remote.forge).length) return free('projeto sem workflow de CI');
    status.reasons.push(choice
      ? 'CI remoto não conferido: faça push e chame o vigia (ci-watch.mjs watch)'
      : 'push e CI ainda não combinados: pergunte ao usuário e execute ci-watch.mjs choose');
    return status;
  }
  if (!validEvidence(doc, current)) status.reasons.push('CI conferido sobre outro código: faça push do atual e chame o vigia de novo');
  else if (doc.status !== 'success' && !text(doc.waiver?.reason))
    status.reasons.push({
      failure: `CI vermelho em ${String(doc.sha).slice(0, 8)}: ${(doc.failed || []).map((f) => f.name).join(', ')}`,
      pending: 'CI ainda em execução: o vigia não terminou',
      missing: `nenhuma execução de CI apareceu para ${String(doc.sha).slice(0, 8)}`,
    }[doc.status] || `CI em situação desconhecida: ${doc.status}`);
  status.waiver = doc.waiver || null;
  status.ok = status.reasons.length === 0;
  return status;
}

const deliveryFile = (root, runId) => {
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return common && /^[\w-]+$/.test(runId || '') ? path.join(common, 'mmh-ci', `${runId}.json`) : null;
};

/** CI do último push, depois do pack selado. Fica no diretório do Git: gravar no pack exigiria outro commit. */
export function readDelivery(root, runId) {
  const file = deliveryFile(root, runId);
  return file ? readJson(file, null) : null;
}
export function writeDelivery(root, runId, doc) {
  const file = deliveryFile(root, runId);
  if (!file) throw new Error('--final exige Git e run_id');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
}
