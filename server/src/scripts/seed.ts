/**
 * Seed script. Safe to run many times.
 *   npm run seed                      -> Super Admin + default settings
 *   npm run seed -- --sample          -> also sample payment accounts
 *   npm run seed -- --reset-password  -> also reset the Super Admin password from .env
 *
 * T-shirt types are NOT seeded: they need images, so add them in the dashboard.
 */
import { env } from '../config/env.js';
import { getDb } from '../config/firebase.js';
import { logger } from '../config/logger.js';
import { COLLECTIONS, SETTINGS_DOC_ID, SUPERADMIN_META_DOC_ID } from '../shared/constants.js';
import { DEFAULT_SETTINGS } from '../shared/settings.js';
import type { Admin } from '../shared/types.js';
import { normalizeTelegramUsername, validatePassword } from '../shared/validators.js';
import { hashPassword } from '../services/passwords.js';

const args = new Set(process.argv.slice(2));

async function main() {
  const usernameResult = normalizeTelegramUsername(env.SUPER_ADMIN_USERNAME ?? '');
  if (!usernameResult.ok) {
    throw new Error(
      'SUPER_ADMIN_USERNAME is missing or invalid in .env (Telegram username, 5-32 chars, letters/digits/_).',
    );
  }
  const passwordResult = validatePassword(env.SUPER_ADMIN_PASSWORD ?? '');
  if (!passwordResult.ok) {
    throw new Error('SUPER_ADMIN_PASSWORD is missing or too short in .env (minimum 8 characters).');
  }

  const db = getDb();
  const username = usernameResult.value;

  // 1. Super Admin (respect single-superadmin invariant if ownership was already transferred)
  const metaRef = db.collection(COLLECTIONS.systemMeta).doc(SUPERADMIN_META_DOC_ID);
  const existingSuperadmins = await db.collection(COLLECTIONS.admins).where('role', '==', 'superadmin').get();
  const otherSuperadmin = existingSuperadmins.docs.find((d) => d.id !== username);
  if (otherSuperadmin) {
    logger.info(
      `Super Admin @${otherSuperadmin.id} already exists; skipping @${username} promotion to preserve single superadmin`,
    );
  } else {
    const adminRef = db.collection(COLLECTIONS.admins).doc(username);
    const existing = await adminRef.get();
    if (!existing.exists) {
      const admin: Admin = {
        username,
        passwordHash: await hashPassword(passwordResult.value),
        role: 'superadmin',
        active: true,
        createdAt: new Date().toISOString(),
      };
      await adminRef.set(admin);
      logger.info(`Created Super Admin @${username}`);
    } else {
      const update: Partial<Admin> = { role: 'superadmin', active: true };
      if (args.has('--reset-password')) {
        update.passwordHash = await hashPassword(passwordResult.value);
        logger.info('Super Admin password reset from .env');
      }
      await adminRef.update(update);
      logger.info(`Super Admin @${username} already exists (role/active ensured)`);
    }
    if (!(await metaRef.get()).exists) {
      await metaRef.set({ username, updatedAt: new Date().toISOString() });
    }
  }

  // 2. Default settings (never overwrite existing values)
  const settingsRef = db.collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID);
  if (!(await settingsRef.get()).exists) {
    await settingsRef.set(DEFAULT_SETTINGS);
    logger.info('Created default settings');
  } else {
    logger.info('Settings already exist (unchanged)');
  }

  // 3. Optional sample data
  if (args.has('--sample')) {
    const col = db.collection(COLLECTIONS.paymentAccounts);
    if ((await col.limit(1).get()).empty) {
      const samples = [
        { method: 'CBE', accountNumber: '1000000000000', holderName: 'Sample Holder' },
        { method: 'Telebirr', accountNumber: '0911000000', holderName: 'Sample Holder' },
      ];
      for (const [i, s] of samples.entries()) {
        await col.add({ ...s, active: true, order: i });
      }
      logger.info('Created sample payment accounts (edit them in the dashboard!)');
    } else {
      logger.info('Payment accounts already exist, skipping samples');
    }
  }

  logger.info('Seed finished');
}

main().catch((err) => {
  logger.error(err instanceof Error ? err.message : err, 'Seed failed');
  process.exit(1);
});
