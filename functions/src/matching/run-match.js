import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { bucket, db } from '../admin.js';
import { EMAIL_SCORE, KNN_LIMIT, SHOW_SCORE } from '../config.js';
import { finderMatchEmail } from '../notify/emails.js';
import { isTemporallyCompatible, rankCandidates } from './rank.js';

const toDate = (value) => (value instanceof Timestamp ? value.toDate() : new Date(value));

export async function downloadPhoto(path) {
  const [buffer] = await bucket().file(path).download();
  return buffer;
}

function foundPlaceLabel(found) {
  if (found.kind === 'sighting') return found.approxAddress || [found.neighborhood, found.city].filter(Boolean).join(', ');
  // Rescuers and adopters may be at home: never more precise than neighborhood.
  return [found.neighborhood, found.city].filter(Boolean).join(', ');
}

function foundContact(found) {
  if (found.kind === 'rescue') return { type: found.contactType, value: found.contactValue };
  if (found.kind === 'adoption') return { type: 'phone', value: found.contactPhone };
  return null;
}

// Everything a match card or e-mail shows, copied so clients never read found_pets.
// Contains no tutor contact: the finder side can read this document.
function matchView(lost, found, candidate, comparison) {
  return {
    lostId: lost.id,
    lostOwnerId: lost.ownerId,
    foundId: found.id,
    foundKind: found.kind,
    foundOwnerId: found.ownerId ?? null,
    vectorScore: candidate.similarity,
    score: comparison.score,
    reason: comparison.reason,
    distanceKm: candidate.distanceKm === null ? null : Math.round(candidate.distanceKm * 10) / 10,
    foundPhotoUrl: found.photoUrl,
    lostPhotoUrl: lost.photoUrl,
    lostName: lost.name,
    lostNeighborhood: lost.neighborhood ?? '',
    lostCity: lost.city ?? '',
    seenAt: toDate(found.seenAt),
    foundPlaceLabel: foundPlaceLabel(found),
    foundContact: foundContact(found),
  };
}

export function toClientView(view) {
  return { ...view, seenAt: toDate(view.seenAt).toISOString() };
}

async function nearestCandidates(direction, source) {
  const base = direction === 'lost→found'
    ? db().collection('found_pets').where('species', '==', source.species).where('state', '==', source.state)
    : db().collection('lost_pets').where('species', '==', source.species).where('state', '==', source.state).where('status', '==', 'active');
  const snapshot = await base.findNearest({
    vectorField: 'embedding',
    queryVector: FieldValue.vector(source.embedding),
    limit: KNN_LIMIT,
    distanceMeasure: 'COSINE',
    distanceResultField: 'vectorDistance',
  }).get();
  return snapshot.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((candidate) => candidate.id !== source.id)
    .filter((candidate) => (direction === 'lost→found'
      ? isTemporallyCompatible(toDate(source.lostAt), toDate(candidate.seenAt))
      : isTemporallyCompatible(toDate(candidate.lostAt), toDate(source.seenAt))));
}

/**
 * Compares one new report against the opposite class and stores the matches worth showing.
 * `source` is the stored document data plus `id` and the plain `embedding` array.
 */
export async function runMatch({ direction, source, sourceBuffer }, services) {
  const origin = direction === 'lost→found' ? source.lostLocation : source.location;
  const candidates = (await nearestCandidates(direction, source))
    .map((candidate) => ({ ...candidate, location: candidate.location ?? candidate.lostLocation }));
  const ranked = rankCandidates(candidates, origin);

  const compared = await Promise.all(ranked.map(async (candidate) => {
    const candidateBuffer = await downloadPhoto(candidate.photoPath);
    const [lost, found] = direction === 'lost→found' ? [source, candidate] : [candidate, source];
    const [lostBuffer, foundBuffer] = direction === 'lost→found' ? [sourceBuffer, candidateBuffer] : [candidateBuffer, sourceBuffer];
    const comparison = await services.compareAnimals(lostBuffer, foundBuffer);
    return matchView(lost, found, candidate, comparison);
  }));

  const views = compared.filter((view) => view.score >= SHOW_SCORE).sort((a, b) => b.score - a.score);
  const refs = views.map((view) => db().doc(`matches/${view.lostId}_${view.foundId}`));
  const existing = refs.length ? await db().getAll(...refs) : [];
  const batch = db().batch();
  for (const [index, view] of views.entries()) {
    const ref = refs[index];
    if (existing[index].exists) {
      // Re-matching (e.g. an edited adoption listing) refreshes the view but keeps notification state.
      batch.set(ref, { ...view, updatedAt: services.now() }, { merge: true });
      continue;
    }
    // The tutor sees lost→found results on screen right away; only later finds go to the digest.
    const notifiedTutor = direction === 'lost→found';
    const notifyFinder = Boolean(view.foundOwnerId) && view.score >= EMAIL_SCORE;
    if (notifyFinder) {
      const email = await services.getUserEmail(view.foundOwnerId);
      if (email) batch.set(db().collection('mail').doc(), finderMatchEmail(email, view));
    }
    batch.set(ref, { ...view, notifiedTutor, notifiedFinder: notifyFinder, createdAt: services.now(), updatedAt: services.now() });
  }
  if (views.length) await batch.commit();
  return views;
}
