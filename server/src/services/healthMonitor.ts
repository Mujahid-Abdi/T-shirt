import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import { checkFirestore, getDb } from '../config/firebase.js';
import { COLLECTIONS, HEALTH_MONITOR_DOC_ID } from '../shared/constants.js';

export const MONITOR_INTERVAL_MS = 10 * 60 * 1000;
export const DELAY_TOLERANCE_MS = 5 * 60 * 1000;
export const UNREACHABLE_THRESHOLD_MS = 30 * 60 * 1000;
export const CONSECUTIVE_FAILURE_THRESHOLD = 3;
export const MAX_HISTORY_ITEMS = 20;

export type MonitorHealthStatus = 'healthy' | 'delayed' | 'unreachable' | 'unknown';

export interface HeartbeatHistoryEntry {
  checkedAt: string;
  ok: boolean;
  responseTimeMs: number;
  errorCategory: string | null;
}

export interface PersistedHealthRecord {
  lastSuccessfulCheck: string | null;
  lastFailedCheck: string | null;
  lastCheckAt: string | null;
  lastResponseTimeMs: number | null;
  consecutiveFailures: number;
  lastErrorCategory: string | null;
  recentHistory: HeartbeatHistoryEntry[];
}

export interface DashboardHealthSnapshot {
  status: MonitorHealthStatus;
  stale: boolean;
  statusReason: string;
  lastSuccessfulCheck: string | null;
  lastFailedCheck: string | null;
  responseTimeMs: number | null;
  monitoringIntervalMinutes: number;
  delayToleranceMinutes: number;
  unreachableThresholdMinutes: number;
  backendUrl: string | null;
  consecutiveFailures: number;
  lastErrorCategory: string | null;
  tokenConfigured: boolean;
  recentHistory: HeartbeatHistoryEntry[];
}

let shuttingDown = false;
export function markShuttingDown() {
  shuttingDown = true;
}
export function isShuttingDown() {
  return shuttingDown;
}

const memoryRecord: PersistedHealthRecord = {
  lastSuccessfulCheck: null,
  lastFailedCheck: null,
  lastCheckAt: null,
  lastResponseTimeMs: null,
  consecutiveFailures: 0,
  lastErrorCategory: null,
  recentHistory: [],
};

const HEARTBEAT_WINDOW_MS = 60_000;
const HEARTBEAT_MAX_PER_WINDOW = 12;
const heartbeatCallsByIp = new Map<string, number[]>();

export function isHeartbeatRateLimited(ipKey: string, nowMs = Date.now()): boolean {
  const recent = (heartbeatCallsByIp.get(ipKey) ?? []).filter(
    (ts) => nowMs - ts < HEARTBEAT_WINDOW_MS,
  );
  if (recent.length >= HEARTBEAT_MAX_PER_WINDOW) {
    heartbeatCallsByIp.set(ipKey, recent);
    return true;
  }
  recent.push(nowMs);
  heartbeatCallsByIp.set(ipKey, recent);
  return false;
}

export function verifyHealthCheckToken(
  authHeader: string | undefined,
): 'ok' | 'unconfigured' | 'unauthorized' {
  if (!env.HEALTH_CHECK_TOKEN) return 'unconfigured';
  if (!authHeader) return 'unauthorized';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const presented = match?.[1]?.trim();
  if (!presented) return 'unauthorized';

  const expectedHash = createHash('sha256').update(env.HEALTH_CHECK_TOKEN).digest();
  const actualHash = createHash('sha256').update(presented).digest();
  return timingSafeEqual(expectedHash, actualHash) ? 'ok' : 'unauthorized';
}

export function categorizeHealthError(rawError?: string): string {
  const msg = (rawError ?? '').toLowerCase();
  if (!msg) return 'firestore_unavailable';
  if (msg.includes('not configured')) return 'firestore_not_configured';
  if (msg.includes('permission') || msg.includes('unauthenticated') || msg.includes('credential')) {
    return 'firestore_permission_denied';
  }
  if (msg.includes('timeout') || msg.includes('deadline')) return 'firestore_timeout';
  if (msg.includes('write') || msg.includes('persist')) return 'monitor_write_failed';
  return 'firestore_unavailable';
}

export function computeHealthSnapshot(
  record: PersistedHealthRecord,
  nowMs = Date.now(),
  extra?: { backendUrl?: string | null; tokenConfigured?: boolean },
): DashboardHealthSnapshot {
  const {
    lastSuccessfulCheck,
    lastFailedCheck,
    lastResponseTimeMs,
    consecutiveFailures,
    lastErrorCategory,
    recentHistory,
  } = record;

  let status: MonitorHealthStatus = 'unknown';
  let stale = false;
  let statusReason = 'No heartbeat checks recorded yet.';

  const lastOkMs = lastSuccessfulCheck ? Date.parse(lastSuccessfulCheck) : Number.NaN;
  const hasLastOk = Number.isFinite(lastOkMs);
  const ageMs = hasLastOk ? Math.max(0, nowMs - lastOkMs) : Number.POSITIVE_INFINITY;

  if (!hasLastOk && !lastFailedCheck) {
    status = 'unknown';
    stale = false;
    statusReason = 'Awaiting the first external heartbeat check.';
  } else if (consecutiveFailures >= CONSECUTIVE_FAILURE_THRESHOLD || (!hasLastOk && lastFailedCheck)) {
    status = 'unreachable';
    stale = false;
    statusReason = `Confirmed check failures (${consecutiveFailures} consecutive failure${consecutiveFailures === 1 ? '' : 's'}).`;
  } else if (ageMs <= MONITOR_INTERVAL_MS + DELAY_TOLERANCE_MS && consecutiveFailures === 0) {
    status = 'healthy';
    stale = false;
    statusReason = 'Recent heartbeat succeeded within the expected monitoring window.';
  } else if (ageMs <= UNREACHABLE_THRESHOLD_MS) {
    status = 'delayed';
    stale = consecutiveFailures === 0;
    statusReason =
      consecutiveFailures > 0
        ? `Recent failure recorded (${consecutiveFailures} consecutive failure${consecutiveFailures === 1 ? '' : 's'}); waiting for recovery.`
        : 'Monitoring data is stale: last successful heartbeat exceeded the 15-minute window.';
  } else {
    status = 'unreachable';
    stale = consecutiveFailures === 0;
    statusReason =
      consecutiveFailures > 0
        ? `No successful heartbeat within 30 minutes (${consecutiveFailures} consecutive failures).`
        : 'Monitoring data is stale: no successful heartbeat received within 30 minutes (scheduler may be delayed or service asleep).';
  }

  return {
    status,
    stale,
    statusReason,
    lastSuccessfulCheck,
    lastFailedCheck,
    responseTimeMs: lastResponseTimeMs,
    monitoringIntervalMinutes: Math.round(MONITOR_INTERVAL_MS / 60_000),
    delayToleranceMinutes: Math.round(DELAY_TOLERANCE_MS / 60_000),
    unreachableThresholdMinutes: Math.round(UNREACHABLE_THRESHOLD_MS / 60_000),
    backendUrl: extra?.backendUrl ?? env.BACKEND_PUBLIC_URL ?? null,
    consecutiveFailures,
    lastErrorCategory,
    tokenConfigured: extra?.tokenConfigured ?? Boolean(env.HEALTH_CHECK_TOKEN),
    recentHistory,
  };
}

function normalizePersistedRecord(raw: Record<string, unknown> | undefined): PersistedHealthRecord {
  if (!raw) {
    return { ...memoryRecord, recentHistory: [...memoryRecord.recentHistory] };
  }
  const history = Array.isArray(raw.recentHistory)
    ? raw.recentHistory
        .filter((item): item is HeartbeatHistoryEntry => Boolean(item && typeof item === 'object'))
        .slice(0, MAX_HISTORY_ITEMS)
    : [];
  return {
    lastSuccessfulCheck: typeof raw.lastSuccessfulCheck === 'string' ? raw.lastSuccessfulCheck : null,
    lastFailedCheck: typeof raw.lastFailedCheck === 'string' ? raw.lastFailedCheck : null,
    lastCheckAt: typeof raw.lastCheckAt === 'string' ? raw.lastCheckAt : null,
    lastResponseTimeMs: typeof raw.lastResponseTimeMs === 'number' ? raw.lastResponseTimeMs : null,
    consecutiveFailures: typeof raw.consecutiveFailures === 'number' ? raw.consecutiveFailures : 0,
    lastErrorCategory: typeof raw.lastErrorCategory === 'string' ? raw.lastErrorCategory : null,
    recentHistory: history,
  };
}

export async function recordHeartbeat(): Promise<{
  ok: boolean;
  result: 'ok' | 'degraded';
  timestamp: string;
  responseTimeMs: number;
  errorCategory?: string;
}> {
  const startedAt = performance.now();
  const timestamp = new Date().toISOString();
  const firestore = await checkFirestore();
  const responseTimeMs = Math.max(1, Math.round(performance.now() - startedAt));

  if (firestore.ok) {
    try {
      const ref = getDb().collection(COLLECTIONS.systemMeta).doc(HEALTH_MONITOR_DOC_ID);
      const snap = await ref.get();
      const current = normalizePersistedRecord(snap.exists ? snap.data() : undefined);
      const entry: HeartbeatHistoryEntry = {
        checkedAt: timestamp,
        ok: true,
        responseTimeMs,
        errorCategory: null,
      };
      const updated: PersistedHealthRecord = {
        lastSuccessfulCheck: timestamp,
        lastFailedCheck: current.lastFailedCheck,
        lastCheckAt: timestamp,
        lastResponseTimeMs: responseTimeMs,
        consecutiveFailures: 0,
        lastErrorCategory: null,
        recentHistory: [entry, ...current.recentHistory].slice(0, MAX_HISTORY_ITEMS),
      };
      await ref.set(updated);
      Object.assign(memoryRecord, updated);
      return { ok: true, result: 'ok', timestamp, responseTimeMs };
    } catch (err) {
      const category = categorizeHealthError(
        `write ${err instanceof Error ? err.message : 'failed'}`,
      );
      memoryRecord.lastFailedCheck = timestamp;
      memoryRecord.lastCheckAt = timestamp;
      memoryRecord.lastResponseTimeMs = responseTimeMs;
      memoryRecord.consecutiveFailures += 1;
      memoryRecord.lastErrorCategory = category;
      memoryRecord.recentHistory = [
        { checkedAt: timestamp, ok: false, responseTimeMs, errorCategory: category },
        ...memoryRecord.recentHistory,
      ].slice(0, MAX_HISTORY_ITEMS);
      return { ok: false, result: 'degraded', timestamp, responseTimeMs, errorCategory: category };
    }
  }

  const errorCategory = categorizeHealthError(firestore.error);
  memoryRecord.lastFailedCheck = timestamp;
  memoryRecord.lastCheckAt = timestamp;
  memoryRecord.lastResponseTimeMs = responseTimeMs;
  memoryRecord.consecutiveFailures += 1;
  memoryRecord.lastErrorCategory = errorCategory;
  memoryRecord.recentHistory = [
    { checkedAt: timestamp, ok: false, responseTimeMs, errorCategory },
    ...memoryRecord.recentHistory,
  ].slice(0, MAX_HISTORY_ITEMS);

  return { ok: false, result: 'degraded', timestamp, responseTimeMs, errorCategory };
}

export async function getDashboardHealthSnapshot(): Promise<DashboardHealthSnapshot> {
  try {
    const snap = await getDb()
      .collection(COLLECTIONS.systemMeta)
      .doc(HEALTH_MONITOR_DOC_ID)
      .get();
    const persisted = normalizePersistedRecord(snap.exists ? snap.data() : undefined);
    // Merge newer in-memory failure state if Firestore write failed after a prior success
    const useMemoryFailure =
      memoryRecord.lastFailedCheck &&
      (!persisted.lastCheckAt || memoryRecord.lastFailedCheck > persisted.lastCheckAt);
    const merged: PersistedHealthRecord = useMemoryFailure
      ? {
          ...persisted,
          lastFailedCheck: memoryRecord.lastFailedCheck,
          lastCheckAt: memoryRecord.lastCheckAt,
          lastResponseTimeMs: memoryRecord.lastResponseTimeMs,
          consecutiveFailures: Math.max(persisted.consecutiveFailures, memoryRecord.consecutiveFailures),
          lastErrorCategory: memoryRecord.lastErrorCategory,
          recentHistory: memoryRecord.recentHistory.length
            ? memoryRecord.recentHistory
            : persisted.recentHistory,
        }
      : persisted;
    return computeHealthSnapshot(merged);
  } catch (err) {
    const category = categorizeHealthError(err instanceof Error ? err.message : undefined);
    return computeHealthSnapshot({
      ...memoryRecord,
      lastErrorCategory: memoryRecord.lastErrorCategory ?? category,
    });
  }
}
