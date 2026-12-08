import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { healthRouter } from './health.js';

/** Builds the Express app. Later milestones mount routers under /api. */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Render/Railway sit behind a proxy; needed for correct client IPs (rate limiting)
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cors({ origin: env.DASHBOARD_ORIGIN, credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.use(healthRouter);

  // Future: app.use('/api/auth', authRouter) ... (Milestone 3+)

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    logger.error({ err }, 'Unhandled error');
    res.status(500).json({ error: 'Internal server error' });
  };
  app.use(errorHandler);

  return app;
}
