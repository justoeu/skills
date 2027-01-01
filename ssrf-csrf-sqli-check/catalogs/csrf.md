# CSRF — um site terceiro age como o seu usuário logado

> **Ancoragem** · CWE-**352** (irmãos: CWE-1275 SameSite, CWE-346 origin validation,
> CWE-384 session fixation — o que o *login CSRF* produz, CWE-1385 WebSocket
> hijacking) · OWASP Top 10
> **A01:2021 Broken Access Control** (o CSRF deixou de ter categoria própria em
> 2021 e foi absorvido por A01) · ASVS 4.0.3 **V4.2.2** · WSTG **WSTG-SESS-05** ·
> *Cross-Site Request Forgery Prevention Cheat Sheet*.
> Use `cwe: "CWE-352"` e `owasp_top10: "A01:2021"` — o verificador exige.

O navegador anexa credencial **sozinho**. Se `evil.com` consegue fazer o navegador
da vítima emitir uma requisição para você, essa requisição chega **autenticada**.
O atacante não lê a resposta (a same-origin policy cuida disso) — ele só precisa
que o **efeito** aconteça.

## Passo zero: existe superfície?

| Como a credencial viaja | CSRF-ável? |
|:--|:--|
| Cookie de sessão / refresh | **Sim** — o navegador envia sozinho |
| HTTP Basic, Digest, mTLS, NTLM | **Sim** — idem |
| Autorização por IP de origem | **Sim** — a vítima está na rede |
| `Authorization: Bearer` lido de memória JS | **Não** — o navegador não anexa nada |
| Bearer lido de `localStorage` por JS da própria página | Não é CSRF (mas é XSS-ável) |

Aplicação com token em memória + **cookie só no `/refresh`** tem superfície
**exatamente no refresh e no logout** — que é onde o CSRF costuma passar batido.

## Onde o defeito mora

- **Estado mudando em GET.** `GET /users/5/delete`, `GET /logout`, qualquer
  `<img src>` que executa ação. `SameSite=Lax` **não protege navegação top-level
  GET** — é o buraco mais comum.
- **Login CSRF**: o atacante loga a vítima na conta *dele*, e a vítima passa a
  produzir dados (histórico, cartão) dentro da conta do atacante.
- **Logout CSRF**: barato, mas é vetor de negação e de re-login em conta plantada.
- **Endpoint JSON que aceita `Content-Type` simples.** Formulário HTML só emite
  `application/x-www-form-urlencoded`, `multipart/form-data` e `text/plain`. Se o
  servidor aceita qualquer um deles — ou ignora o `Content-Type` — o formulário
  cross-site funciona sem preflight.
- **Subdomínio.** `SameSite` raciocina por **site**, não por origem:
  `evil.seudominio.com` (subdomínio comprometido, ou de cliente) é *same-site* e
  passa por `Lax`/`Strict`. Cookie sem `__Host-` também pode ser **sobrescrito**
  por subdomínio (cookie tossing).
- **CORS confundido com defesa.** CORS controla quem **lê a resposta**, não quem
  **envia a requisição**. Um POST simples sai igual. Pior: `Access-Control-Allow-Origin`
  refletido + `Allow-Credentials: true` transforma CSRF em leitura completa.
- **Token existe mas não é verificado** em algum método (só POST, e o PUT/DELETE
  escapou), ou é verificado **só quando presente**.
- **Referer/Origin checado só se presente** — o atacante omite o header.
- **Handshake de WebSocket** (CWE-1385, *cross-site WebSocket hijacking*). O
  `new WebSocket("wss://voce/…")` de `evil.com` **leva os cookies** e **não passa
  por CORS nem por same-origin policy** — o handshake é HTTP mas a resposta não é
  lida por fetch, então nada do modelo de origem se aplica. Diferente do CSRF
  comum, aqui o atacante **lê** tudo o que o socket empurrar. A checagem de
  `Origin` no handshake é a única defesa, e é a que mais falta.
- **Token anti-CSRF na URL.** Em query string ele vaza pelo `Referer` para todo
  terceiro que a página carregue, pelo histórico do navegador e pelo log do
  proxy/servidor. Token vai em header ou em corpo, nunca em URL.

## O que é defesa de verdade

Camadas, nesta ordem:

1. **`SameSite=Lax` no mínimo** (`Strict` para cookie de refresh, se o fluxo
   permite), `HttpOnly`, `Secure`, e `Path` estreito. Prefixo `__Host-` impede que
   subdomínio sobrescreva.
2. **Nenhum efeito colateral em GET/HEAD.** Regra estrutural, não configuração.
3. **Checagem de origem em toda requisição que muda estado**: `Origin` (ou
   `Sec-Fetch-Site: same-origin`) obrigatório, comparado contra allowlist.
   **Ausente = recusa**, nunca "passa por não ter".
4. **Token anti-CSRF** quando há cookie e o front é cross-origin, ou quando
   subdomínio não é confiável: sincronizador por sessão, ou double-submit
   **assinado** (double-submit ingênuo cai por cookie tossing de subdomínio).
5. **Re-autenticação** (senha/step-up) nas ações irreversíveis: troca de e-mail e
   senha, exclusão em massa, mudança de permissão, saque.

## Teste que prova

Para cada rota que muda estado, quatro requisições:

| Requisição | Esperado |
|:--|:--|
| Sem header `Origin` | **recusa** (não "aceita porque não tinha") |
| `Origin: https://evil.com` | recusa |
| `Origin` do próprio site | aceita |
| Mesma ação por `GET` | **404/405** — não existe |

Mais: `Content-Type: text/plain` com corpo JSON deve ser recusado, e o cookie de
sessão deve vir com os atributos esperados (asserção sobre a string `Set-Cookie`
inteira — parcial deixa `SameSite` sumir sem ninguém ver).
