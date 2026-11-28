import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../admin.js';
import { DIGEST_INTERVAL_MS, EMAIL_SCORE, RENEW_NOTICE_DAY, ACTIVE_DAYS } from '../config.js';
import { renewalEmail, tutorDigestEmail } from './emails.js';

const DAY_MS = 86400000;
const toMillis = (value) => (value instanceof Timestamp ? value.toMillis() : value ? new Date(value).getTime() : 0);

export function makeSchedulers(services) {
  async function sendTutorDigests() {
    const now = services.now();
    const pending = await db().collection('matches')
      .where('notifiedTutor', '==', false).where('score', '>=', EMAIL_SCORE).get();
    const byLost = Map.groupBy(pending.docs, (doc) => doc.data().lostId);

    for (const [lostId, docs] of byLost) {
      const lostRef = db().doc(`lost_pets/${lostId}`);
      const lost = (await lostRef.get()).data();
      if (!lost || lost.status !== 'active') continue;
      if (lost.lastEmailAt && now.getTime() - toMillis(lost.lastEmailAt) < DIGEST_INTERVAL_MS) continue;

      const matches = docs.map((doc) => doc.data()).sort((a, b) => b.score - a.score);
      const batch = db().batch();
      batch.set(db().collection('mail').doc(), tutorDigestEmail({ ...lost, id: lostId }, matches));
      docs.forEach((doc) => batch.update(doc.ref, { notifiedTutor: true }));
      batch.update(lostRef, { lastEmailAt: Timestamp.fromDate(now) });
      await batch.commit();
    }
  }

  async function lostPetLifecycle() {
    const now = services.now().getTime();
    const noticeBefore = (ACTIVE_DAYS - RENEW_NOTICE_DAY) * DAY_MS;
    const active = await db().collection('lost_pets')
      .where('status', '==', 'active').where('expiresAt', '<=', Timestamp.fromMillis(now + noticeBefore)).get();

    for (const doc of active.docs) {
      const lost = doc.data();
      if (toMillis(lost.expiresAt) <= now) {
        await doc.ref.update({ status: 'closed' });
      } else if (!lost.renewalEmailSentAt) {
        const batch = db().batch();
        batch.set(db().collection('mail').doc(), renewalEmail({ ...lost, id: doc.id }));
        batch.update(doc.ref, { renewalEmailSentAt: Timestamp.fromMillis(now) });
        await batch.commit();
      }
    }
  }

  return { sendTutorDigests, lostPetLifecycle };
}
