import {
  collection,
  db,
  doc,
  getDocs,
  getDownloadURL,
  query,
  ref,
  serverTimestamp,
  storage,
  uploadBytes,
  where,
  writeBatch,
} from '../../services/firebase.js';
import adoptionMaskUrl from '../../assets/mascara.png';
import {
  deleteAdoptionSessionMedia,
  loadAdoptionSessionMedia,
  saveAdoptionSessionMedia,
} from './adoption-session.js';

const sessionIdKey = 'cademeupet:adoption-session-id';
// Artwork coordinates match mascara.png (1080 × 1920). The photo shows through the
// transparent arch (y 176–1431); the teal band below holds the texts and the cream
// footer holds the contact line.
const artworkWidth = 1080;
const artworkHeight = 1920;
const photoArea = { x: 0, y: 170, width: 1080, height: 1270 };
// The name sits on the wave, overlapping the bottom of the photo; details fill the band below it.
const artNameBaseline = 1452;
// quoteWidth is narrower so the description, the lowest text, clears the heart at bottom left.
const artTextArea = { top: 1478, bottom: 1838, width: 920, quoteWidth: 840 };
const artFooterBaseline = 1886;
const maxPhotoZoom = 3;
const clamp = (value, min, max) => Math.min(max, Math.max(min, Number(value) || 0));
const sessionDraftKey = 'cademeupet:adoption-draft';
// Diseases with a positive/negative test, offered per species; "Outra" is always available.
const testedDiseasesBySpecies = { Gato: ['FIV', 'FeLV'], Cachorro: ['Leishmaniose'] };
const testedDiseases = Object.values(testedDiseasesBySpecies).flat();

export const adoptionCharacteristics = ['Carinhoso', 'Brincalhão', 'Dengoso', 'Calmo', 'Medroso', 'Dócil', 'Independente', 'Protetor', 'Sociável', 'Agitado', 'Desconfiado', 'Tranquilo', 'Bravo', 'Forte', 'Ativo', 'Arisco'];

const feminineCharacteristics = {
  Carinhoso: 'Carinhosa', Brincalhão: 'Brincalhona', Dengoso: 'Dengosa', Calmo: 'Calma', Medroso: 'Medrosa',
  Protetor: 'Protetora', Agitado: 'Agitada', Desconfiado: 'Desconfiada', Tranquilo: 'Tranquila', Bravo: 'Brava',
  Ativo: 'Ativa', Arisco: 'Arisca', Castrado: 'Castrada', Desparasitado: 'Desparasitada', Vermifugado: 'Vermifugada',
};

// Characteristics are stored in the masculine form; 'Ativa' is the legacy stored value for 'Ativo'.
export function genderedCharacteristic(characteristic, sex) {
  const canonical = characteristic === 'Ativa' ? 'Ativo' : characteristic;
  return sex === 'Fêmea' ? feminineCharacteristics[canonical] ?? canonical : canonical;
}

// Ages are stored as typed ("1", "2,5") with a plural unit; exactly one reads in the singular.
function formatAge(age, unit) {
  const isOne = Number(String(age).replace(',', '.')) === 1;
  const singular = { anos: 'ano', meses: 'mês' };
  return `${age} ${isOne ? singular[unit] ?? unit : unit}`;
}

function normalizeListingName(name) {
  return name.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR');
}

function normalizeListingPhone(phone) {
  return phone.replace(/\D/g, '');
}

async function createListingId(ownerId, name, phone) {
  const identity = new TextEncoder().encode(`${ownerId}\0${normalizeListingName(name)}\0${normalizeListingPhone(phone)}`);
  const digest = await crypto.subtle.digest('SHA-256', identity);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const withAdoption = (Base) => class extends Base {
  async claimAdoptionSession() {
    let sessionId = sessionStorage.getItem(sessionIdKey);
    let isNewSession = !sessionId;
    sessionId ||= crypto.randomUUID();

    if (navigator.locks) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const acquired = await this.acquireAdoptionSessionLock(sessionId);
        if (acquired) {
          if (isNewSession) sessionStorage.removeItem(sessionDraftKey);
          sessionStorage.setItem(sessionIdKey, sessionId);
          this._adoptionSessionId = sessionId;
          return;
        }
        isNewSession = true;
        sessionId = crypto.randomUUID();
      }
      throw new Error('Não foi possível reservar uma sessão exclusiva para esta aba.');
    }

    if (window.opener) {
      isNewSession = true;
      sessionId = crypto.randomUUID();
    }
    if (isNewSession) sessionStorage.removeItem(sessionDraftKey);
    sessionStorage.setItem(sessionIdKey, sessionId);
    this._adoptionSessionId = sessionId;
  }

  acquireAdoptionSessionLock(sessionId) {
    return new Promise((resolve, reject) => {
      navigator.locks.request(`cademeupet-adoption:${sessionId}`, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          resolve(false);
          return;
        }

        let releaseLock;
        const lockReleased = new Promise((done) => {
          releaseLock = done;
        });
        this._releaseAdoptionSessionLock = releaseLock;
        resolve(true);
        await lockReleased;
      }).catch(reject);
    });
  }

  releaseAdoptionSessionLock() {
    this._releaseAdoptionSessionLock?.();
    this._releaseAdoptionSessionLock = null;
  }

  async restoreAdoptionSession() {
    try {
      await this.claimAdoptionSession();

      const savedDraft = sessionStorage.getItem(sessionDraftKey);
      if (savedDraft) {
        const session = JSON.parse(savedDraft);
        if (!session.draft || typeof session.draft !== 'object') {
          throw new Error('Os dados salvos do formulário estão inválidos.');
        }
        this.adoptionDraft = {
          ...this.emptyAdoptionDraft(),
          ...session.draft,
          publishToGallery: session.draft.publishToGallery === true,
          size: session.draft.species === 'Cachorro' ? session.draft.size || '' : '',
          careTreatments: Array.isArray(session.draft.careTreatments) ? session.draft.careTreatments : [],
          vaccinations: Array.isArray(session.draft.vaccinations) ? session.draft.vaccinations : [],
          preExistingDiseases: Array.isArray(session.draft.preExistingDiseases) ? session.draft.preExistingDiseases : [],
          diseaseResults: session.draft.diseaseResults && typeof session.draft.diseaseResults === 'object' ? session.draft.diseaseResults : {},
          characteristics: Array.isArray(session.draft.characteristics) ? session.draft.characteristics : [],
          getsAlongWith: Array.isArray(session.draft.getsAlongWith)
            ? session.draft.getsAlongWith
            : [
              ...(session.draft.getsAlongWithAnimals === 'Sim' ? ['Cachorros', 'Gatos'] : []),
              ...(session.draft.getsAlongWithChildren === 'Sim' ? ['Crianças'] : []),
            ],
        };
        this.adoptionStateSearch = typeof session.stateSearch === 'string' ? session.stateSearch : '';
        this.adoptionShareMessage = typeof session.shareMessage === 'string' ? session.shareMessage : '';
      }

      const media = await loadAdoptionSessionMedia(this._adoptionSessionId);
      if (media?.photo instanceof Blob) {
        const file = new File([media.photo], media.photoName || 'foto-animal', {
          type: media.photoType || media.photo.type || 'image/jpeg',
        });
        this.adoptionPhotos = [{ file, url: URL.createObjectURL(file) }];
      }

      if (this.adoptionDraft.state) {
        const city = this.adoptionDraft.city;
        const state = this.adoptionDraft.state;
        await this.loadAdoptionCities(state);
        this.adoptionDraft = { ...this.adoptionDraft, city };
      }
    } catch (error) {
      console.error('Não foi possível restaurar a sessão de adoção:', error);
      this.adoptionError = 'Não foi possível restaurar seus dados nesta aba.';
    } finally {
      this._adoptionSessionReady = true;
      this.requestUpdate();
    }
  }

  persistAdoptionSession(changedProperties) {
    if (!this._adoptionSessionReady || !this._adoptionSessionId) return;

    if (changedProperties.has('adoptionDraft')
      || changedProperties.has('adoptionStateSearch')
      || changedProperties.has('adoptionShareMessage')) {
      try {
        sessionStorage.setItem(sessionDraftKey, JSON.stringify({
          draft: this.adoptionDraft,
          stateSearch: this.adoptionStateSearch,
          shareMessage: this.adoptionShareMessage,
        }));
      } catch (error) {
        console.error('Não foi possível salvar o rascunho da adoção:', error);
        this.adoptionError = 'Não foi possível salvar o rascunho nesta aba.';
      }
    }

    if (changedProperties.has('adoptionPhotos')) {
      const sessionId = this._adoptionSessionId;
      const photo = this.adoptionPhotos[0]?.file || null;
      const media = {
        photo,
        photoName: photo?.name || '',
        photoType: photo?.type || '',
      };
      this._adoptionMediaSaveQueue = this._adoptionMediaSaveQueue
        .then(() => saveAdoptionSessionMedia(sessionId, media))
        .catch((error) => {
          console.error('Não foi possível salvar a foto da adoção:', error);
          this.adoptionError = 'Não foi possível salvar a foto nesta aba. Mantenha esta página aberta.';
        });
    }
  }

  beginFreshAdoptionSession() {
    try {
      sessionStorage.removeItem(sessionDraftKey);
    } catch (error) {
      console.error('Não foi possível reiniciar a sessão de adoção:', error);
      this.adoptionError = 'Não foi possível reiniciar o formulário. Tente novamente.';
      return false;
    }

    if (this._adoptionSessionId) {
      const sessionId = this._adoptionSessionId;
      this._adoptionMediaSaveQueue = this._adoptionMediaSaveQueue
        .then(() => deleteAdoptionSessionMedia(sessionId))
        .catch((error) => {
          console.error('Não foi possível limpar os dados da sessão anterior:', error);
          this.adoptionError = 'O formulário foi reiniciado, mas os dados locais antigos não puderam ser removidos.';
        });
    }
    return true;
  }

  emptyAdoptionDraft() {
    return {
      name: '', species: '', sex: '', size: '', age: '', ageUnknown: false, ageUnit: 'anos', isNeutered: '', careTreatments: [], vaccinations: [], vaccinationOther: '',
      preExistingDiseases: [], preExistingDiseaseOther: '', diseaseResults: {},
      characteristics: [], description: '', getsAlongWith: [],
      neighborhood: '', state: '', city: '', responsibleName: '', phone: '', publishToGallery: false,
      ...this.defaultAdoptionPhotoAdjustment(),
    };
  }

  updateAdoptionField(field, event) {
    let value = event.target.value;
    if (field === 'phone') value = this.maskPhone(value);
    if (field === 'description') value = value.slice(0, 70);
    if (field === 'age') {
      value = value.replace(/[^\d,]/g, '');
      const commaIndex = value.indexOf(',');
      if (commaIndex !== -1) {
        value = `${value.slice(0, commaIndex + 1)}${value.slice(commaIndex + 1).replace(/,/g, '').slice(0, 2)}`;
      }
      value = value.slice(0, 5);
    }
    if (field === 'name') {
      value = value.trimStart();
      const words = value.trimEnd().split(/\s+/).filter(Boolean);
      if (words.length > 3) value = words.slice(0, 3).join(' ');
    }
    if (field === 'responsibleName') value = value.slice(0, 15);
    const nextDraft = { ...this.adoptionDraft, [field]: value };
    if (field === 'species') {
      if (value !== 'Cachorro') nextDraft.size = '';
      const availableVaccinations = this.adoptionVaccinationOptions(value);
      nextDraft.vaccinations = nextDraft.vaccinations.filter((item) => availableVaccinations.includes(item));
      if (!nextDraft.vaccinations.includes('Outra')) nextDraft.vaccinationOther = '';
      const availableDiseases = this.adoptionDiseaseOptions(value);
      nextDraft.preExistingDiseases = nextDraft.preExistingDiseases.filter((item) => availableDiseases.includes(item));
      nextDraft.diseaseResults = Object.fromEntries(Object.entries(nextDraft.diseaseResults)
        .filter(([item]) => availableDiseases.includes(item)));
    }
    this.adoptionDraft = nextDraft;
  }

  toggleAdoptionGalleryPublication(event) {
    this.adoptionDraft = {
      ...this.adoptionDraft,
      publishToGallery: event.target.checked,
    };
  }

  toggleAgeUnknown(event) {
    this.adoptionDraft = {
      ...this.adoptionDraft,
      ageUnknown: event.target.checked,
      age: '',
    };
  }

  async updateAdoptionStateSearch(event) {
    const value = event.target.value;
    this.adoptionStateSearch = value;
    const normalizedValue = value.trim().toLocaleLowerCase('pt-BR');
    const state = this.constructor.brazilStates.find(([code, name]) =>
      code.toLocaleLowerCase('pt-BR') === normalizedValue
      || name.toLocaleLowerCase('pt-BR') === normalizedValue,
    );
    if (!state) {
      this.adoptionCityRequestId++;
      this.adoptionCityLoading = false;
      this.adoptionDraft = { ...this.adoptionDraft, state: '', city: '' };
      this.adoptionCities = [];
      this.adoptionCityError = '';
      return;
    }
    this.adoptionStateSearch = state[1];
    if (this.adoptionDraft.state === state[0]) return;
    await this.loadAdoptionCities(state[0]);
  }

  async loadAdoptionCities(state) {
    const requestId = ++this.adoptionCityRequestId;
    this.adoptionDraft = { ...this.adoptionDraft, state, city: '' };
    this.adoptionCities = [];
    this.adoptionCityError = '';
    this.adoptionStateSearch = this.constructor.brazilStates.find(([code]) => code === state)?.[1] || '';
    if (!state) return;

    this.adoptionCityLoading = true;
    try {
      const response = await fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${state}/municipios?orderBy=nome`);
      if (!response.ok) throw new Error('Falha ao carregar municípios');
      const cities = await response.json();
      if (requestId === this.adoptionCityRequestId) this.adoptionCities = cities;
    } catch (error) {
      if (requestId !== this.adoptionCityRequestId) return;
      console.error(error);
      this.adoptionCityError = 'Não foi possível carregar as cidades. Tente selecionar o estado novamente.';
    } finally {
      if (requestId === this.adoptionCityRequestId) this.adoptionCityLoading = false;
    }
  }

  static brazilStates = [
    ['AC', 'Acre'], ['AL', 'Alagoas'], ['AP', 'Amapá'], ['AM', 'Amazonas'], ['BA', 'Bahia'],
    ['CE', 'Ceará'], ['DF', 'Distrito Federal'], ['ES', 'Espírito Santo'], ['GO', 'Goiás'],
    ['MA', 'Maranhão'], ['MT', 'Mato Grosso'], ['MS', 'Mato Grosso do Sul'], ['MG', 'Minas Gerais'],
    ['PA', 'Pará'], ['PB', 'Paraíba'], ['PR', 'Paraná'], ['PE', 'Pernambuco'], ['PI', 'Piauí'],
    ['RJ', 'Rio de Janeiro'], ['RN', 'Rio Grande do Norte'], ['RS', 'Rio Grande do Sul'],
    ['RO', 'Rondônia'], ['RR', 'Roraima'], ['SC', 'Santa Catarina'], ['SP', 'São Paulo'],
    ['SE', 'Sergipe'], ['TO', 'Tocantins'],
  ];

  async fillAdoptionTestData() {
    this.adoptionTestDataLoading = true;
    this.adoptionError = '';
    try {
      const [citiesResponse, photoResponse] = await Promise.all([
        fetch('https://servicodados.ibge.gov.br/api/v1/localidades/estados/SP/municipios?orderBy=nome'),
        fetch('https://images.unsplash.com/photo-1552053831-71594a27632d?auto=format&fit=crop&w=1200&q=85'),
      ]);
      if (!citiesResponse.ok || !photoResponse.ok) throw new Error('Falha ao carregar os dados de demonstração.');

      const [cities, photoBlob] = await Promise.all([citiesResponse.json(), photoResponse.blob()]);
      const photoFile = new File([photoBlob], 'foto-teste-cachorro.jpg', { type: photoBlob.type || 'image/jpeg' });
      const city = cities.find((item) => item.nome === 'Campinas')?.nome || cities[0]?.nome || '';
      for (const photo of this.adoptionPhotos) if (photo.url) URL.revokeObjectURL(photo.url);

      this.adoptionCities = cities;
      this.adoptionCityError = '';
      this.adoptionDraft = {
        ...this.emptyAdoptionDraft(),
        name: 'Tiquinho Demo',
        species: 'Cachorro',
        sex: 'Macho',
        size: 'Pequeno',
        age: '2,5',
        ageUnit: 'anos',
        isNeutered: 'Sim',
        vaccinations: ['V8/V10 (cachorro)', 'Antirrábica (cachorro/gato)'],
        characteristics: ['Carinhoso', 'Brincalhão', 'Calmo'],
        description: 'Muito companheiro e adora passear.',
        getsAlongWith: ['Cachorros', 'Crianças'],
        neighborhood: 'Centro',
        state: 'SP',
        city,
        responsibleName: 'Pessoa Teste',
        phone: this.maskPhone('11988887777'),
      };
      this.adoptionStateSearch = 'São Paulo';
      this.adoptionPhotos = [{ file: photoFile, url: URL.createObjectURL(photoFile) }];
      this.adoptionPreviewUrl = '';
    } catch (error) {
      console.error(error);
      this.adoptionError = 'Não foi possível carregar os dados de teste. Verifique sua conexão e tente novamente.';
    } finally {
      this.adoptionTestDataLoading = false;
    }
  }

  adoptionDiseaseOptions(species = this.adoptionDraft.species) {
    return [...(testedDiseasesBySpecies[species] ?? []), 'Outra'];
  }

  adoptionVaccinationOptions(species = this.adoptionDraft.species) {
    const all = [
      'V8/V10 (cachorro)',
      'Antirrábica (cachorro/gato)',
      'Tríplice felina (gato)',
      'Quádrupla felina (gato)',
      'Quíntupla felina (gato)',
      'Não tomou',
      'Não sei',
      'Outra',
    ];
    if (species === 'Cachorro') {
      return all.filter((item) => item.includes('cachorro') || ['Não tomou', 'Não sei', 'Outra'].includes(item));
    }
    if (species === 'Gato') {
      return all.filter((item) => item.includes('gato') || ['Não tomou', 'Não sei', 'Outra'].includes(item));
    }
    return all;
  }

  maskPhone(value) {
    const digits = value.replace(/[^0-9]/g, '').slice(0, 11);
    if (digits.length <= 2) return digits.length ? `(${digits}` : '';
    const areaCode = `(${digits.slice(0, 2)})`;
    const subscriber = digits.slice(2);
    const isMobile = subscriber.startsWith('9');
    const prefixLength = isMobile ? 5 : 4;
    if (subscriber.length <= prefixLength) return `${areaCode} ${subscriber}`;
    return `${areaCode} ${subscriber.slice(0, prefixLength)}-${subscriber.slice(prefixLength)}`;
  }

  capitalizeWords(value) {
    return value
      .trim()
      .toLowerCase()
      .replace(/(^|\s|[-'])\S/g, (character) => character.toUpperCase());
  }

  toggleVaccination(vaccination) {
    const selected = this.adoptionDraft.vaccinations.includes(vaccination);
    let vaccinations;
    if (selected) {
      vaccinations = this.adoptionDraft.vaccinations.filter((item) => item !== vaccination);
    } else if (['Não tomou', 'Não sei'].includes(vaccination)) {
      vaccinations = [vaccination];
    } else {
      vaccinations = this.adoptionDraft.vaccinations.filter((item) => !['Não tomou', 'Não sei'].includes(item));
      vaccinations = [...vaccinations, vaccination];
    }
    this.adoptionDraft = {
      ...this.adoptionDraft,
      vaccinations,
      vaccinationOther: vaccination === 'Outra' && selected ? '' : this.adoptionDraft.vaccinationOther,
    };
  }

  togglePreExistingDisease(disease) {
    const selected = this.adoptionDraft.preExistingDiseases.includes(disease);
    let preExistingDiseases;
    if (disease === 'Nenhuma') {
      preExistingDiseases = selected ? [] : ['Nenhuma'];
    } else {
      preExistingDiseases = this.adoptionDraft.preExistingDiseases.filter((item) => item !== 'Nenhuma');
      preExistingDiseases = selected
        ? preExistingDiseases.filter((item) => item !== disease)
        : [...preExistingDiseases, disease];
    }
    this.adoptionDraft = {
      ...this.adoptionDraft,
      preExistingDiseases,
      preExistingDiseaseOther: preExistingDiseases.includes('Outra')
        ? this.adoptionDraft.preExistingDiseaseOther
        : '',
      // Keep test results only for the diseases that are still selected.
      diseaseResults: Object.fromEntries(Object.entries(this.adoptionDraft.diseaseResults)
        .filter(([item]) => preExistingDiseases.includes(item))),
    };
  }

  updateDiseaseResult(disease, result) {
    this.adoptionDraft = { ...this.adoptionDraft, diseaseResults: { ...this.adoptionDraft.diseaseResults, [disease]: result } };
    this.adoptionPreviewUrl = '';
  }

  toggleCareTreatment(item) {
    const careTreatments = this.adoptionDraft.careTreatments.includes(item)
      ? this.adoptionDraft.careTreatments.filter((value) => value !== item)
      : [...this.adoptionDraft.careTreatments, item];
    this.adoptionDraft = { ...this.adoptionDraft, careTreatments };
  }

  toggleCompatibility(item) {
    const getsAlongWith = this.adoptionDraft.getsAlongWith.includes(item)
      ? this.adoptionDraft.getsAlongWith.filter((value) => value !== item)
      : [...this.adoptionDraft.getsAlongWith, item];
    this.adoptionDraft = { ...this.adoptionDraft, getsAlongWith };
  }

  toggleCharacteristic(characteristic) {
    const isSelected = this.adoptionDraft.characteristics.includes(characteristic);
    if (!isSelected && this.adoptionDraft.characteristics.length >= 3) {
      this.adoptionError = 'Selecione no máximo 3 características de personalidade.';
      return;
    }
    const selected = isSelected
      ? this.adoptionDraft.characteristics.filter((item) => item !== characteristic)
      : [...this.adoptionDraft.characteristics, characteristic];
    this.adoptionDraft = { ...this.adoptionDraft, characteristics: selected };
    this.adoptionError = '';
  }

  async handleAdoptionPhotos(event) {
    const incoming = [...event.target.files];
    const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
    const valid = incoming.filter((file) => validTypes.includes(file.type) && file.size <= 8 * 1024 * 1024);
    if (valid.length !== incoming.length) {
      this.adoptionError = 'Envie uma imagem JPG, JPEG, PNG ou WebP com até 8 MB.';
    } else this.adoptionError = '';
    for (const photo of this.adoptionPhotos) if (photo.url) URL.revokeObjectURL(photo.url);
    this.adoptionPhotos = valid.slice(0, 1).map((file) => ({ file, url: URL.createObjectURL(file) }));
    this.adoptionDraft = { ...this.adoptionDraft, ...this.defaultAdoptionPhotoAdjustment() };
    this.adoptionPreviewUrl = '';
  }

  removeAdoptionPhoto(index) {
    const photo = this.adoptionPhotos[index];
    if (photo?.url) URL.revokeObjectURL(photo.url);
    this.adoptionPhotos = this.adoptionPhotos.filter((_, itemIndex) => itemIndex !== index);
    this.adoptionDraft = { ...this.adoptionDraft, ...this.defaultAdoptionPhotoAdjustment() };
    this.adoptionPreviewUrl = '';
    this._adoptionGalleryPublishPending = false;
  }

  restartAdoptionForm(event) {
    if (!this.beginFreshAdoptionSession()) return;
    this._adoptionGalleryPublishPending = false;
    event.currentTarget.form?.reset();
    for (const photo of this.adoptionPhotos) {
      if (photo.url) URL.revokeObjectURL(photo.url);
    }
    this.adoptionPhotos = [];
    this.adoptionDraft = this.emptyAdoptionDraft();
    this.adoptionCities = [];
    this.adoptionStateSearch = '';
    this.adoptionCityRequestId++;
    this.adoptionCityLoading = false;
    this.adoptionCityError = '';
    this.adoptionError = '';
    this.adoptionPreviewUrl = '';
    this.adoptionShareMessage = '';
    this.adoptionGalleryError = '';
    this.adoptionGalleryMessage = '';
    this.adoptionGalleryLoading = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async optimizeImage(file, maxSize = 1600) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  }

  defaultAdoptionPhotoAdjustment() {
    return { photoZoom: 1, photoOffsetX: 0, photoOffsetY: 0 };
  }

  // Source rectangle of the photo shown inside the art frame. Offsets range from -1 to 1
  // across the part of the image that overflows the frame at the current zoom.
  adoptionPhotoCrop(image) {
    const zoom = clamp(this.adoptionDraft.photoZoom, 1, maxPhotoZoom);
    const scale = Math.max(photoArea.width / image.width, photoArea.height / image.height) * zoom;
    const width = photoArea.width / scale;
    const height = photoArea.height / scale;
    const maxX = (image.width - width) / 2;
    const maxY = (image.height - height) / 2;
    return {
      scale, width, height, maxX, maxY,
      x: maxX + clamp(this.adoptionDraft.photoOffsetX, -1, 1) * maxX,
      y: maxY + clamp(this.adoptionDraft.photoOffsetY, -1, 1) * maxY,
    };
  }

  // Draws background, adjusted photo and mask in artwork coordinates.
  drawAdoptionArtBase(ctx, image, mask) {
    ctx.fillStyle = '#fdf5e8';
    ctx.fillRect(0, 0, artworkWidth, artworkHeight);
    const crop = this.adoptionPhotoCrop(image);
    ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, photoArea.x, photoArea.y, photoArea.width, photoArea.height);
    ctx.drawImage(mask, 0, 0, artworkWidth, artworkHeight);
  }

  loadCachedImage(url) {
    this._adoptionImageCache ??= new Map();
    if (!this._adoptionImageCache.has(url)) {
      const loading = this.loadImage(url);
      loading.catch(() => this._adoptionImageCache.delete(url));
      this._adoptionImageCache.set(url, loading);
    }
    return this._adoptionImageCache.get(url);
  }

  async renderAdoptionPhotoPreview() {
    const canvas = this.querySelector('.adoption-photo-preview canvas');
    const photoUrl = this.adoptionPhotos[0]?.url;
    if (!canvas || !photoUrl) return;
    const requestId = (this._adoptionPreviewRequestId = (this._adoptionPreviewRequestId || 0) + 1);
    try {
      const [image, mask] = await Promise.all([this.loadCachedImage(photoUrl), this.loadCachedImage(adoptionMaskUrl)]);
      if (requestId !== this._adoptionPreviewRequestId) return;
      this._adoptionPreviewImage = image;
      const ctx = canvas.getContext('2d');
      const artworkScale = canvas.width / artworkWidth;
      ctx.setTransform(artworkScale, 0, 0, artworkScale, 0, 0);
      this.drawAdoptionArtBase(ctx, image, mask);
    } catch (error) {
      console.error('Não foi possível montar a prévia da foto:', error);
    }
  }

  updateAdoptionPhotoAdjustment(changes) {
    this.adoptionDraft = { ...this.adoptionDraft, ...changes };
    this.adoptionPreviewUrl = '';
  }

  startAdoptionPhotoDrag(event) {
    if (!this._adoptionPreviewImage) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    this._adoptionPhotoDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  }

  moveAdoptionPhotoDrag(event) {
    const drag = this._adoptionPhotoDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const crop = this.adoptionPhotoCrop(this._adoptionPreviewImage);
    // Screen pixels → artwork units → source image pixels → offset fraction.
    const artworkPerPixel = artworkWidth / event.currentTarget.getBoundingClientRect().width;
    const toOffset = (delta, max) => (max > 0 ? (delta * artworkPerPixel) / crop.scale / max : 0);
    this.updateAdoptionPhotoAdjustment({
      photoOffsetX: clamp(this.adoptionDraft.photoOffsetX - toOffset(event.clientX - drag.x, crop.maxX), -1, 1),
      photoOffsetY: clamp(this.adoptionDraft.photoOffsetY - toOffset(event.clientY - drag.y, crop.maxY), -1, 1),
    });
    drag.x = event.clientX;
    drag.y = event.clientY;
  }

  endAdoptionPhotoDrag() {
    this._adoptionPhotoDrag = null;
  }

  nudgeAdoptionPhoto(event) {
    const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!steps) return;
    event.preventDefault();
    this.updateAdoptionPhotoAdjustment({
      photoOffsetX: clamp(this.adoptionDraft.photoOffsetX - steps[0] * 0.05, -1, 1),
      photoOffsetY: clamp(this.adoptionDraft.photoOffsetY - steps[1] * 0.05, -1, 1),
    });
  }

  loadImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = url;
    });
  }

  async generateAdoptionArt() {
    const draft = this.adoptionDraft;
    this._adoptionGalleryPublishPending = false;
    this.adoptionPreviewUrl = '';
    this.adoptionGalleryError = '';
    this.adoptionGalleryMessage = '';
    if (draft.description.length > 70) {
      this.adoptionError = 'A descrição complementar pode ter no máximo 70 caracteres.';
      return;
    }
    const nameValid = draft.name.trim();
    const nameWordCount = draft.name.trim().split(/\s+/).filter(Boolean).length;
    const cityValid = this.adoptionCities.some((city) => city.nome.toLocaleLowerCase('pt-BR') === draft.city.trim().toLocaleLowerCase('pt-BR'));
    const locationValid = draft.neighborhood.trim() && draft.state && cityValid && draft.phone.trim();
    const speciesValid = draft.species;
    const characteristicsValid = draft.characteristics.length || draft.description.trim();
    const sizeValid = draft.species !== 'Cachorro' || !!draft.size;
    if (!nameValid || nameWordCount > 3 || !draft.responsibleName.trim() || !speciesValid || !sizeValid || !locationValid || !characteristicsValid || !this.adoptionPhotos.length) {
      this.adoptionError = 'Adicione uma foto e preencha nome (até 3 palavras), espécie, porte (obrigatório apenas para cachorro), responsável, telefone, bairro, estado, cidade e pelo menos uma característica ou descrição.';
      return;
    }
    if (!draft.isNeutered) {
      this.adoptionError = 'Informe se o animal é castrado.';
      return;
    }
    if (!draft.vaccinations.length) {
      this.adoptionError = 'Informe as vacinas tomadas ou selecione “Não tomou” ou “Não sei”.';
      return;
    }
    if (draft.age && (!/^\d{1,2}(,\d{1,2})?$/.test(draft.age) || Number(draft.age.replace(',', '.')) > 99)) {
      this.adoptionError = 'Informe a idade com números e, se necessário, vírgula decimal (ex.: 2,5).';
      return;
    }
    if (draft.vaccinations.includes('Outra') && !draft.vaccinationOther.trim()) {
      this.adoptionError = 'Informe qual outra vacina foi aplicada.';
      return;
    }
    this.adoptionError = '';
    this.adoptionLoading = true;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = artworkWidth;
      canvas.height = artworkHeight;
      const ctx = canvas.getContext('2d');
      const [image, mask] = await Promise.all([
        this.loadCachedImage(this.adoptionPhotos[0].url),
        this.loadCachedImage(adoptionMaskUrl),
        document.fonts.load('400 100px "Sniglet"'),
        document.fonts.load('500 40px "Gabarito"'),
        document.fonts.load('700 40px "Gabarito"'),
        document.fonts.load('600 30px "Outfit"'),
      ]);
      this.drawAdoptionArtBase(ctx, image, mask);

      const metadata = [
        !draft.ageUnknown && draft.age.trim() ? formatAge(draft.age.trim(), draft.ageUnit) : '',
        draft.size ? `Porte ${draft.size.toLocaleLowerCase('pt-BR')}` : '',
        draft.sex,
        draft.isNeutered === 'Sim' ? genderedCharacteristic('Castrado', draft.sex) : '',
        ...draft.careTreatments.map((item) => genderedCharacteristic(item, draft.sex)),
      ].filter(Boolean).join(' • ');
      const vaccines = draft.vaccinations.filter((vaccination) => !['Não tomou', 'Não sei'].includes(vaccination)).map((vaccination) => {
        if (vaccination === 'Outra' && draft.vaccinationOther.trim()) return draft.vaccinationOther.trim();
        return vaccination.replace(/\s*\([^)]*\)/g, '').trim();
      });
      // Tested diseases show their result ("FIV/FeLV negativo" when both match); others just their name.
      const tested = testedDiseases.filter((disease) => draft.preExistingDiseases.includes(disease));
      const resultOf = (disease) => (draft.diseaseResults[disease] || '').toLocaleLowerCase('pt-BR');
      const testedText = tested.join() === 'FIV,FeLV' && resultOf('FIV') === resultOf('FeLV')
        ? [`FIV/FeLV ${resultOf('FIV')}`.trim()]
        : tested.map((disease) => `${disease} ${resultOf(disease)}`.trim());
      const diseases = [
        ...testedText,
        ...draft.preExistingDiseases
          .filter((disease) => disease !== 'Nenhuma' && !testedDiseases.includes(disease))
          .map((disease) => (disease === 'Outra' && draft.preExistingDiseaseOther.trim()) || disease),
      ];
      const description = draft.description.trim();
      // Details are laid out like a card: facts on the left, personality as a bulleted list
      // on the right, and the free description centered underneath.
      const facts = [
        { text: metadata, strong: true },
        { label: 'Vacinas:', text: vaccines.join(', ') },
        { label: 'Se dá bem com:', text: draft.getsAlongWith.join(', ').toLocaleLowerCase('pt-BR') },
        { text: diseases.join(' • ') },
      ].filter((group) => group.text);
      const traits = draft.characteristics.map((item) => genderedCharacteristic(item, draft.sex));
      const quote = description ? `“${description}”` : '';

      const detailFont = (bold, size) => `${bold ? 700 : 500} ${size}px "Gabarito", sans-serif`;
      // Wraps a label + text paragraph into lines of styled words no wider than maxWidth.
      const layoutGroup = ({ label = '', text, strong = false }, size, maxWidth) => {
        const words = [
          ...label.split(/\s+/).filter(Boolean).map((word) => ({ word, bold: true, accent: true })),
          ...text.split(/\s+/).filter(Boolean).map((word) => ({ word, bold: strong, accent: false })),
        ];
        ctx.font = detailFont(false, size);
        const space = ctx.measureText(' ').width;
        const lines = [];
        let line = [];
        let width = 0;
        for (const item of words) {
          ctx.font = detailFont(item.bold, size);
          const wordWidth = ctx.measureText(item.word).width;
          const nextWidth = line.length ? width + space + wordWidth : wordWidth;
          if (line.length && nextWidth > maxWidth) {
            // Never leave a list separator dangling at the end or start of a line.
            const separator = line.at(-1).word === '•' ? line.pop() : null;
            if (separator) width -= separator.width + space;
            lines.push({ words: line, width, space });
            line = item.word === '•' ? [] : [{ ...item, width: wordWidth }];
            width = line.length ? wordWidth : 0;
          } else if (!line.length && item.word === '•') {
            continue;
          } else {
            line.push({ ...item, width: wordWidth });
            width = nextWidth;
          }
        }
        if (line.length) lines.push({ words: line, width, space });
        return lines;
      };

      // Column 1 starts with the facts; column 2 starts with the bulleted traits. The last
      // `moved` facts flow into column 2 (below the traits) so both columns end up balanced.
      const buildLayout = (size, moved) => {
        const lineHeight = Math.round(size * 1.22);
        const factGap = Math.round(size * 0.2);
        const sectionGap = Math.round(size * 0.75);
        const bulletIndent = Math.round(size * 0.95);
        ctx.font = detailFont(false, size);
        const traitsWidth = traits.length ? bulletIndent + Math.max(...traits.map((item) => ctx.measureText(item).width)) : 0;
        const leftFacts = facts.slice(0, facts.length - moved);
        const rightFacts = facts.slice(facts.length - moved);
        const twoColumns = leftFacts.length > 0 && (traits.length > 0 || rightFacts.length > 0);
        const columnGap = twoColumns ? Math.round(size * 1.5) : 0;
        // With facts on both sides the columns share the width; otherwise column 2 is just
        // as wide as its longest trait.
        const leftMaxWidth = moved ? (artTextArea.width - columnGap) / 2 : artTextArea.width - traitsWidth - columnGap;
        const rightMaxWidth = moved ? (artTextArea.width - columnGap) / 2 : traitsWidth;
        const leftLines = leftFacts.map((group) => layoutGroup(group, size, leftMaxWidth));
        const rightLines = rightFacts.map((group) => layoutGroup(group, size, rightMaxWidth));
        const columnWidth = (groups) => Math.max(0, ...groups.flat().map((line) => line.width));
        const groupsHeight = (groups) => groups.reduce((total, lines) => total + lines.length * lineHeight, 0)
          + Math.max(0, groups.length - 1) * factGap;
        const leftWidth = columnWidth(leftLines);
        const rightWidth = Math.max(traitsWidth, columnWidth(rightLines));
        const leftHeight = groupsHeight(leftLines);
        const rightHeight = traits.length * lineHeight
          + (traits.length && rightLines.length ? factGap : 0) + groupsHeight(rightLines);
        const columnsHeight = Math.max(leftHeight, rightHeight);
        const quoteLines = quote ? layoutGroup({ text: quote }, size, artTextArea.quoteWidth) : [];
        const quoteHeight = quoteLines.length * lineHeight;
        const height = columnsHeight + (columnsHeight && quoteHeight ? sectionGap : 0) + quoteHeight;
        return {
          size, lineHeight, factGap, sectionGap, bulletIndent, columnGap, twoColumns,
          leftLines, rightLines, leftWidth, rightWidth, columnsHeight, quoteLines, height,
          fits: height <= artTextArea.bottom - artTextArea.top && leftMaxWidth >= artTextArea.width * 0.4,
        };
      };

      // Largest font that fits wins; at that size, pick the most balanced split.
      let layout = null;
      for (let size = 46; size >= 24 && !layout; size -= 1) {
        for (let moved = 0; moved < Math.max(1, facts.length); moved += 1) {
          const candidate = buildLayout(size, moved);
          if (candidate.fits && (!layout || candidate.columnsHeight < layout.columnsHeight)) layout = candidate;
        }
      }
      layout ??= buildLayout(24, 0);

      ctx.save();
      let nameSize = 140;
      ctx.font = `400 ${nameSize}px "Sniglet", system-ui`;
      while (nameSize > 60 && ctx.measureText(draft.name.trim()).width > 880) {
        nameSize -= 2;
        ctx.font = `400 ${nameSize}px "Sniglet", system-ui`;
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.shadowColor = 'rgba(0, 38, 36, 0.6)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 4;
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.round(nameSize * 0.08);
      ctx.strokeStyle = '#1f6f6a';
      ctx.strokeText(draft.name.trim(), artworkWidth / 2, artNameBaseline, 880);
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = '#fff3dc';
      ctx.fillText(draft.name.trim(), artworkWidth / 2, artNameBaseline, 880);

      const drawLine = (line, x, baseline, maxWidth) => {
        const squeeze = Math.min(1, maxWidth / line.width);
        line.words.forEach((item) => {
          ctx.font = detailFont(item.bold, layout.size);
          ctx.fillStyle = item.accent ? '#ffd8a3' : '#fffaf0';
          ctx.fillText(item.word, x, baseline, item.width * squeeze);
          x += (item.width + line.space) * squeeze;
        });
      };
      const baselineFor = (lineTop) => lineTop + layout.lineHeight / 2 + layout.size * 0.35;

      ctx.shadowColor = 'rgba(0, 45, 43, 0.35)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
      ctx.textAlign = 'left';
      const availableHeight = artTextArea.bottom - artTextArea.top;
      // Leftover space goes mostly below the text so it stays close to the name.
      let top = artTextArea.top + Math.max(0, (availableHeight - layout.height) * 0.2);
      const blockWidth = layout.leftWidth + layout.columnGap + (layout.twoColumns ? layout.rightWidth : 0);
      const blockLeft = artworkWidth / 2 - blockWidth / 2;
      const drawGroups = (groups, x, startY, maxWidth, centered) => {
        let y = startY;
        groups.forEach((lines) => {
          lines.forEach((line) => {
            drawLine(line, centered ? artworkWidth / 2 - line.width / 2 : x, baselineFor(y), maxWidth);
            y += layout.lineHeight;
          });
          y += layout.factGap;
        });
      };

      // Column 1: facts. When they are alone they are centered line by line.
      drawGroups(layout.leftLines, blockLeft, top, layout.leftWidth || artTextArea.width, !layout.twoColumns);

      // Column 2: bulleted traits, then any facts that flowed over. Traits alone are centered.
      const rightLeft = layout.twoColumns ? blockLeft + layout.leftWidth + layout.columnGap : artworkWidth / 2 - layout.rightWidth / 2;
      ctx.font = detailFont(false, layout.size);
      traits.forEach((item, index) => {
        const baseline = baselineFor(top + index * layout.lineHeight);
        ctx.fillStyle = '#ffd8a3';
        ctx.fillText('•', rightLeft, baseline);
        ctx.fillStyle = '#fffaf0';
        ctx.fillText(item, rightLeft + layout.bulletIndent, baseline);
      });
      const overflowTop = top + traits.length * layout.lineHeight + (traits.length ? layout.factGap : 0);
      drawGroups(layout.rightLines, rightLeft, overflowTop, layout.rightWidth, false);

      // Description, centered across the full width.
      let cursorY = top + layout.columnsHeight + (layout.columnsHeight ? layout.sectionGap : 0);
      layout.quoteLines.forEach((line) => {
        drawLine(line, artworkWidth / 2 - Math.min(line.width, artTextArea.quoteWidth) / 2, baselineFor(cursorY), artTextArea.quoteWidth);
        cursorY += layout.lineHeight;
      });
      ctx.restore();

      const responsibleContact = [
        this.capitalizeWords(draft.responsibleName),
        draft.phone.trim(),
      ].filter(Boolean).join(' ');
      const stateCode = this.constructor.brazilStates.find(([code, stateName]) =>
        code === draft.state || stateName === draft.state,
      )?.[0];
      const cityWithState = [
        this.capitalizeWords(draft.city),
        stateCode ? `/${stateCode}` : '',
      ].join('');
      const locationContact = [
        this.capitalizeWords(draft.neighborhood),
        cityWithState,
      ].filter(Boolean).join(' - ');
      const contact = [responsibleContact, locationContact].filter(Boolean).join('  •  ');
      let contactSize = 32;
      ctx.font = `600 ${contactSize}px "Outfit", sans-serif`;
      while (contactSize > 18 && ctx.measureText(contact).width > 1010) {
        contactSize -= 1;
        ctx.font = `600 ${contactSize}px "Outfit", sans-serif`;
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#1f5f5b';
      ctx.fillText(contact, artworkWidth / 2, artFooterBaseline, 1010);
      this.adoptionPreviewUrl = canvas.toDataURL('image/jpeg', 0.92);
      await this.updateComplete;
      this.renderRoot.querySelector('.adoption-preview')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (draft.publishToGallery) await this.publishAdoptionToGallery();
    } catch (error) {
      console.error(error);
      this.adoptionError = 'Não foi possível gerar a arte. Tente novamente.';
    } finally {
      this.adoptionLoading = false;
    }
  }

  downloadAdoptionArt() {
    if (!this.adoptionPreviewUrl) return;
    const link = document.createElement('a');
    link.href = this.adoptionPreviewUrl;
    link.download = `conectai-pet-${this.adoptionDraft.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'adocao'}.jpg`;
    link.click();
  }

  async shareAdoptionArt() {
    if (!this.adoptionPreviewUrl) return;
    this.adoptionShareMessage = '';
    const [dataUrlHeader, base64Data] = this.adoptionPreviewUrl.split(',');
    const mimeType = dataUrlHeader.match(/data:(.*?);base64/)?.[1] || 'image/jpeg';
    const binaryData = atob(base64Data);
    const imageData = Uint8Array.from(binaryData, (character) => character.charCodeAt(0));
    const file = new File([imageData], 'conectai-pet-adocao.jpg', { type: mimeType });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({
          title: 'Procura uma família',
          text: `${this.adoptionDraft.name} está procurando uma família!`,
          files: [file],
        });
        this.adoptionShareMessage = 'Compartilhamento concluído.';
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        console.error(error);
        this.adoptionShareMessage = 'Não foi possível abrir o compartilhamento. Baixe a imagem e tente novamente.';
      }
    } else {
      this.downloadAdoptionArt();
      this.adoptionShareMessage = 'A imagem foi baixada. Compartilhe pelo aplicativo de sua preferência.';
    }
  }

  async publishAdoptionToGallery() {
    if (!this.adoptionPreviewUrl || this.adoptionGalleryLoading) return;
    if (!this.currentUser) {
      this._adoptionGalleryPublishPending = true;
      this.adoptionGalleryError = '';
      this.adoptionGalleryMessage = 'Entre ou crie uma conta; a arte será adicionada após o login.';
      this.openAuth('login');
      return;
    }

    this._adoptionGalleryPublishPending = false;
    this.adoptionGalleryLoading = true;
    this.adoptionGalleryError = '';
    this.adoptionGalleryMessage = '';
    try {
      await this.saveAdoptionListing();
      this.adoptionGalleryMessage = 'Arte adicionada à galeria Para adoção.';
    } catch (error) {
      console.error('Não foi possível publicar a arte na galeria:', error);
      this.adoptionGalleryError = 'Não foi possível adicionar a arte à galeria. Tente novamente.';
    } finally {
      this.adoptionGalleryLoading = false;
    }
  }

  async publishPendingAdoptionToGallery() {
    if (!this._adoptionGalleryPublishPending || !this.currentUser) return;
    await this.publishAdoptionToGallery();
  }

  cancelPendingAdoptionGalleryPublish() {
    if (!this._adoptionGalleryPublishPending) return;
    this._adoptionGalleryPublishPending = false;
    this.adoptionGalleryMessage = '';
  }

  async saveAdoptionListing() {
    const user = this.currentUser;
    if (!user) throw new Error('É necessário entrar para publicar na galeria.');

    const draft = this.adoptionDraft;
    const name = draft.name.trim();
    const phone = draft.phone.trim();
    const listingAge = draft.ageUnknown || !/^\d{1,2}$/.test(draft.age.trim()) ? '' : draft.age.trim();
    const matchingListings = await getDocs(query(
      collection(db, 'adoption_listings'),
      where('ownerId', '==', user.uid),
      where('isPublished', '==', true),
      where('status', '==', 'available'),
    ));
    const matches = matchingListings.docs.filter((item) => {
      const listing = item.data();
      return normalizeListingName(listing.name || '') === normalizeListingName(name)
        && normalizeListingPhone(listing.phone || '') === normalizeListingPhone(phone);
    });
    const existingListing = matches
      .sort((left, right) => (right.data().updatedAt?.toMillis?.() || 0) - (left.data().updatedAt?.toMillis?.() || 0))[0];
    const listingId = existingListing?.id || await createListingId(user.uid, name, phone);

    const photos = [];
    for (let index = 0; index < this.adoptionPhotos.length; index++) {
      const optimized = await this.optimizeImage(this.adoptionPhotos[index].file);
      const path = `adoption/${user.uid}/${Date.now()}-${index}.jpg`;
      await uploadBytes(ref(storage, path), optimized, { contentType: 'image/jpeg' });
      photos.push(await getDownloadURL(ref(storage, path)));
    }
    const generatedArtResponse = await fetch(this.adoptionPreviewUrl);
    if (!generatedArtResponse.ok) throw new Error('Não foi possível preparar a arte para a galeria.');
    const generatedArt = await generatedArtResponse.blob();
    const generatedArtPath = `adoption/${user.uid}/${listingId}-art.jpg`;
    await uploadBytes(ref(storage, generatedArtPath), generatedArt, { contentType: generatedArt.type || 'image/jpeg' });
    const publicPhoto = await getDownloadURL(ref(storage, generatedArtPath));
    const createdAt = existingListing?.data().createdAt || serverTimestamp();
    const animalId = existingListing?.data().animalId || listingId;
    const batch = writeBatch(db);
    batch.set(doc(db, 'animals', animalId), {
      ownerId: user.uid, name, species: draft.species, sex: draft.sex, size: draft.size, age: listingAge, ageUnit: draft.ageUnit,
      photos, characteristics: draft.characteristics, description: draft.description.trim(), isNeutered: draft.isNeutered || '', careTreatments: draft.careTreatments,
      vaccinations: draft.vaccinations, vaccinationOther: draft.vaccinationOther.trim(),
      preExistingDiseases: draft.preExistingDiseases, preExistingDiseaseOther: draft.preExistingDiseaseOther.trim(), diseaseResults: draft.diseaseResults,
      getsAlongWith: draft.getsAlongWith,
      neighborhood: draft.neighborhood.trim(), state: draft.state, city: draft.city.trim(), responsibleName: draft.responsibleName.trim(), phone, createdAt, updatedAt: serverTimestamp(),
    }, { merge: true });
    batch.set(doc(db, 'adoption_listings', listingId), {
      animalId, ownerId: user.uid, isPublished: true, publicationConsent: true,
      publicationConsentAt: existingListing?.data().publicationConsentAt || serverTimestamp(), status: 'available', photo: publicPhoto, photos,
      name, species: draft.species, sex: draft.sex, size: draft.size, age: listingAge, ageUnit: draft.ageUnit, characteristics: draft.characteristics,
      description: draft.description.trim(), isNeutered: draft.isNeutered || '', careTreatments: draft.careTreatments, vaccinations: draft.vaccinations, vaccinationOther: draft.vaccinationOther.trim(),
      preExistingDiseases: draft.preExistingDiseases, preExistingDiseaseOther: draft.preExistingDiseaseOther.trim(), diseaseResults: draft.diseaseResults,
      getsAlongWith: draft.getsAlongWith, neighborhood: draft.neighborhood.trim(), state: draft.state, city: draft.city.trim(),
      responsibleName: draft.responsibleName.trim(), phone,
      createdAt, updatedAt: serverTimestamp(),
    }, { merge: true });
    matches.filter((item) => item.id !== listingId).forEach((item) => {
      batch.update(item.ref, { status: 'replaced', updatedAt: serverTimestamp() });
    });
    await batch.commit();
    return true;
  }

  async loadAdoptionListings() {
    this.adoptionListingsLoading = true;
    this.adoptionListingsError = '';
    try {
      const snapshot = await getDocs(query(collection(db, 'adoption_listings'), where('isPublished', '==', true), where('status', '==', 'available')));
      this.adoptionListings = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
    } catch (error) {
      console.error('Não foi possível carregar a galeria de adoção:', error);
      this.adoptionListings = [];
      this.adoptionListingsError = 'Não foi possível carregar os animais agora. Tente novamente.';
    } finally {
      this.adoptionListingsLoading = false;
    }
  }
};
