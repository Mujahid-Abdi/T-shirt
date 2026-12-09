/** Fixed lists and Firestore collection names shared by bot, API and scripts. */

export const COLLECTIONS = {
  users: 'users',
  orders: 'orders',
  tshirtTypes: 'tshirtTypes',
  paymentAccounts: 'paymentAccounts',
  admins: 'admins',
  settings: 'settings',
  botSessions: 'botSessions',
  telegramDirectory: 'telegramDirectory',
  systemMeta: 'systemMeta',
  auditLogs: 'auditLogs',
} as const;

/** The single settings document lives at settings/main */
export const SETTINGS_DOC_ID = 'main';

/** Single authoritative superadmin reference document lives at systemMeta/superadmin */
export const SUPERADMIN_META_DOC_ID = 'superadmin';

/** Dedicated Firestore health monitor document lives at systemMeta/healthMonitor */
export const HEALTH_MONITOR_DOC_ID = 'healthMonitor';

export const ADMIN_PAGES = ['overview', 'orders', 'shirts', 'pricing', 'payments', 'settings', 'users', 'health'] as const;
export type AdminPage = (typeof ADMIN_PAGES)[number];

export const SIZES = ['M', 'L', 'XL', 'XXL'] as const;
export type Size = (typeof SIZES)[number];

export const CAMPUSES = ['Main Campus', 'Ganda J', 'Station', 'Health Campus', 'Other'] as const;
export type Campus = (typeof CAMPUSES)[number];

export const ORDER_STATUSES = [
  'draft',
  'awaiting_payment',
  'awaiting_confirmation',
  'confirmed',
  'rejected',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const DELIVERY_STATUSES = ['not_delivered', 'delivered'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const ADMIN_ROLES = ['superadmin', 'admin'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const TIMEZONE = 'Africa/Addis_Ababa';
