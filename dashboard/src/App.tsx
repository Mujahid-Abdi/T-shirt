import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Check,
  CircleDollarSign,
  ClipboardList,
  Download,
  HeartPulse,
  LogOut,
  Menu,
  Package,
  Pencil,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  Shirt,
  Tag,
  Trash2,
  Truck,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { ApiError, api, fetchBlob, setToken, token } from './api';
import AdminManager, { type AdminPage } from './AdminManager';
import PricingManager from './PricingManager';
import ShirtManager from './ShirtManager';

type Tab = AdminPage | 'admins' | 'reset';
type AdminInfo = {
  username: string;
  role: 'superadmin' | 'admin';
  permissions: AdminPage[];
  displayName?: string | null;
  telegramId?: number | null;
};
type Order = {
  id: string;
  telegramId: number;
  tshirtTypeId?: string;
  tshirtName?: string;
  tshirtOrder?: number;
  fullName: string;
  phone: string;
  nameOnShirt: string;
  numberOnShirt: number;
  campus: string;
  campusOther: string | null;
  size: string;
  status: string;
  deliveryStatus?: 'not_delivered' | 'delivered';
  paymentNotificationStatus?: 'pending' | 'sending' | 'sent' | 'failed';
  paymentNotificationAdmin?: string | null;
  paymentNotificationError?: string | null;
  deliveryNotificationStatus?: 'pending' | 'sending' | 'sent' | 'failed';
  deliveryNotificationAdmin?: string | null;
  deliveryNotificationError?: string | null;
  paymentSenderName: string;
  paymentMethod?: string;
  price?: number | null;
  rejectionReason?: string | null;
  createdAt: string;
};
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
type PaymentAccount = { id: string; method: string; accountNumber: string; holderName: string; active: boolean; order: number };
type ResetPreview = {
  users: number;
  orders: number;
  tshirtTypes: number;
  paymentAccounts: number;
  botSessions: number;
  settingsDocs: number;
  cloudinaryImages: number;
  cloudinaryConfigured: boolean;
};
type ResetReport = {
  deleted: {
    users: number;
    orders: number;
    tshirtTypes: number;
    paymentAccounts: number;
    botSessions: number;
    settingsCleared: boolean;
    cloudinaryImages: number;
  };
  errors: string[];
};
type HealthSnapshot = {
  status: 'healthy' | 'delayed' | 'unreachable' | 'unknown';
  stale: boolean;
  statusReason: string;
  lastSuccessfulCheck: string | null;
  lastFailedCheck: string | null;
  responseTimeMs: number | null;
  monitoringIntervalMinutes: number;
  delayToleranceMinutes: number;
  unreachableThresholdMinutes: number;
  backendUrl: string | null;
  consecutiveFailures: number;
  lastErrorCategory: string | null;
  tokenConfigured: boolean;
  recentHistory: Array<{
    checkedAt: string;
    ok: boolean;
    responseTimeMs: number;
    errorCategory: string | null;
  }>;
};

const baseTabs: { id: AdminPage; label: string; icon: typeof Activity }[] = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'orders', label: 'Orders & Delivery', icon: ClipboardList },
  { id: 'shirts', label: 'T-shirt designs', icon: Shirt },
  { id: 'pricing', label: 'Pricing', icon: Tag },
  { id: 'payments', label: 'Payment accounts', icon: CircleDollarSign },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'users', label: 'Users', icon: Users },
  { id: 'health', label: 'Backend Health', icon: HeartPulse },
];

const money = (v: number | null | undefined) => (v == null ? '—' : `${v.toLocaleString()} ETB`);

function Login({ onLogin }: { onLogin: (admin: AdminInfo | null) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ token: string; admin?: AdminInfo }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setToken(r.token);
      onLogin(r.admin ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <img className="brand-logo" src="/branding/humsj-logo.webp" alt="HUMSJ Logo" />
        </div>
        <p className="eyebrow">HARAMAYA UNIVERSITY MUSLIM STUDENTS JEMA’A</p>
        <h1>HUMSJ Admin Workspace</h1>
        <p className="muted">Sign in to manage T-shirt registrations, deliveries, and payments.</p>
        {error && <div className="alert error">{error}</div>}
        <label>
          Telegram username
          <input value={username} onChange={e => setUsername(e.target.value)} placeholder="username" autoComplete="username" required />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Your password" autoComplete="current-password" required />
        </label>
        <button className="primary full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}

export default function App() {
  const [logged, setLogged] = useState(Boolean(token()));
  const [admin, setAdmin] = useState<AdminInfo | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');

  const [stats, setStats] = useState<{
    totals?: { orders: number; shirts: number; users: number };
    ordersByStatus?: Record<string, number>;
    deliveryByStatus?: Record<string, number>;
    deliveryStats?: { eligibleNotDelivered: number; delivered: number; totalConfirmed: number };
  } | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [filter, setFilter] = useState('all');
  const [deliveryFilter, setDeliveryFilter] = useState('all');
  const [shirtFilter, setShirtFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [shirts, setShirts] = useState<ShirtType[]>([]);
  const [payments, setPayments] = useState<PaymentAccount[]>([]);
  const [settings, setSettings] = useState<{
    registrationOpen: boolean;
    oneOrderPerUser: boolean;
    allowPaymentAfterDeadline: boolean;
    showSuperAdminAsSupport: boolean;
    deadline: string | null;
    price: number | null;
    limits: { nameMaxLength: number; numberMin: number; numberMax: number };
  } | null>(null);
  const [users, setUsers] = useState<Array<{ id: string; fullName?: string; firstName?: string; lastName?: string; phone?: string; telegramId: number; telegramUsername?: string }>>([]);

  const [newPayment, setNewPayment] = useState({ method: '', accountNumber: '', holderName: '', order: '0' });
  const [selectedProof, setSelectedProof] = useState<string | null>(null);
  const [proofSrc, setProofSrc] = useState('');

  const [rejectTarget, setRejectTarget] = useState<Order | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const [editOrderTarget, setEditOrderTarget] = useState<Order | null>(null);
  const [editShirtName, setEditShirtName] = useState('');
  const [editShirtNumber, setEditShirtNumber] = useState('');
  const [editShirtSize, setEditShirtSize] = useState('M');
  const [editOrderConfirmed, setEditOrderConfirmed] = useState(false);

  const [bulkPreview, setBulkPreview] = useState<{ eligibleOrders: number; uniqueCustomers: number } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Order | null>(null);
  const [clearAllPreview, setClearAllPreview] = useState<{ totalOrders: number; inProgress: boolean } | null>(null);
  const [clearAllPhrase, setClearAllPhrase] = useState('');
  const [clearAllBusy, setClearAllBusy] = useState(false);
  const [clearAllReport, setClearAllReport] = useState<{ deletedOrders: number; errors: string[] } | null>(null);

  const [pdfStatus, setPdfStatus] = useState('confirmed');
  const [pdfDelivery, setPdfDelivery] = useState('all');
  const [pdfSelectedShirts, setPdfSelectedShirts] = useState<string[]>([]);
  const [pdfIncludePhone, setPdfIncludePhone] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);

  const [resetPreview, setResetPreview] = useState<ResetPreview | null>(null);
  const [resetPhrase, setResetPhrase] = useState('');
  const [resetReport, setResetReport] = useState<ResetReport | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [healthData, setHealthData] = useState<HealthSnapshot | null>(null);

  useEffect(() => {
    if (!logged) {
      setAdmin(null);
      return;
    }
    void api<{ admin: AdminInfo }>('/api/auth/me')
      .then(r => setAdmin(r.admin))
      .catch(() => {
        setToken(null);
        setLogged(false);
      });
  }, [logged]);

  const tabs = useMemo(() => {
    if (!admin) return [];
    const allowed = admin.role === 'superadmin'
      ? baseTabs
      : baseTabs.filter(item => admin.permissions.includes(item.id));
    if (admin.role === 'superadmin') {
      return [
        ...allowed,
        { id: 'admins' as Tab, label: 'Admin Management', icon: UserCog },
        { id: 'reset' as Tab, label: 'System Reset', icon: ShieldAlert },
      ];
    }
    return allowed;
  }, [admin]);

  useEffect(() => {
    if (tabs.length > 0 && !tabs.some(t => t.id === tab)) {
      setTab(tabs[0].id);
    }
  }, [tabs, tab]);

  const load = useCallback(async () => {
    if (!logged || !admin) return;
    if (tabs.length > 0 && !tabs.some(t => t.id === tab)) return;
    setError('');
    setLoadingData(true);
    try {
      if (tab === 'overview') {
        setStats(await api('/api/admin/dashboard'));
      }
      if (tab === 'orders') {
        const params = new URLSearchParams();
        if (filter !== 'all') params.set('status', filter);
        if (deliveryFilter !== 'all') params.set('deliveryStatus', deliveryFilter);
        if (shirtFilter !== 'all') params.set('tshirtTypeId', shirtFilter);
        if (searchQuery.trim()) params.set('search', searchQuery.trim());
        const q = params.toString() ? `?${params.toString()}` : '';
        const [ordersRes, shirtsRes] = await Promise.all([
          api<{ orders: Order[]; totalMatched?: number }>(`/api/admin/orders${q}`),
          api<{ tshirtTypes: ShirtType[] }>('/api/admin/tshirt-types'),
        ]);
        setOrders(ordersRes.orders);
        setTotalMatched(ordersRes.totalMatched ?? ordersRes.orders.length);
        setShirts(shirtsRes.tshirtTypes);
      }
      if (tab === 'shirts') {
        const r = await api<{ tshirtTypes: ShirtType[] }>('/api/admin/tshirt-types');
        setShirts(r.tshirtTypes);
      }
      if (tab === 'payments') {
        const r = await api<{ paymentAccounts: PaymentAccount[] }>('/api/admin/payment-accounts');
        setPayments(r.paymentAccounts);
      }
      if (tab === 'settings') {
        const r = await api<{ settings: typeof settings }>('/api/admin/settings');
        setSettings(r.settings);
      }
      if (tab === 'users') {
        const r = await api<{ users: typeof users }>('/api/admin/users');
        setUsers(r.users);
      }
      if (tab === 'health') {
        const r = await api<{ health: HealthSnapshot }>('/api/admin/monitor/health');
        setHealthData(r.health);
      }
      if (tab === 'reset' && admin.role === 'superadmin') {
        const r = await api<{ preview: ResetPreview }>('/api/admin/system/reset/preview');
        setResetPreview(r.preview);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load data');
    } finally {
      setLoadingData(false);
    }
  }, [logged, admin, tabs, tab, filter, deliveryFilter, shirtFilter, searchQuery, refresh]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!logged || !admin || tab !== 'health') return;
    const timer = window.setInterval(() => {
      void api<{ health: HealthSnapshot }>('/api/admin/monitor/health')
        .then(r => setHealthData(r.health))
        .catch(() => {});
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [logged, admin, tab]);

  useEffect(() => {
    if (!selectedProof) {
      setProofSrc('');
      return;
    }
    let active = true;
    let objectUrl = '';
    void fetchBlob(`/api/admin/orders/${selectedProof}/payment-proof`)
      .then(blob => {
        objectUrl = URL.createObjectURL(blob);
        if (active) setProofSrc(objectUrl);
      })
      .catch(e => setError(e instanceof Error ? e.message : 'Could not load receipt'));
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [selectedProof]);

  async function act(path: string, method: string, body?: unknown, successMessage?: string) {
    setBusyId(path);
    setError('');
    setNotice('');
    try {
      const res = await api<Record<string, unknown>>(path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (successMessage) setNotice(successMessage);
      setRefresh(v => v + 1);
      return res;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed');
      return null;
    } finally {
      setBusyId('');
    }
  }

  async function confirmOrder(orderId: string) {
    const res = await act(`/api/admin/orders/${orderId}/review`, 'PATCH', { action: 'confirm' });
    const order = res?.order as Order | undefined;
    if (order) {
      if (order.paymentNotificationStatus === 'sent') {
        setNotice(`Payment confirmed for #${order.id} and customer notified on Telegram.`);
      } else {
        setNotice(`Payment confirmed for #${order.id}, but Telegram notification failed (${order.paymentNotificationError || 'unknown error'}). You can retry notification.`);
      }
    }
  }

  async function submitReject(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectTarget) return;
    const res = await act(
      `/api/admin/orders/${rejectTarget.id}/review`,
      'PATCH',
      { action: 'reject', reason: rejectReason.trim() },
      `Order #${rejectTarget.id} rejected.`,
    );
    if (res) {
      setRejectTarget(null);
      setRejectReason('');
    }
  }

  function startEditOrder(o: Order) {
    setEditOrderTarget(o);
    setEditShirtName(o.nameOnShirt);
    setEditShirtNumber(String(o.numberOnShirt));
    setEditShirtSize(o.size);
    setEditOrderConfirmed(false);
  }

  async function submitEditOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!editOrderTarget || !editOrderConfirmed) return;
    const res = await act(
      `/api/admin/orders/${editOrderTarget.id}/details`,
      'PATCH',
      {
        nameOnShirt: editShirtName,
        numberOnShirt: Number(editShirtNumber),
        size: editShirtSize,
      },
      `Order #${editOrderTarget.id} T-shirt details updated.`,
    );
    if (res) {
      setEditOrderTarget(null);
      setEditOrderConfirmed(false);
    }
  }

  async function updateDelivery(order: Order, deliveryStatus: 'delivered' | 'not_delivered') {
    const res = await act(`/api/admin/orders/${order.id}/delivery`, 'PATCH', { deliveryStatus });
    const updated = res?.order as Order | undefined;
    if (updated) {
      if (deliveryStatus === 'delivered') {
        setNotice(
          updated.deliveryNotificationStatus === 'sent'
            ? `Order #${order.id} marked as delivered and customer notified.`
            : `Order #${order.id} marked as delivered, but Telegram notification failed (${updated.deliveryNotificationError || 'unknown error'}). You can retry.`,
        );
      } else {
        setNotice(`Order #${order.id} marked as not delivered.`);
      }
    }
  }

  async function openBulkPreview() {
    setError('');
    setNotice('');
    try {
      const preview = await api<{ eligibleOrders: number; uniqueCustomers: number }>('/api/admin/orders/bulk-delivery/preview');
      setBulkPreview(preview);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load bulk delivery preview');
    }
  }

  async function runBulkDelivery() {
    setBulkBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await api<{ updatedOrders: number; uniqueCustomers: number; sent: number; failed: number; skipped: number }>(
        '/api/admin/orders/bulk-delivery',
        { method: 'POST' },
      );
      setBulkPreview(null);
      setNotice(
        `Bulk delivery complete: ${r.updatedOrders} orders marked delivered across ${r.uniqueCustomers} customers — ${r.sent} notifications sent, ${r.failed} failed, ${r.skipped} skipped.`,
      );
      setRefresh(v => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Bulk delivery failed');
    } finally {
      setBulkBusy(false);
    }
  }

  async function confirmDeleteOrder() {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    const ok = await act(`/api/admin/orders/${id}`, 'DELETE', undefined, `Order #${id} was deleted.`);
    if (ok) {
      setDeleteTarget(null);
    }
  }

  async function openClearAllModal() {
    setError('');
    setNotice('');
    setClearAllReport(null);
    setClearAllPhrase('');
    try {
      const preview = await api<{ totalOrders: number; inProgress: boolean }>('/api/admin/orders/clear-all/preview');
      setClearAllPreview(preview);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load order deletion preview');
    }
  }

  async function runClearAllOrders(e: React.FormEvent) {
    e.preventDefault();
    setClearAllBusy(true);
    setError('');
    setNotice('');
    setClearAllReport(null);
    try {
      const res = await api<{ ok: boolean; report: { deletedOrders: number; errors: string[] } }>(
        '/api/admin/orders/clear-all',
        {
          method: 'POST',
          body: JSON.stringify({ confirmation: clearAllPhrase }),
        },
      );
      setClearAllReport(res.report);
      setClearAllPhrase('');
      setClearAllPreview({ totalOrders: 0, inProgress: false });
      setNotice(`Cleared ${res.report.deletedOrders} order(s). Users, T-shirt designs, pricing, and settings were preserved.`);
      setRefresh(v => v + 1);
    } catch (e) {
      if (e instanceof ApiError && e.data.report && typeof e.data.report === 'object') {
        setClearAllReport(e.data.report as { deletedOrders: number; errors: string[] });
      }
      setError(e instanceof Error ? e.message : 'Clear all orders failed');
      setRefresh(v => v + 1);
    } finally {
      setClearAllBusy(false);
    }
  }

  async function exportPdf(mode: 'download' | 'print', overrideShirtIds?: string[]) {
    setPdfBusy(true);
    setError('');
    try {
      const ids = overrideShirtIds ?? pdfSelectedShirts;
      const params = new URLSearchParams({
        includePhone: String(pdfIncludePhone),
        status: pdfStatus,
        deliveryStatus: pdfDelivery,
      });
      if (ids.length === 1) {
        params.set('tshirtTypeId', ids[0]);
      } else if (ids.length > 1) {
        params.set('tshirtTypeIds', ids.join(','));
      } else {
        params.set('tshirtTypeId', 'all');
      }
      const blob = await fetchBlob(`/api/admin/orders/export-pdf?${params.toString()}`);
      const url = URL.createObjectURL(blob);
      if (mode === 'download') {
        const a = document.createElement('a');
        a.href = url;
        a.download = `humsj-orders-${new Date().toISOString().slice(0, 10)}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } else {
        let revoked = false;
        const revoke = () => {
          if (revoked) return;
          revoked = true;
          URL.revokeObjectURL(url);
        };
        const win = window.open(url, '_blank');
        if (!win) {
          revoke();
          throw new Error('Popup blocked. Please allow popups or use Download PDF.');
        }
        win.addEventListener('pagehide', revoke, { once: true });
        win.addEventListener('afterprint', () => setTimeout(revoke, 1000), { once: true });
        win.addEventListener('load', () => {
          try { win.print(); } catch { /* browser PDF viewer handles print */ }
          setTimeout(revoke, 60_000);
        }, { once: true });
        setTimeout(revoke, 120_000);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'PDF export failed');
    } finally {
      setPdfBusy(false);
    }
  }

  async function runSystemReset(e: React.FormEvent) {
    e.preventDefault();
    setResetBusy(true);
    setError('');
    setNotice('');
    setResetReport(null);
    try {
      const res = await api<{ ok: boolean; report: ResetReport }>('/api/admin/system/reset', {
        method: 'POST',
        body: JSON.stringify({ confirmation: resetPhrase }),
      });
      setResetReport(res.report);
      setResetPhrase('');
      setNotice('System reset completed. All registration-cycle data and app design images were cleared.');
      setRefresh(v => v + 1);
    } catch (e) {
      if (e instanceof ApiError && e.data.report && typeof e.data.report === 'object') {
        setResetReport(e.data.report as ResetReport);
      }
      setError(e instanceof Error ? e.message : 'System reset failed');
      setRefresh(v => v + 1);
    } finally {
      setResetBusy(false);
    }
  }

  const sortedShirts = useMemo(
    () => [...shirts].sort((a, b) => (a.order !== b.order ? a.order - b.order : a.name.localeCompare(b.name))),
    [shirts],
  );

  const groupedOrders = useMemo(() => {
    const groups: Array<{ key: string; shirtId: string | null; title: string; displayOrder: number | null; items: Order[] }> = [];
    const byKey = new Map<string, typeof groups[number]>();
    for (const o of orders) {
      const shirt = o.tshirtTypeId ? shirts.find(s => s.id === o.tshirtTypeId) : undefined;
      const key = shirt ? shirt.id : '__other__';
      let g = byKey.get(key);
      if (!g) {
        g = {
          key,
          shirtId: shirt ? shirt.id : null,
          title: shirt ? shirt.name : o.tshirtName || 'Other / Unlisted Design',
          displayOrder: shirt ? shirt.order : null,
          items: [],
        };
        byKey.set(key, g);
        groups.push(g);
      }
      g.items.push(o);
    }
    return groups;
  }, [orders, shirts]);

  if (!logged) {
    return <Login onLogin={(a) => { setAdmin(a); setLogged(true); }} />;
  }

  if (!admin) {
    return (
      <main className="login-wrap">
        <div className="login-card" style={{ textAlign: 'center' }}>
          <img className="brand-logo" src="/branding/humsj-logo.webp" alt="HUMSJ Logo" />
          <p className="muted" style={{ marginTop: 12 }}>Loading HUMSJ workspace…</p>
        </div>
      </main>
    );
  }

  return (
    <div className="app-shell">
      {mobileOpen && <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />}
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
        <div className="side-brand">
          <img className="brand-logo-sm" src="/branding/humsj-logo.webp" alt="HUMSJ Logo" />
          <div>
            <strong>HUMSJ Tees</strong>
            <small>ADMIN CONSOLE</small>
          </div>
          <button type="button" className="icon-btn mobile-close" aria-label="Close navigation" onClick={() => setMobileOpen(false)}>
            <X size={18} />
          </button>
        </div>
        <div className="side-label">WORKSPACE</div>
        <nav>
          {tabs.map(item => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${tab === item.id ? 'active' : ''}`}
              onClick={() => { setTab(item.id); setMobileOpen(false); }}
            >
              <item.icon size={18} />
              <span>{item.label}</span>
              {tab === item.id && <span className="nav-dot" />}
            </button>
          ))}
        </nav>
        <div className="side-bottom">
          <div className="admin-chip">
            <div className="avatar">{(admin.username[0] ?? 'A').toUpperCase()}</div>
            <div className="grow">
              <strong>@{admin.username}</strong>
              <small>{admin.role === 'superadmin' ? 'Super Admin' : 'Administrator'}</small>
            </div>
          </div>
          <button type="button" className="nav-item logout" onClick={() => { setToken(null); setLogged(false); }}>
            <LogOut size={18} />Sign out
          </button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button type="button" className="icon-btn mobile-menu" aria-label="Open navigation" onClick={() => setMobileOpen(v => !v)}>
            <Menu size={20} />
          </button>
          <div className="grow">
            <p className="eyebrow">HUMSJ T-SHIRT SYSTEM</p>
            <h1>{tabs.find(t => t.id === tab)?.label ?? 'Dashboard'}</h1>
          </div>
          <button type="button" className="refresh-btn" onClick={() => setRefresh(v => v + 1)}>
            <RefreshCw size={16} /> <span>Refresh</span>
          </button>
        </header>

        <section className="content">
          {error && (
            <div className="alert error">
              <span>{error}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setError('')}><X size={16} /></button>
            </div>
          )}
          {notice && (
            <div className="alert success">
              <span>{notice}</span>
              <button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')}><X size={16} /></button>
            </div>
          )}

          {tab === 'overview' && (
            <>
              <div className="welcome-row">
                <div>
                  <h2>HUMSJ Registration Overview</h2>
                  <p className="muted">A live snapshot of T-shirt orders, deliveries, and activity.</p>
                </div>
                <span className="live-pill"><i />Connected to API</span>
              </div>
              <div className="stat-grid">
                {[
                  { label: 'Total orders', value: stats?.totals?.orders ?? '—', icon: ClipboardList },
                  { label: 'T-shirt designs', value: stats?.totals?.shirts ?? '—', icon: Package },
                  { label: 'Registered users', value: stats?.totals?.users ?? '—', icon: Users },
                  { label: 'Pending delivery (approved)', value: stats?.deliveryStats?.eligibleNotDelivered ?? '—', icon: Truck },
                  { label: 'Delivered orders', value: stats?.deliveryStats?.delivered ?? '—', icon: Check },
                ].map(x => (
                  <div className="stat-card" key={x.label}>
                    <div className="stat-icon"><x.icon size={19} /></div>
                    <p>{x.label}</p>
                    <strong>{x.value}</strong>
                  </div>
                ))}
              </div>
              <div className="panel">
                <div className="panel-head">
                  <div>
                    <h3>Order payment status</h3>
                    <p className="muted">Current order distribution</p>
                  </div>
                  {tabs.some(t => t.id === 'orders') && (
                    <button type="button" className="text-btn" onClick={() => setTab('orders')}>View orders →</button>
                  )}
                </div>
                <div className="status-grid">
                  {Object.entries(stats?.ordersByStatus ?? {}).map(([k, v]) => (
                    <div className="status-item" key={k}>
                      <span className={`status-dot ${k}`} />
                      <span>{k.replaceAll('_', ' ')}</span>
                      <b>{String(v)}</b>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === 'orders' && (
            <>
              <div className="panel">
                <div className="panel-head wrap-head">
                  <div>
                    <h2>Export & Print Production PDF</h2>
                    <p className="muted">
                      Export all designs grouped by display order, select specific designs, or download each design separately.
                    </p>
                  </div>
                </div>
                <div className="toolbar-grid">
                  <label>
                    Payment status
                    <select value={pdfStatus} onChange={e => setPdfStatus(e.target.value)}>
                      <option value="confirmed">Confirmed (Recommended)</option>
                      <option value="all">All payment statuses</option>
                      <option value="awaiting_confirmation">Awaiting confirmation</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </label>
                  <label>
                    Delivery status
                    <select value={pdfDelivery} onChange={e => setPdfDelivery(e.target.value)}>
                      <option value="all">All delivery statuses</option>
                      <option value="not_delivered">Not delivered</option>
                      <option value="delivered">Delivered</option>
                    </select>
                  </label>
                  <label className="check-inline">
                    <input type="checkbox" checked={pdfIncludePhone} onChange={e => setPdfIncludePhone(e.target.checked)} />
                    <span>Include phone numbers</span>
                  </label>
                  <div className="btn-group">
                    <button type="button" className="primary" disabled={pdfBusy} onClick={() => void exportPdf('download')}>
                      <Download size={15} /> {pdfBusy ? 'Generating…' : 'Download PDF'}
                    </button>
                    <button type="button" className="small-btn" disabled={pdfBusy} onClick={() => void exportPdf('print')}>
                      <Printer size={15} /> Print PDF
                    </button>
                  </div>
                </div>

                {sortedShirts.length > 0 && (
                  <div style={{ marginTop: 14 }}>
                    <span className="eyebrow" style={{ display: 'block', marginBottom: 8 }}>
                      SELECT T-SHIRT DESIGNS FOR COMBINED PDF (LEAVE UNCHECKED FOR ALL IN DISPLAY ORDER) OR DOWNLOAD SEPARATELY
                    </span>
                    <div className="perm-grid">
                      {sortedShirts.map(s => {
                        const checked = pdfSelectedShirts.includes(s.id);
                        return (
                          <div className="design-export-chip" key={s.id}>
                            <label className="check-inline" style={{ border: 0, padding: 0, minHeight: 'auto' }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setPdfSelectedShirts(
                                    checked
                                      ? pdfSelectedShirts.filter(id => id !== s.id)
                                      : [...pdfSelectedShirts, s.id],
                                  )
                                }
                              />
                              <span>#{s.order} {s.name}</span>
                            </label>
                            <button
                              type="button"
                              className="small-btn"
                              disabled={pdfBusy}
                              onClick={() => void exportPdf('download', [s.id])}
                              title={`Download ${s.name} PDF`}
                            >
                              <Download size={12} /> PDF
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="panel">
                <div className="panel-head wrap-head">
                  <div>
                    <h2>Orders & Delivery ({totalMatched})</h2>
                    <p className="muted">Organized by T-shirt display order. Search by Order ID or phone number.</p>
                  </div>
                  <div className="filter-bar">
                    <form
                      className="search-box"
                      onSubmit={e => {
                        e.preventDefault();
                        setSearchQuery(searchInput);
                      }}
                    >
                      <input
                        aria-label="Search by Order ID or phone number"
                        value={searchInput}
                        onChange={e => setSearchInput(e.target.value)}
                        placeholder="Search Order ID or phone…"
                      />
                      <button type="submit" className="small-btn" aria-label="Search">
                        <Search size={13} />
                      </button>
                      {(searchInput || searchQuery) && (
                        <button
                          type="button"
                          className="small-btn"
                          onClick={() => {
                            setSearchInput('');
                            setSearchQuery('');
                          }}
                        >
                          Clear
                        </button>
                      )}
                    </form>
                    <select aria-label="Filter by T-shirt design" value={shirtFilter} onChange={e => setShirtFilter(e.target.value)}>
                      <option value="all">All designs</option>
                      {sortedShirts.map(s => (
                        <option key={s.id} value={s.id}>#{s.order} {s.name}</option>
                      ))}
                    </select>
                    <select aria-label="Filter by payment status" value={filter} onChange={e => setFilter(e.target.value)}>
                      <option value="all">All payment statuses</option>
                      <option value="awaiting_confirmation">Awaiting confirmation</option>
                      <option value="confirmed">Confirmed</option>
                      <option value="rejected">Rejected</option>
                      <option value="awaiting_payment">Awaiting payment</option>
                    </select>
                    <select aria-label="Filter by delivery status" value={deliveryFilter} onChange={e => setDeliveryFilter(e.target.value)}>
                      <option value="all">All delivery statuses</option>
                      <option value="not_delivered">Not delivered</option>
                      <option value="delivered">Delivered</option>
                    </select>
                    <button type="button" className="primary" onClick={() => void openBulkPreview()}>
                      <Truck size={15} /> Mark All Eligible Delivered & Notify
                    </button>
                    {admin.role === 'superadmin' && (
                      <button type="button" className="small-btn danger" onClick={() => void openClearAllModal()}>
                        <Trash2 size={14} /> Clear All Orders
                      </button>
                    )}
                  </div>
                </div>

                {loadingData && orders.length === 0 ? (
                  <div className="empty-state">
                    <img className="brand-logo-sm" src="/branding/humsj-logo.webp" alt="HUMSJ Logo" />
                    <p className="muted">Loading orders…</p>
                  </div>
                ) : groupedOrders.length === 0 ? (
                  <div className="empty-state">
                    <img className="brand-logo-sm" src="/branding/humsj-logo.webp" alt="HUMSJ Logo" />
                    <p className="empty" style={{ padding: 10 }}>
                      {searchQuery
                        ? `No orders matched "${searchQuery}" with the active filters.`
                        : 'No orders found for this filter.'}
                    </p>
                  </div>
                ) : (
                  <div className="stack-gap">
                    {groupedOrders.map(group => (
                      <div className="order-group" key={group.key}>
                        <div className="group-header">
                          <div>
                            <strong>
                              {group.displayOrder != null ? `Display Order #${group.displayOrder} — ` : ''}
                              {group.title}
                            </strong>
                            <small className="muted">{group.items.length} {group.items.length === 1 ? 'order' : 'orders'}</small>
                          </div>
                          {group.shirtId && (
                            <button
                              type="button"
                              className="small-btn"
                              disabled={pdfBusy}
                              onClick={() => void exportPdf('download', [group.shirtId!])}
                            >
                              <Download size={12} /> Export {group.title} PDF
                            </button>
                          )}
                        </div>
                        <div className="table-wrap">
                          <table>
                            <thead>
                              <tr>
                                <th>Customer & Order ID</th>
                                <th>T-shirt Details</th>
                                <th>Campus</th>
                                <th>Payment</th>
                                <th>Status & Notify</th>
                                <th>Delivery</th>
                                <th>Actions</th>
                              </tr>
                            </thead>
                            <tbody>
                              {group.items.map(o => {
                                const isDelivered = o.deliveryStatus === 'delivered';
                                return (
                                  <tr key={o.id}>
                                    <td>
                                      <strong>{o.fullName}</strong>
                                      <small>{o.phone}</small>
                                      <small>Telegram ID: {o.telegramId}</small>
                                      <small className="mono-id">#{o.id}</small>
                                    </td>
                                    <td>
                                      <strong>{o.nameOnShirt}</strong>
                                      <small>#{o.numberOnShirt} · {o.size}</small>
                                    </td>
                                    <td>{o.campus === 'Other' ? o.campusOther : o.campus}</td>
                                    <td>
                                      {o.paymentMethod || '—'}
                                      <small>{o.paymentSenderName}</small>
                                      <small>{o.price != null ? money(o.price) : 'No historical price'}</small>
                                    </td>
                                    <td>
                                      <span className={`badge ${o.status}`}>{o.status.replaceAll('_', ' ')}</span>
                                      {o.status === 'confirmed' && (
                                        <div className="notify-line">
                                          <small>
                                            Notify: {o.paymentNotificationStatus === 'sent' ? 'Sent' : o.paymentNotificationStatus === 'sending' ? 'Sending' : o.paymentNotificationStatus === 'failed' ? 'Failed' : 'Pending'}
                                            {o.paymentNotificationAdmin ? ` (${o.paymentNotificationAdmin})` : ''}
                                          </small>
                                          {o.paymentNotificationStatus !== 'sent' && (
                                            <button
                                              type="button"
                                              className="small-btn"
                                              disabled={!!busyId}
                                              onClick={() => void act(`/api/admin/orders/${o.id}/retry-payment-notification`, 'POST', undefined, `Payment notification retried for #${o.id}.`)}
                                            >
                                              <Send size={12} /> Retry
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </td>
                                    <td>
                                      <span className={`badge ${isDelivered ? 'delivered' : 'not_delivered'}`}>
                                        {isDelivered ? 'Delivered' : 'Not Delivered'}
                                      </span>
                                      {isDelivered && (
                                        <div className="notify-line">
                                          <small>
                                            Notify: {o.deliveryNotificationStatus === 'sent' ? 'Sent' : o.deliveryNotificationStatus === 'sending' ? 'Sending' : o.deliveryNotificationStatus === 'failed' ? 'Failed' : 'Pending'}
                                            {o.deliveryNotificationAdmin ? ` (${o.deliveryNotificationAdmin})` : ''}
                                          </small>
                                          {o.deliveryNotificationStatus !== 'sent' && (
                                            <button
                                              type="button"
                                              className="small-btn"
                                              disabled={!!busyId}
                                              onClick={() => void act(`/api/admin/orders/${o.id}/retry-delivery-notification`, 'POST', undefined, `Delivery notification retried for #${o.id}.`)}
                                            >
                                              <Send size={12} /> Retry
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </td>
                                    <td>
                                      <div className="action-row">
                                        <button type="button" className="small-btn" onClick={() => setSelectedProof(o.id)}>Receipt</button>
                                        <button type="button" className="small-btn" onClick={() => startEditOrder(o)}>
                                          <Pencil size={12} /> Edit Order
                                        </button>
                                        {o.status === 'awaiting_confirmation' && (
                                          <>
                                            <button
                                              type="button"
                                              className="small-btn success"
                                              disabled={!!busyId}
                                              aria-label={`Confirm ${o.fullName}`}
                                              onClick={() => void confirmOrder(o.id)}
                                            >
                                              <Check size={14} /> Confirm
                                            </button>
                                            <button
                                              type="button"
                                              className="small-btn danger"
                                              disabled={!!busyId}
                                              aria-label={`Reject ${o.fullName}`}
                                              onClick={() => { setRejectTarget(o); setRejectReason(''); }}
                                            >
                                              <X size={14} /> Reject
                                            </button>
                                          </>
                                        )}
                                        {o.status === 'confirmed' && !isDelivered && (
                                          <button
                                            type="button"
                                            className="small-btn success"
                                            disabled={!!busyId}
                                            onClick={() => void updateDelivery(o, 'delivered')}
                                          >
                                            <Truck size={13} /> Mark Delivered
                                          </button>
                                        )}
                                        {o.status === 'confirmed' && isDelivered && (
                                          <button
                                            type="button"
                                            className="small-btn"
                                            disabled={!!busyId}
                                            onClick={() => void updateDelivery(o, 'not_delivered')}
                                          >
                                            <RotateCcw size={13} /> Revert
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          className="small-btn danger"
                                          disabled={!!busyId}
                                          onClick={() => setDeleteTarget(o)}
                                        >
                                          <Trash2 size={12} /> Delete
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'shirts' && <ShirtManager shirts={shirts} onChanged={() => setRefresh(v => v + 1)} />}

          {tab === 'pricing' && <PricingManager onChanged={() => setRefresh(v => v + 1)} />}

          {tab === 'payments' && (
            <div className="two-col">
              <div className="panel">
                <div className="panel-head">
                  <div>
                    <h2>Payment accounts</h2>
                    <p className="muted">Accounts offered during Telegram checkout.</p>
                  </div>
                </div>
                <div className="account-list">
                  {payments.map(p => (
                    <div className="account-row" key={p.id}>
                      <div className="account-icon"><CircleDollarSign size={20} /></div>
                      <div className="grow">
                        <strong>{p.method}</strong>
                        <small>{p.accountNumber}</small>
                        <small>{p.holderName} · {p.active ? 'Active' : 'Inactive'}</small>
                      </div>
                      <div className="row-actions">
                        <button type="button" className="small-btn" onClick={() => void act(`/api/admin/payment-accounts/${p.id}`, 'PATCH', { active: !p.active })}>
                          {p.active ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          className="small-btn"
                          onClick={() => {
                            const accountNumber = prompt('Account number', p.accountNumber);
                            if (accountNumber === null) return;
                            const holderName = prompt('Account holder', p.holderName);
                            if (holderName === null) return;
                            void act(`/api/admin/payment-accounts/${p.id}`, 'PATCH', { accountNumber, holderName });
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="small-btn danger"
                          onClick={() => {
                            if (confirm(`Delete ${p.method} account?`)) void act(`/api/admin/payment-accounts/${p.id}`, 'DELETE');
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                  {payments.length === 0 && <p className="empty">No payment accounts configured.</p>}
                </div>
              </div>
              <form
                className="panel form-panel"
                onSubmit={e => {
                  e.preventDefault();
                  void act('/api/admin/payment-accounts', 'POST', { ...newPayment, order: Number(newPayment.order), active: true });
                  setNewPayment({ method: '', accountNumber: '', holderName: '', order: '0' });
                }}
              >
                <h3>Add payment account</h3>
                <label>Method<input required placeholder="CBE, Telebirr…" value={newPayment.method} onChange={e => setNewPayment({ ...newPayment, method: e.target.value })} /></label>
                <label>Account number<input required value={newPayment.accountNumber} onChange={e => setNewPayment({ ...newPayment, accountNumber: e.target.value })} /></label>
                <label>Account holder<input required value={newPayment.holderName} onChange={e => setNewPayment({ ...newPayment, holderName: e.target.value })} /></label>
                <label>Display order<input type="number" min="0" value={newPayment.order} onChange={e => setNewPayment({ ...newPayment, order: e.target.value })} /></label>
                <button className="primary">Save account</button>
              </form>
            </div>
          )}

          {tab === 'settings' && settings && (
            <form className="panel settings-form" onSubmit={e => { e.preventDefault(); void act('/api/admin/settings', 'PATCH', settings, 'Settings saved.'); }}>
              <div className="panel-head">
                <div>
                  <h2>Registration settings</h2>
                  <p className="muted">Control registration availability, pricing, and shirt text limits.</p>
                </div>
              </div>
              <div className="settings-grid">
                <label className="toggle-line">
                  <span><b>Registration open</b><small>Allow new users to start registration.</small></span>
                  <input type="checkbox" checked={settings.registrationOpen} onChange={e => setSettings({ ...settings, registrationOpen: e.target.checked })} />
                </label>
                <label className="toggle-line">
                  <span><b>One order per user (legacy setting)</b><small>Repeat ordering via Order Another remains enabled.</small></span>
                  <input type="checkbox" checked={settings.oneOrderPerUser} onChange={e => setSettings({ ...settings, oneOrderPerUser: e.target.checked })} />
                </label>
                <label className="toggle-line">
                  <span><b>Allow payment after deadline</b><small>Existing registrations can still submit proof.</small></span>
                  <input type="checkbox" checked={settings.allowPaymentAfterDeadline} onChange={e => setSettings({ ...settings, allowPaymentAfterDeadline: e.target.checked })} />
                </label>
                <label className="toggle-line">
                  <span><b>Show Super Admin as support</b><small>Support contact visibility in bot (reserved).</small></span>
                  <input type="checkbox" checked={settings.showSuperAdminAsSupport} onChange={e => setSettings({ ...settings, showSuperAdminAsSupport: e.target.checked })} />
                </label>
                <label>
                  Deadline (ISO date/time)
                  <input type="datetime-local" value={settings.deadline ? new Date(settings.deadline).toISOString().slice(0, 16) : ''} onChange={e => setSettings({ ...settings, deadline: e.target.value ? new Date(e.target.value).toISOString() : null })} />
                </label>
                <label>
                  Default price (ETB)
                  <input type="number" min="0" value={settings.price ?? ''} onChange={e => setSettings({ ...settings, price: e.target.value === '' ? null : Number(e.target.value) })} />
                </label>
                <label>
                  Maximum name length
                  <input type="number" min="1" max="30" value={settings.limits.nameMaxLength} onChange={e => setSettings({ ...settings, limits: { ...settings.limits, nameMaxLength: Number(e.target.value) } })} />
                </label>
                <label>
                  Minimum shirt number
                  <input type="number" min="0" value={settings.limits.numberMin} onChange={e => setSettings({ ...settings, limits: { ...settings.limits, numberMin: Number(e.target.value) } })} />
                </label>
                <label>
                  Maximum shirt number
                  <input type="number" min="0" value={settings.limits.numberMax} onChange={e => setSettings({ ...settings, limits: { ...settings.limits, numberMax: Number(e.target.value) } })} />
                </label>
              </div>
              <button className="primary">Save settings</button>
            </form>
          )}

          {tab === 'users' && (
            <div className="panel">
              <div className="panel-head">
                <div>
                  <h2>Registered users</h2>
                  <p className="muted">Telegram accounts that have placed orders.</p>
                </div>
              </div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Name</th><th>Phone</th><th>Telegram ID</th><th>Username</th></tr></thead>
                  <tbody>
                    {users.map(u => (
                      <tr key={u.id}>
                        <td><strong>{u.fullName || [u.firstName, u.lastName].filter(Boolean).join(' ') || '—'}</strong></td>
                        <td>{u.phone || '—'}</td>
                        <td>{u.telegramId}</td>
                        <td>{u.telegramUsername ? `@${u.telegramUsername}` : '—'}</td>
                      </tr>
                    ))}
                    {!users.length && <tr><td colSpan={4} className="empty">No registered users yet.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'admins' && admin.role === 'superadmin' && (
            <AdminManager
              currentUsername={admin.username}
              onOwnershipTransferred={() => {
                setToken(null);
                setLogged(false);
              }}
            />
          )}

          {tab === 'health' && (
            <div className="stack-gap">
              {!healthData ? (
                <div className="panel empty-state">
                  <img className="brand-logo-sm" src="/branding/humsj-logo.webp" alt="HUMSJ Logo" />
                  <p className="muted">Loading backend health telemetry…</p>
                </div>
              ) : (
                <>
                  <div className="panel">
                    <div className="panel-head wrap-head">
                      <div>
                        <h2>Backend Health Monitor</h2>
                        <p className="muted">{healthData.statusReason}</p>
                      </div>
                      <span className={`badge health-${healthData.status}`}>
                        {healthData.status === 'unknown'
                          ? 'Awaiting first heartbeat'
                          : healthData.stale
                            ? `${healthData.status} (stale)`
                            : healthData.status}
                      </span>
                    </div>

                    {!healthData.tokenConfigured && (
                      <div className="alert warning">
                        <span>
                          <strong>Heartbeat token not configured:</strong> Set <code>HEALTH_CHECK_TOKEN</code> on the backend and <code>HUMSJ_HEALTH_CHECK_TOKEN</code> in GitHub Actions Secrets to enable external heartbeat monitoring.
                        </span>
                      </div>
                    )}

                    <div className="stat-grid">
                      <div className="stat-card">
                        <p>Last successful check</p>
                        <strong className="health-val">
                          {healthData.lastSuccessfulCheck
                            ? new Date(healthData.lastSuccessfulCheck).toLocaleString()
                            : 'Never'}
                        </strong>
                      </div>
                      <div className="stat-card">
                        <p>Last failed check</p>
                        <strong className="health-val">
                          {healthData.lastFailedCheck
                            ? new Date(healthData.lastFailedCheck).toLocaleString()
                            : 'None'}
                        </strong>
                      </div>
                      <div className="stat-card">
                        <p>Last response time</p>
                        <strong className="health-val">
                          {healthData.responseTimeMs != null ? `${healthData.responseTimeMs} ms` : '—'}
                        </strong>
                      </div>
                      <div className="stat-card">
                        <p>Consecutive failures</p>
                        <strong className="health-val">{healthData.consecutiveFailures}</strong>
                      </div>
                      <div className="stat-card">
                        <p>Monitoring interval</p>
                        <strong className="health-val">Every {healthData.monitoringIntervalMinutes} min</strong>
                        <small className="muted">
                          Delayed &gt; {healthData.monitoringIntervalMinutes + healthData.delayToleranceMinutes}m · Unreachable &gt; {healthData.unreachableThresholdMinutes}m
                        </small>
                      </div>
                    </div>

                    <div className="health-meta">
                      <div>
                        <span className="eyebrow">BACKEND URL</span>
                        <div className="mono-id">{healthData.backendUrl || 'Not configured (set BACKEND_PUBLIC_URL)'}</div>
                      </div>
                      <div>
                        <span className="eyebrow">LAST ERROR CATEGORY</span>
                        <div className="mono-id">{healthData.lastErrorCategory || 'None'}</div>
                      </div>
                    </div>
                  </div>

                  <div className="panel">
                    <div className="panel-head wrap-head">
                      <div>
                        <h3>Recent monitoring history</h3>
                        <p className="muted">Polls automatically every 30 seconds while this page is open.</p>
                      </div>
                    </div>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Checked at</th>
                            <th>Result</th>
                            <th>Response time</th>
                            <th>Error category</th>
                          </tr>
                        </thead>
                        <tbody>
                          {healthData.recentHistory.map((item, idx) => (
                            <tr key={`${item.checkedAt}-${idx}`}>
                              <td>{new Date(item.checkedAt).toLocaleString()}</td>
                              <td>
                                <span className={`badge ${item.ok ? 'confirmed' : 'rejected'}`}>
                                  {item.ok ? 'Success' : 'Failed'}
                                </span>
                              </td>
                              <td>{item.responseTimeMs} ms</td>
                              <td className="mono-id">{item.errorCategory || '—'}</td>
                            </tr>
                          ))}
                          {healthData.recentHistory.length === 0 && (
                            <tr>
                              <td colSpan={4} className="empty">No heartbeat checks recorded yet.</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'reset' && admin.role === 'superadmin' && (
            <div className="panel reset-panel">
              <div className="panel-head wrap-head">
                <div>
                  <h2>System Reset / New Registration Cycle</h2>
                  <p className="muted">
                    Permanently clear customer orders, registrations, T-shirt designs, payment accounts, sessions, cycle settings, and app-owned Cloudinary design images.
                  </p>
                </div>
                <button type="button" className="small-btn" onClick={() => setRefresh(v => v + 1)}>
                  <RefreshCw size={14} /> Refresh preview
                </button>
              </div>

              <div className="alert warning">
                <span>
                  <strong>Preserved automatically:</strong> Admin accounts and credentials, environment variables, Telegram bot token, Firebase configuration, and unrelated Cloudinary folders.
                </span>
              </div>

              {resetPreview && (
                <div className="reset-preview-grid">
                  {[
                    { label: 'User records', value: resetPreview.users },
                    { label: 'Customer orders', value: resetPreview.orders },
                    { label: 'T-shirt designs', value: resetPreview.tshirtTypes },
                    { label: 'Payment accounts', value: resetPreview.paymentAccounts },
                    { label: 'Bot sessions', value: resetPreview.botSessions },
                    { label: 'Cycle settings docs', value: resetPreview.settingsDocs },
                    { label: 'App Cloudinary images', value: resetPreview.cloudinaryImages },
                  ].map(item => (
                    <div className="status-item" key={item.label}>
                      <span>{item.label}</span>
                      <b>{item.value}</b>
                    </div>
                  ))}
                </div>
              )}

              <form className="form-panel" style={{ marginTop: 18, maxWidth: 460 }} onSubmit={runSystemReset}>
                <label>
                  Type <code>RESET TSHIRT SYSTEM</code> to confirm permanent deletion
                  <input
                    value={resetPhrase}
                    onChange={e => setResetPhrase(e.target.value)}
                    placeholder="RESET TSHIRT SYSTEM"
                    autoComplete="off"
                    required
                  />
                </label>
                <button
                  type="submit"
                  className="danger-solid"
                  disabled={resetBusy || resetPhrase.trim() !== 'RESET TSHIRT SYSTEM'}
                >
                  {resetBusy ? 'Resetting system…' : 'Confirm System Reset'}
                </button>
              </form>

              {resetReport && (
                <div className="panel" style={{ marginTop: 18 }}>
                  <h3>{resetReport.errors.length > 0 ? 'Partial Reset Report (Completed with Errors)' : 'Deletion Report'}</h3>
                  <p className="muted" style={{ marginBottom: resetReport.errors.length > 0 ? 12 : 0 }}>
                    <strong>Completed deletions:</strong> Users: {resetReport.deleted.users} · Orders: {resetReport.deleted.orders} · Designs: {resetReport.deleted.tshirtTypes} · Payment accounts: {resetReport.deleted.paymentAccounts} · Sessions: {resetReport.deleted.botSessions} · Settings cleared: {resetReport.deleted.settingsCleared ? 'Yes' : 'No'} · Cloudinary images: {resetReport.deleted.cloudinaryImages}
                  </p>
                  {resetReport.errors.length > 0 && (
                    <div className="alert error" style={{ display: 'block', marginBottom: 0 }}>
                      <strong>Failed operations (no automatic retry was performed):</strong>
                      <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                        {resetReport.errors.map((errMsg, idx) => (
                          <li key={idx}>{errMsg}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      {selectedProof && (
        <div className="modal-backdrop" onClick={() => setSelectedProof(null)}>
          <div className="proof-modal" onClick={e => e.stopPropagation()}>
            <div className="panel-head">
              <h3>Payment receipt</h3>
              <button type="button" className="icon-btn" aria-label="Close receipt" onClick={() => setSelectedProof(null)}><X size={18} /></button>
            </div>
            {proofSrc ? <img src={proofSrc} alt="Payment receipt" /> : <p className="muted">Loading receipt…</p>}
            <small className="muted">This image is loaded through the authenticated admin API.</small>
          </div>
        </div>
      )}

      {rejectTarget && (
        <div className="modal-backdrop" onClick={() => setRejectTarget(null)}>
          <form className="proof-modal form-panel" onClick={e => e.stopPropagation()} onSubmit={submitReject}>
            <div className="panel-head">
              <h3>Reject order #{rejectTarget.id}</h3>
              <button type="button" className="icon-btn" aria-label="Close rejection dialog" onClick={() => setRejectTarget(null)}><X size={18} /></button>
            </div>
            <label>
              Reason for rejection (optional)
              <input value={rejectReason} onChange={e => setRejectReason(e.target.value)} placeholder="e.g. Receipt unclear or amount mismatch" maxLength={300} />
            </label>
            <div className="btn-group">
              <button type="submit" className="danger-solid" disabled={!!busyId}>Reject order</button>
              <button type="button" className="small-btn" onClick={() => setRejectTarget(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}

      {editOrderTarget && (
        <div className="modal-backdrop" onClick={() => setEditOrderTarget(null)}>
          <form className="proof-modal form-panel" onClick={e => e.stopPropagation()} onSubmit={submitEditOrder}>
            <div className="panel-head">
              <h3>Edit T-shirt details (#{editOrderTarget.id})</h3>
              <button type="button" className="icon-btn" aria-label="Close edit order dialog" onClick={() => setEditOrderTarget(null)}><X size={18} /></button>
            </div>
            <p className="muted">
              Only the printed name, shirt number, and size can be edited. Customer info, payment status, and delivery status remain unchanged.
            </p>
            <label>
              Name on T-shirt
              <input
                required
                value={editShirtName}
                onChange={e => { setEditShirtName(e.target.value); setEditOrderConfirmed(false); }}
              />
            </label>
            <label>
              Number on T-shirt
              <input
                type="number"
                min="0"
                required
                value={editShirtNumber}
                onChange={e => { setEditShirtNumber(e.target.value); setEditOrderConfirmed(false); }}
              />
            </label>
            <label>
              Size
              <select
                value={editShirtSize}
                onChange={e => { setEditShirtSize(e.target.value); setEditOrderConfirmed(false); }}
              >
                <option value="M">M</option>
                <option value="L">L</option>
                <option value="XL">XL</option>
                <option value="XXL">XXL</option>
              </select>
            </label>
            <label className="check-inline">
              <input
                type="checkbox"
                checked={editOrderConfirmed}
                onChange={e => setEditOrderConfirmed(e.target.checked)}
              />
              <span>Confirm updating these T-shirt details (recorded in audit log)</span>
            </label>
            <div className="btn-group">
              <button type="submit" className="primary" disabled={!!busyId || !editOrderConfirmed}>
                Save T-shirt details
              </button>
              <button type="button" className="small-btn" onClick={() => setEditOrderTarget(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}

      {bulkPreview && (
        <div className="modal-backdrop" onClick={() => !bulkBusy && setBulkPreview(null)}>
          <div className="proof-modal form-panel" onClick={e => e.stopPropagation()}>
            <div className="panel-head">
              <h3>Bulk Delivery Confirmation</h3>
              <button type="button" className="icon-btn" aria-label="Close bulk delivery dialog" disabled={bulkBusy} onClick={() => setBulkPreview(null)}><X size={18} /></button>
            </div>
            <p className="muted">
              This will mark <strong>{bulkPreview.eligibleOrders}</strong> payment-approved order(s) as Delivered and send <strong>1</strong> Telegram notification to each of <strong>{bulkPreview.uniqueCustomers}</strong> unique customer(s).
            </p>
            <div className="btn-group">
              <button type="button" className="primary" disabled={bulkBusy || bulkPreview.eligibleOrders === 0} onClick={() => void runBulkDelivery()}>
                {bulkBusy ? 'Delivering & Notifying…' : 'Confirm Bulk Delivery'}
              </button>
              <button type="button" className="small-btn" disabled={bulkBusy} onClick={() => setBulkPreview(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="modal-backdrop" onClick={() => !busyId && setDeleteTarget(null)}>
          <div className="proof-modal form-panel" onClick={e => e.stopPropagation()}>
            <div className="panel-head">
              <h3>Delete Order #{deleteTarget.id}?</h3>
              <button type="button" className="icon-btn" aria-label="Close delete confirmation" disabled={!!busyId} onClick={() => setDeleteTarget(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="alert warning">
              <span>
                Only this order record will be permanently deleted. Customer profile, T-shirt designs, pricing, and system settings remain untouched. No Telegram notification is sent.
              </span>
            </div>
            <p className="muted">
              <strong>Order ID:</strong> <span className="mono-id">#{deleteTarget.id}</span><br />
              <strong>Customer:</strong> {deleteTarget.fullName} ({deleteTarget.phone})<br />
              <strong>T-shirt:</strong> {deleteTarget.tshirtName || '—'} · {deleteTarget.nameOnShirt} (#{deleteTarget.numberOnShirt}, {deleteTarget.size})<br />
              <strong>Saved price:</strong> {deleteTarget.price != null ? money(deleteTarget.price) : 'No historical price'}
            </p>
            <div className="btn-group">
              <button type="button" className="danger-solid" disabled={!!busyId} onClick={() => void confirmDeleteOrder()}>
                {busyId ? 'Deleting…' : 'Delete Order'}
              </button>
              <button type="button" className="small-btn" disabled={!!busyId} onClick={() => setDeleteTarget(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {clearAllPreview && admin.role === 'superadmin' && (
        <div className="modal-backdrop" onClick={() => !clearAllBusy && setClearAllPreview(null)}>
          <form className="proof-modal form-panel" onClick={e => e.stopPropagation()} onSubmit={runClearAllOrders}>
            <div className="panel-head">
              <h3>Clear All Orders (Superadmin Only)</h3>
              <button type="button" className="icon-btn" aria-label="Close clear all orders dialog" disabled={clearAllBusy} onClick={() => setClearAllPreview(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="alert warning">
              <span>
                <strong>Warning:</strong> This permanently deletes <strong>{clearAllPreview.totalOrders}</strong> order(s) from the orders collection. Users, admins, T-shirt types, pricing, payment accounts, settings, sessions, health logs, and Cloudinary images will NOT be deleted, and no Telegram messages will be sent.
              </span>
            </div>
            {clearAllPreview.inProgress && (
              <div className="alert error">
                <span>Another Clear All Orders operation is currently running.</span>
              </div>
            )}
            <label>
              Type <code>DELETE ALL ORDERS</code> to confirm
              <input
                value={clearAllPhrase}
                onChange={e => setClearAllPhrase(e.target.value)}
                placeholder="DELETE ALL ORDERS"
                autoComplete="off"
                required
              />
            </label>
            {clearAllReport && (
              <div className={`alert ${clearAllReport.errors.length > 0 ? 'error' : 'success'}`} style={{ display: 'block' }}>
                <div><strong>Deleted orders:</strong> {clearAllReport.deletedOrders}</div>
                {clearAllReport.errors.length > 0 && (
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                    {clearAllReport.errors.map((errMsg, idx) => <li key={idx}>{errMsg}</li>)}
                  </ul>
                )}
              </div>
            )}
            <div className="btn-group">
              <button
                type="submit"
                className="danger-solid"
                disabled={clearAllBusy || clearAllPreview.inProgress || clearAllPhrase.trim() !== 'DELETE ALL ORDERS'}
              >
                {clearAllBusy ? 'Deleting all orders…' : 'Confirm Clear All Orders'}
              </button>
              <button type="button" className="small-btn" disabled={clearAllBusy} onClick={() => setClearAllPreview(null)}>
                Close
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
