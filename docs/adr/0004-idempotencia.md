# ADR 0004: Idempotência com Idempotency-Key

**Status:** aceito

## Contexto

Clientes repetem requisições: clique duplo, retry após timeout, app que reenvia ao
recuperar a conexão. Sem proteção, cada repetição cria um pedido ou uma cobrança nova.

## Decisão

Header `Idempotency-Key` (8 a 255 caracteres ASCII visíveis), **obrigatório** em pagamentos
e opcional em pedidos. A tabela `platform.idempotency_keys` guarda, por `(escopo, chave)`,
o hash canônico da requisição e a resposta. Há dois modos:

|                      | `executeInTransaction` (pedidos)                   | `execute` (pagamentos)                              |
| -------------------- | -------------------------------------------------- | --------------------------------------------------- |
| Quando               | todo o trabalho é no nosso banco                   | o trabalho chama um sistema externo                 |
| Como                 | chave + trabalho + resposta na **mesma transação** | reserva `IN_PROGRESS` → executa → grava `COMPLETED` |
| Duplicata simultânea | espera no índice único e recebe a resposta gravada | recebe **409** `IDEMPOTENCY_IN_PROGRESS`            |
| Crash no meio        | rollback: nada aconteceu                           | chave fica presa; após 60 s outra requisição assume |

Regras:

- Mesma chave com corpo diferente → **422** `IDEMPOTENCY_KEY_REUSED` (bug do cliente).
- Resposta repetida leva o header `Idempotent-Replayed: true`.
- **Erros não são gravados**: a chave é liberada e o cliente pode tentar de novo.

## Por que a chave não basta sozinha

No modo `execute`, se o processo morrer entre a cobrança e a gravação da resposta, a chave
é assumida de novo e o trabalho roda outra vez. Por isso o **domínio também é idempotente**:
`PaymentsService.pay` reaproveita o pagamento ativo e reenvia ao gateway com a mesma chave.
Três camadas: header do cliente → pagamento único por pedido no banco → chave no gateway.

## Consequências

- ✅ Repetir é sempre seguro, e o teste "20 cliques simultâneos → 1 cobrança" prova isso.
- ⚠️ A tabela cresce para sempre. 🔜 Expirar chaves com mais de 24 h (job ou partição por data).
