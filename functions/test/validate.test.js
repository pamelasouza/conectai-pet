import { describe, expect, it } from 'vitest';
import { validateFoundInput, validateLostInput } from '../src/reports/validate.js';

const now = new Date('2026-11-24T12:00:00Z');
const realUser = { uid: 'u1', isAnonymous: false };
const anonUser = { uid: 'a1', isAnonymous: true };

const lost = (overrides = {}) => ({
  name: 'Paçoca',
  species: 'Cachorro',
  lostAt: '2026-11-20T15:00:00Z',
  photoPath: 'lost/u1/1.jpg',
  notes: '',
  place: { lat: -23.56, lng: -46.68 },
  ...overrides,
});

const found = (overrides = {}) => ({
  kind: 'sighting',
  photoPath: 'found/a1/1.jpg',
  place: { lat: -23.56, lng: -46.68 },
  ...overrides,
});

describe('validateLostInput', () => {
  it('accepts a valid report and parses lostAt', () => {
    const input = validateLostInput(lost(), 'u1', now);
    expect(input.lostAt).toEqual(new Date('2026-11-20T15:00:00Z'));
    expect(input.place).toEqual({ lat: -23.56, lng: -46.68 });
  });

  it('rejects a loss date in the future', () => {
    expect(() => validateLostInput(lost({ lostAt: '2026-11-25T12:00:00Z' }), 'u1', now)).toThrow();
  });

  it('rejects a loss date more than a year ago', () => {
    expect(() => validateLostInput(lost({ lostAt: '2025-10-20T12:00:00Z' }), 'u1', now)).toThrow();
  });

  it('rejects species other than Cachorro or Gato', () => {
    expect(() => validateLostInput(lost({ species: 'Outro' }), 'u1', now)).toThrow();
  });

  it('rejects a photo from another user folder', () => {
    expect(() => validateLostInput(lost({ photoPath: 'lost/u2/1.jpg' }), 'u1', now)).toThrow();
  });

  it('accepts a typed address instead of coordinates', () => {
    expect(validateLostInput(lost({ place: { address: 'Rua Augusta, São Paulo' } }), 'u1', now).place)
      .toEqual({ address: 'Rua Augusta, São Paulo' });
  });

  it('rejects a missing place', () => {
    expect(() => validateLostInput(lost({ place: {} }), 'u1', now)).toThrow();
  });
});

describe('validateFoundInput', () => {
  it('accepts an anonymous sighting without species', () => {
    expect(validateFoundInput(found(), anonUser).species).toBeNull();
  });

  it('rejects a rescue from an anonymous session', () => {
    expect(() => validateFoundInput(found({
      kind: 'rescue', photoPath: 'found/a1/1.jpg', contactType: 'phone', contactValue: '11999998888',
    }), anonUser)).toThrow();
  });

  it('accepts an Instagram handle as rescue contact', () => {
    const input = validateFoundInput(found({
      kind: 'rescue', photoPath: 'found/u1/1.jpg', contactType: 'instagram', contactValue: '@pet.resgate',
    }), realUser);
    expect(input.contactValue).toBe('@pet.resgate');
  });

  it('rejects an Instagram handle with spaces', () => {
    expect(() => validateFoundInput(found({
      kind: 'rescue', photoPath: 'found/u1/1.jpg', contactType: 'instagram', contactValue: 'a b',
    }), realUser)).toThrow();
  });

  it('normalizes a formatted phone to digits', () => {
    const input = validateFoundInput(found({
      kind: 'rescue', photoPath: 'found/u1/1.jpg', contactType: 'phone', contactValue: '(11) 99999-8888',
    }), realUser);
    expect(input.contactValue).toBe('11999998888');
  });

  it('rejects notes over 140 characters', () => {
    expect(() => validateFoundInput(found({ notes: 'x'.repeat(141) }), anonUser)).toThrow();
  });
});
