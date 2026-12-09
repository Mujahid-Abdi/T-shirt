import type { PricingMode, Settings, TshirtType } from './types.js';

export const MIN_PRICE_ETB = 1;
export const MAX_PRICE_ETB = 100_000;

export type PriceValidationResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

/**
 * Validate and normalize a monetary price in ETB to at most 2 decimal places
 * to avoid floating-point drift. Rejects <= 0, NaN, Infinity, or out-of-range values.
 */
export function validatePositivePrice(raw: unknown): PriceValidationResult {
  const num = typeof raw === 'string' && raw.trim() !== '' ? Number(raw.trim()) : raw;
  if (typeof num !== 'number' || !Number.isFinite(num)) {
    return { ok: false, error: 'Price must be a valid finite number.' };
  }
  const rounded = Math.round(num * 100) / 100;
  if (rounded < MIN_PRICE_ETB || rounded > MAX_PRICE_ETB) {
    return {
      ok: false,
      error: `Price must be between ${MIN_PRICE_ETB} and ${MAX_PRICE_ETB.toLocaleString()} ETB.`,
    };
  }
  return { ok: true, value: rounded };
}

export function resolvePricingMode(
  shirt: Pick<TshirtType, 'pricingMode' | 'price'>,
): PricingMode {
  if (shirt.pricingMode === 'custom' || shirt.pricingMode === 'default') {
    return shirt.pricingMode;
  }
  return shirt.price == null ? 'default' : 'custom';
}

export function getEffectiveShirtPrice(
  shirt: Pick<TshirtType, 'pricingMode' | 'price'>,
  globalDefaultPrice: number | null | undefined,
): number | null {
  const mode = resolvePricingMode(shirt);
  if (mode === 'custom' && typeof shirt.price === 'number' && Number.isFinite(shirt.price)) {
    return Math.round(shirt.price * 100) / 100;
  }
  if (typeof globalDefaultPrice === 'number' && Number.isFinite(globalDefaultPrice)) {
    return Math.round(globalDefaultPrice * 100) / 100;
  }
  return null;
}

export function withComputedPricing<T extends Pick<TshirtType, 'pricingMode' | 'price'>>(
  shirt: T,
  settings: Pick<Settings, 'price'>,
): T & { pricingMode: PricingMode; effectivePrice: number | null } {
  const pricingMode = resolvePricingMode(shirt);
  return {
    ...shirt,
    pricingMode,
    effectivePrice: getEffectiveShirtPrice(shirt, settings.price),
  };
}
