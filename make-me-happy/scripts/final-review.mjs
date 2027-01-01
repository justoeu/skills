#!/usr/bin/env node
/**
 * Revisão final independente: outro LLM (ou, sem ele, outro agente) lê o diff inteiro
 * depois dos gates do projeto e antes do close. Ver references/final-review.md.
 *
 *   node final-review.mjs detect
 *   node final-review.mjs choose  --dir OUT --host MODELO (--llm MODELO | --agent-only --reason "...")
 *   node final-review.mjs prepare --dir OUT [--base REF] [--response ARQUIVO]
 *   node final-review.mjs record  --dir OUT --reply ARQUIVO --agent NOME --llm MODELO [--fallback-reason "..."]
 *   node final-review.mjs check   --dir OUT
 *
 * `prepare` fixa em reviews/final-scope.json a base, os arquivos e a evidência do código;
 * `record` só aceita resposta sobre esse mesmo código.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { publishEvent, resultEvent } from './events.mjs';
import {
  readJson, writeJson, atomicWrite, withPackLock, PACK_LOCK_WAIT_MS, captureEvidence, attachEvidence,
  validEvidence, isExcluded, productFiles, digest,
} from './state-io.mjs';

const MAX_OUTPUT = 256 * 1024 * 1024;
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
const SCOPE = 'reviews/final-scope.json';
const FINAL = 'reviews/final.json';
const asList = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const sameName = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();

// ---------- quem é quem ----------

// Compara o fornecedor do modelo, não a ferramenta: a mesma ferramenta roda vários modelos.
const FAMILIES = [
  ['claude', /claude|anthropic|\b(opus|sonnet|haiku|fable)\b/],
  ['openai', /\b(chat)?gpt|openai|\bo[1-9]\b/],
  ['gemini', /gemini|gemma|google/],
  ['grok', /grok|\bxai\b/],
  ['meta', /\bllama|\bmuse\b|\bmeta\b/],
  ['qwen', /qwen/],
  ['deepseek', /deepseek/],
  ['mistral', /mistral|codestral|devstral/],
  ['kimi', /kimi|moonshot/],
  ['glm', /\bglm|zhipu/],
  ['minimax', /minimax/],
];
const TOOLS = /\b(google antigravity|antigravity|agy|opencode|(github )?copilot|cursor|windsurf|aider|cline|kilo( code)?|claude code|codex( cli)?)\b/g;
// Intermediários: recebem o código, mas não são o fornecedor do modelo.
const ROUTER = /^\s*(openrouter|together|fireworks|groq|bedrock|vertex|azure|ollama|litellm|replicate|huggingface|github[-_ ]?copilot)([-_. ]?ai)?\s*\/\s*/;
const VIA = /\b(openrouter|together(?= ?(?:ai\b|\/))|fireworks|groq|bedrock|vertex|azure|ollama|litellm|replicate|hugging ?face|copilot|cursor|windsurf)(?![a-z])/;
// Ferramentas que, sem outro modelo citado, usam o do próprio fornecedor.
const NATIVE = [['claude', /\bclaude code\b/], ['openai', /\bcodex\b/]];

/** Fornecedor do modelo; null se o texto não o identifica. Modelo fora da lista: "fornecedor/modelo". */
export function llmFamily(llm) {
  const name = text(llm).toLowerCase().replace(ROUTER, '');
  const model = name.replace(TOOLS, ' ');
  const prefix = (s) => s.match(/^\s*([a-z0-9][\w.-]*)\s*\/\s*\S/)?.[1];
  const provider = prefix(model) || prefix(name);
  return FAMILIES.find(([, re]) => re.test(model))?.[0] || provider || NATIVE.find(([, re]) => re.test(name))?.[0] || null;
}

/** Quem recebe o código: o intermediário, se houver, e o fornecedor do modelo. */
const recipient = (llm) => `${text(llm).toLowerCase().replace(/[-_. ]+/g, ' ').match(VIA)?.[1].replace(' ', '') || 'direto'}/${llmFamily(llm)}`;

export function validAuthors(authors) {
  return Array.isArray(authors) && authors.length > 0 && authors.every((a) => text(a?.agent) && llmFamily(a?.llm));
}

/** Une autores sem perder os anteriores: quem escreveu continua autor depois de uma correção alheia. */
export function mergeAuthors(previous, added) {
  if (!validAuthors(added)) throw new Error('authors deve listar { agent, llm }, com o modelo em llm e não só a ferramenta; modelo desconhecido se escreve fornecedor/modelo');
  const out = [];
  // Entrada que só dizia a ferramenta sai quando o mesmo agente informa o modelo.
  const kept = asList(previous).filter((p) => text(p?.agent) && (llmFamily(p.llm) || !added.some((a) => sameName(a.agent, p.agent))));
  for (const { agent, llm } of [...kept, ...added])
    if (!out.some((a) => sameName(a.agent, agent) && sameName(a.llm, llm))) out.push({ agent, llm });
  return out;
}

const slackAgents = (dir) => asList(readJson(path.join(dir, 'slack.json'), null)?.agents).filter((a) => a && typeof a === 'object');
const taskList = (dir) => asList(readJson(path.join(dir, 'TASKS.json'), null)?.tasks).filter((t) => t && typeof t === 'object');

/** Quem escreveu código nesta run: `authors` das tasks e implementers registrados na conversa. */
export function runAuthors(dir) {
  const missing = [];
  let authors = [];
  for (const t of taskList(dir))
    if (validAuthors(t.authors)) authors = mergeAuthors(authors, t.authors);
    else missing.push(String(t.id));
  for (const a of slackAgents(dir).filter((s) => s.role === 'implementer'))
    if (llmFamily(a.llm)) authors = mergeAuthors(authors, [{ agent: a.name, llm: a.llm }]);
    else if (!authors.some((x) => sameName(x.agent, a.name))) missing.push(`${a.name} (thread)`);
  return { authors, missing };
}

/** Independência apurada, nunca declarada pelo revisor. */
export function independence(reviewer, authors) {
  const family = llmFamily(reviewer?.llm);
  if (!text(reviewer?.agent) || !family) return { mode: null, reason: 'revisor sem nome ou sem modelo identificado' };
  if (authors.some((a) => sameName(a.agent, reviewer.agent)))
    return { mode: null, reason: `${reviewer.agent} implementou nesta run e não pode fazer a revisão final` };
  return { mode: authors.every((a) => llmFamily(a.llm) !== family) ? 'other-llm' : 'other-agent', reason: null };
}

/** Só recebe o código o LLM da própria sessão ou o que o usuário escolheu. */
function authorized(choice, llm) {
  if (!choice) return 'escolha do revisor não registrada: pergunte ao usuário e execute choose';
  return [choice.host, choice.llm].some((l) => l && recipient(l) === recipient(llm))
    ? null
    : `${llm} não foi autorizado pelo usuário para receber o código (destino ${recipient(llm)}; autorizado: ${[choice.host, choice.llm].filter(Boolean).map(recipient).join(', ')}). ` +
      'Se é o mesmo revisor, repita em --llm o nome usado no choose; se não, pergunte e execute choose de novo';
}

function isOracle(dir, name) {
  return /^(or[áa]culo|oracle)$/i.test(text(name)) || slackAgents(dir).some((a) => a.role === 'oracle' && sameName(a.name, name));
}

export function chooseReviewer(dir, { host, llm, agentOnly = false, reason = '' }) {
  if (!llmFamily(host)) throw new Error('--host é obrigatório: o modelo desta sessão');
  if (!agentOnly && !llmFamily(llm)) throw new Error('informe --llm com o modelo (desconhecido: fornecedor/modelo, ou intermediário/fornecedor/modelo), ou --agent-only');
  if (agentOnly && !text(reason)) throw new Error('--agent-only exige --reason');
  return withPackLock(dir, () => {
    const file = path.join(dir, 'run-meta.json');
    const meta = readJson(file);
    if (!meta?.run_id) throw new Error('run-meta.json ausente ou sem run_id');
    meta.final_reviewer = { host: text(host), ...(agentOnly ? { agent_only: true, reason: text(reason) } : { llm: text(llm) }) };
    writeJson(file, meta);
    return meta.final_reviewer;
  }, PACK_LOCK_WAIT_MS);
}

const CLIS = ['codex', 'claude', 'gemini', 'agy', 'grok', 'opencode', 'muse', 'copilot'];
/** Só procura no PATH: não executa nada nem confere login. */
export function detectClis(env = process.env) {
  const dirs = (env.PATH || '').split(path.delimiter).filter(path.isAbsolute);
  return CLIS.filter((cmd) => dirs.some((d) => {
    try {
      fs.accessSync(path.join(d, cmd), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }));
}

// ---------- escopo e cópia ----------

function git(root, args, { input, fails = false } = {}) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: MAX_OUTPUT, input });
  if (r.status !== 0 && !fails) throw new Error(`git ${args[0]} falhou: ${(r.stderr || r.error?.message || '').trim()}`);
  return r.status === 0 ? r.stdout : null;
}
const split = (out) => out.split('\0').filter(Boolean);
// --relative: com repo_root em subpasta, os caminhos têm a mesma referência de ls-files e dos pathspecs.
const DIFF = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--relative'];

/** Nome típico de arquivo de segredo. Não examina conteúdo. */
export const isSecretFile = (f) => {
  const name = f.split('/').pop().toLowerCase().replace(/([._-](bak|backup|old|orig|copy))+$/, '');
  if (/\.(example|sample|template|dist|pub)$|\.schema\.\w+$/.test(name) || /\.([cm]?[jt]sx?|py|go|rb|java|kt|swift|rs|php|cs|md)$/.test(name)) return false;
  const data = /\.(json|ya?ml|toml|ini|txt|properties|csv|conf|xml)$/.test(name);
  return /^\.env($|[._-])|\.env$/.test(name) ||
    /^(\.envrc|\.npmrc|\.yarnrc\.yml|\.netrc|\.pypirc|\.pgpass|\.htpasswd|\.git-credentials|credentials|id_(rsa|dsa|ecdsa|ed25519))$/.test(name) ||
    /\.(pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|token|tfvars|tfstate)(\.(json|\d+))*$/.test(name) ||
    /(^|\/)\.docker\/config\.json$/i.test(f) ||
    (data && (/(credentials?|secrets?|passwords|(access|root)[-_]?keys?)(\.[\w-]+|[_-](prod|production|staging|stage|dev|development|test|local|qa|hml|v\d+))*\.\w+$/.test(name) ||
      /service[-_]?account/.test(name) || /(^|\/)\.?secrets?\//i.test(f)));
};

// Código-fonte nunca é dispensável; só o que ninguém revisa linha a linha.
const isGenerated = (f, all) =>
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|go\.sum|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|Package\.resolved|gradle\.lockfile)$/.test(f) ||
  /\.(min\.(js|css)|map|snap)$/.test(f) || /(\.pb\.go|_pb2\.py|\.g\.dart|\.generated\.[a-z]+)$/.test(f) ||
  /(^|\/)__generated__\//.test(f) || isVendored(f, all);
/** vendor/ só conta com o manifesto da ferramenta; sem ele, pode ser módulo escrito à mão. */
function isVendored(f, all) {
  const dir = f.match(/^(?:.*\/)?vendor\//)?.[0];
  return !!dir && ['modules.txt', 'autoload.php'].some((m) => all.has(dir + m));
}
/** Pelo conteúdo: um .gitattributes da própria mudança pode chamar código de binário. */
const isBinary = (buffer) => buffer.subarray(0, 8000).includes(0);
const isBinaryFile = (full) => !!fs.lstatSync(full, { throwIfNoEntry: false })?.isFile() && isBinary(fs.readFileSync(full));

const HEAD_BYTES = 64 * 1024;
const BATCH_BYTES = 32 * 1024 * 1024;
/** Quais destes arquivos eram binários em `base`. Lê em lotes limitados; de arquivo grande, só o começo. */
function binaryAt(root, base, files) {
  const spec = (f) => `${base}:./${f}`;
  const names = files.filter((f) => !f.includes('\n')); // nome com quebra de linha conta como texto
  if (!names.length) return [];
  const info = git(root, ['cat-file', '--batch-check=%(objecttype) %(objectsize)'], { input: names.map((f) => `${spec(f)}\n`).join('') }).split('\n');
  const blobs = names.map((file, i) => ({ file, size: Number(info[i]?.match(/^blob (\d+)$/)?.[1] ?? NaN) })).filter((b) => !Number.isNaN(b.size));
  const found = blobs.filter((b) => b.size > BATCH_BYTES / 8)
    .filter((b) => isBinary(spawnSync('git', ['cat-file', 'blob', spec(b.file)], { cwd: root, maxBuffer: HEAD_BYTES }).stdout || Buffer.alloc(0)));
  const lots = [];
  let room = 0;
  for (const b of blobs.filter((x) => x.size <= BATCH_BYTES / 8)) {
    if (b.size > room || !lots.length) { lots.push([]); room = BATCH_BYTES; }
    lots.at(-1).push(b);
    room -= b.size;
  }
  for (const lot of lots) {
    const r = spawnSync('git', ['cat-file', '--batch'], { cwd: root, maxBuffer: MAX_OUTPUT, input: lot.map((b) => `${spec(b.file)}\n`).join('') });
    if (r.status !== 0) throw new Error(`git cat-file falhou: ${r.error?.message || r.stderr}`);
    let at = 0;
    for (const b of lot) {
      const start = r.stdout.indexOf(10, at) + 1;
      if (isBinary(r.stdout.subarray(start, start + b.size))) found.push(b);
      at = start + b.size + 1;
    }
  }
  return found.map((b) => b.file);
}

/** Ponto de partida do diff. Com `ref` (base do PR), usa o merge-base, como o próprio PR. */
function diffBase(root, dir, meta, ref) {
  const resolve = (r) => git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${r}^{commit}`], { fails: true })?.trim();
  if (!ref) return meta.base || git(root, ['hash-object', '-t', 'tree', '--stdin'], { input: '' }).trim();
  const target = resolve(ref);
  const base = target && git(root, ['merge-base', target, 'HEAD'], { fails: true })?.trim();
  if (!base) throw new Error(`base inválida ou sem ancestral comum: ${ref}`);
  const skips = (what) => new Error(`a base ${ref} já contém ${what} desta run; ficaria fora da revisão`);
  for (const sha of taskList(dir).flatMap((t) => asList(t.commits)).map((c) => text(c?.sha)).filter(Boolean))
    if (resolve(sha) && git(root, ['merge-base', '--is-ancestor', resolve(sha), base], { fails: true }) !== null) throw skips(`o commit ${sha}`);
  // Base no meio da própria branch, que nenhuma outra branch contém, pula commits mesmo sem registro nas tasks.
  const own = meta.base ? git(root, ['rev-list', '--first-parent', `${meta.base}..HEAD`], { fails: true }) : null;
  if (own?.split('\n').includes(base)) {
    const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    const others = git(root, ['for-each-ref', '--format=%(refname)', '--contains', base, 'refs/heads', 'refs/remotes'])
      .split('\n').filter((r) => r && r !== `refs/heads/${branch}` && !(r.startsWith('refs/remotes/') && r.endsWith(`/${branch}`)));
    if (!others.length) throw skips('commits');
  }
  return base;
}

export const BASELINE = 'baseline.json';
const fileHashes = (root, files) => Object.fromEntries(files.map((f) => {
  const full = path.join(root, f);
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });
  const body = stat?.isSymbolicLink() ? fs.readlinkSync(full) : stat?.isFile() ? fs.readFileSync(full) : '';
  return [f, createHash('sha256').update(body).digest('hex')];
}));
/** Projeto sem Git: o retrato do início da run é o que permite saber depois o que mudou. */
export function saveBaseline(root, dir) {
  if (git(root, ['rev-parse', '--git-dir'], { fails: true }) !== null) return;
  writeJson(path.join(dir, BASELINE), { files: fileHashes(root, productFiles(root, dir)) });
}

function scopeOf(root, dir, meta, ref) {
  if (git(root, ['rev-parse', '--git-dir'], { fails: true }) === null) {
    if (ref) throw new Error('--base exige Git');
    const all = productFiles(root, dir);
    const binaryOf = (files) => files.filter((f) => isBinaryFile(path.join(root, f)));
    const before = readJson(path.join(dir, BASELINE), null)?.files;
    if (before) {
      const now = fileHashes(root, all);
      const files = [...new Set([...Object.keys(before), ...all])].filter((f) => before[f] !== now[f]).sort();
      return { base: null, head: null, files, removed: files.filter((f) => !(f in now)), patch: null, binary: binaryOf(files) };
    }
    // Run aberta antes do retrato inicial: a lista das tasks só vale se todas declararam arquivos que existem; senão, tudo.
    const tasks = taskList(dir).map((t) => ({ id: t.id, files: asList(t.files).map((f) => path.normalize(String(f))) }));
    const bad = tasks.filter((t) => !t.files.length || !t.files.every((f) => all.includes(f)));
    const known = tasks.length > 0 && !bad.length;
    const files = known ? [...new Set(tasks.flatMap((t) => t.files))].sort() : all;
    return {
      base: null, head: null, files, patch: null, binary: binaryOf(files),
      warning: known ? null : `sem Git, sem retrato inicial e sem files válidos nas tasks (${some(bad.map((t) => String(t.id))) || 'nenhuma task'}): a revisão cobre o projeto inteiro`,
    };
  }
  const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], { fails: true })?.trim();
  if (!head) throw new Error('commite antes da revisão final: o repositório ainda não tem commit');
  const dirty = [
    ...split(git(root, ['diff', '--name-only', '-z', ...DIFF, 'HEAD', '--'])),
    ...split(git(root, ['ls-files', '-z', '--others', '--exclude-standard'])),
  ].filter((f) => !isExcluded(f));
  if (dirty.length) throw new Error(`commite antes da revisão final: ${dirty.slice(0, 5).join(', ')}`);
  const base = diffBase(root, dir, meta, ref);
  const files = split(git(root, ['diff', '--name-only', '-z', ...DIFF, base, 'HEAD', '--'])).filter((f) => !isExcluded(f)).sort();
  const exists = (f) => !!fs.lstatSync(path.join(root, f), { throwIfNoEntry: false });
  const inDiff = new Set(files);
  // Gerado e apagado (um vendor/ inteiro, por exemplo) fica só na lista, fora do patch.
  const dropped = files.filter((f) => !exists(f) && isGenerated(f, inDiff));
  const gone = files.filter((f) => !exists(f) && !dropped.includes(f));
  const binary = [...files.filter((f) => isBinaryFile(path.join(root, f))), ...binaryAt(root, base, gone)];
  return {
    base, head,
    files,
    binary,
    removed: dropped,
    patch: (omit) => git(root, ['diff', '--text', ...DIFF, base, 'HEAD', '--', '.', ':(exclude)docs/impl/make-me-happy', ...[...omit, ...binary, ...dropped].map((f) => `:(exclude,literal)${f}`)]),
  };
}

/** Fixa o escopo no pack e monta a cópia do código, sem .git, ignorados, links nem arquivos de segredo. */
export function prepareReview(dir, { base: ref, response } = {}) {
  const meta = readJson(path.join(dir, 'run-meta.json'), {});
  const root = meta.repo_root;
  if (!meta.final_reviewer) throw new Error(authorized(null));
  const evidence = captureEvidence(dir);
  const { base, head, files, binary, patch, removed = [], warning = null } = scopeOf(root, dir, meta, ref);
  if (!files.length) throw new Error('nenhum arquivo do produto mudou desde a base; confira --base');
  const product = productFiles(root, dir);
  const omitted = [...new Set([...product, ...files])].filter(isSecretFile).sort();
  const present = new Set(product);
  const withRemoved = new Set([...product, ...files]);
  // O manifesto apagado só vale para a pasta apagada com ele: código que ficou em vendor/ se revisa.
  const generated = (f) => isGenerated(f, present.has(f) ? present : withRemoved);
  const skippable = files.filter((f) => omitted.includes(f) || binary.includes(f) || removed.includes(f) || generated(f));

  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-final-review-'));
  for (const f of product) {
    const from = path.join(root, f);
    if (omitted.includes(f) || !fs.lstatSync(from, { throwIfNoEntry: false })?.isFile()) continue;
    const to = path.join(dest, 'repo', f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  if (patch) fs.writeFileSync(path.join(dest, 'diff.patch'), patch(omitted));
  const spec = meta.spec && path.resolve(root, meta.spec);
  if (spec && fs.existsSync(spec)) fs.copyFileSync(spec, path.join(dest, 'spec.md'));
  const tasks = taskList(dir).map(({ id, title, description, acceptance, refs }) => ({ id, title, description, acceptance, refs }));
  writeJson(path.join(dest, 'scope.json'), { files, skippable, omitted, removed, tasks });
  const previous = readJson(path.join(dir, FINAL), null);
  if (previous) writeJson(path.join(dest, 'previous.json'), { round: previous.round, verdict: previous.verdict, findings: previous.findings });
  if (response) fs.copyFileSync(path.resolve(response), path.join(dest, 'response.md'));
  fs.copyFileSync(new URL('../agents/final-reviewer.md', import.meta.url), path.join(dest, 'instructions.md'));

  withPackLock(dir, () => writeJson(path.join(dir, SCOPE), attachEvidence(dir, { base, head, files, skippable, omitted }, evidence)), PACK_LOCK_WAIT_MS);
  return { dir: dest, reviewer: meta.final_reviewer, base, head, files, skippable, omitted, removed, ...(warning && { warning }) };
}

// ---------- resposta ----------

export function parseReply(reply) {
  const body = String(reply).trim();
  const fenced = body.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  for (const candidate of [body, fenced?.[1], body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)])
    try {
      const doc = JSON.parse(candidate);
      if (doc && typeof doc === 'object' && !Array.isArray(doc)) return doc;
    } catch { /* tenta o próximo formato */ }
  throw new Error('a resposta do revisor não é um objeto JSON; peça de novo, sem reescrever por ele');
}

const settled = (f, withdrawn) =>
  f.status === 'fixed' ||
  (f.status === 'wontfix' && !['high', 'critical'].includes(f.severity)) ||
  (withdrawn && f.status === 'withdrawn' && !!text(f.reason));

/**
 * Achados bem formados, sem ID repetido e resolvidos; high/critical só se corrigido.
 * `withdrawn` (só na revisão final): o próprio revisor retirou o achado, com motivo.
 */
export function resolvedFindings(doc, { withdrawn = false } = {}) {
  const list = doc?.findings;
  return Array.isArray(list) && new Set(list.map((f) => f?.id)).size === list.length &&
    list.every((f) => f && text(f.id) && SEVERITIES.includes(f.severity) && settled(f, withdrawn));
}

function checkReply(reply) {
  const problems = [];
  if (!['APPROVE', 'REJECT'].includes(reply.verdict)) problems.push('verdict deve ser APPROVE ou REJECT');
  for (const key of ['findings', 'files_reviewed']) if (!Array.isArray(reply[key])) problems.push(`${key} deve ser uma lista`);
  const ids = new Set();
  for (const f of asList(reply.findings)) {
    const id = typeof f?.id === 'string' ? f.id.trim() : '';
    if (!id) problems.push('achado sem id em texto');
    else if (ids.has(id)) problems.push(`id repetido: ${id}`);
    ids.add(id);
    if (!SEVERITIES.includes(f?.severity)) problems.push(`${id || '?'}: severity inválida`);
    if (!text(f?.title)) problems.push(`${id || '?'}: sem title`);
    if (!['open', 'fixed', 'wontfix', 'withdrawn', undefined].includes(f?.status)) problems.push(`${id || '?'}: status inválido`);
    if (f?.status === 'withdrawn' && !text(f.reason)) problems.push(`${id}: withdrawn exige reason`);
  }
  if (problems.length) throw new Error(`resposta recusada, peça de novo ao revisor: ${problems.join('; ')}`);
}

/** Liga a revisão ao escopo que o revisor recebeu: um prepare sobre outro código exige outro record. */
export const scopeId = ({ base, files, skippable, evidence }) =>
  digest({ base: base ?? null, files, skippable, source: evidence?.source_hash, input: evidence?.input_hash });

function unread(scope, doc) {
  const read = new Set(asList(doc.files_reviewed));
  const skipped = new Set(asList(doc.files_skipped).filter((s) => s?.file && text(s.reason)).map((s) => s.file));
  return scope.files.filter((f) => !read.has(f) && !(skipped.has(f) && scope.skippable.includes(f)));
}
const some = (files) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? '…' : ''}`;

/** Grava a resposta como nova rodada, já carimbada. Achado anterior não citado continua como estava. */
export function recordReview(dir, reply, { agent, llm, fallbackReason = '' }) {
  if (!text(agent) || !llmFamily(llm)) throw new Error('--agent e --llm são obrigatórios; em --llm, informe o modelo, não só a ferramenta (desconhecido: fornecedor/modelo)');
  checkReply(reply);
  return withPackLock(dir, () => {
    const scope = readJson(path.join(dir, SCOPE), null);
    if (!scope) throw new Error('execute prepare antes de record');
    if (!validEvidence(scope, scope.evidence)) throw new Error('final-scope.json foi alterado; execute prepare de novo');
    const choice = readJson(path.join(dir, 'run-meta.json'), {}).final_reviewer;
    const refused = authorized(choice, llm);
    if (refused) throw new Error(refused);
    const previous = readJson(path.join(dir, FINAL), null);
    const round = (previous?.round || 0) + 1;
    const reviewer = { agent: text(agent), llm: text(llm) };
    const given = reply.findings.map((f) => ({ round, status: 'open', ...f, id: f.id.trim() }));
    // Achado grave aberto não some por rebaixamento nem por reuso do ID em outra rodada.
    const serious = (f) => ['high', 'critical'].includes(f?.severity);
    const lowered = given.filter((f) => {
      const old = asList(previous?.findings).find((p) => p.id === f.id);
      return old && serious(old) && !settled(old, true) && !serious(f) && !['fixed', 'withdrawn'].includes(f.status);
    });
    if (lowered.length) throw new Error(`achado grave rebaixado: ${some(lowered.map((f) => f.id))}. Peça fixed, ou withdrawn com motivo; assunto novo leva ID novo`);
    const words = (s) => text(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const reused = given.filter((f) => {
      const old = asList(previous?.findings).find((p) => p.id === f.id);
      return old && !settled(old, true) && words(old.title) !== words(f.title);
    });
    if (reused.length) throw new Error(`ID de achado aberto com outro título: ${some(reused.map((f) => f.id))}. Peça ao revisor o título anterior sem mudança; assunto novo leva ID novo`);
    const findings = [...given, ...asList(previous?.findings).filter((old) => !given.some((f) => f.id === old.id))];
    const open = findings.filter((f) => !settled(f, true)).map((f) => f.id);
    if (reply.verdict === 'APPROVE' && open.length) throw new Error(`APPROVE com achado sem solução: ${some(open)}. Peça ao revisor a situação de cada um`);
    if (reply.verdict === 'REJECT' && !open.length) throw new Error('REJECT sem achado aberto: peça ao revisor o motivo em findings');
    const missed = unread(scope, reply);
    if (missed.length) throw new Error(`revisão incompleta, ${missed.length} arquivo(s) sem leitura: ${some(missed)}. Peça ao revisor que os leia`);
    const reason = text(fallbackReason) || (choice.agent_only ? choice.reason : '');
    const summary = text(reply.summary);
    const doc = attachEvidence(dir, {
      axis: 'final', verdict: reply.verdict, round, summary, reviewer, ...(reason && { fallback_reason: reason }),
      scope_id: scopeId(scope), findings, files_reviewed: reply.files_reviewed, files_skipped: asList(reply.files_skipped),
      rounds: [...asList(previous?.rounds), { round, verdict: reply.verdict, at: new Date().toISOString(), summary, reviewer, findings: given }],
    }, scope.evidence);
    writeJson(path.join(dir, FINAL), doc);
    atomicWrite(path.join(dir, 'reviews/final.md'), [
      '# Revisão final independente', '', `${reviewer.agent} · ${reviewer.llm} · rodada ${round}`, '', summary, '',
      ...findings.map((f) => `- **${f.id}** (${f.severity}, ${f.status}) ${f.title}${f.file ? ` — \`${f.file}${f.line ? `:${f.line}` : ''}\`` : ''}`),
      '', `VERDICT: ${doc.verdict}`, '',
    ].join('\n'));
    return doc;
  }, PACK_LOCK_WAIT_MS);
}

// ---------- gate ----------

/** Situação do gate. `current` é a evidência do código atual. */
export function finalReviewStatus(dir, current) {
  const doc = readJson(path.join(dir, FINAL), null);
  const scope = readJson(path.join(dir, SCOPE), null);
  const { authors, missing } = runAuthors(dir);
  const status = { ok: false, present: !!doc, mode: null, reviewer: doc?.reviewer || null, authors, reasons: [] };
  const fail = (reason) => reason && status.reasons.push(reason);
  if (missing.length) fail(`sem authors válido (agent e modelo em llm): ${some(missing)}`);
  if (!doc) {
    fail(`revisão final independente não executada: ${FINAL} ausente`);
    return status;
  }
  const who = independence(doc.reviewer, authors);
  status.mode = who.mode;
  fail(who.reason);
  if (isOracle(dir, doc.reviewer?.agent)) fail('o Oráculo conduz a run e não pode fazer a revisão final');
  fail(authorized(readJson(path.join(dir, 'run-meta.json'), {}).final_reviewer, doc.reviewer?.llm));
  if (who.mode === 'other-agent' && !text(doc.fallback_reason))
    fail('revisor do mesmo LLM de um autor: registre em fallback_reason por que outro LLM não revisou');
  if (doc.axis !== 'final' || doc.verdict !== 'APPROVE') fail(`veredito da revisão final: ${doc.verdict || 'ausente'}`);
  if (!resolvedFindings(doc, { withdrawn: true })) fail('revisão final com achado aberto ou malformado');
  if (!validEvidence(doc, current) || !validEvidence(scope, current) || doc.scope_id !== scopeId(scope)) fail('revisão final sem carimbo ou anterior à última alteração');
  const missed = scope ? unread(scope, doc) : [];
  if (!asList(scope?.files).length || missed.length) fail(`revisão final incompleta: ${some(missed) || 'escopo ausente'}`);
  status.ok = status.reasons.length === 0;
  return status;
}

/** Pack selado: só mostra quem revisou; o selo já garante o conteúdo. null = anterior à 1.15. */
export function finalReviewHistory(dir) {
  const doc = readJson(path.join(dir, FINAL), null);
  if (!doc) return null;
  const { authors } = runAuthors(dir);
  return { ok: true, present: true, mode: independence(doc.reviewer, authors).mode, reviewer: doc.reviewer || null, authors, reasons: [] };
}

if (path.basename(process.argv[1] || '') === 'final-review.mjs') {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i < 0 ? fallback : (process.argv[i + 1] ?? fallback);
  };
  const dir = path.resolve(arg('dir', '.'));
  const commands = {
    detect: () => ({ installed: detectClis() }),
    choose: () => chooseReviewer(dir, { host: arg('host'), llm: arg('llm'), agentOnly: process.argv.includes('--agent-only'), reason: arg('reason') }),
    prepare: () => prepareReview(dir, { base: arg('base'), response: arg('response') }),
    record: () => recordReview(dir, parseReply(fs.readFileSync(path.resolve(arg('reply', '')), 'utf8')), {
      agent: arg('agent'), llm: arg('llm'), fallbackReason: arg('fallback-reason'),
    }),
    check: () => finalReviewStatus(dir, captureEvidence(dir)),
  };
  try {
    const run = commands[process.argv[2]];
    if (!run) throw new Error(`usage: final-review.mjs ${Object.keys(commands).join('|')}`);
    const result = run();
    const event = {
      choose: () => ({ kind: 'review', state: 'info', text: `Revisão final combinada com ${result.agent_only ? 'outro agente' : result.llm}`, detail: result.reason }),
      prepare: () => ({ kind: 'review', state: 'started', id: 'final', text: `Revisão final começou: ${result.files.length} arquivo(s)`, by: result.reviewer.llm }),
      record: () => ({ ...resultEvent('reviews/final.json', result), by: result.reviewer.agent }),
    }[process.argv[2]];
    if (event) publishEvent(dir, event);
    console.log(JSON.stringify(result, null, 2));
    if (process.argv[2] === 'check' && !result.ok) process.exit(1);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
