# ecommerce-lab

Laboratório de **system design e sistemas distribuídos**: um e-commerce que evolui por fases.
Cada fase existe para resolver um problema real, com números de antes e depois.

> O objetivo não é uma loja completa. É o **fluxo de pedido**: carrinho → pedido → estoque →
> pagamento → confirmação. É nele que estão os problemas difíceis.

## Fase atual: 1. Monólito modular

```
src/
├── main.ts                      # bootstrap (roda migrations se RUN_MIGRATIONS=true)
├── app.module.ts
├── health/                      # GET /health (usado por load balancer / ECS)
├── shared/
│   ├── config/                  # validação das variáveis de ambiente (fail fast)
│   ├── database/                # pool do pg, transações, migrator
│   └── http/                    # tradução de erros de domínio → HTTP
└── modules/
    ├── inventory/               # Estoque: schema "inventory"
    │   ├── index.ts             # ← API pública do módulo (única porta de entrada)
    │   ├── inventory.service.ts
    │   └── stock-strategies.ts  # 4 formas de baixar estoque (1 errada de propósito)
    └── orders/                  # Pedidos: schema "orders"
        ├── index.ts
        └── orders.service.ts    # cria pedido + reserva estoque na MESMA transação
db/migrations/                   # SQL puro, aplicado em ordem
scripts/oversell-lab.ts          # laboratório de concorrência
test/                            # e2e contra Postgres real (banco _test isolado)
docs/adr/                        # registro das decisões de arquitetura
```

### Regras do monólito modular

1. **Cada módulo é dono do seu schema.** Pedidos nunca faz `SELECT` em `inventory.*`.
2. **Módulos só se falam pela API pública** (`modules/<nome>/index.ts`), nunca importando arquivos internos.
3. **Sem foreign key entre schemas de módulos diferentes** (`order_items.product_id` não aponta para `inventory.products`).

Essas regras fazem a fase 4 (separar em serviços) virar quase só "recortar e colar".

## Como rodar

Pré-requisitos: Node 24 LTS (veja `.nvmrc`) e Docker Desktop.

```bash
npm install
cp .env.example .env
npm run db:up          # Postgres na porta 55432
npm run db:migrate
npm run start:dev      # API em http://localhost:3000
```

Tudo em container (API + banco), como vai rodar na cloud:

```bash
docker compose --profile full up --build
```

## Qualidade e boas práticas

### Comandos

| Comando             | O que faz                                                                            |
| ------------------- | ------------------------------------------------------------------------------------ |
| `npm run check`     | **Tudo de uma vez** (rode antes de cada commit): lint, formato, tipos, build, testes |
| `npm run test:unit` | Testes unitários: rápidos, sem banco                                                 |
| `npm run test:e2e`  | Testes de integração contra Postgres real (precisa de `npm run db:up`)               |
| `npm run test:cov`  | Unitários com relatório de cobertura em `coverage/`                                  |
| `npm run lint`      | ESLint com regras de tipo e **fronteira entre módulos**                              |
| `npm run format`    | Formata o código com Prettier                                                        |

### Estratégia de testes

| Camada         | Onde                 | O que testa                                                                                         | Por quê                                               |
| -------------- | -------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Unitário**   | `src/**/*.spec.ts`   | Lógica sem I/O: validação de entrada e de env, cálculo de total, ordem dos locks, tradução de erros | Feedback em segundos; roda a cada mudança             |
| **Integração** | `test/*.e2e-spec.ts` | API HTTP + Postgres real: concorrência, rollback, deadlock, 404/409/400                             | Concorrência e transações **não se testam com mocks** |
| **Lab/carga**  | `scripts/`, k6       | Comportamento sob carga e números para os ADRs                                                      | Teste diz se está certo; carga diz se aguenta         |

- Os e2e usam um banco **separado** (`ecommerce_test`), criado, migrado e limpo automaticamente
  em `test/global-setup.ts`. Rodar os testes nunca mexe nos seus dados de desenvolvimento.
- Testes têm nome em português descrevendo o **comportamento**, não a implementação.
- Cada teste cria os próprios dados (sem depender da ordem de execução).

### Convenções

- **Fronteira entre módulos é verificada pelo lint**: importar `../inventory/stock-strategies` a partir
  de Pedidos é erro. Use `../inventory` (a API pública).
- **Erros de domínio** (`DomainError`) não sabem de HTTP; o `DomainExceptionFilter` traduz para status.
- **Fail fast na configuração**: `validateEnv()` recusa variáveis inválidas no boot e lista todos os problemas.
- **Dinheiro em centavos** (`priceCents`, inteiro). Nunca `float` para dinheiro.
- **Toda decisão de arquitetura vira um ADR** em `docs/adr/`.
- Commits no padrão [Conventional Commits](https://www.conventionalcommits.org/pt-br/)
  (`feat:`, `fix:`, `test:`, `docs:`, `refactor:`).

### CI

`.github/workflows/ci.yml` roda em todo push e PR: lint, formato, tipos, unitários com cobertura,
e2e contra um Postgres de serviço, e build da imagem Docker (a mesma que vai para a AWS).

### Definição de pronto de cada fase

Uma fase só termina quando tem: código + **testes unitários e e2e** + `npm run check` verde +
CI verde + ADR com a decisão e os números medidos + README atualizado.

## API

| Método | Rota                      | Descrição                                                                   |
| ------ | ------------------------- | --------------------------------------------------------------------------- |
| `POST` | `/products`               | `{ name, priceCents, stock }`                                               |
| `GET`  | `/products/:id`           |                                                                             |
| `POST` | `/orders?strategy=atomic` | `{ items: [{ productId, quantity }] }`. `strategy` é opcional (laboratório) |
| `GET`  | `/orders/:id`             |                                                                             |
| `GET`  | `/health`                 |                                                                             |

Erros de domínio voltam como `{ error, message, details }`: `INSUFFICIENT_STOCK` (409),
`CONCURRENCY_CONFLICT` (409), `PRODUCT_NOT_FOUND` / `ORDER_NOT_FOUND` (404).

## Laboratório 1: overselling

Com a API rodando:

```bash
npm run lab:oversell              # 10 unidades, 200 pedidos simultâneos
npm run lab:oversell -- 50 1000   # 50 unidades, 1000 pedidos
```

O script testa as quatro estratégias de `stock-strategies.ts` e mostra quantos pedidos
foram vendidos, recusados, se houve overselling e se a conta fecha.

| Estratégia    | Como funciona                                              | Resultado esperado                                               |
| ------------- | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| `naive`       | lê o estoque, decide na aplicação, grava o valor calculado | **vende mais do que tem** (lost update)                          |
| `pessimistic` | `SELECT ... FOR UPDATE`                                    | correto; os pedidos do mesmo produto viram fila                  |
| `optimistic`  | coluna `version` + retry com jitter                        | correto; com muita disputa, gera conflitos mesmo havendo estoque |
| `atomic`      | `UPDATE ... WHERE stock >= qty`                            | correto e geralmente o mais rápido                               |

**Exercícios:**

1. Rode o lab e anote os números no ADR 0002.
2. Mude `NAIVE_DELAY_MS` para `0`. O overselling some? (Spoiler: diminui, não some.)
3. Aumente as requisições para 2000 e compare o tempo de `pessimistic` vs `atomic`.
4. Tire a ordenação por `productId` em `InventoryService.reserve` e rode o teste de deadlock.
5. Teste de carga com [k6](https://k6.io): qual é o p99 de `POST /orders`?

## Roadmap

| Fase     | Tema              | Conceitos                                                                                                                             |
| -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **1** ✅ | Monólito modular  | fronteiras de módulo, transações ACID, concorrência, locks, deadlock                                                                  |
| 2        | Pagamentos        | gateway falso com falhas, **idempotency keys**, webhooks duplicados/fora de ordem, máquina de estados do pedido, expiração de reserva |
| 3        | Eventos           | **outbox pattern**, broker (RabbitMQ/Kafka), consumidores idempotentes, retry + dead-letter queue, notificações                       |
| 4        | Microserviços     | separar Estoque e Pagamentos (um deles em **Go**), banco por serviço, **saga** (orquestrada vs coreografada), compensação             |
| 5        | Leitura em escala | cache (Redis), réplica de leitura, busca, **CQRS**                                                                                    |
| 6        | Flash sale        | rate limiting, fila de espera, estoque em Redis com Lua, backpressure                                                                 |
| 7        | Produção          | **AWS** (ECS Fargate, RDS, SQS/SNS) com **Terraform**, CI/CD com GitHub Actions, OpenTelemetry, chaos testing, Kubernetes             |

Cada fase termina com: um ADR, testes, e números medidos (antes/depois).
