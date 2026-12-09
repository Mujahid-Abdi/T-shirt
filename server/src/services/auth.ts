import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env.js';
import { getDb } from '../config/firebase.js';
import { ADMIN_PAGES, COLLECTIONS, type AdminPage } from '../shared/constants.js';
import { verifyPassword } from './passwords.js';
import type { Admin } from '../shared/types.js';

export interface AuthPayload {
  username: string;
  role: 'superadmin' | 'admin';
  exp: number;
  tv?: number;
}

export interface AuthenticatedAdmin extends AuthPayload {
  permissions: AdminPage[];
  displayName: string | null;
  telegramId: number | null;
}

function secret() {
  if (!env.JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  return env.JWT_SECRET;
}

function b64(value: string) {
  return Buffer.from(value).toString('base64url');
}

export function effectivePermissions(admin: Pick<Admin, 'role' | 'permissions'>): AdminPage[] {
  if (admin.role === 'superadmin') return [...ADMIN_PAGES];
  const allowed = new Set<AdminPage>(ADMIN_PAGES);
  return Array.isArray(admin.permissions)
    ? admin.permissions.filter((p): p is AdminPage => allowed.has(p))
    : [];
}

export function generateSecurePassword(length = 14): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*_-';
  const all = upper + lower + digits + symbols;
  const required = [
    upper[randomInt(upper.length)],
    lower[randomInt(lower.length)],
    digits[randomInt(digits.length)],
    symbols[randomInt(symbols.length)],
  ];
  while (required.length < Math.max(length, 12)) {
    required.push(all[randomInt(all.length)]);
  }
  for (let i = required.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [required[i], required[j]] = [required[j], required[i]];
  }
  return required.join('');
}

export function createToken(payload: Omit<AuthPayload, 'exp'>, ttlSeconds = 60 * 60 * 12) {
  const body = b64(
    JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds }),
  );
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
  } catch {
    return null;
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    admin?: AuthenticatedAdmin;
  }
}

export async function login(username: string, password: string) {
  const normalized = username.trim().replace(/^@/, '').toLowerCase();
  const snap = await getDb().collection(COLLECTIONS.admins).doc(normalized).get();
  if (!snap.exists) return null;
  const admin = snap.data() as Admin;
  if (!admin.active || !(await verifyPassword(password, admin.passwordHash))) return null;
  const permissions = effectivePermissions(admin);
  const tv = admin.tokenVersion ?? 0;
  return {
    token: createToken({ username: admin.username, role: admin.role, tv }),
    admin: {
      username: admin.username,
      role: admin.role,
      permissions,
      displayName: admin.displayName ?? null,
      telegramId: admin.telegramId ?? null,
    },
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    const payload = token ? readToken(token) : null;
    if (!payload) return res.status(401).json({ error: 'Authentication required' });

    const snap = await getDb().collection(COLLECTIONS.admins).doc(payload.username).get();
    if (!snap.exists) return res.status(401).json({ error: 'Account no longer exists' });
    const admin = snap.data() as Admin;
    if (!admin.active) return res.status(401).json({ error: 'Account is disabled' });
    if ((payload.tv ?? 0) !== (admin.tokenVersion ?? 0)) {
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }

    req.admin = {
      username: admin.username,
      role: admin.role,
      exp: payload.exp,
      tv: admin.tokenVersion ?? 0,
      permissions: effectivePermissions(admin),
      displayName: admin.displayName ?? null,
      telegramId: admin.telegramId ?? null,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireSuperAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.admin?.role !== 'superadmin') {
    return res.status(403).json({ error: 'Super Admin access required' });
  }
  next();
}

export function requireAnyPage(pages: readonly AdminPage[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.admin) return res.status(401).json({ error: 'Authentication required' });
    if (req.admin.role === 'superadmin') return next();
    if (pages.some((p) => req.admin!.permissions.includes(p))) return next();
    return res.status(403).json({ error: 'You do not have permission to access this section.' });
  };
}

export function requirePage(page: AdminPage) {
  return requireAnyPage([page]);
}
