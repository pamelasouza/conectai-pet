import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { db } from '../admin.js';
import { SPECIES } from '../config.js';
import { downloadPhoto, runMatch } from '../matching/run-match.js';

const isMirrorable = (listing) => Boolean(listing)
  && listing.isPublished === true
  && listing.status === 'available'
  && SPECIES.includes(listing.species)
  && typeof listing.photos?.[0] === 'string';

// Adoption photos are Firebase download URLs: /v0/b/<bucket>/o/<encoded path>?...
function storagePathFromUrl(url) {
  const match = /\/o\/([^?]+)/.exec(url);
  return match ? decodeURIComponent(match[1]) : null;
}

const toTimestamp = (value) => (value instanceof Timestamp ? value : Timestamp.fromDate(value ? new Date(value) : new Date()));

export function makeMirrorAdoption(services) {
  return async function mirrorAdoption(before, after, listingId) {
    const ref = db().doc(`found_pets/adoption_${listingId}`);
    if (!isMirrorable(after)) {
      await ref.delete();
      return;
    }

    const photoUrl = after.photos[0];
    const photoPath = storagePathFromUrl(photoUrl);
    if (!photoPath) {
      logger.warn('Anúncio sem caminho de foto reconhecível', { listingId });
      return;
    }

    let place;
    try {
      place = await services.forwardGeocode([after.neighborhood, after.city, after.state].filter(Boolean).join(', '));
    } catch (error) {
      logger.warn('Anúncio de adoção sem local reconhecível', { listingId, message: error.message });
      await ref.delete();
      return;
    }

    const found = {
      kind: 'adoption',
      listingId,
      ownerId: after.ownerId,
      species: after.species,
      photoPath,
      photoUrl,
      contactPhone: after.phone ?? '',
      notes: after.description ?? '',
      seenAt: toTimestamp(after.createdAt),
      location: place.location,
      state: place.state,
      city: place.city,
      neighborhood: place.neighborhood,
      approxAddress: '',
      createdAt: toTimestamp(after.createdAt),
    };

    const existing = (await ref.get()).data();
    if (existing?.photoUrl === photoUrl) {
      // Same photo: refresh the text fields, keep the embedding and skip re-matching.
      await ref.set(found, { merge: true });
      return;
    }

    const buffer = await downloadPhoto(photoPath);
    const embedding = await services.embedImage(buffer);
    await ref.set({ ...found, embedding: FieldValue.vector(embedding) });
    await runMatch({ direction: 'found→lost', source: { ...found, id: ref.id, embedding }, sourceBuffer: buffer }, services);
  };
}
