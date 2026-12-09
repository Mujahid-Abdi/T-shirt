import { env } from '../config/env.js';
import { getDb } from '../config/firebase.js';
import { COLLECTIONS, SETTINGS_DOC_ID } from '../shared/constants.js';

export const RESET_CONFIRMATION_PHRASE = 'RESET TSHIRT SYSTEM';
export const CLOUDINARY_DESIGN_PREFIX = 'tshirt-designs/';

export interface ResetPreview {
  users: number;
  orders: number;
  tshirtTypes: number;
  paymentAccounts: number;
  botSessions: number;
  settingsDocs: number;
  cloudinaryImages: number;
  cloudinaryConfigured: boolean;
}

export interface ResetReport {
  deleted: {
    users: number;
    orders: number;
    tshirtTypes: number;
    paymentAccounts: number;
    botSessions: number;
    settingsCleared: boolean;
    cloudinaryImages: number;
  };
  errors: string[];
}

function cloudinaryAuthHeader(): string | null {
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    return null;
  }
  const encoded = Buffer.from(`${env.CLOUDINARY_API_KEY}:${env.CLOUDINARY_API_SECRET}`).toString('base64');
  return `Basic ${encoded}`;
}

/**
 * Lists only Cloudinary image public_ids scoped strictly to this app's
 * `tshirt-designs/` folder prefix. Never accesses other folders.
 */
async function listAppCloudinaryPublicIds(): Promise<string[]> {
  const authHeader = cloudinaryAuthHeader();
  if (!authHeader || !env.CLOUDINARY_CLOUD_NAME) return [];

  const publicIds: string[] = [];
  let nextCursor: string | undefined;

  do {
    const params = new URLSearchParams({
      prefix: CLOUDINARY_DESIGN_PREFIX,
      max_results: '500',
    });
    if (nextCursor) params.set('next_cursor', nextCursor);

    const url = `https://api.cloudinary.com/v1_1/${encodeURIComponent(env.CLOUDINARY_CLOUD_NAME)}/resources/image/upload?${params.toString()}`;
    const response = await fetch(url, { headers: { Authorization: authHeader } });
    const body = (await response.json().catch(() => ({}))) as {
      resources?: Array<{ public_id?: string }>;
      next_cursor?: string;
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new Error(body.error?.message || `Cloudinary list failed (${response.status})`);
    }
    for (const item of body.resources ?? []) {
      if (typeof item.public_id === 'string' && item.public_id.startsWith(CLOUDINARY_DESIGN_PREFIX)) {
        publicIds.push(item.public_id);
      }
    }
    nextCursor = typeof body.next_cursor === 'string' && body.next_cursor ? body.next_cursor : undefined;
  } while (nextCursor);

  return publicIds;
}

async function deleteAppCloudinaryAssets(publicIds: string[]): Promise<number> {
  if (publicIds.length === 0) return 0;
  const authHeader = cloudinaryAuthHeader();
  if (!authHeader || !env.CLOUDINARY_CLOUD_NAME) {
    throw new Error('Cloudinary credentials are not configured.');
  }

  let deletedCount = 0;
  for (let i = 0; i < publicIds.length; i += 100) {
    const chunk = publicIds.slice(i, i + 100);
    const params = new URLSearchParams();
    for (const id of chunk) params.append('public_ids[]', id);
    params.set('invalidate', 'true');

    const url = `https://api.cloudinary.com/v1_1/${encodeURIComponent(env.CLOUDINARY_CLOUD_NAME)}/resources/image/upload?${params.toString()}`;
    const response = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: authHeader },
    });
    const body = (await response.json().catch(() => ({}))) as {
      deleted?: Record<string, string>;
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new Error(body.error?.message || `Cloudinary delete failed (${response.status})`);
    }
    for (const status of Object.values(body.deleted ?? {})) {
      if (status === 'deleted') deletedCount++;
    }
  }
  return deletedCount;
}

async function countCollection(name: string): Promise<number> {
  const agg = await getDb().collection(name).count().get();
  return agg.data().count;
}

async function deleteCollectionPaginated(name: string, batchSize = 400): Promise<number> {
  const db = getDb();
  let deleted = 0;
  while (true) {
    const snap = await db.collection(name).limit(batchSize).get();
    if (snap.empty) break;
    const batch = db.batch();
    for (const doc of snap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
    deleted += snap.size;
  }
  return deleted;
}

export async function getSystemResetPreview(): Promise<ResetPreview> {
  const db = getDb();
  const cloudinaryConfigured = Boolean(
    env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET,
  );

  const [users, orders, tshirtTypes, paymentAccounts, botSessions, settingsSnap, publicIds] =
    await Promise.all([
      countCollection(COLLECTIONS.users),
      countCollection(COLLECTIONS.orders),
      countCollection(COLLECTIONS.tshirtTypes),
      countCollection(COLLECTIONS.paymentAccounts),
      countCollection(COLLECTIONS.botSessions),
      db.collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get(),
      cloudinaryConfigured ? listAppCloudinaryPublicIds() : Promise.resolve([]),
    ]);

  return {
    users,
    orders,
    tshirtTypes,
    paymentAccounts,
    botSessions,
    settingsDocs: settingsSnap.exists ? 1 : 0,
    cloudinaryImages: publicIds.length,
    cloudinaryConfigured,
  };
}

/**
 * Deletes all registration-cycle data and app-owned Cloudinary design assets.
 * Admins collection, env files, and infrastructure config are NEVER touched.
 */
export async function executeSystemReset(): Promise<ResetReport> {
  const report: ResetReport = {
    deleted: {
      users: 0,
      orders: 0,
      tshirtTypes: 0,
      paymentAccounts: 0,
      botSessions: 0,
      settingsCleared: false,
      cloudinaryImages: 0,
    },
    errors: [],
  };

  if (env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET) {
    try {
      const publicIds = await listAppCloudinaryPublicIds();
      report.deleted.cloudinaryImages = await deleteAppCloudinaryAssets(publicIds);
    } catch (err) {
      report.errors.push(
        `Cloudinary cleanup failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }

  const collections: Array<[keyof Pick<ResetReport['deleted'], 'users' | 'orders' | 'tshirtTypes' | 'paymentAccounts' | 'botSessions'>, string]> = [
    ['orders', COLLECTIONS.orders],
    ['users', COLLECTIONS.users],
    ['tshirtTypes', COLLECTIONS.tshirtTypes],
    ['paymentAccounts', COLLECTIONS.paymentAccounts],
    ['botSessions', COLLECTIONS.botSessions],
  ];

  for (const [key, collectionName] of collections) {
    try {
      report.deleted[key] = await deleteCollectionPaginated(collectionName);
    } catch (err) {
      report.errors.push(
        `Failed clearing ${collectionName}: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }

  try {
    const settingsRef = getDb().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID);
    if ((await settingsRef.get()).exists) {
      await settingsRef.delete();
      report.deleted.settingsCleared = true;
    }
  } catch (err) {
    report.errors.push(
      `Failed clearing settings: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }

  return report;
}
