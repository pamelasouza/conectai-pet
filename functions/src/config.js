import { defineSecret } from 'firebase-functions/params';

export const REGION = 'southamerica-east1';
export const VERTEX_LOCATION = 'us-central1';
export const GEMINI_MODEL = 'gemini-3.7-flash';
export const EMBED_DIM = 1408;
export const KNN_LIMIT = 20;
export const MIN_SIMILARITY = 0.70;
export const MAX_GEMINI_PAIRS = 5;
export const SHOW_SCORE = 50;
export const EMAIL_SCORE = 70;
export const SEEN_MARGIN_MS = 2 * 86400000;
export const DIGEST_INTERVAL_MS = 6 * 3600000;
export const ACTIVE_DAYS = 60;
export const RENEW_NOTICE_DAY = 55;
export const SIGHTINGS_PER_DAY = 20;
export const SPECIES = ['Cachorro', 'Gato'];
export const DISTANCE_PENALTY_PER_KM = 0.002;
export const MAX_DISTANCE_PENALTY = 0.10;
export const SITE_URL = 'https://www.conectaipet.com.br';
export const TIME_ZONE = 'America/Sao_Paulo';
export const PHOTO_REJECTED_MESSAGE = 'Não encontramos um cão ou gato nesta foto. Fotografe só o animal, sem pessoas em destaque.';
export const NO_STATE_MESSAGE = 'Não conseguimos identificar o estado deste local.';

export const MAPS_API_KEY = defineSecret('MAPS_API_KEY');
