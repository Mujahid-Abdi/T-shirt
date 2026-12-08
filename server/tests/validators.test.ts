import { describe, expect, it } from 'vitest';
import {
  escapeHtml,
  normalizeEthiopianPhone,
  normalizeTelegramUsername,
  sanitizeText,
  validateCampusOther,
  validateFullName,
  validatePassword,
  validateShirtName,
  validateShirtNumber,
} from '../src/shared/validators.js';

const limits = { nameMaxLength: 12, numberMin: 0, numberMax: 99 };

describe('normalizeEthiopianPhone', () => {
  it.each([
    ['0911223344', '+251911223344'],
    ['0711223344', '+251711223344'],
    ['+251911223344', '+251911223344'],
    ['+251711223344', '+251711223344'],
    ['251911223344', '+251911223344'],
    ['09 11-22 33 44', '+251911223344'],
    [' (0911) 223344 ', '+251911223344'],
  ])('accepts %s', (input, expected) => {
    expect(normalizeEthiopianPhone(input)).toEqual({ ok: true, value: expected });
  });

  it.each([
    '',
    '091122334',
    '09112233445',
    '0811223344',
    '+251811223344',
    '+2519112233',
    'abcdefghij',
    '+254911223344',
  ])('rejects %s', (input) => {
    expect(normalizeEthiopianPhone(input)).toEqual({ ok: false, error: 'PHONE_INVALID' });
  });
});

describe('validateFullName', () => {
  it('accepts normal and Ethiopic names, collapsing spaces', () => {
    expect(validateFullName('  Abebe   Kebede ')).toEqual({ ok: true, value: 'Abebe Kebede' });
    expect(validateFullName('አበበ ከበደ').ok).toBe(true);
    expect(validateFullName("Anne-Marie O'Neil").ok).toBe(true);
  });
  it('rejects too short / too long', () => {
    expect(validateFullName('Al')).toEqual({ ok: false, error: 'FULL_NAME_LENGTH' });
    expect(validateFullName('a'.repeat(61))).toEqual({ ok: false, error: 'FULL_NAME_LENGTH' });
  });
  it('rejects digits and symbols', () => {
    expect(validateFullName('John 123')).toEqual({ ok: false, error: 'FULL_NAME_CHARS' });
    expect(validateFullName('Jo<b>hn')).toEqual({ ok: false, error: 'FULL_NAME_CHARS' });
    expect(validateFullName('--Abebe')).toEqual({ ok: false, error: 'FULL_NAME_CHARS' });
  });
});

describe('validateShirtName', () => {
  it('uppercases and accepts letters/spaces', () => {
    expect(validateShirtName('abel', limits)).toEqual({ ok: true, value: 'ABEL' });
    expect(validateShirtName('Ab El', limits)).toEqual({ ok: true, value: 'AB EL' });
  });
  it('enforces configurable max length', () => {
    expect(validateShirtName('abcdefghijkl', limits).ok).toBe(true);
    expect(validateShirtName('abcdefghijklm', limits)).toEqual({
      ok: false,
      error: 'SHIRT_NAME_LENGTH',
    });
    expect(validateShirtName('abcdef', { nameMaxLength: 5 })).toEqual({
      ok: false,
      error: 'SHIRT_NAME_LENGTH',
    });
  });
  it('rejects digits, symbols, empty', () => {
    expect(validateShirtName('Abel7', limits)).toEqual({ ok: false, error: 'SHIRT_NAME_CHARS' });
    expect(validateShirtName('A-B', limits)).toEqual({ ok: false, error: 'SHIRT_NAME_CHARS' });
    expect(validateShirtName('   ', limits)).toEqual({ ok: false, error: 'SHIRT_NAME_LENGTH' });
  });
});

describe('validateShirtNumber', () => {
  it('accepts 0-99', () => {
    expect(validateShirtNumber('0', limits)).toEqual({ ok: true, value: 0 });
    expect(validateShirtNumber('07', limits)).toEqual({ ok: true, value: 7 });
    expect(validateShirtNumber('99', limits)).toEqual({ ok: true, value: 99 });
  });
  it('rejects out of range and non-digits', () => {
    expect(validateShirtNumber('100', limits)).toEqual({ ok: false, error: 'SHIRT_NUMBER_RANGE' });
    expect(validateShirtNumber('-1', limits)).toEqual({ ok: false, error: 'SHIRT_NUMBER_CHARS' });
    expect(validateShirtNumber('1.5', limits)).toEqual({ ok: false, error: 'SHIRT_NUMBER_CHARS' });
    expect(validateShirtNumber('ab', limits)).toEqual({ ok: false, error: 'SHIRT_NUMBER_CHARS' });
  });
  it('respects configurable range', () => {
    expect(validateShirtNumber('5', { numberMin: 10, numberMax: 50 })).toEqual({
      ok: false,
      error: 'SHIRT_NUMBER_RANGE',
    });
  });
});

describe('validateCampusOther', () => {
  it('accepts 2-40 chars', () => {
    expect(validateCampusOther(' Tulu Dimtu ')).toEqual({ ok: true, value: 'Tulu Dimtu' });
  });
  it('rejects too short/long/odd chars', () => {
    expect(validateCampusOther('A')).toEqual({ ok: false, error: 'CAMPUS_LENGTH' });
    expect(validateCampusOther('x'.repeat(41))).toEqual({ ok: false, error: 'CAMPUS_LENGTH' });
    expect(validateCampusOther('<script>')).toEqual({ ok: false, error: 'CAMPUS_CHARS' });
  });
});

describe('normalizeTelegramUsername / validatePassword', () => {
  it('strips @ and lowercases', () => {
    expect(normalizeTelegramUsername('@Admin_One')).toEqual({ ok: true, value: 'admin_one' });
  });
  it('rejects invalid usernames', () => {
    expect(normalizeTelegramUsername('abc').ok).toBe(false);
    expect(normalizeTelegramUsername('1admin').ok).toBe(false);
    expect(normalizeTelegramUsername('ad min').ok).toBe(false);
  });
  it('enforces password length', () => {
    expect(validatePassword('short').ok).toBe(false);
    expect(validatePassword('longenough1').ok).toBe(true);
    expect(validatePassword('x'.repeat(80)).ok).toBe(false);
  });
});

describe('sanitizeText / escapeHtml', () => {
  it('removes control and zero-width chars', () => {
    expect(sanitizeText('a\u200Bb\u0000c  d')).toBe('abc d');
  });
  it('escapes HTML for Telegram', () => {
    expect(escapeHtml('<b>Tom & "Jerry"</b>')).toBe('&lt;b&gt;Tom &amp; "Jerry"&lt;/b&gt;');
  });
});
