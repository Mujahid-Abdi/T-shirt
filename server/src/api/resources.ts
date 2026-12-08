import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../config/firebase.js';
import { getStorage } from 'firebase-admin/storage';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { COLLECTIONS, SETTINGS_DOC_ID, SIZES, CAMPUSES, type OrderStatus } from '../shared/constants.js';
import { DEFAULT_SETTINGS } from '../shared/settings.js';
import { assertTransition, isReviewable } from '../shared/status.js';
import { requireAuth } from '../services/auth.js';
import { normalizeEthiopianPhone, sanitizeText } from '../shared/validators.js';

export const publicRouter = Router();
export const adminRouter = Router();
const db = () => getDb();
const iso = () => new Date().toISOString();

publicRouter.get('/public/config', async (_req, res, next) => {
  try {
    const [settings, shirts, accounts] = await Promise.all([
      db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get(),
      db().collection(COLLECTIONS.tshirtTypes).where('active', '==', true).get(),
      db().collection(COLLECTIONS.paymentAccounts).where('active', '==', true).get(),
    ]);
    const s = settings.exists ? settings.data() : DEFAULT_SETTINGS;
    res.json({ settings: s, tshirtTypes: shirts.docs.map(d => ({ id: d.id, ...d.data() })).sort((a: any,b: any) => a.order-b.order), paymentAccounts: accounts.docs.map(d => ({ id: d.id, method: d.get('method'), accountNumber: d.get('accountNumber'), holderName: d.get('holderName'), order: d.get('order') })).sort((a:any,b:any)=>a.order-b.order), sizes: SIZES, campuses: CAMPUSES });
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

adminRouter.post('/tshirt-types/upload-image', shirtImageUpload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose an image to upload.' });
    if (!env.FIREBASE_STORAGE_BUCKET) return res.status(503).json({ error: 'FIREBASE_STORAGE_BUCKET is not configured.' });
    const bucket = getStorage().bucket(env.FIREBASE_STORAGE_BUCKET);
    const extension = req.file.mimetype === 'image/png' ? 'png' : req.file.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const objectPath = `tshirt-designs/${randomUUID()}.${extension}`;
    const downloadToken = randomUUID();
    await bucket.file(objectPath).save(req.file.buffer, {
      resumable: false,
      metadata: {
        contentType: req.file.mimetype,
        cacheControl: 'public, max-age=31536000',
        metadata: { firebaseStorageDownloadTokens: downloadToken },
      },
    });
    const imageUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(env.FIREBASE_STORAGE_BUCKET)}/o/${encodeURIComponent(objectPath)}?alt=media&token=${downloadToken}`;
    res.status(201).json({ imageUrl });
  } catch (e) { next(e); }
});

adminRouter.get('/dashboard', async (_req, res, next) => {
  try {
    const [orders, shirts, users] = await Promise.all([db().collection(COLLECTIONS.orders).get(), db().collection(COLLECTIONS.tshirtTypes).get(), db().collection(COLLECTIONS.users).get()]);
    const counts: Record<string, number> = { draft:0, awaiting_payment:0, awaiting_confirmation:0, confirmed:0, rejected:0 };
    orders.docs.forEach(d => { const s = d.get('status'); counts[s] = (counts[s] ?? 0) + 1; });
    res.json({ totals: { orders: orders.size, shirts: shirts.size, users: users.size }, ordersByStatus: counts });
  } catch (e) { next(e); }
});
adminRouter.get('/orders', async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    let q = db().collection(COLLECTIONS.orders).orderBy('createdAt', 'desc').limit(limit);
    if (status && ['draft','awaiting_payment','awaiting_confirmation','confirmed','rejected'].includes(status)) q = db().collection(COLLECTIONS.orders).where('status','==',status).orderBy('createdAt','desc').limit(limit);
    const snap = await q.get(); res.json({ orders: snap.docs.map(d => ({ id:d.id, ...d.data() })) });
  } catch (e) { next(e); }
});
adminRouter.get('/orders/:id/payment-proof', async (req,res,next) => {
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
adminRouter.get('/orders/:id', async (req,res,next) => { try { const d=await db().collection(COLLECTIONS.orders).doc(req.params.id).get(); if(!d.exists)return res.status(404).json({error:'Order not found'}); res.json({order:{id:d.id,...d.data()}}); } catch(e){next(e);} });
adminRouter.patch('/orders/:id/review', async (req,res,next) => {
  try {
    const input=z.object({ action:z.enum(['confirm','reject']), reason:z.string().max(300).optional() }).safeParse(req.body);
    if(!input.success)return res.status(400).json({error:input.error.flatten()});
    const ref=db().collection(COLLECTIONS.orders).doc(req.params.id);
    const result=await db().runTransaction(async tx=>{ const snap=await tx.get(ref); if(!snap.exists)throw Object.assign(new Error('NOT_FOUND'),{status:404}); const order=snap.data()!; if(!isReviewable(order.status as OrderStatus))throw Object.assign(new Error('Order is not awaiting review'),{status:409}); const to=input.data.action==='confirm'?'confirmed':'rejected'; assertTransition(order.status as OrderStatus,to); const update:any={status:to,updatedAt:iso()}; if(to==='confirmed'){update.confirmedBy=req.admin!.username;update.confirmedAt=iso();}else{update.rejectedBy=req.admin!.username;update.rejectedAt=iso();update.rejectionReason=sanitizeText(input.data.reason??'');} tx.update(ref,update); return {...order,...update}; });
    res.json({order:{id:ref.id,...result}});
  } catch(e:any){ if(e.status)return res.status(e.status).json({error:e.message}); next(e); }
});
adminRouter.get('/tshirt-types', async (_req,res,next)=>{try{const s=await db().collection(COLLECTIONS.tshirtTypes).orderBy('order').get();res.json({tshirtTypes:s.docs.map(d=>({id:d.id,...d.data()}))});}catch(e){next(e);}});
adminRouter.post('/tshirt-types', async (req,res,next)=>{try{const v=z.object({name:z.string().min(1).max(80),imageUrl:z.string().url(),price:z.number().nonnegative().nullable().optional(),active:z.boolean().default(true),order:z.number().int().nonnegative().default(0)}).safeParse(req.body);if(!v.success)return res.status(400).json({error:v.error.flatten()});const ref=await db().collection(COLLECTIONS.tshirtTypes).add({...v.data,price:v.data.price??null,createdAt:iso(),updatedAt:iso()});res.status(201).json({id:ref.id,...v.data});}catch(e){next(e);}});
adminRouter.patch('/tshirt-types/:id', async (req,res,next)=>{try{const v=z.object({name:z.string().min(1).max(80).optional(),imageUrl:z.string().url().optional(),price:z.number().nonnegative().nullable().optional(),active:z.boolean().optional(),order:z.number().int().nonnegative().optional()}).safeParse(req.body);if(!v.success)return res.status(400).json({error:v.error.flatten()});const ref=db().collection(COLLECTIONS.tshirtTypes).doc(req.params.id);if(!(await ref.get()).exists)return res.status(404).json({error:'T-shirt type not found'});await ref.update({...v.data,updatedAt:iso()});res.json({ok:true});}catch(e){next(e);}});
adminRouter.delete('/tshirt-types/:id',async(req,res,next)=>{try{const ref=db().collection(COLLECTIONS.tshirtTypes).doc(req.params.id);if(!(await ref.get()).exists)return res.status(404).json({error:'T-shirt type not found'});await ref.delete();res.json({ok:true});}catch(e){next(e);}});
adminRouter.get('/payment-accounts',async(_req,res,next)=>{try{const s=await db().collection(COLLECTIONS.paymentAccounts).orderBy('order').get();res.json({paymentAccounts:s.docs.map(d=>({id:d.id,...d.data()}))});}catch(e){next(e);}});
adminRouter.post('/payment-accounts',async(req,res,next)=>{try{const v=z.object({method:z.string().min(2).max(40),accountNumber:z.string().min(3).max(60),holderName:z.string().min(2).max(100),active:z.boolean().default(true),order:z.number().int().nonnegative().default(0)}).safeParse(req.body);if(!v.success)return res.status(400).json({error:v.error.flatten()});const ref=await db().collection(COLLECTIONS.paymentAccounts).add({...v.data,createdAt:iso()});res.status(201).json({id:ref.id,...v.data});}catch(e){next(e);}});
adminRouter.patch('/payment-accounts/:id',async(req,res,next)=>{try{const v=z.object({method:z.string().min(2).max(40).optional(),accountNumber:z.string().min(3).max(60).optional(),holderName:z.string().min(2).max(100).optional(),active:z.boolean().optional(),order:z.number().int().nonnegative().optional()}).safeParse(req.body);if(!v.success)return res.status(400).json({error:v.error.flatten()});const ref=db().collection(COLLECTIONS.paymentAccounts).doc(req.params.id);if(!(await ref.get()).exists)return res.status(404).json({error:'Payment account not found'});await ref.update(v.data);res.json({ok:true});}catch(e){next(e);}});
adminRouter.delete('/payment-accounts/:id',async(req,res,next)=>{try{await db().collection(COLLECTIONS.paymentAccounts).doc(req.params.id).delete();res.json({ok:true});}catch(e){next(e);}});
adminRouter.get('/settings',async(_req,res,next)=>{try{const d=await db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID).get();res.json({settings:d.exists?d.data():DEFAULT_SETTINGS});}catch(e){next(e);}});
adminRouter.patch('/settings',async(req,res,next)=>{try{const v=z.object({deadline:z.string().datetime().nullable().optional(),registrationOpen:z.boolean().optional(),oneOrderPerUser:z.boolean().optional(),allowPaymentAfterDeadline:z.boolean().optional(),limits:z.object({nameMaxLength:z.number().int().min(1).max(30),numberMin:z.number().int().min(0),numberMax:z.number().int().min(0)}).optional(),price:z.number().nonnegative().nullable().optional(),showSuperAdminAsSupport:z.boolean().optional()}).safeParse(req.body);if(!v.success)return res.status(400).json({error:v.error.flatten()});const ref=db().collection(COLLECTIONS.settings).doc(SETTINGS_DOC_ID);const current=(await ref.get()).data()??DEFAULT_SETTINGS;const updated={...current,...v.data,limits:v.data.limits??current.limits};if(updated.limits.numberMin>updated.limits.numberMax)return res.status(400).json({error:'numberMin cannot exceed numberMax'});await ref.set(updated,{merge:true});res.json({settings:updated});}catch(e){next(e);}});
adminRouter.get('/users',async(req,res,next)=>{try{const limit=Math.min(Number(req.query.limit)||100,300);const s=await db().collection(COLLECTIONS.users).orderBy('createdAt','desc').limit(limit).get();res.json({users:s.docs.map(d=>({id:d.id,...d.data()}))});}catch(e){next(e);}});

