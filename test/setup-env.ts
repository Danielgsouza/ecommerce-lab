import 'dotenv/config';
import { testDatabaseUrl } from './test-db';

// Roda em cada arquivo de teste, antes de importar a aplicação.
process.env.DATABASE_URL = testDatabaseUrl();
