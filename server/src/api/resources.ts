import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../config/firebase.js';
import { createHash } from 'node:crypto';
import multer from 'multer';
import { readFileSync } from 'node:fs';
import { env } from '../config/env.js';
import { resolveBrandingAsset } from '../config/branding.js';
import {
  COLLECTIONS,
  DELIVERY_STATUSES,
  ORDER_STATUSES,
  SETTINGS_DOC_ID,
  SIZES,
  CAMPUSES,
  type DeliveryStatus,
  type OrderStatus,
} from '../shared/constants.js';
import type { PricingMode, Settings, TshirtType } from '../shared/types.js';
import { DEFAULT_SETTINGS } from '../shared/settings.js';
import { validatePositivePrice, withComputedPricing } from '../shared/pricing.js';
import { assertTransition, isReviewable } from '../shared/status.js';
import { requireAnyPage, requireAuth, requirePage, requireSuperAdmin } from '../services/auth.js';
import { recordAuditLog } from '../services/audit.js';
import {
  sanitizeText,
  validateShirtName,
  validateShirtNumber,
} from '../shared/validators.js';
import {
  formatAdminIdentity,
  formatDeliveredMessage,
  formatPaymentConfirmedMessage,
  sendPrivateTelegramMessage,
} from '../services/telegramNotify.js';
import { buildOrdersPdf, type PdfOrderSection } from '../services/ordersPdf.js';
import { executeSystemReset, getSystemResetPreview, RESET_CONFIRMATION_PHRASE } from '../services/systemReset.js';
import { getDashboardHealthSnapshot } from '../services/healthMonitor.js';

export const publicRouter = Router();
export const adminRouter = Router();
const db = () => getDb();
const iso = () => new Date().toISOString();
const normalizeDelivery = (value: unknown): DeliveryStatus =>
  value === 'delivered' ? 'delivered' : 'not_delivered';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const NOTIFICATION_LEASE_MS = 60_000;
export const CLEAR_ALL_ORDERS_PHRASE = 'DELETE ALL ORDERS';
let clearAllOrdersRunning = false;

export function matchesOrderSearch(
  order: { id: string; phone?: unknown },
  rawSearch: string,
): boolean {
  const q = rawSearch.trim();
  if (!q) return true;
  const idQuery = q.replace(/^#/, '').toLowerCase();
  if (idQuery && order.id.toLowerCase().includes(idQuery)) return true;

  const digits = q.replace(/\D/g, '');
  if (!digits) return false;
  const storedDigits = String(order.phone ?? '').replace(/\D/g, '');
  if (!storedDigits) return false;

  const variants = new Set<string>([digits]);
  if (digits.startsWith('0') && digits.length >= 2) variants.add(`251${digits.slice(1)}`);
  if (digits.startsWith('251') && digits.length >= 4) variants.add(`0${digits.slice(3)}`);
  if (digits.length === 9 && (digits.startsWith('9') || digits.startsWith('7'))) {
    variants.add(`251${digits}`);
    variants.add(`0${digits}`);
  }
  for (const v of variants) {
    if (storedDigits.includes(v)) return true;
  }
  return false;
}

export function isActiveSendingLease(
  status: unknown,
  sendingAt: unknown,
  nowMs = Date.now(),
): boolean {
  if (status !== 'sending' || typeof sendingAt !== 'string') return false;
  const startedMs = Date.parse(sendingAt);
  if (!Number.isFinite(startedMs)) return false;
  return nowMs - startedMs < NOTIFICATION_LEASE_MS;
}

publicRouter.get('/public/config', async (_req, res, next) => {
  try {
    const [settings, shirts, accounts] = await Promise.all([
      db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get(),
      db().collection(COLLECTIONS.tshirtTypes).where('active', '==', true).get(),
      db().collection(COLLECTIONS.paymentAccounts).where('active', '==', true).get(),
    ]);
    const s = (settings.exists ? settings.data() : DEFAULT_SETTINGS) as Settings;
    const tshirtTypes = shirts.docs
      .map(d => withComputedPricing({ ...(d.data() as Omit<TshirtType, 'id'>), id: d.id }, s))
      .sort((a, b) => a.order - b.order);
    res.json({ settings: s, tshirtTypes, paymentAccounts: accounts.docs.map(d => ({ id: d.id, method: d.get('method'), accountNumber: d.get('accountNumber'), holderName: d.get('holderName'), order: d.get('order') })).sort((a:any,b:any)=>a.order-b.order), sizes: SIZES, campuses: CAMPUSES });
  } catch (e) { next(e); }
});

adminRouter.use(requireAuth);

const shirtImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      cb(new Error('Only JPG, PNG, and WEBP images are allowed.'));
      return;
    }
    cb(null, true);
  },
});

adminRouter.post('/tshirt-types/upload-image', requirePage('shirts'), shirtImageUpload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose an image to upload.' });
    if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
      return res.status(503).json({ error: 'Cloudinary image upload is not configured.' });
    }
    const extension = req.file.mimetype === 'image/png' ? 'png' : req.file.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const folder = 'tshirt-designs';
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHash('sha1')
      .update(`folder=${folder}&timestamp=${timestamp}${env.CLOUDINARY_API_SECRET}`)
      .digest('hex');

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(req.file.buffer)], { type: req.file.mimetype }), `tshirt-design.${extension}`);
    form.append('api_key', env.CLOUDINARY_API_KEY);
    form.append('timestamp', String(timestamp));
    form.append('folder', folder);
    form.append('signature', signature);

    const uploadResponse = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(env.CLOUDINARY_CLOUD_NAME)}/image/upload`,
      { method: 'POST', body: form },
    );
    const body = (await uploadResponse.json().catch(() => ({}))) as {
      secure_url?: unknown;
      error?: { message?: string };
    };
    if (!uploadResponse.ok || typeof body.secure_url !== 'string') {
      return res.status(502).json({
        error: body.error?.message || 'Cloudinary image upload failed.',
      });
    }
    res.status(201).json({ imageUrl: body.secure_url });
  } catch (e) { next(e); }
});

adminRouter.get('/dashboard', requirePage('overview'), async (_req, res, next) => {
  try {
    const [orders, shirts, users] = await Promise.all([db().collection(COLLECTIONS.orders).get(), db().collection(COLLECTIONS.tshirtTypes).get(), db().collection(COLLECTIONS.users).get()]);
    const counts: Record<string, number> = { draft:0, awaiting_payment:0, awaiting_confirmation:0, confirmed:0, rejected:0 };
    const deliveryByStatus: Record<DeliveryStatus, number> = { not_delivered: 0, delivered: 0 };
    let eligibleNotDelivered = 0;
    orders.docs.forEach(d => {
      const s = d.get('status') as string;
      counts[s] = (counts[s] ?? 0) + 1;
      const ds = normalizeDelivery(d.get('deliveryStatus'));
      deliveryByStatus[ds] += 1;
      if (s === 'confirmed' && ds === 'not_delivered') eligibleNotDelivered += 1;
    });
    res.json({
      totals: { orders: orders.size, shirts: shirts.size, users: users.size },
      ordersByStatus: counts,
      deliveryByStatus,
      deliveryStats: {
        eligibleNotDelivered,
        delivered: deliveryByStatus.delivered,
        totalConfirmed: counts.confirmed,
      },
    });
  } catch (e) { next(e); }
});
adminRouter.get('/orders', requirePage('orders'), async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const deliveryStatus = typeof req.query.deliveryStatus === 'string' ? req.query.deliveryStatus : undefined;
    const tshirtTypeId = typeof req.query.tshirtTypeId === 'string' ? req.query.tshirtTypeId : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 150, 1), 500);
    const hasDeliveryFilter = deliveryStatus === 'not_delivered' || deliveryStatus === 'delivered';
    const hasShirtFilter = Boolean(tshirtTypeId && tshirtTypeId !== 'all');

    const baseQuery = status && (ORDER_STATUSES as readonly string[]).includes(status)
      ? db().collection(COLLECTIONS.orders).where('status', '==', status).orderBy('createdAt', 'desc')
      : db().collection(COLLECTIONS.orders).orderBy('createdAt', 'desc');

    const [snap, shirtsSnap] = await Promise.all([
      baseQuery.get(),
      db().collection(COLLECTIONS.tshirtTypes).get(),
    ]);

    const shirtMeta = new Map(
      shirtsSnap.docs.map(d => [
        d.id,
        {
          name: String(d.get('name') ?? ''),
          order: typeof d.get('order') === 'number' ? (d.get('order') as number) : Number.MAX_SAFE_INTEGER,
        },
      ]),
    );

    let orders = snap.docs.map(d => {
      const data = d.data() as Record<string, unknown>;
      const sid = typeof data.tshirtTypeId === 'string' ? data.tshirtTypeId : '';
      const meta = shirtMeta.get(sid);
      return {
        ...data,
        id: d.id,
        deliveryStatus: normalizeDelivery(data.deliveryStatus),
        tshirtName: meta?.name || (typeof data.tshirtName === 'string' ? data.tshirtName : 'Other / Unlisted'),
        tshirtOrder: meta?.order ?? Number.MAX_SAFE_INTEGER,
      };
    });

    if (hasDeliveryFilter) {
      orders = orders.filter(o => o.deliveryStatus === deliveryStatus);
    }
    if (hasShirtFilter) {
      orders = orders.filter(o => (o as Record<string, unknown>).tshirtTypeId === tshirtTypeId);
    }
    if (search) {
      orders = orders.filter(o => matchesOrderSearch(o, search));
    }

    orders.sort((a, b) => {
      if (a.tshirtOrder !== b.tshirtOrder) return a.tshirtOrder - b.tshirtOrder;
      const nameCmp = a.tshirtName.localeCompare(b.tshirtName);
      if (nameCmp !== 0) return nameCmp;
      return String((b as Record<string, unknown>).createdAt ?? '').localeCompare(
        String((a as Record<string, unknown>).createdAt ?? ''),
      );
    });

    const totalMatched = orders.length;
    res.json({ orders: orders.slice(0, limit), totalMatched });
  } catch (e) { next(e); }
});
adminRouter.get('/orders/bulk-delivery/preview', requirePage('orders'), async (_req, res, next) => {
  try {
    const snap = await db().collection(COLLECTIONS.orders).where('status', '==', 'confirmed').get();
    const eligible = snap.docs.filter(d => normalizeDelivery(d.get('deliveryStatus')) === 'not_delivered');
    const customerIds = new Set<number>();
    for (const d of eligible) {
      const tid = Number(d.get('telegramId'));
      if (Number.isInteger(tid) && tid > 0) customerIds.add(tid);
    }
    res.json({ eligibleOrders: eligible.length, uniqueCustomers: customerIds.size });
  } catch (e) { next(e); }
});
adminRouter.post('/orders/bulk-delivery', requirePage('orders'), async (req, res, next) => {
  try {
    const snap = await db().collection(COLLECTIONS.orders).where('status', '==', 'confirmed').get();
    const eligible = snap.docs.filter(d => normalizeDelivery(d.get('deliveryStatus')) === 'not_delivered');
    const now = iso();
    const adminName = req.admin!.username;
    const adminIdentity = formatAdminIdentity(req.admin!);

    const byCustomer = new Map<number, typeof eligible>();
    const invalidCustomerDocs: typeof eligible = [];
    for (const d of eligible) {
      const tid = Number(d.get('telegramId'));
      if (!Number.isInteger(tid) || tid <= 0) {
        invalidCustomerDocs.push(d);
        continue;
      }
      const list = byCustomer.get(tid) ?? [];
      list.push(d);
      byCustomer.set(tid, list);
    }

    let updatedOrders = 0;
    let skipped = invalidCustomerDocs.length;

    for (let i = 0; i < invalidCustomerDocs.length; i += 400) {
      const batch = db().batch();
      const slice = invalidCustomerDocs.slice(i, i + 400);
      for (const d of slice) {
        batch.update(d.ref, {
          deliveryStatus: 'delivered',
          deliveryStatusUpdatedAt: now,
          deliveryStatusUpdatedBy: adminName,
          updatedAt: now,
        });
      }
      await batch.commit();
      updatedOrders += slice.length;
    }

    let sent = 0;
    let failed = 0;
    let notifiedCustomers = 0;

    for (const [telegramId, docs] of byCustomer.entries()) {
      // Claim delivery update + notification lease atomically per customer so concurrent runs never double-send.
      const claimedDocs = await db().runTransaction(async (tx) => {
        const freshSnaps = await Promise.all(docs.map(d => tx.get(d.ref)));
        const claimTime = iso();
        const claimMs = Date.parse(claimTime);
        const toNotify: Array<{ id: string; ref: (typeof docs)[number]['ref'] }> = [];

        for (const fresh of freshSnaps) {
          if (!fresh.exists) continue;
          const data = fresh.data()!;
          if (data.status !== 'confirmed') continue;
          if (normalizeDelivery(data.deliveryStatus) !== 'not_delivered') continue;

          updatedOrders += 1;
          const update: Record<string, unknown> = {
            deliveryStatus: 'delivered',
            deliveryStatusUpdatedAt: claimTime,
            deliveryStatusUpdatedBy: adminName,
            updatedAt: claimTime,
          };

          const alreadySent = data.deliveryNotificationStatus === 'sent';
          const activeLease = isActiveSendingLease(
            data.deliveryNotificationStatus,
            data.deliveryNotificationSendingAt,
            claimMs,
          );
          if (!alreadySent && !activeLease) {
            update.deliveryNotificationStatus = 'sending';
            update.deliveryNotificationSendingAt = claimTime;
            update.deliveryNotificationError = null;
            toNotify.push({ id: fresh.id, ref: fresh.ref });
          } else {
            skipped += 1;
          }

          tx.update(fresh.ref, update);
        }
        return toNotify;
      });

      if (claimedDocs.length === 0) {
        continue;
      }

      notifiedCustomers += 1;
      const notify = await sendPrivateTelegramMessage(
        telegramId,
        formatDeliveredMessage(claimedDocs.map(d => d.id), adminIdentity),
      );
      const sentAt = iso();
      const updatePayload = notify.ok
        ? {
            deliveryNotificationStatus: 'sent',
            deliveryNotificationSentAt: sentAt,
            deliveryNotificationSendingAt: null,
            deliveryNotificationAdmin: adminIdentity,
            deliveryNotificationError: null,
          }
        : {
            deliveryNotificationStatus: 'failed',
            deliveryNotificationSendingAt: null,
            deliveryNotificationAdmin: adminIdentity,
            deliveryNotificationError: notify.error,
          };
      for (let i = 0; i < claimedDocs.length; i += 400) {
        const batch = db().batch();
        for (const d of claimedDocs.slice(i, i + 400)) {
          batch.update(d.ref, updatePayload);
        }
        await batch.commit();
      }
      if (notify.ok) sent += 1;
      else failed += 1;
      await sleep(50);
    }

    res.json({
      updatedOrders,
      uniqueCustomers: notifiedCustomers,
      sent,
      failed,
      skipped,
    });
  } catch (e) { next(e); }
});
adminRouter.get('/orders/export-pdf', requirePage('orders'), async (req, res, next) => {
  try {
    const includePhone = req.query.includePhone === 'true';
    const status = typeof req.query.status === 'string' ? req.query.status : 'confirmed';
    const deliveryStatus = typeof req.query.deliveryStatus === 'string' ? req.query.deliveryStatus : 'all';
    const tshirtTypeId = typeof req.query.tshirtTypeId === 'string' ? req.query.tshirtTypeId : 'all';
    const tshirtTypeIdsParam = typeof req.query.tshirtTypeIds === 'string' ? req.query.tshirtTypeIds : '';
    const requestedIds = tshirtTypeIdsParam
      ? tshirtTypeIdsParam.split(',').map(s => s.trim()).filter(Boolean)
      : tshirtTypeId && tshirtTypeId !== 'all'
        ? [tshirtTypeId]
        : [];
    const selectedIdSet = new Set(requestedIds);

    const [ordersSnap, shirtsSnap] = await Promise.all([
      db().collection(COLLECTIONS.orders).orderBy('createdAt', 'asc').get(),
      db().collection(COLLECTIONS.tshirtTypes).get(),
    ]);

    const sortedShirts = shirtsSnap.docs
      .map(d => ({
        id: d.id,
        name: String(d.get('name') ?? 'Design'),
        order: typeof d.get('order') === 'number' ? (d.get('order') as number) : Number.MAX_SAFE_INTEGER,
      }))
      .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.name.localeCompare(b.name)));

    const shirtMap = new Map(sortedShirts.map(s => [s.id, s]));

    let records: Array<Record<string, unknown> & { id: string; deliveryStatus: DeliveryStatus }> = ordersSnap.docs.map(d => ({
      ...(d.data() as Record<string, unknown>),
      id: d.id,
      deliveryStatus: normalizeDelivery(d.get('deliveryStatus')),
    }));

    if (status !== 'all' && (ORDER_STATUSES as readonly string[]).includes(status)) {
      records = records.filter(r => r.status === status);
    }
    if (deliveryStatus === 'not_delivered' || deliveryStatus === 'delivered') {
      records = records.filter(r => r.deliveryStatus === deliveryStatus);
    }
    if (selectedIdSet.size > 0) {
      records = records.filter(r => typeof r.tshirtTypeId === 'string' && selectedIdSet.has(r.tshirtTypeId));
    }

    const byShirt = new Map<string, typeof records>();
    for (const r of records) {
      const sid = typeof r.tshirtTypeId === 'string' && shirtMap.has(r.tshirtTypeId) ? r.tshirtTypeId : '__other__';
      const list = byShirt.get(sid) ?? [];
      list.push(r);
      byShirt.set(sid, list);
    }

    const toPdfRows = (list: typeof records) =>
      list.map((r, index) => ({
        serial: index + 1,
        nameOnShirt: String(r.nameOnShirt ?? ''),
        size: String(r.size ?? ''),
        numberOnShirt: Number(r.numberOnShirt ?? 0),
        price: typeof r.price === 'number' && Number.isFinite(r.price) ? r.price : null,
        phone: String(r.phone ?? ''),
      }));

    const sections: PdfOrderSection[] = [];
    for (const shirt of sortedShirts) {
      if (selectedIdSet.size > 0 && !selectedIdSet.has(shirt.id)) continue;
      const list = byShirt.get(shirt.id) ?? [];
      if (list.length === 0 && selectedIdSet.size !== 1) continue;
      sections.push({
        title: shirt.name,
        displayOrder: shirt.order === Number.MAX_SAFE_INTEGER ? null : shirt.order,
        rows: toPdfRows(list),
      });
    }
    const otherList = byShirt.get('__other__') ?? [];
    if (otherList.length > 0 && selectedIdSet.size === 0) {
      sections.push({
        title: 'Other / Unlisted Design',
        displayOrder: null,
        rows: toPdfRows(otherList),
      });
    }

    const singleShirt = requestedIds.length === 1 ? shirtMap.get(requestedIds[0]) : undefined;
    const pdfTitle = singleShirt
      ? `${singleShirt.name} — Production Order List`
      : 'T-Shirt Production Order List';

    const filterParts: string[] = [`Payment: ${status}`];
    if (deliveryStatus !== 'all') filterParts.push(`Delivery: ${deliveryStatus.replaceAll('_', ' ')}`);
    if (selectedIdSet.size > 1) {
      filterParts.push(
        `Designs: ${requestedIds.map(id => shirtMap.get(id)?.name || id).join(', ')}`,
      );
    } else if (singleShirt) {
      filterParts.push(`Display Order: #${singleShirt.order}`);
    }

    const pdf = await buildOrdersPdf({
      title: pdfTitle,
      includePhone,
      filterSummary: filterParts.join('  |  '),
      sections,
    });

    const dateTag = new Date().toISOString().slice(0, 10);
    const fileSlug = singleShirt
      ? `-${singleShirt.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
      : '';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="humsj-orders${fileSlug}-${dateTag}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf);
  } catch (e) { next(e); }
});
adminRouter.get('/orders/clear-all/preview', requireSuperAdmin, async (_req, res, next) => {
  try {
    const agg = await db().collection(COLLECTIONS.orders).count().get();
    res.json({ totalOrders: agg.data().count, inProgress: clearAllOrdersRunning });
  } catch (e) { next(e); }
});
adminRouter.post('/orders/clear-all', requireSuperAdmin, async (req, res, next) => {
  try {
    const input = z.object({ confirmation: z.string() }).strict().safeParse(req.body);
    if (!input.success || input.data.confirmation.trim() !== CLEAR_ALL_ORDERS_PHRASE) {
      return res.status(400).json({
        error: `Type the exact confirmation phrase "${CLEAR_ALL_ORDERS_PHRASE}" to clear all orders.`,
      });
    }
    if (clearAllOrdersRunning) {
      return res.status(409).json({ error: 'A Clear All Orders operation is already in progress.' });
    }

    clearAllOrdersRunning = true;
    let deletedOrders = 0;
    const errors: string[] = [];

    try {
      while (true) {
        const snap = await db().collection(COLLECTIONS.orders).limit(400).get();
        if (snap.empty) break;
        const batch = db().batch();
        for (const d of snap.docs) {
          batch.delete(d.ref);
        }
        await batch.commit();
        deletedOrders += snap.size;
      }
    } catch (err) {
      errors.push(
        `Failed while deleting orders: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    } finally {
      clearAllOrdersRunning = false;
    }

    await recordAuditLog({
      action: 'orders_cleared_all',
      actor: req.admin!.username,
      actorRole: req.admin!.role,
      targetId: COLLECTIONS.orders,
      details: { deletedOrders, errorsCount: errors.length },
    }).catch(() => {});

    if (errors.length > 0) {
      return res.status(500).json({
        error: 'Clear all orders completed with errors.',
        report: { deletedOrders, errors },
      });
    }
    res.json({ ok: true, report: { deletedOrders, errors: [] } });
  } catch (e) { next(e); }
});
adminRouter.get('/orders/:id/payment-proof', requirePage('orders'), async (req,res,next) => {
  try {
    const order = await db().collection(COLLECTIONS.orders).doc(req.params.id).get();
    if (!order.exists) return res.status(404).json({ error: 'Order not found' });
    const fileId = order.get('paymentScreenshotUrl');
    if (!fileId) return res.status(404).json({ error: 'Payment proof not available' });
    if (typeof fileId === 'string' && /^https:\/\//.test(fileId)) return res.redirect(fileId);
    if (!env.BOT_TOKEN) return res.status(503).json({ error: 'Telegram bot is not configured' });
    const metaResponse = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const meta: any = await metaResponse.json();
    if (!meta.ok || !meta.result?.file_path) return res.status(502).json({ error: 'Telegram could not retrieve the payment proof' });
    const imageResponse = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${meta.result.file_path}`);
    if (!imageResponse.ok) return res.status(502).json({ error: 'Could not download payment proof' });
    res.setHeader('Content-Type', imageResponse.headers.get('content-type') ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(Buffer.from(await imageResponse.arrayBuffer()));
  } catch (e) { next(e); }
});
adminRouter.get('/orders/:id', requirePage('orders'), async (req,res,next) => { try { const d=await db().collection(COLLECTIONS.orders).doc(req.params.id).get(); if(!d.exists)return res.status(404).json({error:'Order not found'}); res.json({order:{id:d.id,...d.data()}}); } catch(e){next(e);} });
adminRouter.delete('/orders/:id', requirePage('orders'), async (req, res, next) => {
  try {
    const ref = db().collection(COLLECTIONS.orders).doc(req.params.id);
    const auditRef = db().collection(COLLECTIONS.auditLogs).doc();

    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw Object.assign(new Error('Order not found'), { status: 404 });
      const data = snap.data()!;
      const now = iso();
      tx.delete(ref);
      tx.set(auditRef, {
        action: 'order_deleted',
        actor: req.admin!.username,
        actorRole: req.admin!.role,
        targetId: ref.id,
        details: {
          orderId: ref.id,
          status: data.status ?? null,
          deliveryStatus: normalizeDelivery(data.deliveryStatus),
        },
        createdAt: now,
      });
    });

    res.json({ ok: true, deletedOrderId: ref.id });
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(e);
  }
});
adminRouter.patch('/orders/:id/details', requirePage('orders'), async (req, res, next) => {
  try {
    const input = z
      .object({
        nameOnShirt: z.string(),
        numberOnShirt: z.union([z.number(), z.string()]),
        size: z.enum(SIZES),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({ error: 'Only nameOnShirt, numberOnShirt, and size may be edited.' });
    }

    const ref = db().collection(COLLECTIONS.orders).doc(req.params.id);
    const settingsRef = db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID);
    const auditRef = db().collection(COLLECTIONS.auditLogs).doc();

    const updated = await db().runTransaction(async (tx) => {
      const [orderSnap, settingsSnap] = await Promise.all([tx.get(ref), tx.get(settingsRef)]);
      if (!orderSnap.exists) throw Object.assign(new Error('Order not found'), { status: 404 });

      const cfg = (settingsSnap.exists ? settingsSnap.data() : DEFAULT_SETTINGS) as Settings;
      const nameRes = validateShirtName(input.data.nameOnShirt, cfg.limits);
      if (!nameRes.ok) {
        throw Object.assign(
          new Error(`Name on T-shirt must be 1–${cfg.limits.nameMaxLength} letters or spaces only.`),
          { status: 400 },
        );
      }
      const numRes = validateShirtNumber(String(input.data.numberOnShirt), cfg.limits);
      if (!numRes.ok) {
        throw Object.assign(
          new Error(`Number on T-shirt must be between ${cfg.limits.numberMin} and ${cfg.limits.numberMax}.`),
          { status: 400 },
        );
      }

      const order = orderSnap.data()!;
      const nextValues = {
        nameOnShirt: nameRes.value,
        numberOnShirt: numRes.value,
        size: input.data.size,
      };
      const prevValues = {
        nameOnShirt: order.nameOnShirt,
        numberOnShirt: order.numberOnShirt,
        size: order.size,
      };

      const changedFields: string[] = [];
      const previousValues: Record<string, unknown> = {};
      const newValues: Record<string, unknown> = {};

      for (const field of ['nameOnShirt', 'numberOnShirt', 'size'] as const) {
        if (prevValues[field] !== nextValues[field]) {
          changedFields.push(field);
          previousValues[field] = prevValues[field];
          newValues[field] = nextValues[field];
        }
      }

      if (changedFields.length === 0) {
        return { id: ref.id, ...order };
      }

      const now = iso();
      tx.update(ref, { ...newValues, updatedAt: now });
      tx.set(auditRef, {
        action: 'order_details_edited',
        actor: req.admin!.username,
        actorRole: req.admin!.role,
        targetId: ref.id,
        details: {
          orderId: ref.id,
          changedFields,
          previousValues,
          newValues,
        },
        createdAt: now,
      });

      return { id: ref.id, ...order, ...newValues, updatedAt: now };
    });

    res.json({ order: updated });
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(e);
  }
});
adminRouter.patch('/orders/:id/review', requirePage('orders'), async (req,res,next) => {
  try {
    const input=z.object({ action:z.enum(['confirm','reject']), reason:z.string().max(300).optional() }).safeParse(req.body);
    if(!input.success)return res.status(400).json({error:input.error.flatten()});
    const ref=db().collection(COLLECTIONS.orders).doc(req.params.id);
    const result=await db().runTransaction(async tx=>{
      const snap=await tx.get(ref);
      if(!snap.exists)throw Object.assign(new Error('NOT_FOUND'),{status:404});
      const order=snap.data()!;
      if(!isReviewable(order.status as OrderStatus))throw Object.assign(new Error('Order is not awaiting review'),{status:409});
      const to=input.data.action==='confirm'?'confirmed':'rejected';
      assertTransition(order.status as OrderStatus,to);
      const now=iso();
      const update:Record<string,unknown>={status:to,updatedAt:now};
      if(to==='confirmed'){
        update.confirmedBy=req.admin!.username;
        update.confirmedAt=now;
        update.deliveryStatus=normalizeDelivery(order.deliveryStatus);
        update.paymentNotificationStatus='sending';
        update.paymentNotificationSendingAt=now;
        update.paymentNotificationError=null;
      }else{
        update.rejectedBy=req.admin!.username;
        update.rejectedAt=now;
        update.rejectionReason=sanitizeText(input.data.reason??'');
      }
      tx.update(ref,update);
      return {...order,...update};
    });

    if(input.data.action==='confirm'){
      const r=result as Record<string,unknown>;
      const adminIdentity=formatAdminIdentity(req.admin!);
      const shirtId=typeof r.tshirtTypeId==='string'?r.tshirtTypeId:'';
      const shirtSnap=shirtId?await db().collection(COLLECTIONS.tshirtTypes).doc(shirtId).get():null;
      const tshirtName=(shirtSnap?.exists?String(shirtSnap.get('name')??''):'')||String(r.tshirtName??'T-shirt');
      const campusLabel=r.campus==='Other'?String(r.campusOther||'Other'):String(r.campus??'');
      const msg=formatPaymentConfirmedMessage({
        fullName:String(r.fullName??''),
        orderId:ref.id,
        tshirtName,
        nameOnShirt:String(r.nameOnShirt??''),
        numberOnShirt:Number(r.numberOnShirt??0),
        size:String(r.size??''),
        campusLabel,
        confirmedBy:adminIdentity,
      });
      const notify=await sendPrivateTelegramMessage(Number(r.telegramId),msg);
      const notifUpdate=notify.ok
        ?{paymentNotificationStatus:'sent',paymentNotificationSentAt:iso(),paymentNotificationSendingAt:null,paymentNotificationAdmin:adminIdentity,paymentNotificationError:null}
        :{paymentNotificationStatus:'failed',paymentNotificationSendingAt:null,paymentNotificationAdmin:adminIdentity,paymentNotificationError:notify.error};
      await ref.update(notifUpdate);
      return res.json({order:{id:ref.id,...result,...notifUpdate}});
    }

    res.json({order:{id:ref.id,...result}});
  } catch(e:unknown){ const err=e as {status?:number;message?:string}; if(err.status)return res.status(err.status).json({error:err.message}); next(e); }
});
adminRouter.post('/orders/:id/retry-payment-notification', requirePage('orders'), async (req, res, next) => {
  try {
    const ref = db().collection(COLLECTIONS.orders).doc(req.params.id);
    const order = await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw Object.assign(new Error('Order not found'), { status: 404 });
      const data = snap.data()!;
      if (data.status !== 'confirmed') {
        throw Object.assign(new Error('Only confirmed orders can receive payment notifications.'), { status: 409 });
      }
      if (data.paymentNotificationStatus === 'sent') {
        throw Object.assign(new Error('Payment notification was already delivered.'), { status: 409 });
      }
      const now = iso();
      if (isActiveSendingLease(data.paymentNotificationStatus, data.paymentNotificationSendingAt, Date.parse(now))) {
        throw Object.assign(
          new Error('Payment notification is already being sent. Please wait and retry if it fails.'),
          { status: 409 },
        );
      }
      const claim = {
        paymentNotificationStatus: 'sending',
        paymentNotificationSendingAt: now,
        paymentNotificationError: null,
      };
      tx.update(ref, claim);
      return { ...data, ...claim } as Record<string, unknown>;
    });

    const shirtSnap = order.tshirtTypeId
      ? await db().collection(COLLECTIONS.tshirtTypes).doc(String(order.tshirtTypeId)).get()
      : null;
    const tshirtName = (shirtSnap?.exists ? String(shirtSnap.get('name') ?? '') : '') || String(order.tshirtName ?? 'T-shirt');
    const campusLabel = order.campus === 'Other' ? String(order.campusOther || 'Other') : String(order.campus ?? '');
    const adminIdentity = formatAdminIdentity(req.admin!);
    const notify = await sendPrivateTelegramMessage(
      Number(order.telegramId),
      formatPaymentConfirmedMessage({
        fullName: String(order.fullName ?? ''),
        orderId: ref.id,
        tshirtName,
        nameOnShirt: String(order.nameOnShirt ?? ''),
        numberOnShirt: Number(order.numberOnShirt ?? 0),
        size: String(order.size ?? ''),
        campusLabel,
        confirmedBy: adminIdentity,
      }),
    );
    const update = notify.ok
      ? {
          paymentNotificationStatus: 'sent',
          paymentNotificationSentAt: iso(),
          paymentNotificationSendingAt: null,
          paymentNotificationAdmin: adminIdentity,
          paymentNotificationError: null,
        }
      : {
          paymentNotificationStatus: 'failed',
          paymentNotificationSendingAt: null,
          paymentNotificationAdmin: adminIdentity,
          paymentNotificationError: notify.error,
        };
    await ref.update(update);
    res.json({ ok: notify.ok, order: { id: ref.id, ...order, ...update } });
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(e);
  }
});
adminRouter.patch('/orders/:id/delivery', requirePage('orders'), async (req, res, next) => {
  try {
    const input = z.object({ deliveryStatus: z.enum(DELIVERY_STATUSES) }).safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: input.error.flatten() });
    const ref = db().collection(COLLECTIONS.orders).doc(req.params.id);

    const txResult = await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw Object.assign(new Error('Order not found'), { status: 404 });
      const order = snap.data()!;
      if (input.data.deliveryStatus === 'delivered' && order.status !== 'confirmed') {
        throw Object.assign(new Error('Only payment-approved orders can be marked as delivered.'), { status: 409 });
      }
      const now = iso();
      const shouldNotify =
        input.data.deliveryStatus === 'delivered' &&
        order.deliveryNotificationStatus !== 'sent' &&
        !isActiveSendingLease(order.deliveryNotificationStatus, order.deliveryNotificationSendingAt, Date.parse(now));
      const update: Record<string, unknown> = {
        deliveryStatus: input.data.deliveryStatus,
        deliveryStatusUpdatedAt: now,
        deliveryStatusUpdatedBy: req.admin!.username,
        updatedAt: now,
      };
      if (shouldNotify) {
        update.deliveryNotificationStatus = 'sending';
        update.deliveryNotificationSendingAt = now;
        update.deliveryNotificationError = null;
      }
      tx.update(ref, update);
      return { order: { ...order, ...update }, shouldNotify };
    });

    if (txResult.shouldNotify) {
      const adminIdentity = formatAdminIdentity(req.admin!);
      const notify = await sendPrivateTelegramMessage(
        Number(txResult.order.telegramId),
        formatDeliveredMessage([ref.id], adminIdentity),
      );
      const notifUpdate = notify.ok
        ? {
            deliveryNotificationStatus: 'sent',
            deliveryNotificationSentAt: iso(),
            deliveryNotificationSendingAt: null,
            deliveryNotificationAdmin: adminIdentity,
            deliveryNotificationError: null,
          }
        : {
            deliveryNotificationStatus: 'failed',
            deliveryNotificationSendingAt: null,
            deliveryNotificationAdmin: adminIdentity,
            deliveryNotificationError: notify.error,
          };
      await ref.update(notifUpdate);
      return res.json({ order: { id: ref.id, ...txResult.order, ...notifUpdate } });
    }

    res.json({ order: { id: ref.id, ...txResult.order } });
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(e);
  }
});
adminRouter.post('/orders/:id/retry-delivery-notification', requirePage('orders'), async (req, res, next) => {
  try {
    const ref = db().collection(COLLECTIONS.orders).doc(req.params.id);
    const order = await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw Object.assign(new Error('Order not found'), { status: 404 });
      const data = snap.data()!;
      if (normalizeDelivery(data.deliveryStatus) !== 'delivered') {
        throw Object.assign(new Error('Order is not marked as delivered.'), { status: 409 });
      }
      if (data.deliveryNotificationStatus === 'sent') {
        throw Object.assign(new Error('Delivery notification was already delivered.'), { status: 409 });
      }
      const now = iso();
      if (isActiveSendingLease(data.deliveryNotificationStatus, data.deliveryNotificationSendingAt, Date.parse(now))) {
        throw Object.assign(
          new Error('Delivery notification is already being sent. Please wait and retry if it fails.'),
          { status: 409 },
        );
      }
      const claim = {
        deliveryNotificationStatus: 'sending',
        deliveryNotificationSendingAt: now,
        deliveryNotificationError: null,
      };
      tx.update(ref, claim);
      return { ...data, ...claim } as Record<string, unknown>;
    });

    const adminIdentity = formatAdminIdentity(req.admin!);
    const notify = await sendPrivateTelegramMessage(
      Number(order.telegramId),
      formatDeliveredMessage([ref.id], adminIdentity),
    );
    const update = notify.ok
      ? {
          deliveryNotificationStatus: 'sent',
          deliveryNotificationSentAt: iso(),
          deliveryNotificationSendingAt: null,
          deliveryNotificationAdmin: adminIdentity,
          deliveryNotificationError: null,
        }
      : {
          deliveryNotificationStatus: 'failed',
          deliveryNotificationSendingAt: null,
          deliveryNotificationAdmin: adminIdentity,
          deliveryNotificationError: notify.error,
        };
    await ref.update(update);
    res.json({ ok: notify.ok, order: { id: ref.id, ...order, ...update } });
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(e);
  }
});
adminRouter.get('/tshirt-types', requireAnyPage(['orders', 'shirts', 'pricing']), async (_req,res,next)=>{
  try{
    const [s, settingsSnap] = await Promise.all([
      db().collection(COLLECTIONS.tshirtTypes).orderBy('order').get(),
      db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get(),
    ]);
    const cfg = (settingsSnap.exists ? settingsSnap.data() : DEFAULT_SETTINGS) as Settings;
    res.json({
      tshirtTypes: s.docs.map(d => withComputedPricing({ ...(d.data() as Omit<TshirtType, 'id'>), id: d.id }, cfg)),
    });
  }catch(e){next(e);}
});
adminRouter.post('/tshirt-types', requirePage('shirts'), async (req,res,next)=>{
  try{
    const v=z.object({
      name:z.string().min(1).max(80),
      imageUrl:z.string().url(),
      price:z.union([z.number(), z.string()]).nullable().optional(),
      pricingMode:z.enum(['default', 'custom']).optional(),
      active:z.boolean().default(true),
      order:z.number().int().nonnegative().default(0),
    }).safeParse(req.body);
    if(!v.success)return res.status(400).json({error:v.error.flatten()});

    const requestedMode: PricingMode =
      v.data.pricingMode ?? (v.data.price != null && v.data.price !== '' ? 'custom' : 'default');
    let storedPrice: number | null = null;
    if (requestedMode === 'custom') {
      const pv = validatePositivePrice(v.data.price);
      if (!pv.ok) return res.status(400).json({ error: pv.error });
      storedPrice = pv.value;
    }

    const payload = {
      name: v.data.name,
      imageUrl: v.data.imageUrl,
      price: storedPrice,
      pricingMode: requestedMode,
      active: v.data.active,
      order: v.data.order,
      createdAt: iso(),
      updatedAt: iso(),
    };
    const ref=await db().collection(COLLECTIONS.tshirtTypes).add(payload);
    const settingsSnap = await db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get();
    const cfg = (settingsSnap.exists ? settingsSnap.data() : DEFAULT_SETTINGS) as Settings;
    res.status(201).json(withComputedPricing({ id: ref.id, ...payload }, cfg));
  }catch(e){next(e);}
});
adminRouter.patch('/tshirt-types/:id', requirePage('shirts'), async (req,res,next)=>{
  try{
    const v=z.object({
      name:z.string().min(1).max(80).optional(),
      imageUrl:z.string().url().optional(),
      price:z.union([z.number(), z.string()]).nullable().optional(),
      pricingMode:z.enum(['default', 'custom']).optional(),
      active:z.boolean().optional(),
      order:z.number().int().nonnegative().optional(),
    }).safeParse(req.body);
    if(!v.success)return res.status(400).json({error:v.error.flatten()});
    const ref=db().collection(COLLECTIONS.tshirtTypes).doc(req.params.id);
    const snap = await ref.get();
    if(!snap.exists)return res.status(404).json({error:'T-shirt type not found'});

    const update: Record<string, unknown> = { updatedAt: iso() };
    if (v.data.name !== undefined) update.name = v.data.name;
    if (v.data.imageUrl !== undefined) update.imageUrl = v.data.imageUrl;
    if (v.data.active !== undefined) update.active = v.data.active;
    if (v.data.order !== undefined) update.order = v.data.order;

    if (v.data.pricingMode === 'default' || (v.data.pricingMode === undefined && v.data.price === null)) {
      update.pricingMode = 'default';
      update.price = null;
    } else if (v.data.pricingMode === 'custom' || v.data.price !== undefined) {
      const pv = validatePositivePrice(v.data.price);
      if (!pv.ok) return res.status(400).json({ error: pv.error });
      update.pricingMode = 'custom';
      update.price = pv.value;
    }

    await ref.update(update);
    res.json({ok:true});
  }catch(e){next(e);}
});
adminRouter.delete('/tshirt-types/:id', requirePage('shirts'), async(req,res,next)=>{try{const ref=db().collection(COLLECTIONS.tshirtTypes).doc(req.params.id);if(!(await ref.get()).exists)return res.status(404).json({error:'T-shirt type not found'});await ref.delete();res.json({ok:true});}catch(e){next(e);}});
adminRouter.get('/pricing', requireAnyPage(['pricing', 'shirts']), async (_req, res, next) => {
  try {
    const [settingsSnap, shirtsSnap] = await Promise.all([
      db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get(),
      db().collection(COLLECTIONS.tshirtTypes).orderBy('order').get(),
    ]);
    const cfg = (settingsSnap.exists ? settingsSnap.data() : DEFAULT_SETTINGS) as Settings;
    res.json({
      defaultPrice: cfg.price ?? null,
      tshirtTypes: shirtsSnap.docs.map(d =>
        withComputedPricing({ ...(d.data() as Omit<TshirtType, 'id'>), id: d.id }, cfg),
      ),
    });
  } catch (e) { next(e); }
});
adminRouter.patch('/pricing/default', requirePage('pricing'), async (req, res, next) => {
  try {
    const input = z.object({ defaultPrice: z.union([z.number(), z.string()]) }).strict().safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Provide a valid defaultPrice.' });
    const pv = validatePositivePrice(input.data.defaultPrice);
    if (!pv.ok) return res.status(400).json({ error: pv.error });

    const ref = db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID);
    const auditRef = db().collection(COLLECTIONS.auditLogs).doc();
    const now = iso();

    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const current = (snap.exists ? snap.data() : DEFAULT_SETTINGS) as Settings;
      const previousPrice = current.price ?? null;
      tx.set(ref, { ...current, price: pv.value }, { merge: true });
      tx.set(auditRef, {
        action: 'default_price_updated',
        actor: req.admin!.username,
        actorRole: req.admin!.role,
        targetId: SETTINGS_DOC_ID,
        details: { previousPrice, newPrice: pv.value },
        createdAt: now,
      });
    });

    res.json({ defaultPrice: pv.value });
  } catch (e) { next(e); }
});
adminRouter.patch('/pricing/tshirt-types/:id', requirePage('pricing'), async (req, res, next) => {
  try {
    const input = z
      .object({
        pricingMode: z.enum(['default', 'custom']),
        price: z.union([z.number(), z.string()]).nullable().optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: input.error.flatten() });

    let nextPrice: number | null = null;
    if (input.data.pricingMode === 'custom') {
      const pv = validatePositivePrice(input.data.price);
      if (!pv.ok) return res.status(400).json({ error: pv.error });
      nextPrice = pv.value;
    }

    const shirtRef = db().collection(COLLECTIONS.tshirtTypes).doc(req.params.id);
    const settingsRef = db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID);
    const auditRef = db().collection(COLLECTIONS.auditLogs).doc();

    const updatedShirt = await db().runTransaction(async (tx) => {
      const [shirtSnap, settingsSnap] = await Promise.all([tx.get(shirtRef), tx.get(settingsRef)]);
      if (!shirtSnap.exists) throw Object.assign(new Error('T-shirt type not found'), { status: 404 });

      const prev = shirtSnap.data() as Omit<TshirtType, 'id'>;
      const cfg = (settingsSnap.exists ? settingsSnap.data() : DEFAULT_SETTINGS) as Settings;
      const now = iso();
      tx.update(shirtRef, {
        pricingMode: input.data.pricingMode,
        price: nextPrice,
        updatedAt: now,
      });
      tx.set(auditRef, {
        action: 'tshirt_price_updated',
        actor: req.admin!.username,
        actorRole: req.admin!.role,
        targetId: shirtRef.id,
        details: {
          tshirtTypeId: shirtRef.id,
          tshirtName: prev.name,
          previousMode: prev.pricingMode ?? (prev.price == null ? 'default' : 'custom'),
          previousPrice: prev.price ?? null,
          newMode: input.data.pricingMode,
          newPrice: nextPrice,
        },
        createdAt: now,
      });

      return withComputedPricing(
        { ...prev, id: shirtRef.id, pricingMode: input.data.pricingMode, price: nextPrice },
        cfg,
      );
    });

    res.json({ tshirtType: updatedShirt });
  } catch (e: unknown) {
    const err = e as { status?: number; message?: string };
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(e);
  }
});
adminRouter.get('/payment-accounts', requirePage('payments'), async(_req,res,next)=>{try{const s=await db().collection(COLLECTIONS.paymentAccounts).orderBy('order').get();res.json({paymentAccounts:s.docs.map(d=>({id:d.id,...d.data()}))});}catch(e){next(e);}});
adminRouter.post('/payment-accounts', requirePage('payments'), async(req,res,next)=>{try{const v=z.object({method:z.string().min(2).max(40),accountNumber:z.string().min(3).max(60),holderName:z.string().min(2).max(100),active:z.boolean().default(true),order:z.number().int().nonnegative().default(0)}).safeParse(req.body);if(!v.success)return res.status(400).json({error:v.error.flatten()});const ref=await db().collection(COLLECTIONS.paymentAccounts).add({...v.data,createdAt:iso()});res.status(201).json({id:ref.id,...v.data});}catch(e){next(e);}});
adminRouter.patch('/payment-accounts/:id', requirePage('payments'), async(req,res,next)=>{try{const v=z.object({method:z.string().min(2).max(40).optional(),accountNumber:z.string().min(3).max(60).optional(),holderName:z.string().min(2).max(100).optional(),active:z.boolean().optional(),order:z.number().int().nonnegative().optional()}).safeParse(req.body);if(!v.success)return res.status(400).json({error:v.error.flatten()});const ref=db().collection(COLLECTIONS.paymentAccounts).doc(req.params.id);if(!(await ref.get()).exists)return res.status(404).json({error:'Payment account not found'});await ref.update(v.data);res.json({ok:true});}catch(e){next(e);}});
adminRouter.delete('/payment-accounts/:id', requirePage('payments'), async(req,res,next)=>{try{await db().collection(COLLECTIONS.paymentAccounts).doc(req.params.id).delete();res.json({ok:true});}catch(e){next(e);}});
adminRouter.get('/settings', requirePage('settings'), async(_req,res,next)=>{try{const d=await db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get();res.json({settings:d.exists?d.data():DEFAULT_SETTINGS});}catch(e){next(e);}});
adminRouter.patch('/settings', requirePage('settings'), async(req,res,next)=>{try{const v=z.object({deadline:z.string().datetime().nullable().optional(),registrationOpen:z.boolean().optional(),oneOrderPerUser:z.boolean().optional(),allowPaymentAfterDeadline:z.boolean().optional(),limits:z.object({nameMaxLength:z.number().int().min(1).max(30),numberMin:z.number().int().min(0),numberMax:z.number().int().min(0)}).optional(),price:z.union([z.number(), z.string()]).nullable().optional(),showSuperAdminAsSupport:z.boolean().optional()}).safeParse(req.body);if(!v.success)return res.status(400).json({error:v.error.flatten()});let nextPrice=v.data.price;if(nextPrice!==undefined&&nextPrice!==null){const pv=validatePositivePrice(nextPrice);if(!pv.ok)return res.status(400).json({error:pv.error});nextPrice=pv.value;}const ref=db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID);const current=(await ref.get()).data()??DEFAULT_SETTINGS;const updated={...current,...v.data,...(nextPrice!==undefined?{price:nextPrice}:{}),limits:v.data.limits??current.limits};if(updated.limits.numberMin>updated.limits.numberMax)return res.status(400).json({error:'numberMin cannot exceed numberMax'});await ref.set(updated,{merge:true});res.json({settings:updated});}catch(e){next(e);}});
adminRouter.get('/users', requirePage('users'), async(req,res,next)=>{try{const limit=Math.min(Number(req.query.limit)||100,300);const s=await db().collection(COLLECTIONS.users).orderBy('createdAt','desc').limit(limit).get();res.json({users:s.docs.map(d=>({id:d.id,...d.data()}))});}catch(e){next(e);}});
adminRouter.get('/monitor/health', requirePage('health'), async (_req, res, next) => {
  try {
    res.json({ health: await getDashboardHealthSnapshot() });
  } catch (e) { next(e); }
});
adminRouter.post('/bot/profile-photo', requireSuperAdmin, async (_req, res, next) => {
  try {
    if (!env.BOT_TOKEN) return res.status(503).json({ error: 'Telegram BOT_TOKEN is not configured.' });
    const avatarPath = resolveBrandingAsset('humsj-bot-avatar.jpg');
    if (!avatarPath) {
      return res.status(404).json({ error: 'HUMSJ bot avatar asset (humsj-bot-avatar.jpg) not found.' });
    }
    const avatarBytes = readFileSync(avatarPath);
    const form = new FormData();
    form.append('photo', JSON.stringify({ type: 'static', photo: 'attach://bot_avatar' }));
    form.append('bot_avatar', new Blob([new Uint8Array(avatarBytes)], { type: 'image/jpeg' }), 'humsj-bot-avatar.jpg');

    const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/setMyProfilePhoto`, {
      method: 'POST',
      body: form,
    });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!response.ok || !body.ok) {
      return res.status(502).json({
        error: body.description || `Telegram rejected setMyProfilePhoto (${response.status}). You can set it manually via @BotFather using /setuserpic.`,
      });
    }
    await recordAuditLog({
      action: 'bot_profile_photo_updated',
      actor: _req.admin!.username,
      actorRole: _req.admin!.role,
      targetId: 'telegram_bot',
    });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
adminRouter.get('/system/reset/preview', requireSuperAdmin, async (_req, res, next) => {
  try {
    res.json({ preview: await getSystemResetPreview() });
  } catch (e) { next(e); }
});
adminRouter.post('/system/reset', requireSuperAdmin, async (req, res, next) => {
  try {
    const input = z.object({ confirmation: z.string() }).safeParse(req.body);
    if (!input.success || input.data.confirmation.trim() !== RESET_CONFIRMATION_PHRASE) {
      return res.status(400).json({
        error: `Type the exact confirmation phrase "${RESET_CONFIRMATION_PHRASE}" to reset the system.`,
      });
    }
    const report = await executeSystemReset();
    if (report.errors.length > 0) {
      return res.status(500).json({ error: 'System reset completed with errors.', report });
    }
    res.json({ ok: true, report });
  } catch (e) { next(e); }
});

