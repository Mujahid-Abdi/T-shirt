import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/api/app.js';
import * as firebaseConfig from '../src/config/firebase.js';
import { buildOrdersPdf } from '../src/services/ordersPdf.js';
import {
  formatAdminIdentity,
  formatDeliveredMessage,
  formatPaymentConfirmedMessage,
} from '../src/services/telegramNotify.js';
import {
  buildWelcomeCaption,
  finishOrder,
  formatPaymentInstructionMessage,
  formatTrackingMessage,
  isLookupRateLimited,
  processCallback,
  processMessage,
  WELCOME_GREETING,
} from '../src/bot/telegram.js';
import {
  CLOUDINARY_DESIGN_PREFIX,
  RESET_CONFIRMATION_PHRASE,
} from '../src/services/systemReset.js';
import {
  CLEAR_ALL_ORDERS_PHRASE,
  isActiveSendingLease,
  matchesOrderSearch,
  NOTIFICATION_LEASE_MS,
} from '../src/api/resources.js';
import { createToken, effectivePermissions, generateSecurePassword } from '../src/services/auth.js';
import { ADMIN_PAGES } from '../src/shared/constants.js';
import {
  getEffectiveShirtPrice,
  resolvePricingMode,
  validatePositivePrice,
  withComputedPricing,
} from '../src/shared/pricing.js';
import { validatePassword } from '../src/shared/validators.js';
import { resolveBrandingAsset } from '../src/config/branding.js';
import {
  categorizeHealthError,
  computeHealthSnapshot,
  getDashboardHealthSnapshot,
  isHeartbeatRateLimited,
  recordHeartbeat,
  UNREACHABLE_THRESHOLD_MS,
  verifyHealthCheckToken,
} from '../src/services/healthMonitor.js';
import { env } from '../src/config/env.js';

describe('ordersPdf', () => {
  it('generates a valid PDF without phone numbers and with phone numbers', async () => {
    const withoutPhone = await buildOrdersPdf({
      includePhone: false,
      rows: [{ serial: 1, nameOnShirt: 'MUJAHID', size: 'M', numberOnShirt: 10, phone: '+251911223344' }],
    });
    expect(withoutPhone.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const withPhone = await buildOrdersPdf({
      includePhone: true,
      rows: [{ serial: 1, nameOnShirt: 'MUJAHID', size: 'M', numberOnShirt: 10, phone: '+251911223344' }],
    });
    expect(withPhone.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('paginates large order lists across multiple pages', async () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({
      serial: i + 1,
      nameOnShirt: `STUDENT ${i + 1}`,
      size: 'L',
      numberOnShirt: i % 99,
      phone: '+251911000000',
    }));
    const pdf = await buildOrdersPdf({ includePhone: true, rows });
    const text = pdf.toString('latin1');
    const pageMatches = text.match(/\/Type \/Page\b/g) ?? [];
    expect(pageMatches.length).toBeGreaterThan(2);
  });

  it('handles empty result sets cleanly', async () => {
    const emptyPdf = await buildOrdersPdf({ includePhone: false, rows: [] });
    expect(emptyPdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('renders grouped sections by display order and embeds HUMSJ logo', async () => {
    const grouped = await buildOrdersPdf({
      includePhone: true,
      sections: [
        {
          title: 'Teal Classic',
          displayOrder: 0,
          rows: [{ serial: 1, nameOnShirt: 'AHMED', size: 'M', numberOnShirt: 10, phone: '+251911223344' }],
        },
        {
          title: 'White Edition',
          displayOrder: 1,
          rows: [{ serial: 1, nameOnShirt: 'FATIMA', size: 'L', numberOnShirt: 7, phone: '+251922334455' }],
        },
      ],
    });
    expect(grouped.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(grouped.length).toBeGreaterThan(2000);
  });
});

describe('telegram notifications & tracking', () => {
  it('formats payment confirmation with all required escaped fields and admin identity', () => {
    const msg = formatPaymentConfirmedMessage({
      fullName: 'Abebe <Admin>',
      orderId: 'ORD1234567890',
      tshirtName: 'Classic Green',
      nameOnShirt: 'ABEBE',
      numberOnShirt: 7,
      size: 'XL',
      campusLabel: 'Main Campus',
      confirmedBy: '@mu2win',
    });
    expect(msg).toContain('Your payment has been confirmed.');
    expect(msg).toContain('Abebe &lt;Admin&gt;');
    expect(msg).toContain('#ORD1234567890');
    expect(msg).toContain('Classic Green');
    expect(msg).toContain('ABEBE');
    expect(msg).toContain('7');
    expect(msg).toContain('XL');
    expect(msg).toContain('Main Campus');
    expect(msg).toContain('Payment Approved');
    expect(msg).toContain('Confirmed by: @mu2win');
  });

  it('formats single and bulk delivery notifications with admin identity', () => {
    const single = formatDeliveredMessage(['ORD1'], '@adminone');
    expect(single).toContain('#ORD1');
    expect(single).toContain('Your T-shirt order has been marked as delivered.');
    expect(single).toContain('Updated by: @adminone');

    const bulk = formatDeliveredMessage(['ORD1', 'ORD2'], 'Admin Display');
    expect(bulk).toContain('#ORD1');
    expect(bulk).toContain('#ORD2');
    expect(bulk).toContain('Your T-shirt orders have been marked as delivered.');
    expect(bulk).toContain('Updated by: Admin Display');
  });

  it('resolves admin notification identity cleanly', () => {
    expect(formatAdminIdentity({ username: 'mu2win', displayName: 'Mujahid' })).toBe('@mu2win');
    expect(formatAdminIdentity({ username: '', displayName: 'Mujahid' })).toBe('Mujahid');
  });

  it('formats tracking message without exposing private info', () => {
    expect(formatTrackingMessage('ABC123456789', 'awaiting_confirmation', undefined)).toContain('Payment Pending');
    expect(formatTrackingMessage('ABC123456789', 'confirmed', 'not_delivered')).toContain('Payment Approved');
    expect(formatTrackingMessage('ABC123456789', 'confirmed', 'delivered')).toContain('Delivered');
    expect(formatTrackingMessage('ABC123456789', 'rejected', 'not_delivered')).toContain('Payment Rejected');
  });

  it('rate-limits excessive order lookups per user', () => {
    const uid = 999888777;
    const base = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) {
      expect(isLookupRateLimited(uid, base + i * 100)).toBe(false);
    }
    expect(isLookupRateLimited(uid, base + 2000)).toBe(true);
    expect(isLookupRateLimited(uid, base + 65_000)).toBe(false);
  });
});

describe('system reset safety constants', () => {
  it('enforces exact phrase and scoped Cloudinary folder prefix', () => {
    expect(RESET_CONFIRMATION_PHRASE).toBe('RESET TSHIRT SYSTEM');
    expect(CLOUDINARY_DESIGN_PREFIX).toBe('tshirt-designs/');
  });
});

describe('notification sending lease', () => {
  it('blocks concurrent sends while lease is active and allows recovery after expiry', () => {
    const now = 1_700_000_100_000;
    const freshLease = new Date(now - 5_000).toISOString();
    const expiredLease = new Date(now - NOTIFICATION_LEASE_MS - 1_000).toISOString();

    expect(isActiveSendingLease('sending', freshLease, now)).toBe(true);
    expect(isActiveSendingLease('sending', expiredLease, now)).toBe(false);
    expect(isActiveSendingLease('sending', null, now)).toBe(false);
    expect(isActiveSendingLease('failed', freshLease, now)).toBe(false);
    expect(isActiveSendingLease('sent', freshLease, now)).toBe(false);
  });
});

describe('permissions, generated passwords, order search, and HUMSJ branding', () => {
  it('computes effective permissions for superadmin and regular admins', () => {
    expect(effectivePermissions({ role: 'superadmin', permissions: ['orders'] })).toEqual([
      ...ADMIN_PAGES,
    ]);
    expect(effectivePermissions({ role: 'admin', permissions: ['orders', 'users'] })).toEqual([
      'orders',
      'users',
    ]);
    expect(effectivePermissions({ role: 'admin' })).toEqual([]);
  });

  it('generates valid strong passwords', () => {
    for (let i = 0; i < 10; i++) {
      const pw = generateSecurePassword(14);
      expect(pw.length).toBe(14);
      expect(validatePassword(pw).ok).toBe(true);
    }
  });

  it('matches orders by full/partial ID and Ethiopian phone formats', () => {
    const order = { id: '3uYpAnAI2hRFDXjs0XOn', phone: '+251911223344' };
    expect(matchesOrderSearch(order, '3uYpAnAI2hRFDXjs0XOn')).toBe(true);
    expect(matchesOrderSearch(order, '#3uypan')).toBe(true);
    expect(matchesOrderSearch(order, '0911223344')).toBe(true);
    expect(matchesOrderSearch(order, '09 11-22 33 44')).toBe(true);
    expect(matchesOrderSearch(order, '+251911223344')).toBe(true);
    expect(matchesOrderSearch(order, '911223344')).toBe(true);
    expect(matchesOrderSearch(order, '223344')).toBe(true);
    expect(matchesOrderSearch(order, '0999999999')).toBe(false);
  });

  it('has exact HUMSJ welcome greeting on line 1 and branding files on disk', () => {
    const caption = buildWelcomeCaption();
    expect(caption.split('\n')[0]).toBe(WELCOME_GREETING);
    expect(WELCOME_GREETING).toBe('Asalamu aleykum warahmatulahi wa barakatuhu');
    expect(caption).toContain('Haramaya University Muslim Students Jema');
    expect(resolveBrandingAsset('humsj-logo.png')).not.toBeNull();
    expect(resolveBrandingAsset('humsj-bot-avatar.jpg')).not.toBeNull();
  });
});

describe('backend health monitoring', () => {
  it('computes unknown, healthy, delayed/stale, and unreachable states accurately', () => {
    const now = 1_700_005_000_000;
    const base = {
      lastSuccessfulCheck: null,
      lastFailedCheck: null,
      lastCheckAt: null,
      lastResponseTimeMs: null,
      consecutiveFailures: 0,
      lastErrorCategory: null,
      recentHistory: [],
    };

    expect(computeHealthSnapshot(base, now).status).toBe('unknown');

    expect(
      computeHealthSnapshot(
        {
          ...base,
          lastSuccessfulCheck: new Date(now - 5 * 60_000).toISOString(),
          lastResponseTimeMs: 42,
        },
        now,
      ),
    ).toMatchObject({ status: 'healthy', stale: false, responseTimeMs: 42 });

    expect(
      computeHealthSnapshot(
        {
          ...base,
          lastSuccessfulCheck: new Date(now - 18 * 60_000).toISOString(),
        },
        now,
      ),
    ).toMatchObject({ status: 'delayed', stale: true });

    expect(
      computeHealthSnapshot(
        {
          ...base,
          lastSuccessfulCheck: new Date(now - UNREACHABLE_THRESHOLD_MS - 60_000).toISOString(),
        },
        now,
      ),
    ).toMatchObject({ status: 'unreachable', stale: true });

    expect(
      computeHealthSnapshot(
        {
          ...base,
          lastSuccessfulCheck: new Date(now - 2 * 60_000).toISOString(),
          lastFailedCheck: new Date(now - 10_000).toISOString(),
          consecutiveFailures: 3,
          lastErrorCategory: 'firestore_unavailable',
        },
        now,
      ),
    ).toMatchObject({ status: 'unreachable', stale: false });
  });

  it('categorizes errors safely without leaking raw credentials', () => {
    expect(categorizeHealthError('not configured')).toBe('firestore_not_configured');
    expect(categorizeHealthError('PERMISSION_DENIED for key xyz')).toBe('firestore_permission_denied');
    expect(categorizeHealthError('DEADLINE_EXCEEDED timeout')).toBe('firestore_timeout');
    expect(categorizeHealthError('something random')).toBe('firestore_unavailable');
  });

  it('verifies bearer HEALTH_CHECK_TOKEN and rate-limits heartbeat requests', () => {
    const prev = env.HEALTH_CHECK_TOKEN;
    try {
      env.HEALTH_CHECK_TOKEN = undefined;
      expect(verifyHealthCheckToken('Bearer anything')).toBe('unconfigured');

      env.HEALTH_CHECK_TOKEN = 'super-secret-health-token-123456';
      expect(verifyHealthCheckToken(undefined)).toBe('unauthorized');
      expect(verifyHealthCheckToken('Bearer wrong-token')).toBe('unauthorized');
      expect(verifyHealthCheckToken('Bearer super-secret-health-token-123456')).toBe('ok');
    } finally {
      env.HEALTH_CHECK_TOKEN = prev;
    }

    const baseTime = 1_700_010_000_000;
    for (let i = 0; i < 12; i++) {
      expect(isHeartbeatRateLimited('10.0.0.1', baseTime + i * 100)).toBe(false);
    }
    expect(isHeartbeatRateLimited('10.0.0.1', baseTime + 2000)).toBe(true);
    expect(isHeartbeatRateLimited('10.0.0.1', baseTime + 65_000)).toBe(false);
  });

  it('records degraded status and sanitized error category when Firestore check fails', async () => {
    const spy = vi
      .spyOn(firebaseConfig, 'checkFirestore')
      .mockResolvedValueOnce({ ok: false, error: 'PERMISSION_DENIED: secret-details' });
    const dbSpy = vi.spyOn(firebaseConfig, 'getDb').mockImplementation(() => {
      throw new Error('offline');
    });
    try {
      const res = await recordHeartbeat();
      expect(res.ok).toBe(false);
      expect(res.result).toBe('degraded');
      expect(res.errorCategory).toBe('firestore_permission_denied');

      const snap = await getDashboardHealthSnapshot();
      expect(snap.consecutiveFailures).toBeGreaterThanOrEqual(1);
      expect(snap.lastErrorCategory).toBe('firestore_permission_denied');
      expect(snap.lastFailedCheck).not.toBeNull();
    } finally {
      spy.mockRestore();
      dbSpy.mockRestore();
    }
  });
});

interface MockDocData {
  [key: string]: unknown;
}

function createMemoryFirestore() {
  const store = new Map<string, Map<string, MockDocData>>();
  let autoSeq = 0;
  let batchCommitFailure: Error | null = null;

  const colMap = (name: string) => {
    let map = store.get(name);
    if (!map) {
      map = new Map();
      store.set(name, map);
    }
    return map;
  };

  const makeSnap = (ref: ReturnType<typeof makeDocRef>, data: MockDocData | undefined) => ({
    id: ref.id,
    ref,
    exists: data !== undefined,
    data: () => (data ? structuredClone(data) : undefined),
    get: (field: string) => (data ? structuredClone(data[field]) : undefined),
  });

  const makeDocRef = (col: string, id: string) => {
    const ref = {
      id,
      path: `${col}/${id}`,
      get: async () => makeSnap(ref, colMap(col).get(id)),
      set: async (data: MockDocData, opts?: { merge?: boolean }) => {
        const existing = opts?.merge ? colMap(col).get(id) ?? {} : {};
        colMap(col).set(id, { ...existing, ...structuredClone(data) });
      },
      update: async (data: MockDocData) => {
        const existing = colMap(col).get(id);
        if (!existing) throw new Error(`Missing doc ${col}/${id}`);
        colMap(col).set(id, { ...existing, ...structuredClone(data) });
      },
      delete: async () => {
        colMap(col).delete(id);
      },
    };
    return ref;
  };

  interface FilterRule {
    field: string;
    op: string;
    value: unknown;
  }

  const makeQuery = (
    col: string,
    filters: FilterRule[] = [],
    sortSpec: { field: string; dir: 'asc' | 'desc' } | null = null,
    limitCount: number | null = null,
  ) => {
    const run = () => {
      let entries = Array.from(colMap(col).entries()).filter(([, data]) =>
        filters.every((f) => {
          if (f.op === '==') return data[f.field] === f.value;
          return true;
        }),
      );
      if (sortSpec) {
        entries.sort(([, a], [, b]) => {
          const av = a[sortSpec.field];
          const bv = b[sortSpec.field];
          const cmp =
            typeof av === 'number' && typeof bv === 'number'
              ? av - bv
              : String(av ?? '').localeCompare(String(bv ?? ''));
          return sortSpec.dir === 'desc' ? -cmp : cmp;
        });
      }
      if (limitCount !== null) {
        entries = entries.slice(0, limitCount);
      }
      const docs = entries.map(([id, data]) => makeSnap(makeDocRef(col, id), data));
      return { docs, empty: docs.length === 0, size: docs.length };
    };
    return {
      where: (field: string, op: string, value: unknown) =>
        makeQuery(col, [...filters, { field, op, value }], sortSpec, limitCount),
      orderBy: (field: string, dir: 'asc' | 'desc' = 'asc') =>
        makeQuery(col, filters, { field, dir }, limitCount),
      limit: (n: number) => makeQuery(col, filters, sortSpec, n),
      select: () => makeQuery(col, filters, sortSpec, limitCount),
      count: () => ({
        get: async () => ({ data: () => ({ count: run().size }) }),
      }),
      get: async () => run(),
    };
  };

  const firestore = {
    collection: (name: string) => ({
      ...makeQuery(name),
      doc: (id?: string) => {
        const resolvedId = id ?? `doc_${++autoSeq}_${Math.random().toString(36).slice(2, 10)}`;
        return makeDocRef(name, resolvedId);
      },
      add: async (data: MockDocData) => {
        const resolvedId = `doc_${++autoSeq}_${Math.random().toString(36).slice(2, 10)}`;
        const ref = makeDocRef(name, resolvedId);
        await ref.set(data);
        return ref;
      },
    }),
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        set: (ref: ReturnType<typeof makeDocRef>, data: MockDocData, opts?: { merge?: boolean }) => {
          ops.push(() => ref.set(data, opts));
        },
        update: (ref: ReturnType<typeof makeDocRef>, data: MockDocData) => {
          ops.push(() => ref.update(data));
        },
        delete: (ref: ReturnType<typeof makeDocRef>) => {
          ops.push(() => ref.delete());
        },
        commit: async () => {
          if (batchCommitFailure) {
            const err = batchCommitFailure;
            batchCommitFailure = null;
            throw err;
          }
          for (const op of ops) await op();
        },
      };
    },
    runTransaction: async <T>(
      fn: (tx: {
        get: (ref: ReturnType<typeof makeDocRef>) => Promise<ReturnType<typeof makeSnap>>;
        set: (ref: ReturnType<typeof makeDocRef>, data: MockDocData, opts?: { merge?: boolean }) => void;
        update: (ref: ReturnType<typeof makeDocRef>, data: MockDocData) => void;
        delete: (ref: ReturnType<typeof makeDocRef>) => void;
      }) => Promise<T>,
    ) => {
      const ops: Array<() => Promise<void>> = [];
      const tx = {
        get: (ref: ReturnType<typeof makeDocRef>) => ref.get(),
        set: (ref: ReturnType<typeof makeDocRef>, data: MockDocData, opts?: { merge?: boolean }) => {
          ops.push(() => ref.set(data, opts));
        },
        update: (ref: ReturnType<typeof makeDocRef>, data: MockDocData) => {
          ops.push(() => ref.update(data));
        },
        delete: (ref: ReturnType<typeof makeDocRef>) => {
          ops.push(() => ref.delete());
        },
      };
      const result = await fn(tx);
      for (const op of ops) await op();
      return result;
    },
  };

  return {
    firestore,
    store,
    setNextBatchError(err: Error | null) {
      batchCommitFailure = err;
    },
  };
}

async function invokeApp(
  app: ReturnType<typeof createApp>,
  options: { method: string; path: string; token?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown>; raw: Buffer }> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = options.method;
    req.url = options.path;
    req.headers = {};
    if (options.token) {
      req.headers.authorization = `Bearer ${options.token}`;
    }

    let payloadBuf: Buffer | null = null;
    if (options.body !== undefined) {
      payloadBuf = Buffer.from(JSON.stringify(options.body), 'utf8');
      req.headers['content-type'] = 'application/json';
      req.headers['content-length'] = String(payloadBuf.length);
    }

    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const ret = (origEnd as (...args: unknown[]) => ServerResponse)(chunk, ...rest);
      const raw = Buffer.concat(chunks);
      let parsed: Record<string, unknown> = {};
      try {
        parsed = raw.length > 0 ? (JSON.parse(raw.toString('utf8')) as Record<string, unknown>) : {};
      } catch {
        parsed = {};
      }
      resolve({ status: res.statusCode, body: parsed, raw });
      return ret;
    }) as typeof res.end;

    res.on('error', reject);
    app(req, res);

    queueMicrotask(() => {
      if (payloadBuf) req.push(payloadBuf);
      req.push(null);
    });
  });
}

describe('global default pricing and individual T-shirt prices', () => {
  it('validates positive finite ETB prices and rejects invalid inputs', () => {
    expect(validatePositivePrice(500)).toEqual({ ok: true, value: 500 });
    expect(validatePositivePrice('550.5')).toEqual({ ok: true, value: 550.5 });
    expect(validatePositivePrice(0).ok).toBe(false);
    expect(validatePositivePrice(-50).ok).toBe(false);
    expect(validatePositivePrice(Number.NaN).ok).toBe(false);
    expect(validatePositivePrice(Number.POSITIVE_INFINITY).ok).toBe(false);
    expect(validatePositivePrice(200_000).ok).toBe(false);
    expect(validatePositivePrice('abc').ok).toBe(false);
    expect(validatePositivePrice(null).ok).toBe(false);
  });

  it('computes default inheritance, custom price isolation, and restore to default', () => {
    const defaultShirt = { id: 's1', name: 'Classic Teal', pricingMode: 'default' as const, price: null };
    const customShirt = { id: 's2', name: 'Edition Gold', pricingMode: 'custom' as const, price: 650 };
    const legacyNullShirt = { id: 's3', name: 'Legacy', price: null };

    expect(resolvePricingMode(defaultShirt)).toBe('default');
    expect(resolvePricingMode(customShirt)).toBe('custom');
    expect(resolvePricingMode(legacyNullShirt)).toBe('default');

    expect(getEffectiveShirtPrice(defaultShirt, 500)).toBe(500);
    expect(getEffectiveShirtPrice(customShirt, 500)).toBe(650);
    expect(withComputedPricing(defaultShirt, { price: 550 }).effectivePrice).toBe(550);
    expect(withComputedPricing(customShirt, { price: 550 }).effectivePrice).toBe(650);

    const restored = withComputedPricing(
      { ...customShirt, pricingMode: 'default' as const, price: null },
      { price: 550 },
    );
    expect(restored.pricingMode).toBe('default');
    expect(restored.effectivePrice).toBe(550);
  });

  it('formats payment instructions with selected T-shirt, saved price, and DB account details', () => {
    const msg = formatPaymentInstructionMessage({
      tshirtName: 'HUMSJ Classic',
      price: 550,
      method: 'CBE',
      accountNumber: '1000123456789',
      holderName: 'HUMSJ',
    });
    expect(msg).toContain('Your selected T-shirt: HUMSJ Classic');
    expect(msg).toContain('Price: <b>550 ETB</b>');
    expect(msg).toContain('Account name: HUMSJ');
    expect(msg).toContain('Account number: <code>1000123456789</code>');

    const missingPriceMsg = formatPaymentInstructionMessage({
      tshirtName: 'HUMSJ Legacy',
      price: null,
      method: 'Telebirr',
      accountNumber: '0911000000',
      holderName: 'HUMSJ',
    });
    expect(missingPriceMsg).toContain('Price: Not set');
  });

  it('includes saved price in PDF export and labels missing historical prices explicitly', async () => {
    const pdf = await buildOrdersPdf({
      title: 'HUMSJ Classic — Production Order List',
      includePhone: true,
      sections: [
        {
          title: 'HUMSJ Classic',
          displayOrder: 1,
          rows: [
            { serial: 1, nameOnShirt: 'OMAR', size: 'L', numberOnShirt: 7, price: 500, phone: '+251911000001' },
            { serial: 2, nameOnShirt: 'BILAL', size: 'M', numberOnShirt: 11, price: null, phone: '+251911000002' },
          ],
        },
      ],
    });
    expect(pdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });
});

describe('pricing, order price snapshots, and deletion endpoints (mocked Firestore)', () => {
  it('supports pricing management, immutable order snapshots across Order Another, single deletion, and superadmin-only Clear All Orders', async () => {
    const mem = createMemoryFirestore();
    const prevJwt = env.JWT_SECRET;
    const prevBot = env.BOT_TOKEN;
    env.JWT_SECRET = 'vitest-jwt-secret-key-987654321';
    env.BOT_TOKEN = 'vitest-bot-token';

    const dbSpy = vi.spyOn(firebaseConfig, 'getDb').mockReturnValue(
      mem.firestore as unknown as ReturnType<typeof firebaseConfig.getDb>,
    );
    const sentMessages: Array<{ method: string; body: Record<string, unknown> }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const target = String(url);
      if (target.includes('api.telegram.org')) {
        const method = target.split('/').pop() ?? '';
        const parsed = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        sentMessages.push({ method, body: parsed });
        return new Response(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch in test: ${target}`);
    });

    try {
      await mem.firestore.collection('admins').doc('super_admin').set({
        username: 'super_admin',
        role: 'superadmin',
        permissions: [...ADMIN_PAGES],
        active: true,
        passwordHash: 'unused',
        tokenVersion: 0,
      });
      await mem.firestore.collection('admins').doc('orders_only').set({
        username: 'orders_only',
        role: 'admin',
        permissions: ['orders'],
        active: true,
        passwordHash: 'unused',
        tokenVersion: 0,
      });
      await mem.firestore.collection('admins').doc('pricing_only').set({
        username: 'pricing_only',
        role: 'admin',
        permissions: ['pricing'],
        active: true,
        passwordHash: 'unused',
        tokenVersion: 0,
      });

      await mem.firestore.collection('settings').doc('main').set({
        deadline: null,
        registrationOpen: true,
        oneOrderPerUser: false,
        allowPaymentAfterDeadline: true,
        limits: { nameMaxLength: 14, numberMin: 0, numberMax: 99 },
        price: 500,
        showSuperAdminAsSupport: false,
      });
      await mem.firestore.collection('paymentAccounts').doc('acc_cbe').set({
        method: 'CBE',
        accountNumber: '1000555666777',
        holderName: 'HUMSJ',
        active: true,
        order: 0,
      });
      await mem.firestore.collection('systemMeta').doc('healthMonitor').set({
        consecutiveFailures: 0,
        lastCheckAt: '2026-12-09T00:00:00.000Z',
      });

      const app = createApp();
      const superToken = createToken({ username: 'super_admin', role: 'superadmin', tv: 0 });
      const ordersToken = createToken({ username: 'orders_only', role: 'admin', tv: 0 });
      const pricingToken = createToken({ username: 'pricing_only', role: 'admin', tv: 0 });

      // 1. Permission enforcement for pricing
      const unauthPricing = await invokeApp(app, {
        method: 'PATCH',
        path: '/api/admin/pricing/default',
        token: ordersToken,
        body: { defaultPrice: 520 },
      });
      expect(unauthPricing.status).toBe(403);

      // 2. Reject invalid prices
      const badPrice = await invokeApp(app, {
        method: 'PATCH',
        path: '/api/admin/pricing/default',
        token: pricingToken,
        body: { defaultPrice: -10 },
      });
      expect(badPrice.status).toBe(400);

      // 3. Create default-priced and custom-priced T-shirts
      const createDefaultShirt = await invokeApp(app, {
        method: 'POST',
        path: '/api/admin/tshirt-types',
        token: superToken,
        body: {
          name: 'T-shirt A',
          imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/tshirt-designs/a.jpg',
          pricingMode: 'default',
          active: true,
          order: 1,
        },
      });
      expect(createDefaultShirt.status).toBe(201);
      expect(createDefaultShirt.body).toMatchObject({ pricingMode: 'default', effectivePrice: 500 });
      const shirtAId = String(createDefaultShirt.body.id);

      const createCustomShirt = await invokeApp(app, {
        method: 'POST',
        path: '/api/admin/tshirt-types',
        token: superToken,
        body: {
          name: 'T-shirt B',
          imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/tshirt-designs/b.jpg',
          pricingMode: 'custom',
          price: 650,
          active: true,
          order: 2,
        },
      });
      expect(createCustomShirt.status).toBe(201);
      expect(createCustomShirt.body).toMatchObject({ pricingMode: 'custom', price: 650, effectivePrice: 650 });
      const shirtBId = String(createCustomShirt.body.id);

      // 4. Telegram customer places Order 1 (T-shirt A at 500) and Order 2 (T-shirt B at 650)
      await processCallback({
        id: 'cb1',
        from: { id: 9001001, username: 'customer1' },
        message: { message_id: 1, chat: { id: 9001001 }, from: { id: 9001001 } },
        data: `shirt:${shirtAId}`,
      });
      await processCallback({
        id: 'cb2',
        from: { id: 9001001, username: 'customer1' },
        message: { message_id: 2, chat: { id: 9001001 }, from: { id: 9001001 } },
        data: 'pay:acc_cbe',
      });
      const payMsg1 = sentMessages.findLast((m) => m.method === 'sendMessage')?.body.text as string;
      expect(payMsg1).toContain('Your selected T-shirt: T-shirt A');
      expect(payMsg1).toContain('Price: <b>500 ETB</b>');
      expect(payMsg1).toContain('Account name: HUMSJ');
      expect(payMsg1).toContain('1000555666777');

      await finishOrder(
        { message_id: 3, chat: { id: 9001001 }, from: { id: 9001001, username: 'customer1' } },
        {
          step: 'paymentScreenshot',
          data: {
            tshirtTypeId: shirtAId,
            tshirtName: 'T-shirt A',
            price: 500,
            fullName: 'Abebe Bikila',
            phone: '+251911111111',
            nameOnShirt: 'ABEBE',
            numberOnShirt: 1,
            campus: 'Main',
            campusOther: null,
            size: 'M',
            paymentAccountId: 'acc_cbe',
            paymentMethod: 'CBE',
            paymentSenderName: 'Abebe Bikila',
          },
          updatedAt: new Date().toISOString(),
        },
        'file_1',
      );

      // Order Another for custom-priced T-shirt B (650 ETB)
      await processMessage({
        message_id: 4,
        chat: { id: 9001001 },
        from: { id: 9001001, username: 'customer1' },
        text: 'Order Another',
      });
      await processCallback({
        id: 'cb3',
        from: { id: 9001001, username: 'customer1' },
        message: { message_id: 5, chat: { id: 9001001 }, from: { id: 9001001 } },
        data: `shirt:${shirtBId}`,
      });
      await processCallback({
        id: 'cb4',
        from: { id: 9001001, username: 'customer1' },
        message: { message_id: 6, chat: { id: 9001001 }, from: { id: 9001001 } },
        data: 'pay:acc_cbe',
      });
      const payMsg2 = sentMessages.findLast((m) => m.method === 'sendMessage')?.body.text as string;
      expect(payMsg2).toContain('Price: <b>650 ETB</b>');

      await finishOrder(
        { message_id: 7, chat: { id: 9001001 }, from: { id: 9001001, username: 'customer1' } },
        {
          step: 'paymentScreenshot',
          data: {
            tshirtTypeId: shirtBId,
            tshirtName: 'T-shirt B',
            price: 650,
            fullName: 'Abebe Bikila',
            phone: '+251911111111',
            nameOnShirt: 'BIKILA',
            numberOnShirt: 2,
            campus: 'Main',
            campusOther: null,
            size: 'L',
            paymentAccountId: 'acc_cbe',
            paymentMethod: 'CBE',
            paymentSenderName: 'Abebe Bikila',
          },
          updatedAt: new Date().toISOString(),
        },
        'file_2',
      );

      // 5. Update global default price to 550 ETB
      const updateDefault = await invokeApp(app, {
        method: 'PATCH',
        path: '/api/admin/pricing/default',
        token: pricingToken,
        body: { defaultPrice: 550 },
      });
      expect(updateDefault.status).toBe(200);
      expect(updateDefault.body.defaultPrice).toBe(550);

      const pricingRes = await invokeApp(app, {
        method: 'GET',
        path: '/api/admin/pricing',
        token: pricingToken,
      });
      expect(pricingRes.status).toBe(200);
      const shirtsList = pricingRes.body.tshirtTypes as Array<Record<string, unknown>>;
      expect(shirtsList.find((s) => s.id === shirtAId)?.effectivePrice).toBe(550);
      expect(shirtsList.find((s) => s.id === shirtBId)?.effectivePrice).toBe(650);

      // Restore T-shirt B to default price (becomes 550 ETB)
      const restoreRes = await invokeApp(app, {
        method: 'PATCH',
        path: `/api/admin/pricing/tshirt-types/${shirtBId}`,
        token: pricingToken,
        body: { pricingMode: 'default', price: null },
      });
      expect(restoreRes.status).toBe(200);
      expect((restoreRes.body.tshirtType as Record<string, unknown>).effectivePrice).toBe(550);

      // Existing orders MUST retain original snapshots (500 and 650)
      const ordersBefore = Array.from(mem.store.get('orders')?.entries() ?? []);
      expect(ordersBefore).toHaveLength(2);
      const order1Entry = ordersBefore.find(([, v]) => v.tshirtTypeId === shirtAId)!;
      const order2Entry = ordersBefore.find(([, v]) => v.tshirtTypeId === shirtBId)!;
      expect(order1Entry[1].price).toBe(500);
      expect(order2Entry[1].price).toBe(650);

      // New order after update captures 550 ETB
      await finishOrder(
        { message_id: 8, chat: { id: 9001001 }, from: { id: 9001001, username: 'customer1' } },
        {
          step: 'paymentScreenshot',
          data: {
            tshirtTypeId: shirtAId,
            tshirtName: 'T-shirt A',
            price: 550,
            fullName: 'Abebe Bikila',
            phone: '+251911111111',
            nameOnShirt: 'NEWPRICE',
            numberOnShirt: 3,
            campus: 'Main',
            campusOther: null,
            size: 'XL',
            paymentAccountId: 'acc_cbe',
            paymentMethod: 'CBE',
            paymentSenderName: 'Abebe Bikila',
          },
          updatedAt: new Date().toISOString(),
        },
        'file_3',
      );
      expect(mem.store.get('orders')?.size).toBe(3);

      // Prevent unauthorized editing of order price snapshot
      const tamperPrice = await invokeApp(app, {
        method: 'PATCH',
        path: `/api/admin/orders/${order1Entry[0]}/details`,
        token: ordersToken,
        body: { nameOnShirt: 'ABEBE', numberOnShirt: 1, size: 'M', price: 1 },
      });
      expect(tamperPrice.status).toBe(400);

      // 6. Individual deletion boundaries & zero Telegram messages sent
      const sentBeforeDelete = sentMessages.length;

      const forbiddenDelete = await invokeApp(app, {
        method: 'DELETE',
        path: `/api/admin/orders/${order1Entry[0]}`,
        token: pricingToken,
      });
      expect(forbiddenDelete.status).toBe(403);

      const deleteOne = await invokeApp(app, {
        method: 'DELETE',
        path: `/api/admin/orders/${order1Entry[0]}`,
        token: ordersToken,
      });
      expect(deleteOne.status).toBe(200);
      expect(mem.store.get('orders')?.has(order1Entry[0])).toBe(false);
      expect(mem.store.get('orders')?.size).toBe(2);
      expect(mem.store.get('users')?.has('9001001')).toBe(true);
      expect(mem.store.get('tshirtTypes')?.size).toBe(2);
      expect(mem.store.get('paymentAccounts')?.size).toBe(1);
      expect(mem.store.get('settings')?.has('main')).toBe(true);
      expect(mem.store.get('systemMeta')?.has('healthMonitor')).toBe(true);
      expect(sentMessages.length).toBe(sentBeforeDelete);

      // 7. Superadmin-only Clear All Orders authorization & phrase validation
      const adminPreview = await invokeApp(app, {
        method: 'GET',
        path: '/api/admin/orders/clear-all/preview',
        token: ordersToken,
      });
      expect(adminPreview.status).toBe(403);

      const adminClear = await invokeApp(app, {
        method: 'POST',
        path: '/api/admin/orders/clear-all',
        token: ordersToken,
        body: { confirmation: CLEAR_ALL_ORDERS_PHRASE },
      });
      expect(adminClear.status).toBe(403);

      const wrongPhrase = await invokeApp(app, {
        method: 'POST',
        path: '/api/admin/orders/clear-all',
        token: superToken,
        body: { confirmation: 'WRONG PHRASE' },
      });
      expect(wrongPhrase.status).toBe(400);
      expect(mem.store.get('orders')?.size).toBe(2);

      // Partial failure reporting on batch commit failure
      mem.setNextBatchError(new Error('Simulated Firestore batch outage'));
      const partialFail = await invokeApp(app, {
        method: 'POST',
        path: '/api/admin/orders/clear-all',
        token: superToken,
        body: { confirmation: CLEAR_ALL_ORDERS_PHRASE },
      });
      expect(partialFail.status).toBe(500);
      expect((partialFail.body.report as { deletedOrders: number; errors: string[] }).errors).toHaveLength(1);
      expect(mem.store.get('orders')?.size).toBe(2);

      // Successful Superadmin Clear All Orders preserves every unrelated collection
      const clearSuccess = await invokeApp(app, {
        method: 'POST',
        path: '/api/admin/orders/clear-all',
        token: superToken,
        body: { confirmation: CLEAR_ALL_ORDERS_PHRASE },
      });
      expect(clearSuccess.status).toBe(200);
      expect(clearSuccess.body).toMatchObject({
        ok: true,
        report: { deletedOrders: 2, errors: [] },
      });
      expect(mem.store.get('orders')?.size).toBe(0);
      expect(mem.store.get('users')?.has('9001001')).toBe(true);
      expect(mem.store.get('admins')?.size).toBe(3);
      expect(mem.store.get('tshirtTypes')?.size).toBe(2);
      expect(mem.store.get('paymentAccounts')?.size).toBe(1);
      expect(mem.store.get('settings')?.has('main')).toBe(true);
      expect(mem.store.get('systemMeta')?.has('healthMonitor')).toBe(true);
      expect(sentMessages.length).toBe(sentBeforeDelete);
    } finally {
      env.JWT_SECRET = prevJwt;
      env.BOT_TOKEN = prevBot;
      dbSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });
});
