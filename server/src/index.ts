import { createApp } from './api/app.js';
import { env } from './config/env.js';
import { checkFirestore } from './config/firebase.js';
import { logger } from './config/logger.js';
import { startTelegramBot } from './bot/telegram.js';
import { markShuttingDown } from './services/healthMonitor.js';

async function main() {
  const firestore = await checkFirestore();
  if (firestore.ok) logger.info('Firestore connected');
  else logger.warn(`Firestore not available yet: ${firestore.error}`);

  const app = createApp();
  startTelegramBot();
  const server = app.listen(env.PORT, env.HOST, () => {
    logger.info(`Server listening on http://${env.HOST}:${env.PORT} (${env.NODE_ENV})`);
  });

  // Graceful shutdown (Render/Railway send SIGTERM on deploys)
  const shutdown = (signal: string) => {
    markShuttingDown();
    logger.info(`${signal} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'Failed to start');
  process.exit(1);
});
