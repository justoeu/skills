# Cobertura dos controles de segurança

Use esta matriz ao avaliar controles já definidos pelo projeto. Identifique quais componentes participam de cada contrato e quem pode executar cada operação. Trabalhe com fixtures locais, contas fictícias e infraestrutura descartável autorizada. Respeite escopo e permissões em todas as etapas, inclusive no inventário e no snapshot. Não execute ações em produção ou com credenciais reais.

## Evidências mínimas

| Controle | O que registrar por componente |
|---|---|
| Autorização e isolamento | Com dois contextos sintéticos, compare decisões e contagens antes e depois da revogação em consulta, cache, exportação, fluxo de eventos e jobs. |
| Sessões e ações sensíveis | Confirme os estados esperados na revogação, na renovação concorrente, no segundo fator e na indisponibilidade de dependências. Registre se a operação deixou a trilha prevista. |
| Eventos e filas | Confira a associação entre produtor, assinatura, locatário e mensagem. Compare entregas, efeitos persistidos, avisos e confirmações após repetição, falha parcial ou expiração da reserva. |
| Dados pessoais | Com marcadores fictícios, confira o descarte em logs, traces, métricas, filas de falha, exportações e artefatos. Verifique retenção e restrições após restauração. Publique somente contagens. |
| Mídia e integrações | Em serviços simulados, verifique destinos autorizados, contexto de acesso, formato, tamanho, prazo, cancelamento e limpeza de temporários. |
| Privilégios por processo | Compare a matriz esperada de permissões com resultados por operação em banco, broker e armazenamento descartáveis. Inclua migração, backup e restauração quando aplicável. |
| Entrega e recuperação | Relacione revisão do código, artefato imutável, inventário de componentes e procedência verificada. Registre à parte testes de política simulados, verificação do artefato e tempo de restauração com dados fictícios. |
| Disponibilidade e precisão operacional | Compare 1 e N itens. Meça consultas, viagens de rede, teto de concorrência e liberação de recursos. Confira o comportamento com telemetria indisponível e confirmações parciais. |

## Registro e conclusão

No inventário de segurança, guarde uma linha por par componente e controle. Registre o contrato, o escopo, o caso permitido, o caso negado ou de falha, os efeitos esperados e observados, a referência do teste, o commit ou snapshot, o revisor e o estado. Diferencie leitura estática, simulação, integração descartável e evidência operacional já autorizada. Publique uma síntese por componente e controle em `REPORT.md` na seção `## Notes`, preservada na atualização.

- **Verificado** quando as evidências demonstram o contrato no escopo declarado.
- **Parcial** quando só parte do contrato, dos cenários ou dos componentes foi verificada. Especifique o que falta.
- **Não executado** quando faltam autorização, infraestrutura ou prova. Registre o motivo e continue com as demais verificações.
- **Não aplicável** quando o componente não participa do contrato. Justifique a exclusão.

Uma lacuna de evidência não comprova falha nem sucesso. Ao faltar prova de um controle aplicável, mantenha a cobertura correspondente incompleta. A integridade do pacote e as revisões dos achados não atestam a cobertura da matriz. A severidade de cada achado se limita ao impacto observado.
