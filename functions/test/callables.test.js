import { beforeEach, describe, expect, it } from 'vitest';
import { bucket, db } from '../src/admin.js';
import { makeHandlers } from '../src/reports/callables.js';
import { EMBED_DIM, NO_STATE_MESSAGE, PHOTO_REJECTED_MESSAGE } from '../src/config.js';
import { HttpsError } from 'firebase-functions/v2/https';

// Photos are tiny buffers whose first byte names the animal; the stub embedder maps each
// animal to its own direction, so identical animals have similarity 1 and different ones 0.
const vectorFor = (animal) => Array.from({ length: EMBED_DIM }, (_, i) => (i === animal ? 1 : 0.001));
const SP = { state: 'SP', city: 'São Paulo', neighborhood: 'Pinheiros', approxAddress: 'Rua dos Pinheiros, Pinheiros', location: { lat: -23.5617, lng: -46.6826 } };
const RJ = { state: 'RJ', city: 'Rio de Janeiro', neighborhood: 'Botafogo', approxAddress: 'Rua Voluntários da Pátria, Botafogo', location: { lat: -22.95, lng: -43.18 } };

let clock;
let geocodeResult;
let photoCheck;
let services;
let handlers;

const realAuth = (uid) => ({ uid, token: { email: `${uid}@example.com`, firebase: { sign_in_provider: 'google.com' } } });
const anonAuth = (uid) => ({ uid, token: { firebase: { sign_in_provider: 'anonymous' } } });

async function upload(path, animal) {
  await bucket().file(path).save(Buffer.from([animal, 1, 2, 3]), { contentType: 'image/jpeg' });
  return path;
}

async function clearAll() {
  for (const name of ['lost_pets', 'found_pets', 'matches', 'report_limits', 'mail']) {
    const snapshot = await db().collection(name).get();
    await Promise.all(snapshot.docs.map((d) => d.ref.delete()));
  }
  const [files] = await bucket().getFiles();
  await Promise.all(files.map((file) => file.delete({ ignoreNotFound: true })));
}

async function sighting(uid, animal, overrides = {}) {
  const photoPath = await upload(`found/${uid}/${Math.random()}.jpg`, animal);
  return handlers.reportFound({ auth: anonAuth(uid), data: { kind: 'sighting', photoPath, place: { lat: -23.56, lng: -46.68 }, ...overrides } });
}

async function lostPet(uid, animal, overrides = {}) {
  const photoPath = await upload(`lost/${uid}/${Math.random()}.jpg`, animal);
  return handlers.reportLost({
    auth: realAuth(uid),
    data: { name: 'Paçoca', species: 'Cachorro', lostAt: '2026-11-20T15:00:00Z', photoPath, place: { lat: -23.56, lng: -46.68 }, ...overrides },
  });
}

beforeEach(async () => {
  await clearAll();
  clock = new Date('2026-11-24T12:00:00Z');
  geocodeResult = SP;
  photoCheck = { ok: true, species: 'Cachorro' };
  services = {
    now: () => clock,
    checkPhoto: async () => photoCheck,
    embedImage: async (buffer) => vectorFor(buffer[0]),
    compareAnimals: async () => ({ score: 88, reason: 'mesma mancha' }),
    reverseGeocode: async () => {
      if (geocodeResult instanceof Error) throw geocodeResult;
      return geocodeResult;
    },
    forwardGeocode: async () => geocodeResult,
    getUserEmail: async (uid) => `${uid}@example.com`,
  };
  handlers = makeHandlers(services);
});

describe('reportFound (sighting)', () => {
  it('stores no field that links the sighting to the sender', async () => {
    const { foundId } = await sighting('anon-123', 7);
    const stored = (await db().doc(`found_pets/${foundId}`).get()).data();
    expect(Object.keys(stored)).not.toEqual(expect.arrayContaining(['ownerId']));
    expect(JSON.stringify({ ...stored, embedding: null })).not.toContain('anon-123');
    expect(stored.kind).toBe('sighting');
    expect(stored.state).toBe('SP');
  });

  it('keeps the GPS point instead of the geocoded address point', async () => {
    const { foundId } = await sighting('anon-1', 7);
    expect((await db().doc(`found_pets/${foundId}`).get()).data().location).toEqual({ lat: -23.56, lng: -46.68 });
  });

  it('rejects a photo without an animal and deletes the upload', async () => {
    photoCheck = { ok: false, species: null };
    const photoPath = await upload('found/anon-1/x.jpg', 7);
    await expect(handlers.reportFound({ auth: anonAuth('anon-1'), data: { kind: 'sighting', photoPath, place: { lat: -23.56, lng: -46.68 } } }))
      .rejects.toThrow(PHOTO_REJECTED_MESSAGE);
    const [exists] = await bucket().file(photoPath).exists();
    expect(exists).toBe(false);
  });

  it('stores nothing when the place has no state', async () => {
    geocodeResult = new HttpsError('invalid-argument', NO_STATE_MESSAGE);
    await expect(sighting('anon-1', 7)).rejects.toThrow(NO_STATE_MESSAGE);
    expect((await db().collection('found_pets').get()).size).toBe(0);
  });

  it('refuses the 21st sighting from the same session on the same day', async () => {
    for (let i = 0; i < 20; i++) await sighting('anon-busy', 7);
    await expect(sighting('anon-busy', 7)).rejects.toMatchObject({ code: 'resource-exhausted' });
  });

  it('never returns tutor matches to the photographer', async () => {
    await lostPet('tutor', 7);
    expect((await sighting('anon-1', 7)).matches).toEqual([]);
    expect((await db().collection('matches').get()).size).toBe(1);
  });
});

describe('reportLost', () => {
  it('matches an earlier sighting of the same animal in the same state', async () => {
    await sighting('anon-1', 7);
    const { matches } = await lostPet('tutor', 7);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ score: 88, reason: 'mesma mancha', foundKind: 'sighting', foundContact: null });
    expect(matches[0].foundPlaceLabel).toBe('Rua dos Pinheiros, Pinheiros');
  });

  it('ignores sightings in another state', async () => {
    geocodeResult = RJ;
    await sighting('anon-1', 7);
    geocodeResult = SP;
    expect((await lostPet('tutor', 7)).matches).toHaveLength(0);
  });

  it('ignores sightings from more than 2 days before the loss', async () => {
    clock = new Date('2026-11-17T12:00:00Z');
    await sighting('anon-1', 7);
    clock = new Date('2026-11-24T12:00:00Z');
    expect((await lostPet('tutor', 7)).matches).toHaveLength(0);
  });

  it('ignores visually different animals', async () => {
    await sighting('anon-1', 9);
    expect((await lostPet('tutor', 7)).matches).toHaveLength(0);
  });

  it('counts the other sightings it keeps comparing against', async () => {
    await sighting('anon-1', 7);
    await sighting('anon-2', 9);
    await sighting('anon-3', 11);
    const result = await lostPet('tutor', 7);
    expect(result.otherSightingsCount).toBe(2);
    expect(result.state).toBe('SP');
  });

  it('shows the rescuer contact but only neighborhood and city', async () => {
    const photoPath = await upload('found/rescuer/r.jpg', 7);
    await handlers.reportFound({
      auth: realAuth('rescuer'),
      data: { kind: 'rescue', photoPath, place: { lat: -23.56, lng: -46.68 }, contactType: 'instagram', contactValue: '@lar.temp' },
    });
    const [match] = (await lostPet('tutor', 7)).matches;
    expect(match.foundContact).toEqual({ type: 'instagram', value: '@lar.temp' });
    expect(match.foundPlaceLabel).toBe('Pinheiros, São Paulo');
    expect(match.foundOwnerId).toBe('rescuer');
  });

  it('stores the loss as active for 60 days', async () => {
    const { lostId } = await lostPet('tutor', 7);
    const stored = (await db().doc(`lost_pets/${lostId}`).get()).data();
    expect(stored.status).toBe('active');
    expect(stored.expiresAt.toDate()).toEqual(new Date('2027-01-23T12:00:00Z'));
    expect(stored.ownerEmail).toBe('tutor@example.com');
  });

  it('refuses anonymous sessions', async () => {
    const photoPath = await upload('lost/anon-1/x.jpg', 7);
    await expect(handlers.reportLost({ auth: anonAuth('anon-1'), data: { name: 'A', species: 'Cachorro', lostAt: '2026-11-20T15:00:00Z', photoPath, place: { lat: 1, lng: 1 } } }))
      .rejects.toMatchObject({ code: 'unauthenticated' });
  });
});

describe('reportFound (rescue)', () => {
  it('returns the lost pets it resembles without tutor contact', async () => {
    await lostPet('tutor', 7);
    const photoPath = await upload('found/rescuer/r.jpg', 7);
    const { matches } = await handlers.reportFound({
      auth: realAuth('rescuer'),
      data: { kind: 'rescue', photoPath, place: { lat: -23.56, lng: -46.68 }, contactType: 'phone', contactValue: '11999998888' },
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].lostName).toBe('Paçoca');
    expect(JSON.stringify(matches[0])).not.toContain('tutor@example.com');
  });
});

describe('mirrorAdoption', () => {
  const listing = (overrides = {}) => ({
    ownerId: 'adopter',
    isPublished: true,
    status: 'available',
    species: 'Cachorro',
    phone: '11988887777',
    neighborhood: 'Pinheiros',
    city: 'São Paulo',
    state: 'SP',
    description: 'dócil',
    createdAt: new Date('2026-11-22T10:00:00Z'),
    ...overrides,
  });

  async function listingWithPhoto(animal, overrides) {
    const path = await upload(`adoption/adopter/${Math.random()}.jpg`, animal);
    const url = `https://firebasestorage.googleapis.com/v0/b/${bucket().name}/o/${encodeURIComponent(path)}?alt=media&token=t`;
    return listing({ photos: [url], ...overrides });
  }

  it('adds a published dog listing as an adoption find', async () => {
    await handlers.mirrorAdoption(null, await listingWithPhoto(7), 'L1');
    const stored = (await db().doc('found_pets/adoption_L1').get()).data();
    expect(stored).toMatchObject({ kind: 'adoption', listingId: 'L1', ownerId: 'adopter', contactPhone: '11988887777', state: 'SP' });
  });

  it('removes the find when the listing stops being available', async () => {
    const before = await listingWithPhoto(7);
    await handlers.mirrorAdoption(null, before, 'L1');
    await handlers.mirrorAdoption(before, { ...before, status: 'replaced' }, 'L1');
    expect((await db().doc('found_pets/adoption_L1').get()).exists).toBe(false);
  });

  it('ignores species other than dog and cat', async () => {
    await handlers.mirrorAdoption(null, await listingWithPhoto(7, { species: 'Outro' }), 'L1');
    expect((await db().doc('found_pets/adoption_L1').get()).exists).toBe(false);
  });

  it('does not recompute the embedding when only the text changes', async () => {
    let embeddings = 0;
    const embed = services.embedImage;
    handlers = makeHandlers({ ...services, embedImage: async (buffer) => { embeddings++; return embed(buffer); } });
    const before = await listingWithPhoto(7);
    await handlers.mirrorAdoption(null, before, 'L1');
    await handlers.mirrorAdoption(before, { ...before, description: 'muito dócil' }, 'L1');
    expect(embeddings).toBe(1);
  });

  it('matches an active lost pet and exposes the listing phone to the tutor', async () => {
    await lostPet('tutor', 7);
    await handlers.mirrorAdoption(null, await listingWithPhoto(7), 'L1');
    const match = (await db().doc(`matches/${(await db().collection('matches').get()).docs[0].id}`).get()).data();
    expect(match).toMatchObject({ foundKind: 'adoption', foundOwnerId: 'adopter', foundContact: { type: 'phone', value: '11988887777' } });
  });
});

async function rescue(uid, animal) {
  const photoPath = await upload(`found/${uid}/${Math.random()}.jpg`, animal);
  return handlers.reportFound({
    auth: realAuth(uid),
    data: { kind: 'rescue', photoPath, place: { lat: -23.56, lng: -46.68 }, contactType: 'instagram', contactValue: '@lar.temp' },
  });
}
const mails = async () => (await db().collection('mail').get()).docs.map((d) => d.data());

describe('finder notification', () => {
  it('e-mails the rescuer when their animal looks like a lost pet', async () => {
    await lostPet('tutor', 7);
    await rescue('rescuer', 7);
    const sent = await mails();
    expect(sent.map((m) => m.to)).toContain('rescuer@example.com');
    expect(JSON.stringify(sent.find((m) => m.to === 'rescuer@example.com'))).not.toContain('tutor@example.com');
  });

  it('does not e-mail anyone for a weak match', async () => {
    services.compareAnimals = async () => ({ score: 60, reason: 'parecido' });
    handlers = makeHandlers(services);
    await lostPet('tutor', 7);
    await rescue('rescuer', 7);
    expect(await mails()).toEqual([]);
  });
});

describe('notifyTutor', () => {
  it('sends the finder contact to the tutor only once', async () => {
    await lostPet('tutor', 7);
    const { matches } = await rescue('rescuer', 7);
    const matchId = `${matches[0].lostId}_${matches[0].foundId}`;
    expect(await handlers.notifyTutor({ auth: realAuth('rescuer'), data: { matchId } })).toEqual({ alreadySent: false });
    expect(await handlers.notifyTutor({ auth: realAuth('rescuer'), data: { matchId } })).toEqual({ alreadySent: true });
    const toTutor = (await mails()).filter((m) => m.to === 'tutor@example.com');
    expect(toTutor).toHaveLength(1);
    expect(toTutor[0].message.html).toContain('Instagram: @lar.temp');
  });

  it('refuses users who do not own the found animal', async () => {
    await lostPet('tutor', 7);
    const { matches } = await rescue('rescuer', 7);
    await expect(handlers.notifyTutor({ auth: realAuth('stranger'), data: { matchId: `${matches[0].lostId}_${matches[0].foundId}` } }))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('sendTutorDigests', () => {
  it('does not e-mail matches the tutor already saw on screen', async () => {
    await sighting('anon-1', 7);
    await lostPet('tutor', 7);
    await handlers.sendTutorDigests();
    expect(await mails()).toEqual([]);
  });

  it('groups pending matches into one e-mail', async () => {
    await lostPet('tutor', 7);
    await sighting('anon-1', 7);
    await sighting('anon-2', 7);
    await sighting('anon-3', 7);
    await handlers.sendTutorDigests();
    const toTutor = (await mails()).filter((m) => m.to === 'tutor@example.com');
    expect(toTutor).toHaveLength(1);
    expect(toTutor[0].message.subject).toBe('3 animais parecidos com Paçoca');
  });

  it('waits 6 hours between e-mails for the same lost pet', async () => {
    await lostPet('tutor', 7);
    await sighting('anon-1', 7);
    await handlers.sendTutorDigests();
    clock = new Date(clock.getTime() + 2 * 3600000);
    await sighting('anon-2', 7);
    await handlers.sendTutorDigests();
    expect((await mails()).filter((m) => m.to === 'tutor@example.com')).toHaveLength(1);
    clock = new Date(clock.getTime() + 5 * 3600000);
    await handlers.sendTutorDigests();
    expect((await mails()).filter((m) => m.to === 'tutor@example.com')).toHaveLength(2);
  });

  it('skips lost pets that were found', async () => {
    const { lostId } = await lostPet('tutor', 7);
    await handlers.markLostPetFound({ auth: realAuth('tutor'), data: { lostId } });
    await sighting('anon-1', 7);
    await handlers.sendTutorDigests();
    expect(await mails()).toEqual([]);
  });
});

describe('lostPetLifecycle', () => {
  it('sends the renewal e-mail 5 days before expiry and closes expired searches', async () => {
    const { lostId } = await lostPet('tutor', 7);
    clock = new Date(clock.getTime() + 56 * 86400000);
    await handlers.lostPetLifecycle();
    await handlers.lostPetLifecycle();
    expect((await mails()).filter((m) => m.message.subject.includes('termina em 5 dias'))).toHaveLength(1);
    clock = new Date(clock.getTime() + 5 * 86400000);
    await handlers.lostPetLifecycle();
    expect((await db().doc(`lost_pets/${lostId}`).get()).data().status).toBe('closed');
  });

  it('renewing extends the search by 60 days from now', async () => {
    const { lostId } = await lostPet('tutor', 7);
    clock = new Date('2027-01-20T12:00:00Z');
    await handlers.renewLostPet({ auth: realAuth('tutor'), data: { lostId } });
    const stored = (await db().doc(`lost_pets/${lostId}`).get()).data();
    expect(stored.expiresAt.toDate()).toEqual(new Date('2027-03-21T12:00:00Z'));
    expect(stored.status).toBe('active');
  });

  it('refuses to renew someone else lost pet', async () => {
    const { lostId } = await lostPet('tutor', 7);
    await expect(handlers.renewLostPet({ auth: realAuth('other'), data: { lostId } })).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
