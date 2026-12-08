import { describe, expect, it } from 'vitest';
import { ORDER_STATUSES } from '../src/shared/constants.js';
import { DEFAULT_SETTINGS, canUploadPayment, isRegistrationOpen } from '../src/shared/settings.js';
import {
  assertTransition,
  canTransition,
  InvalidTransitionError,
  isReviewable,
} from '../src/shared/status.js';

describe('order status transitions', () => {
  it('allows the normal happy path', () => {
    expect(canTransition('draft', 'awaiting_payment')).toBe(true);
    expect(canTransition('awaiting_payment', 'awaiting_confirmation')).toBe(true);
    expect(canTransition('awaiting_confirmation', 'confirmed')).toBe(true);
  });
  it('allows reject and resubmission', () => {
    expect(canTransition('awaiting_confirmation', 'rejected')).toBe(true);
    expect(canTransition('rejected', 'awaiting_confirmation')).toBe(true);
    expect(canTransition('rejected', 'awaiting_payment')).toBe(true);
  });
  it('confirmed is final', () => {
    for (const to of ORDER_STATUSES) expect(canTransition('confirmed', to)).toBe(false);
  });
  it('blocks skipping steps and self-transitions', () => {
    expect(canTransition('draft', 'confirmed')).toBe(false);
    expect(canTransition('awaiting_payment', 'confirmed')).toBe(false);
    expect(canTransition('awaiting_confirmation', 'awaiting_confirmation')).toBe(false);
  });
  it('assertTransition throws a typed error', () => {
    expect(() => assertTransition('draft', 'confirmed')).toThrow(InvalidTransitionError);
    expect(() => assertTransition('draft', 'awaiting_payment')).not.toThrow();
  });
  it('only awaiting_confirmation is reviewable', () => {
    expect(ORDER_STATUSES.filter(isReviewable)).toEqual(['awaiting_confirmation']);
  });
});

describe('registration deadline rules', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const past = '2026-12-01T00:00:00Z';
  const future = '2026-12-20T00:00:00Z';

  it('is open with no deadline', () => {
    expect(isRegistrationOpen(DEFAULT_SETTINGS, now)).toBe(true);
  });
  it('closes after the deadline or when switched off', () => {
    expect(isRegistrationOpen({ ...DEFAULT_SETTINGS, deadline: future }, now)).toBe(true);
    expect(isRegistrationOpen({ ...DEFAULT_SETTINGS, deadline: past }, now)).toBe(false);
    expect(isRegistrationOpen({ ...DEFAULT_SETTINGS, registrationOpen: false }, now)).toBe(false);
  });
  it('late payment follows the setting', () => {
    const late = { ...DEFAULT_SETTINGS, deadline: past };
    expect(canUploadPayment({ ...late, allowPaymentAfterDeadline: true }, now)).toBe(true);
    expect(canUploadPayment({ ...late, allowPaymentAfterDeadline: false }, now)).toBe(false);
    expect(
      canUploadPayment(
        { ...DEFAULT_SETTINGS, deadline: future, allowPaymentAfterDeadline: false },
        now,
      ),
    ).toBe(true);
  });
});
