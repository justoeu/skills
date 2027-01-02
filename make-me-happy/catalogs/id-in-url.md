# URL sem ID interno

Regra do dono: **URL nova não leva ID interno.** Vale para rota, página, link, redirecionamento, `Location`,
e-mail e deep link, no path, na query e no fragmento. ID interno é o de usuário, conta, tenant, registro ou
objeto para onde se navega. Nome de usuário, e-mail, CPF, slug de conta e UUID que é a própria chave também são.

A URL fica em histórico, log, analytics, `Referer` e link compartilhado: mostra qual objeto existe e qual valor
tentar depois. Login, checagem de dono e "REST faz assim" não mudam isso.

## O que usar

| Caso | Forma |
|---|---|
| O próprio usuário ou conta | Sessão: `/me`, `/me/pedidos` |
| Outro objeto | Referência pública aleatória (122 bits ou mais, como UUIDv4), em coluna própria com índice único |
| Estado de navegação | Estado da aplicação, fora da URL |
| Conteúdo público publicado | Slug |
| Objeto de um terceiro, na URL dele | O ID que o terceiro emitiu, nunca o nosso |

- Confira o direito de quem chama na própria busca: `where public_ref = ? and owner_id = ?`. A referência não
  substitui a autorização, e objeto alheio responde igual a inexistente.
- base64 e hashids não servem: são reversíveis. UUIDv7 e ULID revelam a data de criação.
- Mudar o ID para query, corpo ou cabeçalho não conserta falta de autorização.
- A resposta da API devolve a referência pública; sem isso, o cliente volta a montar link com o ID.

## Alcance

- Vale para toda URL que a run cria ou altera, inclusive rota nova sob um prefixo antigo que já usa ID.
- Alterar é mudar o path, a query ou o fragmento que o cliente usa. Linha movida, arquivo renomeado ou mudança só
  no handler deixa a rota antiga: confira nas linhas removidas do diff se ela já existia igual.
- A isenção é da rota antiga, não de quem passa a apontar para ela. Link, tela, redirecionamento ou e-mail novo que
  monta URL com ID é URL criada. Se a rota antiga é o único destino, crie a rota nova sem ID; pergunte só
  se a spec ou um padrão documentado pede o ID.
- Rota publicada que a run não altera fica como está. Não a refatore fora do escopo: cite-a ao usuário como
  sugestão, uma vez.
- Trocar uma rota publicada quebra contrato: a nova entra primeiro, e a antiga sai depois, com aviso.

## Quem decide, e o que fica na spec

Se a spec é omissa, use a alternativa sem perguntar, mesmo que rotas antigas do repo levem ID. O Oracle
acrescenta à spec a URL e, quando houver, a referência pública (coluna, migração, preenchimento das linhas antigas). Se a spec pede ID e o usuário aceita a alternativa, o
Oracle troca a URL na spec. Os dois registros vêm antes de planejar; se faltaram, antes do primeiro
snapshot da validação (§4), porque mudar a spec depois invalida as evidências.

Manter o ID é exceção. Só o usuário a decide, para uma rota nomeada. A spec e o
padrão documentado do repo (ADR, convenção escrita) não bastam: se pedem ID na URL, pergunte antes
de implementar, já com a alternativa e o custo dela (coluna, migração, clientes). Se ele mantiver o ID, registre na
spec uma linha `Decisão do usuário: manter ID em URL em <rota>, porque <motivo>`, sem presumir outras rotas.
Só o Oracle escreve essa linha, e só depois da resposta do usuário; nenhum agente a escreve, sugere pronta ou deduz.
Ela é necessária mesmo com waiver no hook: a revisão final não tem waiver e lê a exceção na spec.
