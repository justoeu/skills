# Revisão final independente

Depois que a implementação se declara pronta, **outro LLM** faz um code review completo do
resultado, com PR ou sem PR. Sem outro LLM, faz um **agente diferente de quem implementou**. É
obrigatória em toda run: `score.mjs` e `close` recusam o fechamento sem ela.

Ela não substitui os reviews do §5, que são por eixo e acontecem antes. Esta lê tudo de
novo, sem ver os vereditos anteriores.

## 1. Escolher o revisor (no setup)

```bash
F="$SKILL_ROOT/scripts/final-review.mjs"
node "$F" detect                                        # CLIs no PATH; não prova login
node "$F" choose --dir "$OUT" --host "Claude" --llm "GPT (Codex)"
node "$F" choose --dir "$OUT" --host "Claude" --agent-only --reason "usuário não quer enviar o código a outro provedor"
```

Pergunte uma vez, junto com o canal do Slack (§0a). `--revisor` já responde. Para cada LLM
oferecido, diga **qual provedor recebe o código** e o quê: o diff, os arquivos do projeto e o spec.
Diga também que somente leitura não impede o CLI de ler outras pastas da máquina. Ofereça
primeiro um modelo de fornecedor diferente do que vai implementar. Sem resposta ou sem
autorização, grave `--agent-only`; nunca envie o código por suposição.

`--host` é o modelo desta sessão. `prepare` recusa seguir sem a escolha, e `record` recusa qualquer
LLM que não seja o host nem o escolhido. Mudou de ideia ou de sessão? Pergunte e execute
`choose` de novo.

Conta o **modelo**, não a ferramenta: OpenCode, Antigravity e Copilot rodam vários. Dois
modelos do mesmo fornecedor (Opus e Sonnet) são o mesmo LLM para esta regra. Modelo que o script
não reconhece se escreve `fornecedor/modelo`. Por intermediário, escreva `openrouter/fornecedor/modelo`:
ele também recebe o código, então autorizar GPT direto não autoriza GPT pelo OpenRouter.

## 2. Quando

Por último: tasks DONE e integradas, reviews e hooks aprovados, limpeza feita, gates do projeto
verdes e acompanhamento atualizado. Tudo commitado. Alterar código depois invalida a
revisão, como qualquer evidência.

Com PR aberto, confira que o HEAD dele é o HEAD local e passe a branch de destino atualizada:
`prepare --base origin/main`. O diff parte do ancestral comum, como no PR, e cobre o PR
inteiro, não só esta run. Esta etapa **não abre PR, não faz push e não comenta no PR** sem
pedido do usuário.

## 3. Preparar e chamar

```bash
node "$F" prepare --dir "$OUT"            # devolve `dir` (a pasta REVIEW) e `reviewer` (a escolha)
```

`prepare` fixa no pack a base, a lista de arquivos e a evidência do código. REVIEW é uma cópia
temporária com `instructions.md`, `scope.json`, `diff.patch`, `spec.md` e `repo/`. Da segunda rodada em
diante, leva também `previous.json`. Sem Git, o escopo sai do retrato que `init` grava em `baseline.json`; run mais
antiga usa os `files` das tasks e, se faltarem, o projeto inteiro (`warning`).

A cópia não tem `.git`, arquivos ignorados nem links. Arquivos com **nome** típico de segredo ficam
retidos em `omitted`; o conteúdo dos demais não é examinado. Antes de enviar a outro provedor,
confira `omitted` e a lista de `repo/`; se um segredo escapou, pare e avise o usuário.

O revisor trabalha em REVIEW, e não em `repo/`, para não carregar hooks, MCP e instruções do
projeto como se fossem dele.

**Outro LLM.** Use o modo não interativo do CLI, somente leitura, com prazo de 20 minutos. Confira
as opções no `--help` da versão instalada. O prompt é sempre: `Leia instructions.md nesta pasta
e siga. Responda só com o JSON pedido.`

```bash
codex exec --sandbox read-only --ephemeral --skip-git-repo-check -C "$REVIEW" -o "$REVIEW/reply.txt" "$PROMPT" </dev/null
(cd "$REVIEW" && claude -p "$PROMPT" --tools "Read,Grep,Glob" --setting-sources user --strict-mcp-config </dev/null) > "$REVIEW/reply.txt"
```

Para os demais, encontre o equivalente: sem escrita, sem MCP e sem aprovação automática. CLI
sem modo somente leitura não serve. Nunca use opção que pule sandbox ou permissão.
Se o LLM escolhido já está na thread, por `--join`, mande um PEDIDO com o caminho de REVIEW.

**Outro agente.** Despache um subagente novo, com nome próprio (padrão: Juiz), sem o
histórico da implementação e com o mesmo prompt. Não serve quem implementou, nem o
Oráculo. Se o host não cria subagentes, abra uma sessão nova; não revise inline.

**Outro LLM falhou** (sem login, sem cota, prazo, resposta inválida): tente mais uma vez. Depois
use outro agente do host e registre o motivo real em `--fallback-reason`.

## 4. Gravar

```bash
node "$F" record --dir "$OUT" --reply "$REVIEW/reply.txt" --agent Juiz --llm "GPT (Codex)"
node "$F" record --dir "$OUT" --reply "$REVIEW/reply.txt" --agent Juiz --llm "Claude" --fallback-reason "Codex sem login"
node "$F" check --dir "$OUT"
```

`record` já carimba; não use `stamp`. Com `--agent-only`, o motivo do `choose` vale como
`--fallback-reason`. Ele recusa resposta malformada, incoerente, incompleta ou sobre código que
mudou desde o `prepare`, e diz o que pedir ao revisor. Não edite achado, veredito nem lista de
arquivos por ele. Depois de gravar, apague só a pasta REVIEW que o `prepare` criou.

`check`, `score` e `close` apuram, sem confiar no que o revisor declara:

- todo autor vem de `authors` em cada task e dos implementers registrados na thread;
- o revisor não é autor nem o Oráculo (pelo registro na thread ou pelo nome padrão);
- `other-llm` se o fornecedor é diferente do de todos os autores; senão `other-agent`, que exige motivo;
- o LLM do revisor é o host ou o que o usuário autorizou;
- veredito APPROVE e nenhum achado aberto; high/critical só fecha corrigido ou retirado pelo revisor, nunca rebaixado;
- todo arquivo alterado foi lido; só lockfile, binário, gerado ou retido pode ser dispensado, com motivo.

Os nomes são informados por quem conduz a run: o script impede engano e contradição, mas não
prova qual modelo respondeu nem que ele leu com atenção.

## 5. Se rejeitar

Confira cada achado no código.

- **Procedente:** a limpeza já removeu as slices, então **um** implementer corrige direto na branch de
  integração, com teste e commit próprio. Quem corrigiu entra em `authors` da task (`run-meta.mjs task`
  acrescenta sem apagar os anteriores).
- **Improcedente:** escreva a evidência em um arquivo e passe-o em `prepare --response ARQUIVO`; o
  revisor o recebe como `response.md`. Só ele retira o achado, com `withdrawn` e o motivo.
- **Mudança de escopo ou de arquitetura:** decisão do usuário.

Junte as correções numa leva, refaça as evidências por
[correção pontual](lifecycle.md#correção-pontual), execute `prepare` de novo e chame o mesmo
revisor. Depois de três rodadas sem convergir, leve o impasse ao usuário. Não há waiver para
esta etapa: sem acordo, a run fica aberta e o relatório parcial mostra o motivo.
