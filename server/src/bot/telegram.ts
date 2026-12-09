import { readFileSync } from 'node:fs';
import { env } from '../config/env.js';
import { resolveBrandingAsset } from '../config/branding.js';
import { getDb } from '../config/firebase.js';
import {
  COLLECTIONS,
  SETTINGS_DOC_ID,
  type Size,
  type Campus,
  type OrderStatus,
  type DeliveryStatus,
} from '../shared/constants.js';
import { DEFAULT_SETTINGS, isRegistrationOpen, canUploadPayment } from '../shared/settings.js';
import {
  normalizeEthiopianPhone,
  validateFullName,
  validateShirtName,
  validateShirtNumber,
  validateCampusOther,
  validatePaymentSenderName,
  escapeHtml,
} from '../shared/validators.js';
import type { Settings, TshirtType } from '../shared/types.js';
import { getEffectiveShirtPrice } from '../shared/pricing.js';

const API = `https://api.telegram.org/bot${env.BOT_TOKEN}`;
type TgUser = { id: number; username?: string; first_name?: string; last_name?: string };
type TgMessage = {
  message_id: number;
  from?: TgUser;
  chat: { id: number };
  text?: string;
  photo?: { file_id: string }[];
};
type Update = {
  update_id: number;
  message?: TgMessage;
  callback_query?: { id: string; from: TgUser; data?: string; message?: TgMessage };
};
type Session = { step: string; data: Record<string, any>; updatedAt: string };
let offset = 0;
let running = false;
const POST_ORDER_KEYBOARD = {
  keyboard: [[{ text: 'Order Another' }, { text: 'Check Status' }]],
  resize_keyboard: true,
};
const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{10,40}$/;
const LOOKUP_WINDOW_MS = 60_000;
const LOOKUP_MAX_PER_WINDOW = 10;
const lookupHistory = new Map<number, number[]>();

export function isLookupRateLimited(userId: number, now = Date.now()): boolean {
  const recent = (lookupHistory.get(userId) ?? []).filter((ts) => now - ts < LOOKUP_WINDOW_MS);
  if (recent.length >= LOOKUP_MAX_PER_WINDOW) {
    lookupHistory.set(userId, recent);
    return true;
  }
  recent.push(now);
  lookupHistory.set(userId, recent);
  return false;
}

export function formatPaymentInstructionMessage(details: {
  tshirtName?: string | null;
  price?: number | null;
  method: string;
  accountNumber: string;
  holderName: string;
}): string {
  const priceLine =
    typeof details.price === 'number' && Number.isFinite(details.price)
      ? `Price: <b>${details.price.toLocaleString()} ETB</b>`
      : 'Price: Not set';
  return [
    '<b>Payment details</b>',
    `Your selected T-shirt: ${escapeHtml(details.tshirtName || 'T-shirt')}`,
    priceLine,
    '',
    `Method: ${escapeHtml(details.method)}`,
    `Account name: ${escapeHtml(details.holderName)}`,
    `Account number: <code>${escapeHtml(details.accountNumber)}</code>`,
    '',
    'Please transfer the exact amount, then enter the payer’s full name (you will upload the payment screenshot next).',
  ].join('\n');
}

export function formatTrackingMessage(
  orderId: string,
  status: unknown,
  deliveryStatus: unknown,
): string {
  const paymentLabel =
    status === 'confirmed'
      ? 'Payment Approved'
      : status === 'rejected'
        ? 'Payment Rejected'
        : 'Payment Pending';
  const deliveryLabel = deliveryStatus === 'delivered' ? 'Delivered' : 'Not Delivered';
  return [
    '<b>Order Tracking</b>',
    '',
    `Order ID: <code>#${escapeHtml(orderId)}</code>`,
    `Payment Status: <b>${paymentLabel}</b>`,
    `Delivery Status: <b>${deliveryLabel}</b>`,
  ].join('\n');
}

async function lookupAndSendOrderStatus(chatId: number, userId: number, rawInput: string) {
  if (isLookupRateLimited(userId)) {
    await send(chatId, 'Too many status checks. Please wait a minute and try again.', {
      reply_markup: POST_ORDER_KEYBOARD,
    });
    return;
  }
  const orderId = rawInput.trim().replace(/^#/, '');
  if (!ORDER_ID_PATTERN.test(orderId)) {
    await send(chatId, 'Order not found. Please check the Order ID and try again.', {
      reply_markup: POST_ORDER_KEYBOARD,
    });
    return;
  }
  const snap = await getDb().collection(COLLECTIONS.orders).doc(orderId).get();
  if (!snap.exists) {
    await send(chatId, 'Order not found. Please check the Order ID and try again.', {
      reply_markup: POST_ORDER_KEYBOARD,
    });
    return;
  }
  await sessionRef(userId)
    .delete()
    .catch(() => {});
  await send(
    chatId,
    formatTrackingMessage(snap.id, snap.get('status'), snap.get('deliveryStatus')),
    { reply_markup: POST_ORDER_KEYBOARD },
  );
}
export const WELCOME_GREETING = 'Asalamu aleykum warahmatulahi wa barakatuhu';

export function buildWelcomeCaption(): string {
  return [
    WELCOME_GREETING,
    '',
    'Welcome to Haramaya University Muslim Students Jema’a (HUMSJ).',
    '',
    'Use this bot to register your T-shirt order, submit payment proof, and track your order.',
    '',
    'Choose a T-shirt design below to begin your registration.',
  ].join('\n');
}

async function recordTelegramIdentity(from?: TgUser): Promise<void> {
  if (!from?.username) return;
  const normalized = from.username.trim().replace(/^@/, '').toLowerCase();
  if (!normalized) return;
  await getDb()
    .collection(COLLECTIONS.telegramDirectory)
    .doc(normalized)
    .set(
      {
        telegramId: from.id,
        username: normalized,
        firstName: from.first_name ?? null,
        lastName: from.last_name ?? null,
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
}

async function sendWelcomeLogo(chatId: number): Promise<void> {
  const caption = buildWelcomeCaption();
  const logoPath = resolveBrandingAsset('humsj-logo.png');
  if (logoPath) {
    try {
      const bytes = readFileSync(logoPath);
      const form = new FormData();
      form.append('chat_id', String(chatId));
      form.append('photo', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'humsj-logo.png');
      form.append('caption', caption);
      form.append('reply_markup', JSON.stringify({ remove_keyboard: true }));
      const r = await fetch(`${API}/sendPhoto`, { method: 'POST', body: form });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean };
      if (r.ok && j.ok) return;
    } catch (err) {
      console.error('Telegram welcome sendPhoto failed, falling back to text', err);
    }
  }
  await send(chatId, caption, { reply_markup: { remove_keyboard: true } });
}

async function call(method: string, body: Record<string, unknown> = {}) {
  const r = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j: any = await r.json();
  if (!j.ok) throw new Error(j.description ?? `Telegram ${method} failed`);
  return j.result;
}
async function send(chatId: number, text: string, extra: Record<string, unknown> = {}) {
  return call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...extra });
}
const sessionRef = (id: number) => getDb().collection(COLLECTIONS.botSessions).doc(String(id));
async function getSession(id: number): Promise<Session> {
  const s = await sessionRef(id).get();
  return s.exists
    ? (s.data() as Session)
    : { step: 'shirt', data: {}, updatedAt: new Date().toISOString() };
}
async function saveSession(id: number, s: Session) {
  s.updatedAt = new Date().toISOString();
  await sessionRef(id).set(s);
}
async function settings(): Promise<Settings> {
  const s = await getDb().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get();
  return s.exists ? (s.data() as Settings) : DEFAULT_SETTINGS;
}
async function start(m: TgMessage, showWelcome = true) {
  if (showWelcome) {
    await sendWelcomeLogo(m.chat.id);
  }
  const s = await settings();
  if (!isRegistrationOpen(s)) {
    await send(m.chat.id, 'Registration is currently closed. Please check again later.', {
      reply_markup: POST_ORDER_KEYBOARD,
    });
    return;
  }
  const shirts = await getDb()
    .collection(COLLECTIONS.tshirtTypes)
    .where('active', '==', true)
    .get();
  const items = shirts.docs
    .map((d) => ({ id: d.id, ...d.data() }) as TshirtType)
    .sort((a, b) => a.order - b.order);
  if (!items.length) {
    await send(m.chat.id, 'No T-shirt designs are available yet. Please contact the organizer.');
    return;
  }
  await saveSession(m.from!.id, { step: 'fullName', data: {}, updatedAt: '' });
  await send(m.chat.id, '<b>T-shirt Registration</b>\nChoose your T-shirt design:', {
    reply_markup: { remove_keyboard: true },
  });
  for (const t of items) {
    const effective = getEffectiveShirtPrice(t, s.price);
    const price = effective == null ? '' : `\nPrice: ${effective.toLocaleString()} ETB`;
    try {
      await call('sendPhoto', {
        chat_id: m.chat.id,
        photo: t.imageUrl,
        caption: `<b>${escapeHtml(t.name)}</b>${price}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: `Choose ${t.name}`, callback_data: `shirt:${t.id}` }]],
        },
      });
    } catch (error) {
      console.error('Telegram sendPhoto failed for T-shirt design', {
        shirtId: t.id,
        imageUrl: t.imageUrl,
        error,
      });
      await send(m.chat.id, `${escapeHtml(t.name)}${price}`, {
        reply_markup: {
          inline_keyboard: [[{ text: `Choose ${t.name}`, callback_data: `shirt:${t.id}` }]],
        },
      });
    }
  }
}
export async function processMessage(m: TgMessage) {
  if (!m.from) return;
  void recordTelegramIdentity(m.from).catch(() => {});
  const id = m.from.id;
  const text = m.text?.trim() ?? '';
  if (text === '/start') {
    await start(m, true);
    return;
  }
  if (text === 'Order Another') {
    await start(m, false);
    return;
  }
  if (text === 'Check Status') {
    await saveSession(id, { step: 'checkOrderId', data: {}, updatedAt: '' });
    await send(m.chat.id, 'Please enter the Order ID you want to track:', {
      reply_markup: POST_ORDER_KEYBOARD,
    });
    return;
  }
  if (text === '/cancel') {
    await sessionRef(id).delete();
    await send(m.chat.id, 'Registration cancelled. Send /start to begin again.', {
      reply_markup: { remove_keyboard: true },
    });
    return;
  }
  if (text === '/status' || text.startsWith('/status ')) {
    const arg = text.slice(7).trim();
    if (arg) {
      await lookupAndSendOrderStatus(m.chat.id, id, arg);
      return;
    }
    const snap = await getDb()
      .collection(COLLECTIONS.orders)
      .where('telegramId', '==', id)
      .orderBy('createdAt', 'desc')
      .limit(5)
      .get();
    if (snap.empty) {
      await send(
        m.chat.id,
        'You do not have any orders yet. Tap "Check Status" or send /status ORDER_ID to track an order by ID.',
        { reply_markup: POST_ORDER_KEYBOARD },
      );
      return;
    }
    await send(
      m.chat.id,
      snap.docs
        .map((d) => {
          const o = d.data();
          const delivery = o.deliveryStatus === 'delivered' ? 'Delivered' : 'Not Delivered';
          return `<b>${escapeHtml(o.fullName)}</b> — ${escapeHtml(o.status)} · ${delivery}\nOrder ID: <code>#${escapeHtml(d.id)}</code>${o.rejectionReason ? `\nReason: ${escapeHtml(o.rejectionReason)}` : ''}`;
        })
        .join('\n\n') + '\n\nTap "Check Status" or send /status ORDER_ID to track any order by ID.',
      { reply_markup: POST_ORDER_KEYBOARD },
    );
    return;
  }
  const s = await getSession(id);
  const d = s.data;
  if (s.step === 'checkOrderId') {
    await lookupAndSendOrderStatus(m.chat.id, id, text);
    return;
  }
  if (s.step === 'fullName') {
    const v = validateFullName(text);
    if (!v.ok) {
      await send(m.chat.id, 'Enter your full name using letters only (3–60 characters).');
      return;
    }
    d.fullName = v.value;
    s.step = 'phone';
    await send(m.chat.id, 'Enter your Ethiopian phone number (09…, 07…, or +251…).');
  } else if (s.step === 'phone') {
    const v = normalizeEthiopianPhone(text);
    if (!v.ok) {
      await send(m.chat.id, 'Invalid phone number. Example: 0912345678.');
      return;
    }
    d.phone = v.value;
    s.step = 'shirtName';
    await send(m.chat.id, 'What name should be printed on your T-shirt?');
  } else if (s.step === 'shirtName') {
    const st = await settings();
    const v = validateShirtName(text, st.limits);
    if (!v.ok) {
      await send(m.chat.id, `Enter 1->${st.limits.nameMaxLength} letters or spaces only.`);
      return;
    }
    d.nameOnShirt = v.value;
    s.step = 'number';
    await send(
      m.chat.id,
      `Enter the number to print (${st.limits.numberMin}->${st.limits.numberMax}).`,
    );
  } else if (s.step === 'number') {
    const st = await settings();
    const v = validateShirtNumber(text, st.limits);
    if (!v.ok) {
      await send(
        m.chat.id,
        `Enter a number from ${st.limits.numberMin} to ${st.limits.numberMax}.`,
      );
      return;
    }
    d.numberOnShirt = v.value;
    s.step = 'campus';
    await send(m.chat.id, 'Choose your campus:', {
      reply_markup: {
        keyboard: [
          [{ text: 'Main Campus' }, { text: 'Ganda J' }],
          [{ text: 'Station' }, { text: 'Health Campus' }],
          [{ text: 'Other' }],
        ],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    });
  } else if (s.step === 'campus') {
    const campuses = ['Main Campus', 'Ganda J', 'Station', 'Health Campus', 'Other'];
    if (!campuses.includes(text)) {
      await send(m.chat.id, 'Please choose one of the listed campuses.');
      return;
    }
    if (text === 'Other') {
      s.step = 'campusOther';
      await send(m.chat.id, 'Enter your campus name:', { reply_markup: { remove_keyboard: true } });
    } else {
      d.campus = text;
      d.campusOther = null;
      s.step = 'size';
      await askSize(m.chat.id);
    }
  } else if (s.step === 'campusOther') {
    const v = validateCampusOther(text);
    if (!v.ok) {
      await send(m.chat.id, 'Enter a campus name (2â€“40 characters).');
      return;
    }
    d.campus = 'Other';
    d.campusOther = v.value;
    s.step = 'size';
    await askSize(m.chat.id);
  } else if (s.step === 'size') {
    const sizes = ['M', 'L', 'XL', 'XXL'];
    if (!sizes.includes(text)) {
      await send(m.chat.id, 'Choose M, L, XL, or XXL.');
      return;
    }
    d.size = text;
    const accounts = await getDb()
      .collection(COLLECTIONS.paymentAccounts)
      .where('active', '==', true)
      .get();
    if (accounts.empty) {
      await send(
        m.chat.id,
        'Payment accounts are not configured yet. Please contact the organizer.',
      );
      return;
    }
    s.step = 'paymentAccount';
    await saveSession(id, s);
    await send(m.chat.id, 'Choose a payment method:', {
      reply_markup: {
        remove_keyboard: true,
        inline_keyboard: accounts.docs
          .sort((a, b) => (a.get('order') ?? 0) - (b.get('order') ?? 0))
          .map((a) => [{ text: a.get('method'), callback_data: `pay:${a.id}` }]),
      },
    });
    return;
  } else if (s.step === 'paymentSender') {
    const v = validatePaymentSenderName(text);
    if (!v.ok) {
      await send(m.chat.id, 'Enter the full name of the person who made the payment.');
      return;
    }
    d.paymentSenderName = v.value;
    s.step = 'paymentScreenshot';
    await saveSession(id, s);
    await send(m.chat.id, 'Now send a clear screenshot of your payment receipt.');
    return;
  } else {
    await send(m.chat.id, 'Send /start to register or /status to check your orders.');
    return;
  }
  await saveSession(id, s);
}
async function askSize(chatId: number) {
  await send(chatId, 'Choose your T-shirt size:', {
    reply_markup: {
      keyboard: [[{ text: 'M' }, { text: 'L' }, { text: 'XL' }, { text: 'XXL' }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    },
  });
}
export async function processCallback(c: NonNullable<Update['callback_query']>) {
  if (!c.message || !c.data) return;
  const id = c.from.id;
  const s = await getSession(id);
  if (c.data.startsWith('shirt:')) {
    const shirtId = c.data.slice(6);
    const shirt = await getDb().collection(COLLECTIONS.tshirtTypes).doc(shirtId).get();
    if (!shirt.exists || !shirt.get('active')) {
      await send(
        c.message.chat.id,
        'That design is no longer available. Send /start to try again.',
      );
      return;
    }
    s.data.tshirtTypeId = shirtId;
    s.data.tshirtName = shirt.get('name');
    const cfg = await settings();
    s.data.price = getEffectiveShirtPrice(
      { price: shirt.get('price') ?? null, pricingMode: shirt.get('pricingMode') },
      cfg.price,
    );
    s.step = 'fullName';
    await saveSession(id, s);
    await send(c.message.chat.id, 'Enter your full name (as used for registration).');
  } else if (c.data.startsWith('pay:')) {
    const accountId = c.data.slice(4);
    const a = await getDb().collection(COLLECTIONS.paymentAccounts).doc(accountId).get();
    if (!a.exists || !a.get('active')) {
      await send(c.message.chat.id, 'That payment account is unavailable. Please contact support.');
      return;
    }
    if (s.data.price === undefined && s.data.tshirtTypeId) {
      const [shirtSnap, cfg] = await Promise.all([
        getDb().collection(COLLECTIONS.tshirtTypes).doc(String(s.data.tshirtTypeId)).get(),
        settings(),
      ]);
      s.data.price = shirtSnap.exists
        ? getEffectiveShirtPrice(
            { price: shirtSnap.get('price') ?? null, pricingMode: shirtSnap.get('pricingMode') },
            cfg.price,
          )
        : (cfg.price ?? null);
    }
    s.data.paymentAccountId = accountId;
    s.data.paymentMethod = a.get('method');
    s.step = 'paymentSender';
    await saveSession(id, s);
    await send(
      c.message.chat.id,
      formatPaymentInstructionMessage({
        tshirtName: s.data.tshirtName,
        price: s.data.price ?? null,
        method: String(a.get('method') ?? ''),
        accountNumber: String(a.get('accountNumber') ?? ''),
        holderName: String(a.get('holderName') ?? ''),
      }),
    );
  }
  await call('answerCallbackQuery', { callback_query_id: c.id });
}
export async function finishOrder(m: TgMessage, s: Session, fileId: string) {
  const id = m.from!.id;
  const now = new Date().toISOString();
  const orderRef = getDb().collection(COLLECTIONS.orders).doc();
  let snapshotPrice: number | null =
    typeof s.data.price === 'number' && Number.isFinite(s.data.price) ? s.data.price : null;
  if (s.data.price === undefined && s.data.tshirtTypeId) {
    const [shirtSnap, cfg] = await Promise.all([
      getDb().collection(COLLECTIONS.tshirtTypes).doc(String(s.data.tshirtTypeId)).get(),
      settings(),
    ]);
    snapshotPrice = shirtSnap.exists
      ? getEffectiveShirtPrice(
          { price: shirtSnap.get('price') ?? null, pricingMode: shirtSnap.get('pricingMode') },
          cfg.price,
        )
      : (cfg.price ?? null);
  }
  const order = {
    id: orderRef.id,
    telegramId: id,
    tshirtTypeId: s.data.tshirtTypeId,
    tshirtName: s.data.tshirtName ?? null,
    size: s.data.size as Size,
    fullName: s.data.fullName,
    phone: s.data.phone,
    nameOnShirt: s.data.nameOnShirt,
    numberOnShirt: s.data.numberOnShirt,
    campus: s.data.campus as Campus,
    campusOther: s.data.campusOther ?? null,
    paymentSenderName: s.data.paymentSenderName,
    paymentScreenshotUrl: fileId,
    status: 'awaiting_confirmation' as OrderStatus,
    deliveryStatus: 'not_delivered' as DeliveryStatus,
    deliveryStatusUpdatedAt: null,
    deliveryStatusUpdatedBy: null,
    rejectionReason: null,
    confirmedBy: null,
    confirmedAt: null,
    rejectedBy: null,
    rejectedAt: null,
    createdAt: now,
    updatedAt: now,
    paymentMethod: s.data.paymentMethod,
    paymentAccountId: s.data.paymentAccountId,
    price: snapshotPrice,
    telegramUsername: m.from?.username ?? null,
  };
  await getDb().runTransaction(async (tx) => {
    const st = await tx.get(getDb().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID));
    const cfg = st.exists ? (st.data() as Settings) : DEFAULT_SETTINGS;
    if (!canUploadPayment(cfg)) throw new Error('Payment uploads are closed.');
    tx.set(orderRef, order);
  });
  await getDb()
    .collection(COLLECTIONS.users)
    .doc(String(id))
    .set(
      {
        telegramId: id,
        telegramUsername: m.from?.username ?? null,
        firstName: m.from?.first_name ?? null,
        lastName: m.from?.last_name ?? null,
        fullName: s.data.fullName,
        phone: s.data.phone,
        createdAt: now,
        updatedAt: now,
      },
      { merge: true },
    );
  await sessionRef(id).delete();
  await send(
    m.chat.id,
    `<b>Order submitted successfully!</b>\nOrder ID: <code>#${order.id}</code>\nStatus: Awaiting payment verification.\n\nYou will receive an update after the admin reviews your receipt.`,
    { reply_markup: POST_ORDER_KEYBOARD },
  );
}
async function handlePhoto(m: TgMessage) {
  if (!m.from || !m.photo?.length) return;
  const s = await getSession(m.from.id);
  if (s.step !== 'paymentScreenshot') {
    await send(m.chat.id, 'Please finish the registration steps first. Send /start to begin.');
    return;
  }
  try {
    await finishOrder(m, s, m.photo[m.photo.length - 1].file_id);
  } catch (e) {
    await send(
      m.chat.id,
      e instanceof Error ? e.message : 'Could not submit your order. Please try again.',
    );
  }
}
async function poll() {
  if (!env.BOT_TOKEN || running) return;
  running = true;
  try {
    while (running) {
      try {
        const updates = (await call('getUpdates', {
          offset,
          timeout: 25,
          allowed_updates: ['message', 'callback_query'],
        })) as Update[];
        for (const u of updates) {
          offset = u.update_id + 1;
          try {
            if (u.callback_query) {
              void recordTelegramIdentity(u.callback_query.from).catch(() => {});
              await processCallback(u.callback_query);
            } else if (u.message?.photo) {
              void recordTelegramIdentity(u.message.from).catch(() => {});
              await handlePhoto(u.message);
            } else if (u.message) {
              await processMessage(u.message);
            }
          } catch (e) {
            console.error('Telegram update failed', e);
            if (u.message)
              await send(
                u.message.chat.id,
                'Something went wrong. Please try again or contact the organizer.',
              ).catch(() => {});
          }
        }
      } catch (e) {
        console.error('Telegram polling error', e);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  } finally {
    running = false;
  }
}
export function startTelegramBot() {
  if (!env.BOT_TOKEN) {
    console.warn('BOT_TOKEN is empty; Telegram bot is disabled');
    return;
  }
  void poll();
}
