-- Fase 3: eventos.

-- OUTBOX: o evento é gravado na MESMA transação da mudança de estado.
-- Ou os dois acontecem, ou nenhum. Um processo separado (o relay) lê esta tabela
-- e publica no RabbitMQ. Assim nunca existe "pedido pago sem evento" nem
-- "evento de algo que sofreu rollback".
CREATE TABLE platform.outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type   text        NOT NULL,              -- ex.: 'order.paid' (vira a routing key)
  aggregate_id uuid        NOT NULL,              -- ex.: o id do pedido
  payload      jsonb       NOT NULL,
  occurred_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,                       -- NULL = ainda não publicado
  locked_until timestamptz,                       -- lease de um relay (ver ADR 0006)
  attempts     integer     NOT NULL DEFAULT 0,
  last_error   text
);

-- O relay só olha para o que falta publicar: índice parcial, pequeno e rápido.
CREATE INDEX outbox_unpublished ON platform.outbox (occurred_at) WHERE published_at IS NULL;

-- INBOX: consumidores idempotentes. O broker entrega "pelo menos uma vez";
-- esta PK garante que cada consumidor processa cada evento UMA vez.
CREATE TABLE platform.processed_events (
  consumer     text        NOT NULL,
  event_id     uuid        NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

-- Pagamentos: o reembolso agora é executado de verdade.
ALTER TABLE payments.payments DROP CONSTRAINT payments_status_check;
ALTER TABLE payments.payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'REFUND_PENDING', 'REFUNDED'));
ALTER TABLE payments.payments ADD COLUMN provider_refund_id text;

-- Módulo de Notificações: dono do schema "notifications".
-- Na vida real seriam e-mails/push; aqui gravamos a mensagem que "seria enviada".
CREATE SCHEMA IF NOT EXISTS notifications;
CREATE TABLE notifications.messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id   uuid        NOT NULL UNIQUE,         -- uma mensagem por evento, nunca duas
  order_id   uuid        NOT NULL,
  kind       text        NOT NULL,
  title      text        NOT NULL,
  body       text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_by_order ON notifications.messages (order_id, created_at);
