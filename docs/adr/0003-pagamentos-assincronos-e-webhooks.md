# ADR 0003: Pagamentos assíncronos com webhooks

**Status:** aceito

## Contexto

Gateways de pagamento reais são assíncronos: a criação da cobrança responde "processing",
e o resultado (aprovado/recusado) chega depois, por webhook. Além disso, eles falham do
jeito que todo sistema distribuído falha: timeouts, 5xx, respostas que se perdem na rede,
webhooks duplicados, atrasados e fora de ordem.

## Decisão

**Fluxo**

1. `POST /orders/:id/payments` cria o pagamento `PENDING` e faz **commit** antes de chamar o gateway.
2. A chamada ao gateway acontece **fora de qualquer transação**, com timeout (2 s) e até 3
   tentativas com backoff exponencial + jitter. Toda tentativa usa a mesma chave
   (o id do nosso pagamento), e o gateway deduplica.
3. A API responde **202 Accepted**. O cliente acompanha em `GET /payments/:id`.
4. O webhook aplica a transição e marca o pedido como `PAID` **na mesma transação**.

**Regras**

- **Nunca segurar transação durante chamada de rede**: prenderia uma conexão do pool e
  locks por segundos, e a transação não desfaz uma cobrança.
- **Timeout ≠ falha**: se todas as tentativas falham, o resultado é _desconhecido_. O pagamento
  fica `PENDING` (nunca `FAILED`), porque a cobrança pode existir. O webhook resolve.
- **Um pagamento ativo por pedido**, garantido por índice único parcial no banco
  (`WHERE status IN ('PENDING','SUCCEEDED')`), não só pela aplicação.
- **Webhooks**: assinatura HMAC com timestamp (anti-replay) verificada sobre o corpo bruto;
  deduplicação pela PK `event_id`; máquina de estados em que estados finais nunca mudam
  (resolve eventos fora de ordem); `FOR UPDATE` no pagamento durante a transição.
- **Responder 2xx** para webhooks duplicados, ignorados ou de pagamento desconhecido;
  senão o gateway reenvia para sempre.

## Números (laboratório `npm run lab:payments`)

| Cenário                     | Requisições | Cobranças no gateway | Resultado          |
| --------------------------- | ----------- | -------------------- | ------------------ |
| clique duplo (mesma chave)  | 20          | 1                    | PAID               |
| 20 abas (chaves diferentes) | 20          | 1                    | PAID               |
| gateway instável (503)      | 1           | 1                    | PAID               |
| resposta perdida na rede    | 1           | 1                    | PAID (via webhook) |
| webhooks duplicados         | 1           | 1                    | PAID               |
| webhooks fora de ordem      | 1           | 1                    | PAID               |

## Consequências

- ✅ Cliente nunca é cobrado duas vezes, em nenhum dos cenários de falha testados.
- ⚠️ O cliente precisa lidar com 202 e consultar o status (ou receber uma notificação: fase 3).
- ⚠️ Pagamento aprovado depois que o pedido expirou vira `REFUND_PENDING`, mas ainda
  **ninguém executa o reembolso**. Chamar o gateway dentro do webhook seria uma chamada de
  rede dentro da transação. 🔜 Fase 3: outbox + consumidor de reembolso.
- ⚠️ Sem webhook (ex.: gateway perdeu o evento), um pagamento pode ficar `PENDING` para
  sempre. 🔜 Job de **reconciliação** que consulta `GET /v1/charges/:id` (exercício).
