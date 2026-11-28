import { HttpsError } from 'firebase-functions/v2/https';
import { MAPS_API_KEY, NO_STATE_MESSAGE } from '../config.js';

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

export function parseGeocodeResult(json) {
  const result = json?.status === 'OK' ? json.results?.[0] : null;
  const components = result?.address_components ?? [];
  const find = (type) => components.find((item) => item.types.includes(type));
  const country = find('country')?.short_name;
  const state = find('administrative_area_level_1')?.short_name;
  if (!result || country !== 'BR' || !state) throw new HttpsError('invalid-argument', NO_STATE_MESSAGE);

  const neighborhood = (find('sublocality_level_1') ?? find('sublocality'))?.long_name ?? '';
  // Street + neighborhood only: the house number would pinpoint someone's home.
  const approxAddress = [find('route')?.long_name, neighborhood].filter(Boolean).join(', ');
  return {
    state,
    city: find('administrative_area_level_2')?.long_name ?? '',
    neighborhood,
    approxAddress,
    location: { lat: result.geometry.location.lat, lng: result.geometry.location.lng },
  };
}

async function geocode(params) {
  const search = new URLSearchParams({ ...params, language: 'pt-BR', key: MAPS_API_KEY.value() });
  const response = await fetch(`${GEOCODE_URL}?${search}`);
  if (!response.ok) throw new HttpsError('unavailable', 'Serviço de endereços indisponível. Tente novamente.');
  return parseGeocodeResult(await response.json());
}

export function reverseGeocode(lat, lng) {
  return geocode({ latlng: `${lat},${lng}` });
}

export function forwardGeocode(address) {
  return geocode({ address, components: 'country:BR' });
}
