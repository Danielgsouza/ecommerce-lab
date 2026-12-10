# ADR 0005: Expiração de reservas de estoque

**Status:** aceito

## Contexto

O estoque é reservado na criação do pedido (ADR 0002). Um cliente que abandona o checkout
prenderia esse estoque para sempre.

## Decisão

Pedidos `PENDING_PAYMENT` há mais de `ORDER_EXPIRY_MINUTES` (15) viram `CANCELLED` e o
estoque volta, na mesma transação. Um job roda a cada `ORDER_EXPIRY_INTERVAL_MS` (30 s) e
processa em lotes de 100 com `SELECT ... FOR UPDATE SKIP LOCKED`.

- **SKIP LOCKED** permite várias instâncias da API rodando o job ao mesmo tempo: cada uma
  pega linhas diferentes, sem esperar e sem processar o mesmo pedido duas vezes
  (testado com 3 "instâncias" em paralelo).
- Índice parcial `orders_pending_by_age` só sobre pedidos pendentes: a busca não piora
  conforme o histórico de pedidos pagos cresce.
- Transições são `UPDATE ... WHERE status = 'PENDING_PAYMENT'`: se o webhook de pagamento
  e a expiração disputarem o mesmo pedido, só um vence.

## Consequências

- ✅ Estoque abandonado volta sozinho.
- ⚠️ Corrida real: o cliente paga no minuto 14:59 e o webhook chega aos 15:01. O pedido já
  expirou e o pagamento vira `REFUND_PENDING` (ADR 0003). Alternativas a avaliar: estender o
  prazo enquanto houver pagamento `PENDING`, ou reservar de novo se ainda houver estoque.
- 🔜 Fase 3: a expiração publica um evento `OrderCancelled` (outbox), e outros módulos reagem.
