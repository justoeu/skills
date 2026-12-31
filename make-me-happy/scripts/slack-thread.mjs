#!/usr/bin/env node
/**
 * Estado local da conversa da run no Slack: canal, thread, equipe e mensagens pendentes.
 *
 * Este script NÃO chama o Slack e não conhece token. Ele prepara e confere a mensagem;
 * quem envia é a ferramenta de Slack autorizada na sessão. Uma run = uma thread.
 */
import { llmFamily } from './final-review.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson, withSlackLock, validSeal, findRoot } from './state-io.mjs';
import { redactText } from './redact.mjs';
import { findPacks } from './resume.mjs';
import { checkoutDirs, isProtectedBranch } from './worktrees.mjs';
import { forbiddenContent } from './forbidden-content.mjs';
export { forbiddenContent } from './forbidden-content.mjs';

export const MESSAGE_TYPES = [
  'ABERTURA', 'EQUIPE', 'PEDIDO', 'ASSUMO', 'ANDAMENTO', 'ENTREGA',
  'REVISAO', 'DUVIDA', 'RESPOSTA', 'BLOQUEIO', 'DECISAO', 'PAUSA', 'FIM',
];
export const MAX_CHARS = 4500;
const MAX_FIELD = 1000; // escopo e motivo: uma frase, não um relatório

/** Aceita "1234567890.123456" ou o link da mensagem devolvido pelo Slack. */
export function parseTs(value) {
  const raw = String(value ?? '').trim();
  if (/^\d{10}\.\d{6}$/.test(raw)) return raw;
  const link = raw.split('?')[0].match(/\/p(\d{10})(\d{6})$/);
  if (link) return `${link[1]}.${link[2]}`;
  throw new Error('ts inválido: use 1234567890.123456 ou o link da mensagem');
}

function parseLink(value) {
  const link = String(value ?? '')
    .trim()
    .match(/^https:\/\/[\w.-]+\.slack(?:-gov)?\.com\/archives\/([A-Z0-9]+)\/p\d{16}(?:\?(.*))?$/);
  if (!link)
    throw new Error('link inválido: passe o Permalink da mensagem, ou --ts junto com --thread, os dois lidos na thread. Isso não é motivo para reenviar');
  return { channel: link[1], ts: parseTs(value), thread: new URLSearchParams(link[2] || '').get('thread_ts') };
}
/** Onde a mensagem caiu. O ts sozinho não distingue thread de canal; com o thread_ts lido, sim. */
function parsePlace(value, thread) {
  const isTs = /^\d{10}\.\d{6}$/.test(String(value ?? '').trim());
  return isTs && thread ? { channel: null, ts: parseTs(value), thread: parseTs(thread) } : parseLink(value);
}

const PACK_PATH = path.join(path.sep, 'docs', 'impl', 'make-me-happy', path.sep);
/** No pack fechado, repo_root já é só um marcador: a raiz real vem do caminho do pack. */
function redactPaths(dir, text) {
  const at = dir.lastIndexOf(PACK_PATH);
  const root = at > 0 ? dir.slice(0, at) : findRoot(dir);
  const real = root && fs.existsSync(root) ? fs.realpathSync(root) : null;
  const roots = [readJson(path.join(dir, 'run-meta.json'), {}).repo_root, root, real]
    .filter((r) => r && path.isAbsolute(r))
    .sort((a, b) => b.length - a.length);
  return [...new Set([...roots, null])].reduce((out, repoRoot) => redactText(out, { repoRoot }), text);
}
/** Vem antes do filtro e do lock: texto enorme não pode prender a conversa dos outros. */
function checkSize(text, max, what) {
  if (text.length > max)
    throw new Error(`${what} com ${text.length} caracteres; o limite é ${max}. Resuma e aponte o arquivo`);
}
function clean(dir, text, what) {
  const out = redactPaths(dir, String(text || '').trim());
  const leak = forbiddenContent(out);
  if (leak)
    throw new Error(
      `${what}: recusado porque contém ${leak}. Tire o dado. Se for falso alarme, escreva em frase, sem "chave: valor" (ex.: "o token expirou")`,
    );
  return out;
}
function cleanField(dir, text, what) {
  checkSize(String(text || ''), MAX_FIELD, what);
  return clean(dir, text, what);
}

const file = (dir) => path.join(dir, 'slack.json');
export const readSlack = (dir) => readJson(file(dir), null);

function update(dir, change) {
  return withSlackLock(dir, () => {
    const state = readSlack(dir);
    const result = change(state);
    writeJson(file(dir), result.state);
    return result.value ?? result.state;
  });
}
function active(state) {
  if (!state) throw new Error('canal não definido: pergunte ao usuário e execute config');
  if (!state.enabled) throw new Error('Slack desligado nesta run');
  state.messages ||= [];
  state.agents ||= [];
  state.next_id ||= 1;
  return state;
}

export function configure(dir, { channelId, channelName, off = false, reason = '' }) {
  const why = cleanField(dir, reason, 'motivo');
  return update(dir, (state) => {
    const pending = state?.messages?.length || 0;
    if (off) {
      if ((state?.thread_ts || pending) && !why)
        throw new Error('a conversa desta run já começou; diga em --reason por que o Slack foi desligado');
      return { state: { ...state, enabled: false, reason: why || 'escolha do usuário' } };
    }
    if (!/^[CG][A-Z0-9]{6,}$/.test(channelId || '')) throw new Error('channel-id inválido');
    const name = String(channelName || '').replace(/^#/, '');
    if (!name) throw new Error('channel-name obrigatório');
    if (state && !state.enabled && state.channel_id === channelId) {
      const { reason: _why, ...previous } = state; // o Slack voltou: mesma thread, mesmas pendências
      return { state: { ...previous, enabled: true, channel_name: name } };
    }
    if (state?.thread_ts) throw new Error('a thread desta run já foi aberta; o canal não muda');
    if (pending)
      throw new Error(`há ${pending} mensagem(ns) pendente(s): leia o canal e confirme com posted, ou descarte com drop`);
    return {
      state: {
        enabled: true, channel_id: channelId, channel_name: name, thread_ts: null,
        agents: state?.agents || [], messages: [], next_id: state?.next_id || 1,
        ...(state?.dropped && { dropped: state.dropped }),
      },
    };
  });
}

export function registerAgent(dir, { name, role, scope, llm }) {
  for (const [key, value] of Object.entries({ name, role, scope, llm }))
    if (!String(value || '').trim()) throw new Error(`${key} obrigatório`);
  if (/[[\]·\n]/.test(name + role + llm)) throw new Error('name, role e llm não aceitam colchetes, · ou quebra de linha');
  checkSize(name + role + llm, 200, 'nome, papel e LLM');
  scope = cleanField(dir, scope, 'escopo');
  if (role === 'implementer' && !llmFamily(llm))
    throw new Error('em --llm, informe o modelo, não só a ferramenta (ex.: "GLM-5 (OpenCode)"); modelo desconhecido: fornecedor/modelo');
  return update(dir, (state) => {
    active(state);
    const same = state.agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
    const completes = same && same.role === role && !llmFamily(same.llm) && llmFamily(llm);
    if (same && !completes && (same.role !== role || same.llm !== llm))
      throw new Error(`nome em uso por ${same.role} (${same.llm}); escolha outro`);
    if (same) Object.assign(same, { scope, llm });
    else state.agents.push({ name, role, scope, llm, seen_ts: null });
    return { state };
  });
}

/** Quem entra por outra worktree precisa saber onde o trabalho é integrado. */
function integrationBranch(dir, meta, into) {
  if (into && isProtectedBranch(into)) throw new Error('--into não aceita a branch principal');
  const branch = into || readJson(path.join(dir, 'worktrees.json'), {}).into || meta.branch || '?';
  return isProtectedBranch(branch) ? 'a definir, sai na EQUIPE' : `\`${branch}\``;
}
function openingText(dir, text, into) {
  const meta = readJson(path.join(dir, 'run-meta.json'), {});
  return [
    text,
    '',
    `- **Projeto:** ${meta.app || '?'}`,
    `- **Branch de integração:** ${integrationBranch(dir, meta, into)}`,
    `- **Definição:** ${meta.spec ? `\`${meta.spec}\`` : 'em elaboração'}`,
    `- **Execução:** \`${path.basename(dir)}\``,
    '',
    'Tudo sobre esta implementação fica nesta thread.',
  ].join('\n');
}

export function compose(dir, { from, type, task, text, into }) {
  const body = String(text || '').trim();
  if (!MESSAGE_TYPES.includes(type)) throw new Error(`tipo inválido; use ${MESSAGE_TYPES.join('|')}`);
  if (!body) throw new Error('texto obrigatório');
  checkSize(body, MAX_CHARS, 'mensagem');
  if (/<!|@(channel|here|everyone)\b/i.test(body)) throw new Error('menção ao canal inteiro não é permitida');
  if (type === 'FIM' && !validSeal(dir))
    throw new Error('FIM só depois do close da run; use PAUSA se ela vai parar antes');
  if (task) {
    const known = readJson(path.join(dir, 'TASKS.json'), {}).tasks || [];
    if (!known.some((t) => t.id === task)) throw new Error(`task desconhecida: ${task}`);
  }
  return update(dir, (state) => {
    active(state);
    const agent = state.agents.find((a) => a.name === from);
    if (!agent) throw new Error(`agente não registrado: ${from || '(vazio)'}`);
    if (type === 'ABERTURA') {
      if (state.thread_ts) throw new Error('a thread desta run já existe; responda nela');
      if (state.messages.some((m) => m.type === 'ABERTURA'))
        throw new Error('há uma ABERTURA pendente; leia o canal e confirme com posted, ou descarte com drop');
    } else if (!state.thread_ts) throw new Error('abra a thread com ABERTURA antes de enviar mensagens');
    const head = [agent.name, agent.role, agent.llm].join(' · ');
    const full = clean(
      dir,
      `**[${head}] ${type}${task ? ` · ${task}` : ''}**\n\n${type === 'ABERTURA' ? openingText(dir, body, into) : body}`,
      'mensagem',
    );
    checkSize(full, MAX_CHARS, 'mensagem');
    const id = state.next_id;
    state.next_id += 1;
    state.messages.push({ id, from, type, task: task || null, at: new Date().toISOString(), text: full });
    return {
      state,
      value: { id, channel_id: state.channel_id, thread_ts: state.thread_ts, message: full },
    };
  });
}

/** Confirma o envio pelo link, ou pelo ts e thread_ts lidos. A partir daqui o texto vive só no Slack. */
export function markPosted(dir, { id, ts: place, thread: readThread }) {
  const { channel, ts, thread } = parsePlace(place, readThread);
  return update(dir, (state) => {
    active(state);
    const index = state.messages.findIndex((m) => m.id === Number(id));
    if (index < 0) throw new Error(`mensagem pendente não encontrada: ${id}`);
    if (channel && channel !== state.channel_id) throw new Error(`o link é de outro canal, não de #${state.channel_name}`);
    if (state.messages[index].type === 'ABERTURA') {
      if (thread && thread !== ts) throw new Error('a ABERTURA saiu como resposta em outra thread; poste-a no canal');
      state.thread_ts = ts;
    } else {
      if (ts === state.thread_ts)
        throw new Error('este é o link da ABERTURA: ache o da mensagem enviada. Isso não é motivo para reenviar');
      if (!thread) throw new Error('a mensagem saiu solta no canal; reenvie com o thread_ts da run');
      if (thread !== state.thread_ts) throw new Error('a mensagem saiu em outra thread; reenvie com o thread_ts da run');
    }
    const [message] = state.messages.splice(index, 1);
    return { state, value: { id: message.id, thread_ts: state.thread_ts, pending: state.messages.length } };
  });
}

/** Desiste de uma mensagem que comprovadamente não saiu. O texto some; o motivo fica. */
export function dropMessage(dir, { id, reason }) {
  const why = cleanField(dir, reason, 'motivo');
  if (!why) throw new Error('reason obrigatório');
  return update(dir, (state) => {
    const index = (state?.messages || []).findIndex((m) => m.id === Number(id));
    if (index < 0) throw new Error(`mensagem pendente não encontrada: ${id}`);
    const [{ id: dropped, from, type }] = state.messages.splice(index, 1);
    (state.dropped ||= []).push({ id: dropped, from, type, reason: why, at: new Date().toISOString() });
    return { state, value: { id: dropped, pending: state.messages.length } };
  });
}

/** Marca até onde o agente leu. O cursor é por agente e nunca volta. */
export function markSeen(dir, { from, ts }) {
  const at = parseTs(ts);
  // Run selada: o pack já foi (ou vai ser) commitado, e um cursor novo só sujaria a árvore.
  if (validSeal(dir)) return { from, seen_ts: at, saved: false };
  return update(dir, (state) => {
    active(state);
    const agent = state.agents.find((a) => a.name === from);
    if (!agent) throw new Error(`agente não registrado: ${from || '(vazio)'}`);
    if (!agent.seen_ts || at > agent.seen_ts) agent.seen_ts = at;
    return { state, value: { from, seen_ts: agent.seen_ts } };
  });
}

/** Packs de todos os checkouts do repo, do mais recente ao mais antigo. */
function projectPacks(root) {
  const packs = new Map();
  for (const checkout of checkoutDirs(root)) {
    if (!fs.existsSync(checkout)) continue;
    const home = fs.realpathSync(checkout);
    for (const pack of findPacks(home)) packs.set(pack.dir, { ...pack, home, slack: readSlack(pack.dir) });
  }
  return [...packs.values()].sort((a, b) => b.mtime - a.mtime);
}

/** Canal da run mais recente do projeto, só para sugerir como primeira opção. */
export function lastChannel(root) {
  const slack = projectPacks(root).find((pack) => pack.slack?.channel_id)?.slack;
  return slack ? { channel_id: slack.channel_id, channel_name: slack.channel_name } : null;
}

/** Acha a run dona de uma thread, mesmo aberta em outra worktree (--join). */
export function findRun(root, link) {
  const { channel, ts, thread } = parseLink(link);
  const hits = projectPacks(root).filter(
    ({ slack }) => slack?.channel_id === channel && slack.thread_ts === (thread || ts),
  );
  if (!hits.length) throw new Error('nenhuma run deste repositório usa essa thread; peça ao Oráculo para registrar você e postar por você');
  // Um pack commitado aparece em vários checkouts; o do Oráculo é o que aponta para si.
  const { dir, name, meta, slack } = hits.find((p) => p.meta.repo_root === p.home) || hits[0];
  return { dir, name, status: meta.status || null, channel_id: channel, thread_ts: slack.thread_ts };
}

const COMMANDS = {
  config: (dir, o) =>
    configure(dir, { channelId: o['channel-id'], channelName: o['channel-name'], off: 'off' in o, reason: o.reason }),
  agent: (dir, o) => registerAgent(dir, { name: o.name, role: o.role, scope: o.scope, llm: o.llm }),
  compose: (dir, o) =>
    compose(dir, {
      from: o.from, type: o.type, task: o.task, into: o.into,
      text: o['text-file'] ? fs.readFileSync(o['text-file'] === '-' ? 0 : o['text-file'], 'utf8') : o.text,
    }),
  posted: (dir, o) => markPosted(dir, { id: o.id, ts: o.link || o.ts, thread: o.thread }),
  drop: (dir, o) => dropMessage(dir, { id: o.id, reason: o.reason }),
  seen: (dir, o) => markSeen(dir, { from: o.from, ts: o.ts }),
  status: (dir) => readSlack(dir) || { enabled: null, reason: 'canal ainda não perguntado' },
  last: (_dir, o) => lastChannel(path.resolve(o.root || '.')),
  find: (_dir, o) => findRun(path.resolve(o.root || '.'), o.link),
};
const WITHOUT_PACK = new Set(['last', 'find']);
function options(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) throw new Error(`argumento inesperado: ${argv[i]}`);
    const key = argv[i].slice(2);
    if (key === 'off') out.off = true;
    else out[key] = argv[(i += 1)];
  }
  return out;
}
if (path.basename(process.argv[1] || '') === 'slack-thread.mjs') {
  try {
    const run = COMMANDS[process.argv[2]];
    if (!run) throw new Error(`uso: slack-thread.mjs ${Object.keys(COMMANDS).join('|')} --dir OUT`);
    const opts = options(process.argv.slice(3));
    if (!WITHOUT_PACK.has(process.argv[2]) && !opts.dir) throw new Error('--dir obrigatório');
    if (opts.dir && !fs.existsSync(path.join(opts.dir, 'run-meta.json'))) throw new Error('pack não encontrado em --dir');
    console.log(JSON.stringify(run(opts.dir && path.resolve(opts.dir), opts), null, 2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
