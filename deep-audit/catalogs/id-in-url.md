# ID interno em URL (`id-in-url`)

Regra do dono: **todo** ID interno exposto em URL é achado. Vale para rota, página, link, redirecionamento e
deep link deste produto cujo path, query ou fragmento leve o ID de usuário, conta, tenant, registro ou do
objeto para onde se navega.

**Por que é falha:** a URL fica no histórico, no log de acesso, no analytics, no `Referer`, em print e em link
compartilhado. Quem a vê descobre qual objeto existe e qual valor tentar depois. Esse é o ganho; não é preciso
demonstrar outro ataque.

## Não serve para descartar nem refutar

- A rota exige login, ou a checagem de dono existe e está correta.
- O ID é UUID ou difícil de adivinhar.
- A rota é interna ou só de administrador.
- REST, o framework ou o projeto faz assim; "é só boa prática"; "é intencional".

## Não é este achado

- Sujeito tirado da sessão (`/me`), segmento literal igual para todos, número de página, slug de conteúdo
  público publicado. Nome de usuário, apelido e slug de conta ou de tenant são ID, e continuam sendo achado.
- Referência pública aleatória (122 bits ou mais), guardada à parte da chave interna. Chave codificada ou
  reversível (base64, hashids) continua sendo o ID interno, e UUID que é a própria chave também.
- ID emitido por um terceiro, na URL dele. O ID interno deste produto em URL de terceiro continua sendo achado.
- Teste, exemplo ou ferramenta que não vai para produção.

## Onde olhar

| Lugar | Sinais |
|---|---|
| Rotas do servidor | `:id`, `{id}`, `<int:id>`, `[id]`, `@PathVariable`, `@Param`, `PathValue`, `mux.Vars` |
| Roteador e navegação do cliente | `path: '…/:id'`, pasta `[id]`, `navigate(`, `router.push(`, `href=`, `<Link to=` |
| Links montados | template de string com `.id`, `redirect(`, `Location`, e-mail, notificação, deep link |
| Query e fragmento | `?userId=`, `?tenant=`, `#/clientes/` |

Percorra a tabela de rotas inteira e liste todas. Não entregue amostra.

## Severidade (definida pelo dono para esta categoria; o teto por impacto demonstrado não se aplica)

- **MEDIUM** — ID sequencial ou adivinhável, ou dado pessoal (CPF, e-mail, telefone, prontuário).
- **LOW** — os demais, como UUID que é a própria chave.

`confidence: high` quando você leu a linha que põe o ID na URL. Falta de checagem de dono na mesma rota é
outro achado (`idor`), com a severidade dele. Reporte os dois.

## Registro

Um achado por arquivo que põe ID interno em URL, na linha da primeira rota ou link, com a maior severidade
entre elas. Título: `IDs internos expostos por <arquivo>: <n> URLs (<tipos de objeto>)`; assim uma rota nova muda o
título e reabre um achado já encerrado. Liste em `evidence` todas as rotas do arquivo, por tipo de objeto: `usuário (sequencial): 9, 14;
pedido (UUID da chave): 22`. Não divida por objeto: o merge junta achados da mesma linha e categoria, e um
deles sumiria. `category: "id-in-url"`, `cwe: "CWE-200"`. `source` é a definição da rota ou do link; `sink`,
o ponto em que o ID interno entra na URL.

## Correção

- O próprio usuário ou conta: tire da sessão (`/me`).
- Outro objeto: referência pública aleatória, com o direito de quem chama conferido na própria busca.
- Estado de navegação: fora da URL.
- Mudar o ID para query, corpo ou cabeçalho não resolve falta de autorização.
- Rota já publicada é contrato: a nova entra primeiro, e a antiga sai depois, com aviso.

`test_red_green`: o teste percorre as rotas do arquivo do achado e falha enquanto uma delas aceitar o ID
interno, salvo as antigas que estejam numa lista explícita de descontinuação, com data.
