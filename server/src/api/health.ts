import { Router } from 'express';
import { checkFirestore } from '../config/firebase.js';

export const healthRouter = Router();

/** Used by Render/Railway health checks. Always 200 so the service stays up; details in body. */
healthRouter.get('/health', async (_req, res) => {
  const firestore = await checkFirestore();
  res.json({
    status: 'ok',
    uptimeSeconds: Math.round(process.uptime()),
    firestore: firestore.ok ? 'connected' : `unavailable (${firestore.error})`,
    time: new Date().toISOString(),
  });
});
