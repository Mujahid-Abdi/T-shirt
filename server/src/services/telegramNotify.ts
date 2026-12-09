import { env } from '../config/env.js';
import { escapeHtml } from '../shared/validators.js';

export type NotificationResult = { ok: true } | { ok: false; error: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function formatAdminIdentity(admin: {
  username?: string | null;
  displayName?: string | null;
}): string {
  const cleanUser = admin.username?.trim().replace(/^@/, '');
  if (cleanUser) return `@${cleanUser}`;
  return admin.displayName?.trim() || 'HUMSJ Admin';
}

/**
 * Send a private Telegram HTML message to a user by numeric Telegram ID.
 * Retries once on HTTP 429 rate limits (bounded wait) and never throws.
 */
export async function sendPrivateTelegramMessage(
  telegramId: number,
  text: string,
): Promise<NotificationResult> {
  if (!env.BOT_TOKEN) {
    return { ok: false, error: 'Telegram bot token is not configured.' };
  }
  if (!Number.isInteger(telegramId) || telegramId <= 0) {
    return { ok: false, error: 'Invalid customer Telegram ID.' };
  }

  const url = `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`;
  const payload = JSON.stringify({
    chat_id: telegramId,
    text,
    parse_mode: 'HTML',
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        parameters?: { retry_after?: number };
      };

      if (response.ok && body.ok) {
        return { ok: true };
      }

      if (response.status === 429 && attempt === 0) {
        const retryAfter = Number(body.parameters?.retry_after) || 1;
        await sleep(Math.min(Math.max(retryAfter, 1), 10) * 1000);
        continue;
      }

      return {
        ok: false,
        error: body.description || `Telegram API error (${response.status})`,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Telegram network request failed',
      };
    }
  }

  return { ok: false, error: 'Telegram rate limit exceeded.' };
}

export function formatPaymentConfirmedMessage(details: {
  fullName: string;
  orderId: string;
  tshirtName: string;
  nameOnShirt: string;
  numberOnShirt: number;
  size: string;
  campusLabel: string;
  confirmedBy?: string;
}): string {
  return [
    '<b>Your payment has been confirmed.</b>',
    '',
    `Customer: ${escapeHtml(details.fullName)}`,
    `Order ID: <code>#${escapeHtml(details.orderId)}</code>`,
    `T-shirt: ${escapeHtml(details.tshirtName)}`,
    `Name on T-shirt: ${escapeHtml(details.nameOnShirt)}`,
    `Number: ${details.numberOnShirt}`,
    `Size: ${escapeHtml(details.size)}`,
    `Campus: ${escapeHtml(details.campusLabel)}`,
    'Status: <b>Payment Approved</b>',
    ...(details.confirmedBy ? [`Confirmed by: ${escapeHtml(details.confirmedBy)}`] : []),
    '',
    'Your order is now approved. Please wait for further delivery updates.',
  ].join('\n');
}

export function formatDeliveredMessage(orderIds: string[], updatedBy?: string): string {
  const actorLine = updatedBy ? [`Updated by: ${escapeHtml(updatedBy)}`] : [];
  if (orderIds.length <= 1) {
    const id = orderIds[0] ?? '';
    return [
      '<b>Your T-shirt order has been marked as delivered.</b>',
      '',
      `Order ID: <code>#${escapeHtml(id)}</code>`,
      ...actorLine,
      '',
      'Thank you for ordering from HUMSJ. We hope you enjoy your T-shirt!',
    ].join('\n');
  }

  const lines = orderIds.map((id) => `• <code>#${escapeHtml(id)}</code>`);
  return [
    '<b>Your T-shirt orders have been marked as delivered.</b>',
    '',
    'Order IDs:',
    ...lines,
    ...actorLine,
    '',
    'Thank you for ordering from HUMSJ. We hope you enjoy your T-shirts!',
  ].join('\n');
}
