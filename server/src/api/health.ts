import { Router } from 'express';
import { checkFirestore } from '../config/firebase.js';
import {
  isHeartbeatRateLimited,
  isShuttingDown,
  recordHeartbeat,
  verifyHealthCheckToken,
} from '../services/healthMonitor.js';

export const healthRouter = Router();

/** Lightweight liveness check for Render (fast, no DB/secret exposure). */
healthRouter.get('/healthz', (_req, res) => {
  if (isShuttingDown()) {
    return res.status(503).json({ status: 'shutting_down' });
  }
  res.status(200).json({ status: 'ok' });
});

/** Existing detailed health endpoint preserved for backward compatibility. */
healthRouter.get('/health', async (_req, res) => {
  const firestore = await checkFirestore();
  res.json({
    status: 'ok',
    uptimeSeconds: Math.round(process.uptime()),
    firestore: firestore.ok ? 'connected' : `unavailable (${firestore.error})`,
    time: new Date().toISOString(),
  });
});

/** External monitoring heartbeat endpoint (called by GitHub Actions scheduler). */
healthRouter.post('/api/monitor/heartbeat', async (req, res) => {
  const ipKey = req.ip || req.socket.remoteAddress || 'unknown';
  if (isHeartbeatRateLimited(ipKey)) {
    return res.status(429).json({ ok: false, error: 'Too many requests' });
  }

  const authStatus = verifyHealthCheckToken(req.headers.authorization);
  if (authStatus === 'unconfigured') {
    return res.status(503).json({ ok: false, error: 'Monitoring not configured' });
  }
  if (authStatus === 'unauthorized') {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  const result = await recordHeartbeat();
  if (!result.ok) {
    return res.status(503).json({
      ok: false,
      result: result.result,
      timestamp: result.timestamp,
      responseTimeMs: result.responseTimeMs,
      errorCategory: result.errorCategory,
    });
  }

  return res.status(200).json({
    ok: true,
    result: result.result,
    timestamp: result.timestamp,
    responseTimeMs: result.responseTimeMs,
  });
});
