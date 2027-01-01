# Vigia do CI

Push feito não é entrega. Com push combinado, a run só fecha com o **CI verde no servidor** sobre o código
atual: `score.mjs` e `close` recusam CI vermelho, em execução, ausente ou de outro código. Um **único agente**
([ci-watcher.md](../agents/ci-watcher.md), nome padrão Sentinela) acompanha e repassa ao Oráculo; mais ninguém
consulta o CI.

## 1. Combinar no setup

Na mesma pergunta do canal e do revisor (§0a), pergunte se a run **pode fazer push e abrir PR** e, no Forgejo ou
Gitea, **como ler o CI**. `--ci` já responde. Grave:

```bash
C="$SKILL_ROOT/scripts/ci-watch.mjs"
node "$C" choose --dir "$OUT" --push yes                          # GitHub pelo gh; Forgejo por FORGEJO_TOKEN
node "$C" choose --dir "$OUT" --push yes --token-file <arquivo>   # arquivo com só o token
node "$C" choose --dir "$OUT" --push yes --git-credential         # a credencial que o Git já usa neste servidor
node "$C" choose --dir "$OUT" --push no --reason "usuário vai enviar depois"
```

Se o PR fica em outro projeto (fork), acrescente `--pr-repo dono/projeto`: o vigia lê os dois. Com mais de um remoto,
diga qual com `--remote`.

O script lê o token em memória e só o envia ao servidor confirmado no `choose`; nunca o imprima, copie nem peça na
conversa. Basta permissão de leitura do projeto. Projeto sem remoto não precisa desta etapa. Com push combinado, chame
o vigia mesmo sem workflow: é ele que pergunta ao servidor e registra `not-required`.

## 2. Quando

1. Gates do §6 verdes e tudo commitado: faça push e, se combinado, abra o PR.
2. **Logo após o push**, chame o vigia em segundo plano. A revisão final (§6a) corre ao mesmo tempo: as duas
   precisam aprovar o mesmo código, e uma correção pedida por uma invalida a outra.
3. Continue o trabalho que não muda código. Não feche a run nem diga que terminou enquanto o vigia não voltar.
4. Depois do close, o commit do pack gera outro push. Chame o vigia com `--final` e só então entregue.

## 3. Resultado do vigia

| Situação | O que o Oráculo faz |
|---|---|
| `success` | Segue para o close; com `--final`, entrega. Se houver `not_seen`, algum workflow de push ou PR não rodou neste commit: confira se é filtro de caminho |
| `not-required` | Projeto sem CI: segue |
| `failure` | Despacha a correção ao implementer com o job, o link e a causa; testes, commit, push e vigia de novo |
| `missing` | Nenhuma execução apareceu. Confira o gatilho do workflow (branch, PR aberto, caminho). Se for assim mesmo, pergunte ao usuário |
| `pending` por mais de 2 horas, ou à espera de aprovação | Avise o usuário com o link: pode faltar runner |
| Sem acesso, ou servidor que o script não lê | Peça ao usuário um dos acessos do §1 ou que confira por fora. Não procure token por conta própria |

Conserte a **causa**. Nunca pule teste, reduza cobertura, use `continue-on-error` nem mexa no workflow só para
ficar verde. Falha de infraestrutura comprovada no log (rede, runner, disco) admite **uma** nova execução. Falha que
já existia na branch de destino também precisa ser resolvida ou decidida pelo usuário: mostre a execução de lá.

Três correções sem progresso no mesmo job: pare e leve ao usuário o que foi tentado. Só ele aceita fechar sem verde:

```bash
node "$C" waive --dir "$OUT" --reason "usuário aceitou: runner arm64 fora do ar"
```

A dispensa vale para aquele commit, aparece no relatório e cai no próximo push. Serve também quando não há como consultar
o CI e quando o usuário desiste do push depois de um vermelho. O commit que só acrescenta o pack a herda, a menos que
apareça falha nova; aí, com a run já fechada, só o usuário decide: `waive --final --reason "..."`.

`resume` mostra a entrega em `historical_pack.delivery`: `success`, `not-required` e `waived` estão resolvidas; `stale`
quer dizer que a branch recebeu outro commit depois da conferência.
