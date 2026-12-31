import { env } from './config/env.js';
import { closeSharedPool, getPool } from './db/pool.js';
import { initQueue, stopQueue } from './services/queue.js';
import { createApp } from './app.js';

async function bootstrap() {
  try {
    await Promise.all([
      getPool().query('SELECT 1'),
      initQueue().then(() => {
        console.log('[queue] pg-boss persistent worker initialized');
      }),
    ]);
  } catch (err) {
    console.warn('[queue] pg-boss failed to start (run npm run db:migrate first if schema missing):', err);
  }

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    console.log(
      `[api] CafePulse API listening on http://localhost:${env.PORT} (auth=${env.AUTH_MODE}, wa=${env.WHATSAPP_PROVIDER_MODE})`,
    );
  });

  async function shutdown(signal: string) {
    console.log(`[api] Received ${signal}, shutting down gracefully...`);
    await stopQueue().catch(() => {});
    server.close(async () => {
      await closeSharedPool();
      process.exit(0);
    });
  }

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void bootstrap();
