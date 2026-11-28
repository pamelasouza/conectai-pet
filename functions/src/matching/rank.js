import {
  DISTANCE_PENALTY_PER_KM,
  MAX_DISTANCE_PENALTY,
  MAX_GEMINI_PAIRS,
  MIN_SIMILARITY,
  SEEN_MARGIN_MS,
} from '../config.js';

const EARTH_RADIUS_KM = 6371;
const toRadians = (degrees) => (degrees * Math.PI) / 180;

export function haversineKm(a, b) {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export function isTemporallyCompatible(lostAt, seenAt) {
  return seenAt.getTime() >= lostAt.getTime() - SEEN_MARGIN_MS;
}

// Visual similarity decides first; distance only nudges the order (capped), so a strong
// match in the next neighborhood still beats a weak one next door.
export function rankCandidates(candidates, origin) {
  return candidates
    .map((candidate) => {
      const similarity = 1 - candidate.vectorDistance;
      const distanceKm = origin && candidate.location ? haversineKm(origin, candidate.location) : null;
      const penalty = distanceKm === null
        ? MAX_DISTANCE_PENALTY
        : Math.min(distanceKm * DISTANCE_PENALTY_PER_KM, MAX_DISTANCE_PENALTY);
      return { ...candidate, similarity, distanceKm, rankScore: similarity - penalty };
    })
    .filter((candidate) => candidate.similarity >= MIN_SIMILARITY)
    .sort((a, b) => b.rankScore - a.rankScore)
    .slice(0, MAX_GEMINI_PAIRS);
}
