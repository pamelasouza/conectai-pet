import { Timestamp } from 'firebase-admin/firestore';
import { SITE_URL, TIME_ZONE } from '../config.js';

const KIND_LABEL = { sighting: 'Visto na rua', rescue: 'Lar temporário', adoption: 'Para adoção' };
const CONTACT_LABEL = { instagram: 'Instagram', phone: 'Telefone', email: 'E-mail' };

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
));
const toDate = (value) => (value instanceof Timestamp ? value.toDate() : new Date(value));

export function formatSeenAt(value) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', {
    timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(toDate(value)).map((part) => [part.type, part.value]));
  return `${parts.day}/${parts.month} às ${parts.hour}:${parts.minute}`;
}

const formatKm = (km) => (km === null || km === undefined ? '' : `${String(km).replace('.', ',')} km`);

function layout(title, body) {
  return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#12343b">
<h2 style="color:#1f6f6a">${title}</h2>${body}
<p style="color:#6b7c80;font-size:12px">ConectAI Pet · ${SITE_URL}</p></div>`;
}

function matchLine(match) {
  return [KIND_LABEL[match.foundKind], formatSeenAt(match.seenAt), match.foundPlaceLabel, formatKm(match.distanceKm)]
    .filter(Boolean).join(' · ');
}

export function tutorDigestEmail(lost, matches) {
  const subject = matches.length === 1
    ? `1 animal parecido com ${lost.name}`
    : `${matches.length} animais parecidos com ${lost.name}`;
  const items = matches.map((match) => `<div style="margin:16px 0;padding:12px;border:1px solid #d8e6e4;border-radius:12px">
<img src="${escape(match.foundPhotoUrl)}" alt="" width="240" style="border-radius:8px;display:block">
<p><strong>Parece ${match.score}% com o seu</strong><br>${escape(match.reason)}</p>
<p>${escape(matchLine(match))}</p></div>`).join('');
  return {
    to: lost.ownerEmail,
    message: {
      subject,
      html: layout(`Encontramos animais parecidos com ${escape(lost.name)}`, `${items}
<p><a href="${SITE_URL}/#/meus-procurados">Ver todos os resultados</a></p>
<p style="font-size:13px">A porcentagem indica semelhança visual, não certeza. Confira antes de ir ao local.</p>`),
    },
  };
}

export function finderMatchEmail(to, match) {
  const place = [match.lostNeighborhood, match.lostCity].filter(Boolean).join(', ');
  return {
    to,
    message: {
      subject: 'Um pet procurado parece com o animal que você cadastrou',
      html: layout('Este animal pode ter um tutor procurando', `
<img src="${escape(match.lostPhotoUrl)}" alt="" width="240" style="border-radius:8px;display:block">
<p>O animal que você cadastrou parece ${match.score}% com um pet procurado${place ? ` que sumiu em ${escape(place)}` : ''}.</p>
<p><a href="${SITE_URL}/#/meus-matches">Ver e avisar o tutor</a></p>`),
    },
  };
}

export function tutorContactEmail(lost, match, contact) {
  return {
    to: lost.ownerEmail,
    message: {
      subject: `Alguém quer falar com você sobre ${lost.name}`,
      html: layout('Quem está com um animal parecido com o seu quer falar com você', `
<img src="${escape(match.foundPhotoUrl)}" alt="" width="240" style="border-radius:8px;display:block">
<p><strong>Parece ${match.score}% com o seu</strong> · ${escape(matchLine(match))}</p>
<p>${CONTACT_LABEL[contact.type] ?? 'Contato'}: ${escape(contact.value)}</p>
<p style="font-size:13px">Nunca faça pagamentos antes de ver o animal pessoalmente.</p>`),
    },
  };
}

export function renewalEmail(lost) {
  return {
    to: lost.ownerEmail,
    message: {
      subject: `A busca por ${lost.name} termina em 5 dias`,
      html: layout(`Continuar procurando ${escape(lost.name)}?`, `
<p>Sua busca fica ativa por 60 dias. Para continuar recebendo avisos por mais 60 dias:</p>
<p><a href="${SITE_URL}/#/meus-procurados?renovar=${encodeURIComponent(lost.id)}">Continuar procurando</a></p>`),
    },
  };
}
