import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { getDb } from '../config/firebase.js';
import {
  ADMIN_PAGES,
  COLLECTIONS,
  SUPERADMIN_META_DOC_ID,
  type AdminPage,
} from '../shared/constants.js';
import type { Admin } from '../shared/types.js';
import { normalizeTelegramUsername } from '../shared/validators.js';
import { recordAuditLog } from '../services/audit.js';
import {
  effectivePermissions,
  generateSecurePassword,
  login,
  requireAuth,
  requireSuperAdmin,
} from '../services/auth.js';
import { hashPassword, verifyPassword } from '../services/passwords.js';

export const authRouter = Router();
const db = () => getDb();
const iso = () => new Date().toISOString();

function publicAdmin(a: Admin) {
  return {
    username: a.username,
    role: a.role,
    active: a.active,
    permissions: effectivePermissions(a),
    telegramId: a.telegramId ?? null,
    displayName: a.displayName ?? null,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt ?? null,
  };
}

async function resolveVerifiedTelegramAccount(normalizedUsername: string): Promise<
  | { ok: true; telegramId: number; username: string; displayName: string }
  | { ok: false; error: string }
> {
  const dirSnap = await db().collection(COLLECTIONS.telegramDirectory).doc(normalizedUsername).get();
  let telegramId: number | null = dirSnap.exists ? Number(dirSnap.get('telegramId')) : null;
  let firstName = dirSnap.exists ? String(dirSnap.get('firstName') ?? '') : '';
  let lastName = dirSnap.exists ? String(dirSnap.get('lastName') ?? '') : '';

  if (!telegramId || !Number.isInteger(telegramId) || telegramId <= 0) {
    const userSnap = await db()
      .collection(COLLECTIONS.users)
      .where('telegramUsername', '==', normalizedUsername)
      .limit(1)
      .get();
    if (!userSnap.empty) {
      const u = userSnap.docs[0];
      const tid = Number(u.get('telegramId'));
      if (Number.isInteger(tid) && tid > 0) {
        telegramId = tid;
        firstName = String(u.get('firstName') ?? u.get('fullName') ?? '');
        lastName = String(u.get('lastName') ?? '');
      }
    }
  }

  if (!telegramId || !Number.isInteger(telegramId) || telegramId <= 0) {
    return {
      ok: false,
      error: `No verified Telegram account found for @${normalizedUsername}. Ask them to open the Telegram bot and send /start first, then verify again.`,
    };
  }

  if (env.BOT_TOKEN) {
    try {
      const chatRes = await fetch(
        `https://api.telegram.org/bot${env.BOT_TOKEN}/getChat?chat_id=${telegramId}`,
      );
      const chatJson = (await chatRes.json().catch(() => ({}))) as {
        ok?: boolean;
        result?: { id?: number; username?: string; first_name?: string; last_name?: string };
      };
      if (chatRes.ok && chatJson.ok && chatJson.result) {
        const liveUsername = chatJson.result.username?.trim().toLowerCase() ?? '';
        if (liveUsername !== normalizedUsername) {
          return {
            ok: false,
            error: `Telegram account ID ${telegramId} currently has username @${liveUsername || '(none)'}, which does not match @${normalizedUsername}. Ask them to send /start again.`,
          };
        }
        firstName = chatJson.result.first_name ?? firstName;
        lastName = chatJson.result.last_name ?? lastName;
      }
    } catch {
      // Fall back to stored telegramDirectory record if live Telegram lookup is temporarily unreachable
    }
  }

  const displayName = [firstName, lastName].filter(Boolean).join(' ').trim() || `@${normalizedUsername}`;
  return { ok: true, telegramId, username: normalizedUsername, displayName };
}

authRouter.post('/login', async (req, res, next) => {
  try {
    const input = z
      .object({ username: z.string().min(1), password: z.string().min(1) })
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Username and password are required' });
    const result = await login(input.data.username, input.data.password);
    if (!result) return res.status(401).json({ error: 'Invalid credentials or inactive account' });
    res.json(result);
  } catch (e) {
    next(e);
  }
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({
    admin: {
      username: req.admin!.username,
      role: req.admin!.role,
      permissions: req.admin!.permissions,
      displayName: req.admin!.displayName,
      telegramId: req.admin!.telegramId,
    },
  });
});

authRouter.get('/admins/verify-telegram', requireAuth, requireSuperAdmin, async (req, res, next) => {
  try {
    const raw = typeof req.query.username === 'string' ? req.query.username : '';
    const parsed = normalizeTelegramUsername(raw);
    if (!parsed.ok) {
      return res.status(400).json({ error: 'Enter a valid Telegram username (5-32 letters, digits, or _).' });
    }
    const verified = await resolveVerifiedTelegramAccount(parsed.value);
    if (!verified.ok) {
      return res.status(404).json({ verified: false, error: verified.error });
    }
    res.json({ verified: true, ...verified });
  } catch (e) {
    next(e);
  }
});

authRouter.get('/admins', requireAuth, requireSuperAdmin, async (_req, res, next) => {
  try {
    const snap = await db().collection(COLLECTIONS.admins).get();
    const admins = snap.docs
      .map((d) => publicAdmin(d.data() as Admin))
      .sort((a, b) => {
        if (a.role !== b.role) return a.role === 'superadmin' ? -1 : 1;
        return a.username.localeCompare(b.username);
      });
    res.json({ admins });
  } catch (e) {
    next(e);
  }
});

authRouter.post('/admins', requireAuth, requireSuperAdmin, async (req, res, next) => {
  try {
    const input = z
      .object({
        username: z.string(),
        telegramId: z.number().int().positive(),
        permissions: z.array(z.enum(ADMIN_PAGES)).min(1, 'Select at least one dashboard page.'),
        displayName: z.string().max(80).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: input.error.flatten() });

    const usernameResult = normalizeTelegramUsername(input.data.username);
    if (!usernameResult.ok) {
      return res.status(400).json({ error: 'Invalid Telegram username.' });
    }
    const username = usernameResult.value;

    const verified = await resolveVerifiedTelegramAccount(username);
    if (!verified.ok) {
      return res.status(400).json({ error: verified.error });
    }
    if (verified.telegramId !== input.data.telegramId) {
      return res.status(400).json({
        error: 'Submitted Telegram ID does not match the verified Telegram account for this username.',
      });
    }

    const ref = db().collection(COLLECTIONS.admins).doc(username);
    if ((await ref.get()).exists) {
      return res.status(409).json({ error: 'An administrator with this username already exists.' });
    }

    const generatedPassword = generateSecurePassword(14);
    const now = iso();
    const permissions = Array.from(new Set<AdminPage>(input.data.permissions));
    const displayName = input.data.displayName?.trim() || verified.displayName;
    const adminDoc: Admin = {
      username,
      passwordHash: await hashPassword(generatedPassword),
      role: 'admin',
      active: true,
      permissions,
      telegramId: verified.telegramId,
      displayName,
      tokenVersion: 0,
      createdAt: now,
      updatedAt: now,
    };
    await ref.set(adminDoc);
    await recordAuditLog({
      action: 'admin_created',
      actor: req.admin!.username,
      actorRole: req.admin!.role,
      targetId: username,
      details: { telegramId: verified.telegramId, permissions },
      createdAt: now,
    });

    res.status(201).json({
      admin: publicAdmin(adminDoc),
      generatedPassword,
    });
  } catch (e) {
    next(e);
  }
});

authRouter.patch('/admins/:username', requireAuth, requireSuperAdmin, async (req, res, next) => {
  try {
    const parsedName = normalizeTelegramUsername(req.params.username);
    if (!parsedName.ok) return res.status(400).json({ error: 'Invalid username.' });
    const target = parsedName.value;
    if (target === req.admin!.username) {
      return res.status(400).json({ error: 'You cannot modify your own permissions or active status.' });
    }

    const input = z
      .object({
        permissions: z.array(z.enum(ADMIN_PAGES)).min(1, 'Select at least one permission.').optional(),
        active: z.boolean().optional(),
        displayName: z.string().min(1).max(80).nullable().optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: input.error.flatten() });

    const ref = db().collection(COLLECTIONS.admins).doc(target);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Administrator not found.' });
    const existing = snap.data() as Admin;
    if (existing.role === 'superadmin') {
      return res.status(403).json({ error: 'Cannot modify the superadmin through this endpoint.' });
    }

    const now = iso();
    const update: Partial<Admin> = { updatedAt: now };
    if (input.data.permissions !== undefined) {
      update.permissions = Array.from(new Set<AdminPage>(input.data.permissions));
    }
    if (input.data.active !== undefined) {
      update.active = input.data.active;
      if (!input.data.active) {
        update.tokenVersion = (existing.tokenVersion ?? 0) + 1;
      }
    }
    if (input.data.displayName !== undefined) {
      update.displayName = input.data.displayName;
    }

    await ref.update(update);
    await recordAuditLog({
      action: 'admin_updated',
      actor: req.admin!.username,
      actorRole: req.admin!.role,
      targetId: target,
      details: {
        permissions: update.permissions,
        active: update.active,
      },
      createdAt: now,
    });

    res.json({ admin: publicAdmin({ ...existing, ...update }) });
  } catch (e) {
    next(e);
  }
});

authRouter.post(
  '/admins/:username/reset-password',
  requireAuth,
  requireSuperAdmin,
  async (req, res, next) => {
    try {
      const parsedName = normalizeTelegramUsername(req.params.username);
      if (!parsedName.ok) return res.status(400).json({ error: 'Invalid username.' });
      const target = parsedName.value;
      if (target === req.admin!.username) {
        return res.status(400).json({ error: 'Cannot regenerate the active superadmin password here.' });
      }

      const ref = db().collection(COLLECTIONS.admins).doc(target);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: 'Administrator not found.' });
      const existing = snap.data() as Admin;
      if (existing.role === 'superadmin') {
        return res.status(403).json({ error: 'Cannot reset superadmin password through this endpoint.' });
      }

      const generatedPassword = generateSecurePassword(14);
      const now = iso();
      await ref.update({
        passwordHash: await hashPassword(generatedPassword),
        tokenVersion: (existing.tokenVersion ?? 0) + 1,
        updatedAt: now,
      });

      await recordAuditLog({
        action: 'admin_password_reset',
        actor: req.admin!.username,
        actorRole: req.admin!.role,
        targetId: target,
        createdAt: now,
      });

      res.json({ username: target, generatedPassword });
    } catch (e) {
      next(e);
    }
  },
);

authRouter.delete('/admins/:username', requireAuth, requireSuperAdmin, async (req, res, next) => {
  try {
    const parsedName = normalizeTelegramUsername(req.params.username);
    if (!parsedName.ok) return res.status(400).json({ error: 'Invalid username.' });
    const target = parsedName.value;
    if (target === req.admin!.username) {
      return res.status(400).json({ error: 'You cannot delete your own account.' });
    }

    const ref = db().collection(COLLECTIONS.admins).doc(target);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Administrator not found.' });
    const existing = snap.data() as Admin;
    if (existing.role === 'superadmin') {
      return res.status(403).json({ error: 'Cannot delete the active superadmin.' });
    }

    await ref.delete();
    await recordAuditLog({
      action: 'admin_deleted',
      actor: req.admin!.username,
      actorRole: req.admin!.role,
      targetId: target,
    });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

authRouter.post('/superadmin/transfer', requireAuth, requireSuperAdmin, async (req, res, next) => {
  try {
    const input = z
      .object({
        targetUsername: z.string().min(1),
        currentPassword: z.string().min(1),
        formerSuperadminPermissions: z
          .array(z.enum(ADMIN_PAGES))
          .min(1, 'Select at least one permission for the former superadmin.'),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: input.error.flatten() });

    const parsedTarget = normalizeTelegramUsername(input.data.targetUsername);
    if (!parsedTarget.ok) return res.status(400).json({ error: 'Invalid target username.' });
    const targetUsername = parsedTarget.value;
    const currentUsername = req.admin!.username;

    if (targetUsername === currentUsername) {
      return res.status(400).json({ error: 'You cannot transfer superadmin ownership to yourself.' });
    }

    const currentRef = db().collection(COLLECTIONS.admins).doc(currentUsername);
    const currentSnapPre = await currentRef.get();
    if (!currentSnapPre.exists) {
      return res.status(404).json({ error: 'Current superadmin account not found.' });
    }
    const preData = currentSnapPre.data() as Admin;
    if (!(await verifyPassword(input.data.currentPassword, preData.passwordHash))) {
      return res.status(401).json({ error: 'Current password verification failed.' });
    }

    const targetRef = db().collection(COLLECTIONS.admins).doc(targetUsername);
    const metaRef = db().collection(COLLECTIONS.systemMeta).doc(SUPERADMIN_META_DOC_ID);
    const auditRef = db().collection(COLLECTIONS.auditLogs).doc();
    const superadminQuery = db().collection(COLLECTIONS.admins).where('role', '==', 'superadmin');
    const formerPermissions = Array.from(new Set<AdminPage>(input.data.formerSuperadminPermissions));

    await db().runTransaction(async (tx) => {
      const [currentSnap, targetSnap, metaSnap, superSnap] = await Promise.all([
        tx.get(currentRef),
        tx.get(targetRef),
        tx.get(metaRef),
        tx.get(superadminQuery),
      ]);

      if (!currentSnap.exists) {
        throw Object.assign(new Error('Current superadmin account no longer exists.'), { status: 404 });
      }
      const current = currentSnap.data() as Admin;
      if (!current.active || current.role !== 'superadmin') {
        throw Object.assign(new Error('Only the active superadmin can transfer ownership.'), { status: 403 });
      }
      if (superSnap.docs.length !== 1 || superSnap.docs[0].id !== currentUsername) {
        throw Object.assign(new Error('Superadmin ownership invariant check failed.'), { status: 409 });
      }
      if (metaSnap.exists && metaSnap.get('username') && metaSnap.get('username') !== currentUsername) {
        throw Object.assign(new Error('Authoritative superadmin record does not match current user.'), {
          status: 409,
        });
      }

      if (!targetSnap.exists) {
        throw Object.assign(new Error('Target administrator not found.'), { status: 404 });
      }
      const target = targetSnap.data() as Admin;
      if (!target.active) {
        throw Object.assign(new Error('Disabled accounts cannot receive superadmin ownership.'), {
          status: 400,
        });
      }
      if (target.role !== 'admin') {
        throw Object.assign(new Error('Target account must be a regular administrator.'), { status: 400 });
      }
      if (!target.telegramId || !Number.isInteger(target.telegramId) || target.telegramId <= 0) {
        throw Object.assign(
          new Error('Target administrator must have a verified Telegram account ID.'),
          { status: 400 },
        );
      }

      const now = iso();
      tx.update(targetRef, {
        role: 'superadmin',
        permissions: [...ADMIN_PAGES],
        tokenVersion: (target.tokenVersion ?? 0) + 1,
        updatedAt: now,
      });
      tx.update(currentRef, {
        role: 'admin',
        permissions: formerPermissions,
        tokenVersion: (current.tokenVersion ?? 0) + 1,
        updatedAt: now,
      });
      tx.set(metaRef, {
        username: targetUsername,
        telegramId: target.telegramId,
        previousUsername: currentUsername,
        updatedAt: now,
      });
      tx.set(auditRef, {
        action: 'superadmin_transfer',
        actor: currentUsername,
        actorRole: 'superadmin',
        targetId: targetUsername,
        details: {
          from: currentUsername,
          to: targetUsername,
          formerPermissions,
        },
        createdAt: now,
      });
    });

    res.json({
      ok: true,
      newSuperadmin: targetUsername,
      demotedTo: {
        username: currentUsername,
        role: 'admin',
        permissions: formerPermissions,
      },
    });
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(e);
  }
});
