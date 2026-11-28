import { describe, expect, it } from 'vitest';
import { formatSeenAt, finderMatchEmail, renewalEmail, tutorContactEmail, tutorDigestEmail } from '../src/notify/emails.js';

const lost = { id: 'L1', name: 'Paçoca', species: 'Cachorro', ownerEmail: 'tutor@example.com', neighborhood: 'Pinheiros', city: 'São Paulo' };
const match = {
  lostId: 'L1', foundId: 'F1', foundKind: 'sighting', score: 87, reason: 'mesma mancha no peito',
  seenAt: new Date('2026-11-23T17:05:00Z'), foundPlaceLabel: 'Rua dos Pinheiros, Pinheiros', distanceKm: 1.2,
  foundPhotoUrl: 'https://x/f.jpg', lostPhotoUrl: 'https://x/l.jpg', lostName: 'Paçoca', lostNeighborhood: 'Pinheiros', lostCity: 'São Paulo',
};

describe('formatSeenAt', () => {
  it('formats in São Paulo time', () => {
    expect(formatSeenAt(new Date('2026-11-23T17:05:00Z'))).toBe('23/11 às 14:05');
  });
});

describe('tutorDigestEmail', () => {
  it('lists every match with its percentage and place', () => {
    const email = tutorDigestEmail(lost, [match, { ...match, foundId: 'F2', score: 75 }]);
    expect(email.to).toBe('tutor@example.com');
    expect(email.message.subject).toBe('2 animais parecidos com Paçoca');
    expect(email.message.html).toContain('Parece 87% com o seu');
    expect(email.message.html).toContain('Parece 75% com o seu');
    expect(email.message.html).toContain('Visto na rua · 23/11 às 14:05 · Rua dos Pinheiros, Pinheiros · 1,2 km');
  });

  it('uses the singular for one match', () => {
    expect(tutorDigestEmail(lost, [match]).message.subject).toBe('1 animal parecido com Paçoca');
  });

  it('escapes HTML in user text', () => {
    expect(tutorDigestEmail({ ...lost, name: '<b>x</b>' }, [match]).message.html).not.toContain('<b>x</b>');
  });
});

describe('finderMatchEmail', () => {
  it('never includes the tutor e-mail', () => {
    const email = finderMatchEmail('finder@example.com', { ...match, foundKind: 'rescue' });
    expect(email.to).toBe('finder@example.com');
    expect(JSON.stringify(email)).not.toContain('tutor@example.com');
    expect(email.message.html).toContain('parece 87% com um pet procurado');
    expect(email.message.html).toContain('#/meus-matches');
  });
});

describe('tutorContactEmail', () => {
  it('passes along the finder chosen contact', () => {
    const email = tutorContactEmail(lost, match, { type: 'instagram', value: '@lar.temp' });
    expect(email.message.html).toContain('quer falar com você');
    expect(email.message.html).toContain('Instagram: @lar.temp');
  });
});

describe('renewalEmail', () => {
  it('links to the renewal page', () => {
    expect(renewalEmail(lost).message.html).toContain('https://www.conectaipet.com.br/#/meus-procurados?renovar=L1');
  });
});
