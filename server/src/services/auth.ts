import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env.js';
import { getDb } from '../config/firebase.js';
import { COLLECTIONS } from '../shared/constants.js';
import { verifyPassword } from './passwords.js';
import type { Admin } from '../shared/types.js';

export interface AuthPayload { username: string; role: 'superadmin' | 'admin'; exp: number }
function secret() { if (!env.JWT_SECRET) throw new Error('JWT_SECRET is not configured'); return env.JWT_SECRET; }
function b64(value: string) { return Buffer.from(value).toString('base64url'); }
export function createToken(payload: Omit<AuthPayload, 'exp'>, ttlSeconds = 60 * 60 * 12) {
  const body = b64(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds }));
  const signature = createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${signature}`;
}
export function readToken(token: string): AuthPayload | null {
  try {
    const [body, signature] = token.split('.');
    if (!body || !signature) return null;
    const expected = createHmac('sha256', secret()).update(body).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as AuthPayload;
    if (!payload.username || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}
declare global { namespace Express { interface Request { admin?: AuthPayload } } }
export async function login(username: string, password: string) {
  const normalized = username.trim().replace(/^@/, '').toLowerCase();
  const snap = await getDb().collection(COLLECTIONS.admins).doc(normalized).get();
  if (!snap.exists) return null;
  const admin = snap.data() as Admin;
  if (!admin.active || !(await verifyPassword(password, admin.passwordHash))) return null;
  return { token: createToken({ username: admin.username, role: admin.role }), admin: { username: admin.username, role: admin.role } };
}
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  const payload = token ? readToken(token) : null;
  if (!payload) return res.status(401).json({ error: 'Authentication required' });
  req.admin = payload; next();
}
export function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.admin?.role !== 'superadmin') return res.status(403).json({ error: 'Super Admin access required' });
  next();
}
