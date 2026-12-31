#!/usr/bin/env node
/**
 * Vigia do CI: consulta o servidor (GitHub, Forgejo ou Gitea) até o CI do commit enviado terminar.
 *
 *   node ci-watch.mjs choose --dir OUT --push yes [--remote origin] [--token-file ARQUIVO | --git-credential]
 *   node ci-watch.mjs choose --dir OUT --push no --reason "..."
 *   node ci-watch.mjs watch  --dir OUT [--for 540] [--interval 20] [--grace 300]
 *   node ci-watch.mjs watch  --dir OUT --final      # depois do close: o último push, sem tocar no pack
 *   node ci-watch.mjs waive  --dir OUT --reason "..."   # só com decisão do usuário
 *   node ci-watch.mjs check  --dir OUT
 *
 * watch sai com 0 verde · 1 vermelho · 3 ainda rodando (chame de novo) · 4 nenhuma execução apareceu · 2 erro.
 * Acesso: GitHub pelo `gh`; Forgejo e Gitea por FORGEJO_TOKEN ou GITEA_TOKEN, por --token-file ou, com
 * --git-credential, pela credencial que o próprio Git usa neste servidor. O token nunca é impresso nem gravado.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson, writeJson, withPackLock, captureEvidence, attachEvidence, validEvidence, isExcluded, isDirectCliInvocation } from './state-io.mjs';
import { CI_FILE, ciStatus, git, readDelivery, remoteOf, writeDelivery } from './ci-gate.mjs';
import { refreshAfterMutation } from './build-report.mjs';

const EXIT = { success: 0, failure: 1, pending: 3, missing: 4 };
const MAX_LOG = 400;
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const asList = (v) => (Array.isArray(v) ? v : []);
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** Falha que esperar não resolve: sem acesso, projeto errado. */
class AccessError extends Error {}

// ---------- decisão ----------

export function chooseCi(dir, { push, remote = 'origin', reason = '', tokenFile, gitCredential = false }) {
  if (!['yes', 'no'].includes(push)) throw new Error('--push yes|no é obrigatório: pergunte ao usuário');
  if (push === 'no' && !text(reason)) throw new Error('--push no exige --reason');
  const ci = withPackLock(dir, () => {
    const file = path.join(dir, 'run-meta.json');
    const meta = readJson(file);
    if (!meta?.run_id) throw new Error('run-meta.json ausente ou sem run_id');
    meta.ci = push === 'no'
      ? { push: false, reason: text(reason) }
      : { push: true, remote, ...(tokenFile && { token_file: path.resolve(tokenFile) }), ...(gitCredential && { git_credential: true }) };
    writeJson(file, meta);
    return meta.ci;
  });
  refreshAfterMutation(dir);
  return ci;
}

/** O usuário aceitou fechar sem CI verde neste código. Mudou o código, a dispensa cai. */
export function waiveCi(dir, reason) {
  if (!text(reason)) throw new Error('--reason é obrigatório: a decisão do usuário e o motivo');
  const result = withPackLock(dir, () => {
    const doc = readJson(path.join(dir, CI_FILE));
    if (!doc || doc.status === 'success') throw new Error('só se dispensa CI que não ficou verde; execute watch antes');
    const now = captureEvidence(dir);
    if (!validEvidence(doc, now)) throw new Error('ci.json é de outro código; execute watch de novo');
    const next = attachEvidence(dir, { ...doc, waiver: { reason: text(reason), at: new Date().toISOString() } }, now);
    writeJson(path.join(dir, CI_FILE), next);
    return next;
  });
  refreshAfterMutation(dir);
  return result;
}

// ---------- servidores ----------

function secret(remote, choice, root) {
  const fromEnv = text(process.env.FORGEJO_TOKEN) || text(process.env.GITEA_TOKEN);
  if (fromEnv) return `token ${fromEnv}`;
  if (choice.token_file) {
    // O close troca a pasta do usuário por ~ e a do projeto por caminho relativo.
    const token = fs.readFileSync(path.resolve(root, choice.token_file.replace(/^~(?=\/)/, os.homedir())), 'utf8').trim();
    if (!token || /\s/.test(token)) throw new AccessError('--token-file deve conter só o token, em uma linha');
    return `token ${token}`;
  }
  if (choice.git_credential) {
    const { protocol, host } = new URL(remote.origin);
    const out = spawnSync('git', ['credential', 'fill'], {
      input: `protocol=${protocol.slice(0, -1)}\nhost=${host}\n\n`, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', SSH_ASKPASS: 'true' },
    });
    const field = (k) => out.stdout?.match(new RegExp(`^${k}=(.+)$`, 'm'))?.[1];
    if (out.status === 0 && field('password')) return `Basic ${Buffer.from(`${field('username')}:${field('password')}`).toString('base64')}`;
    throw new AccessError(`o Git não tem credencial guardada para ${host}`);
  }
  throw new AccessError(`sem acesso ao CI de ${remote.host}: defina FORGEJO_TOKEN ou execute choose com --token-file ou --git-credential`);
}

function forgejoApi(remote, choice, root) {
  const auth = secret(remote, choice, root);
  return async (route, { raw = false } = {}) => {
    const r = await fetch(`${remote.origin}/api/v1/repos/${remote.slug}${route}`, {
      headers: { authorization: auth, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    if (r.status === 404) return null;
    if (r.status === 401 || r.status === 403) throw new AccessError(`${remote.host} recusou o acesso (${r.status}): confira o token e a permissão de leitura do projeto`);
    if (!r.ok) throw new Error(`${remote.host} respondeu ${r.status}`);
    return raw ? r.text() : r.json();
  };
}

function githubApi(remote) {
  return async (route, { raw = false } = {}) => {
    const r = spawnSync('gh', ['api', `repos/${remote.slug}${route}`], { encoding: 'utf8', timeout: 60000, maxBuffer: 256 * 1024 * 1024 });
    if (r.error?.code === 'ENOENT') throw new AccessError('gh não instalado: instale e execute gh auth login');
    if (r.status !== 0) {
      const why = `${r.stderr || ''}`;
      if (/HTTP 404/.test(why)) return null;
      if (/HTTP 40[13]|auth login/.test(why) && !/rate limit/i.test(why)) throw new AccessError(`o GitHub recusou o acesso a ${remote.slug}: confira gh auth status`);
      throw new Error(`gh api falhou: ${why.trim().split('\n').pop()?.slice(0, 200) || r.error?.message}`);
    }
    return raw ? r.stdout : JSON.parse(r.stdout);
  };
}

async function pages(api, route, key, size) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const doc = await api(`${route}${route.includes('?') ? '&' : '?'}limit=${size}&per_page=${size}&page=${page}`);
    if (doc === null) return page === 1 ? null : all;
    const rows = asList(key ? doc[key] : doc);
    all.push(...rows);
    if (rows.length < size) break;
  }
  return all;
}

const STATE = {
  success: 'success', neutral: 'success', warning: 'success', skipped: 'skipped',
  pending: 'pending', waiting: 'pending', running: 'pending', blocked: 'pending', queued: 'pending', in_progress: 'pending', requested: 'pending', unknown: 'pending',
};
/** Resultado que não está na lista (failure, cancelled, timed_out, action_required…) é vermelho. */
const stateOf = (value) => STATE[value || 'pending'] || 'failure';

/** Só a última execução de cada workflow e evento: a anterior foi substituída por um rerun ou por outro envio. */
function latestRuns(runs) {
  const last = new Map();
  for (const r of runs) {
    const key = `${r.workflow}::${r.event}`;
    if (!last.has(key) || last.get(key).id < r.id) last.set(key, r);
  }
  // Cancelada porque outra do mesmo workflow, mais nova, tomou o lugar dela.
  return [...last.values()].filter((r) => !(r.cancelled && runs.some((o) => o.workflow === r.workflow && o.id > r.id)));
}

/** Execuções do servidor e verificações externas (Sonar, por exemplo) do commit. */
export async function fetchChecks(api, forge, sha) {
  const github = forge === 'github';
  const found = await pages(api, `/actions/runs?head_sha=${sha}`, 'workflow_runs', 50);
  const runs = latestRuns(asList(found)
    .filter((r) => (r.head_sha || r.commit_sha) === sha)
    .map((r) => ({
      id: r.id, workflow: String(r.workflow_id), event: r.event || r.trigger_event || '', url: r.html_url,
      name: github ? r.name : `${r.workflow_id}${r.trigger_event || r.event ? ` (${r.trigger_event || r.event})` : ''}`,
      cancelled: (r.conclusion || r.status) === 'cancelled',
      state: r.need_approval ? 'pending' : stateOf(github ? (r.status === 'completed' ? r.conclusion : 'pending') : r.status),
    })));
  const external = [];
  if (github)
    for (const c of asList(await pages(api, `/commits/${sha}/check-runs`, 'check_runs', 100)))
      if (c.app?.slug !== 'github-actions') external.push({ name: c.name, url: c.html_url, state: stateOf(c.status === 'completed' ? c.conclusion : 'pending') });
  for (const s of asList(await pages(api, `/commits/${sha}/status`, 'statuses', 50)))
    // As das próprias execuções já estão em runs; sem a API de execuções, valem as do commit.
    if (github || !found?.length || !/\/actions\/runs\//.test(s.target_url || '')) external.push({ name: s.context, url: s.target_url || null, state: stateOf(s.state || s.status) });
  return [...runs, ...external];
}

export function summarize(checks) {
  if (checks.some((c) => c.state === 'failure')) return 'failure';
  if (checks.some((c) => c.state === 'pending')) return 'pending';
  return checks.some((c) => c.state === 'success') ? 'success' : 'missing';
}

/** Jobs que falharam, com o fim do log em um arquivo temporário: log pode trazer segredo e não entra no pack. */
async function failures(api, checks, sha) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mmh-ci-${sha.slice(0, 8)}-`));
  const out = [];
  for (const c of checks.filter((x) => x.state === 'failure')) {
    let jobs = [];
    try {
      const doc = c.id ? await api(`/actions/runs/${c.id}/jobs`) : null;
      jobs = asList(Array.isArray(doc) ? doc : doc?.jobs || doc?.workflow_jobs)
        .filter((j) => stateOf(j.conclusion || j.status) === 'failure');
    } catch { /* o nome da execução já serve */ }
    if (!jobs.length) out.push({ name: c.name, url: c.url || null, log: null });
    for (const j of jobs) {
      let log = null;
      try {
        const body = await api(`/actions/jobs/${j.id}/logs`, { raw: true });
        if (body) {
          log = path.join(dir, `${String(j.id)}.log`);
          fs.writeFileSync(log, body.split('\n').slice(-MAX_LOG).join('\n'), { mode: 0o600 });
        }
      } catch { /* sem log: fica o link */ }
      out.push({ name: `${c.name} / ${j.name}`, url: j.html_url || c.url || null, log });
    }
  }
  return out;
}

// ---------- espera ----------

/** O commit que o servidor tem na branch precisa ser o HEAD local, sem alteração pendente. */
function pushed(root, remoteName) {
  const branch = git(root, ['symbolic-ref', '--short', 'HEAD']);
  const head = git(root, ['rev-parse', 'HEAD']);
  if (!branch || !head) throw new AccessError('entre na branch da run antes de vigiar o CI');
  const dirty = `${git(root, ['diff', '--name-only', '--relative', '-z', 'HEAD'])}\0${git(root, ['ls-files', '-z', '--others', '--exclude-standard'])}`
    .split('\0').filter((f) => f && !isExcluded(f));
  if (dirty.length) throw new AccessError(`há alteração sem commit: ${dirty.slice(0, 5).join(', ')}`);
  const there = git(root, ['ls-remote', remoteName, `refs/heads/${branch}`], { timeout: 60000 });
  if (there === null) throw new AccessError(`sem acesso a ${remoteName}`);
  if (there.split(/\s/)[0] !== head) throw new AccessError(`${remoteName}/${branch} não está no commit ${head.slice(0, 8)}: faça push antes`);
  return { branch, head };
}

const onlyPack = (root, from, to) => {
  const out = from && git(root, ['diff', '--name-only', '-z', from, to]);
  return out !== null && !!out && out.split('\0').filter(Boolean).every((f) => /(^|\/)docs\/impl\/make-me-happy\//.test(f));
};

export async function watchCi(dir, { seconds = 540, interval = 20, grace = 300, final = false, api, log = () => {} } = {}) {
  const meta = readJson(path.join(dir, 'run-meta.json'), {});
  // O close troca o caminho do projeto por um marcador; o pack fica dentro dele.
  const root = meta.repo_root && fs.existsSync(meta.repo_root) ? meta.repo_root : git(dir, ['rev-parse', '--show-toplevel']);
  const choice = meta.ci;
  if (!choice?.push) throw new AccessError('push e CI não combinados: pergunte ao usuário e execute choose');
  const remote = remoteOf(root, choice.remote);
  if (!remote) throw new AccessError(`remoto ${choice.remote} não reconhecido`);
  const { branch, head } = pushed(root, choice.remote);
  const evidence = final ? null : captureEvidence(dir);
  const ask = api || (remote.forge === 'github' ? githubApi(remote) : forgejoApi(remote, choice, root));
  const load = () => (final ? readDelivery(root, meta.run_id) : readJson(path.join(dir, CI_FILE), null));
  const before = load();
  const same = before?.sha === head;
  const since = same ? before.since : new Date().toISOString();
  const attempts = asList(before?.attempts);
  if (before && !same) attempts.push({ sha: before.sha, status: before.status, at: before.checked_at, failed: asList(before.failed).map((f) => f.name) });

  const save = (status, checks, extra = {}) => {
    const doc = {
      status, sha: head, branch, forge: remote.forge, url: checks.find((c) => c.state === status)?.url || checks[0]?.url || null,
      since, checked_at: new Date().toISOString(), checks: checks.map(({ name, state, url }) => ({ name, state, url: url || null })), attempts, ...extra,
    };
    if (final) writeDelivery(root, meta.run_id, doc);
    else {
      withPackLock(dir, () => writeJson(path.join(dir, CI_FILE), attachEvidence(dir, doc, evidence)));
      refreshAfterMutation(dir);
    }
    return doc;
  };

  const deadline = Date.now() + seconds * 1000;
  let green = 0;
  let errors = 0;
  let shown = '';
  for (;;) {
    let checks = null;
    try {
      checks = await fetchChecks(ask, remote.forge, head);
      errors = 0;
    } catch (e) {
      if (e instanceof AccessError || ++errors >= 5) throw e;
      log(`tentativa ${errors}: ${e.message}`);
    }
    if (checks) {
      let status = summarize(checks);
      // Execução pode demorar a aparecer, e outro workflow pode começar depois do primeiro.
      if (status === 'missing' && Date.now() - Date.parse(since) < grace * 1000) status = 'pending';
      green = status === 'success' ? green + 1 : 0;
      const line = `${status}: ${checks.map((c) => `${c.name}=${c.state}`).join(', ') || 'nenhuma execução ainda'}`;
      if (line !== shown) {
        shown = line;
        log(line);
        if (status === 'pending' || status === 'success') save('pending', checks);
      }
      if (status === 'failure') return save(status, checks, { failed: await failures(ask, checks, head) });
      if (green >= 2) return save(status, checks);
      if (status === 'missing') {
        const verified = final && readJson(path.join(dir, CI_FILE), null);
        if (verified && verified.status === 'success' && onlyPack(root, verified.sha, head))
          return save('success', checks, { note: `só o pack mudou desde ${verified.sha.slice(0, 8)}, que passou no CI` });
        return save(status, checks);
      }
    }
    if (Date.now() + interval * 1000 > deadline) return checks ? save('pending', checks) : { status: 'pending', sha: head };
    await sleep(interval * 1000);
  }
}

if (isDirectCliInvocation(import.meta.url)) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i < 0 ? fallback : (process.argv[i + 1] ?? fallback);
  };
  const flag = (name) => process.argv.includes(`--${name}`);
  const dir = path.resolve(arg('dir', '.'));
  const show = (doc) => console.log(JSON.stringify(doc, null, 2));
  const commands = {
    choose: () => show(chooseCi(dir, { push: arg('push'), remote: arg('remote'), reason: arg('reason'), tokenFile: arg('token-file'), gitCredential: flag('git-credential') })),
    waive: () => show(waiveCi(dir, arg('reason'))),
    check: () => {
      const status = ciStatus(dir, captureEvidence(dir));
      show(status);
      process.exitCode = status.ok ? 0 : 1;
    },
    watch: async () => {
      const doc = await watchCi(dir, {
        seconds: Number(arg('for', 540)), interval: Math.max(5, Number(arg('interval', 20))), grace: Number(arg('grace', 300)),
        final: flag('final'), log: (line) => console.error(line),
      });
      show({ status: doc.status, sha: doc.sha, url: doc.url, failed: doc.failed, note: doc.note, checks: doc.checks });
      process.exitCode = EXIT[doc.status];
    },
  };
  try {
    const run = commands[process.argv[2]];
    if (!run) throw new Error(`usage: ci-watch.mjs ${Object.keys(commands).join('|')}`);
    await run();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
