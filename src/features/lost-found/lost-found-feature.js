import { html, nothing } from 'lit';
import {
  callFn,
  collection,
  db,
  ensureAnonymousUser,
  getDocs,
  query,
  ref,
  storage,
  uploadBytes,
  where,
} from '../../services/firebase.js';

const PHOTO_NOTICE = 'Fotografe só o animal. Fotos sem cão/gato ou com pessoas em destaque são recusadas.';
const KIND_LABEL = { sighting: 'Visto na rua', rescue: 'Lar temporário', adoption: 'Para adoção' };
const SPECIES_PLURAL = { Cachorro: 'cães', Gato: 'gatos' };
const CONTACT_OPTIONS = [
  { type: 'phone', label: 'Telefone', placeholder: '(11) 99999-9999', inputType: 'tel' },
  { type: 'instagram', label: 'Instagram', placeholder: '@seu.perfil', inputType: 'text' },
  { type: 'email', label: 'E-mail', placeholder: 'voce@email.com', inputType: 'email' },
];

const toDate = (value) => (typeof value?.toDate === 'function' ? value.toDate() : new Date(value));

function formatSeenAt(value) {
  const date = toDate(value);
  const day = date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  const time = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `${day} às ${time}`;
}

const formatKm = (km) => (km === null || km === undefined ? '' : `${String(km).replace('.', ',')} km`);

function contactLink(contact) {
  if (contact.type === 'phone') return { href: `https://wa.me/55${contact.value}`, label: `WhatsApp ${contact.value}` };
  if (contact.type === 'instagram') return { href: `https://instagram.com/${contact.value.replace(/^@/, '')}`, label: `Instagram ${contact.value}` };
  return { href: `mailto:${contact.value}`, label: contact.value };
}

// datetime-local wants local time without seconds or zone.
function localDateTimeValue(date) {
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

const emptyLostForm = () => ({ name: '', species: '', lostAt: localDateTimeValue(new Date()), address: '', notes: '' });
const emptyFoundForm = () => ({ species: '', address: '', notes: '', contactType: 'phone', contactValue: '' });

export const withLostFound = (Base) => class extends Base {
  static properties = {
    ...super.properties,
    lostFlow: { state: true },
    lostForm: { state: true },
    foundForm: { state: true },
    lostPhoto: { state: true },
    lostBusy: { state: true },
    lostError: { state: true },
    lostResult: { state: true },
    geo: { state: true },
    myLostPets: { state: true },
    myMatches: { state: true },
    myListNotice: { state: true },
    contactedMatches: { state: true },
  };

  constructor() {
    super();
    this.lostFlow = 'choose';
    this.lostForm = emptyLostForm();
    this.foundForm = emptyFoundForm();
    this.lostPhoto = null;
    this.lostBusy = false;
    this.lostError = '';
    this.lostResult = null;
    this.geo = { status: 'idle' };
    this.myLostPets = [];
    this.myMatches = [];
    this.myListNotice = '';
    this.contactedMatches = new Set();
  }

  startLostFlow(flow) {
    if (flow !== 'sighting' && !this.currentUser) {
      this.openAuth('login');
      return;
    }
    this.lostFlow = flow;
    this.lostError = '';
    this.lostResult = null;
    this.lostPhoto = null;
    this.geo = { status: 'idle' };
    this.lostForm = emptyLostForm();
    this.foundForm = emptyFoundForm();
    this.renderRoot?.querySelector('#lost-found')?.scrollIntoView({ behavior: 'smooth' });
  }

  requestLocation() {
    if (!('geolocation' in navigator)) {
      this.geo = { status: 'denied' };
      return;
    }
    this.geo = { status: 'locating' };
    navigator.geolocation.getCurrentPosition(
      (position) => { this.geo = { status: 'ok', lat: position.coords.latitude, lng: position.coords.longitude }; },
      () => { this.geo = { status: 'denied' }; },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }

  handleLostPhoto(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      this.lostError = 'Escolha um arquivo de imagem.';
      return;
    }
    if (this.lostPhoto?.url) URL.revokeObjectURL(this.lostPhoto.url);
    this.lostError = '';
    this.lostPhoto = { file, url: URL.createObjectURL(file) };
  }

  updateLostField(form, field, event) {
    this[form] = { ...this[form], [field]: event.target.value };
  }

  currentPlace(address) {
    if (this.geo.status === 'ok') return { lat: this.geo.lat, lng: this.geo.lng };
    return address.trim() ? { address: address.trim() } : null;
  }

  async uploadLostPhoto(folder, uid) {
    const blob = await this.optimizeImage(this.lostPhoto.file);
    const path = `${folder}/${uid}/${Date.now()}.jpg`;
    await uploadBytes(ref(storage, path), blob, { contentType: 'image/jpeg' });
    return path;
  }

  async submitLostFlow(event) {
    event.preventDefault();
    if (this.lostBusy) return;
    if (!this.lostPhoto) {
      this.lostError = 'Adicione uma foto do animal.';
      return;
    }
    const flow = this.lostFlow;
    const address = flow === 'lost' ? this.lostForm.address : this.foundForm.address;
    const place = this.currentPlace(address);
    if (!place) {
      this.lostError = flow === 'lost' ? 'Informe onde o pet sumiu.' : 'Informe onde você viu o animal.';
      return;
    }

    this.lostBusy = true;
    this.lostError = '';
    try {
      if (flow === 'lost') {
        const photoPath = await this.uploadLostPhoto('lost', this.currentUser.uid);
        const result = await callFn('reportLost', {
          name: this.lostForm.name,
          species: this.lostForm.species,
          lostAt: new Date(this.lostForm.lostAt).toISOString(),
          notes: this.lostForm.notes,
          photoPath,
          place,
        });
        this.lostResult = { flow, species: this.lostForm.species, ...result };
      } else {
        const user = flow === 'sighting' ? await ensureAnonymousUser() : this.currentUser;
        const photoPath = await this.uploadLostPhoto('found', user.uid);
        const result = await callFn('reportFound', {
          kind: flow,
          species: this.foundForm.species || null,
          notes: this.foundForm.notes,
          photoPath,
          place,
          ...(flow === 'rescue' ? { contactType: this.foundForm.contactType, contactValue: this.foundForm.contactValue } : {}),
        });
        this.lostResult = { flow, ...result };
      }
      this.lostPhoto = null;
    } catch (error) {
      console.error('Erro ao enviar registro:', error);
      this.lostError = error?.message && !/internal/i.test(error.code ?? '')
        ? error.message
        : 'Não foi possível enviar agora. Tente novamente.';
    } finally {
      this.lostBusy = false;
    }
  }

  async contactTutor(match) {
    const matchId = `${match.lostId}_${match.foundId}`;
    try {
      await callFn('notifyTutor', { matchId });
      this.contactedMatches = new Set([...this.contactedMatches, matchId]);
    } catch (error) {
      console.error('Erro ao avisar o tutor:', error);
      this.lostError = error?.message || 'Não foi possível avisar o tutor agora.';
    }
  }

  async loadMyLostPets() {
    if (!this.currentUser) return;
    const uid = this.currentUser.uid;
    const renewId = new URLSearchParams(location.hash.split('?')[1] ?? '').get('renovar');
    if (renewId) {
      try {
        await callFn('renewLostPet', { lostId: renewId });
        this.myListNotice = 'Busca renovada por mais 60 dias.';
      } catch (error) {
        this.myListNotice = error?.message || 'Não foi possível renovar a busca.';
      }
      history.replaceState(null, '', '#/meus-procurados');
    }
    const [pets, matches] = await Promise.all([
      getDocs(query(collection(db, 'lost_pets'), where('ownerId', '==', uid))),
      getDocs(query(collection(db, 'matches'), where('lostOwnerId', '==', uid))),
    ]);
    // Plain loop instead of Map.groupBy, which iOS Safari only has from 17.4.
    const byLost = new Map();
    for (const doc of matches.docs) {
      const match = doc.data();
      byLost.set(match.lostId, [...(byLost.get(match.lostId) ?? []), match]);
    }
    this.myLostPets = pets.docs
      .map((doc) => ({ id: doc.id, ...doc.data(), matches: (byLost.get(doc.id) ?? []).sort((a, b) => b.score - a.score) }))
      .sort((a, b) => toDate(b.createdAt) - toDate(a.createdAt));
  }

  async loadMyMatches() {
    if (!this.currentUser) return;
    const snapshot = await getDocs(query(collection(db, 'matches'), where('foundOwnerId', '==', this.currentUser.uid)));
    this.myMatches = snapshot.docs.map((doc) => doc.data()).sort((a, b) => b.score - a.score);
    this.contactedMatches = new Set(this.myMatches.filter((m) => m.finderContactedTutorAt).map((m) => `${m.lostId}_${m.foundId}`));
  }

  async markFound(lostId) {
    try {
      await callFn('markLostPetFound', { lostId });
      this.myListNotice = 'Que notícia boa! A busca foi encerrada.';
      await this.loadMyLostPets();
    } catch (error) {
      this.myListNotice = error?.message || 'Não foi possível atualizar.';
    }
  }

  renderTutorMatch(match) {
    const line = [KIND_LABEL[match.foundKind], formatSeenAt(match.seenAt), match.foundPlaceLabel, formatKm(match.distanceKm)].filter(Boolean).join(' · ');
    const contact = match.foundContact ? contactLink(match.foundContact) : null;
    return html`<article class="lf-match">
      <img src=${match.foundPhotoUrl} alt="Animal parecido com o seu" loading="lazy" />
      <div>
        <strong class="lf-score">Parece ${match.score}% com o seu</strong>
        ${match.reason ? html`<p>${match.reason}</p>` : ''}
        <small>${line}</small>
        ${contact ? html`<a class="lf-contact" href=${contact.href} target="_blank" rel="noopener">${contact.label}</a>` : ''}
      </div>
    </article>`;
  }

  renderFinderMatch(match) {
    const matchId = `${match.lostId}_${match.foundId}`;
    const contacted = this.contactedMatches.has(matchId);
    const place = [match.lostNeighborhood, match.lostCity].filter(Boolean).join(', ');
    return html`<article class="lf-match">
      <img src=${match.lostPhotoUrl} alt=${`Foto de ${match.lostName}`} loading="lazy" />
      <div>
        <strong class="lf-score">Parece ${match.score}% com ${match.lostName}</strong>
        ${match.reason ? html`<p>${match.reason}</p>` : ''}
        ${place ? html`<small>Procurado(a) · sumiu em ${place}</small>` : ''}
        <button class="primary lf-notify" type="button" ?disabled=${contacted} @click=${() => this.contactTutor(match)}>${contacted ? 'Tutor avisado' : 'Avisar o tutor'}</button>
      </div>
    </article>`;
  }

  renderPhotoInput({ capture, notice }) {
    return html`
      ${notice ? html`<p class="lf-notice">${PHOTO_NOTICE}</p>` : ''}
      <label class="lf-photo">
        <input type="file" accept="image/*" capture=${capture ? 'environment' : nothing} @change=${this.handleLostPhoto}
          @click=${() => { if (capture && this.geo.status === 'idle') this.requestLocation(); }} />
        ${this.lostPhoto
          ? html`<img src=${this.lostPhoto.url} alt="Foto escolhida" />`
          : html`<span><strong>${capture ? 'Fotografar' : 'Adicionar foto'}</strong><small>${capture ? 'Abre a câmera do celular' : 'Uma foto nítida do animal inteiro'}</small></span>`}
      </label>`;
  }

  renderPlaceInput(form, label) {
    const status = this.geo.status;
    return html`<div class="lf-place">
      ${status === 'ok'
        ? html`<p class="lf-geo-ok">Localização capturada ✓</p>`
        : html`<button class="ghost-button" type="button" ?disabled=${status === 'locating'} @click=${this.requestLocation}>${status === 'locating' ? 'Obtendo localização...' : 'Usar minha localização'}</button>`}
      ${status !== 'ok' ? html`<label>${label}${status === 'denied' ? ' *' : ''}
        <input maxlength="200" placeholder="Rua, bairro e cidade" ?required=${status === 'denied'}
          .value=${this[form].address} @input=${(event) => this.updateLostField(form, 'address', event)} />
        ${status === 'denied' ? html`<small>Não conseguimos sua localização. Digite o endereço.</small>` : ''}
      </label>` : ''}
    </div>`;
  }

  renderLostForm() {
    const f = this.lostForm;
    return html`<form class="adoption-section lf-form" @submit=${this.submitLostFlow}>
      <h2>Perdi meu pet</h2>
      <p>Vamos comparar a foto com animais vistos na rua, em lar temporário e para adoção no seu estado.</p>
      ${this.renderPhotoInput({ capture: false, notice: false })}
      <div class="adoption-grid lf-grid">
        <label>Nome *<input required maxlength="30" .value=${f.name} @input=${(event) => this.updateLostField('lostForm', 'name', event)} /></label>
        <label>Espécie *<select required .value=${f.species} @change=${(event) => this.updateLostField('lostForm', 'species', event)}>
          <option value="">Selecione</option><option>Cachorro</option><option>Gato</option></select></label>
        <label>Quando sumiu *<input required type="datetime-local" max=${localDateTimeValue(new Date())} .value=${f.lostAt} @input=${(event) => this.updateLostField('lostForm', 'lostAt', event)} /></label>
      </div>
      ${this.renderPlaceInput('lostForm', 'Onde sumiu')}
      <label>Observações<textarea maxlength="200" rows="2" placeholder="Coleira vermelha, mancha no olho..." .value=${f.notes} @input=${(event) => this.updateLostField('lostForm', 'notes', event)}></textarea></label>
      ${this.renderSubmit('Buscar animais parecidos')}
    </form>`;
  }

  renderFoundForm() {
    const f = this.foundForm;
    const rescue = this.lostFlow === 'rescue';
    const contact = CONTACT_OPTIONS.find((option) => option.type === f.contactType);
    return html`<form class="adoption-section lf-form" @submit=${this.submitLostFlow}>
      <h2>${rescue ? 'Está comigo' : 'Vi na rua'}</h2>
      <p>${rescue
        ? 'Cadastre o animal que você resgatou. Se um tutor estiver procurando um parecido, avisamos você.'
        : 'Não pedimos seu nome nem contato: guardamos só a foto, o local e a hora.'}</p>
      ${this.renderPhotoInput({ capture: !rescue, notice: true })}
      ${this.renderPlaceInput('foundForm', rescue ? 'Onde encontrou' : 'Onde você viu')}
      ${rescue ? html`<div class="adoption-grid lf-grid">
        <label>Espécie<select .value=${f.species} @change=${(event) => this.updateLostField('foundForm', 'species', event)}>
          <option value="">Detectar pela foto</option><option>Cachorro</option><option>Gato</option></select></label>
        <label>Contato *<select .value=${f.contactType} @change=${(event) => this.updateLostField('foundForm', 'contactType', event)}>
          ${CONTACT_OPTIONS.map((option) => html`<option value=${option.type}>${option.label}</option>`)}</select></label>
        <label>${contact.label} *<input required type=${contact.inputType} maxlength="60" placeholder=${contact.placeholder} .value=${f.contactValue} @input=${(event) => this.updateLostField('foundForm', 'contactValue', event)} /></label>
      </div>` : ''}
      <label>Observação<input maxlength="140" placeholder=${rescue ? 'Está bem, castrado, dócil...' : 'Estava indo em direção à praça...'} .value=${f.notes} @input=${(event) => this.updateLostField('foundForm', 'notes', event)} /></label>
      ${this.renderSubmit(rescue ? 'Cadastrar e buscar tutores' : 'Enviar avistamento')}
    </form>`;
  }

  renderSubmit(label) {
    return html`
      ${this.lostError ? html`<p class="auth-error" role="alert">${this.lostError}</p>` : ''}
      <div class="lf-actions">
        <button class="primary" type="submit" ?disabled=${this.lostBusy}>${this.lostBusy ? 'Analisando a foto...' : label}</button>
        <button class="ghost-button" type="button" @click=${() => this.startLostFlow('choose')}>Voltar</button>
      </div>`;
  }

  renderLostResult() {
    const result = this.lostResult;
    if (result.flow === 'sighting') {
      return html`<div class="adoption-section lf-result" role="status">
        <h2>Obrigado!</h2>
        <p>Se um tutor estiver procurando um animal parecido, ele será avisado.</p>
        <button class="primary" type="button" @click=${() => this.startLostFlow('sighting')}>Enviar outro avistamento</button>
      </div>`;
    }
    if (result.flow === 'rescue') {
      return html`<div class="adoption-section lf-result">
        <h2>${result.matches.length ? 'Pets procurados parecidos' : 'Animal cadastrado'}</h2>
        <p>${result.matches.length
          ? 'Avise o tutor: ele recebe o contato que você informou.'
          : 'Ainda não há pets procurados parecidos. Avisaremos você por e-mail se aparecer um.'}</p>
        <div class="lf-matches">${result.matches.map((match) => this.renderFinderMatch(match))}</div>
      </div>`;
    }
    const plural = SPECIES_PLURAL[result.species] ?? 'animais';
    return html`<div class="adoption-section lf-result">
      <h2>${result.matches.length ? 'Animais parecidos com o seu' : 'Busca cadastrada'}</h2>
      ${result.matches.length ? '' : html`<p>Ainda não encontramos um animal parecido.</p>`}
      <div class="lf-matches">${result.matches.map((match) => this.renderTutorMatch(match))}</div>
      ${result.otherSightingsCount
        ? html`<p class="lf-more">Além destes, temos ${result.otherSightingsCount} outros ${plural} avistados em ${result.state} que continuamos comparando com o seu.</p>`
        : ''}
      <p>Vamos te avisar por e-mail por 60 dias. <a href="#/meus-procurados">Ver meus pets procurados</a></p>
    </div>`;
  }

  renderLostFound() {
    return html`<section id="lost-found" class="upload-section">
      <div class="section-title">
        <span class="eyebrow">COMECE UMA BUSCA</span>
        <h2>O que aconteceu?</h2>
        <p>Comparamos foto com foto: quem perdeu um pet encontra quem viu, resgatou ou anunciou para adoção.</p>
      </div>
      ${this.lostResult ? this.renderLostResult()
        : this.lostFlow === 'lost' ? this.renderLostForm()
          : this.lostFlow === 'sighting' || this.lostFlow === 'rescue' ? this.renderFoundForm()
            : html`<div class="flow-choice lf-choice" role="group" aria-label="Tipo de registro">
              <button class="flow-choice-card" type="button" @click=${() => this.startLostFlow('lost')}>
                <strong>Perdi meu pet</strong><span>Envie a foto e onde ele sumiu. Comparamos com todos os animais encontrados no seu estado.</span>
              </button>
              <div class="flow-choice-card lf-found-card">
                <strong>Encontrei um pet</strong>
                <div class="lf-found-options">
                  <button class="secondary" type="button" @click=${() => this.startLostFlow('sighting')}>Vi na rua</button>
                  <button class="secondary" type="button" @click=${() => this.startLostFlow('rescue')}>Está comigo</button>
                </div>
              </div>
            </div>`}
      ${this.currentUser ? html`<p class="lf-links"><a href="#/meus-procurados">Meus pets procurados</a> · <a href="#/meus-matches">Animais que cadastrei</a></p>` : ''}
    </section>`;
  }

  renderMyLostPage() {
    return html`<main class="adoption-list-page lf-page">
      <button class="adoption-back" @click=${() => { location.hash = '#/perdi-meu-animal'; }}>← Voltar</button>
      <div class="section-title"><span class="eyebrow">BUSCA ATIVA</span><h2>Meus pets procurados</h2></div>
      ${this.myListNotice ? html`<p class="lf-more" role="status">${this.myListNotice}</p>` : ''}
      ${!this.currentUser ? html`<p>Entre na sua conta para ver suas buscas.</p>`
        : this.myLostPets.length ? this.myLostPets.map((pet) => html`<section class="adoption-section lf-result">
          <div class="lf-pet-head">
            <img src=${pet.photoUrl} alt=${`Foto de ${pet.name}`} />
            <div><h2>${pet.name}</h2><small>${{ active: `Buscando até ${toDate(pet.expiresAt).toLocaleDateString('pt-BR')}`, found: 'Encontrado ♡', closed: 'Busca encerrada' }[pet.status]}</small></div>
            ${pet.status === 'active' ? html`<button class="ghost-button" type="button" @click=${() => this.markFound(pet.id)}>Encontrei!</button>` : ''}
          </div>
          <div class="lf-matches">${pet.matches.length ? pet.matches.map((match) => this.renderTutorMatch(match)) : html`<p>Nenhum animal parecido ainda.</p>`}</div>
        </section>`) : html`<p>Você não tem buscas cadastradas.</p>`}
    </main>`;
  }

  renderMyMatchesPage() {
    return html`<main class="adoption-list-page lf-page">
      <button class="adoption-back" @click=${() => { location.hash = '#/perdi-meu-animal'; }}>← Voltar</button>
      <div class="section-title"><span class="eyebrow">RESGATES E ADOÇÃO</span><h2>Pets procurados parecidos com os seus</h2></div>
      ${this.lostError ? html`<p class="auth-error" role="alert">${this.lostError}</p>` : ''}
      ${!this.currentUser ? html`<p>Entre na sua conta para ver.</p>`
        : this.myMatches.length ? html`<div class="lf-matches">${this.myMatches.map((match) => this.renderFinderMatch(match))}</div>`
          : html`<p>Nenhum pet procurado parecido com os animais que você cadastrou.</p>`}
    </main>`;
  }
};
