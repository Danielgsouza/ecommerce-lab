-- Módulo de Pagamentos: dono exclusivo do schema "payments".
CREATE SCHEMA IF NOT EXISTS payments;

CREATE TABLE payments.payments (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Sem FK para orders.orders: fronteira de módulo (ver ADR 0001).
  order_id           uuid        NOT NULL,
  amount_cents       integer     NOT NULL CHECK (amount_cents > 0),
  payment_method     text        NOT NULL,
  status             text        NOT NULL
                     CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'REFUND_PENDING')),
  provider_charge_id text UNIQUE,                -- id da cobrança no gateway
  failure_reason     text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- A regra mais importante de pagamentos: no máximo UM pagamento ativo por pedido.
-- Mesmo que a aplicação tenha um bug de concorrência, o banco impede cobrança dupla.
-- Pagamentos FAILED não contam: o cliente pode tentar de novo com outro cartão.
CREATE UNIQUE INDEX one_active_payment_per_order
  ON payments.payments (order_id)
  WHERE status IN ('PENDING', 'SUCCEEDED');

-- Webhooks já processados. O gateway entrega "pelo menos uma vez" (at-least-once):
-- o mesmo evento pode chegar 2, 3 vezes. A PK garante que cada um é aplicado uma vez só.
CREATE TABLE payments.webhook_events (
  event_id    text PRIMARY KEY,
  type        text        NOT NULL,
  payment_id  uuid,
  outcome     text        NOT NULL,              -- o que fizemos com ele (auditoria/debug)
  payload     jsonb       NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
