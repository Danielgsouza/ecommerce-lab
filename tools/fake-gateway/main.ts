/**
 * Sobe o gateway falso como processo separado: npm run gateway
 * Configuração por variáveis de ambiente (veja .env.example).
 */
import 'dotenv/config';
import { startFakeGateway } from './gateway';

const bool = (v: string | undefined) => v === 'true';

startFakeGateway({
  port: Number(process.env.FAKE_GATEWAY_PORT ?? 4000),
  webhookUrl:
    process.env.FAKE_GATEWAY_WEBHOOK_URL ?? 'http://localhost:3000/webhooks/payment-gateway',
  webhookSecret: process.env.GATEWAY_WEBHOOK_SECRET ?? 'whsec_dev_only_nao_use_em_producao',
  chaos: {
    webhookDelayMs: Number(process.env.CHAOS_WEBHOOK_DELAY_MS ?? 200),
    duplicateWebhooks: bool(process.env.CHAOS_DUPLICATE_WEBHOOKS),
    reverseWebhookOrder: bool(process.env.CHAOS_REVERSE_WEBHOOK_ORDER),
    slowResponseMs: Number(process.env.CHAOS_SLOW_RESPONSE_MS ?? 5000),
    loseResponses: bool(process.env.CHAOS_LOSE_RESPONSES),
  },
  log: (m) => console.log(`[gateway] ${m}`),
})
  .then((gw) => console.log(`[gateway] gateway falso ouvindo em ${gw.url}`))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
