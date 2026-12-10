-- Módulo de Pedidos: dono exclusivo do schema "orders".
CREATE SCHEMA IF NOT EXISTS orders;

CREATE TABLE orders.orders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Fase 1 para em PENDING_PAYMENT. A fase 2 (pagamentos) faz o resto da máquina de estados.
  status      text        NOT NULL CHECK (status IN ('PENDING_PAYMENT', 'PAID', 'CANCELLED')),
  total_cents integer     NOT NULL CHECK (total_cents >= 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders.order_items (
  order_id         uuid    NOT NULL REFERENCES orders.orders(id) ON DELETE CASCADE,
  -- Sem FK para inventory.products de propósito: é uma fronteira entre módulos.
  -- Quando Estoque virar outro serviço (com outro banco), essa FK seria impossível.
  product_id       uuid    NOT NULL,
  quantity         integer NOT NULL CHECK (quantity > 0),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (order_id, product_id)
);
