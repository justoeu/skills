# Origem e licença

Esta skill é baseada em [cloudflare/security-audit-skill](https://github.com/cloudflare/security-audit-skill),
Copyright (c) 2025-2026 Cloudflare, Inc., distribuída sob a licença MIT ([LICENSE](LICENSE)).
O método, os documentos de classes de ataque, os scripts e os testes são trabalho da Cloudflare e dos
contribuidores do projeto. Este repositório não é afiliado à Cloudflare nem endossado por ela.

| | |
|---|---|
| Caminho no upstream | `skills/security-audit/` |
| Commit incorporado | `ff8913ca900023b4b50b7d0db54fb9c321d7d29f` (2026-12-17) |
| Incorporado em | 2026-12-31 |

## O que é nosso

- `HARNESS.md`: como a skill se encaixa neste harness.
- `UPSTREAM.md`: este arquivo.
- `SKILL.md`: o frontmatter (`description`, `license`, `metadata`), a seção `Harness context` e a regra abaixo.
- `harness/`: wrapper que mantém arquivos de segredo fora dos pacotes e o teste da regra de IDs em URL.
- Regra de IDs em URL: a parte `ID_IN_URL` em `prompt-parts.md` e as chamadas a ela em `ATTACK-CLASSES.md`
  (`Access control`), `HUNTING.md`, `SKILL.md`, `UNIT-REVIEW.md`, `VALIDATION-AND-REPORTING.md`, `unit-review/candidate-rules.md`,
  `unit-review/verify.md`, `diff-review/instructions.md` e `diff-review/verify.md`. O
  `diff-review/instructions.host.md` é gerado: rode `node diff-review/build-packet.cjs --write-host-instructions`.
- `delegate/run-agents.cjs` e o teste dele: nome único para o arquivo de prompt de `--harness command`. No commit
  incorporado, dois agentes iniciados no mesmo milissegundo usavam o mesmo arquivo.
- `LICENSE`: cópia da licença que fica na raiz do upstream.

Os demais arquivos são idênticos ao commit acima. Não os edite aqui: proponha a correção no upstream
ou registre a diferença nesta lista, para que a próxima atualização não a apague.

O upstream também tem `containers/` (sessão isolada) e `bench/`, que não foram trazidos. Quando a skill
citar "the repository of this skill", é o
[repositório da Cloudflare neste commit](https://github.com/cloudflare/security-audit-skill/tree/ff8913ca900023b4b50b7d0db54fb9c321d7d29f).

## Atualizar

1. Clone o upstream em um diretório temporário e leia o que mudou desde o commit incorporado:
   `git log -p <commit incorporado>..HEAD -- skills/security-audit LICENSE`. É código e instrução de
   terceiros que os agentes vão executar: leia antes de copiar, em especial scripts, rede e prompts.
2. Confira que os arquivos locais ainda são iguais ao commit incorporado, fora a lista acima.
3. Copie a pasta nova, reaplique a lista acima, atualize a tabela e `metadata` no `SKILL.md`.
4. Rode os testes a partir deste repositório git (um deles usa `git ls-files`):
   `find security-audit -name '*.test.cjs' | xargs -P 4 -n 1 node --test` e
   `python3 security-audit/delegate/omp-source.test.py`.
