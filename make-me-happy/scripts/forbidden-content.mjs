/**
 * O que não pode sair numa mensagem: segredo e dado pessoal.
 *
 * É a última barreira, não uma garantia. Na dúvida, recusa: reescrever uma frase custa
 * pouco, e a mensagem de erro diz como. As expressões começam só em borda de palavra, para
 * o custo não crescer com o quadrado do texto.
 */
const PLACEHOLDER = String.raw`(?!["'\x60]?(?:\[|<|\*{3}|\{\{|:[a-z_]|\$[{(A-Z_]))`;
const KEY = String.raw`(?:senha|password|passwd|passphrase|secret|segredo|token|_pass|pwd|(?:api|access|private|secret|signing|encryption|master|auth)[_-]?key)`;
// Em lookahead: o valor não é consumido, e "senha: token: x" ainda é visto por inteiro.
const value = (min) => String.raw`(?=(["'\x60]?)([^\s"'\x60]{${min},}))`;

const ASSIGNED = new RegExp(
  String.raw`(?<![\w.-])[\w.-]*${KEY}["'\x60*]*\s*(=>|[:=]{1,3})(?:\*\*(?=\s))?\s*${PLACEHOLDER}${value(4)}`,
  'gi',
);
const SPOKEN = new RegExp(
  String.raw`(?:senha|password|segredo|token)(?:\s+d[aeo]s?\s+[\p{L}\w.-]+|\s+(?:nova|atual|antiga|inicial|provisória|temporária))?["'\x60*]*(?:\s+(é|eh|is|era)\s+|\s*:(?:\*\*(?=\s))?\s*)${PLACEHOLDER}${value(4)}`,
  'giu',
);
const AUTH_HEADER = new RegExp(
  String.raw`\bauthorization["'\x60]?\s*[:=]\s*["'\x60]?(?:(basic|bearer|digest|token)\s+)?${PLACEHOLDER}${value(6)}`,
  'gi',
);

/** Palavras que descrevem um campo em vez de preenchê-lo. "password" e "admin" são senhas comuns. */
const DESCRIPTION = new RegExp(
  `^(?:${[
    'string|text|texto|char|varchar|charsequence|buffer|number|numero|boolean|bool|object|uuid|hex|null|undefined|none|nil|empty|true|false',
    'nenhuma?s?|ausente|vazi[oa]|nul[oa]|obrigatori[oa]|opcional|minim[oa]|maxim[oa]|corret[oa]|incorret[oa]|errad[oa]|unic[oa]|nov[oa]|antig[oa]|pendente|auto|automatic[oa]',
    'required|optional|missing|invalid|valid|expired|hidden|redacted|protected|unset|default|changeme|single|use',
    'access|refresh|bearer|token|jwt|csrf|api|id|session|sessao',
    String.raw`bcrypt|scrypt|argon2(?:id|i|d)?|pbkdf2|hmac|(?:hs|rs|es|ps)\d{3}|sha\d*|md5|aes|gcm|cbc|rsa|ecdsa|ed25519|base64(?:url)?`,
  ].join('|')})$`,
  'i',
);
const PARTICIPLE = /^\p{L}+[ai]d[oa]s?$/iu; // renovado, trocada, expirados
const MEASURE = /^(?:\d+\/\d+|\d{1,3}-\d{1,3}|\d+(?:ms|s|seg|min|h|dias?|d|kb|mb|%))$/i; // 178/178, 8-64, 30min
const CODE =
  /^@[A-Z]\w*(?:\(|$)|^[a-z_$][\w$.]*\([^)]*\)|^(?:process\.env|import\.meta\.env|req|request|res|response|config|props|this|user|input|form|data|dto|payload)\.[\w$.]+$/i;

/** O valor sem a pontuação final, ou null se ele só descreve o campo. */
function filled(raw, prose) {
  if (CODE.test(raw)) return null;
  const text = raw.replace(/(?<![.,;:!?()[\]*…])[.,;:!?()[\]*…]+$/u, '');
  if (/^(?:x*|•*|-*|_*)$/i.test(text) || MEASURE.test(text)) return null; // vazio, máscara ou contagem
  const words = text.normalize('NFD').replace(/\p{M}/gu, '').split(/[/|,;_+-]/);
  const describes = (word) => DESCRIPTION.test(word) || (prose && PARTICIPLE.test(word));
  if (words.some(describes) && words.every((word) => describes(word) || /^\d{0,4}$/.test(word))) return null;
  return text;
}
const hasMark = (text) => /\d/.test(text) || /.[!@#$%^&]/.test(text);

function hasCredential(text) {
  for (const [, sep, quote, raw] of text.matchAll(ASSIGNED)) {
    const strong = sep.includes('=') || quote !== ''; // atribuição ou literal: letras bastam
    const secret = filled(raw, !strong);
    if (secret && (strong || hasMark(secret) || secret.length >= 6)) return true;
  }
  return [...text.matchAll(SPOKEN)].some(([, verb, , raw]) => {
    const secret = filled(raw, true);
    return secret && (hasMark(secret) || (!verb && secret.length >= 6));
  });
}
function hasAuthHeader(text) {
  return [...text.matchAll(AUTH_HEADER)].some(([, scheme, , raw]) => {
    const secret = filled(raw, true);
    return secret && (hasMark(secret) || (scheme && /^[\w.~+/=-]{12,}$/.test(raw)));
  });
}
const COOKIE_VALUE = new RegExp(String.raw`^\s*(?!(?:path|domain|samesite|max-age|expires)=)[^\s=]+=${PLACEHOLDER}${value(6)}`, 'i');
function hasCookie(text) {
  return [...text.matchAll(/\bcookies?["'`]?\s*:([^\n]*)/gi)].some(([, pairs]) =>
    pairs.split(';').some((pair) => {
      const found = pair.match(COOKIE_VALUE);
      return found && filled(found[2], false);
    }),
  );
}

/** Onze dígitos soltos também são id de execução de CI; o dígito verificador separa. */
function isCpf(digits) {
  if (/^(\d)\1+$/.test(digits)) return false;
  const check = (size) => {
    let sum = 0;
    for (let i = 0; i < size; i += 1) sum += Number(digits[i]) * (size + 1 - i);
    return ((sum * 10) % 11) % 10;
  };
  return check(9) === Number(digits[9]) && check(10) === Number(digits[10]);
}
function hasCpf(text) {
  if (/(?<!\d)\d{3}\.?\d{3}\.?\d{3}-\d{2}(?!\d)/.test(text)) return true;
  if (/\bcpf\b[^\d\n]{0,20}\d{11}(?!\d)/i.test(text)) return true;
  return [...text.matchAll(/(?<![\d/#.])\d{11}(?!\d)/g)].some(([digits]) => isCpf(digits));
}

const FORBIDDEN = [
  ['chave privada', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  [
    'token',
    /\bxox[a-z]-[\w-]{10,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{15,}|\bsk-[\w-]{20,}|\b[sr]k_(?:live|test)_\w{8,}|\bnpm_[A-Za-z0-9]{20,}|\bAIza[\w-]{20,}/,
  ],
  ['webhook do Slack', /hooks\.slack\.com\/(?:services|workflows|triggers)\/\w/i],
  ['chave da AWS', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['JWT', /\beyJ[\w-]{8,4000}\.[\w-]{8,}\.[\w-]{4,}/],
  ['cabeçalho de autorização', /\bbearer\s+[\w.~+/-]{16,}/i],
  ['cabeçalho de autorização', hasAuthHeader],
  ['cookie', hasCookie],
  ['URL com credencial', new RegExp(String.raw`\w:\/\/[^\s/@:]*:${PLACEHOLDER}[^\s/@]+@`, 'i')],
  ['credencial', hasCredential],
  ['CPF', hasCpf],
  [
    'telefone',
    /\(\d{2}\)\s?9?\d{4}[-\s]?\d{4}(?!\d)|(?<![\d.-])\d{2}[\s-]9\d{4}[-\s]?\d{4}(?!\d)|\+55\s?\d{2}\s?9?\d{4}[-\s]?\d{4}(?!\d)/,
  ],
  // pacote@19.2.0 e acao@v4.2.2 são versões, não endereços.
  ['e-mail', /(?<![\w.+-])(?![.+-]*git@)[\w.+-]+@(?!v?\d+\.(?:\d|x\b))[\w-]+\.[\w.-]*[a-z]{2,}\b/i],
];

/** Nome do que não pode sair no texto, ou null. Nunca devolve o valor encontrado. */
export function forbiddenContent(text) {
  const plain = String(text ?? '').normalize('NFC');
  const found = FORBIDDEN.find(([, rule]) => (typeof rule === 'function' ? rule(plain) : rule.test(plain)));
  return found?.[0] ?? null;
}
