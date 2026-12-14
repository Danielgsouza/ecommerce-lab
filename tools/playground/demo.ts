/**
 * Sobe TUDO com um comando só e abre o painel no navegador:
 *
 *   npm run demo
 *
 * 1. Postgres e RabbitMQ (Docker)       3. gateway de pagamento falso (porta 4000)
 * 2. migrations do banco                4. API (porta 3000)   5. painel (porta 5173)
 *
 * Ctrl+C desliga tudo (o Docker continua ligado; use npm run db:down para desligar).
 */
import 'dotenv/config';
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { runMigrations } from '../../src/shared/database/migrator';

const PAINEL = `http://localhost:${process.env.PLAYGROUND_PORT ?? 5173}`;
const API = `http://localhost:${process.env.PORT ?? 3000}`;
const cores = { api: '\x1b[36m', gateway: '\x1b[35m', painel: '\x1b[32m', demo: '\x1b[33m' };
const fim = '\x1b[0m';
const log = (quem: keyof typeof cores, msg: string) =>
  console.log(`${cores[quem]}[${quem}]${fim} ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const filhos: ChildProcess[] = [];

function docker(...args: string[]): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function esperarDocker(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      docker('info', '--format', '{{.ServerVersion}}');
      return;
    } catch {
      if (i === 0)
        log('demo', 'Docker ainda não respondeu. O Docker Desktop está aberto? Esperando...');
      await sleep(3000);
    }
  }
  throw new Error(
    'O Docker não respondeu. Abra o Docker Desktop, espere "Engine running" e rode de novo.',
  );
}

async function esperarSaudavel(servico: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const id = docker('compose', 'ps', '-q', servico);
    if (id && docker('inspect', '-f', '{{.State.Health.Status}}', id) === 'healthy') return;
    await sleep(2000);
  }
  throw new Error(`${servico} não ficou pronto`);
}

function subir(
  quem: keyof typeof cores,
  comando: string,
  args: string[],
  env: Record<string, string> = {},
) {
  const p = spawn(comando, args, { env: { ...process.env, ...env }, shell: true });
  const repassar = (dados: Buffer) =>
    dados
      .toString()
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .forEach((l) => log(quem, l));
  p.stdout?.on('data', repassar);
  p.stderr?.on('data', repassar);
  p.on('exit', (code) => code && log(quem, `encerrou com código ${code}`));
  filhos.push(p);
}

async function esperarUrl(url: string, segundos: number): Promise<boolean> {
  for (let i = 0; i < segundos; i++) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      /* ainda subindo */
    }
    await sleep(1000);
  }
  return false;
}

function desligar(): void {
  log('demo', 'desligando API, gateway e painel...');
  for (const p of filhos) {
    if (!p.pid) continue;
    // No Windows, matar o processo do shell não mata os filhos: /T derruba a árvore inteira.
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/T', '/F']);
    else p.kill('SIGTERM');
  }
  setTimeout(() => process.exit(0), 1500);
}

/** Uma porta ocupada quase sempre é um "npm run demo" antigo esquecido em outra janela. */
function portaLivre(porta: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => s.close(() => resolve(true)))
      .listen(porta);
  });
}

async function main(): Promise<void> {
  process.on('SIGINT', desligar);

  const portas = {
    API: Number(process.env.PORT ?? 3000),
    gateway: 4000,
    painel: Number(process.env.PLAYGROUND_PORT ?? 5173),
  };
  const ocupadas = [];
  for (const [nome, porta] of Object.entries(portas))
    if (!(await portaLivre(porta))) ocupadas.push(`${nome} (${porta})`);
  if (ocupadas.length) {
    log('demo', `❌ Portas já em uso: ${ocupadas.join(', ')}.`);
    log(
      'demo',
      '   Provavelmente outro "npm run demo" ainda está aberto em outra janela: feche-o com Ctrl+C e tente de novo.',
    );
    process.exit(1);
  }

  log('demo', '1/5 conferindo o Docker');
  await esperarDocker();
  docker('compose', 'up', '-d', 'postgres', 'rabbitmq');
  log('demo', '    esperando Postgres e RabbitMQ ficarem prontos...');
  await Promise.all([esperarSaudavel('postgres'), esperarSaudavel('rabbitmq')]);

  log('demo', '2/5 aplicando as migrations');
  await runMigrations(undefined, (m) => log('demo', `    ${m}`));

  log('demo', '3/5 subindo o gateway de pagamento falso');
  subir('gateway', 'npx', ['tsx', 'tools/fake-gateway/main.ts']);

  log('demo', '4/5 subindo a API (a primeira compilação leva alguns segundos)');
  // Expiração de pedidos mais frequente, para os cenários do painel não demorarem.
  subir('api', 'npx', ['nest', 'start'], { ORDER_EXPIRY_INTERVAL_MS: '3000' });

  log('demo', '5/5 subindo o painel');
  subir('painel', 'npx', ['tsx', 'tools/playground/server.ts']);

  if (!(await esperarUrl(`${API}/health`, 90))) {
    log('demo', 'A API não respondeu em 90 s. Veja as mensagens [api] acima.');
    return;
  }
  await esperarUrl(PAINEL, 20);
  log('demo', '');
  log('demo', `✅ Tudo pronto! Abra o painel: ${PAINEL}`);
  log('demo', '   Painel do RabbitMQ: http://localhost:15672 (usuário lab, senha lab)');
  log('demo', '   Para desligar: Ctrl+C');
  if (process.platform === 'win32' && !process.env.NAO_ABRIR_NAVEGADOR) {
    spawn('cmd', ['/c', 'start', '', PAINEL], { stdio: 'ignore', detached: true }).unref();
  }
}

main().catch((err: Error) => {
  log('demo', `❌ ${err.message}`);
  desligar();
});
