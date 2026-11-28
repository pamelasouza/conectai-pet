import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { MAPS_API_KEY, REGION, TIME_ZONE } from './config.js';
import { makeHandlers } from './reports/callables.js';
import { createServices } from './reports/services.js';

const handlers = makeHandlers(createServices());
const callable = (handler) => onCall({
  region: REGION,
  enforceAppCheck: true,
  secrets: [MAPS_API_KEY],
  memory: '512MiB',
  timeoutSeconds: 120,
}, handler);

export const reportLost = callable(handlers.reportLost);
export const reportFound = callable(handlers.reportFound);
export const notifyTutor = callable(handlers.notifyTutor);
export const renewLostPet = callable(handlers.renewLostPet);
export const markLostPetFound = callable(handlers.markLostPetFound);

export const sendTutorDigests = onSchedule({ region: REGION, schedule: 'every 60 minutes', timeZone: TIME_ZONE }, () => handlers.sendTutorDigests());
export const lostPetLifecycle = onSchedule({ region: REGION, schedule: 'every day 09:00', timeZone: TIME_ZONE }, () => handlers.lostPetLifecycle());

export const mirrorAdoptionListing = onDocumentWritten({
  region: REGION,
  document: 'adoption_listings/{listingId}',
  secrets: [MAPS_API_KEY],
  memory: '512MiB',
  timeoutSeconds: 120,
}, (event) => handlers.mirrorAdoption(event.data?.before?.data() ?? null, event.data?.after?.data() ?? null, event.params.listingId));
