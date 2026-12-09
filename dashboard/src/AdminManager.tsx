import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, KeyRound, ShieldAlert, Trash2, UserCheck, UserPlus } from 'lucide-react';
import { api } from './api';

export type AdminPage = 'overview' | 'orders' | 'shirts' | 'pricing' | 'payments' | 'settings' | 'users' | 'health';
export type AdminRecord = {
  username: string;
  role: 'superadmin' | 'admin';
  active: boolean;
  permissions: AdminPage[];
  telegramId: number | null;
  displayName: string | null;
  createdAt: string;
  updatedAt: string | null;
};

const PAGE_LABELS: { id: AdminPage; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'orders', label: 'Orders & Delivery' },
  { id: 'shirts', label: 'T-shirt designs' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'payments', label: 'Payment accounts' },
  { id: 'settings', label: 'Settings' },
  { id: 'users', label: 'Users' },
  { id: 'health', label: 'Backend Health' },
];

export default function AdminManager({
  currentUsername,
  onOwnershipTransferred,
}: {
  currentUsername: string;
  onOwnershipTransferred: () => void;
}) {
  const [admins, setAdmins] = useState<AdminRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Create admin + Telegram verification state
  const [newUsername, setNewUsername] = useState('');
  const [verifiedAccount, setVerifiedAccount] = useState<{
    telegramId: number;
    username: string;
    displayName: string;
  } | null>(null);
  const [confirmedVerify, setConfirmedVerify] = useState(false);
  const [newPermissions, setNewPermissions] = useState<AdminPage[]>(['orders']);
  const [oneTimeSecret, setOneTimeSecret] = useState<{
    username: string;
    password: string;
    label: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  // Edit permissions state
  const [editingAdmin, setEditingAdmin] = useState<AdminRecord | null>(null);
  const [editPermissions, setEditPermissions] = useState<AdminPage[]>([]);

  // Transfer ownership state
  const [transferTarget, setTransferTarget] = useState('');
  const [formerPermissions, setFormerPermissions] = useState<AdminPage[]>(['orders', 'users']);
  const [transferPassword, setTransferPassword] = useState('');
  const [transferConfirmChecked, setTransferConfirmChecked] = useState(false);

  const loadAdmins = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await api<{ admins: AdminRecord[] }>('/api/auth/admins');
      setAdmins(r.admins);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load administrators');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdmins();
  }, [loadAdmins]);

  function togglePerm(list: AdminPage[], setList: (v: AdminPage[]) => void, page: AdminPage) {
    setList(list.includes(page) ? list.filter((p) => p !== page) : [...list, page]);
  }

  async function verifyTelegram() {
    setBusy(true);
    setError('');
    setNotice('');
    setVerifiedAccount(null);
    setConfirmedVerify(false);
    try {
      const r = await api<{ verified: true; telegramId: number; username: string; displayName: string }>(
        `/api/auth/admins/verify-telegram?username=${encodeURIComponent(newUsername.trim())}`,
      );
      setVerifiedAccount({
        telegramId: r.telegramId,
        username: r.username,
        displayName: r.displayName,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Telegram verification failed');
    } finally {
      setBusy(false);
    }
  }

  async function createAdmin(e: React.FormEvent) {
    e.preventDefault();
    if (!verifiedAccount || !confirmedVerify) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await api<{ admin: AdminRecord; generatedPassword: string }>('/api/auth/admins', {
        method: 'POST',
        body: JSON.stringify({
          username: verifiedAccount.username,
          telegramId: verifiedAccount.telegramId,
          permissions: newPermissions,
          displayName: verifiedAccount.displayName,
        }),
      });
      setOneTimeSecret({
        username: r.admin.username,
        password: r.generatedPassword,
        label: 'New Administrator Password (shown once)',
      });
      setCopied(false);
      setNewUsername('');
      setVerifiedAccount(null);
      setConfirmedVerify(false);
      setNewPermissions(['orders']);
      setNotice(`Administrator @${r.admin.username} created.`);
      await loadAdmins();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create administrator');
    } finally {
      setBusy(false);
    }
  }

  async function savePermissions(e: React.FormEvent) {
    e.preventDefault();
    if (!editingAdmin) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/api/auth/admins/${encodeURIComponent(editingAdmin.username)}`, {
        method: 'PATCH',
        body: JSON.stringify({ permissions: editPermissions }),
      });
      setNotice(`Updated permissions for @${editingAdmin.username}.`);
      setEditingAdmin(null);
      await loadAdmins();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update permissions');
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(a: AdminRecord) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/api/auth/admins/${encodeURIComponent(a.username)}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !a.active }),
      });
      setNotice(`@${a.username} is now ${!a.active ? 'active' : 'disabled'}.`);
      await loadAdmins();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update status');
    } finally {
      setBusy(false);
    }
  }

  async function resetAdminPassword(a: AdminRecord) {
    if (!window.confirm(`Generate a new password for @${a.username}? Their current sessions will be signed out.`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await api<{ username: string; generatedPassword: string }>(
        `/api/auth/admins/${encodeURIComponent(a.username)}/reset-password`,
        { method: 'POST' },
      );
      setOneTimeSecret({
        username: r.username,
        password: r.generatedPassword,
        label: 'Regenerated Password (shown once)',
      });
      setCopied(false);
      setNotice(`Password regenerated for @${a.username}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reset password');
    } finally {
      setBusy(false);
    }
  }

  async function deleteAdmin(a: AdminRecord) {
    if (!window.confirm(`Permanently delete administrator @${a.username}?`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/api/auth/admins/${encodeURIComponent(a.username)}`, { method: 'DELETE' });
      setNotice(`Administrator @${a.username} deleted.`);
      await loadAdmins();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete administrator');
    } finally {
      setBusy(false);
    }
  }

  async function submitTransfer(e: React.FormEvent) {
    e.preventDefault();
    if (!transferTarget || !transferConfirmChecked) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/api/auth/superadmin/transfer', {
        method: 'POST',
        body: JSON.stringify({
          targetUsername: transferTarget,
          currentPassword: transferPassword,
          formerSuperadminPermissions: formerPermissions,
        }),
      });
      setTransferPassword('');
      setTransferTarget('');
      setTransferConfirmChecked(false);
      onOwnershipTransferred();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ownership transfer failed');
    } finally {
      setBusy(false);
    }
  }

  async function applyBotAvatar() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api('/api/admin/bot/profile-photo', { method: 'POST' });
      setNotice('Telegram confirmed the HUMSJ bot profile photo update.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update bot profile photo');
    } finally {
      setBusy(false);
    }
  }

  const eligibleTransferTargets = admins.filter(
    (a) =>
      a.role === 'admin' &&
      a.active &&
      a.username !== currentUsername &&
      typeof a.telegramId === 'number' &&
      a.telegramId > 0,
  );
  const selectedTargetRecord = eligibleTransferTargets.find((a) => a.username === transferTarget);

  return (
    <div className="stack-gap">
      {error && <div className="alert error"><span>{error}</span></div>}
      {notice && <div className="alert success"><span>{notice}</span></div>}

      {oneTimeSecret && (
        <div className="panel secret-banner">
          <div className="panel-head wrap-head">
            <div>
              <h3>{oneTimeSecret.label}</h3>
              <p className="muted">
                Copy and share this password securely with <strong>@{oneTimeSecret.username}</strong>. It will never be shown again.
              </p>
            </div>
            <button
              type="button"
              className="small-btn"
              onClick={() => setOneTimeSecret(null)}
            >
              Dismiss
            </button>
          </div>
          <div className="secret-box">
            <code className="mono-id">{oneTimeSecret.password}</code>
            <button
              type="button"
              className="primary"
              onClick={() => {
                void navigator.clipboard?.writeText(oneTimeSecret.password);
                setCopied(true);
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? 'Copied' : 'Copy password'}
            </button>
          </div>
        </div>
      )}

      <div className="two-col">
        <div className="panel">
          <div className="panel-head wrap-head">
            <div>
              <h2>Administrators</h2>
              <p className="muted">Manage page-level access, status, and credentials.</p>
            </div>
            <button type="button" className="small-btn" disabled={busy} onClick={() => void applyBotAvatar()}>
              Set HUMSJ Bot Avatar
            </button>
          </div>

          {loading ? (
            <p className="muted">Loading administrators…</p>
          ) : (
            <div className="account-list">
              {admins.map((a) => (
                <div className="account-row" key={a.username}>
                  <div className="account-icon">
                    <UserCheck size={19} />
                  </div>
                  <div className="grow">
                    <strong>
                      @{a.username}{' '}
                      <span className={`badge ${a.role === 'superadmin' ? 'confirmed' : 'awaiting_payment'}`}>
                        {a.role}
                      </span>{' '}
                      <span className={`badge ${a.active ? 'delivered' : 'rejected'}`}>
                        {a.active ? 'Active' : 'Disabled'}
                      </span>
                    </strong>
                    <small>
                      {a.displayName ? `${a.displayName} · ` : ''}
                      Telegram ID: {a.telegramId ?? 'Not linked'}
                    </small>
                    <small>
                      Pages: {a.role === 'superadmin' ? 'All pages (Super Admin)' : a.permissions.length ? a.permissions.join(', ') : 'None'}
                    </small>
                  </div>
                  {a.role !== 'superadmin' && (
                    <div className="row-actions">
                      <button
                        type="button"
                        className="small-btn"
                        disabled={busy}
                        onClick={() => {
                          setEditingAdmin(a);
                          setEditPermissions(a.permissions);
                        }}
                      >
                        Permissions
                      </button>
                      <button
                        type="button"
                        className="small-btn"
                        disabled={busy}
                        onClick={() => void toggleActive(a)}
                      >
                        {a.active ? 'Disable' : 'Reactivate'}
                      </button>
                      <button
                        type="button"
                        className="small-btn"
                        disabled={busy}
                        onClick={() => void resetAdminPassword(a)}
                      >
                        <KeyRound size={12} /> New password
                      </button>
                      <button
                        type="button"
                        className="small-btn danger"
                        disabled={busy}
                        onClick={() => void deleteAdmin(a)}
                      >
                        <Trash2 size={12} /> Delete
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {editingAdmin && (
            <form className="form-panel" style={{ marginTop: 18 }} onSubmit={savePermissions}>
              <h3>Edit permissions for @{editingAdmin.username}</h3>
              <div className="perm-grid">
                {PAGE_LABELS.map((p) => (
                  <label className="check-inline" key={p.id}>
                    <input
                      type="checkbox"
                      checked={editPermissions.includes(p.id)}
                      onChange={() => togglePerm(editPermissions, setEditPermissions, p.id)}
                    />
                    <span>{p.label}</span>
                  </label>
                ))}
              </div>
              <div className="btn-group">
                <button className="primary" disabled={busy || editPermissions.length === 0}>
                  Save permissions
                </button>
                <button type="button" className="small-btn" onClick={() => setEditingAdmin(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>

        <form className="panel form-panel" onSubmit={createAdmin}>
          <h3><UserPlus size={16} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />Add administrator</h3>
          <p className="muted">
            The user must send <code>/start</code> to the Telegram bot first so their Telegram account ID can be verified.
          </p>
          <label>
            Telegram username
            <div className="btn-group">
              <input
                value={newUsername}
                onChange={(e) => {
                  setNewUsername(e.target.value);
                  setVerifiedAccount(null);
                  setConfirmedVerify(false);
                }}
                placeholder="@username"
                required
              />
              <button
                type="button"
                className="small-btn"
                disabled={busy || !newUsername.trim()}
                onClick={() => void verifyTelegram()}
              >
                Verify Telegram
              </button>
            </div>
          </label>

          {verifiedAccount && (
            <div className="alert success" style={{ display: 'grid', gap: 8, marginBottom: 0 }}>
              <div>
                <strong>Verified Telegram Account</strong>
                <div>Username: @{verifiedAccount.username}</div>
                <div>Name: {verifiedAccount.displayName}</div>
                <div>Telegram ID: <code>{verifiedAccount.telegramId}</code></div>
              </div>
              <label className="check-inline" style={{ background: 'white' }}>
                <input
                  type="checkbox"
                  checked={confirmedVerify}
                  onChange={(e) => setConfirmedVerify(e.target.checked)}
                />
                <span>Confirm this is the correct Telegram account</span>
              </label>
            </div>
          )}

          <div>
            <span className="eyebrow" style={{ display: 'block', marginBottom: 8 }}>ALLOWED PAGES</span>
            <div className="perm-grid">
              {PAGE_LABELS.map((p) => (
                <label className="check-inline" key={p.id}>
                  <input
                    type="checkbox"
                    checked={newPermissions.includes(p.id)}
                    onChange={() => togglePerm(newPermissions, setNewPermissions, p.id)}
                  />
                  <span>{p.label}</span>
                </label>
              ))}
            </div>
          </div>

          <button
            className="primary"
            disabled={busy || !verifiedAccount || !confirmedVerify || newPermissions.length === 0}
          >
            Create administrator & generate password
          </button>
        </form>
      </div>

      <form className="panel form-panel" onSubmit={submitTransfer}>
        <div className="panel-head wrap-head" style={{ marginBottom: 4 }}>
          <div>
            <h3><ShieldAlert size={16} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />Transfer Superadmin Ownership</h3>
            <p className="muted">
              Atomically promotes one verified active administrator to Super Admin and demotes you to a regular administrator. Only one Super Admin can exist at any time.
            </p>
          </div>
        </div>

        <label>
          Select target administrator
          <select
            value={transferTarget}
            onChange={(e) => {
              setTransferTarget(e.target.value);
              setTransferConfirmChecked(false);
            }}
          >
            <option value="">Choose an active verified admin…</option>
            {eligibleTransferTargets.map((a) => (
              <option key={a.username} value={a.username}>
                @{a.username} — {a.displayName || 'Admin'} (ID: {a.telegramId})
              </option>
            ))}
          </select>
        </label>

        {selectedTargetRecord && (
          <div className="alert warning" style={{ display: 'block', marginBottom: 0 }}>
            <strong>Target Identity Review:</strong> @{selectedTargetRecord.username} ({selectedTargetRecord.displayName || 'Admin'}) · Telegram ID: <code>{selectedTargetRecord.telegramId}</code>
          </div>
        )}

        <div>
          <span className="eyebrow" style={{ display: 'block', marginBottom: 8 }}>
            PERMISSIONS YOU WILL KEEP AS REGULAR ADMIN
          </span>
          <div className="perm-grid">
            {PAGE_LABELS.map((p) => (
              <label className="check-inline" key={p.id}>
                <input
                  type="checkbox"
                  checked={formerPermissions.includes(p.id)}
                  onChange={() => togglePerm(formerPermissions, setFormerPermissions, p.id)}
                />
                <span>{p.label}</span>
              </label>
            ))}
          </div>
        </div>

        <label>
          Re-enter your current Super Admin password
          <input
            type="password"
            value={transferPassword}
            onChange={(e) => setTransferPassword(e.target.value)}
            autoComplete="current-password"
            placeholder="Current password"
            required
          />
        </label>

        <label className="check-inline">
          <input
            type="checkbox"
            checked={transferConfirmChecked}
            onChange={(e) => setTransferConfirmChecked(e.target.checked)}
          />
          <span>I confirm transferring Superadmin ownership and demoting my account atomically.</span>
        </label>

        <button
          type="submit"
          className="danger-solid"
          disabled={
            busy ||
            !transferTarget ||
            !transferPassword ||
            !transferConfirmChecked ||
            formerPermissions.length === 0
          }
        >
          Transfer Superadmin Ownership
        </button>
      </form>
    </div>
  );
}
