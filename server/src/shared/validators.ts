import type { ShirtLimits } from './types.js';

/**
 * Input validators used by BOTH the Telegram bot and the REST API.
 * Each returns { ok: true, value } or { ok: false, error } where `error` is a
 * stable code. The bot maps codes to texts in locales/en.ts (no user-facing text here).
 */
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (error: string): Result<never> => ({ ok: false, error });

// eslint-disable-next-line no-control-regex
const INVISIBLE_CHARS = /[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

/** Trim, collapse whitespace, strip control/zero-width characters. */
export function sanitizeText(input: string): string {
  return input.normalize('NFC').replace(INVISIBLE_CHARS, '').replace(/\s+/g, ' ').trim();
}

/** Letters (any script, incl. Ethiopic) + single spaces/hyphens/apostrophes. */
const NAME_PATTERN = /^[\p{L}\p{M}]+(?:[ '’-][\p{L}\p{M}]+)*$/u;
/** Letters and spaces only (printed on the T-shirt). */
const SHIRT_NAME_PATTERN = /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u;

/** Full name: letters only, 3-60 chars. */
export function validateFullName(input: string): Result<string> {
  const value = sanitizeText(input);
  if (value.length < 3 || value.length > 60) return fail('FULL_NAME_LENGTH');
  if (!NAME_PATTERN.test(value)) return fail('FULL_NAME_CHARS');
  return ok(value);
}

/** Payment sender name: same rules as the full name. */
export function validatePaymentSenderName(input: string): Result<string> {
  const r = validateFullName(input);
  return r.ok ? r : fail(r.error.replace('FULL_NAME', 'SENDER_NAME'));
}

/** Name printed on the T-shirt: letters/spaces, 1..max chars, stored UPPERCASE. */
export function validateShirtName(input: string, limits: Pick<ShirtLimits, 'nameMaxLength'>) {
  const value = sanitizeText(input);
  if (value.length < 1 || value.length > limits.nameMaxLength) return fail('SHIRT_NAME_LENGTH');
  if (!SHIRT_NAME_PATTERN.test(value)) return fail('SHIRT_NAME_CHARS');
  return ok(value.toLocaleUpperCase('en-US'));
}

/** Number printed on the T-shirt: digits only, within [numberMin, numberMax]. */
export function validateShirtNumber(
  input: string,
  limits: Pick<ShirtLimits, 'numberMin' | 'numberMax'>,
): Result<number> {
  const value = sanitizeText(input);
  if (!/^\d{1,4}$/.test(value)) return fail('SHIRT_NUMBER_CHARS');
  const n = Number(value);
  if (n < limits.numberMin || n > limits.numberMax) return fail('SHIRT_NUMBER_RANGE');
  return ok(n);
}

/** Campus typed by the user after choosing "Other": 2-40 chars. */
export function validateCampusOther(input: string): Result<string> {
  const value = sanitizeText(input);
  if (value.length < 2 || value.length > 40) return fail('CAMPUS_LENGTH');
  if (!/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .'’,&()-]*$/u.test(value)) return fail('CAMPUS_CHARS');
  return ok(value);
}

/**
 * Ethiopian mobile numbers. Accepts:
 *   09XXXXXXXX, 07XXXXXXXX, +2519XXXXXXXX, +2517XXXXXXXX, 2519XXXXXXXX, 2517XXXXXXXX
 * Spaces, dashes and brackets are ignored. Returns +251XXXXXXXXX.
 */
export function normalizeEthiopianPhone(input: string): Result<string> {
  const compact = input.replace(/[\s\-().]/g, '');
  const match = /^(?:\+?251|0)([79]\d{8})$/.exec(compact);
  if (!match) return fail('PHONE_INVALID');
  return ok(`+251${match[1]}`);
}

/** Telegram username: 5-32 chars, letters/digits/underscore. Stored lowercase, no "@". */
export function normalizeTelegramUsername(input: string): Result<string> {
  const value = input.trim().replace(/^@/, '').toLowerCase();
  if (!/^[a-z][a-z0-9_]{4,31}$/.test(value)) return fail('USERNAME_INVALID');
  return ok(value);
}

/** Dashboard password policy: 8-72 chars (bcrypt ignores bytes beyond 72). */
export function validatePassword(input: string): Result<string> {
  if (input.length < 8) return fail('PASSWORD_TOO_SHORT');
  if (Buffer.byteLength(input, 'utf8') > 72) return fail('PASSWORD_TOO_LONG');
  return ok(input);
}

/** Escape user text for Telegram messages sent with parse_mode: "HTML". */
export function escapeHtml(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
