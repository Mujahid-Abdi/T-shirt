const BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000';
export function token() { return localStorage.getItem('tshirt_admin_token') || ''; }
export function setToken(value: string | null) { if (value) localStorage.setItem('tshirt_admin_token', value); else localStorage.removeItem('tshirt_admin_token'); }
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly data: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Content-Type', 'application/json');
  if (token()) headers.set('Authorization', `Bearer ${token()}`);
  const response = await fetch(`${BASE}${path}`, { ...options, headers });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const msg = typeof body.error === 'string' ? body.error : `Request failed (${response.status})`;
    throw new ApiError(msg, response.status, body);
  }
  if (response.headers.get('content-type')?.includes('application/json')) return response.json();
  return response as T;
}
export function proofUrl(orderId: string) { return `${BASE}/api/admin/orders/${orderId}/payment-proof`; }

export async function fetchBlob(path: string): Promise<Blob> {
  const headers = new Headers();
  if (token()) headers.set('Authorization', `Bearer ${token()}`);
  const response = await fetch(`${BASE}${path}`, { headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${response.status})`);
  }
  return response.blob();
}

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
