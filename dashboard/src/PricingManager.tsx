import { useCallback, useEffect, useState } from 'react';
import { RotateCcw, Tag } from 'lucide-react';
import { api } from './api';

type PricedShirt = {
  id: string;
  name: string;
  imageUrl: string;
  price: number | null;
  pricingMode: 'default' | 'custom';
  effectivePrice: number | null;
  active: boolean;
  order: number;
};

const money = (v: number | null | undefined) =>
  v == null ? 'Not configured' : `${v.toLocaleString()} ETB`;

export default function PricingManager({ onChanged }: { onChanged?: () => void }) {
  const [defaultPrice, setDefaultPrice] = useState<number | null>(null);
  const [defaultInput, setDefaultInput] = useState('');
  const [shirts, setShirts] = useState<PricedShirt[]>([]);
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await api<{ defaultPrice: number | null; tshirtTypes: PricedShirt[] }>(
        '/api/admin/pricing',
      );
      setDefaultPrice(r.defaultPrice);
      setDefaultInput(r.defaultPrice == null ? '' : String(r.defaultPrice));
      setShirts(r.tshirtTypes);
      const drafts: Record<string, string> = {};
      for (const s of r.tshirtTypes) {
        drafts[s.id] = s.price == null ? '' : String(s.price);
      }
      setCustomDrafts(drafts);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load pricing configuration');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function validateClientPrice(raw: string): number {
    const n = Number(raw.trim());
    if (!raw.trim() || !Number.isFinite(n) || n <= 0 || n > 100_000) {
      throw new Error('Enter a valid positive price between 1 and 100,000 ETB.');
    }
    return Math.round(n * 100) / 100;
  }

  async function saveDefaultPrice(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusyKey('default');
    try {
      const valid = validateClientPrice(defaultInput);
      const res = await api<{ defaultPrice: number }>('/api/admin/pricing/default', {
        method: 'PATCH',
        body: JSON.stringify({ defaultPrice: valid }),
      });
      setNotice(
        `Global default price updated to ${res.defaultPrice.toLocaleString()} ETB. All default-priced T-shirts now reflect this price.`,
      );
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update global default price');
    } finally {
      setBusyKey('');
    }
  }

  async function saveCustomPrice(shirt: PricedShirt) {
    setError('');
    setNotice('');
    setBusyKey(shirt.id);
    try {
      const valid = validateClientPrice(customDrafts[shirt.id] ?? '');
      await api(`/api/admin/pricing/tshirt-types/${shirt.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ pricingMode: 'custom', price: valid }),
      });
      setNotice(`Custom price for "${shirt.name}" set to ${valid.toLocaleString()} ETB.`);
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save custom price');
    } finally {
      setBusyKey('');
    }
  }

  async function restoreDefault(shirt: PricedShirt) {
    setError('');
    setNotice('');
    setBusyKey(shirt.id);
    try {
      await api(`/api/admin/pricing/tshirt-types/${shirt.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ pricingMode: 'default', price: null }),
      });
      setNotice(`"${shirt.name}" restored to global default pricing.`);
      await load();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not restore default price');
    } finally {
      setBusyKey('');
    }
  }

  return (
    <div className="stack-gap">
      {error && <div className="alert error"><span>{error}</span></div>}
      {notice && <div className="alert success"><span>{notice}</span></div>}

      <form className="panel form-panel" style={{ maxWidth: 540 }} onSubmit={saveDefaultPrice}>
        <div className="panel-head wrap-head" style={{ marginBottom: 4 }}>
          <div>
            <h2>Global Default Price</h2>
            <p className="muted">
              Applies automatically to all T-shirt designs using Default pricing. Custom-priced designs are unaffected.
            </p>
          </div>
          <span className="badge confirmed">
            <Tag size={12} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
            Current: {money(defaultPrice)}
          </span>
        </div>

        <label>
          Default price (ETB)
          <input
            type="number"
            min="1"
            max="100000"
            step="0.01"
            required
            value={defaultInput}
            onChange={(e) => setDefaultInput(e.target.value)}
            placeholder="e.g. 500"
          />
        </label>
        <div className="btn-group">
          <button type="submit" className="primary" disabled={busyKey !== ''}>
            {busyKey === 'default' ? 'Saving…' : 'Update default price'}
          </button>
        </div>
      </form>

      <div className="panel">
        <div className="panel-head wrap-head">
          <div>
            <h2>T-shirt Pricing</h2>
            <p className="muted">Configure individual custom prices or restore designs to the global default.</p>
          </div>
        </div>

        {loading ? (
          <p className="muted">Loading T-shirt pricing…</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>T-shirt type</th>
                  <th>Pricing mode</th>
                  <th>Effective price</th>
                  <th>Custom price (ETB)</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {shirts.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <img
                          src={s.imageUrl}
                          alt={s.name}
                          style={{ width: 40, height: 40, borderRadius: 7, objectFit: 'cover' }}
                        />
                        <div>
                          <strong>{s.name}</strong>
                          <small>Order #{s.order} · {s.active ? 'Active' : 'Inactive'}</small>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className={`badge ${s.pricingMode === 'custom' ? 'awaiting_confirmation' : 'confirmed'}`}>
                        {s.pricingMode === 'custom' ? 'Custom' : 'Default'}
                      </span>
                    </td>
                    <td>
                      <strong>{money(s.effectivePrice)}</strong>
                    </td>
                    <td>
                      <input
                        aria-label={`Custom price for ${s.name}`}
                        type="number"
                        min="1"
                        max="100000"
                        step="0.01"
                        style={{ minWidth: 110, maxWidth: 150 }}
                        value={customDrafts[s.id] ?? ''}
                        onChange={(e) =>
                          setCustomDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))
                        }
                        placeholder={defaultPrice != null ? String(defaultPrice) : 'Custom ETB'}
                      />
                    </td>
                    <td>
                      <div className="action-row">
                        <button
                          type="button"
                          className="small-btn success"
                          disabled={busyKey !== ''}
                          onClick={() => void saveCustomPrice(s)}
                        >
                          Set Custom
                        </button>
                        {s.pricingMode === 'custom' && (
                          <button
                            type="button"
                            className="small-btn"
                            disabled={busyKey !== ''}
                            onClick={() => void restoreDefault(s)}
                          >
                            <RotateCcw size={12} /> Restore Default
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {shirts.length === 0 && (
                  <tr>
                    <td colSpan={5} className="empty">No T-shirt designs configured yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
