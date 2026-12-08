import type { OrderStatus } from './constants.js';

/**
 * Allowed order status transitions.
 *
 *  draft ──confirm summary──▶ awaiting_payment ──screenshot──▶ awaiting_confirmation
 *                                   ▲                              │          │
 *                                   │                         confirm      reject
 *                                   │                              ▼          ▼
 *                                   │                         confirmed    rejected
 *                                   └──────── user restarts payment ──────────┤
 *  rejected ──new screenshot──▶ awaiting_confirmation  (also allowed)         │
 *
 * `confirmed` is final.
 */
const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  draft: ['awaiting_payment'],
  awaiting_payment: ['awaiting_confirmation'],
  awaiting_confirmation: ['confirmed', 'rejected'],
  rejected: ['awaiting_payment', 'awaiting_confirmation'],
  confirmed: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: OrderStatus,
    public readonly to: OrderStatus,
  ) {
    super(`Invalid order status transition: ${from} -> ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

/** Throws InvalidTransitionError if the move is not allowed. */
export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}

/** Orders that an admin can act on (confirm / reject). */
export function isReviewable(status: OrderStatus): boolean {
  return status === 'awaiting_confirmation';
}
