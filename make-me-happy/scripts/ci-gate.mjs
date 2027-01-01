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
  const name = host.toLowerCase() === 'ssh.github.com' ? 'github.com' : host.toLowerCase();
  const slug = rest.replace(/\/+$/, '').replace(/\.git$/, '');
  if (!/^[^/]+\/[^/]+$/.test(slug)) return null;
  const http = scheme === 'http' || scheme === 'https';
  const forge = name === 'github.com' ? 'github' : /^(gitlab\.com|bitbucket\.org|codeberg\.page|dev\.azure\.com)$/.test(name) ? 'unsupported' : 'forgejo';
  return { host: name, slug, forge, origin: `${http ? scheme : 'https'}://${name}${http ? port : ''}` };
}

/** `git@trabalho:o/r`: apelido do ~/.ssh/config, trocado pelo servidor de verdade. */
function withoutAlias(url) {
  const alias = text(url).match(/^(?:ssh:\/\/)?(?:[^/@:]+@)?([\w-]+)(?=[:/])/)?.[1];
  if (!alias || /^(https?|ssh|file)$/.test(alias) || alias === 'localhost') return url;
  const host = spawnSync('ssh', ['-G', alias], { encoding: 'utf8', timeout: 5000 }).stdout?.match(/^hostname (\S+)$/m)?.[1];
  return host ? url.replace(alias, host) : url;
}
/** Remoto pelo nome. `insteadOf` pode trocar o endereço por um que não é do servidor; aí vale o configurado. */
export const remoteOf = (root, name) =>
  parseRemote(withoutAlias(git(root, ['remote', 'get-url', name]))) || parseRemote(withoutAlias(git(root, ['config', '--get', `remote.${name}.url`])));
export const remotesOf = (root) => (git(root, ['remote']) || '').split('\n').filter(Boolean);

/** O close troca o caminho do projeto por um marcador; o pack fica dentro dele. */
export const rootOf = (dir, meta) => (meta.repo_root && fs.existsSync(meta.repo_root) ? meta.repo_root : git(dir, ['rev-parse', '--show-toplevel']));

const OTHER_CI = ['.woodpecker.yml', '.woodpecker.yaml', '.woodpecker', '.drone.yml', '.gitlab-ci.yml', '.circleci', '.travis.yml', 'Jenkinsfile', 'azure-pipelines.yml', '.buildkite', 'bitbucket-pipelines.yml'];
/** CI configurado na raiz do Git, mesmo com a run em uma subpasta: workflows do servidor e outros sistemas. */
export function ciConfig(root, forge) {
  const top = git(root, ['rev-parse', '--show-toplevel']) || root;
  const other = OTHER_CI.filter((f) => fs.existsSync(path.join(top, f)));
  for (const d of forge === 'github' ? ['.github'] : ['.forgejo', '.gitea', '.github']) {
    const dir = path.join(top, d, 'workflows');
    const found = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)) : [];
    if (!found.length) continue; // o Forgejo usa só o primeiro diretório que existir
    // Os que um push ou um PR dispara; agendado e manual não rodam no commit.
    const expected = found.filter((f) => /\b(push|pull_request(_target)?)\b/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    return { workflows: found, expected, other };
  }
  return { workflows: [], expected: [], other };
}
const hasCi = (c) => c.workflows.length + c.other.length > 0;

/** Entre os dois commits só mudou o pack? Commit vazio e amend são outro envio: não contam. */
export const onlyPack = (root, from, to) => {
  const out = from && to && git(root, ['diff', '--name-only', '-z', from, to]);
  return !!out && out.split('\0').filter(Boolean).every((f) => /(^|\/)docs\/impl\/make-me-happy\//.test(f));
};

/** Situação do gate. `current` é a evidência do código atual. required:false sempre traz o motivo. */
export function ciStatus(dir, current) {
  const meta = readJson(path.join(dir, 'run-meta.json'), {});
  const choice = meta.ci || null;
  const doc = readJson(path.join(dir, CI_FILE), null);
  const short = String(doc?.sha).slice(0, 8);
  const status = { ok: false, required: true, status: doc?.status || null, sha: doc?.sha || null, url: doc?.url || null, waiver: doc?.waiver || null, reasons: [] };
  const free = (reason) => ({ ...status, ok: true, required: false, reason });
  if (!doc) {
    if (choice?.push === false) return free(`sem push nesta run, por decisão do usuário: ${choice.reason}`);
    // Com push combinado, quem diz se há CI é o vigia, que pergunta ao servidor.
    if (choice?.push) status.reasons.push('CI remoto não conferido: faça push e chame o vigia (ci-watch.mjs watch)');
    else {
      const root = rootOf(dir, meta);
      const remotes = root ? remotesOf(root) : [];
      if (!remotes.length) return free('projeto sem remoto Git');
      if (!remotes.some((name) => hasCi(ciConfig(root, remoteOf(root, name)?.forge)))) return free('projeto sem CI configurado');
      status.reasons.push('push e CI ainda não combinados: pergunte ao usuário e execute ci-watch.mjs choose');
    }
    return status;
  }
  const waived = text(doc.waiver?.reason);
  const head = git(rootOf(dir, meta) || dir, ['rev-parse', 'HEAD']);
  // Outro commit é outro push, mesmo com os mesmos arquivos. Sem push combinado, só o código importa.
  const sent = doc.sha === head || (choice?.push === false && waived) || onlyPack(rootOf(dir, meta), doc.sha, head);
  if (!validEvidence(doc, current) || !sent)
    status.reasons.push(choice?.push === false
      ? `CI estava ${doc.status} em ${short} e o código mudou: sem novo push, só o usuário pode dispensar (ci-watch.mjs waive)`
      : `CI conferido sobre outro commit (${short}): faça push do atual e chame o vigia de novo`);
  else if (!['success', 'not-required'].includes(doc.status) && !waived)
    status.reasons.push({
      failure: `CI vermelho em ${short}: ${(doc.failed || []).map((f) => f.name).join(', ')}`,
      pending: 'CI ainda em execução: o vigia não terminou',
      missing: `nenhuma execução de CI apareceu para ${short}`,
    }[doc.status] || `CI em situação desconhecida: ${doc.status}`);
  if (doc.status === 'not-required') { status.required = false; status.reason = doc.note; }
  status.ok = status.reasons.length === 0;
  return status;
}

/** Pack selado: o que foi conferido no fechamento, sem reavaliar. null = run anterior a esta etapa. */
export function ciHistory(dir) {
  const doc = readJson(path.join(dir, CI_FILE), null);
  if (!doc) {
    // Sem ci.json: a decisão do usuário está em run-meta e o motivo da dispensa, na pontuação do fechamento.
    const choice = readJson(path.join(dir, 'run-meta.json'), {})?.ci;
    const reason = choice?.push === false ? `sem push nesta run, por decisão do usuário: ${choice.reason}` : readJson(path.join(dir, 'score.json'), {})?.ci?.reason;
    return reason ? { ok: true, historical: true, required: false, status: null, sha: null, url: null, waiver: null, reason, reasons: [] } : null;
  }
  return { ok: true, historical: true, required: doc.status !== 'not-required', status: doc.status, sha: doc.sha, url: doc.url || null, waiver: doc.waiver || null, reason: doc.note, reasons: [] };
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
/** Situação da entrega para o resume. `stale`: a branch recebeu outro commit depois da conferência. */
export function deliveryState(root, meta) {
  if (!meta.ci?.push) return null;
  const doc = readDelivery(root, meta.run_id);
  if (!doc) return { status: 'not-checked' };
  const tips = [`refs/heads/${doc.branch}`, `refs/remotes/${doc.remote || meta.ci.remote}/${doc.branch}`]
    .map((ref) => git(root, ['rev-parse', '--verify', '-q', ref])).filter(Boolean);
  const moved = tips.find((sha) => sha !== doc.sha);
  if (moved) return { status: 'stale', sha: doc.sha, now: moved, url: doc.url };
  return { status: doc.waiver && doc.status !== 'success' ? 'waived' : doc.status, sha: doc.sha, url: doc.url };
}
export function writeDelivery(root, runId, doc) {
  const file = deliveryFile(root, runId);
  if (!file) throw new Error('--final exige Git e run_id');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
}
