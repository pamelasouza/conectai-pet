import { describe, expect, it } from 'vitest';
import { parseGeocodeResult } from '../src/geo/geocode.js';

const component = (long_name, short_name, types) => ({ long_name, short_name, types });

const pinheiros = {
  status: 'OK',
  results: [{
    address_components: [
      component('123', '123', ['street_number']),
      component('Rua dos Pinheiros', 'R. dos Pinheiros', ['route']),
      component('Pinheiros', 'Pinheiros', ['sublocality_level_1', 'sublocality', 'political']),
      component('São Paulo', 'São Paulo', ['administrative_area_level_2', 'political']),
      component('São Paulo', 'SP', ['administrative_area_level_1', 'political']),
      component('Brasil', 'BR', ['country', 'political']),
    ],
    geometry: { location: { lat: -23.5617, lng: -46.6826 } },
  }],
};

describe('parseGeocodeResult', () => {
  it('extracts UF, city, neighborhood and a street-level address without house number', () => {
    expect(parseGeocodeResult(pinheiros)).toEqual({
      state: 'SP',
      city: 'São Paulo',
      neighborhood: 'Pinheiros',
      approxAddress: 'Rua dos Pinheiros, Pinheiros',
      location: { lat: -23.5617, lng: -46.6826 },
    });
  });

  it('rejects places outside Brazil', () => {
    const argentina = structuredClone(pinheiros);
    argentina.results[0].address_components[5] = component('Argentina', 'AR', ['country', 'political']);
    expect(() => parseGeocodeResult(argentina)).toThrow('Não conseguimos identificar o estado deste local.');
  });

  it('rejects empty results', () => {
    expect(() => parseGeocodeResult({ status: 'ZERO_RESULTS', results: [] }))
      .toThrow('Não conseguimos identificar o estado deste local.');
  });

  it('rejects a Brazilian result with no state', () => {
    const noState = structuredClone(pinheiros);
    noState.results[0].address_components.splice(4, 1);
    expect(() => parseGeocodeResult(noState)).toThrow('Não conseguimos identificar o estado deste local.');
  });
});
