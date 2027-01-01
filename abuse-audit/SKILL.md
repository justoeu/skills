---
name: abuse-audit
description: "Encontra superfície de abuso: rota que aceita trabalho sem teto, escrita pública sem cota, chave de rate limit que o cliente controla, fan-out e leitura sem limite, limitador que vaza memória. Use quando o pedido for sobre rate limiting, DoS, exaustão de recursos, força bruta, 429, ou 'esta rota está protegida?'."
metadata:
  version: 1.1.0
---

# /abuse-audit

Procura **um** tipo de defeito: um caminho pelo qual alguém faz a instância trabalhar mais do que deveria poder pedir.

Não é uma auditoria de segurança geral. XSS, IDOR, injeção e vazamento de segredo ficam fora deste escopo. Aqui a pergunta é sempre a mesma:

> **Quem pode pedir isso, quantas vezes, e quanto custa cada vez?**

Um achado só existe quando as três respostas juntas formam um problema. "Sem limite" sozinho não é achado — `GET /healthz` não tem limite e está certo.

## Uso

```
/abuse-audit                    # varre o repo inteiro
/abuse-audit <caminho>          # escopo estreito
/abuse-audit --diff             # só o que mudou vs. a branch base
/abuse-audit --lens quota       # uma lente só (nomes na tabela abaixo)
```

Em `--diff`, use a base definida pelo projeto ou a branch padrão do remoto,
valide a referência e calcule o merge-base antes de listar alterações. Inclua
modificações locais e arquivos novos no escopo relevante. Registre base, HEAD e
exclusões; base inexistente é lacuna de cobertura, nunca diff vazio bem-sucedido.
Se não houver base verificável, faça inventário completo do escopo solicitado.

---

## A barra de evidência

**Todo achado precisa das três colunas. Sem as três, não reporte.**

| coluna | pergunta | exemplo de resposta válida |
|---|---|---|
| **entrada** | quem alcança isto, com qual credencial? | anônimo, `POST /go/{slug}` |
| **guarda ausente** | qual controle deveria estar aqui e não está? | nenhum limitador; `contentAudit` cobre, cota não |
| **custo por requisição** | o que uma requisição consome? | 1 INSERT em `click_log` + 1 conexão do pool de 16 |

Um achado sem a coluna do **custo** é ruído: é o que produz "adicione rate limit em tudo", que é como se chega a um limitador que tranca usuário legítimo.

**Escreva o caminho de ataque como uma frase de uma linha**, não como uma categoria:

> ✅ "Anônimo faz laço em `/go/conhecido`; cada acerto escreve uma linha em `click_log`; nada limita; 10 mil requisições = 10 mil linhas e 10 mil aquisições do pool."
> ❌ "Falta rate limiting no endpoint público."

---

## As sete lentes

Rode as que fizerem sentido para o escopo. Cada uma tem uma forma no código, uma consulta que a encontra, e **o falso positivo que ela mais produz** — leia o falso positivo antes de reportar.

Os comandos abaixo são exemplos para Go. Adapte o inventário aos registradores,
frameworks e linguagens encontrados; busca textual vazia não prova ausência de
rotas, controles ou trabalho assíncrono.

### 1. `quota` — rota que aceita trabalho sem teto por chamador

**A forma:** um handler mutante (POST/PUT/PATCH/DELETE) alcançável com credencial válida, sem nenhum controle de quantidade. Uma sessão válida vira requisições ilimitadas.

**Como achar:** liste TODA rota registrada e cruze com os controles efetivamente executados antes do trabalho caro, incluindo middleware, handler, serviço e infraestrutura. Confirme o caminho alcançável antes de reportar uma guarda ausente.

```bash
grep -rnE '\.(Post|Put|Patch|Delete)\(' --include='*.go' | grep -v _test.go
```

**Falso positivo mais comum:** rota já coberta por uma quota atômica compartilhada ou orçamento global suficiente. Demonstre alcance, chave e limite efetivo. Cap de corpo limita tamanho, não frequência; credencial fresca só reduz repetição quando unicidade, expiração, custo ou quota forem comprovados.

**A regra que decide:** cobertura depende do fluxo executado, não da posição da chamada. Middleware e handler com proteção equivalente contam igualmente. Uma preferência por centralizar controles é recomendação arquitetural; uma rota que contorna o controle precisa de evidência própria.

### 2. `public-write` — superfície não autenticada que ESCREVE

**A forma:** rota sem sessão cujo caminho feliz insere ou atualiza linha, envia e-mail, dispara job, ou toca armazenamento de objeto.

**Como achar:** para cada rota fora do grupo autenticado, siga até o repositório e procure `INSERT`/`UPDATE`/`DELETE`/`Enqueue`/`Publish`/`PutObject`.

**Falso positivo:** escrita idempotente e barata cujo custo é menor que o de recusá-la (um upsert de heartbeat). Diga o custo e deixe passar.

Separe quantidade de operações de crescimento de armazenamento: incrementar um contador ou atualizar uma linha fixa ainda custa I/O e pode gerar contenção, mas não cria necessariamente novas linhas. Meça amplificação, índices e custo acumulado; idempotência sozinha não limita o trabalho repetido.

### 3. `key` — chave de rate limit que o cliente controla

**A forma:** um balde cuja chave contém `User-Agent`, um header custom, um campo do corpo, um cookie, ou `X-Forwarded-For` sem par confiável.

**Como achar:** liste as CHAMADAS ao limitador e leia a expressão da chave. Grepar por acesso a headers perto da palavra "key" não basta: chaves criptográficas e chaves de cache geram falsos positivos.

```bash
grep -rnE '\.(Begin|Fail|FailFor|CommitFail|CommitFailFor|Allow|Reserve)\(' --include='*.go' | grep -v _test.go
```

O passo mecânico lista os call sites; o passo de julgamento lê o que compõe a chave em cada um. Não há atalho — a pergunta é semântica.

**Por que é grave:** uma dimensão livre é uma **saída** do próprio balde. O atacante manda um valor novo por tentativa e ganha um orçamento inteiro por requisição. O balde deixa de existir enquanto continua parecendo existir — o pior modo de falha desta categoria.

**Não é falso positivo** só porque o valor "normalmente não muda". A pergunta é se o cliente PODE mudá-lo de graça.

**Registrar ≠ confiar.** Gravar o User-Agent na trilha de auditoria está certo e é útil justamente por não ter autoridade nenhuma. Só entre a chave de limite é achado.

### 4. `leak` — estrutura keyed por entrada do atacante, sem varredura

**A forma:** um `map`/cache/set cuja chave vem de fora (e-mail, slug, endereço, token) e que nada remove. Alguns milhões de requisições transformam a defesa num vazamento de memória.

**Como achar:** todo `map[string]` de longa vida no processo. Para cada um: quem escreve a chave? existe sweep/TTL/LRU? existe TETO?

**A pergunta que separa achado de ruído:** *qual mecanismo limita a cardinalidade ativa?* ID de usuário não basta se o atacante puder criar contas continuamente. Verifique orçamento de criação, retenção/expiração, teto de entradas e evicção; TTL sozinho também não garante teto sob alta taxa de novas chaves. E-mail tentado costuma ser controlável, mas um cache com teto efetivo pode estar protegido.

**Cuidado com o segundo nível:** um conjunto POR chave (contas distintas por IP) precisa de teto próprio. Um teto no mapa externo e nenhum no conjunto interno é o mesmo defeito uma camada abaixo.

### 5. `fanout` — trabalho concorrente derivado da entrada

**A forma:** `go func` dentro de um laço sobre dados da requisição; `errgroup` sem `SetLimit`; worker pool cujo tamanho vem do payload; recursão sobre estrutura de árvore controlada pelo usuário (pasta dentro de pasta).

**Como achar:**
```bash
grep -rn 'go func' --include='*.go' | grep -v _test.go
grep -rn 'errgroup\|semaphore\|WaitGroup' --include='*.go' | grep -v _test.go
# Em Go, um canal com buffer também pode funcionar como semáforo; a busca
# acima não encontra esse padrão sozinha.
grep -rn 'make(chan struct{},' --include='*.go' | grep -v _test.go
```

**A regra:** concorrência tem de ser derivada de um orçamento do PROCESSO, nunca do tamanho da entrada. Uma requisição que escolhe quantas goroutines nascem escolhe o consumo da máquina.

### 6. `read` — leitura sem cap

**A forma:** `io.ReadAll` sem `MaxBytesReader`; decode de JSON sem limite de corpo; `SELECT` sem `LIMIT` numa tabela que cresce; decode de imagem sem cap de pixels; descompressão sem cap (zip bomb).

**Como achar:**
```bash
grep -rn 'io.ReadAll\|ioutil.ReadAll\|json.NewDecoder' --include='*.go' | grep -v _test.go
grep -rniE 'select .* from' --include='*.go' | grep -vi 'limit' | grep -v _test.go
```

**Falso positivo grande aqui:** consulta sem `LIMIT` sobre tabela de cardinalidade fixa (papéis, permissões, jobs de backup). Diga qual é a tabela e por que não cresce.

### 7. `wait` — chamada externa sem timeout, pool sem teto

**A forma:** cliente HTTP sem `Timeout`; `context.Background()` num caminho de requisição; pool de banco sem `MaxConns`; ausência de `ReadHeaderTimeout` no servidor.

**Por que conta como abuso:** sem timeout, N conexões lentas seguram N slots para sempre. O atacante não precisa de volume, precisa de paciência — e é o vetor barato contra um pool pequeno.

---

## Anti-padrões

1. Desvio de checklist apresentado como achado — a lente gera suspeita; achado são as três colunas da barra de evidência, com o caminho de uma linha.
2. Conselho de defense-in-depth sem violação alcançável — ausência da camada B com a camada A bloqueando é nota de hardening, não achado ("adicione rate limit em tudo" já está na lista do que esta skill não reporta).
3. Testar ambiente vivo/compartilhado quando evidência local limitada basta — o custo se demonstra com contagem no código, medição local ou carga sintética controlada, não batendo no deploy real.
4. Adivinhar comportamento de proxy, browser, identity provider ou deploy não presente no fonte — vira lacuna declarada na cobertura, com o fato exato faltante, nunca premissa do veredito.
5. Autoridade intencional do mesmo principal ou self-impact tratado como abuso cross-boundary — operador legítimo consumindo a própria cota é custo de produto, não ataque.
6. Reportar efeito mais forte que o observado — "derruba a instância" quando a medição mostra contenção é inflação; descreva o custo medido.
7. Resultado só em prosa, que não deduplica nem verifica — sem entrada, guarda ausente e custo por requisição, não é achado.

## Teto de severidade

A severidade nunca excede o impacto demonstrado: likelihood×impact do caminho que você consegue enunciar, não desvio de checklist nem adjetivo. Discriminador ALTO/MÉDIO: o resultado demonstrado derrota COMPLETAMENTE um controle explícito com consequência real (derrubar o serviço, exaurir o pool, encher o disco, trancar usuário legítimo), ou apenas enfraquece? Se você não consegue declarar o dano concreto — quem para de trabalhar, o que enche, quanto custa — a severidade é menor do que parece.

## Procedimento

1. **Meça antes de opinar.** Primeiro produza a tabela de superfície: toda rota, verbo, autenticação exigida, controles que a cobrem. Sem essa tabela, as lentes 1 e 2 viram palpite.
2. **Rode as lentes em paralelo**, uma por vez de forma independente — elas não compartilham estado e uma achar nada não diz nada sobre as outras.
3. **Descarte tudo que não tem as três colunas** da barra de evidência.
4. **Tente refutar cada achado sobrevivente.** Procure controles acima e abaixo do handler e verifique se limitam a dimensão do ataque (tamanho, repetição, concorrência, retenção ou gasto). Controle comprovadamente suficiente refuta; falta de ambiente/prova deixa a hipótese inconclusiva e a lacuna explícita.
5. **Ordene pelo custo sustentado alcançável**, considerando orçamento, frequência, amplificação, concorrência e acesso do chamador. Verbo HTTP e autenticação não determinam sozinhos severidade; uma leitura autenticada pode custar mais que uma escrita anônima.
6. **Diga o que você NÃO varreu.** Um relatório que não declara sua própria cobertura lê como completo e não é.

## Formato de saída

Uma tabela, e depois um parágrafo por achado ALTO.

```
| # | lente | caminho | quem alcança | custo/req | guarda ausente | sev |
```

Para cada ALTO, o parágrafo tem de responder: qual seria a correção **mínima**, e qual é o **falso positivo que ela cria**. Uma correção que não declara seu próprio custo é como se ship um limitador que tranca usuário legítimo.

## O que esta skill NÃO reporta

- "Adicione rate limit em tudo." Um teto sem um custo medido atrás dele é decoração que um dia nega serviço de graça.
- **Bloqueio automático baseado em heurística.** O modo de falha não é "um bloqueio que não funciona" — é uma instância que ninguém alcança, trancada de madrugada pelo controle, com o operador do lado de fora. Proponha o SINAL e o botão; nunca o gatilho.
- Fingerprinting de dispositivo, ou qualquer identificador novo do cliente. É a lente 3 vestida de solução.
- DDoS volumétrico. Não é defensável na camada da aplicação, e fingir que é gera trabalho que não protege.
