import { describe, expect, it } from 'vitest';
import { haversineKm, isTemporallyCompatible, rankCandidates } from '../src/matching/rank.js';

describe('haversineKm', () => {
  it('measures São Paulo to Rio as about 361 km', () => {
    const km = haversineKm({ lat: -23.5505, lng: -46.6333 }, { lat: -22.9068, lng: -43.1729 });
    expect(km).toBeGreaterThan(358);
    expect(km).toBeLessThan(364);
  });
});

describe('isTemporallyCompatible', () => {
  it('accepts a sighting up to 2 days before the loss date', () => {
    expect(isTemporallyCompatible(new Date('2026-11-10'), new Date('2026-11-08T12:00Z'))).toBe(true);
  });

  it('rejects a sighting more than 2 days before the loss date', () => {
    expect(isTemporallyCompatible(new Date('2026-11-10'), new Date('2026-11-07'))).toBe(false);
  });
});

describe('rankCandidates', () => {
  it('drops candidates below 0.70 similarity and orders by closeness', () => {
    const ranked = rankCandidates([
      { id: 'b', vectorDistance: 0.25 },
      { id: 'c', vectorDistance: 0.35 },
      { id: 'a', vectorDistance: 0.10 },
    ], null);
    expect(ranked.map((c) => c.id)).toEqual(['a', 'b']);
    expect(ranked[0].similarity).toBeCloseTo(0.9);
  });

  it('prefers the nearer candidate when similarity ties', () => {
    const origin = { lat: -23.5505, lng: -46.6333 };
    const ranked = rankCandidates([
      { id: 'far', vectorDistance: 0.2, location: { lat: -22.65, lng: -46.6333 } },
      { id: 'near', vectorDistance: 0.2, location: { lat: -23.5415, lng: -46.6333 } },
    ], origin);
    expect(ranked.map((c) => c.id)).toEqual(['near', 'far']);
    expect(ranked[0].distanceKm).toBeCloseTo(1, 0);
  });

  it('keeps at most 5 candidates for Gemini', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: String(i), vectorDistance: 0.1 + i * 0.01 }));
    expect(rankCandidates(many, null)).toHaveLength(5);
  });
});
