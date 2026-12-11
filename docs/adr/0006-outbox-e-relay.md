# ADR 0006: Transactional outbox com relay por lease

**Status:** aceito

## Contexto

Na fase 3, mudanças de estado (pedido pago, pedido cancelado, reembolso necessário) passam
a gerar eventos para outros módulos. O jeito ingênuo, `COMMIT` e depois `broker.publish()`,
é o **dual write**: se o processo morrer entre os dois, o evento se perde; se publicarmos
antes do commit e o commit falhar, o mundo fica sabendo de algo que não aconteceu.

## Decisão

- **Outbox**: o evento é um `INSERT` em `platform.outbox` **na mesma transação** da mudança
  de estado (`OutboxService.append(tx, ...)`). Testado: pedido que sofre rollback não deixa evento.
- **Relay** (`OutboxRelay`) publica no RabbitMQ a cada 200 ms, em lotes de até 100, usando um
  **lease** em vez de uma transação aberta durante a publicação:
  1. `UPDATE ... SET locked_until = now() + 30s ... FOR UPDATE SKIP LOCKED RETURNING` (commit imediato)
  2. publica fora de transação, com **publisher confirms**
  3. marca `published_at` só nos confirmados; falhas ganham `last_error` e nova tentativa em 2 s
- **Pool próprio para o relay** (2 conexões). Ver "Números" abaixo.
- **A API não depende do broker**: a conexão com o RabbitMQ é feita em segundo plano, com
  reconexão e backoff exponencial (até 30 s). Com o broker fora, os pedidos continuam sendo
  aceitos e os eventos esperam no outbox.

## Números (`npm run lab:outbox`, 200 pedidos simultâneos)

**Pool starvation descoberto no laboratório.** Com o relay dividindo o pool de 20 conexões
com o HTTP, as requisições ocupavam todas as conexões (esperando o lock do mesmo produto)
e o relay ficava parado: os eventos de 2,5 s de carga foram publicados todos juntos no fim.

| Relay                 | p50        | p95        | p99        |
| --------------------- | ---------- | ---------- | ---------- |
| no pool compartilhado | 1014 ms    | 2110 ms    | 2255 ms    |
| **com pool próprio**  | **116 ms** | **203 ms** | **213 ms** |

**Queda real do broker** (`docker compose stop rabbitmq` durante a carga):
200/200 pedidos aceitos com o broker fora, 200 eventos guardados no outbox, reconexão
automática em 5 tentativas e **200/200 eventos publicados depois, nenhum perdido**.

## Consequências

- ✅ Nunca há estado sem evento nem evento sem estado.
- ⚠️ **At-least-once**: se o relay morrer depois de publicar e antes de marcar `published_at`,
  o lease expira e o evento é publicado de novo. Por isso os consumidores são idempotentes (ADR 0007).
- ⚠️ **Sem ordem global garantida** entre relays concorrentes. Consumidores não podem assumir ordem
  (a máquina de estados de pagamento já trata isso).
- ⚠️ Polling a cada 200 ms custa consultas mesmo sem eventos (o índice parcial deixa barato).
  Alternativas: `LISTEN/NOTIFY` do Postgres ou CDC com Debezium (lê o WAL).
- 🔜 Limpeza: apagar eventos publicados há mais de N dias.
