---
name: ssrf-csrf-sqli-check
description: Bateria focada e adversarial nas três classes que mais derrubam aplicação web — SSRF (requisição forjada pelo servidor), CSRF (requisição forjada pelo navegador) e SQL injection (e primas NoSQL/ORM). Agnóstica de stack. Cada achado exige caminho de ataque COMPLETO (fonte → guarda ausente → sink), passa por refutação adversarial e só fecha com teste que falha antes e passa depois. Invoque com /ssrf-csrf-sqli-check, --full, ou uma lente só (ssrf | csrf | sqli).
metadata:
  version: 1.0.0
---

# SSRF · CSRF · SQLi — bateria focada

Três classes, um princípio comum: **alguém que não é você escolhe um valor, e esse
valor vira uma decisão do seu sistema** — o destino de uma requisição (SSRF), a
intenção do usuário autenticado (CSRF), ou a estrutura de uma query (SQLi).

Skill **agnóstica de stack**. Se o projeto tiver `docs/quality-gate.md`, ele
prevalece sobre qualquer default daqui.

## Como esta skill difere de um "ache vulnerabilidades"

1. **Achado sem caminho completo não é achado.** Toda entrada precisa de
   `fonte controlada pelo atacante → guarda ausente/furada → sink perigoso`, com
   `file:line` nos três pontos. "Isso parece inseguro" é descartado.
2. **O default é FALSO-POSITIVO.** Cada candidato passa por uma rodada de
   refutação que tenta derrubá-lo. Sobrevive quem tem prova.
3. **`refutado` ≠ `aceito`.** Refutado é ausência de defeito. Aceito é presença de
   defeito com risco assumido, justificado e ratificado por uma pessoa. Somar os
   dois num número só mente sobre a postura de risco.
4. **A apuração é feita por código**, não pelo modelo: `scripts/verify-findings.mjs`
   recusa achado sem caminho, sem prova, ou marcado `aceito` sem ratificador.

Se você quer varredura **ampla** (arquitetura, perf, deps, N+1, testes…), use
`/deep-audit`. Esta skill é a **broca**: vai fundo em três classes e vale sozinha
em qualquer repositório.

## Invocação

| Comando | Efeito |
|:--|:--|
| `/ssrf-csrf-sqli-check` | **delta**: escopo = `git diff --name-only <base>...HEAD` + working tree + untracked, mais chamadores/chamados diretos |
| `/ssrf-csrf-sqli-check --full` | corpus inteiro; é o teto |
| `/ssrf-csrf-sqli-check ssrf\|csrf\|sqli` | uma lente só |
| `--scope dir,dir` | limita a varredura |
| `--base origin/main` | base do diff |

**Escopo cumulativo é obrigatório no modo delta.** Implementação recém-escrita
costuma estar **não-commitada**: quem olha só `<base>...HEAD` aprova código que
não viu. Use sempre os três: `git diff <base>...HEAD`, `git diff HEAD`,
`git ls-files --others --exclude-standard`.

## Passo 0 — reconhecer o terreno

Antes de procurar, responda três perguntas. Elas mudam o que é vulnerabilidade:

1. **Como a sessão viaja?** Cookie, `Authorization: Bearer` lido de memória, Basic,
   mTLS, ou IP. **CSRF só existe onde o navegador anexa credencial sozinho** —
   Bearer guardado em memória JS não é CSRF-ável; cookie é.
2. **O servidor faz requisição de saída com valor de usuário?** Webhook, importar
   avatar por URL, renderizar PDF de uma página, "testar conexão", preview de link,
   descoberta OIDC, endpoint S3 configurável. Se sim, há superfície de SSRF.
3. **Como as queries são montadas?** Driver com placeholders, query builder, ORM,
   SQL cru. E quem tem permissão no banco — role única e onipotente, ou separada?
   Least-privilege não impede SQLi, mas decide o **raio da explosão**.

Registre as respostas no relatório. Elas justificam cada "N/A" depois.

## Método

Rode as três lentes **em paralelo** (um agente por lente quando a mudança for
grande), cada uma com seu catálogo:

| Lente | Catálogo | Pergunta que ela responde | Ancoragem |
|:--|:--|:--|:--|
| `ssrf` | [`catalogs/ssrf.md`](catalogs/ssrf.md) | O atacante escolhe **para onde** meu servidor liga? | CWE-918 · A10:2021 · WSTG-INPV-19 |
| `csrf` | [`catalogs/csrf.md`](catalogs/csrf.md) | Um site terceiro consegue **agir como** meu usuário logado? | CWE-352 · A01:2021 · WSTG-SESS-05 |
| `sqli` | [`catalogs/sqli.md`](catalogs/sqli.md) | Dado de usuário vira **estrutura** de query? | CWE-89 · A03:2021 · WSTG-INPV-05 |

**Por que ancorar.** Um achado que não diz a qual classe reconhecida pertence só
existe dentro desta skill: ninguém o cruza com um relatório de pentest, com um
requisito de compliance, nem com o Cheat Sheet que descreve as defesas e os
**bypasses conhecidos** daquela classe. A categoria do Top 10 é **derivada da
lente**, não escolhida — divergência ali é erro de recorte, não opinião. (CSRF é
A01 porque em 2021 deixou de ter categoria própria e foi absorvido por Broken
Access Control; SSRF ganhou a sua, A10.)

Depois:

4. **Refutação.** Para cada candidato, tente derrubá-lo com três perguntas
   independentes: *alcançabilidade* (existe rota real da borda até o sink, sem
   guarda no meio?), *impacto* (o que o atacante ganha de fato?), *defesas*
   (existe camada acima — WAF, egress policy, role do banco — que já barra?).
   Duas refutações de três matam o achado. Quando a resposta depende de fato
   fora do fonte (comportamento do proxy no edge, egress do cluster, header
   real do browser), falta de tempo/trace é **INCONCLUSIVO**, não refutação:
   o candidato vira `needs_validation` — sai como `candidato` com
   `blocked_fact` + `validation_plan` (seção "needs_validation" abaixo).
   Presumir a camada tanto para matar quanto para confirmar é o mesmo erro.
5. **Prova.** Sobreviveu? Escreva o teste que **falha** contra o código atual. Sem
   teste vermelho, o achado continua `candidato`, nunca `confirmado`.
6. **Correção test-first.** Corrija; o teste passa. Prove por reversão: desfaça a
   correção, o teste volta a falhar. Então passe o achado a `corrigido`, com o teste em
   `fix_test`; `confirmado` é defeito ainda aberto.
7. **Apuração.** `SKILL_ROOT` é a pasta desta skill. `node "$SKILL_ROOT/scripts/verify-findings.mjs" <caminho do FINDINGS.json>`.
8. **Relatório.** `node "$SKILL_ROOT/scripts/build-report.mjs" <caminho do FINDINGS.json>` escreve
   `report.html` ao lado — veredito pelo **mesmo** `verify()`, então nunca discorda
   do exit code; refutados colapsados, abertos por severidade, ancoragem OWASP por
   lente; tudo escapado (o relatório renderiza payloads como texto). Campos
   opcionais do pack que ele aproveita: `date`, `rounds[]`
   (`{round, date, lenses, why}`) e `hardening[]` (`{id, title, note, status}`)
   para o que não tem caminho de ataque mas não pode se perder.

## Severidade

| Nível | Critério |
|:--|:--|
| **CRITICAL** | Sem autenticação, ou escapa do tenant/organização. SQLi em rota pública; SSRF que alcança metadata de nuvem (credencial de instância); CSRF que troca e-mail/senha ou eleva permissão |
| **HIGH** | Autenticado, mas o atacante age sobre dado de outro usuário, ou lê rede interna, ou exfiltra em volume |
| **MEDIUM** | Exige papel privilegiado que o atacante já teria de ter, ou o impacto é limitado a si próprio |
| **LOW** | Defeito real com impacto marginal (ex.: SSRF cego sem retorno de corpo nem tempo observável, em rede sem serviço interno) |

Rebaixar por "está atrás de VPN" ou "só admin usa" é **defesa em camadas, não
ausência de defeito**: registre a camada como mitigação, não como refutação.

**Teto de severidade.** A severidade global nunca excede o impacto demonstrado:
likelihood×impact do caminho provado, não desvio de checklist. Discriminador
HIGH/MEDIUM: o resultado demonstrado derrota COMPLETAMENTE um controle
explícito com consequência real (bypass de auth, leitura/escrita cross-tenant,
execução de script afetando outros), ou apenas enfraquece? Se você não
consegue declarar o dano concreto, a severidade é menor do que parece.

## Anti-padrões

1. Desvio de checklist do catálogo apresentado como vulnerabilidade — o catálogo gera candidato; quem gera achado é o caminho completo com `file:line`.
2. Conselho de defense-in-depth sem violação de fronteira alcançável — ausência da camada B com a camada A bloqueando é nota de hardening (`hardening[]` do relatório), não achado.
3. Testar ambiente vivo/compartilhado quando evidência local limitada basta — a prova é o teste vermelho na árvore, não probe no deploy.
4. Adivinhar comportamento de proxy, browser, identity provider ou deploy não presente no fonte — vira `needs_validation` com o fato exato faltante (seção abaixo), nunca premissa de veredito.
5. Autoridade intencional do mesmo principal ou self-impact tratado como resultado cross-boundary.
6. Reportar efeito de parser/runtime mais forte que o efeito observado — o `impact` descreve o que a prova mostrou, nada além.
7. Resultado de caçador só em prosa, que não deduplica nem verifica — achado sem caminho fonte → guarda → sink com `file:line` nos três pontos não é achado.

## Regra de saída

- **CRITICAL/HIGH**: corrigir na mesma tarefa, test-first, até `corrigido`. Não fecha a
  entrega com um aberto, e `aceito` não serve para eles.
- **MEDIUM/LOW**: corrigir se barato; senão `aceito` com justificativa honesta e
  **nome de quem ratificou**, no relatório.
- Gravar em `docs/audits/websec/<AAAA-MM-DD>-<escopo>/` os arquivos
  `FINDINGS.json`, `REPORT.md` e `report.html` (gerado, nunca editado à mão). Se o projeto já tem convenção de auditoria
  (`docs/audits/…`), siga a dele.
- `node "$SKILL_ROOT/scripts/verify-findings.mjs" <FINDINGS.json>` tem de sair **0**.
- **Nada de contorno**: achado não se resolve silenciando linter, afrouxando teste
  ou reescrevendo a prosa do relatório. Ou corrige, ou, se MEDIUM/LOW, fica `aceito` com nome.

## Formato do achado (`FINDINGS.json`)

```json
{
  "scope": "delta origin/main...HEAD",
  "session": { "auth_transport": "cookie", "outbound_user_urls": true, "db_roles": "separadas" },
  "findings": [
    {
      "id": "SSRF-01",
      "lens": "ssrf",
      "severity": "HIGH",
      "status": "confirmado",
      "cwe": "CWE-918",
      "owasp_top10": "A10:2021",
      "asvs": "V12.6.1",
      "wstg": "WSTG-INPV-19",
      "title": "URL de webhook do tenant não revalida IP após redirect",
      "source": "internal/transport/http/handlers/webhook.go:88 — campo `target_url` do corpo",
      "guard": "internal/app/webhook/validate.go:31 — bloqueia só por prefixo de string, e o cliente segue redirect",
      "sink": "internal/adapters/httpclient/client.go:57 — http.Client.Do sem CheckRedirect",
      "path": "POST /webhooks {target_url: https://evil/redir} → 302 → http://169.254.169.254/… → corpo devolvido ao tenant",
      "impact": "leitura de credencial de instância na metadata",
      "proof": "backend/internal/app/webhook/validate_test.go::TestRejectsRedirectToLinkLocal (vermelho antes)",
      "fix_test": "backend/internal/app/webhook/validate_test.go::TestRejectsRedirectToLinkLocal"
    }
  ]
}
```

Campos por status: **todos** exigem `cwe` e `owasp_top10`; `candidato` exige
`source`/`guard`/`sink`/`path`; `confirmado` exige também `impact` e `proof`; `corrigido`, tudo
isso e `fix_test`; `aceito` exige
`accepted_reason` e `accepted_by`; `refutado` exige `refuted_reason`. `candidato`
aceita ainda os opcionais `blocked_fact`/`validation_plan` — a semântica
`needs_validation` da seção abaixo.

### `needs_validation` — preso entre `candidato` e `refutado`

Um candidato às vezes não sai do lugar por um fato que **não está no fonte**: o
comportamento do reverse proxy no edge, a política de egress do cluster, o
header que o browser de fato envia, o modo como o identity provider faz
redirect. O destino semântico desses casos é **`needs_validation`**, com três
regras:

- **Exige** `blocked_fact` — o fato exato não resolvido (ex.: "comportamento do
  reverse proxy no edge não está no fonte") — e `validation_plan` — plano
  seguro para o dono verificar localmente (comando, config a inspecionar,
  pergunta precisa ao time de infra). Nada de instrução de probe no deploy.
- **Nunca recebe severidade.** Não é "confirmado de baixa confiança": é uma
  hipótese de fronteira bloqueada, e quem decide a prioridade da verificação é
  quem lê, não o relatório.
- **Não é refutação.** Presumir o WAF "provavelmente existente" para matar o
  achado é o mesmo erro que presumi-lo inexistente para confirmá-lo.

**Como entra no `FINDINGS.json` hoje:** `scripts/verify-findings.mjs` valida
`status` num conjunto fechado (`candidato|confirmado|corrigido|refutado|aceito`) e recusa
qualquer outro valor — não edite o script. O achado **sai como `candidato`**; os campos **`blocked_fact` +
`validation_plan` carregam a semântica needs_validation**. O `severity`
obrigatório do formato descreve o cenário hipotético bloqueado e ordena a fila
de validação — o relatório apresenta o achado como validação pendente, nunca
como defeito com aquela severidade. Candidato bloqueado com cenário hipotético
CRITICAL/HIGH mantém a entrega em aberto (conta como `abertosGraves` no
verificador) — de propósito: fato externo não decidido não fecha conta pendente.

### Contrato de saída da lente (repasse literal ao agente)

Valores **fechados**, em caixa exata — o verificador recusa qualquer outro:

- `lens`: `ssrf` · `csrf` · `sqli`
- `severity`: `CRITICAL` · `HIGH` · `MEDIUM` · `LOW` — **em inglês e MAIÚSCULO**,
  nunca `alta`/`média`/`baixa`
- `status`: `candidato` · `confirmado` · `corrigido` · `refutado` · `aceito` — conjunto
  fechado exigido pelo verificador; o destino `needs_validation` sai como
  `candidato` com `blocked_fact`/`validation_plan` (seção acima)
- `cwe`: **obrigatório em todo status**, formato `CWE-<número>`, e tem de pertencer
  à lente — `ssrf`: CWE-918 · CWE-441; `csrf`: CWE-352 · CWE-1275 · CWE-346 ·
  CWE-384 · CWE-1385; `sqli`: CWE-89 · CWE-943 · CWE-564
- `owasp_top10`: **obrigatório em todo status**, e **determinado pela lente** —
  `ssrf` → `A10:2021`, `csrf` → `A01:2021`, `sqli` → `A03:2021`
- `asvs` (opcional): numeração **ASVS 4.0.3**, formato `V<capítulo>.<seção>.<requisito>`
  (ex.: `V5.3.4`). A 5.0 renumerou tudo — se citar dela, diga qual versão no texto
- `wstg` (opcional): formato `WSTG-<CATEGORIA>-<NN>` (ex.: `WSTG-INPV-05`)

`asvs` e `wstg` são opcionais **de propósito**: inventar um número preciso é pior
que não citar nenhum. Mas se vierem, têm de estar no formato — "V4 mais ou menos"
não serve a quem for conferir.

**A ancoragem vale para `refutado` também.** "Conferimos CWE-918 aqui e não
existe" é informação; "não achamos nada" não é.

`source`, `guard` e `sink` precisam citar `file:line`. `proof` e `fix_test`
precisam nomear o teste como `arquivo::Teste` — "coberto por testes" é recusado.

Uma lente **nunca** emite `confirmado`: ela produz `candidato` ou `refutado`. Só
o passo 5 (teste vermelho que vive na árvore) promove a `confirmado` — sem teste
persistido, o achado continua `candidato`, por mais óbvio que pareça.
