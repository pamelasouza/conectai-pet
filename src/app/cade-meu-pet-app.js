import { html, LitElement } from 'lit';
import logoUrl from '../assets/conectai_pet_branco.png';
import adoptionExampleUrl from '../assets/model_arte.webp';
import {
  auth,
  collection,
  db,
  onAuthStateChanged,
  onSnapshot,
  orderBy,
  query,
  signOut,
} from '../services/firebase.js';
import { adoptionCharacteristics, genderedCharacteristic, withAdoption } from '../features/adoption/adoption-feature.js';
import { withAuth } from '../features/auth/auth-feature.js';
import { withLostFound } from '../features/lost-found/lost-found-feature.js';
import { withPets } from '../features/pets/pets-feature.js';

class CadeMeuPetApp extends withLostFound(withAuth(withPets(withAdoption(LitElement)))) {
  static properties = {
    currentUser: { state: true },
    authMode: { state: true },
    authError: { state: true },
    authLoading: { state: true },
    pets: { state: true },
    petError: { state: true },
    petLoading: { state: true },
    petDraft: { state: true },
    petAnalyzing: { state: true },
    currentPage: { state: true },
    mobileMenuOpen: { state: true },
    adoptionPhotos: { state: true },
    adoptionDraft: { state: true },
    adoptionCities: { state: true },
    adoptionStateSearch: { state: true },
    adoptionCityLoading: { state: true },
    adoptionCityError: { state: true },
    adoptionTestDataLoading: { state: true },
    adoptionPreviewUrl: { state: true },
    adoptionError: { state: true },
    adoptionLoading: { state: true },
    adoptionShareMessage: { state: true },
    adoptionGalleryLoading: { state: true },
    adoptionGalleryError: { state: true },
    adoptionGalleryMessage: { state: true },
    adoptionListings: { state: true },
    adoptionListingsLoading: { state: true },
    adoptionListingsError: { state: true },
  };

  constructor() {
    super();
    this._adoptionSessionId = '';
    this._adoptionSessionReady = false;
    this._adoptionMediaSaveQueue = Promise.resolve();
    this.currentUser = null;
    this.authMode = 'login';
    this.authError = '';
    this.authLoading = false;
    this.pets = [];
    this.petError = '';
    this.petLoading = false;
    this.petAnalyzing = false;
    this.petDraft = this.emptyPetDraft();
    this.currentPage = this.pageFromHash();
    this.mobileMenuOpen = false;
    this.adoptionPhotos = [];
    this.adoptionDraft = this.emptyAdoptionDraft();
    this.adoptionCities = [];
    this.adoptionStateSearch = '';
    this.adoptionCityLoading = false;
    this.adoptionCityRequestId = 0;
    this.adoptionCityError = '';
    this.adoptionTestDataLoading = false;
    this.adoptionPreviewUrl = '';
    this.adoptionError = '';
    this.adoptionLoading = false;
    this.adoptionShareMessage = '';
    this.adoptionGalleryLoading = false;
    this.adoptionGalleryError = '';
    this.adoptionGalleryMessage = '';
    this.adoptionListings = [];
    this.adoptionListingsLoading = this.currentPage === 'adoption-list';
    this.adoptionListingsError = '';
    window.addEventListener('pagehide', (event) => {
      if (!event.persisted) this.releaseAdoptionSessionLock();
    });
    window.addEventListener('hashchange', () => {
      this.currentPage = this.pageFromHash();
      this.mobileMenuOpen = false;
      this.loadPageData();
    });
    this.loadPageData();
    this.unsubscribePets = null;
    onAuthStateChanged(auth, (user) => {
      // Anonymous sessions only send street sightings; for the rest of the app they are signed out.
      this.currentUser = user && !user.isAnonymous ? user : null;
      this.loadPageData();
      if (this.currentUser) void this.publishPendingAdoptionToGallery();
      this.unsubscribePets?.();
      this.unsubscribePets = null;
      this.pets = [];
      if (this.currentUser) {
        const petsQuery = query(
          collection(db, 'users', user.uid, 'pets'),
          orderBy('createdAt', 'desc'),
        );
        this.unsubscribePets = onSnapshot(petsQuery, (snapshot) => {
          this.pets = snapshot.docs.map((pet) => ({ id: pet.id, ...pet.data() }));
        }, () => {
          this.petError = 'Não foi possível carregar seus pets.';
        });
      }
    });
  }

  firstUpdated(changedProperties) {
    super.firstUpdated(changedProperties);
    void this.restoreAdoptionSession();
  }

  updated(changedProperties) {
    super.updated(changedProperties);
    this.persistAdoptionSession(changedProperties);
    if (changedProperties.has('adoptionPhotos') || changedProperties.has('adoptionDraft') || changedProperties.has('currentPage')) {
      void this.renderAdoptionPhotoPreview();
    }
  }

  loadPageData() {
    if (this.currentPage === 'adoption-list') void this.loadAdoptionListings();
    if (this.currentPage === 'my-lost') void this.loadMyLostPets();
    if (this.currentPage === 'my-matches') void this.loadMyMatches();
  }

  pageFromHash() {
    const hash = location.hash.split('?')[0];
    if (hash === '#/divulgar-adocao') return 'adoption-form';
    if (hash === '#/animais-adocao') return 'adoption-list';
    if (hash === '#/perdi-meu-animal') return 'lost-pet';
    if (hash === '#/meus-procurados') return 'my-lost';
    if (hash === '#/meus-matches') return 'my-matches';
    return 'adoption-form';
  }

  navigate(page) {
    const hashes = { 'adoption-form': '', 'adoption-list': '/animais-adocao', 'lost-pet': '/perdi-meu-animal' };
    this.mobileMenuOpen = false;
    location.hash = hashes[page];
  }

  createRenderRoot() {
    return this;
  }

  render() {
    const vaccinationOptions = this.adoptionVaccinationOptions();
    return html`
      <div class="shell">
        <header>
          <button class="brand brand-home" type="button" aria-label="Ir para Criar arte para adoção, página inicial" @click=${() => this.navigate('adoption-form')}>
            <img class="brand-logo" src=${logoUrl} alt="ConectAi pet" />
          </button>
          <button
            class="mobile-menu-toggle"
            type="button"
            aria-controls="primary-navigation"
            aria-expanded=${this.mobileMenuOpen}
            aria-label=${this.mobileMenuOpen ? 'Fechar menu' : 'Abrir menu'}
            @click=${() => { this.mobileMenuOpen = !this.mobileMenuOpen; }}
          >
            <span></span><span></span><span></span>
          </button>
          <nav id="primary-navigation" class=${this.mobileMenuOpen ? 'mobile-menu-open' : ''}>
            <!-- <button class="nav-link" @click=${this.openPetForm}>Meus pets</button> -->
            <button class=${`nav-link ${this.currentPage === 'adoption-form' ? 'active' : ''}`} @click=${() => this.navigate('adoption-form')}>Criar arte para adoção</button>
            <button class=${`nav-link ${this.currentPage === 'adoption-list' ? 'active' : ''}`} @click=${() => this.navigate('adoption-list')}>Para adoção</button>
            <button class=${`nav-link ${this.currentPage === 'lost-pet' ? 'active' : ''}`} @click=${() => this.navigate('lost-pet')}>Perdi meu animal</button>
            <span class="nav-span nav-coming-soon" aria-disabled="true">Lares temporários</span>
            ${this.currentUser
              ? html`<button class="nav-cta" @click=${() => { this.mobileMenuOpen = false; signOut(auth); }}>Sair</button>`
              : html`<button class="nav-cta" @click=${() => { this.mobileMenuOpen = false; this.openAuth('login'); }}>Entrar</button>`}
          </nav>
        </header>

        <dialog id="auth-dialog" class="auth-dialog" @cancel=${this.cancelPendingAdoptionGalleryPublish}>
          <div class="auth-card">
            <button class="auth-close" type="button" @click=${() => { this.cancelPendingAdoptionGalleryPublish(); this.closeAuth(); }} aria-label="Fechar">×</button>
            <span class="eyebrow">CONECTAI PET</span>
            <h2>${this.authMode === 'signup' ? 'Crie sua conta' : 'Bem-vindo de volta'}</h2>
            <p>${this.authMode === 'signup' ? 'Comece a conectar pets, pessoas e reencontros.' : 'Entre para acompanhar seus pets e ocorrências.'}</p>
            <button class="google-button" type="button" @click=${this.handleGoogleSignIn} ?disabled=${this.authLoading}>Continuar com Google</button>
            <div class="auth-divider"><span>ou use seu e-mail</span></div>
            <form @submit=${this.handleAuthSubmit}>
              <label>E-mail<input name="email" type="email" autocomplete="email" required /></label>
              <label>Senha<input name="password" type="password" minlength="6" autocomplete=${this.authMode === 'signup' ? 'new-password' : 'current-password'} required /></label>
              ${this.authError ? html`<p class="auth-error" role="alert">${this.authError}</p>` : ''}
              <button class="primary auth-submit" type="submit" ?disabled=${this.authLoading}>${this.authLoading ? 'Aguarde...' : this.authMode === 'signup' ? 'Criar conta' : 'Entrar'}</button>
            </form>
            <button class="auth-switch" type="button" @click=${() => { this.authMode = this.authMode === 'signup' ? 'login' : 'signup'; this.authError = ''; }}>
              ${this.authMode === 'signup' ? 'Já tenho uma conta' : 'Ainda não tenho uma conta'}
            </button>
          </div>
        </dialog>

        <dialog id="pet-dialog" class="auth-dialog">
          <div class="auth-card">
            <button class="auth-close" type="button" @click=${this.closePetForm} aria-label="Fechar">×</button>
            <span class="eyebrow">MEUS PETS</span>
            <h2>Cadastre seu pet</h2>
            <p>Envie uma foto e a IA preencherá uma sugestão. Revise tudo antes de salvar.</p>
            <form @submit=${this.handlePetSubmit}>
              <label class="pet-photo-field">Foto do pet
                <input name="photo" type="file" accept="image/*" @change=${this.handlePetPhotoChange} />
                ${this.petDraft.photoUrl ? html`<img class="pet-photo-preview" src=${this.petDraft.photoUrl} alt="Prévia do pet" />` : ''}
                <span class="photo-hint">${this.petAnalyzing ? 'Reconhecendo características...' : 'Clique para escolher uma foto'}</span>
              </label>
              <label>Nome<input name="name" type="text" maxlength="15" .value=${this.petDraft.name} @input=${(event) => this.updatePetDraft('name', event)} required /></label>
              <label>Espécie
                <select name="species" .value=${this.petDraft.species} @change=${(event) => this.updatePetDraft('species', event)} required>
                  <option value="">Selecione</option>
                  <option value="cachorro">Cachorro</option>
                  <option value="gato">Gato</option>
                  <option value="outro">Outro</option>
                </select>
              </label>
              <label>Raça<input name="breed" type="text" maxlength="60" .value=${this.petDraft.breed} @input=${(event) => this.updatePetDraft('breed', event)} /></label>
              <label>Cor e pelagem<input name="color" type="text" maxlength="100" .value=${this.petDraft.color} @input=${(event) => this.updatePetDraft('color', event)} required /></label>
              <label>Características especiais<textarea name="notes" maxlength="300" rows="3" .value=${this.petDraft.notes} @input=${(event) => this.updatePetDraft('notes', event)}></textarea></label>
              ${this.petError ? html`<p class="auth-error" role="alert">${this.petError}</p>` : ''}
              <button class="primary auth-submit" type="submit" ?disabled=${this.petLoading || this.petAnalyzing}>${this.petLoading ? 'Salvando...' : this.petAnalyzing ? 'Aguardando análise...' : 'Salvar pet'}</button>
            </form>
          </div>
        </dialog>

        ${this.currentPage === 'adoption-form'
          ? html`<main class="adoption-page">
              <!-- <button class="adoption-back" @click=${() => location.hash = ''}>← Voltar ao início</button> -->
              <div class="adoption-heading">
                <div class="adoption-heading-text">
                <span class="eyebrow">ARTE PARA ADOÇÃO</span>
                <h1>Responda o formulário e crie sua arte para adoção</h1>
                <p>Em poucos segundos sua arte estará pronta com as informações completas!</p>
                </div>
                <img class="adoption-example" src=${adoptionExampleUrl} width="600" height="1067" alt="Exemplo de arte para adoção: foto da cadela Maya com nome, características, vacinas e contato" />
                <!-- <button class="secondary adoption-test-button" type="button" @click=${this.fillAdoptionTestData} ?disabled=${this.adoptionTestDataLoading || !this._adoptionSessionReady}>${this.adoptionTestDataLoading ? 'Carregando dados de teste...' : 'Preencher dados de teste'}</button> -->
              </div>
              <form class="adoption-form" ?inert=${!this._adoptionSessionReady || this.adoptionLoading || this.adoptionGalleryLoading} @submit=${async (event) => { event.preventDefault(); await this.generateAdoptionArt(); }}>
                <section class="adoption-section"><h2>1. Adicione a foto do pet</h2><p>Quanto mais bonita a foto for, mais rápida será a adoação!</p>
                  <div class="adoption-photo-grid">
                    ${this.adoptionPhotos[0]
                      ? html`<div class="adoption-photo-editor">
                          <div class="adoption-photo-preview" role="img" tabindex="0" aria-label="Prévia da arte. Arraste a foto ou use as setas do teclado para posicioná-la."
                            @pointerdown=${this.startAdoptionPhotoDrag} @pointermove=${this.moveAdoptionPhotoDrag} @pointerup=${this.endAdoptionPhotoDrag} @pointercancel=${this.endAdoptionPhotoDrag} @keydown=${this.nudgeAdoptionPhoto}>
                            <canvas width="540" height="960"></canvas>
                          </div>
                          <div class="adoption-photo-controls">
                            <p>Aumente e mova a foto na prévia para posicionar do seu jeito!</p>
                            <label>Zoom<input type="range" min="1" max="3" step="0.01" .value=${String(this.adoptionDraft.photoZoom ?? 1)} @input=${(event) => this.updateAdoptionPhotoAdjustment({ photoZoom: Number(event.target.value) })} /></label>
                            <div class="adoption-photo-buttons">
                              <button type="button" class="secondary" @click=${() => this.updateAdoptionPhotoAdjustment(this.defaultAdoptionPhotoAdjustment())}>Centralizar</button>
                              <button type="button" class="remove" @click=${() => this.removeAdoptionPhoto(0)}>Remover</button>
                            </div>
                          </div>
                        </div>`
                      : html`<div class="adoption-photo-slot"><label>Clique aqui para adicionar a foto<input type="file" accept="image/jpeg,image/png,image/webp" @change=${this.handleAdoptionPhotos} /></label></div>`}
                  </div>
                </section>
                <section class="adoption-section"><h2>2. Informações essenciais</h2>
                  <div class="adoption-grid"><label>Nome do animal *<input required maxlength="60" .value=${this.adoptionDraft.name} @input=${(event) => this.updateAdoptionField('name', event)} /></label>
                    <label>Espécie *<select required .value=${this.adoptionDraft.species} @change=${(event) => this.updateAdoptionField('species', event)}><option value="">Selecione</option><option>Cachorro</option><option>Gato</option><option>Outro</option></select></label>
                    <label>Sexo<select .value=${this.adoptionDraft.sex} @change=${(event) => this.updateAdoptionField('sex', event)}><option value="">Selecione</option><option>Macho</option><option>Fêmea</option></select></label>
                    <label>Porte (apenas para cachorro)<select ?required=${this.adoptionDraft.species === 'Cachorro'} ?disabled=${this.adoptionDraft.species !== 'Cachorro'} .value=${this.adoptionDraft.size} @change=${(event) => this.updateAdoptionField('size', event)}><option value="">Selecione</option><option>Mini</option><option>Pequeno</option><option>Médio</option><option>Grande</option></select></label>
                    <div class="age-field"><label id="title-adption-age" for="adoption-age">Quantos anos o animal tem aproximadamente?</label><div class="age-input-row"><input id="adoption-age" type="text" inputmode="decimal" maxlength="5" pattern="[0-9]{1,2}(,[0-9]{1,2})?" placeholder="Ex.: 2" .value=${this.adoptionDraft.age} ?disabled=${this.adoptionDraft.ageUnknown} @input=${(event) => this.updateAdoptionField('age', event)} /><select aria-label="Unidade da idade" .value=${this.adoptionDraft.ageUnit} ?disabled=${this.adoptionDraft.ageUnknown} @change=${(event) => this.updateAdoptionField('ageUnit', event)}><option value="meses">Meses</option><option value="anos">Anos</option></select><label class="age-unknown"><input type="checkbox" .checked=${this.adoptionDraft.ageUnknown} @change=${this.toggleAgeUnknown} />Não sei</label></div></div>
                </section>
                <section class="adoption-section"><h2>3. Saúde e cuidados</h2><div class="adoption-health-grid">
                  <label>É castrado? *<select required .value=${this.adoptionDraft.isNeutered} @change=${(event) => this.updateAdoptionField('isNeutered', event)}><option value="">Selecione</option><option>Sim</option><option>Não</option><option>Não sei</option></select></label>
                  <div class="vaccination-field"><span class="vaccination-label">Tomou vacinas *</span><div class="vaccination-options">${vaccinationOptions.map((item) => html`<button type="button" class=${this.adoptionDraft.vaccinations.includes(item) ? 'selected' : ''} @click=${() => this.toggleVaccination(item)}>${item}</button>`)}</div>${this.adoptionDraft.vaccinations.includes('Outra') ? html`<label>Qual outra vacina?<input maxlength="100" placeholder="Informe a vacina" .value=${this.adoptionDraft.vaccinationOther} @input=${(event) => this.updateAdoptionField('vaccinationOther', event)} /></label>` : ''}</div>
                  <div class="care-field" role="group" aria-label="Cuidados do pet"><span class="vaccination-label">O pet está:</span><div class="vaccination-options">${['Vermifugado', 'Desparasitado'].map((item) => html`<button type="button" aria-pressed=${this.adoptionDraft.careTreatments.includes(item)} class=${this.adoptionDraft.careTreatments.includes(item) ? 'selected' : ''} @click=${() => this.toggleCareTreatment(item)}>${item}</button>`)}</div></div>
                  <div class="disease-field" role="group" aria-label="Doenças preexistentes"><span class="vaccination-label">Alguma doença preexistente? Caso não, ótimo, não precisa preencher :)</span><div class="vaccination-options">${this.adoptionDiseaseOptions().map((item) => { const selected = this.adoptionDraft.preExistingDiseases.includes(item); return html`<div class="disease-option"><button type="button" aria-pressed=${selected} class=${selected ? 'selected' : ''} @click=${() => this.togglePreExistingDisease(item)}>${item}</button>${selected && item !== 'Outra' ? html`<select required aria-label=${`Resultado do teste de ${item}`} .value=${this.adoptionDraft.diseaseResults[item] || ''} @change=${(event) => this.updateDiseaseResult(item, event.target.value)}><option value="">Resultado</option><option>Positivo</option><option>Negativo</option></select>` : ''}</div>`; })}</div>${this.adoptionDraft.preExistingDiseases.includes('Outra') ? html`<label>Qual doença?<input required maxlength="100" placeholder="Escreva o nome da doença" .value=${this.adoptionDraft.preExistingDiseaseOther} @input=${(event) => this.updateAdoptionField('preExistingDiseaseOther', event)} /></label>` : ''}</div>
                </div></section>
                <section class="adoption-section"><h2>4. Personalidade</h2><p>Selecione até 3 características e complete a descrição se necessário.</p>
                  <div class="characteristics-grid">${adoptionCharacteristics.map((item) => html`<button type="button" class=${this.adoptionDraft.characteristics.includes(item) ? 'selected' : ''} ?disabled=${!this.adoptionDraft.characteristics.includes(item) && this.adoptionDraft.characteristics.length >= 3} @click=${() => this.toggleCharacteristic(item)}>${genderedCharacteristic(item, this.adoptionDraft.sex)}</button>`)}</div>
                  <label>Descrição complementar<textarea rows="2" maxlength="70" .value=${this.adoptionDraft.description} @input=${(event) => this.updateAdoptionField('description', event)}></textarea><small>${this.adoptionDraft.description.length}/70 caracteres</small></label>
                  <div class="compatibility-field" role="group" aria-label="Com quem o animal se dá bem"><span class="vaccination-label">Se dá bem com:</span><div class="characteristics-grid">${['Cachorros', 'Gatos', 'Crianças'].map((item) => html`<button type="button" aria-pressed=${this.adoptionDraft.getsAlongWith.includes(item)} class=${this.adoptionDraft.getsAlongWith.includes(item) ? 'selected' : ''} @click=${() => this.toggleCompatibility(item)}>${item}</button>`)}</div></div>
                </section>
                <section class="adoption-section"><h2>5. Localização e contato</h2><div class="adoption-grid"><label>Nome do responsável* <span class="label-hint">(seu primeiro nome)</span><input required maxlength="15" autocomplete="given-name" .value=${this.adoptionDraft.responsibleName} @input=${(event) => this.updateAdoptionField('responsibleName', event)} /></label><label>Telefone *<input required type="tel" autocomplete="tel" maxlength="15" placeholder="(00) 00000-0000" inputmode="tel" .value=${this.adoptionDraft.phone} @input=${(event) => this.updateAdoptionField('phone', event)} /></label><label>Bairro *<input required maxlength="80" .value=${this.adoptionDraft.neighborhood} @input=${(event) => this.updateAdoptionField('neighborhood', event)} /></label>                <label>Estado *<input required list="adoption-states" autocomplete="address-level1" placeholder="Digite ou selecione o estado" .value=${this.adoptionStateSearch} @input=${this.updateAdoptionStateSearch} /><datalist id="adoption-states">${this.constructor.brazilStates.map(([, name]) => html`<option value=${name}></option>`)}</datalist></label><label>Cidade *<input required list="adoption-cities" autocomplete="address-level2" placeholder=${!this.adoptionDraft.state ? 'Selecione o estado primeiro' : this.adoptionCityLoading ? 'Carregando cidades...' : 'Digite ou selecione a cidade'} .value=${this.adoptionDraft.city} ?disabled=${!this.adoptionDraft.state || this.adoptionCityLoading || !!this.adoptionCityError} @input=${(event) => this.updateAdoptionField('city', event)} /><datalist id="adoption-cities">${this.adoptionCities.map((city) => html`<option value=${city.nome}></option>`)}</datalist>${this.adoptionCityError ? html`<small role="alert">${this.adoptionCityError}</small>` : ''}</label></div></section>
                <div class="adoption-gallery-option">
                  <label>
                    <input type="checkbox" .checked=${this.adoptionDraft.publishToGallery} @change=${this.toggleAdoptionGalleryPublication} />
                    <span><strong>Adicionar à galeria Para adoção</strong><small>Ao gerar a arte, ela será adicionada à galeria pública. Nome do responsável, telefone e localização também serão salvos e exibidos no anúncio, vinculados à sua conta. Se você não estiver conectado, pediremos login antes de publicar.</small></span>
                  </label>
                </div>
                ${this.adoptionError ? html`<p class="adoption-error" role="alert">${this.adoptionError}</p>` : ''}
                <div class="adoption-form-actions">
                  <button class="primary adoption-submit" type="submit" ?disabled=${this.adoptionLoading}>${this.adoptionLoading ? 'Gerando arte...' : 'Gerar arte de divulgação'}</button>
                  <button class="adoption-restart" type="button" @click=${this.restartAdoptionForm} ?disabled=${this.adoptionLoading || this.adoptionTestDataLoading || this.adoptionGalleryLoading}>Recomeçar</button>
                </div>
              </form>
              ${this.adoptionPreviewUrl ? html`<section class="adoption-preview"><h2>Sua divulgação está pronta</h2><img src=${this.adoptionPreviewUrl} alt="Prévia da arte 1080 por 1920" /><p class="adoption-preview-message">Salve a imagem e compartilhe! Boa sorte ♡</p><div class="adoption-actions"><button class="primary" @click=${this.downloadAdoptionArt}>Baixar imagem</button><button class="secondary" @click=${this.shareAdoptionArt}>Compartilhe</button></div>${this.adoptionShareMessage ? html`<p class="adoption-share-status" role="status">${this.adoptionShareMessage}</p>` : ''}<div class="adoption-gallery-publish"><p>Quer divulgar este animal na galeria pública “Para adoção”? A arte e os dados de contato e localização informados ficarão visíveis, vinculados à sua conta.</p><button class="primary" type="button" @click=${this.publishAdoptionToGallery} ?disabled=${this.adoptionGalleryLoading}>${this.adoptionGalleryLoading ? 'Adicionando à galeria...' : this.currentUser ? 'Adicionar à galeria Para adoção' : 'Entrar para adicionar à galeria'}</button>${this.adoptionGalleryMessage ? html`<p class="adoption-share-status" role="status">${this.adoptionGalleryMessage}</p>` : ''}${this.adoptionGalleryError ? html`<p class="adoption-error" role="alert">${this.adoptionGalleryError}</p>` : ''}</div><button class="ghost-button adoption-new-art" type="button" @click=${this.restartAdoptionForm} ?disabled=${this.adoptionGalleryLoading}>Criar nova arte</button></section>` : ''}
            </main>`
          : this.currentPage === 'my-lost' ? this.renderMyLostPage()
          : this.currentPage === 'my-matches' ? this.renderMyMatchesPage()
          : this.currentPage === 'adoption-list'
            ? html`<main class="adoption-list-page">
              <button class="adoption-back" type="button" @click=${() => location.hash = ''}>← Voltar ao início</button>
              <section class="adoption-list-intro">
                <div>
                  <span class="eyebrow">GALERIA DE ADOÇÃO</span>
                  <h1>Encontre seu novo melhor amigo</h1>
                  <p>Conheça os animais disponíveis e fale diretamente com quem está cuidando deles.</p>
                </div>
                <button class="primary" type="button" @click=${() => this.navigate('adoption-form')}>Divulgar um animal</button>
              </section>
              <section class="adoption-gallery" aria-labelledby="adoption-gallery-title">
                <div class="adoption-gallery-toolbar">
                  <div>
                    <h2 id="adoption-gallery-title">Pets procurando uma família</h2>
                    ${!this.adoptionListingsLoading && !this.adoptionListingsError ? html`<p>${this.adoptionListings.length} ${this.adoptionListings.length === 1 ? 'animal disponível' : 'animais disponíveis'}</p>` : ''}
                  </div>
                </div>
                ${this.adoptionListingsLoading
                  ? html`<div class="adoption-gallery-state" role="status"><span class="adoption-gallery-spinner" aria-hidden="true"></span><p>Carregando animais...</p></div>`
                  : this.adoptionListingsError
                    ? html`<div class="adoption-gallery-state" role="alert"><h3>Não foi possível carregar a galeria</h3><p>${this.adoptionListingsError}</p><button class="secondary" type="button" @click=${() => this.loadAdoptionListings()}>Tentar novamente</button></div>`
                    : this.adoptionListings.length
                      ? html`<div class="adoption-list-grid">
                        ${this.adoptionListings.map((animal) => html`<article class="adoption-animal-card">
                          <img src=${animal.photo || logoUrl} alt=${`Arte de divulgação de ${animal.name}`} loading="lazy" />
                          <div class="adoption-animal-info">
                            <div class="adoption-animal-card-heading">
                              <div><h3>${animal.name}</h3><p>${animal.species || 'Pet'}${animal.sex ? ` · ${animal.sex}` : ''}</p></div>
                              ${animal.size ? html`<span class="adoption-animal-size">${animal.size}</span>` : ''}
                            </div>
                            ${animal.description ? html`<p class="adoption-animal-description">${animal.description}</p>` : ''}
                            <p class="adoption-animal-location">${[animal.neighborhood, animal.city, animal.state].filter(Boolean).join(' · ')}</p>
                            ${animal.characteristics?.length ? html`<ul class="adoption-animal-tags">${animal.characteristics.map((item) => html`<li>${genderedCharacteristic(item, animal.sex)}</li>`)}</ul>` : ''}
                            ${animal.phone ? html`<a class="adoption-contact-link" href=${`tel:${animal.phone.replace(/[^0-9+]/g, '')}`}>Entrar em contato <span aria-hidden="true">→</span></a>` : ''}
                          </div>
                        </article>`)}
                      </div>`
                      : html`<div class="adoption-gallery-state adoption-gallery-empty">
                        <span class="adoption-gallery-empty-icon" aria-hidden="true">♡</span>
                        <h3>Em breve, novos pets por aqui</h3>
                        <p>A galeria ainda não tem animais publicados. Enquanto isso, você pode criar uma arte e divulgar um pet que precisa de um lar.</p>
                        <button class="primary" type="button" @click=${() => this.navigate('adoption-form')}>Criar arte para adoção</button>
                      </div>`}
              </section>
            </main>`
          : html`<section class="hero">
          <div>
            <div class="badge">TECNOLOGIA PARA O BEM</div>
            <h1>Usamos IA para <span class="highlight">reencontrar seu pet!</span></h1>
            <p>Conectamos características visuais, descrições e localização para identificar possíveis correspondências entre pets perdidos e encontrados.</p>

            <div class="actions">
              <button class="primary" @click=${() => this.startLostFlow('lost')}>Perdi meu pet</button>
              <button class="secondary" @click=${() => this.startLostFlow('sighting')}>Vi um pet na rua</button>
            </div>
          </div>

          <div class="phone">
            <div class="network">
              <div class="network-label">USANDO A TECNOLOGIA PARA AQUELES QUE NÃO SE CONSEGUEM PEDIR AJUDA</div>
              <div class="line" style="top:22%;left:18%;width:210px;transform:rotate(19deg)"></div>
              <div class="line" style="top:39%;left:22%;width:250px;transform:rotate(-12deg)"></div>
              <div class="line" style="top:58%;left:16%;width:235px;transform:rotate(16deg)"></div>
              <div class="line" style="top:74%;left:31%;width:190px;transform:rotate(-23deg)"></div>
              <div class="line" style="top:28%;left:54%;width:170px;transform:rotate(56deg)"></div>
              <div class="line" style="top:66%;left:50%;width:155px;transform:rotate(-52deg)"></div>

              <div class="paw-node" style="top:16%;left:10%"></div>
              <div class="paw-node" style="top:34%;left:16%"></div>
              <div class="paw-node" style="top:57%;left:9%"></div>
              <div class="paw-node" style="top:75%;left:25%"></div>
              <div class="paw-node main" style="top:43%;left:48%"></div>
              <div class="paw-node" style="top:20%;left:78%"></div>
              <div class="paw-node" style="top:62%;left:82%"></div>
            </div>

            <div class="screen">
              <div class="ai-card">
                <small>BUSCANDO ANIMAIS SIMILARES</small>
                <h2>3 conexões detectadas</h2>
                <p>Processando similaridade visual e textual...</p>
              </div>

              <div class="match">
                <strong>Cachorro caramelo</strong>
                <div class="score">92% match</div>
              </div>
              <div class="match">
                <strong>Possível avistamento</strong>
                <div class="score">86% match</div>
              </div>
            </div>
          </div>
        </section>

        ${this.currentUser ? html`
          <section class="pets-section">
            <div class="section-title">
              <span class="eyebrow">MEUS PETS</span>
              <h2>Seus companheiros, sempre por perto.</h2>
              <p>Cadastre os dados dos seus pets para agilizar buscas e facilitar um reencontro.</p>
            </div>
            <div class="pets-toolbar">
              <span>${this.pets.length} ${this.pets.length === 1 ? 'pet cadastrado' : 'pets cadastrados'}</span>
              <button class="primary" @click=${this.openPetForm}>Adicionar pet</button>
            </div>
            <p class="pet-error-inline">${this.petError}</p>
            ${this.pets.length ? html`
              <div class="pets-grid">
                ${this.pets.map((pet) => html`
                  <article class="pet-card">
                    <div class="pet-avatar">${pet.species === 'gato' ? '🐱' : pet.species === 'cachorro' ? '🐶' : '🐾'}</div>
                    <div>
                      <h3>${pet.name}</h3>
                      <p>${pet.species}${pet.breed ? ` · ${pet.breed}` : ''}</p>
                      <small>${pet.color}</small>
                    </div>
                    <button class="pet-remove" type="button" @click=${() => this.removePet(pet.id)} aria-label="Remover ${pet.name}">×</button>
                  </article>
                `)}
              </div>
            ` : html`<div class="empty-pets">Você ainda não cadastrou nenhum pet.</div>`}
          </section>
        ` : ''}

        ${this.renderLostFound()}

        <section class="how-it-works">
          <div class="section-title">
            <span class="eyebrow">COMO FUNCIONA</span>
            <h2>Entenda o processo de reencontro</h2>
            <p>Nossa IA trabalha em etapas para encontrar o melhor match entre pets perdidos e encontrados.</p>
          </div>

          <div class="steps-grid">
            <div class="step-card">
              <div class="step-number">1</div>
              <h3>Upload da Foto</h3>
              <p>Você envia uma foto clara do seu pet. Quanto melhor a qualidade da imagem, mais precisa será a análise.</p>
              <div class="step-icon">📸</div>
            </div>

            <div class="step-card">
              <div class="step-number">2</div>
              <h3>Análise Neural</h3>
              <p>A IA analisa características visuais: cor, porte, raça, marcas especiais e padrões únicos do animal.</p>
              <div class="step-icon">🧠</div>
            </div>

            <div class="step-card">
              <div class="step-number">3</div>
              <h3>Busca Inteligente</h3>
              <p>O sistema cruza dados visuais com localização, data e descrições para encontrar possíveis correspondências.</p>
              <div class="step-icon">🔍</div>
            </div>

            <div class="step-card">
              <div class="step-number">4</div>
              <h3>Resultados Ranqueados</h3>
              <p>Receba uma lista de possíveis matches ordenados por compatibilidade, da mais provável para a menos provável.</p>
              <div class="step-icon">✅</div>
            </div>

            <div class="step-card">
              <div class="step-number">5</div>
              <h3>Verificação Humana</h3>
              <p>Você analisa cada sugestão e entra em contato direto com quem encontrou ou procura pelo animal.</p>
              <div class="step-icon">🤝</div>
            </div>

            <div class="step-card">
              <div class="step-number">6</div>
              <h3>Reencontro Seguro</h3>
              <p>Combinam detalhes, marcas de identificação e fazem o reencontro com segurança e confiança.</p>
              <div class="step-icon">🐾</div>
            </div>
          </div>

          <div class="how-it-works-note">
            <p class="disclaimer"><strong>Importante:</strong> A IA suporta sua busca, mas não substitui o julgamento humano. Sempre verifique as características do animal antes de se encontrar com alguém.</p>
          </div>
        </section>
        `}
      </div>
    `;
  }
}


customElements.define('cade-meu-pet-app', CadeMeuPetApp);
