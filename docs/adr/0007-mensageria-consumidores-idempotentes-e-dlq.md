# ADR 0007: RabbitMQ, consumidores idempotentes, retry e DLQ

**Status:** aceito

## Contexto

Precisamos entregar eventos para consumidores (notificações, reembolsos) que podem falhar,
estar lentos ou receber a mesma mensagem mais de uma vez.

## Decisão

**Broker: RabbitMQ** (exchange `topic` `ecommerce.events`, routing key = tipo do evento).

|                | RabbitMQ                                                       | Kafka                                                 |
| -------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| Modelo         | fila: a mensagem sai ao ser confirmada                         | log: a mensagem fica, consumidores guardam a posição  |
| Bom para       | tarefas e notificações, roteamento flexível, retry/DLQ nativos | alto volume, reprocessar histórico, stream processing |
| Operação local | um container leve                                              | mais peças (broker, KRaft/ZooKeeper)                  |

Para o nosso caso (poucos eventos de negócio, cada um vira uma tarefa) RabbitMQ é mais
simples. Kafka faria sentido para analytics ou para reconstruir estado a partir do histórico.

**Topologia por consumidor** (`ConsumerHost`):

- `<nome>`: fila principal, ligada ao exchange pelos tipos de evento
- `<nome>.retry`: a mensagem espera o tempo do backoff (TTL por mensagem) e o RabbitMQ a devolve
  para a fila principal (dead-letter → fila principal)
- `<nome>.dlq`: mensagens que falharam em todas as tentativas, com `x-error` e `x-attempt` nos headers

**Retry**: até 5 tentativas (3 nos testes), backoff 500 ms × 2ⁿ + até 20% de jitter, teto de 60 s.
Mensagem malformada vai **direto** para a DLQ, sem retry.

**Consumidor idempotente (inbox)**: `platform.processed_events (consumer, event_id)` é gravado na
mesma transação do efeito do handler. Testado republicando o mesmo evento duas vezes: uma notificação só.

**Reembolso automático**: o webhook que encontra o pedido já expirado publica
`payment.refund_required` em vez de chamar o gateway dentro da transação. O consumidor
`payments.refunds` chama o gateway com **uma** tentativa (a fila faz o retry: tentar no cliente
HTTP _e_ na fila multiplicaria as chamadas, o "retry amplification") e chave fixa `refund-<id>`.

## Números (testes e2e)

| Cenário                         | Resultado                                                 |
| ------------------------------- | --------------------------------------------------------- |
| mesmo evento entregue 3×        | 1 notificação                                             |
| gateway de reembolso falha 2×   | 2 retries, 3 chamadas, **1 reembolso**, status `REFUNDED` |
| gateway de reembolso fora do ar | 3 tentativas → DLQ, pagamento continua `REFUND_PENDING`   |
| mensagem malformada             | DLQ na hora, consumidor continua processando os próximos  |

## Consequências

- ✅ Nenhuma mensagem é descartada em silêncio; nenhum efeito acontece duas vezes.
- ⚠️ TTL por mensagem tem _head-of-line blocking_: uma mensagem com espera longa na frente
  segura as de espera curta atrás dela. Alternativa: uma fila de retry por nível de backoff,
  ou o plugin de mensagens atrasadas do RabbitMQ.
- ⚠️ Republicar na `.retry` e depois dar `ack` não é atômico: um crash entre os dois gera uma
  duplicata, que o inbox absorve.
- 🔜 Ferramenta para inspecionar e **reprocessar a DLQ** (exercício no README).
