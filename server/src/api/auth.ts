import { Router } from 'express';
import { z } from 'zod';
import { login, requireAuth } from '../services/auth.js';
import { validatePassword, normalizeTelegramUsername } from '../shared/validators.js';
import { getDb } from '../config/firebase.js';
import { COLLECTIONS } from '../shared/constants.js';
import { hashPassword } from '../services/passwords.js';

export const authRouter = Router();
authRouter.post('/login', async (req, res, next) => {
  try {
    const input = z.object({ username: z.string().min(1), password: z.string().min(1) }).safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Username and password are required' });
    const result = await login(input.data.username, input.data.password);
    if (!result) return res.status(401).json({ error: 'Invalid credentials or inactive account' });
    res.json(result);
  } catch (e) { next(e); }
});
authRouter.get('/me', requireAuth, (req, res) => res.json({ admin: req.admin }));
authRouter.post('/admins', requireAuth, async (req, res, next) => {
  try {
    if (req.admin?.role !== 'superadmin') return res.status(403).json({ error: 'Super Admin access required' });
    const input = z.object({ username: z.string(), password: z.string(), role: z.enum(['admin', 'superadmin']).default('admin') }).safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: input.error.flatten() });
    const username = normalizeTelegramUsername(input.data.username); const password = validatePassword(input.data.password);
    if (!username.ok) return res.status(400).json({ error: username.error });
    if (!password.ok) return res.status(400).json({ error: password.error });
    const ref = getDb().collection(COLLECTIONS.admins).doc(username.value);
    if ((await ref.get()).exists) return res.status(409).json({ error: 'Admin already exists' });
    await ref.set({ username: username.value, passwordHash: await hashPassword(password.value), role: input.data.role, active: true, createdAt: new Date().toISOString() });
    res.status(201).json({ username: username.value, role: input.data.role });
  } catch (e) { next(e); }
});
