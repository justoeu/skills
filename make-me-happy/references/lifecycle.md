# Estado, evidência e recuperação

## Identidade

`run-meta.mjs init` cria OUT absoluto com UUID e prefixo exclusivo; duas runs no mesmo
dia/branch não compartilham resultados. `--fresh` preserva a anterior. Não copie score,
review, waiver ou resultado de UI entre runs. O spec, ROOT e OUT enviados aos agentes
são absolutos. Uma run antiga pode ser adotada, mas seus resultados precisam ser
reexecutados para adquirir evidência válida.

## Um escritor para agregados

Oracle é o único escritor de TASKS.json/TASKS.md, meta, tests, coverage e tracking.
Agentes escrevem arquivos próprios (results/T-id.json, reviews/eixo.json, hooks/id.json).
O helper usa lock por pack, escrita por rename e controle de versão da task. Lock
ocupado deve ser retomado depois do escritor; lock de processo encerrado é recuperado.
Não contorne lock ativo. `worktrees.mjs` usa lock próprio (`.worktrees-lock`) durante add/sync/merge
e pega o do pack só para gravar; não commite o pack enquanto ele roda. `score.mjs` sai com 3 se o pack
estiver ocupado: nada foi avaliado, repita. `slack.json` também tem o seu, com espera curta. Quem usa o do
pack e o do Slack pega o do pack primeiro. Após crash entre JSON e Markdown, `run-meta.mjs sync` regenera
TASKS.md a partir do JSON.

O HTML usa o mesmo lock e escrita atômica, sem alterar agregados. A
[subtarefa periódica](automatic-report.md) usa agendamento nativo ou subtask com espera
nativa antes de recorrer ao timer Node. A cadência é de dez minutos; a parada inclui
cancelar o recurso nativo e gerar a captura final. `progress/T-id.json` pertence ao implementer da task e é apenas relato
informativo. O monitor não aplica resultados pendentes nem atualiza evidências.

Resultado de task:

```json
{"id":"T-001","expected_version":0,"patch":{"status":"DONE","tests_added":1,"red_green":true,
 "red":{"ok":false,"command":"npm test -- task","output_excerpt":"expected 2, got 1"},
 "green":{"ok":true,"command":"npm test -- task","output_excerpt":"1 passed"},
 "commits":[{"sha":"..."}],"authors":[{"agent":"Bigorna-1","llm":"Claude Opus"}]}}
```

Cada aplicação incrementa version. Resultado antigo é rejeitado, nunca sobrescreve a
atualização de outro agente. Identidade, worktree e depends_on mudam no planejamento,
não no resultado do implementer. Atualizações do plano devem preservar evidência e
invalidar gates conforme o novo input.

## Snapshot e carimbo

```bash
node "$SKILL_ROOT/scripts/run-meta.mjs" snapshot --dir "$OUT" --file round-2-start.json
# Execute a verificação sobre essa revisão. Grave o resultado real.
node "$SKILL_ROOT/scripts/run-meta.mjs" stamp --dir "$OUT" --file reviews/spec.json --snapshot "$OUT/round-2-start.json"
```

O carimbo contém run_id, HEAD informativo, hash do conteúdo do produto e hash dos
inputs (plano/contratos/mapa/configuração). Arquivos do pack e worktrees auxiliares
não entram no hash do produto. Isso permite commitar o relatório sem invalidar o
código testado. Arquivos canônicos do app fora do pack entram: finalize-os antes da
rodada final. Fonte alterada durante a verificação recusa o stamp.
O conteúdo da spec é incluído separadamente, mesmo fora do repo, dentro do pack ou
ignorado pelo Git. O carimbo também guarda result_hash: editar o resultado depois
de carimbar exige verificação e carimbo novos.

Snapshot não prova que um comando foi executado: logs/resultados, prompts dos reviewers
e revisão do Oracle continuam necessários. Ele impede reutilização acidental de uma
prova em outra run/revisão. Nunca carimbe documento antigo sem nova execução.

`score.mjs`, resume e HTML compartilham a decisão; score salvo é cache de apresentação,
não autoridade. `close` só cria closure.json quando todos os gates obrigatórios estão
concluídos, e sela os artefatos. Modificar um artefato invalida o selo. Mudanças futuras
no produto não reabrem um relatório histórico válido; ele declara a revisão avaliada.

## Correção pontual

O atalho do gate do projeto (SKILL §6) não vale para o pack: o carimbo guarda o hash do
código, e qualquer arquivo alterado, até de teste, deixa toda evidência velha.
`score.mjs` lista em `evidence_checks` o que ficou velho. Junte as correções numa leva,
commite e refaça uma vez:

1. Anote o `evidence.head` antigo: `git diff <head>` mostra a leva. Capture um snapshot novo.
2. Execute de novo, por inteiro, o que é comando: TEST_CMD, cobertura, contratos,
   `diff-facts`, `deps-freshness` e `ui-acceptance scope`.
3. Reviews e hooks abrem uma rodada nova, curta: cada papel lê o diff da leva e os achados
   anteriores, confirma ou muda o veredito e registra em `rounds` o que releu.
   A UI dirige de novo as jornadas tocadas; se nenhuma foi, a rodada diz isso e cita o HEAD
   em que a jornada rodou.
4. Em `project-gates.json`, cada gate diz se foi reexecutado (comando e resultado) ou se vem
   do gate completo (HEAD, resultado e por que a leva não o invalida). O carimbo atesta esse
   registro, nunca uma execução que não houve. Reconfira `tracking.json`.
5. Se a revisão final já tinha ocorrido, peça nova rodada ao mesmo revisor, por último.
6. Com push combinado, envie a leva e chame o vigia do CI de novo.
7. Carimbe cada arquivo só depois do passo que o refez, com o snapshot novo. O que não foi
   refeito fica velho e segura o close, como deve.

## Worktrees

- add persiste intenção antes de criar cada slice; retry com o mesmo OUT reconcilia.
- sync recebe deps DONE/integradas e atualiza o checkout consumidor. Sem isso, não
  iniciar tarefa dependente. Pode manter dependências dentro da mesma slice.
- merge testa a slice limpa, integra o SHA testado, testa o destino e persiste cada
  fase antes de remover recursos. Testes que alteram fonte causam parada.
- tasks pendentes mantêm a slice após merge parcial. Branch/diretório só desaparecem
  quando não restarem tasks e a integração tiver passado.
- erro/conflito preserva recursos; retry identifica a ancestralidade real em Git.
- remove não usa --force/-D; recusa conteúdo local, commits não integrados e pastas
  desconhecidas não vazias. Não usar --fresh como autorização de descarte.

## Gates finais

`tests.json`, coverage, immutability, reviews, hooks e UI-scope precisam de evidência
atual. UI=false ou off registrado dispensa a jornada, não a apuração do escopo.
project-gates e tracking têm sua própria etapa de conclusão; OPEN impede fechamento
final. A [revisão final](final-review.md) vem depois deles e também precisa de evidência atual. Run
aberta antes da 1.15 passa a exigi-la; pack já selado continua válido sem ela. O [CI remoto](ci-watch.md)
segue a mesma regra desde a 1.16.
Run aberta antes da 1.18: ao retomar, confira payloads, tasks e URLs do diff contra
[id-in-url](../catalogs/id-in-url.md). Corrija as novas que têm ID interno e pergunte só quando a
spec ou um padrão documentado pede o ID. Depois refaça o hook security, e a revisão
final se já ocorreu, mesmo com carimbo válido: o prompt antigo não conhecia a regra.
Pode entregar relatório parcial honesto quando uma dependência externa impede
concluir, preservando a run para retomada.

Após gerar o HTML final, versione o pack na branch da run, selecionando apenas seus
arquivos, ou siga a política de artefatos ignorados do repo. Um pack antigo não
versionado impede a próxima baseline limpa; não o apague nem esconda alterações de
produto para destravar. `resume.historical_pack.report` localiza o último HTML fechado.
