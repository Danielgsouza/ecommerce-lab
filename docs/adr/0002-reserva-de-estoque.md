# ADR 0002: Estratégia de reserva de estoque

**Status:** aceito

## Contexto

Vários clientes podem comprar o mesmo produto ao mesmo tempo. Ler o estoque, decidir na
aplicação e gravar o resultado causa _lost update_ e overselling.

## Opções avaliadas

Ver `src/modules/inventory/stock-strategies.ts` e `npm run lab:oversell`.

| Estratégia  | Vendidos (de 10) | Conta fecha? | Tempo (200 req) |
| ----------- | ---------------- | ------------ | --------------- |
| naive       | _preencher_      |              |                 |
| pessimistic |                  |              |                 |
| optimistic  |                  |              |                 |
| atomic      |                  |              |                 |

## Decisão

Padrão `atomic` (`UPDATE ... SET stock = stock - $qty WHERE stock >= $qty`): a checagem e a
escrita são uma única operação no banco, sem lock explícito mantido pela aplicação.

Além disso, itens de um pedido são reservados **sempre ordenados por `productId`**,
para que dois pedidos com os mesmos produtos nunca travem linhas em ordem inversa (deadlock).

## Consequências

- ✅ Sem overselling, sem retries, poucas idas ao banco.
- ⚠️ Funciona porque estoque é um contador. Regras mais complexas (ex.: reservar com
  expiração, estoque por armazém) podem pedir lock pessimista ou uma tabela de reservas.
- 🔜 Fase 6 (flash sale): o gargalo passa a ser a linha "quente" no Postgres; avaliar Redis.
