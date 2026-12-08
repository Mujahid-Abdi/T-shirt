import type { Settings } from './types.js';

export const DEFAULT_SETTINGS: Settings = {
  deadline: null,
  registrationOpen: true,
  oneOrderPerUser: true,
  allowPaymentAfterDeadline: true,
  limits: { nameMaxLength: 12, numberMin: 0, numberMax: 99 },
  price: null,
  showSuperAdminAsSupport: true,
};

/** True if the deadline exists and has passed. */
export function isDeadlinePassed(settings: Settings, now: Date = new Date()): boolean {
  if (!settings.deadline) return false;
  const deadline = new Date(settings.deadline);
  if (Number.isNaN(deadline.getTime())) return false;
  return now.getTime() > deadline.getTime();
}

/** Can a NEW registration be started right now? */
export function isRegistrationOpen(settings: Settings, now: Date = new Date()): boolean {
  return settings.registrationOpen && !isDeadlinePassed(settings, now);
}

/**
 * Can an order that was already started upload (or re-upload) payment proof right now?
 * If registration was switched off manually, started orders may still pay unless the
 * deadline has passed and the admin disallowed late payment.
 */
export function canUploadPayment(settings: Settings, now: Date = new Date()): boolean {
  if (!isDeadlinePassed(settings, now)) return true;
  return settings.allowPaymentAfterDeadline;
}
