import { describe, expect, it } from 'vitest';
import { parseCheckPhoto, parseCompare } from '../src/ai/gemini.js';

describe('parseCompare', () => {
  it('clamps the score to 100', () => {
    expect(parseCompare('{"score":134,"reason":"mesma mancha"}')).toEqual({ score: 100, reason: 'mesma mancha' });
  });

  it('returns score 0 instead of throwing on malformed output', () => {
    expect(parseCompare('lixo')).toEqual({ score: 0, reason: '' });
  });

  it('trims the reason to 80 characters', () => {
    expect(parseCompare(JSON.stringify({ score: 70, reason: 'x'.repeat(120) })).reason).toHaveLength(80);
  });
});

describe('parseCheckPhoto', () => {
  it('accepts a dog photo and normalizes the species', () => {
    expect(parseCheckPhoto('{"hasAnimal":true,"species":"cachorro","personIsSubject":false}'))
      .toEqual({ ok: true, species: 'Cachorro' });
  });

  it('rejects a photo where a person is the subject', () => {
    expect(parseCheckPhoto('{"hasAnimal":true,"species":"gato","personIsSubject":true}').ok).toBe(false);
  });

  it('rejects species other than dog or cat', () => {
    expect(parseCheckPhoto('{"hasAnimal":true,"species":"coelho","personIsSubject":false}').ok).toBe(false);
  });

  it('rejects malformed output', () => {
    expect(parseCheckPhoto('???').ok).toBe(false);
  });
});
