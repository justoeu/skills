#!/usr/bin/env node
// Apuração dos achados de SSRF/CSRF/SQLi feita por CÓDIGO, não pelo modelo.
//
// O que este script existe para impedir:
//   1. achado sem caminho de ataque completo (fonte → guarda → sink) virar "achado";
//   2. `confirmado` sem teste que prove;
//   3. `aceito` sem justificativa e sem NOME de quem ratificou;
//   4. `corrigido` sem o teste que falhava antes e o que prova a correção;
//   5. `refutado` e `aceito` somados num número só — são coisas opostas.
//
// Uso: node verify-findings.mjs <caminho do FINDINGS.json>
// Sai 0 quando o pack é válido e não há CRITICAL/HIGH em aberto.

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LENSES = ['ssrf', 'csrf', 'sqli'];
export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
export const STATUSES = ['candidato', 'confirmado', 'corrigido', 'refutado', 'aceito'];

// Ancoragem OWASP. Um achado que não diz a qual classe reconhecida pertence só
// existe dentro desta skill: ninguém o cruza com um relatório de pentest, com um
// requisito de compliance, nem com o Cheat Sheet que descreve as defesas e os
// bypasses conhecidos daquela classe.
//
// A LENTE JÁ DETERMINA a categoria do Top 10, então divergência aqui não é
// opinião — é erro de recorte. CSRF é A01 porque em 2021 ele foi absorvido por
// Broken Access Control; SSRF ganhou categoria própria (A10); SQLi é A03.
export const OWASP_TOP10_BY_LENS = {
  ssrf: 'A10:2021',
  csrf: 'A01:2021',
  sqli: 'A03:2021',
};

// CWE canônico de cada lente, mais os irmãos que os catálogos efetivamente
// cobrem. Um CWE fora desta lista significa uma de duas coisas, ambas erro: o
// achado é de outra classe, ou a lente saiu do escopo dela sem dizer.
export const CWE_BY_LENS = {
  ssrf: [
    'CWE-918', // Server-Side Request Forgery
    'CWE-441', // Unintended Proxy or Intermediary ("Confused Deputy")
  ],
  csrf: [
    'CWE-352',  // Cross-Site Request Forgery
    'CWE-1275', // Sensitive Cookie with Improper SameSite Attribute
    'CWE-346',  // Origin Validation Error
    'CWE-384',  // Session Fixation (o que o login CSRF produz)
    'CWE-1385', // Cross-Site WebSocket Hijacking (o handshake leva cookie e ignora CORS)
  ],
  sqli: [
    'CWE-89',  // SQL Injection
    'CWE-943', // Improper Neutralization in Data Query Logic (NoSQL e primas)
    'CWE-564', // SQL Injection: Hibernate / ORM
  ],
};

const CWE_FORMAT = /^CWE-\d{1,4}$/;
// ASVS 4.0.3: V<capítulo>.<seção>.<requisito>.
const ASVS_FORMAT = /^V\d{1,2}\.\d{1,2}\.\d{1,3}$/;
// Web Security Testing Guide: WSTG-<CATEGORIA>-<NN>.
const WSTG_FORMAT = /^WSTG-[A-Z]{4}-\d{2}$/;

// Campos exigidos por status. `path` é o caminho de ataque em prosa; sem ele o
// achado é palpite, e palpite não entra no relatório.
const REQUIRED = {
  candidato: ['source', 'guard', 'sink', 'path'],
  confirmado: ['source', 'guard', 'sink', 'path', 'impact', 'proof'],
  corrigido: ['source', 'guard', 'sink', 'path', 'impact', 'proof', 'fix_test'],
  refutado: ['refuted_reason'],
  aceito: ['source', 'guard', 'sink', 'path', 'accepted_reason', 'accepted_by'],
};

// Frases que fingem evidência. Aceitá-las é como aceitar `expect(true)`.
const VACUOUS = [
  'n/a', 'na', 'tbd', 'todo', '-', '?', 'ver acima', 'obvio', 'óbvio',
  'nao testado', 'não testado', 'not tested', 'sem teste', 'a definir',
  'parece', 'talvez', 'provavelmente', 'suspeita',
];

const isBlank = (v) => typeof v !== 'string' || v.trim() === '';

function isVacuous(value) {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  return VACUOUS.includes(normalized);
}

// `proof` e `fix_test` têm de apontar para um teste nomeado — `arquivo::Teste`.
// Uma frase solta ("coberto por testes") não permite que ninguém confira.
function namesATest(value) {
  return /\S+::\S+/.test(value) || /\S+\.\w+:\d+/.test(value);
}

export function verify(pack) {
  const errors = [];
  const push = (id, message) => errors.push(`${id}: ${message}`);

  if (pack === null || typeof pack !== 'object' || Array.isArray(pack)) {
    return { errors: ['pack: raiz precisa ser um objeto JSON'], summary: null };
  }
  if (isBlank(pack.scope)) errors.push('pack: campo `scope` ausente ou vazio');

  // O passo 0 da skill (como a sessão viaja, há saída com URL de usuário, como as
  // queries são montadas) é o que justifica cada "não se aplica" depois. Sem ele,
  // um "nenhum achado" não significa nada.
  const session = pack.session;
  if (session === null || typeof session !== 'object' || Array.isArray(session)) {
    errors.push('pack: campo `session` ausente — registre o reconhecimento do passo 0');
  } else {
    for (const key of ['auth_transport', 'outbound_user_urls', 'db_roles']) {
      if (!(key in session)) errors.push(`pack.session: falta \`${key}\``);
    }
  }

  if (!Array.isArray(pack.findings)) {
    errors.push('pack: campo `findings` precisa ser uma lista (use [] quando nada foi achado)');
    return { errors, summary: null };
  }

  const seen = new Set();
  const summary = {
    total: pack.findings.length,
    porStatus: Object.fromEntries(STATUSES.map((s) => [s, 0])),
    abertosGraves: 0,
  };

  pack.findings.forEach((finding, index) => {
    const id = typeof finding?.id === 'string' && finding.id.trim() !== ''
      ? finding.id.trim()
      : `findings[${index}]`;

    if (finding === null || typeof finding !== 'object' || Array.isArray(finding)) {
      push(id, 'achado precisa ser um objeto');
      return;
    }
    if (seen.has(id)) push(id, 'id repetido');
    seen.add(id);

    if (!LENSES.includes(finding.lens)) {
      push(id, `lens inválida (use ${LENSES.join(' | ')})`);
    }
    if (!SEVERITIES.includes(finding.severity)) {
      push(id, `severity inválida (use ${SEVERITIES.join(' | ')})`);
    }
    if (!STATUSES.includes(finding.status)) {
      push(id, `status inválido (use ${STATUSES.join(' | ')})`);
      return;
    }
    summary.porStatus[finding.status] += 1;

    if (isBlank(finding.title)) push(id, 'falta `title`');

    for (const field of REQUIRED[finding.status]) {
      const value = finding[field];
      if (isBlank(value)) {
        push(id, `status \`${finding.status}\` exige \`${field}\``);
      } else if (isVacuous(value)) {
        push(id, `\`${field}\` é vazio de conteúdo ("${value.trim()}")`);
      }
    }

    // Ancoragem OWASP — exigida em TODO status. Uma refutação também pertence a
    // uma classe: "conferimos CWE-918 aqui e não existe" é informação;
    // "não achamos nada" não é.
    if (isBlank(finding.cwe)) {
      push(id, 'falta `cwe` (ancoragem OWASP/CWE é obrigatória)');
    } else if (!CWE_FORMAT.test(finding.cwe.trim())) {
      push(id, `\`cwe\` fora do formato (use CWE-<número>, ex.: ${CWE_BY_LENS[finding.lens]?.[0] ?? 'CWE-89'})`);
    } else if (LENSES.includes(finding.lens) && !CWE_BY_LENS[finding.lens].includes(finding.cwe.trim())) {
      push(
        id,
        `\`cwe\` ${finding.cwe.trim()} não pertence à lente \`${finding.lens}\` ` +
        `(esperado: ${CWE_BY_LENS[finding.lens].join(' | ')})`,
      );
    }

    if (isBlank(finding.owasp_top10)) {
      push(id, 'falta `owasp_top10` (ancoragem OWASP/CWE é obrigatória)');
    } else if (LENSES.includes(finding.lens)) {
      const esperado = OWASP_TOP10_BY_LENS[finding.lens];
      if (finding.owasp_top10.trim() !== esperado) {
        push(id, `\`owasp_top10\` deve ser ${esperado} para a lente \`${finding.lens}\``);
      }
    } else if (!Object.values(OWASP_TOP10_BY_LENS).includes(finding.owasp_top10.trim())) {
      push(id, '`owasp_top10` inválida');
    }

    // ASVS e WSTG são OPCIONAIS de propósito — inventar um número preciso é
    // pior que não citar nenhum. Mas se vier, tem de dar para conferir.
    if (!isBlank(finding.asvs) && !ASVS_FORMAT.test(finding.asvs.trim())) {
      push(id, '`asvs` fora do formato (use V<capítulo>.<seção>.<requisito>, ex.: V5.3.4)');
    }
    if (!isBlank(finding.wstg) && !WSTG_FORMAT.test(finding.wstg.trim())) {
      push(id, '`wstg` fora do formato (use WSTG-<CATEGORIA>-<NN>, ex.: WSTG-INPV-05)');
    }

    // `file:line` nos três pontos do caminho: sem isso ninguém confere o achado.
    for (const field of ['source', 'guard', 'sink']) {
      const value = finding[field];
      if (!isBlank(value) && !/:\d+/.test(value)) {
        push(id, `\`${field}\` precisa citar file:line`);
      }
    }

    if (['confirmado', 'corrigido'].includes(finding.status) && !isBlank(finding.proof) && !namesATest(finding.proof)) {
      push(id, '`proof` precisa nomear o teste que falha antes (arquivo::Teste)');
    }
    if (!isBlank(finding.fix_test) && !namesATest(finding.fix_test)) {
      push(id, '`fix_test` precisa nomear o teste (arquivo::Teste)');
    }

    // needs_validation: o fato que falta e como verificá-lo andam juntos.
    if (isBlank(finding.blocked_fact) !== isBlank(finding.validation_plan)) {
      push(id, '`blocked_fact` e `validation_plan` andam juntos');
    }
    if (!isBlank(finding.blocked_fact) && finding.status !== 'candidato') {
      push(id, '`blocked_fact` só cabe em `candidato`: resolva o fato antes de decidir');
    }

    // "Aceito por decisão da equipe" não é ratificação: ratificação tem nome.
    if (finding.status === 'aceito' && !isBlank(finding.accepted_by)) {
      const by = finding.accepted_by.trim();
      if (by.length < 3 || /^(equipe|time|todos|n\/a)$/i.test(by)) {
        push(id, '`accepted_by` precisa nomear uma pessoa, não um coletivo');
      }
    }

    const grave = finding.severity === 'CRITICAL' || finding.severity === 'HIGH';
    if (grave && ['confirmado', 'candidato', 'aceito'].includes(finding.status)) {
      summary.abertosGraves += 1;
    }
  });

  if (summary.abertosGraves > 0) {
    errors.push(
      `saída: ${summary.abertosGraves} achado(s) CRITICAL/HIGH em aberto — ` +
      'corrija test-first e marque `corrigido`; `aceito` só vale para MEDIUM/LOW',
    );
  }

  return { errors, summary };
}

function main(argv) {
  const [file] = argv;
  if (!file) {
    process.stderr.write('uso: node verify-findings.mjs <FINDINGS.json>\n');
    return 2;
  }
  let pack;
  try {
    pack = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    process.stderr.write(`websec: não consegui ler ${file}: ${err.message}\n`);
    return 2;
  }

  const { errors, summary } = verify(pack);
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(`websec: ERRO: ${error}\n`);
    return 1;
  }
  // refutado e aceito ficam em colunas separadas de propósito: somá-los mentiria
  // sobre a postura de risco.
  const s = summary.porStatus;
  process.stdout.write(
    `websec: PASS — ${summary.total} achado(s): ` +
    `${s.confirmado} confirmado, ${s.corrigido} corrigido, ${s.candidato} candidato, ` +
    `${s.refutado} refutado, ${s.aceito} aceito (risco assumido)\n`,
  );
  return 0;
}

/** Compara caminhos reais: a skill é chamada por symlink. Em `node -`, argv[1] não é um arquivo. */
export function isCli(url) {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

// Só executa como CLI; importado pelo teste, não roda nada.
if (isCli(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
