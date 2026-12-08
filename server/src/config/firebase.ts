import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { env, firebaseConfigured } from './env.js';
import { logger } from './logger.js';

let app: App | null = null;

/** Initialise Firebase Admin once. Throws a clear error if credentials are missing. */
export function getFirebaseApp(): App {
  if (app) return app;
  if (!firebaseConfigured) {
    throw new Error(
      'Firebase is not configured. Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY.',
    );
  }
  app =
    getApps()[0] ??
    initializeApp({
      credential: cert({
        projectId: env.FIREBASE_PROJECT_ID,
        clientEmail: env.FIREBASE_CLIENT_EMAIL,
        // Env files store newlines as the two characters \n
        privateKey: env.FIREBASE_PRIVATE_KEY!.replace(/\\n/g, '\n'),
      }),
      storageBucket: env.FIREBASE_STORAGE_BUCKET,
    });
  return app;
}

export function getDb(): Firestore {
  const db = getFirestore(getFirebaseApp());
  return db;
}

/** Lightweight connectivity check used by /health and at startup. */
export async function checkFirestore(): Promise<{ ok: boolean; error?: string }> {
  if (!firebaseConfigured) return { ok: false, error: 'not configured' };
  try {
    await getDb().collection('_health').doc('ping').get();
    return { ok: true };
  } catch (err) {
    logger.warn({ err }, 'Firestore health check failed');
    return { ok: false, error: err instanceof Error ? err.message : 'unknown error' };
  }
}
