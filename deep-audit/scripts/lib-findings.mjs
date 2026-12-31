/**
 * lib-findings.mjs — schema canônico do deep-audit (ultra-deep).
 *
 * Fonte única da verdade para: lentes, agentes, severidade, DESFECHO
 * (open | resolved | refuted | accepted) e as regras que o código — não o
 * modelo — precisa garantir:
 *
 *   1. `resolved` exige o teste red→green que prova a correção.
 *   2. `accepted` exige os 4 campos (o quê · consequência · reabre-se-quando ·
 *      quem ratificou) e um subtipo válido.
 *   3. HIGH/CRITICAL nunca podem ser `accepted`.
 *   4. `refuted` exige a evidência que derruba a premissa.
 *
 * `refuted` (não existe defeito) e `accepted` (existe, risco assumido) são
 * contados separadamente em todo lugar. Somá-los é mentir sobre a postura de
 * risco do projeto.
 */

export const LENSES = [
  'architecture',
  'quality',
  'complexity',
  'duplication',
  'verbosity',
  'best_practices',
  'security',
  'performance',
  'nplus1',
  'race',
  'memleak',
  'backpressure',
  'tests',
  'deps',
  'classic_bugs',
];

export const LENS_LABEL = {
  architecture: 'Arquitetura',
  quality: 'Qualidade',
  complexity: 'Complexidade',
  duplication: 'Duplicação',
  verbosity: 'Verbosidade',
  best_practices: 'Boas práticas',
  security: 'Segurança',
  performance: 'Performance',
  nplus1: 'N+1',
  race: 'Race',
  memleak: 'Memory leak',
  backpressure: 'Backpressure',
  tests: 'Testes',
  deps: 'Dependências',
  classic_bugs: 'Bugs clássicos',
};

export const LENS_PREFIX = {
  architecture: 'ARCH',
  quality: 'CQ',
  complexity: 'CPX',
  duplication: 'DUP',
  verbosity: 'VERB',
  best_practices: 'BEST',
  security: 'SEC',
  performance: 'PERF',
  nplus1: 'N1',
  race: 'RACE',
  memleak: 'LEAK',
  backpressure: 'BP',
  tests: 'TEST',
  deps: 'DEP',
  classic_bugs: 'BUG',
};

/** Roster: nome do agente → { code, lens, emoji, color, blurb } */
export const AGENTS = {
  Atlas: { code: 'ATL', lens: 'architecture', emoji: '🏛️', color: '#6366f1', blurb: 'Arquitetura limpa / camadas' },
  Aurora: { code: 'AUR', lens: 'quality', emoji: '🌅', color: '#84cc16', blurb: 'Dirty code / erro engolido / código morto' },
  Dédalo: { code: 'DED', lens: 'complexity', emoji: '🌀', color: '#10b981', blurb: 'Complexidade ciclomática / cognitiva' },
  Eco: { code: 'ECO', lens: 'duplication', emoji: '🪞', color: '#f43f5e', blurb: 'Código duplicado / clones divergentes' },
  Lacônio: { code: 'LAC', lens: 'verbosity', emoji: '✂️', color: '#71717a', blurb: 'Verbosidade / cerimônia / boilerplate' },
  Atena: { code: 'ATE', lens: 'best_practices', emoji: '🦉', color: '#3b82f6', blurb: 'Boas práticas / idiomas / patterns por linguagem' },
  Cérbero: { code: 'CER', lens: 'security', emoji: '🛡️', color: '#ef4444', blurb: 'Segurança / authz (fast | deep panel)' },
  Fluxo: { code: 'FLU', lens: 'performance', emoji: '⚡', color: '#f59e0b', blurb: 'Hot paths / I/O / re-render' },
  Enxame: { code: 'ENX', lens: 'nplus1', emoji: '🐝', color: '#eab308', blurb: 'N+1 backend e frontend' },
  Cronos: { code: 'CRO', lens: 'race', emoji: '⏱️', color: '#8b5cf6', blurb: 'Race conditions / CAS / PBT' },
  Fantasma: { code: 'FAN', lens: 'memleak', emoji: '👻', color: '#06b6d4', blurb: 'Memory leaks / retenção' },
  Represa: { code: 'REP', lens: 'backpressure', emoji: '🚧', color: '#0ea5e9', blurb: 'Backpressure / exaustão de recursos' },
  Argus: { code: 'ARG', lens: 'tests', emoji: '👁️', color: '#14b8a6', blurb: 'Qualidade de testes / falso-verde' },
  Prisma: { code: 'PRI', lens: 'deps', emoji: '💎', color: '#ec4899', blurb: 'Deps / CVE / latest stable' },
  Artemis: { code: 'ART', lens: 'classic_bugs', emoji: '🏹', color: '#f97316', blurb: 'Caça-bugs / correção clássica' },
  Cético: { code: 'CET', lens: 'quality', emoji: '🧐', color: '#94a3b8', blurb: 'Verificação adversarial' },
  Maestro: { code: 'MAE', lens: 'quality', emoji: '🎼', color: '#a855f7', blurb: 'Orquestração / consolidação' },
};

/** Aliases (roster em inglês da skill de origem e ids de subagente). */
export const AGENT_ALIAS = {
  Sentinel: 'Cérbero',
  sentinel: 'Cérbero',
  'cerbero-seguranca': 'Cérbero',
  Cerbero: 'Cérbero',
  Nexus: 'Fluxo',
  'fluxo-performance': 'Fluxo',
  'enxame-nplus1': 'Enxame',
  Hermes: 'Cronos',
  'cronos-race': 'Cronos',
  Hydra: 'Fantasma',
  'fantasma-memleak': 'Fantasma',
  'represa-backpressure': 'Represa',
  Forge: 'Aurora',
  'aurora-qualidade': 'Aurora',
  Prism: 'Prisma',
  'prisma-dependencias': 'Prisma',
  'argus-testes': 'Argus',
  'atlas-arquitetura': 'Atlas',
  'artemis-caca-bugs': 'Artemis',
  Oracle: 'Maestro',
  'maestro-deep-audit': 'Maestro',
  'cetico-verificador': 'Cético',
  Cetico: 'Cético',
  'dedalo-complexidade': 'Dédalo',
  Dedalo: 'Dédalo',
  'eco-duplicacao': 'Eco',
  'laconio-verbosidade': 'Lacônio',
  Laconio: 'Lacônio',
  'atena-boas-praticas': 'Atena',
};

export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
export const SEV_RANK = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };
export const SEV_COLOR = {
  CRITICAL: '#7f1d1d',
  HIGH: '#dc2626',
  MEDIUM: '#d97706',
  LOW: '#64748b',
  INFO: '#475569',
};

export const CONFIDENCES = ['low', 'medium', 'high'];
export const CONF_RANK = { low: 1, medium: 2, high: 3 };

/** Desfechos — ortogonais à severidade. */
export const STATUSES = ['open', 'resolved', 'refuted', 'accepted'];
export const STATUS_LABEL = {
  open: 'aberto',
  resolved: 'resolvido',
  refuted: 'refutado',
  accepted: 'aceito',
};
export const STATUS_COLOR = {
  open: '#ca8a04',
  resolved: '#16a34a',
  refuted: '#0891b2',
  accepted: '#7c3aed',
};

export const ACCEPT_TYPES = [
  'trade-off',
  'intencional',
  'fora-do-modelo-de-ameaca',
  'sem-correcao-disponivel',
  'divida-cosmetica',
];

export function normalizeAgent(name) {
  const raw = String(name || '').trim();
  if (!raw) return 'Maestro';
  if (AGENTS[raw]) return raw;
  if (AGENT_ALIAS[raw]) return AGENT_ALIAS[raw];
  const lower = raw.toLowerCase();
  for (const key of Object.keys(AGENTS)) {
    if (key.toLowerCase() === lower) return key;
  }
  for (const [alias, target] of Object.entries(AGENT_ALIAS)) {
    if (alias.toLowerCase() === lower) return target;
  }
  return raw; // agente desconhecido: preserva o nome, não inventa
}

export function normalizeLens(f) {
  const raw = String(f.lens || f.domain || '').toLowerCase().replace(/[\s-]+/g, '_');
  const direct = {
    architecture: 'architecture',
    arquitetura: 'architecture',
    code_quality: 'quality',
    quality: 'quality',
    qualidade: 'quality',
    complexity: 'complexity',
    complexidade: 'complexity',
    cyclomatic_complexity: 'complexity',
    cognitive_complexity: 'complexity',
    duplication: 'duplication',
    duplicacao: 'duplication',
    duplicate_code: 'duplication',
    dup: 'duplication',
    clones: 'duplication',
    verbosity: 'verbosity',
    verbosidade: 'verbosity',
    verbose_code: 'verbosity',
    ceremony: 'verbosity',
    best_practices: 'best_practices',
    boas_praticas: 'best_practices',
    idioms: 'best_practices',
    idiomatic: 'best_practices',
    design_patterns: 'best_practices',
    clean_code: 'best_practices',
    clean_arch: 'best_practices',
    security: 'security',
    seguranca: 'security',
    performance: 'performance',
    n1_performance: 'performance',
    n1: 'nplus1',
    nplus1: 'nplus1',
    n_plus_1: 'nplus1',
    race: 'race',
    resources: 'memleak',
    leak: 'memleak',
    memleak: 'memleak',
    memory_leak: 'memleak',
    backpressure: 'backpressure',
    test_quality: 'tests',
    tests: 'tests',
    testes: 'tests',
    deps: 'deps',
    dependencies: 'deps',
    deps_best_practices: 'deps',
    classic_bug: 'classic_bugs',
    classic_bugs: 'classic_bugs',
  };
  if (direct[raw]) return direct[raw];
  const agent = normalizeAgent(f.agent);
  return AGENTS[agent]?.lens || 'quality';
}

export function normalizeSeverity(s) {
  const u = String(s || 'MEDIUM').toUpperCase();
  return SEVERITIES.includes(u) ? u : 'MEDIUM';
}

export function normalizeConfidence(c) {
  const l = String(c || 'medium').toLowerCase();
  return CONFIDENCES.includes(l) ? l : 'medium';
}

/** Aceita OPEN/DONE (schema legado) e open/resolved/refuted/accepted. */
export function normalizeStatus(s) {
  const l = String(s || 'open').toLowerCase();
  const map = {
    open: 'open',
    aberto: 'open',
    todo: 'open',
    done: 'resolved',
    resolved: 'resolved',
    resolvido: 'resolved',
    fixed: 'resolved',
    refuted: 'refuted',
    refutado: 'refuted',
    'false-positive': 'refuted',
    false_positive: 'refuted',
    accepted: 'accepted',
    aceito: 'accepted',
    wontfix: 'accepted',
  };
  return map[l] || 'open';
}

export function idPrefix(f) {
  const lens = normalizeLens(f);
  const agent = normalizeAgent(f.agent);
  const code = AGENTS[agent]?.code || 'XXX';
  return `${LENS_PREFIX[lens] || 'F'}-${code}`;
}

export function dedupeKey(f) {
  const file = String(f.path || f.file || '').replace(/\\/g, '/');
  const line = Number(f.line) || 0;
  const lens = normalizeLens(f);
  const cat = String(f.category || f.classic_pattern || f.package || f.title || '')
    .toLowerCase()
    .slice(0, 80);
  return [file, line, lens, cat, ...discriminators(f, line)].join('::');
}

const ADVISORY = [/CVE-\d{4}-\d{4,}/, /GHSA(-[0-9A-Z]{4}){3}/, /(RUSTSEC|PYSEC|MAL)-\d{4}-\d+/, /GO-\d{4}-\d+/];
const advisoryIn = (text) => ADVISORY.map((re) => text.match(re)?.[0]).find(Boolean) || '';
const isVulnerability = (f) => /cve|advisor|vuln/i.test(String(f.category || ''));

/** Id do advisory: o campo próprio vale mais que o título, que só conta em achado de vulnerabilidade. */
export function advisoryOf(f) {
  for (const value of [f.advisory, f.cve]) {
    const text = [value].flat().filter(Boolean).join(' ').toUpperCase().trim();
    if (text) return advisoryIn(text) || text;
  }
  return isVulnerability(f) ? advisoryIn(String(f.title || '').toUpperCase()) : '';
}

/**
 * O que separa achados de mesma categoria no mesmo ponto: pacote e advisory. O título entra só quando
 * nada mais distingue o defeito, porque cada rodada o redige de um jeito.
 */
function discriminators(f, line) {
  const pkg = String(f.package || '').toLowerCase();
  const advisory = advisoryOf(f);
  const freshness = pkg && /^(outdated_stable|docker_\w+|abandoned)$/i.test(String(f.category || ''));
  const byTitle = !advisory && (isVulnerability(f) || (normalizeLens(f) === 'deps' && !pkg) || (!line && !freshness));
  const title = byTitle ? String(f.title || '').toLowerCase().replace(/\s+/g, ' ').trim() : '';
  const parts = [f.category || f.classic_pattern ? pkg : '', advisory, title];
  return parts.some(Boolean) ? parts : [];
}

// ---------- segredos ----------

export const REDACTED = '‹valor omitido›';
const TOKENS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:(?:\s|\\n|["'])+[A-Za-z0-9+/=]{24,})+(?:(?:\s|\\n|["'])+[A-Za-z0-9+/=]*)?(?:(?:\s|\\n|["'])*-----END [A-Z ]*PRIVATE KEY-----)?/g,
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(gh[pousr]_|npm_)[A-Za-z0-9]{20,}/g,
  /\b(github_pat_|glpat-|xox[abeprs]-|[srp]k_(live|test)_|AIza)[\w-]{16,}/g,
  /\bsk-(?=[\w-]*\d)[\w-]{20,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  /(?<=:\/\/)[^\s/:@'"]*:[^\s/@'"]+(?=@)/g,
  /(?<=\b(?:Bearer|Basic)\s{1,3})(?=[\w.~+/=-]*\d)[\w.~+/=-]{8,}/gi,
];
const SECRET_CORE = String.raw`passw(?:or)?d|passwd|pwd|secret|token|credential|senha|segredo|credencia[li]|(?:api|access|private|auth)[-_]?key`;
const SECRET_NAME = String.raw`\w*(?:${SECRET_CORE})\w*`;
/** Literal atribuído a um nome de segredo, em qualquer tipo de achado. */
const ASSIGNED = new RegExp(String.raw`(\b${SECRET_NAME}["']?\s*(?::\s*\w+\s*)?[=:]\s*)(["'\`])(?:(?!\2).){4,}\2`, 'gi');
/** `NOME=valor` ou `nome: valor` sem aspas: [1] nome, [2] separador, [3] valor. */
const BARE = new RegExp(String.raw`\b(${SECRET_NAME})["']?\s*(:=|[=:])\s*(?![=>:])([^\s'"\`,;(){}]{4,})`, 'gi');
const GENERIC = new Set([
  'secret', 'password', 'passwd', 'token', 'production', 'development', 'default', 'admin', 'test', 'true', 'false', 'null', 'bearer', 'basic',
  'string', 'number', 'boolean', 'unknown', 'undefined', 'bytes', 'buffer', 'object', 'optional',
]);
/** De onde o valor vem ou em que arquivo está, e não o valor. */
const isReference = (v) =>
  /^(\$[{(]|(process|os|env|system|config|settings|this|self|secrets|vars)\.|import\.meta\b)/i.test(v) ||
  /^\$([A-Z][A-Z0-9_]*|\w*_\w*)$/.test(v) ||
  /^(?:[\w@.-]+\/)+[\w.-]+\.[a-z]{1,5}(?::\d+){0,2}$/i.test(v) ||
  /^https?:\/\/[^\s@=]+$/i.test(v);
const MEMBER = new RegExp(`^(req(uest)?|res(ponse)?|ctx|context|headers?|query|body|params|cookies|session|props|options|${SECRET_NAME})$`, 'i');
/** Sem aspas, `req.headers.x2` e `oauth2.accessToken` também são de onde o valor vem. */
const isMember = (v) => /^[a-z_$][\w$]*(\.[a-z_$][\w$]*)+$/i.test(v) && v.split('.').some((p) => MEMBER.test(p));
/** O nome do campo, e não o valor: `getenv('password')`, `header("X-API-Key")`. */
const isFieldName = (v) => /^(authorization|(x|db|client|access|refresh|auth|user|jwt)?[-_ ]?(passw(or)?d|passwd|secret|token|api[-_ ]?key|private[-_ ]?key|credentials?))$/i.test(v);
const isConstantName = (v) => /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(v);
/** Escritos depois da detecção. Citam nomes, não fontes de valor: extrair daqui mudaria título e identidade. */
const DISPOSITION = new Set([
  'refuted_by', 'accept', 'progress', 'in_progress', 'owner', 'review', 'resolved_test', 'resolved_note', 'label_audit',
  'disposition_evidence', 'log', 'note', 'notes', 'merged_from', 'test_red_green',
]);
/** Nome de teste precisa continuar executável: nele só saem tokens conhecidos e valores já vistos no achado. */
const TEST_NAME = new Set(['resolved_test', 'name']);
const STRUCTURAL = new Set([
  'path', 'file', 'id', 'temp_id', 'candidate_id', 'candidate_hash', 'symbol', 'component', 'category', 'classic_pattern', 'lens', 'domain', 'agent',
  'severity', 'confidence', 'status', 'verification', 'verdict', 'cwe', 'owasp', 'package', 'advisory', 'cve', 'ecosystem',
  'current_version', 'latest_stable', 'bump', 'run_id', 'source_hash', 'finding_hash', '_src',
]);
const isSecretFinding = (f) =>
  /secret|credential|passw(or)?d|(api|access|private)[-_ ]?key|(hard-?coded|exposed|leaked|committed)[-_ ]?(token|key)/i.test(String(f.category || '')) ||
  /CWE-(798|259|321|312|522|532|540)\b/i.test(String(f.cwe || ''));

/** Literal entre aspas depois de operador, parêntese ou vírgula: [1] operador, [3] valor. As aspas podem vir escapadas. */
const LITERAL = /(={1,3}|:=|=>|:|\|\||\?\?|[(,]|\bBY\b)\s*\\?(["'`])((?:(?!\\?\2)[^\n]){4,400})\\?\2(?!\s*:)/gi;
const NAMED = new RegExp(String.raw`\b(?:\w*(?:${SECRET_CORE}|passphrase)\w*|\w*(?:pass|key))\b`, 'i');
/** O nome de segredo está antes, no mesmo comando? */
const namedBefore = (text, at) => NAMED.test(text.slice(Math.max(0, at - 80), at).split(/[;\n]/).pop());
/** Literais que parecem o valor; `named`: há nome de segredo antes deles. */
function literalsIn(text) {
  const out = [];
  for (const m of text.matchAll(LITERAL)) {
    const [all, op, quote, value] = m;
    const named = namedBefore(text, m.index);
    const call = op === '(' || op === ',';
    if (value.includes('‹') || GENERIC.has(value.toLowerCase()) || isReference(value) || isFieldName(value)) continue;
    if (isConstantName(value) && (call || !named)) continue;
    if (quote === '`' && !named) continue;
    if (call && (/\s/.test(value) || (value.length < 8 && !/\d/.test(value)))) continue;
    const start = m.index + all.lastIndexOf(value);
    out.push({ value, named, start, end: start + value.length });
  }
  return out;
}

const quotedIn = (text) => [...text.matchAll(/(['"`])((?:(?!\1).){4,})\1(?!\s*:)/g)].map((m) => m[2]);

/**
 * Valores prováveis de um achado de segredo, que são trocados onde quer que se repitam: no snippet, qualquer literal
 * ou lado direito; na prosa, o que foi atribuído a um nome de segredo, chamado de "valor" ou tem dígito dentro de
 * uma chamada. Na dúvida, o valor não entra aqui: `redactInPlace` o omite só onde ele aparece.
 */
export function secretValues(f) {
  if (!isSecretFinding(f)) return [];
  const found = new Set();
  const add = (v, assigned = false) => {
    for (const x of [v, v.replace(/[.!?]+$/, '')])
      if (x.length >= 4 && !x.includes('‹') && !GENERIC.has(x.toLowerCase()) && !isReference(x) && (assigned || !isConstantName(x))) found.add(x);
  };
  const isCall = (v, m) => v[m.index + m[0].length] === '(';
  const visit = (v, key) => {
    if (STRUCTURAL.has(key) || DISPOSITION.has(key)) return;
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) visit(x, Array.isArray(v) ? key : k);
    if (typeof v !== 'string') return;
    const snippet = key === 'snippet';
    for (const m of v.matchAll(ASSIGNED)) add(m[0].slice(m[1].length + 1, -1), true);
    for (const x of literalsIn(v)) if (x.named && (x.value.length >= 8 || /\d/.test(x.value))) add(x.value, true);
    for (const m of v.matchAll(BARE))
      if (!isCall(v, m) && !isMember(m[3]) && (m[2] !== ':' || snippet || /\d/.test(m[3]))) add(m[3], m[2] !== ':');
    for (const m of v.matchAll(/\b(?:valor|value)\s+(['"`])((?:(?!\1).){4,})\1/gi)) add(m[2]);
    for (const m of v.matchAll(/[(,]\s*(['"`])((?:(?!\1).){8,})\1(?!\s*:)/g)) if (/\d/.test(m[2])) add(m[2]);
    if (!snippet) return;
    for (const x of quotedIn(v)) add(x);
    for (const m of v.matchAll(/[=:]\s*([^\s'"`,;(){}]{4,})/g)) if (!isCall(v, m) && !isMember(m[1])) add(m[1]);
    for (const w of v.split(/[\s'"`=:,;(){}[\]@/]+/)) if (w.length >= 8 && /\d/.test(w)) {
      add(w);
      if (/^-\w/.test(w)) add(w.slice(2)); // mysql -pVALOR
    }
  };
  visit(f, '');
  return [...found].sort((a, b) => b.length - a.length);
}

/** Troca os valores. A marca de um caractere impede trocar o próprio aviso; palavra curta só de letras não é trocada no meio de outra. */
const MARK = '\uE000';
function replaceValues(text, values) {
  let out = text.replaceAll(REDACTED, MARK);
  for (const v of values)
    out = /^\p{L}{1,7}$/u.test(v) ? out.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${v}(?![\\p{L}\\p{N}_])`, 'gu'), MARK) : out.replaceAll(v, MARK);
  return out.replaceAll(MARK, REDACTED);
}

/** `API_KEY=valor` e `password: valor`, sem tocar em tipo, chamada de função nem referência. */
const redactBare = (text, snippet) => text.replace(BARE, (all, name, sep, value, at) => {
  if (text[at + all.length] === '(' || value.includes('‹') || GENERIC.has(value.toLowerCase()) || isReference(value) || isMember(value) || /^\d{1,5}$/.test(value)) return all;
  const env = sep === '=' && name === name.toUpperCase() && !isConstantName(value);
  const yaml = sep === ':' && snippet && /^[a-z]+$/.test(value);
  return /\d/.test(value) || env || yaml ? all.slice(0, all.length - value.length) + REDACTED : all;
});

const FLAG = new RegExp(String.raw`((?<![\w-])--?(?:${SECRET_NAME})\s+|<(?:${SECRET_NAME})>|\b(?:Bearer|Basic)\s+(?!\w*(?:auth|token)))([^\s'"\`<>,;(){}-][^\s'"\`<>,;(){}]{3,})`, 'gi');
const BARE_WIDE = new RegExp(String.raw`\b(${SECRET_NAME}|\w*(?:pass|passphrase|_key))["']?\s*(:=|[=:])\s*(?![=>:])([^\s'"\`,;(){}]{4,})`, 'gi');
/**
 * Achado de segredo: omite, só onde está, tudo que tem forma de valor. Prefere omitir demais; por não propagar, o
 * resto do texto, o título e a identidade não mudam.
 */
function redactInPlace(text, log) {
  let out = text;
  for (const x of literalsIn(text).reverse()) if (!log || x.named) out = out.slice(0, x.start) + REDACTED + out.slice(x.end);
  out = out.replace(FLAG, (all, before, value) => (isReference(value) || (/^(Bearer|Basic)/i.test(before) && value.length < 8) || value.includes('‹') ? all : before + REDACTED));
  return out.replace(BARE_WIDE, (all, name, sep, raw, at) => {
    const value = raw.replace(/[.!?]+$/, '');
    const after = out[at + all.length];
    if (after === '(' || value.length < 4 || value.includes('‹') || GENERIC.has(value.toLowerCase()) || isReference(value) || isMember(value) || /^\d{1,5}$/.test(value)) return all;
    if (sep === ':' && !/\d/.test(value)) {
      const ends = after === undefined || after === '\n' || after === '`';
      if (isConstantName(value) || /[^\x00-\x7F]/.test(value) || (value.length < 8 && !ends)) return all; // prosa: "senha: rotação"
    } else if (isConstantName(value) && !/\d/.test(value)) return all;
    return all.slice(0, all.length - raw.length) + REDACTED + raw.slice(value.length);
  });
}

/** Do snippet de um segredo fica só o identificador; na dúvida, nada. */
function secretSnippet(snippet) {
  const name = snippet.match(/^\s*((?:(?:export|const|let|var|final|static|private|public|protected|readonly|val)\s+)*[\w.$-]+)\s*(?:[=:]\s*[^=\s]|‹)/)?.[1];
  return name ? `${name} ${REDACTED}` : REDACTED;
}

/**
 * Tira valores de segredo do achado. Em qualquer achado, tokens de formato conhecido e literais atribuídos a
 * nome de segredo; no snippet de achado de segurança, também atribuição sem aspas; em achado de segredo, também os
 * valores que ele mostra, onde quer que se repitam. `known`: valores vistos em achados fundidos neste.
 * É a segunda barreira; a primeira é o agente não escrever o valor.
 */
export function redactSecrets(f, known = []) {
  const secret = isSecretFinding(f);
  const security = normalizeLens(f) === 'security';
  const values = [...new Set([...secretValues(f), ...known])].sort((a, b) => b.length - a.length);
  const clean = (v, key) => {
    if (STRUCTURAL.has(key)) return v;
    if (Array.isArray(v)) return v.map((x) => clean(x, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x, k)]));
    if (typeof v !== 'string') return v;
    let out = values.length ? replaceValues(v, values) : v;
    for (const re of TOKENS) out = out.replace(re, REDACTED);
    out = out.replace(ASSIGNED, `$1$2${REDACTED}$2`);
    if (TEST_NAME.has(key)) return out;
    if (secret) return redactInPlace(redactBare(out, key === 'snippet'), key === 'log');
    return security && key === 'snippet' ? redactBare(out, true) : out;
  };
  const out = clean(f, '');
  if (secret && typeof out.snippet === 'string' && out.snippet) out.snippet = secretSnippet(out.snippet);
  return out;
}

/** Texto livre digitado por quem conduz a auditoria. */
export const redactText = (text) => redactSecrets({ category: 'secret', log: text }).log;

export function prioOf(f) {
  const sev = normalizeSeverity(f.severity);
  const conf = normalizeConfidence(f.confidence);
  if (sev === 'CRITICAL' || (sev === 'HIGH' && conf === 'high')) return 'P0';
  if (sev === 'HIGH') return 'P1';
  if (sev === 'MEDIUM') return 'P2';
  return 'P3';
}

/** Achado ainda cobra ação? (aberto = sim; os outros 3 são desfechos fechados) */
export function isOpen(f) {
  return normalizeStatus(f.status) === 'open';
}

export function nonEmpty(v) {
  return typeof v === 'string' ? v.trim().length > 0 : v != null && v !== '';
}

/**
 * Auditoria de rótulo — a regra que o modelo não pode driblar.
 * Retorna { errors: [...], demoted: bool }; com `fix`, rebaixa o rótulo
 * inválido para `open` em vez de deixar passar como fechado.
 */
export function auditLabel(f, { fix = false } = {}) {
  const errors = [];
  const status = normalizeStatus(f.status);
  const sev = normalizeSeverity(f.severity);
  let demoted = false;

  const demote = (reason) => {
    errors.push(reason);
    if (fix) {
      f.status = 'open';
      f.label_audit = [...(f.label_audit || []), reason];
      demoted = true;
    }
  };

  if (status === 'resolved') {
    const test = f.resolved_test || f.test_red_green?.name;
    if (!nonEmpty(test) || String(test).trim().toUpperCase() === 'TBD') {
      demote(`${f.id}: 'resolvido' sem o teste que prova (red→green). Use --done ID --test "Suite#caso".`);
    }
  }

  if (status === 'refuted') {
    if (!nonEmpty(f.refuted_by)) {
      demote(`${f.id}: 'refutado' sem a evidência que derruba a premissa. Use --refute ID --evidence "...".`);
    }
  }

  if (status === 'accepted') {
    const a = f.accept || {};
    const missing = [];
    if (!nonEmpty(a.what)) missing.push('what (o que exatamente se aceita)');
    if (!nonEmpty(a.consequence)) missing.push('consequence (dano se a premissa cair)');
    if (!nonEmpty(a.reopen_if)) missing.push('reopen_if (gatilho que reabre)');
    if (!nonEmpty(a.ratified_by)) missing.push('ratified_by (quem ratificou)');
    if (missing.length) {
      demote(`${f.id}: 'aceito' incompleto — falta ${missing.join(', ')}. Sem os 4 campos é 'aberto', não 'aceito'.`);
    } else if (!ACCEPT_TYPES.includes(String(a.type || ''))) {
      demote(`${f.id}: 'aceito' com subtipo inválido "${a.type || ''}" (use ${ACCEPT_TYPES.join(' | ')}).`);
    } else if (sev === 'HIGH' || sev === 'CRITICAL') {
      demote(`${f.id}: ${sev} não é aceitável por design — reclassifique com evidência ou corrija.`);
    }
  }

  return { errors, demoted };
}

/** Normaliza um achado cru de agente para o schema canônico (in-place-safe). */
export function normalizeFinding(raw) {
  const f = redactSecrets(raw);
  f.agent = normalizeAgent(f.agent);
  f.lens = normalizeLens(f);
  f.domain = f.domain || f.lens;
  f.severity = normalizeSeverity(f.severity);
  f.confidence = normalizeConfidence(f.confidence);
  f.status = normalizeStatus(f.status);
  f.title = String(f.title || 'Achado sem título').trim();
  f.path = String(f.path || f.file || '').replace(/\\/g, '/');
  if (f.line != null && f.line !== '') f.line = Number(f.line) || null;
  f.evidence = f.evidence || f.description || '';
  f.impact = f.impact || '';
  f.fix = f.fix || '';
  if (!f.test_red_green || typeof f.test_red_green !== 'object') {
    f.test_red_green = { name: 'TBD', assert_before: 'reproduz o defeito', assert_after: 'defeito eliminado' };
  }
  if (Array.isArray(f.preconditions) === false && f.preconditions != null) {
    f.preconditions = [String(f.preconditions)];
  }
  delete f.file;
  delete f._src;
  return f;
}

export function counts(findings) {
  const out = {
    total: findings.length,
    open: 0,
    resolved: 0,
    refuted: 0,
    accepted: 0,
    blocks: 0,
    bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 },
    byLens: {},
    byAgent: {},
    openHigh: 0,
  };
  for (const f of findings) {
    const st = normalizeStatus(f.status);
    out[st]++;
    const sev = normalizeSeverity(f.severity);
    out.bySeverity[sev]++;
    const lens = normalizeLens(f);
    out.byLens[lens] = (out.byLens[lens] || 0) + 1;
    const agent = normalizeAgent(f.agent);
    out.byAgent[agent] = (out.byAgent[agent] || 0) + 1;
    if (f.blocks_pr && st === 'open') out.blocks++;
    if (st === 'open' && (sev === 'HIGH' || sev === 'CRITICAL')) out.openHigh++;
  }
  return out;
}

export function nowStamp() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
}

export function cliArg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  return process.argv[i + 1] ?? fallback;
}

export function cliFlag(name) {
  return process.argv.includes(`--${name}`);
}
