import 'dotenv/config';
import { testDatabaseUrl } from './test-db';

// Roda em cada arquivo de teste, antes de importar a aplicação.
process.env.DATABASE_URL = testDatabaseUrl();
process.env.ORDER_EXPIRY_INTERVAL_MS = '0'; // os testes chamam expireStale diretamente
process.env.GATEWAY_TIMEOUT_MS = '300'; // timeouts curtos deixam os testes de caos rápidos
process.env.GATEWAY_MAX_ATTEMPTS = '3';
process.env.GATEWAY_WEBHOOK_SECRET = 'whsec_segredo_dos_testes_e2e';
process.env.MESSAGING_PREFIX = `test.${process.pid}.`; // filas isoladas por execução
process.env.OUTBOX_POLL_INTERVAL_MS = '50';
process.env.CONSUMER_MAX_ATTEMPTS = '3';
process.env.CONSUMER_RETRY_BASE_DELAY_MS = '100';
