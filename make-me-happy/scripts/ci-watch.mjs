#!/usr/bin/env node
/**
 * Vigia do CI: consulta o servidor (GitHub, Forgejo ou Gitea) até o CI do commit enviado terminar.
 *
 *   node ci-watch.mjs choose --dir OUT --push yes [--remote NOME] [--pr-repo dono/projeto] [--token-file ARQUIVO | --git-credential]
 *   node ci-watch.mjs choose --dir OUT --push no --reason "..."
 *   node ci-watch.mjs watch  --dir OUT [--for 540] [--interval 20] [--grace 300]
 *   node ci-watch.mjs watch  --dir OUT --final      # depois do close: o último push, sem tocar no pack
 *   node ci-watch.mjs waive  --dir OUT --reason "..." [--final]   # só com decisão do usuário
 *   node ci-watch.mjs check  --dir OUT
 *
 * watch sai com 0 verde, sem CI ou dispensado · 1 vermelho · 3 ainda rodando (chame de novo) · 4 nenhuma execução apareceu · 2 erro.
 * Acesso: GitHub pelo `gh`; Forgejo e Gitea por --token-file, por --git-credential (a credencial que o próprio Git usa
 * neste servidor) ou por FORGEJO_TOKEN e GITEA_TOKEN. O token só vai para o servidor confirmado no choose e nunca é
 * impresso nem gravado.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJson, writeJson, withPackLock, PACK_LOCK_WAIT_MS, captureEvidence, attachEvidence, validEvidence, validSeal, isExcluded, isDirectCliInvocation } from './state-io.mjs';
import { CI_FILE, ciConfig, ciStatus, git, onlyPack, readDelivery, remoteOf, remotesOf, rootOf, writeDelivery } from './ci-gate.mjs';
import { refreshAfterMutation } from './build-report.mjs';
import { ciEvent, ciWaiverEvent } from './events.mjs';

const EXIT = { success: 0, 'not-required': 0, failure: 1, pending: 3, missing: 4 };
const MAX_LOG = 400;
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const asList = (v) => (Array.isArray(v) ? v : []);
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** Falha que esperar não resolve: sem acesso, projeto errado. */
class AccessError extends Error {}

// ---------- decisão ----------

export function chooseCi(dir, { push, remote, reason = '', tokenFile, gitCredential = false, prRepo }) {
  if (!['yes', 'no'].includes(push)) throw new Error('--push yes|no é obrigatório: pergunte ao usuário');
  if (push === 'no' && !text(reason)) throw new Error('--push no exige --reason');
  if (prRepo && !/^[\w.-]+\/[\w.-]+$/.test(prRepo)) throw new Error('--pr-repo é dono/projeto');
  const ci = withPackLock(dir, () => {
    const file = path.join(dir, 'run-meta.json');
    const meta = readJson(file);
    if (!meta?.run_id) throw new Error('run-meta.json ausente ou sem run_id');
    if (push === 'no') meta.ci = { push: false, reason: text(reason) };
    else {
      const names = remotesOf(rootOf(dir, meta) || dir);
      const name = remote || (names.includes('origin') || names.length !== 1 ? 'origin' : names[0]);
      if (!names.includes(name)) throw new Error(`remoto ${name} não existe; use --remote com um destes: ${names.join(', ') || 'nenhum configurado'}`);
      meta.ci = {
        push: true, remote: name, host: remoteOf(rootOf(dir, meta), name)?.host || null,
        ...(prRepo && { pr_repo: prRepo }), ...(tokenFile && { token_file: path.resolve(tokenFile) }), ...(gitCredential && { git_credential: true }),
      };
    }
    writeJson(file, meta);
    return meta.ci;
  }, PACK_LOCK_WAIT_MS);
  refreshAfterMutation(dir, { kind: 'ci', state: 'info', text: push === 'yes' ? 'Combinado: enviar ao remoto e esperar o CI ficar verde' : 'Combinado: sem push nesta run', detail: ci.reason });
  return ci;
}

const attemptOf = (d) => ({ sha: d.sha, status: d.status, at: d.checked_at, failed: asList(d.failed).map((f) => f.name) });

/** O usuário aceitou seguir sem CI verde neste commit, inclusive quando não há como consultá-lo. Novo commit, a dispensa cai. */
export function waiveCi(dir, reason, { final = false } = {}) {
  if (!text(reason)) throw new Error('--reason é obrigatório: a decisão do usuário e o motivo');
  const meta = readJson(path.join(dir, 'run-meta.json'), {});
  const root = rootOf(dir, meta);
  const head = git(root, ['rev-parse', 'HEAD']);
  const decide = (doc, valid) => {
    if (valid && ['success', 'not-required'].includes(doc.status)) throw new Error('o CI deste commit já está resolvido: não há o que dispensar');
    const at = new Date().toISOString();
    const base = valid ? doc : {
      status: 'unverified', sha: head, branch: git(root, ['symbolic-ref', '--short', 'HEAD']), url: null, checks: [], checked_at: at,
      attempts: [...asList(doc?.attempts), ...(doc ? [attemptOf(doc)] : [])],
    };
    return { ...base, waiver: { reason: text(reason), at } };
  };
  if (final) {
    if (!validSeal(dir)) throw new Error('--final é para depois do close');
    const doc = readDelivery(root, meta.run_id);
    const next = decide(doc, doc?.sha === head);
    writeDelivery(root, meta.run_id, { remote: meta.ci?.remote, ...next });
    return next;
  }
  const result = withPackLock(dir, () => {
    const doc = readJson(path.join(dir, CI_FILE), null);
    const now = captureEvidence(dir);
    const next = attachEvidence(dir, decide(doc, !!doc && doc.sha === head && validEvidence(doc, now)), now);
    writeJson(path.join(dir, CI_FILE), next);
    return next;
  }, PACK_LOCK_WAIT_MS);
  refreshAfterMutation(dir, ciWaiverEvent(result));
  return result;
}

// ---------- servidores ----------

function secret(remote, choice, root) {
  if (choice.host !== remote.host) throw new AccessError(`o acesso foi combinado para ${choice.host || 'outro servidor'}, e o remoto agora é ${remote.host}: execute choose de novo`);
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
  const fromEnv = text(process.env.FORGEJO_TOKEN) || text(process.env.GITEA_TOKEN);
  if (fromEnv) return `token ${fromEnv}`;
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

const ran = (r) => !['skipped', 'pending'].includes(r.state) && !r.cancelled;
/** Vale a última execução de cada workflow, evento e branch: a anterior foi substituída por um rerun ou por outro envio. */
function latestRuns(runs) {
  const last = new Map();
  for (const r of [...runs].sort((a, b) => a.id - b.id)) {
    const key = `${r.workflow}::${r.event}::${r.ref}`;
    // Execução pulada não rodou nada: não substitui a que rodou.
    if (!last.has(key) || r.state !== 'skipped') last.set(key, r);
  }
  // Cancelada porque outra do mesmo workflow, mais nova, tomou o lugar dela e rodou.
  return [...last.values()].filter((r) => !(r.cancelled && runs.some((o) => o.workflow === r.workflow && o.id > r.id && (ran(o) || (o.state === 'pending' && !o.cancelled)))));
}

/** Número da execução como aparece nos links; no Forgejo ele não é o id. */
const runNumber = (url) => String(url || '').match(/\/actions\/runs\/(\d+)/)?.[1];

/** Execuções do servidor e verificações externas (Sonar, por exemplo) do commit. */
export async function fetchChecks(api, forge, sha, branch) {
  const github = forge === 'github';
  const all = asList(await pages(api, `/actions/runs?head_sha=${sha}`, 'workflow_runs', 50))
    .filter((r) => (r.head_sha || r.commit_sha) === sha)
    .map((r) => {
      // GitHub e Gitea: status completed + conclusion. Forgejo: o resultado está em status.
      const result = r.status === 'completed' ? r.conclusion : r.status;
      const event = r.trigger_event || r.event || '';
      const file = path.basename(String(r.path || r.workflow_id || '').replace(/@.*$/, ''));
      return {
        id: r.id, number: runNumber(r.html_url) || String(r.index_in_repo ?? r.id), workflow: String(r.workflow_id ?? r.path ?? r.name), file, event,
        ref: r.head_branch || r.prettyref || '', url: r.html_url, name: github ? r.name : `${file || r.name}${event ? ` (${event})` : ''}`,
        cancelled: result === 'cancelled', state: r.need_approval ? 'pending' : stateOf(result),
      };
    });
  const known = new Set(all.map((r) => r.number));
  // O mesmo commit enviado para outra branch tem execuções próprias, que não falam desta.
  const runs = latestRuns(all.filter((r) => !(branch && r.event === 'push' && r.ref && r.ref !== branch)));
  const external = [];
  const add = (name, url, state) => { if (!known.has(runNumber(url))) external.push({ name, url: url || null, state }); };
  if (github)
    for (const c of asList(await pages(api, `/commits/${sha}/check-runs`, 'check_runs', 100)))
      add(c.name, c.details_url || c.html_url, stateOf(c.status === 'completed' ? c.conclusion : 'pending'));
  for (const s of asList(await pages(api, `/commits/${sha}/status`, 'statuses', 50))) add(s.context, s.target_url, stateOf(s.state || s.status));
  return [...runs, ...external];
}

export function summarize(checks) {
  if (checks.some((c) => c.state === 'failure')) return 'failure';
  if (checks.some((c) => c.state === 'pending')) return 'pending';
  return checks.some((c) => c.state === 'success') ? 'success' : 'missing';
}

/** Jobs que falharam, com o fim do log em um arquivo temporário: log pode trazer segredo e não entra no pack. */
async function failures(checks, sha) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mmh-ci-${sha.slice(0, 8)}-`));
  const out = [];
  for (const c of checks.filter((x) => x.state === 'failure')) {
    const api = c.ask;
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

/** O commit que o servidor tem na branch precisa ser o HEAD local, sem alteração pendente. No fim, o pack também conta. */
function pushed(root, remoteName, pack) {
  const branch = git(root, ['symbolic-ref', '--short', 'HEAD']);
  const head = git(root, ['rev-parse', 'HEAD']);
  if (!branch || !head) throw new AccessError('entre na branch da run antes de vigiar o CI');
  const dirty = `${git(root, ['diff', '--name-only', '--relative', '-z', 'HEAD'])}\0${git(root, ['ls-files', '-z', '--others', '--exclude-standard'])}`
    .split('\0').filter((f) => f && (!isExcluded(f) || (pack && path.resolve(root, f).startsWith(`${path.resolve(pack)}${path.sep}`))));
  if (dirty.length) throw new AccessError(`há alteração sem commit: ${dirty.slice(0, 5).join(', ')}`);
  const there = git(root, ['ls-remote', remoteName, `refs/heads/${branch}`], { timeout: 60000 });
  if (there === null) throw new AccessError(`sem acesso a ${remoteName}`);
  if (there.split(/\s/)[0] !== head) throw new AccessError(`${remoteName}/${branch} não está no commit ${head.slice(0, 8)}: faça push antes`);
  return { branch, head };
}

/** Outro comando pode estar com o pack: espera, em vez de perder o resultado. */
async function whenFree(action, seconds) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    try { return action(); } catch (e) {
      if (e.code !== 'MMH_BUSY' || Date.now() > until) throw e;
      await sleep(500);
    }
  }
}

export async function watchCi(dir, { seconds = 540, interval = 20, grace = 300, settle = 30, busy = 180, final = false, api, log = () => {} } = {}) {
  const meta = readJson(path.join(dir, 'run-meta.json'), {});
  const root = rootOf(dir, meta);
  const choice = meta.ci;
  if (!choice?.push) throw new AccessError('push e CI não combinados: pergunte ao usuário e execute choose');
  if (final && !validSeal(dir)) throw new AccessError('--final é para depois do close: a run ainda está aberta');
  const remote = remoteOf(root, choice.remote);
  if (!remote || remote.forge === 'unsupported')
    throw new AccessError(`não sei ler o CI de ${remote?.host || `${choice.remote} (endereço não reconhecido)`}: só GitHub, Forgejo e Gitea. Confira por fora e, se o usuário aceitar, use waive`);
  const { branch, head } = pushed(root, choice.remote, final && dir);
  const config = ciConfig(root, remote.forge);
  const configured = config.workflows.length + config.other.length > 0;
  const evidence = final ? null : captureEvidence(dir);
  const load = () => (final ? readDelivery(root, meta.run_id) : readJson(path.join(dir, CI_FILE), null));
  const before = load();
  const same = before?.sha === head;
  const since = (same && before.since) || new Date().toISOString();
  const elapsed = () => (Date.now() - Date.parse(since)) / 1000;
  const attempts = [...asList(before?.attempts), ...(before && !same ? [attemptOf(before)] : [])];
  // O que foi conferido ou dispensado no fechamento vale para o commit que só acrescenta o pack.
  const closed = final ? readJson(path.join(dir, CI_FILE), null) : null;
  const inherits = !!closed && (closed.sha === head || onlyPack(root, closed.sha, head));

  let announced = same ? before.status : null;
  const save = async (status, checks, extra = {}) => {
    const doc = {
      status, sha: head, branch, remote: choice.remote, forge: remote.forge, url: checks.find((c) => c.state === status)?.url || checks[0]?.url || null,
      since, checked_at: new Date().toISOString(), checks: checks.map(({ name, state, url }) => ({ name, state, url: url || null })), attempts,
      ...(same && before.waiver && status !== 'success' && { waiver: before.waiver }), ...extra,
    };
    if (final) writeDelivery(root, meta.run_id, doc);
    else {
      await whenFree(() => withPackLock(dir, () => writeJson(path.join(dir, CI_FILE), attachEvidence(dir, doc, evidence))), busy);
      refreshAfterMutation(dir, status === announced ? null : ciEvent(doc));
      announced = status;
    }
    return doc;
  };
  const without = (note) => save('not-required', [], { note });

  let sources;
  try {
    const make = (slug) => api || (remote.forge === 'github' ? githubApi({ ...remote, slug }) : forgejoApi({ ...remote, slug }, choice, root));
    sources = [...new Set([remote.slug, choice.pr_repo].filter(Boolean))].map((slug) => ({ slug, ask: make(slug) }));
    for (const s of sources) {
      // 404 em projeto privado é falta de permissão, e não "nenhuma execução".
      const info = await s.ask('');
      if (!info) throw new AccessError(`${s.slug} não encontrado em ${remote.host}, ou sem permissão de leitura`);
      if (info.fork && info.parent?.full_name && !choice.pr_repo) log(`${s.slug} é fork de ${info.parent.full_name}: se o PR é lá, execute choose com --pr-repo ${info.parent.full_name}`);
    }
  } catch (e) {
    if (e instanceof AccessError && !configured) return without(`projeto sem CI configurado; servidor não consultado (${e.message})`);
    if (e instanceof AccessError) throw e;
    log(e.message); // instabilidade: o laço abaixo tenta de novo
  }

  const deadline = Date.now() + seconds * 1000;
  let green = 0;
  let errors = 0;
  let shown = '';
  for (;;) {
    let checks = null;
    try {
      checks = (await Promise.all(sources.map(async (s) => (await fetchChecks(s.ask, remote.forge, head, branch)).map((c) => ({ ...c, ask: s.ask }))))).flat();
      errors = 0;
    } catch (e) {
      if (e instanceof AccessError || ++errors >= 5) throw e;
      log(`tentativa ${errors}: ${e.message}`);
    }
    if (checks) {
      let status = summarize(checks);
      const notSeen = config.expected.filter((f) => !checks.some((c) => c.file === f));
      // Verificação externa verde não prova que os workflows do projeto rodaram.
      if (status === 'success' && config.expected.length && !checks.some((c) => c.id && c.state === 'success')) status = 'missing';
      // Execução pode demorar a aparecer, e outro workflow pode começar depois do primeiro.
      const wait = status === 'missing' ? (configured ? grace : Math.min(grace, 60)) : status === 'success' ? (notSeen.length ? grace : settle) : 0;
      const early = elapsed() < wait;
      green = status === 'success' && !early ? green + 1 : 0;
      const line = `${early ? 'pending' : status}: ${checks.map((c) => `${c.name}=${c.state}`).join(', ') || 'nenhuma execução ainda'}`;
      if (line !== shown) {
        shown = line;
        log(line);
        if (early || ['pending', 'success'].includes(status)) await save('pending', checks).catch((e) => { if (e.code !== 'MMH_BUSY') throw e; log(e.message); });
      }
      const extra = notSeen.length ? { not_seen: notSeen } : {};
      if (status === 'failure') {
        const accepted = new Set(asList(closed?.checks).filter((c) => c.state === 'failure').map((c) => c.name));
        const known = inherits && closed.waiver && checks.filter((c) => c.state === 'failure').every((c) => accepted.has(c.name));
        return save(status, checks, { failed: await failures(checks, head), ...extra, ...(known && { waiver: closed.waiver }) });
      }
      if (green >= 2) return save(status, checks, extra);
      if (status === 'missing' && !early) {
        if (!configured && !checks.length) return without('projeto sem CI configurado, e nenhuma verificação apareceu no commit');
        if (inherits && ['success', 'not-required'].includes(closed.status))
          return save(closed.status, checks, { note: `só o pack mudou desde ${String(closed.sha).slice(0, 8)}, que passou no CI` });
        return save(status, checks, { ...extra, ...(inherits && closed.waiver && ['missing', 'unverified'].includes(closed.status) && { waiver: closed.waiver }) });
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
    choose: () => show(chooseCi(dir, { push: arg('push'), remote: arg('remote'), prRepo: arg('pr-repo'), reason: arg('reason'), tokenFile: arg('token-file'), gitCredential: flag('git-credential') })),
    waive: () => show(waiveCi(dir, arg('reason'), { final: flag('final') })),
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
      show({ status: doc.status, sha: doc.sha, url: doc.url, failed: doc.failed, waiver: doc.waiver, not_seen: doc.not_seen, note: doc.note, checks: doc.checks });
      process.exitCode = doc.waiver ? 0 : EXIT[doc.status];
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
