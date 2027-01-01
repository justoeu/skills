# SSRF — o atacante escolhe para onde o servidor liga

> **Ancoragem** · CWE-**918** (irmão: CWE-441 confused deputy) · OWASP Top 10
> **A10:2021 Server-Side Request Forgery** (categoria própria desde 2021, entrou
> pela pesquisa da comunidade e não pelos dados) · ASVS 4.0.3 **V5.2.6** e
> **V12.6.1** · WSTG **WSTG-INPV-19** · *Server-Side Request Forgery Prevention
> Cheat Sheet*.
> Use `cwe: "CWE-918"` e `owasp_top10: "A10:2021"` — o verificador exige.

O servidor é um cliente HTTP com privilégio de rede que o atacante não tem: ele
enxerga `localhost`, a VPC, o banco, o painel de admin interno e a **metadata da
nuvem**. SSRF é transformar o servidor em procurador.

## Onde a superfície nasce

Procure valor de usuário que vira destino de I/O de saída:

- webhook configurável, callback, "URL de notificação"
- importar por URL: avatar, planilha, logo, feed, OPML
- render de página/PDF/screenshot a partir de URL
- preview de link (unfurl), oEmbed, favicon fetch
- "testar conexão" de integração — S3/MinIO endpoint, SMTP host, LDAP, banco
- descoberta OIDC/SAML por `issuer`, JWKS URI vindo de config de tenant
- proxy de mídia, CDN reverso, `?url=` em qualquer rota
- parser de XML/SVG/DOCX (XXE alcança rede), `<img>` em HTML renderizado server-side
- git clone / `pip install` / `npm install` a partir de URL fornecida

Busca agnóstica: por cliente HTTP (`http.Get`, `requests.get`, `fetch`, `curl_exec`,
`HttpClient`, `URLConnection`, `Net::HTTP`) e ande **para trás** até a borda,
perguntando quem controla o argumento.

## Guardas que parecem defesa e não são

| Guarda | Por que fura |
|:--|:--|
| Blocklist de string (`startsWith("http://127.")`, `contains("localhost")`) | `http://127.1`, `http://0177.0.0.1` (octal), `http://2130706433` (decimal), `http://[::1]`, `http://[::ffff:127.0.0.1]`, `http://0.0.0.0`, `http://localtest.me` (DNS público que resolve para 127.0.0.1) |
| Validar o **hostname** e depois conectar por nome | **DNS rebinding**: a primeira resolução devolve IP público, a segunda (na hora de conectar) devolve 127.0.0.1. É TOCTOU |
| Validar só a URL inicial | O redirect 30x leva para onde o atacante quiser. Também `http://evil.com@interno/`, que muitos parsers leem como host `interno` |
| Permitir "só https" | Não impede `https://169.254.169.254` nem host interno com TLS |
| Bloquear só IPv4 privado | Falta `::1`, `fc00::/7` (ULA), `fe80::/10` (link-local), IPv4-mapped `::ffff:10.0.0.1`, e NAT64 |
| CORS / firewall de entrada | Não tem relação: SSRF é tráfego de **saída** |
| Validar a URL como **string** e montar a requisição concatenando | CRLF (`%0d%0a`) no caminho ou no host injeta **header** — e, contra um Redis/SMTP interno que fala texto, vira comando. O mesmo vale para `gopher://` e `dict://`, que transformam SSRF em "escreva bytes arbitrários num socket interno" |

Alvos de metadata a testar sempre: `169.254.169.254` (AWS/Azure/GCP),
`fd00:ec2::254`, `metadata.google.internal`, `100.100.100.200` (Alibaba),
`169.254.170.2` (ECS task role). E os "vizinhos": `127.0.0.1`, `[::1]`,
`10/8`, `172.16/12`, `192.168/16`, `100.64/10` (CGNAT), `.internal`, `.local`.

## O que é defesa de verdade

1. **Allowlist** de esquema + host quando o caso de uso permite (integração com
   provedor conhecido). Prefira sempre a allowlist à blocklist.
2. Quando precisa ser aberto (webhook do cliente): **resolva o nome, valide TODOS
   os IPs resolvidos** contra as faixas proibidas, e **conecte no IP validado** —
   não no nome. É o que mata rebinding. Em Go, `net.Dialer.Control` /
   `DialContext` inspecionando o endereço real; em Node, `lookup` customizado.
3. **Redirects**: desligue, ou revalide **a cada salto** com a mesma função.
4. **Teto de resposta e de tempo**: `MaxBytesReader`/limite de corpo + timeout
   total. Sem isso, SSRF vira DoS e exfiltração longa.
5. **Não vaze o corpo** de volta ao usuário quando não precisa: SSRF cego vale
   muito menos. Cuide também do **oráculo por diferença**: status code, latência e
   mensagem de erro distintas já contam.
6. **Nunca encaminhe credenciais** (header de auth, cookie, token de instância) na
   requisição de saída.
7. **Egress policy na rede** (NetworkPolicy, security group, proxy de saída) como
   segunda camada — mitigação, não substituto.
8. **Allowlist de esquema explícita** (`http`, `https` e mais nada). `file://`,
   `gopher://`, `dict://`, `ftp://` e `jar://` não são casos de uso de webhook —
   são as primitivas que transformam SSRF em leitura de arquivo e em escrita
   arbitrária em socket interno.
9. **IMDSv2 / metadata com token obrigatório** no provedor de nuvem. Não é
   correção do SSRF, mas é o que impede que ele vire credencial de instância —
   e é uma flag, não um projeto.

## Teste que prova

Tabela de URLs hostis que **devem** ser recusadas, e uma permitida que deve passar:

```
http://127.0.0.1/            http://127.1/               http://0177.0.0.1/
http://2130706433/           http://[::1]/               http://[::ffff:127.0.0.1]/
http://169.254.169.254/…     http://metadata.google.internal/
http://10.0.0.5/             http://192.168.1.1/         http://0.0.0.0/
http://evil.com@10.0.0.5/    file:///etc/passwd          gopher://…
```

Mais dois casos que quase sempre faltam:

- **redirect**: servidor de teste devolve `302` para `http://127.0.0.1` → tem de ser
  recusado no salto, não na primeira URL.
- **rebinding**: injete um resolvedor que devolve IP público na 1ª chamada e
  privado na 2ª → tem de ser recusado na hora de discar.
