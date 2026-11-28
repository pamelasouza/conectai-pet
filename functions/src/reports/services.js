import { adminAuth } from '../admin.js';
import { embedImage } from '../ai/embed.js';
import { checkPhoto, compareAnimals } from '../ai/gemini.js';
import { forwardGeocode, reverseGeocode } from '../geo/geocode.js';

// External calls live behind one object so emulator tests can swap them for stubs.
export function createServices(overrides = {}) {
  return {
    embedImage,
    checkPhoto,
    compareAnimals,
    reverseGeocode,
    forwardGeocode,
    getUserEmail: async (uid) => (await adminAuth().getUser(uid)).email ?? '',
    now: () => new Date(),
    ...overrides,
  };
}
