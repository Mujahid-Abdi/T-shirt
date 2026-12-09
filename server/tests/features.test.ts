import { describe, expect, it, vi } from 'vitest';
import * as firebaseConfig from '../src/config/firebase.js';
import { buildOrdersPdf } from '../src/services/ordersPdf.js';
import {
  formatAdminIdentity,
  formatDeliveredMessage,
  formatPaymentConfirmedMessage,
} from '../src/services/telegramNotify.js';
import {
  buildWelcomeCaption,
  formatTrackingMessage,
  isLookupRateLimited,
  WELCOME_GREETING,
} from '../src/bot/telegram.js';
import {
  CLOUDINARY_DESIGN_PREFIX,
  RESET_CONFIRMATION_PHRASE,
} from '../src/services/systemReset.js';
import {
  isActiveSendingLease,
  matchesOrderSearch,
  NOTIFICATION_LEASE_MS,
} from '../src/api/resources.js';
import { effectivePermissions, generateSecurePassword } from '../src/services/auth.js';
import { ADMIN_PAGES } from '../src/shared/constants.js';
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
