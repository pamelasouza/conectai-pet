import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

function app() {
  if (getApps().length) return getApps()[0];
  // In Cloud Functions FIREBASE_CONFIG carries the project and bucket; tests run on emulators.
  if (process.env.FIREBASE_CONFIG) return initializeApp();
  const projectId = process.env.GCLOUD_PROJECT ?? 'demo-cademeupet';
  return initializeApp({ projectId, storageBucket: `${projectId}.appspot.com` });
}

export const db = () => getFirestore(app());
export const bucket = () => getStorage(app()).bucket();
export const adminAuth = () => getAuth(app());
