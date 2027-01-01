# SQL injection — dado de usuário virando estrutura de query

> **Ancoragem** · CWE-**89** (primas: CWE-943 NoSQL/data-query, CWE-564 ORM/HQL) ·
> OWASP Top 10 **A03:2021 Injection** · ASVS 4.0.3 **V5.3.4** (query parametrizada)
> e **V5.3.5** · WSTG **WSTG-INPV-05** · *SQL Injection Prevention Cheat Sheet*.
> Use `cwe: "CWE-89"` e `owasp_top10: "A03:2021"` no achado — o verificador exige.

A invariante é uma só: **valor nunca entra no texto da query**. Só placeholder
entra. Tudo o mais é consequência disso.

## O ponto cego: identificador não aceita placeholder

`WHERE id = $1` resolve valor. Mas **nome de tabela, de coluna, direção de
ordenação e palavra-chave não são parametrizáveis** — e é exatamente aí que quase
todo SQLi moderno vive, porque o resto já está protegido pelo driver.

A defesa não é escapar: é **allowlist**. Mapeie a entrada para um conjunto fechado
de identificadores que você escreveu:

```
sort=created_at  →  "created_at"      (do mapa; entrada desconhecida = erro 400)
dir=desc         →  "DESC"            (enum de dois valores)
```

Nunca `fmt.Sprintf("ORDER BY %s %s", sort, dir)` com valor cru, mesmo "validado
por regex" — regex de identificador é fácil de escrever errado e ninguém revisa.

## Onde procura

Busque concatenação/interpolação perto de verbo SQL (`SELECT|INSERT|UPDATE|DELETE|
FROM|WHERE|ORDER BY|LIMIT|OFFSET|VALUES|SET`), em qualquer sintaxe:
`+`, `fmt.Sprintf`, `%s`, f-string, template literal, `.format()`, `<<~SQL`,
`String.format`, `StringBuilder`.

Lista dos esconderijos, do mais comum ao mais esquecido:

1. **`ORDER BY` dinâmico** e direção de sort — campeão absoluto.
2. **`LIMIT`/`OFFSET`** montados por `Sprintf` "porque é número" — e não é: veio de
   query string como string.
3. **`IN (...)`** construído por `join(",")` de valores.
4. **`LIKE`** com input concatenado. Além da injeção, lembre de escapar `%` e `_`,
   senão o usuário faz varredura de tabela ou vaza por padrão.
5. **Builders de `WHERE`** que aceitam fragmento cru (`.Where("name = '" + n + "'")`).
6. **Escape hatch do ORM**: `Raw`, `Exec`, `whereRaw`, `literal`, `Sequelize.literal`,
   `@Query` com concatenação, `$queryRawUnsafe`. O nome quase sempre avisa.
7. **Segunda ordem**: valor gravado limpo, lido depois e **concatenado** na query.
   O grep na rota de entrada não acha; procure no ponto de leitura.
8. **Busca full-text**: `to_tsquery` com input cru quebra por sintaxe (`&`, `!`,
   `:*`) — use `plainto_tsquery`/`websearch_to_tsquery`.
9. **JSONB path**, `jsonb_path_query` com expressão montada.
10. **Migrations, seeds e scripts de operação** — rodam com role privilegiada e
    ninguém revisa. `psql -c "..."` com variável de shell é o caso clássico.
11. **Funções/triggers/`DO $$`** com SQL dinâmico dentro (`EXECUTE format(...)`) —
    use `format` com `%I`/`%L`, nunca `%s`.
12. **Primas não-SQL**: operador injection em Mongo (`{"$ne": null}` chegando de
    JSON), filtro de ORM montado por objeto vindo do cliente, LDAP, XPath.
13. **Multi-statement ligado no driver** (`multiStatements=true` no MySQL,
    `allowMultiQueries`, `SET ALLOW_MULTI_QUERIES`). Não cria a injeção, mas
    **promove** qualquer uma de "ler uma coluna a mais" para *stacked queries* —
    `; DROP TABLE`, `; UPDATE users SET role='admin'`. É opção de conexão, então
    não aparece em nenhum grep de SQL: confira a DSN. Deixe desligado.
14. **Escape derrotado pelo charset.** Escape manual que troca `'` por `\'`
    quebra em encodings multibyte onde `0x5C` é a segunda metade de um caractere
    válido (o clássico GBK): o byte de escape é engolido e a aspa reabre. É a
    prova de que **escapar não é a correção** — placeholder é. Se houver escape
    manual em algum lugar, ele é o achado, mesmo sem exploit pronto.

## Camadas que reduzem o estrago (não são a correção)

- **Least privilege**: role de leitura sem `DELETE`/`DROP`, role de migration
  separada, sem `superuser`. Não impede a injeção; encolhe o que ela alcança.
- **Statement timeout** e limite de linhas: corta exfiltração em volume e blind por
  tempo.
- **Sem detalhe de erro na resposta**: mensagem do banco vazando na API entrega o
  esquema e transforma blind em direto.
- **Nunca** confie em WAF ou em "sanitizar removendo aspas" como correção.

## Teste que prova

Para cada ponto suspeito, um teste que hoje **falha**:

- valor com `'` / `"` / `--` / `;` / `%` / `_` / `\` percorre e volta **como dado**:
  a linha é encontrada (ou não) pelo conteúdo literal, e nenhuma outra é afetada.
- `sort`/`dir` com valor fora do mapa → erro de validação, não query montada.
- teste **negativo de estrago**: `name = "x'; DROP TABLE y; --"` grava e o schema
  continua lá (prova que virou literal).
- se houver role separada, um teste que a role de leitura **não** consegue escrever.

Prefira teste contra banco real (container) quando existir: mock de driver não
prova que o SQL final é seguro — ele prova o que você mandou o mock responder.
