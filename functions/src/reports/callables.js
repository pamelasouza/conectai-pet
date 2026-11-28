import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { bucket, db } from '../admin.js';
import { ACTIVE_DAYS, PHOTO_REJECTED_MESSAGE, SIGHTINGS_PER_DAY, TIME_ZONE } from '../config.js';
import { downloadPhoto, runMatch, toClientView } from '../matching/run-match.js';
import { tutorContactEmail } from '../notify/emails.js';
import { makeSchedulers } from '../notify/schedulers.js';
import { makeMirrorAdoption } from '../triggers/adoption-mirror.js';
import { validateFoundInput, validateLostInput } from './validate.js';

const DAY_MS = 86400000;

const isAnonymous = (auth) => auth?.token?.firebase?.sign_in_provider === 'anonymous';

function requireRealUser(auth) {
  if (!auth || isAnonymous(auth)) throw new HttpsError('unauthenticated', 'Entre na sua conta para continuar.');
  return auth;
}

function requireAnySession(auth) {
  if (!auth) throw new HttpsError('unauthenticated', 'Sessão expirada. Recarregue a página.');
  return auth;
}

async function loadCheckedPhoto(path, services) {
  const file = bucket().file(path);
  const [exists] = await file.exists();
  if (!exists) throw new HttpsError('invalid-argument', 'Foto não encontrada. Envie a foto novamente.');
  const buffer = await downloadPhoto(path);
  const check = await services.checkPhoto(buffer);
  if (!check.ok) {
    await file.delete({ ignoreNotFound: true });
    throw new HttpsError('invalid-argument', PHOTO_REJECTED_MESSAGE);
  }
  return { buffer, detectedSpecies: check.species };
}

// Same URL shape getDownloadURL returns; built here because that call is refused by the
// Storage emulator, and the token is ours to set anyway.
function downloadUrl(path, token) {
  const host = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
  const origin = host ? `http://${host}` : 'https://firebasestorage.googleapis.com';
  return `${origin}/v0/b/${bucket().name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

// The upload path carries the sender uid; the stored copy must not.
async function publishPhoto(path, folder) {
  const destination = bucket().file(`${folder}/public/${randomUUID()}.jpg`);
  await bucket().file(path).move(destination);
  const token = randomUUID();
  await destination.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } });
  return { photoPath: destination.name, photoUrl: downloadUrl(destination.name, token) };
}

async function resolvePlace(place, services) {
  if ('lat' in place) {
    // Keep the exact GPS point for distances; the geocoder only names the area.
    const area = await services.reverseGeocode(place.lat, place.lng);
    return { ...area, location: { lat: place.lat, lng: place.lng } };
  }
  return services.forwardGeocode(place.address);
}

async function consumeSightingQuota(uid, now) {
  const day = now.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
  const ref = db().doc(`report_limits/${uid}`);
  await db().runTransaction(async (transaction) => {
    const current = (await transaction.get(ref)).data();
    const count = current?.day === day ? current.count : 0;
    if (count >= SIGHTINGS_PER_DAY) {
      throw new HttpsError('resource-exhausted', `Você atingiu o limite de ${SIGHTINGS_PER_DAY} avistamentos por hoje.`);
    }
    transaction.set(ref, { day, count: count + 1 });
  });
}

async function countOtherSightings(lost, matches) {
  const snapshot = await db().collection('found_pets')
    .where('kind', '==', 'sighting').where('species', '==', lost.species).where('state', '==', lost.state)
    .count().get();
  const matchedSightings = matches.filter((match) => match.foundKind === 'sighting').length;
  return Math.max(0, snapshot.data().count - matchedSightings);
}

export function makeHandlers(services) {
  async function reportLost(request) {
    const auth = requireRealUser(request.auth);
    const now = services.now();
    const input = validateLostInput(request.data, auth.uid, now);
    const { buffer } = await loadCheckedPhoto(input.photoPath, services);
    const place = await resolvePlace(input.place, services);
    const embedding = await services.embedImage(buffer);
    const photo = await publishPhoto(input.photoPath, 'lost');

    const ref = db().collection('lost_pets').doc();
    const lost = {
      ownerId: auth.uid,
      ownerEmail: auth.token.email ?? '',
      name: input.name,
      species: input.species,
      notes: input.notes,
      ...photo,
      lostAt: Timestamp.fromDate(input.lostAt),
      lostLocation: place.location,
      state: place.state,
      city: place.city,
      neighborhood: place.neighborhood,
      status: 'active',
      expiresAt: Timestamp.fromMillis(now.getTime() + ACTIVE_DAYS * DAY_MS),
      lastEmailAt: null,
      renewalEmailSentAt: null,
      createdAt: Timestamp.fromDate(now),
    };
    await ref.set({ ...lost, embedding: FieldValue.vector(embedding) });

    const matches = await runMatch({ direction: 'lost→found', source: { ...lost, id: ref.id, embedding }, sourceBuffer: buffer }, services);
    return {
      lostId: ref.id,
      state: lost.state,
      matches: matches.map(toClientView),
      otherSightingsCount: await countOtherSightings(lost, matches),
    };
  }

  async function reportFound(request) {
    const auth = requireAnySession(request.auth);
    const now = services.now();
    const input = validateFoundInput(request.data, { uid: auth.uid, isAnonymous: isAnonymous(auth) });
    if (input.kind === 'sighting') await consumeSightingQuota(auth.uid, now);
    const { buffer, detectedSpecies } = await loadCheckedPhoto(input.photoPath, services);
    const place = await resolvePlace(input.place, services);
    const embedding = await services.embedImage(buffer);
    const photo = await publishPhoto(input.photoPath, 'found');

    const ref = db().collection('found_pets').doc();
    const found = {
      kind: input.kind,
      species: input.species ?? detectedSpecies,
      notes: input.notes,
      ...photo,
      seenAt: Timestamp.fromDate(now),
      location: place.location,
      state: place.state,
      city: place.city,
      neighborhood: place.neighborhood,
      approxAddress: place.approxAddress,
      createdAt: Timestamp.fromDate(now),
      // Sightings carry no authorship at all; rescues need an owner to be notified.
      ...(input.kind === 'rescue' ? { ownerId: auth.uid, contactType: input.contactType, contactValue: input.contactValue } : {}),
    };
    await ref.set({ ...found, embedding: FieldValue.vector(embedding) });

    const matches = await runMatch({ direction: 'found→lost', source: { ...found, id: ref.id, embedding }, sourceBuffer: buffer }, services);
    return { foundId: ref.id, matches: input.kind === 'sighting' ? [] : matches.map(toClientView) };
  }

  async function ownedLostPet(auth, lostId) {
    const ref = db().doc(`lost_pets/${typeof lostId === 'string' && lostId ? lostId : '-'}`);
    const lost = (await ref.get()).data();
    if (!lost || lost.ownerId !== auth.uid) throw new HttpsError('permission-denied', 'Este pet não é seu.');
    return ref;
  }

  async function renewLostPet(request) {
    const ref = await ownedLostPet(requireRealUser(request.auth), request.data?.lostId);
    const expiresAt = Timestamp.fromMillis(services.now().getTime() + ACTIVE_DAYS * DAY_MS);
    await ref.update({ status: 'active', expiresAt, renewalEmailSentAt: null });
    return { expiresAt: expiresAt.toDate().toISOString() };
  }

  async function markLostPetFound(request) {
    const ref = await ownedLostPet(requireRealUser(request.auth), request.data?.lostId);
    await ref.update({ status: 'found' });
    return { ok: true };
  }

  // The finder asks to reach the tutor; the tutor receives the finder's contact, never the reverse.
  async function notifyTutor(request) {
    const auth = requireRealUser(request.auth);
    const matchId = request.data?.matchId;
    const matchRef = db().doc(`matches/${typeof matchId === 'string' && matchId ? matchId : '-'}`);
    return db().runTransaction(async (transaction) => {
      const match = (await transaction.get(matchRef)).data();
      if (!match || match.foundOwnerId !== auth.uid) throw new HttpsError('permission-denied', 'Este registro não é seu.');
      if (match.finderContactedTutorAt) return { alreadySent: true };
      const lost = (await transaction.get(db().doc(`lost_pets/${match.lostId}`))).data();
      if (!lost || lost.status !== 'active') throw new HttpsError('failed-precondition', 'Este pet não está mais sendo procurado.');
      if (!match.foundContact) throw new HttpsError('failed-precondition', 'Cadastre um contato antes de avisar o tutor.');
      transaction.set(db().collection('mail').doc(), tutorContactEmail(lost, match, match.foundContact));
      transaction.update(matchRef, { finderContactedTutorAt: Timestamp.fromDate(services.now()) });
      return { alreadySent: false };
    });
  }

  return {
    reportLost,
    reportFound,
    renewLostPet,
    markLostPetFound,
    notifyTutor,
    mirrorAdoption: makeMirrorAdoption(services),
    ...makeSchedulers(services),
  };
}
