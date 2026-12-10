-- Infraestrutura compartilhada (não pertence a nenhum módulo de negócio).
CREATE SCHEMA IF NOT EXISTS platform;

-- Chaves de idempotência: a mesma requisição repetida (clique duplo, retry do cliente,
-- timeout de rede) devolve a MESMA resposta em vez de executar de novo.
CREATE TABLE platform.idempotency_keys (
  scope           text        NOT NULL,          -- ex.: 'POST /orders'
  key             text        NOT NULL,          -- header Idempotency-Key do cliente
  request_hash    text        NOT NULL,          -- mesma chave com corpo diferente = erro do cliente
  status          text        NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);

-- Fase 2: pedidos não pagos expiram e devolvem o estoque.
-- Índice parcial: só os pedidos aguardando pagamento interessam ao job de expiração.
CREATE INDEX orders_pending_by_age
  ON orders.orders (created_at)
  WHERE status = 'PENDING_PAYMENT';

ALTER TABLE orders.orders ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
