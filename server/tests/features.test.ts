import { describe, expect, it } from 'vitest';
import { buildOrdersPdf } from '../src/services/ordersPdf.js';
import {
  formatDeliveredMessage,
  formatPaymentConfirmedMessage,
} from '../src/services/telegramNotify.js';
import { formatTrackingMessage, isLookupRateLimited } from '../src/bot/telegram.js';
import {
  CLOUDINARY_DESIGN_PREFIX,
  RESET_CONFIRMATION_PHRASE,
} from '../src/services/systemReset.js';
import { isActiveSendingLease, NOTIFICATION_LEASE_MS } from '../src/api/resources.js';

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
});

describe('telegram notifications & tracking', () => {
  it('formats payment confirmation with all required escaped fields', () => {
    const msg = formatPaymentConfirmedMessage({
      fullName: 'Abebe <Admin>',
      orderId: 'ORD1234567890',
      tshirtName: 'Classic Green',
      nameOnShirt: 'ABEBE',
      numberOnShirt: 7,
      size: 'XL',
      campusLabel: 'Main Campus',
    });
    expect(msg).toContain('Your payment has been successfully confirmed!');
    expect(msg).toContain('Abebe &lt;Admin&gt;');
    expect(msg).toContain('#ORD1234567890');
    expect(msg).toContain('Classic Green');
    expect(msg).toContain('ABEBE');
    expect(msg).toContain('7');
    expect(msg).toContain('XL');
    expect(msg).toContain('Main Campus');
    expect(msg).toContain('Payment Approved');
  });

  it('formats single and bulk delivery notifications cleanly', () => {
    const single = formatDeliveredMessage(['ORD1']);
    expect(single).toContain('#ORD1');
    expect(single).toContain('Your T-shirt has been delivered!');

    const bulk = formatDeliveredMessage(['ORD1', 'ORD2']);
    expect(bulk).toContain('#ORD1');
    expect(bulk).toContain('#ORD2');
    expect(bulk).toContain('Your T-shirts have been delivered!');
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
