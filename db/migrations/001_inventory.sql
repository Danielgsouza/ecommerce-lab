-- Módulo de Estoque: dono exclusivo do schema "inventory".
-- Nenhum outro módulo lê ou escreve aqui diretamente; só via InventoryService.
CREATE SCHEMA IF NOT EXISTS inventory;

CREATE TABLE inventory.products (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL,
  price_cents integer     NOT NULL CHECK (price_cents >= 0),
  -- Defesa em profundidade: o banco recusa estoque negativo.
  -- Repare que isso NÃO impede overselling na estratégia "naive", que grava um
  -- valor absoluto calculado a partir de uma leitura desatualizada (lost update).
  stock       integer     NOT NULL CHECK (stock >= 0),
  -- Usado pela estratégia de lock otimista.
  version     integer     NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
