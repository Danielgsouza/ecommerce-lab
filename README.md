# ecommerce-lab

Laboratório de **system design e sistemas distribuídos**: um e-commerce que evolui por fases.
Cada fase existe para resolver um problema real, com números de antes e depois.

> O objetivo não é uma loja completa. É o **fluxo de pedido**: carrinho → pedido → estoque →
> pagamento → confirmação. É nele que estão os problemas difíceis.

## Fase atual: 3. Eventos (outbox, RabbitMQ, consumidores idempotentes)

```
src/
├── main.ts                      # bootstrap (roda migrations se RUN_MIGRATIONS=true)
├── app.module.ts
├── health/                      # GET /health (usado por load balancer / ECS)
├── shared/
│   ├── config/                  # configuração validada no boot e injetada (fail fast)
│   ├── database/                # pool do pg, transações, migrator
│   ├── idempotency/             # Idempotency-Key: dois modos (transacional e em fases)
│   ├── messaging/               # outbox, relay (lease), conexão RabbitMQ, consumidores, retry/DLQ, inbox
│   └── http/                    # tradução de erros de domínio → HTTP
└── modules/
    ├── inventory/               # Estoque: schema "inventory"
    │   ├── index.ts             # ← API pública do módulo (única porta de entrada)
    │   ├── inventory.service.ts
    │   └── stock-strategies.ts  # 4 formas de baixar estoque (1 errada de propósito)
    ├── orders/                  # Pedidos: schema "orders"
    │   ├── index.ts
    │   ├── orders.service.ts    # cria pedido + reserva estoque na MESMA transação
    │   └── order-expiry.worker.ts # expira pedidos não pagos (SKIP LOCKED)
    └── payments/                # Pagamentos: schema "payments"
        ├── payments.service.ts  # fluxo assíncrono, webhooks, pagamento único por pedido
        ├── payment-state.ts     # máquina de estados (função pura)
        ├── payment-gateway.client.ts # timeout + retry com backoff e jitter
        ├── webhook-signature.ts # HMAC + timestamp + comparação em tempo constante
        └── refunds.consumer.ts  # executa reembolsos a partir do evento payment.refund_required
    └── notifications/           # Notificações: só reage a eventos, não importa nenhum módulo
tools/fake-gateway/              # gateway de pagamento FALSO, com caos configurável
db/migrations/                   # SQL puro, aplicado em ordem
scripts/                        # laboratórios: overselling e pagamentos
test/                            # e2e contra Postgres real (banco _test isolado)
docs/adr/                        # registro das decisões de arquitetura
```

### Regras do monólito modular

1. **Cada módulo é dono do seu schema.** Pedidos nunca faz `SELECT` em `inventory.*`.
2. **Módulos só se falam pela API pública** (`modules/<nome>/index.ts`), nunca importando arquivos internos.
3. **Sem foreign key entre schemas de módulos diferentes** (`order_items.product_id` não aponta para `inventory.products`).

Essas regras fazem a fase 4 (separar em serviços) virar quase só "recortar e colar".

## Ver funcionando (playground)

O jeito mais fácil de experimentar tudo é o **painel visual**:

```bash
npm install
cp .env.example .env
npm run demo
```

Com o Docker Desktop ligado, esse comando sobe Postgres, RabbitMQ, o gateway falso, a API e o
painel, e abre **http://localhost:5173** no navegador. Ctrl+C desliga tudo.

No painel você tem:

- **Loja**: crie produtos, compre e pague com cartões de teste (aprovado, recusado, instável, lento).
  O estoque e os pedidos atualizam ao vivo, com os pagamentos e as notificações de cada pedido.
- **8 cenários guiados**, com narração do que está acontecendo: compra feliz, cartão recusado,
  clique duplo no pagar, overselling (ingênuo × atômico), webhooks bagunçados, resposta perdida,
  pagamento depois do prazo com reembolso automático, e reembolso que vai parar na DLQ.
- **Bastidores**: liga e desliga o caos do gateway, mostra os eventos saindo pelo outbox, as filas
  do RabbitMQ (com a DLQ em vermelho) e as estatísticas do gateway.

O painel é uma ferramenta de desenvolvimento (`tools/playground/`), não faz parte da aplicação.

## Como rodar

Pré-requisitos: Node 24 LTS (veja `.nvmrc`) e Docker Desktop.

```bash
npm install
cp .env.example .env
npm run db:up          # Postgres (55432) e RabbitMQ (5672; painel em http://localhost:15672, lab/lab)
npm run db:migrate
npm run gateway        # gateway de pagamento falso em http://localhost:4000 (outro terminal)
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
| `npm run test:e2e`  | Testes de integração contra Postgres e RabbitMQ reais (precisa de `npm run db:up`)   |
| `npm run test:cov`  | Unitários com relatório de cobertura em `coverage/`                                  |
| `npm run lint`      | ESLint com regras de tipo e **fronteira entre módulos**                              |
| `npm run format`    | Formata o código com Prettier                                                        |

### Estratégia de testes

| Camada         | Onde                 | O que testa                                                                                                                                                                        | Por quê                                               |
| -------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Unitário**   | `src/**/*.spec.ts`   | Lógica sem I/O: validação de entrada e de env, cálculo de total, ordem dos locks, tradução de erros                                                                                | Feedback em segundos; roda a cada mudança             |
| **Integração** | `test/*.e2e-spec.ts` | API HTTP + Postgres e RabbitMQ reais + gateway falso (HTTP): outbox, retry/DLQ, inbox, concorrência, rollback, deadlock, idempotência, timeouts, webhooks duplicados/fora de ordem | Concorrência e transações **não se testam com mocks** |
| **Lab/carga**  | `scripts/`, k6       | Comportamento sob carga e números para os ADRs                                                                                                                                     | Teste diz se está certo; carga diz se aguenta         |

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

| Método | Rota                        | Descrição                                                                                       |
| ------ | --------------------------- | ----------------------------------------------------------------------------------------------- |
| `POST` | `/products`                 | `{ name, priceCents, stock }`                                                                   |
| `GET`  | `/products/:id`             |                                                                                                 |
| `POST` | `/orders?strategy=atomic`   | `{ items: [{ productId, quantity }] }`. `strategy` é opcional (laboratório)                     |
| `GET`  | `/orders/:id`               |                                                                                                 |
| `POST` | `/orders/:id/payments`      | `{ paymentMethod }`. **Exige `Idempotency-Key`**. Responde **202**: o resultado vem por webhook |
| `GET`  | `/orders/:id/notifications` | Mensagens enviadas ao cliente (geradas por eventos)                                             |
| `GET`  | `/payments/:id`             | Status do pagamento: `PENDING`, `SUCCEEDED`, `FAILED`, `REFUND_PENDING`, `REFUNDED`             |
| `POST` | `/webhooks/payment-gateway` | Chamado pelo gateway. Exige assinatura `gateway-signature` válida                               |
| `GET`  | `/health`                   |                                                                                                 |

`POST /orders` aceita `Idempotency-Key` opcional. Respostas repetidas vêm com o header
`Idempotent-Replayed: true`.

Erros de domínio voltam como `{ error, message, details }`: `INSUFFICIENT_STOCK`, `CONCURRENCY_CONFLICT`,
`ORDER_NOT_PAYABLE`, `IDEMPOTENCY_IN_PROGRESS` (409); `IDEMPOTENCY_KEY_REUSED` (422);
`IDEMPOTENCY_KEY_REQUIRED`, `INVALID_IDEMPOTENCY_KEY` (400); `INVALID_WEBHOOK_SIGNATURE` (401);
`PRODUCT_NOT_FOUND`, `ORDER_NOT_FOUND`, `PAYMENT_NOT_FOUND` (404).

### Ciclo de vida

```
Pedido:     PENDING_PAYMENT ──pagamento aprovado──▶ PAID
                   └────────prazo expirou─────────▶ CANCELLED (estoque devolvido)

Pagamento:  PENDING ──payment.succeeded──▶ SUCCEEDED  (ou REFUND_PENDING ──reembolso──▶ REFUNDED)
               └──────payment.failed─────▶ FAILED     (o pedido continua pagável)
```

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

## Laboratório 2: pagamentos que falham

Em três terminais: `npm run gateway`, `npm run start:dev` e `npm run lab:payments`.

O lab roda cenários de falha reais e mostra quantas vezes o cliente foi **realmente cobrado**:

| Cenário                          | O que acontece                                         | Quem protege                    |
| -------------------------------- | ------------------------------------------------------ | ------------------------------- |
| clique duplo (20× a mesma chave) | 1 executa, as outras recebem 409 ou a resposta gravada | `IdempotencyService`            |
| 20 abas (chaves diferentes)      | todas recebem o mesmo pagamento                        | índice único parcial no banco   |
| gateway instável (`pm_flaky`)    | 503 → retry com a mesma chave                          | retry + idempotência do gateway |
| resposta perdida na rede         | API não sabe o resultado e deixa `PENDING`             | webhook resolve                 |
| webhooks duplicados              | o mesmo evento chega 2×                                | PK `webhook_events.event_id`    |
| webhooks fora de ordem           | "processing" chega depois de "succeeded"               | máquina de estados              |

Métodos de teste do gateway: `pm_ok`, `pm_declined`, `pm_flaky`, `pm_slow`. O caos dos webhooks
é configurado por variáveis `CHAOS_*` (veja `.env.example`) ou em `POST /v1/_chaos` no gateway.

**Exercícios:**

1. Remova o índice `one_active_payment_per_order` (nova migration) e rode o cenário "20 abas". O que acontece?
2. Mude `PaymentsService.pay` para marcar `FAILED` quando o gateway dá timeout e rode o
   cenário "resposta perdida". Por que isso seria um bug caro em produção?
3. Implemente um **job de reconciliação**: pagamentos `PENDING` há mais de 10 min consultam
   `GET /v1/charges/:id` no gateway. (Dica: guarde o charge id, ou busque pela chave.)
4. Troque `timingSafeEqual` por `===` na verificação de assinatura e explique o risco no ADR.

## Laboratório 3: eventos que não se perdem

Com a API rodando e o Docker ligado: `npm run lab:outbox`. O lab cria 200 pedidos com o broker
saudável e depois **derruba o RabbitMQ de verdade** (`docker compose stop`) no meio da carga.

| Cenário              | Pedidos aceitos | Eventos publicados   | p50                         | p99    |
| -------------------- | --------------- | -------------------- | --------------------------- | ------ |
| broker saudável      | 200/200         | 200                  | 116 ms                      | 213 ms |
| broker caiu e voltou | 200/200         | 200 (nenhum perdido) | ~29 s (esperaram guardados) | ~30 s  |

Fluxo de um evento:

```
BEGIN; UPDATE pedido; INSERT outbox; COMMIT     ← atômico
          │
     OutboxRelay (lease + SKIP LOCKED, pool próprio)
          │  publisher confirms
          ▼
   exchange ecommerce.events (topic)
     ├─▶ notifications.customer ──falhou──▶ .retry (backoff) ──▶ volta │ esgotou ──▶ .dlq
     └─▶ payments.refunds        ──falhou──▶ .retry (backoff) ──▶ volta │ esgotou ──▶ .dlq
          │
     inbox (consumer, event_id): cada evento processado uma vez
```

No painel do RabbitMQ (http://localhost:15672) dá para ver as filas, as mensagens na `.retry`
esperando o backoff e as que caíram na `.dlq`.

**Exercícios:**

1. Coloque o relay de volta no pool compartilhado e rode o lab: reproduza o _pool starvation_ do ADR 0006.
2. Escreva um script que lê a `payments.refunds.dlq` e republica as mensagens no exchange
   (reprocessamento manual depois de corrigir o problema).
3. Crie um consumidor novo (ex.: `analytics.sales`) que conta vendas por dia, sem mexer em
   Pedidos nem em Pagamentos. Esse é o desacoplamento que eventos trazem.
4. Troque o polling do relay por `LISTEN/NOTIFY` do Postgres e meça a latência de novo.

## Roadmap

| Fase     | Tema              | Conceitos                                                                                                                             |
| -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **1** ✅ | Monólito modular  | fronteiras de módulo, transações ACID, concorrência, locks, deadlock                                                                  |
| **2** ✅ | Pagamentos        | gateway falso com falhas, **idempotency keys**, webhooks duplicados/fora de ordem, máquina de estados do pedido, expiração de reserva |
| **3** ✅ | Eventos           | **outbox pattern**, broker (RabbitMQ/Kafka), consumidores idempotentes, retry + dead-letter queue, notificações                       |
| 4        | Microserviços     | separar Estoque e Pagamentos (um deles em **Go**), banco por serviço, **saga** (orquestrada vs coreografada), compensação             |
| 5        | Leitura em escala | cache (Redis), réplica de leitura, busca, **CQRS**                                                                                    |
| 6        | Flash sale        | rate limiting, fila de espera, estoque em Redis com Lua, backpressure                                                                 |
| 7        | Produção          | **AWS** (ECS Fargate, RDS, SQS/SNS) com **Terraform**, CI/CD com GitHub Actions, OpenTelemetry, chaos testing, Kubernetes             |

Cada fase termina com: um ADR, testes, e números medidos (antes/depois).
