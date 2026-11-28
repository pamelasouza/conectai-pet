import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { ref, uploadBytes } from 'firebase/storage';

let env;
const anonymous = { firebase: { sign_in_provider: 'anonymous' } };
const google = { firebase: { sign_in_provider: 'google.com' } };

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-cademeupet',
    firestore: { rules: readFileSync('../firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
    storage: { rules: readFileSync('../storage.rules', 'utf8'), host: '127.0.0.1', port: 9199 },
  });
});

afterAll(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'lost_pets/lost1'), { ownerId: 'tutor', species: 'Cachorro' });
    await setDoc(doc(db, 'found_pets/found1'), { kind: 'sighting', species: 'Cachorro' });
    await setDoc(doc(db, 'matches/lost1_found1'), { lostOwnerId: 'tutor', foundOwnerId: 'finder', score: 80 });
  });
});

const db = (uid, token = google) => env.authenticatedContext(uid, token).firestore();
const storage = (uid, token = google) => env.authenticatedContext(uid, token).storage();
const jpeg = (size) => new Uint8Array(size);

describe('lost_pets', () => {
  it('lets the owner read their lost pet', () => assertSucceeds(getDoc(doc(db('tutor'), 'lost_pets/lost1'))));
  it('hides a lost pet from other users', () => assertFails(getDoc(doc(db('other'), 'lost_pets/lost1'))));
  it('blocks client writes', () => assertFails(setDoc(doc(db('tutor'), 'lost_pets/new'), { ownerId: 'tutor' })));
});

describe('found_pets', () => {
  it('is not readable by clients', () => assertFails(getDoc(doc(db('tutor'), 'found_pets/found1'))));
  it('blocks client writes', () => assertFails(setDoc(doc(db('x', anonymous), 'found_pets/new'), { kind: 'sighting' })));
});

describe('matches', () => {
  it('lets the tutor read the match', () => assertSucceeds(getDoc(doc(db('tutor'), 'matches/lost1_found1'))));
  it('lets the finder read the match', () => assertSucceeds(getDoc(doc(db('finder'), 'matches/lost1_found1'))));
  it('hides the match from strangers', () => assertFails(getDoc(doc(db('other'), 'matches/lost1_found1'))));
  it('hides the match from an anonymous session with the tutor uid', () =>
    assertFails(getDoc(doc(db('tutor', anonymous), 'matches/lost1_found1'))));
  it('blocks client writes', () => assertFails(setDoc(doc(db('tutor'), 'matches/x'), { lostOwnerId: 'tutor' })));
});

describe('queries used by the pages', () => {
  it('lets the tutor list their lost pets', () =>
    assertSucceeds(getDocs(query(collection(db('tutor'), 'lost_pets'), where('ownerId', '==', 'tutor')))));
  it('lets the tutor list their matches', () =>
    assertSucceeds(getDocs(query(collection(db('tutor'), 'matches'), where('lostOwnerId', '==', 'tutor')))));
  it('lets the finder list their matches', () =>
    assertSucceeds(getDocs(query(collection(db('finder'), 'matches'), where('foundOwnerId', '==', 'finder')))));
  it('refuses listing all matches', () => assertFails(getDocs(collection(db('tutor'), 'matches'))));
});

describe('existing collections with anonymous sessions', () => {
  it('blocks anonymous users from creating adoption listings', () =>
    assertFails(setDoc(doc(db('anon', anonymous), 'adoption_listings/l1'), {
      ownerId: 'anon', animalId: 'a', species: 'Cachorro', phone: '11999999999',
      isPublished: true, publicationConsent: true,
    })));
});

describe('storage', () => {
  it('lets an anonymous user upload a sighting photo to their own folder', () =>
    assertSucceeds(uploadBytes(ref(storage('anon', anonymous), 'found/anon/a.jpg'), jpeg(10), { contentType: 'image/jpeg' })));
  it('blocks uploads into another user folder', () =>
    assertFails(uploadBytes(ref(storage('anon', anonymous), 'found/other/a.jpg'), jpeg(10), { contentType: 'image/jpeg' })));
  it('blocks files of 10 MB or more', () =>
    assertFails(uploadBytes(ref(storage('tutor'), 'lost/tutor/a.jpg'), jpeg(10 * 1024 * 1024 + 1), { contentType: 'image/jpeg' })));
  it('blocks anonymous uploads to lost/', () =>
    assertFails(uploadBytes(ref(storage('anon', anonymous), 'lost/anon/a.jpg'), jpeg(10), { contentType: 'image/jpeg' })));
  it('blocks reading found photos directly', async () => {
    await env.withSecurityRulesDisabled((context) =>
      uploadBytes(ref(context.storage(), 'found/public/x.jpg'), jpeg(10), { contentType: 'image/jpeg' }));
    const { getBytes } = await import('firebase/storage');
    await assertFails(getBytes(ref(storage('tutor'), 'found/public/x.jpg')));
  });
});
