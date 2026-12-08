$ErrorActionPreference = "Stop"
if (!(Test-Path ".\dashboard\src\App.tsx") -or !(Test-Path ".\server\src\api\resources.ts")) { throw "Run from the tshirt-system project root." }

# Server: Firebase Storage upload endpoint
$rp = ".\server\src\api\resources.ts"
$r = Get-Content $rp -Raw
if ($r -notmatch "firebase-admin/storage") {
  $r = $r.Replace("import { getDb } from '../config/firebase.js';", "import { getDb } from '../config/firebase.js';`r`nimport { getStorage } from 'firebase-admin/storage';`r`nimport multer from 'multer';`r`nimport { randomUUID } from 'node:crypto';")
}
if ($r -notmatch "tshirt-types/upload-image") {
  $endpoint = @'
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

'@
  $r = $r.Replace("adminRouter.use(requireAuth);", "adminRouter.use(requireAuth);`r`n`r`n$endpoint")
}
Set-Content $rp $r -Encoding utf8

# Dashboard multipart helper
$ap = ".\dashboard\src\api.ts"
$a = Get-Content $ap -Raw
if ($a -notmatch "uploadShirtImage") {
  $a += @'

export async function uploadShirtImage(file: File): Promise<string> {
  const form = new FormData();
  form.append('image', file);
  const headers = new Headers();
  if (token()) headers.set('Authorization', `Bearer ${token()}`);
  const response = await fetch(`${BASE}/api/admin/tshirt-types/upload-image`, { method: 'POST', headers, body: form });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Image upload failed (${response.status})`);
  if (typeof body.imageUrl !== 'string') throw new Error('Server did not return an image URL.');
  return body.imageUrl;
}
'@
}
Set-Content $ap $a -Encoding utf8

# Dedicated shirt manager
@'
import { useState } from 'react';
import { api, uploadShirtImage } from './api';

type ShirtType = { id: string; name: string; imageUrl: string; price: number | null; active: boolean; order: number };

export default function ShirtManager({ shirts, onChanged }: { shirts: ShirtType[]; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [price, setPrice] = useState('');
  const [order, setOrder] = useState('0');
  const [mode, setMode] = useState<'upload' | 'url'>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [editing, setEditing] = useState<ShirtType | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editOrder, setEditOrder] = useState('0');
  const [editMode, setEditMode] = useState<'upload' | 'url'>('url');
  const [editFile, setEditFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const money = (v: number | null) => v == null ? 'Default price' : `${v.toLocaleString()} ETB`;

  async function create(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const finalUrl = mode === 'upload'
        ? file ? await uploadShirtImage(file) : (() => { throw new Error('Select an image file.'); })()
        : imageUrl.trim();
      if (!/^https:\/\/.+/i.test(finalUrl)) throw new Error('Enter a valid HTTPS image URL.');
      await api('/api/admin/tshirt-types', { method: 'POST', body: JSON.stringify({ name, imageUrl: finalUrl, price: price.trim() ? Number(price) : null, active: true, order: Number(order) }) });
      setName(''); setImageUrl(''); setPrice(''); setOrder('0'); setFile(null); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add design'); }
    finally { setBusy(false); }
  }

  function startEdit(s: ShirtType) {
    setEditing(s); setEditName(s.name); setEditUrl(s.imageUrl); setEditPrice(s.price == null ? '' : String(s.price));
    setEditOrder(String(s.order)); setEditMode('url'); setEditFile(null); setError('');
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault(); if (!editing) return; setBusy(true); setError('');
    try {
      const finalUrl = editMode === 'upload'
        ? editFile ? await uploadShirtImage(editFile) : (() => { throw new Error('Select an image file.'); })()
        : editUrl.trim();
      if (!/^https:\/\/.+/i.test(finalUrl)) throw new Error('Enter a valid HTTPS image URL.');
      await api(`/api/admin/tshirt-types/${editing.id}`, { method: 'PATCH', body: JSON.stringify({
        name: editName, imageUrl: finalUrl, price: editPrice.trim() ? Number(editPrice) : null,
        active: editing.active, order: Number(editOrder),
      }) });
      setEditing(null); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not update design'); }
    finally { setBusy(false); }
  }

  async function action(s: ShirtType, kind: 'toggle' | 'delete') {
    if (kind === 'delete' && !window.confirm(`Delete ${s.name}?`)) return;
    setBusy(true); setError('');
    try {
      if (kind === 'toggle') await api(`/api/admin/tshirt-types/${s.id}`, { method: 'PATCH', body: JSON.stringify({ active: !s.active }) });
      else await api(`/api/admin/tshirt-types/${s.id}`, { method: 'DELETE' });
      onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : 'Action failed'); }
    finally { setBusy(false); }
  }

  const picker = (m: 'upload' | 'url', setM: (v: 'upload' | 'url') => void, url: string, setUrl: (v: string) => void, f: File | null, setF: (v: File | null) => void) => (
    <>
      <div style={{ display: 'flex', gap: 8, margin: '8px 0' }}>
        <button type="button" className={m === 'upload' ? 'primary' : 'small-btn'} onClick={() => setM('upload')}>Upload image</button>
        <button type="button" className={m === 'url' ? 'primary' : 'small-btn'} onClick={() => setM('url')}>Use image URL</button>
      </div>
      {m === 'upload' ? <label>Image file (JPG, PNG or WEBP; max 5 MB)
        <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => setF(e.target.files?.[0] ?? null)} />
        {f && <small>{f.name} · {(f.size / 1024 / 1024).toFixed(2)} MB</small>}
      </label> : <label>Image URL<input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com/design.jpg" /></label>}
      {m === 'url' && url && <img src={url} alt="Image preview" style={{ width: 140, maxHeight: 160, objectFit: 'contain', marginTop: 8 }} />}
      {m === 'upload' && f && <img src={URL.createObjectURL(f)} alt="Selected image preview" style={{ width: 140, maxHeight: 160, objectFit: 'contain', marginTop: 8 }} />}
    </>
  );

  return <div className="two-col">
    <div className="panel">
      <div className="panel-head"><div><h2>T-shirt designs</h2><p className="muted">Designs shown to users in Telegram.</p></div></div>
      {error && <div className="alert error">{error}</div>}
      <div className="design-list">{shirts.map(s => <div className="design-row" key={s.id}>
        <img src={s.imageUrl} alt={s.name} />
        <div className="grow"><strong>{s.name}</strong><small>{money(s.price)} · Order {s.order}</small><small>{s.active ? 'Active' : 'Inactive'}</small></div>
        <button className="small-btn" disabled={busy} onClick={() => void action(s, 'toggle')}>{s.active ? 'Disable' : 'Enable'}</button>
        <button className="small-btn" disabled={busy} onClick={() => startEdit(s)}>Edit</button>
        <button className="small-btn danger" disabled={busy} onClick={() => void action(s, 'delete')}>Delete</button>
      </div>)}</div>
      {editing && <form className="form-panel" style={{ marginTop: 18 }} onSubmit={saveEdit}>
        <h3>Edit {editing.name}</h3>
        <label>Design name<input required value={editName} onChange={e => setEditName(e.target.value)} /></label>
        {picker(editMode, setEditMode, editUrl, setEditUrl, editFile, setEditFile)}
        <label>Price (ETB)<input type="number" min="0" value={editPrice} onChange={e => setEditPrice(e.target.value)} placeholder="Use default price" /></label>
        <label>Display order<input type="number" min="0" value={editOrder} onChange={e => setEditOrder(e.target.value)} /></label>
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        <button type="button" className="small-btn" onClick={() => setEditing(null)}>Cancel</button>
      </form>}
    </div>
    <form className="panel form-panel" onSubmit={create}>
      <h3>Add a design</h3>
      <label>Design name<input required value={name} onChange={e => setName(e.target.value)} /></label>
      {picker(mode, setMode, imageUrl, setImageUrl, file, setFile)}
      <label>Price (ETB)<input type="number" min="0" value={price} onChange={e => setPrice(e.target.value)} placeholder="Use default price" /></label>
      <label>Display order<input type="number" min="0" value={order} onChange={e => setOrder(e.target.value)} /></label>
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Add design'}</button>
    </form>
  </div>;
}
'@ | Set-Content ".\dashboard\src\ShirtManager.tsx" -Encoding utf8

# Wire the new component into App.tsx.
$appPath = ".\dashboard\src\App.tsx"
$app = Get-Content $appPath -Raw
if ($app -notmatch "import ShirtManager") {
  $app = $app.Replace("import { api, setToken, token } from './api';", "import { api, setToken, token } from './api';`r`nimport ShirtManager from './ShirtManager';")
}
$pattern = '(?s)\{tab===.shirts.&&<div className="two-col">.*?(?=\s*\{tab===.payments.)'
$updated = [regex]::Replace($app, $pattern, "{tab==='shirts'&&<ShirtManager shirts={shirts} onChanged={()=>setRefresh(v=>v+1)}/>} ", 1)
if ($updated -eq $app) { throw "Could not find the old T-shirt tab markup. No App.tsx replacement was made." }
Set-Content $appPath $updated -Encoding utf8

# Expose the actual Telegram sendPhoto failure in the backend terminal.
$botPath = ".\server\src\bot\telegram.ts"
$bot = Get-Content $botPath -Raw
$oldCatch = @'
}catch{await send(m.chat.id,`${escapeHtml(t.name)}${price}`
'@
$newCatch = @'
}catch(error){console.error('Telegram sendPhoto failed for T-shirt design', { shirtId: t.id, imageUrl: t.imageUrl, error });await send(m.chat.id,`${escapeHtml(t.name)}${price}`
'@
$bot = $bot.Replace($oldCatch.Trim(), $newCatch.Trim())
Set-Content $botPath $bot -Encoding utf8

Write-Host "Patch applied. Install multer and its TypeScript types, then build."
