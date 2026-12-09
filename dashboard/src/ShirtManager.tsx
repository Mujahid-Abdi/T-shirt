import { useState } from 'react';
import { api, uploadShirtImage } from './api';

type ShirtType = {
  id: string;
  name: string;
  imageUrl: string;
  price: number | null;
  pricingMode?: 'default' | 'custom';
  effectivePrice?: number | null;
  active: boolean;
  order: number;
};

export default function ShirtManager({ shirts, onChanged }: { shirts: ShirtType[]; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [pricingMode, setPricingMode] = useState<'default' | 'custom'>('default');
  const [price, setPrice] = useState('');
  const [order, setOrder] = useState('0');
  const [mode, setMode] = useState<'upload' | 'url'>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [editing, setEditing] = useState<ShirtType | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editPricingMode, setEditPricingMode] = useState<'default' | 'custom'>('default');
  const [editPrice, setEditPrice] = useState('');
  const [editOrder, setEditOrder] = useState('0');
  const [editMode, setEditMode] = useState<'upload' | 'url'>('url');
  const [editFile, setEditFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const describePrice = (s: ShirtType) => {
    const modeLabel = (s.pricingMode ?? (s.price == null ? 'default' : 'custom')) === 'custom' ? 'Custom' : 'Default';
    const eff = s.effectivePrice !== undefined ? s.effectivePrice : s.price;
    return eff == null ? `${modeLabel} (No default set)` : `${eff.toLocaleString()} ETB (${modeLabel})`;
  };

  function resolveFormPrice(pm: 'default' | 'custom', raw: string): { pricingMode: 'default' | 'custom'; price: number | null } {
    if (pm === 'default') return { pricingMode: 'default', price: null };
    const n = Number(raw.trim());
    if (!raw.trim() || !Number.isFinite(n) || n <= 0 || n > 100_000) {
      throw new Error('Custom price must be between 1 and 100,000 ETB.');
    }
    return { pricingMode: 'custom', price: Math.round(n * 100) / 100 };
  }

  async function create(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const finalUrl = mode === 'upload'
        ? file ? await uploadShirtImage(file) : (() => { throw new Error('Select an image file.'); })()
        : imageUrl.trim();
      if (!/^https:\/\/.+/i.test(finalUrl)) throw new Error('Enter a valid HTTPS image URL.');
      const p = resolveFormPrice(pricingMode, price);
      await api('/api/admin/tshirt-types', {
        method: 'POST',
        body: JSON.stringify({ name, imageUrl: finalUrl, price: p.price, pricingMode: p.pricingMode, active: true, order: Number(order) }),
      });
      setName(''); setImageUrl(''); setPricingMode('default'); setPrice(''); setOrder('0'); setFile(null); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add design'); }
    finally { setBusy(false); }
  }

  function startEdit(s: ShirtType) {
    const pm = s.pricingMode ?? (s.price == null ? 'default' : 'custom');
    setEditing(s); setEditName(s.name); setEditUrl(s.imageUrl);
    setEditPricingMode(pm);
    setEditPrice(s.price == null ? '' : String(s.price));
    setEditOrder(String(s.order)); setEditMode('url'); setEditFile(null); setError('');
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault(); if (!editing) return; setBusy(true); setError('');
    try {
      const finalUrl = editMode === 'upload'
        ? editFile ? await uploadShirtImage(editFile) : (() => { throw new Error('Select an image file.'); })()
        : editUrl.trim();
      if (!/^https:\/\/.+/i.test(finalUrl)) throw new Error('Enter a valid HTTPS image URL.');
      const p = resolveFormPrice(editPricingMode, editPrice);
      await api(`/api/admin/tshirt-types/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName, imageUrl: finalUrl, price: p.price, pricingMode: p.pricingMode,
          active: editing.active, order: Number(editOrder),
        }),
      });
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
      <div className="btn-group">
        <button type="button" className={m === 'upload' ? 'primary' : 'small-btn'} onClick={() => setM('upload')}>Upload image</button>
        <button type="button" className={m === 'url' ? 'primary' : 'small-btn'} onClick={() => setM('url')}>Use image URL</button>
      </div>
      {m === 'upload' ? <label>Image file (JPG, PNG or WEBP; max 5 MB)
        <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => setF(e.target.files?.[0] ?? null)} />
        {f && <small>{f.name} · {(f.size / 1024 / 1024).toFixed(2)} MB</small>}
      </label> : <label>Image URL<input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com/design.jpg" /></label>}
      {m === 'url' && url && <img className="preview-thumb" src={url} alt="Image preview" />}
      {m === 'upload' && f && <img className="preview-thumb" src={URL.createObjectURL(f)} alt="Selected image preview" />}
    </>
  );

  const pricingFields = (pm: 'default' | 'custom', setPm: (v: 'default' | 'custom') => void, val: string, setVal: (v: string) => void) => (
    <>
      <label>
        Pricing mode
        <select value={pm} onChange={e => setPm(e.target.value === 'custom' ? 'custom' : 'default')}>
          <option value="default">Use global default price</option>
          <option value="custom">Use custom individual price</option>
        </select>
      </label>
      {pm === 'custom' && (
        <label>
          Custom price (ETB)
          <input type="number" min="1" max="100000" step="0.01" required value={val} onChange={e => setVal(e.target.value)} placeholder="e.g. 650" />
        </label>
      )}
    </>
  );

  return <div className="two-col">
    <div className="panel">
      <div className="panel-head"><div><h2>T-shirt designs</h2><p className="muted">Designs shown to users in Telegram.</p></div></div>
      {error && <div className="alert error">{error}</div>}
      <div className="design-list">{shirts.map(s => <div className="design-row" key={s.id}>
        <img src={s.imageUrl} alt={s.name} />
        <div className="grow"><strong>{s.name}</strong><small>{describePrice(s)} · Order {s.order}</small><small>{s.active ? 'Active' : 'Inactive'}</small></div>
        <div className="row-actions">
          <button className="small-btn" disabled={busy} onClick={() => void action(s, 'toggle')}>{s.active ? 'Disable' : 'Enable'}</button>
          <button className="small-btn" disabled={busy} onClick={() => startEdit(s)}>Edit</button>
          <button className="small-btn danger" disabled={busy} onClick={() => void action(s, 'delete')}>Delete</button>
        </div>
      </div>)}</div>
      {editing && <form className="form-panel" style={{ marginTop: 18 }} onSubmit={saveEdit}>
        <h3>Edit {editing.name}</h3>
        <label>Design name<input required value={editName} onChange={e => setEditName(e.target.value)} /></label>
        {picker(editMode, setEditMode, editUrl, setEditUrl, editFile, setEditFile)}
        {pricingFields(editPricingMode, setEditPricingMode, editPrice, setEditPrice)}
        <label>Display order<input type="number" min="0" value={editOrder} onChange={e => setEditOrder(e.target.value)} /></label>
        <div className="btn-group">
          <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
          <button type="button" className="small-btn" onClick={() => setEditing(null)}>Cancel</button>
        </div>
      </form>}
    </div>
    <form className="panel form-panel" onSubmit={create}>
      <h3>Add a design</h3>
      <label>Design name<input required value={name} onChange={e => setName(e.target.value)} /></label>
      {picker(mode, setMode, imageUrl, setImageUrl, file, setFile)}
      {pricingFields(pricingMode, setPricingMode, price, setPrice)}
      <label>Display order<input type="number" min="0" value={order} onChange={e => setOrder(e.target.value)} /></label>
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Add design'}</button>
    </form>
  </div>;
}
