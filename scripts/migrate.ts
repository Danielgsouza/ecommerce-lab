import 'dotenv/config';
import { runMigrations } from '../src/shared/database/migrator';

runMigrations(undefined, (m) => console.log(m))
  .then((applied) => {
    console.log(
      applied.length ? `${applied.length} migration(s) aplicada(s).` : 'Banco já está atualizado.',
    );
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
