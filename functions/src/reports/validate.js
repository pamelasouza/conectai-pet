import { HttpsError } from 'firebase-functions/v2/https';
import { SPECIES } from '../config.js';

const DAY_MS = 86400000;
const FUTURE_TOLERANCE_MS = 5 * 60000;
const CONTACT_PATTERNS = {
  instagram: /^@?[A-Za-z0-9._]{1,30}$/,
  phone: /^\d{10,13}$/,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
};

const invalid = (message) => new HttpsError('invalid-argument', message);

function text(value, max, label) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result.length > max) throw invalid(`${label} deve ter no máximo ${max} caracteres.`);
  return result;
}

function photoPath(value, folder, uid) {
  const prefix = `${folder}/${uid}/`;
  if (typeof value !== 'string' || !value.startsWith(prefix) || value.includes('..') || value.length > 200) {
    throw invalid('Foto inválida. Envie a foto novamente.');
  }
  return value;
}

function place(value) {
  const { lat, lng, address } = value ?? {};
  if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  const typed = typeof address === 'string' ? address.trim() : '';
  if (typed.length >= 5 && typed.length <= 200) return { address: typed };
  throw invalid('Informe onde o animal estava.');
}

function species(value, required) {
  if (!required && (value === undefined || value === null || value === '')) return null;
  if (!SPECIES.includes(value)) throw invalid('Escolha Cachorro ou Gato.');
  return value;
}

export function validateLostInput(data, uid, now) {
  const name = text(data?.name, 30, 'O nome');
  if (!name) throw invalid('Informe o nome do pet.');
  const lostAt = new Date(data?.lostAt);
  if (Number.isNaN(lostAt.getTime())) throw invalid('Informe quando o pet sumiu.');
  if (lostAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) throw invalid('A data da perda não pode estar no futuro.');
  if (lostAt.getTime() < now.getTime() - 365 * DAY_MS) throw invalid('A data da perda deve ser do último ano.');
  return {
    name,
    species: species(data?.species, true),
    lostAt,
    photoPath: photoPath(data?.photoPath, 'lost', uid),
    notes: text(data?.notes, 200, 'As observações'),
    place: place(data?.place),
  };
}

export function validateFoundInput(data, auth) {
  const kind = data?.kind;
  if (kind !== 'sighting' && kind !== 'rescue') throw invalid('Tipo de registro inválido.');
  const input = {
    kind,
    species: species(data?.species, false),
    photoPath: photoPath(data?.photoPath, 'found', auth.uid),
    notes: text(data?.notes, 140, 'A observação'),
    place: place(data?.place),
  };
  if (kind === 'sighting') return input;

  if (auth.isAnonymous) throw new HttpsError('unauthenticated', 'Entre na sua conta para registrar um resgate.');
  const contactType = data?.contactType;
  const rawContact = typeof data?.contactValue === 'string' ? data.contactValue.trim() : '';
  const contactValue = contactType === 'phone' ? rawContact.replace(/\D/g, '') : rawContact;
  if (!CONTACT_PATTERNS[contactType]?.test(contactValue)) throw invalid('Informe um contato válido.');
  return { ...input, contactType, contactValue };
}
