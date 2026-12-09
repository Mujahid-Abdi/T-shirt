import { getDb } from '../config/firebase.js';
import { COLLECTIONS } from '../shared/constants.js';

export interface AuditLogInput {
  action: string;
  actor: string;
  actorRole: string;
  targetId: string;
  details?: Record<string, unknown>;
  createdAt?: string;
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) clean[k] = v;
  }
  return clean;
}

export async function recordAuditLog(entry: AuditLogInput): Promise<void> {
  const createdAt = entry.createdAt ?? new Date().toISOString();
  await getDb().collection(COLLECTIONS.auditLogs).add({
    action: entry.action,
    actor: entry.actor,
    actorRole: entry.actorRole,
    targetId: entry.targetId,
    details: stripUndefined(entry.details ?? {}),
    createdAt,
  });
}
