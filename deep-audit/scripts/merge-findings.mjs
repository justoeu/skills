#!/usr/bin/env node
/**
 * merge-findings.mjs — junta agent-*.json → FINDINGS.json (fonte de verdade).
 *
 *   node merge-findings.mjs --dir <pack> [--mode delta|full]
 *
 * - Lê todo `agent-*.json` do pack (array ou {findings:[]} ou {verified:[]}).
 * - Normaliza para o schema canônico (lib-findings.mjs).
 * - Dedupe por (path, line, lente, categoria) mantendo a maior severidade e
 *   preferindo o achado verificado por painel.
 * - Atribui ids estáveis `<LENTE>-<AGT>-HASH`.
 * - **Preserva desfechos de uma rodada anterior** no mesmo pack: um `resolvido`
 *   com teste, um `refutado` com evidência e um `aceito` completo sobrevivem ao
 *   re-merge; qualquer rótulo inválido é rebaixado para `aberto`.
 * - Calcula `blocks_pr`.
 */
import fs from 'node:fs';
import { acquireLock, readJson, writeJson, findingsArray, findingHash, identity, stableId, metaFor, hash, fileHash } from './pack-state.mjs';
import path from 'node:path';
import {
  AGENTS,
  SEV_RANK,
  CONF_RANK,
  auditLabel,
  cliArg,
  dedupeKey,
  redactSecrets,
  secretValues,
  REDACTED,
  idPrefix,
  normalizeFinding,
  normalizeLens,
  normalizeStatus,
  nowStamp,
} from './lib-findings.mjs';

const dir = cliArg('dir');
const mode = cliArg('mode', 'delta');
if (!dir) {
  console.error('Uso: node merge-findings.mjs --dir <pack> [--mode delta|full]');
  process.exit(1);
}

const release = acquireLock(dir);
metaFor(dir);
const findingsPath = path.join(dir, 'FINDINGS.json');

function loadJson(p) { return fs.existsSync(p) ? readJson(p) : null; }

function loadAgentFiles() {
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^agent-.*\.json$/i.test(f))
    .sort();
  const all = [];
  const sources = [];
  for (const f of files) {
    const bytes = fs.readFileSync(path.join(dir, f));
    const doc = JSON.parse(bytes.toString('utf8'));
    const arr = findingsArray(doc, f);
    sources.push({ file: f, count: arr.length, hash: hash(bytes) });
    for (const item of arr) {
      if (item && typeof item === 'object' && (item.title || item.path)) {
        all.push({ ...item, _src: f });
      }
    }
  }
  return { all, sources };
}

const { all: raw, sources } = loadAgentFiles();

/** O que faz de um item fundido o mesmo item na rodada seguinte. */
const signature = (f) => JSON.stringify([f.title, f.evidence ?? '', f.severity]);

// ---- dedupe -----------------------------------------------------------------
const byKey = new Map();
const absorbed = new Map();
const leaking = new Set();
const valuesByKey = new Map();
for (const item of raw) {
  if (JSON.stringify(redactSecrets(item)) !== JSON.stringify(item)) leaking.add(item._src);
  const f = normalizeFinding(item);
  const k = dedupeKey(f);
  valuesByKey.set(k, [...(valuesByKey.get(k) || []), ...secretValues(item)]);
  const prev = byKey.get(k);
  if (!prev) {
    byKey.set(k, f);
    continue;
  }
  const sevBetter = (SEV_RANK[f.severity] ?? 9) < (SEV_RANK[prev.severity] ?? 9);
  const panelBetter =
    f.severity === prev.severity && f.verification === 'panel' && prev.verification !== 'panel';
  const confBetter =
    f.severity === prev.severity &&
    f.verification === prev.verification &&
    (CONF_RANK[f.confidence] ?? 0) > (CONF_RANK[prev.confidence] ?? 0);
  const tied = f.severity === prev.severity && f.verification === prev.verification && f.confidence === prev.confidence;
  // Empate: decide o texto, e não a ordem em que os agentes foram lidos.
  const better = sevBetter || panelBetter || confBetter || (tied && signature(f) < signature(prev));
  if (better) byKey.set(k, { ...prev, ...f });
  const lost = better ? prev : f;
  absorbed.set(k, [...(absorbed.get(k) || []), { agent: lost.agent, title: lost.title, severity: lost.severity, evidence: lost.evidence }]);
}
// Nada some calado: o achado mantido lista o que foi fundido nele.
for (const [k, f] of byKey) {
  if (absorbed.has(k)) f.merged_from = absorbed.get(k);
  else delete f.merged_from;
}

// Um achado pode citar o valor que só o outro, fundido com ele, mostrou como segredo.
const merged = [...byKey].map(([k, f]) => (absorbed.has(k) ? redactSecrets(f, valuesByKey.get(k)) : f));

// ---- desfechos preservados da rodada anterior --------------------------------
const previous = (Array.isArray(loadJson(findingsPath)) ? loadJson(findingsPath) : []).map((p) => redactSecrets(p));
const prevById = new Map();
const prevByKey = new Map();
for (const p of previous) {
  if (p.id) prevById.set(p.id, p);
  prevByKey.set(dedupeKey(p), [...(prevByKey.get(dedupeKey(p)) || []), p]);
}

const CARRY = [
  'status',
  'resolved_test',
  'resolved_at',
  'resolved_note',
  'refuted_by',
  'refuted_at',
  'accept',
  'accepted_at',
  'label_audit',
  'progress',
  'owner',
  'review',
  'in_progress',
  'disposition_evidence',
];

const reopened = [];
const summaryOf = ({ agent, title, severity, evidence }) => ({ agent, title, severity, evidence });
for (const f of merged) {
  const priors = prevByKey.get(dedupeKey(f)) || [];
  const [prev] = priors;
  f.id = stableId(f);
  const now = [f, ...(f.merged_from || [])].map(signature);
  // Mais itens do que antes, mesmo de texto igual: há defeito novo fundido aqui, e ele não herda o desfecho.
  const left = priors.flatMap((p) => [p, ...(p.merged_from || [])]).map(signature);
  const grew = now.some((s) => { const i = left.indexOf(s); if (i >= 0) left.splice(i, 1); return i < 0; });
  // Antigos que passaram a ter a mesma identidade continuam citados se o agente não os repetiu.
  const quoted = [...(priors.length > 1 ? priors : []), ...priors.flatMap((p) => (p.merged_from || []).filter((m) => m.detector_missing))]
    .filter((p) => !now.includes(signature(p))).map((p) => ({ ...summaryOf(p), detector_missing: true }));
  if (quoted.length) f.merged_from = [...(f.merged_from || []), ...quoted];
  if (priors.length !== 1 || grew || findingHash(prev) !== findingHash(f)) {
    f.status = 'open';
    if (priors.some((p) => normalizeStatus(p.status) !== 'open')) reopened.push(f.id);
    continue;
  }
  for (const key of CARRY) {
    if (prev[key] != null) f[key] = prev[key];
  }
  f.status = normalizeStatus(f.status);
}
if (reopened.length)
  console.error(`  ⚠ ${reopened.length} achado(s) encerrado(s) reaberto(s), porque o conteúdo mudou ou há item novo fundido neles: ${reopened.join(', ')}`);

// Missing producer output cannot silently erase a previously known finding.
const identities = new Set(merged.map(identity));
const kept = new Map();
for (const prior of previous) {
  const key = identity(prior);
  if (identities.has(key)) continue;
  const same = kept.get(key);
  // Dois achados antigos que a limpeza deixou com a mesma identidade: um registro só, aberto, que cita o outro.
  if (same) {
    same.status = 'open';
    same.merged_from = [...(same.merged_from || []), { ...summaryOf(prior), detector_missing: true }];
    continue;
  }
  const missing = { ...prior, detector_missing: true };
  kept.set(key, missing);
  merged.push(missing);
}
for (const f of merged) f.id = stableId(f);
if (new Set(merged.map(f => f.id)).size !== merged.length) throw new Error('colisão de identidade: consolidação recusada');

// ---- política blocks_pr + auditoria de rótulo -------------------------------
const labelErrors = [];
for (const f of merged) {
  const highImpact = f.severity === 'CRITICAL' || f.severity === 'HIGH';
  const panel = f.verification === 'panel';

  let blocks = Boolean(highImpact && f.confidence === 'high');
  if (normalizeLens(f) === 'security' && panel) {
    if (f.severity === 'CRITICAL') blocks = true;
    else if (f.severity === 'HIGH' && f.confidence === 'high') blocks = true;
    else if (f.severity === 'HIGH' && mode === 'full' && f.confidence === 'medium') blocks = true;
  }
  if (['nplus1', 'race', 'memleak', 'backpressure', 'classic_bugs'].includes(normalizeLens(f))) {
    if (highImpact && f.confidence === 'high') blocks = true;
  }
  if (normalizeLens(f) === 'deps') blocks = false; // freshness nunca bloqueia PR
  if (normalizeStatus(f.status) !== 'open') blocks = false;
  f.blocks_pr = blocks;

  const { errors } = auditLabel(f, { fix: true });
  labelErrors.push(...errors);
}

merged.sort(
  (a, b) =>
    (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9) ||
    String(a.id).localeCompare(String(b.id)),
);

for (const source of sources) if (fileHash(path.join(dir, source.file)) !== source.hash) throw new Error('produtor mudou durante a consolidação; tente novamente');
writeJson(findingsPath, merged);

const metaPath = path.join(dir, 'run-meta.json');
const meta = metaFor(dir);
meta.merge_inputs_hash = hash(sources.map(s => [s.file, s.hash]));
meta.merged_at = nowStamp();
meta.agent_sources = sources;
meta.raw_findings = raw.length;
meta.unique_findings = merged.length;
writeJson(metaPath, meta);
release();

const roster = [...new Set(merged.map((f) => f.agent))]
  .map((a) => `${AGENTS[a]?.emoji || '•'} ${a}`)
  .join(' · ');

console.log(
  `merge-findings: ${raw.length} cru → ${merged.length} único (${sources.length} agentes) → ${findingsPath}`,
);
if (roster) console.log(`  roster: ${roster}`);
const spot = (f) => [f.path, normalizeLens(f), f.category || f.classic_pattern || ''].join('::');
for (const f of merged.filter((x) => x.detector_missing && !Number(x.line))) {
  const twins = merged.filter((x) => !x.detector_missing && !Number(x.line) && spot(x) === spot(f)).map((x) => x.id);
  if (twins.length) console.warn(`  ⚠ ${f.id} não reapareceu; pode ser o mesmo defeito com outro título: ${twins.join(', ')}`);
}
const reworded = merged.filter((f) => f.merged_from?.some((m) => m.title !== f.title || m.title?.includes(REDACTED)));
if (reworded.length) console.warn(`  ⚠ ${reworded.length} achado(s) reuniram títulos diferentes; confira merged_from: ${reworded.map((f) => f.id).join(', ')}`);
if (leaking.size) console.warn(`  ⚠ valor de segredo em ${[...leaking].join(', ')}: omitido do FINDINGS, mas ainda no arquivo do agente. Remova-o de lá`);
for (const e of labelErrors) console.warn(`  ⚠ rótulo rebaixado — ${e}`);
