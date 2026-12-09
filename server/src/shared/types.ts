import type { AdminPage, AdminRole, DeliveryStatus, OrderStatus, Size } from './constants.js';

/** Admin-configurable limits for the text printed on the T-shirt. */
export interface ShirtLimits {
  nameMaxLength: number;
  numberMin: number;
  numberMax: number;
}

/** Document: settings/main */
export interface Settings {
  /** ISO string (UTC) or null for no deadline. The dashboard shows it in Africa/Addis_Ababa. */
  deadline: string | null;
  registrationOpen: boolean;
  oneOrderPerUser: boolean;
  /** Orders started before the deadline may still upload payment proof afterwards. */
  allowPaymentAfterDeadline: boolean;
  limits: ShirtLimits;
  /** Default price used when a T-shirt type has no price of its own. null = no price shown. */
  price: number | null;
  showSuperAdminAsSupport: boolean;
}

/** Document: admins/{username} (username is lowercase, no @) */
export interface Admin {
  username: string;
  passwordHash: string;
  role: AdminRole;
  active: boolean;
  permissions?: AdminPage[];
  telegramId?: number | null;
  displayName?: string | null;
  tokenVersion?: number;
  createdAt: string;
  updatedAt?: string;
}

/** Document: orders/{id} */
export interface Order {
  id: string;
  telegramId: number;
  tshirtTypeId: string;
  size: Size;
  fullName: string;
  phone: string;
  nameOnShirt: string;
  numberOnShirt: number;
  campus: string;
  campusOther: string | null;
  paymentSenderName: string;
  paymentScreenshotUrl: string | null;
  status: OrderStatus;
  rejectionReason: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  deliveryStatus?: DeliveryStatus;
  deliveryStatusUpdatedAt?: string | null;
  deliveryStatusUpdatedBy?: string | null;
  paymentNotificationStatus?: 'pending' | 'sending' | 'sent' | 'failed';
  paymentNotificationSentAt?: string | null;
  paymentNotificationSendingAt?: string | null;
  paymentNotificationAdmin?: string | null;
  paymentNotificationError?: string | null;
  deliveryNotificationStatus?: 'pending' | 'sending' | 'sent' | 'failed';
  deliveryNotificationSentAt?: string | null;
  deliveryNotificationSendingAt?: string | null;
  deliveryNotificationAdmin?: string | null;
  deliveryNotificationError?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Document: paymentAccounts/{id} */
export interface PaymentAccount {
  id: string;
  method: string;
  accountNumber: string;
  holderName: string;
  active: boolean;
  order: number;
}

export type PricingMode = 'default' | 'custom';

/** Document: tshirtTypes/{id} */
export interface TshirtType {
  id: string;
  name: string;
  imageUrl: string;
  price: number | null;
  pricingMode?: PricingMode;
  active: boolean;
  order: number;
}
