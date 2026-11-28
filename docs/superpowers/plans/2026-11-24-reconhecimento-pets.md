# Reconhecimento de pets por foto — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Substituir o matcher por texto da página "Perdi meu animal" por reconhecimento foto-a-foto entre duas classes (perdidos × achados), com avistamento anônimo geolocalizado, avisos por e-mail aos dois lados e busca ativa por 60 dias.

**Architecture:** O cliente (Lit) comprime e sobe a foto ao Storage e chama funções *callable* (Cloud Functions 2ª geração). A função valida a foto com Gemini, gera embedding na Vertex AI, geocodifica, grava o documento com vetor e roda o match na classe oposta (`findNearest` por espécie + UF → ranking por semelhança e distância → Gemini confere até 5 pares). Toda escrita em `lost_pets`/`found_pets`/`matches` é feita só pelas funções; e-mails saem pela extensão Trigger Email (coleção `mail`).

**Tech Stack:** Lit 3 + Vite (existente), Firebase JS SDK 12 (Auth anônimo, Functions, App Check), Cloud Functions for Firebase (Node 22, ESM, `firebase-functions` v6+, `firebase-admin` v13+), Vertex AI `multimodalembedding@001`, `@google/genai` (Vertex) com `gemini-3.7-flash`, Google Geocoding API, Firestore vector search, extensão `firebase/firestore-send-email`, Vitest, `@firebase/rules-unit-testing` + Emulator Suite (Java 21 já instalado).

**Spec:** `docs/superpowers/specs/2026-11-24-reconhecimento-pets-design.md`

## Global Constraints

- Projeto `cademeupet-2026`, plano Blaze (o dono muda o plano antes da Task 4 ser implantada).
- Funções na região `southamerica-east1`; chamadas Vertex AI em `us-central1`.
- Embedding: `multimodalembedding@001`, dimensão **1408**, distância **COSINE**.
- `findNearest` com `limit: 20`, pré-filtro `species` + `state` (+ `status == 'active'` em perdidos).
- Limiar vetorial: semelhança `>= 0.70` (distância cosseno `<= 0.30`). No máximo **5** pares ao Gemini.
- Exibir matches com `score >= 50`; e-mail só com `score >= 70`.
- Achado só vale se `seenAt >= lostAt - 2 dias`.
- No máximo 1 e-mail ao tutor a cada **6 h** por pet procurado (digest).
- Busca ativa por **60 dias**; e-mail de renovação aos 55 dias; renovar soma +60 dias a partir de agora.
- Avistamentos anônimos: máximo **20 por uid por dia**; documento `sighting` **sem** nenhum campo de autoria.
- Espécies: somente `'Cachorro'` e `'Gato'` (mesma grafia do fluxo de adoção).
- Contato do resgatador: `contactType ∈ {'instagram','phone','email'}` + `contactValue`; contato do tutor **nunca** aparece em documento legível por terceiros.
- `rescue` mostra só bairro/cidade; `sighting` mostra endereço aproximado.
- Texto de resultado sempre "Parece X% com…", nunca "é o seu pet".
- Aviso antes da foto: "Fotografe só o animal. Fotos sem cão/gato ou com pessoas em destaque são recusadas."
- Mensagem de recusa: "Não encontramos um cão ou gato nesta foto. Fotografe só o animal, sem pessoas em destaque."
- Fotos comprimidas no cliente com `optimizeImage` existente (1600 px, JPEG 0.88), < 10 MB no Storage.
- Toda callable com `enforceAppCheck: true`.
- Textos de UI em pt-BR.

## Review Focus

1. **Usuário anônimo tratado como logado** — após um "Vi na rua", o cabeçalho deve continuar mostrando "Entrar", e "Perdi meu pet"/"Está comigo" devem pedir login real. (teste: Task 8, Step 4)
2. **Localização negada ou demorada** — sem permissão ou após 10 s, o "Vi na rua" deve pedir o endereço digitado em vez de travar ou enviar sem local. (teste: Task 9, Step 3)
3. **Ponto fora do Brasil / geocodificação sem UF** — a função deve recusar com "Não conseguimos identificar o estado deste local." em vez de gravar `state` vazio. (teste: Task 2, Step 1 e Task 5, Step 1)
4. **"Avisar o tutor" clicado várias vezes** — envia um único e-mail por match. (teste: Task 7, Step 1)
5. **Data da perda no futuro / mais de 1 ano atrás** — `reportLost` recusa. (teste: Task 5, Step 1)

---

## File Structure

```
functions/
  package.json                 ESM, node 22, deps + vitest
  vitest.config.js
  src/
    index.js                   exporta todas as funções
    config.js                  constantes do Global Constraints
    matching/rank.js           puro: haversineKm, isTemporallyCompatible, rankCandidates
    matching/run-match.js      orquestra findNearest → rank → Gemini → grava matches
    ai/embed.js                embedImage(buffer)
    ai/gemini.js               checkPhoto(buffer), compareAnimals(lostBuf, foundBuf)
    geo/geocode.js             reverseGeocode, forwardGeocode, parseGeocodeResult
    reports/validate.js        puro: validateLostInput, validateFoundInput
    reports/callables.js       reportLost, reportFound, notifyTutor, renewLostPet, markLostPetFound
    reports/services.js        createServices() — injeção dos clientes externos (stub em teste)
    triggers/adoption-mirror.js  onDocumentWritten(adoption_listings/{id})
    notify/emails.js           puro: montam {to, message:{subject, html}}
    notify/schedulers.js       sendTutorDigests (horário), lostPetLifecycle (diário)
  test/
    rank.test.js, geocode.test.js, validate.test.js, emails.test.js, gemini.test.js
    rules.test.js              (emulador)
    callables.test.js          (emulador, serviços stub)
firestore.rules / storage.rules / firestore.indexes.json / firebase.json
src/services/firebase.js       + functions, anonymous auth, App Check
src/features/lost-found/lost-found-feature.js   substitui matching-feature.js
src/features/pets/pets-feature.js               remove fluxo 'lost'
src/app/cade-meu-pet-app.js    página lost-pet nova + rotas #/meus-procurados, #/meus-matches
src/styles.css
```

---

### Task 1: Scaffold das funções + ranking puro

**Files:**
- Create: `functions/package.json`, `functions/vitest.config.js`, `functions/src/config.js`, `functions/src/matching/rank.js`, `functions/src/index.js` (vazio por ora)
- Modify: `firebase.json` (bloco `"functions": { "source": "functions", "runtime": "nodejs22" }`), `.gitignore` (nada; `node_modules/` já coberto)
- Test: `functions/test/rank.test.js`

**Interfaces:**
- Produces:
  - `config.js`: `REGION='southamerica-east1'`, `VERTEX_LOCATION='us-central1'`, `EMBED_DIM=1408`, `KNN_LIMIT=20`, `MIN_SIMILARITY=0.70`, `MAX_GEMINI_PAIRS=5`, `SHOW_SCORE=50`, `EMAIL_SCORE=70`, `SEEN_MARGIN_MS=2*86400000`, `DIGEST_INTERVAL_MS=6*3600000`, `ACTIVE_DAYS=60`, `RENEW_NOTICE_DAY=55`, `SIGHTINGS_PER_DAY=20`, `SPECIES=['Cachorro','Gato']`, `DISTANCE_PENALTY_PER_KM=0.002`, `MAX_DISTANCE_PENALTY=0.10`.
  - `haversineKm(a:{lat,lng}, b:{lat,lng}): number`
  - `isTemporallyCompatible(lostAt: Date, seenAt: Date): boolean` — `seenAt >= lostAt - SEEN_MARGIN_MS`
  - `rankCandidates(candidates: Array<{id, vectorDistance, location?, ...}>, origin:{lat,lng}|null): Array<{...c, similarity, distanceKm, rankScore}>` — `similarity = 1 - vectorDistance`; descarta `similarity < MIN_SIMILARITY`; `rankScore = similarity - min(distanceKm*DISTANCE_PENALTY_PER_KM, MAX_DISTANCE_PENALTY)` (`distanceKm=null` → penalidade máxima); ordena desc; corta em `MAX_GEMINI_PAIRS`.

- [ ] **Step 1: Write the failing tests** (`rank.test.js`)
  - `haversineKm({lat:-23.5505,lng:-46.6333},{lat:-22.9068,lng:-43.1729})` ≈ 357 (±3).
  - `isTemporallyCompatible(new Date('2026-11-10'), new Date('2026-11-08T12:00Z'))` → `true`; com `seenAt='2026-11-07'` → `false`.
  - `rankCandidates` com distâncias `[0.10, 0.25, 0.35]` e sem origem → 2 itens, ids na ordem de menor distância vetorial; o de `0.35` some.
  - Dois candidatos com mesma `vectorDistance=0.2`, um a 1 km e outro a 100 km → o de 1 km vem primeiro.
  - 8 candidatos válidos → retorna 5.
- [ ] **Step 2:** `cd functions && npm install && npx vitest run test/rank.test.js` → FAIL (módulo inexistente).
- [ ] **Step 3:** Implementar `config.js` e `rank.js` conforme Interfaces.
- [ ] **Step 4:** `npx vitest run test/rank.test.js` → PASS.
- [ ] **Step 5:** Commit `feat(functions): scaffold e ranking de candidatos`.

### Task 2: Geocodificação

**Files:**
- Create: `functions/src/geo/geocode.js`
- Test: `functions/test/geocode.test.js` (fixtures JSON inline, sem rede)

**Interfaces:**
- Consumes: segredo `MAPS_API_KEY` (`defineSecret` em `config.js`).
- Produces:
  - `parseGeocodeResult(json): {state, city, neighborhood, approxAddress, location:{lat,lng}}` — `state` = `short_name` de `administrative_area_level_1`, `city` = `long_name` de `administrative_area_level_2`, `neighborhood` = `sublocality_level_1` ou `sublocality` ou `''`, `approxAddress` = rua (`route`) + `, ` + bairro (sem número da casa). Lança `HttpsError('invalid-argument','Não conseguimos identificar o estado deste local.')` se `status !== 'OK'`, sem resultado, ou país ≠ `BR`.
  - `reverseGeocode(lat, lng)` e `forwardGeocode(address)` (com `components=country:BR`, `language=pt-BR`) → `parseGeocodeResult` do primeiro resultado. Usar `fetch` nativo.

- [ ] **Step 1: Write the failing tests:** fixture de São Paulo/Pinheiros → `{state:'SP', city:'São Paulo', neighborhood:'Pinheiros', approxAddress:'Rua dos Pinheiros, Pinheiros'}`; fixture com país `AR` → lança com a mensagem acima; `status:'ZERO_RESULTS'` → lança.
- [ ] **Step 2:** `npx vitest run test/geocode.test.js` → FAIL.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(functions): geocodificação`.

### Task 3: Clientes de IA (embedding + Gemini)

**Files:**
- Create: `functions/src/ai/embed.js`, `functions/src/ai/gemini.js`
- Test: `functions/test/gemini.test.js`

**Interfaces:**
- Produces:
  - `embedImage(buffer: Buffer): Promise<number[]>` — POST `https://us-central1-aiplatform.googleapis.com/v1/projects/${project}/locations/us-central1/publishers/google/models/multimodalembedding@001:predict`, corpo `{instances:[{image:{bytesBase64Encoded}}], parameters:{dimension:1408}}`, token via `GoogleAuth` (`google-auth-library`, escopo cloud-platform); retorna `predictions[0].imageEmbedding`; lança se tamanho ≠ 1408.
  - `checkPhoto(buffer): Promise<{ok:boolean, species:'Cachorro'|'Gato'|null, reason:string}>` — Gemini em JSON (`responseMimeType: 'application/json'`, temperatura 0.1). `ok=false` se não há cão/gato ou se uma pessoa é o assunto principal.
  - `compareAnimals(lostBuf, foundBuf): Promise<{score:number, reason:string}>` — prompt: decidir se é o **mesmo indivíduo** olhando manchas, orelhas, cauda, coleira, porte; `score` 0–100 inteiro; `reason` ≤ 80 caracteres em pt-BR. Clampar score a [0,100].
  - Helpers puros exportados para teste: `parseCheckPhoto(text)`, `parseCompare(text)`.
- `@google/genai`: `new GoogleGenAI({ vertexai: true, project, location: 'global' })`, modelo `gemini-3.7-flash`.

- [ ] **Step 1: Write the failing tests:** `parseCompare('{"score":134,"reason":"x"}')` → `{score:100}`; `parseCompare('lixo')` → `{score:0, reason:''}` (não lança); `parseCheckPhoto('{"hasAnimal":true,"species":"cachorro","personIsSubject":false}')` → `{ok:true, species:'Cachorro'}`; com `personIsSubject:true` → `ok:false`; espécie `'coelho'` → `ok:false`.
- [ ] **Step 2:** → FAIL. **Step 3:** implementar. **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(functions): clientes Vertex embedding e Gemini`.

### Task 4: Regras, índices e storage

**Files:**
- Modify: `firestore.rules` (remover `foundPets` e `lostReports`; adicionar abaixo), `storage.rules`, `firebase.json` (`"firestore": {"rules": ..., "indexes": "firestore.indexes.json"}`, bloco `emulators` auth/firestore/functions/storage)
- Create: `firestore.indexes.json`
- Test: `functions/test/rules.test.js` (`@firebase/rules-unit-testing`, rodar com `firebase emulators:exec --only firestore,storage "npx vitest run test/rules.test.js"`)

**Interfaces:**
- Firestore:
  - `lost_pets/{id}`: read se `resource.data.ownerId == auth.uid`; write `false`.
  - `found_pets/{id}`: read/write `false`.
  - `matches/{id}`: read se `auth.uid in [resource.data.lostOwnerId, resource.data.foundOwnerId]` **e** `auth.token.firebase.sign_in_provider != 'anonymous'`; write `false`.
  - `report_limits/{uid}`, `mail/{id}`: read/write `false`.
- Índices vetoriais (`firestore.indexes.json`, `vectorConfig: {dimension:1408, flat:{}}` no campo `embedding`):
  - `found_pets`: `species ASC, state ASC, embedding`.
  - `lost_pets`: `species ASC, state ASC, status ASC, embedding`.
  - Composto: `found_pets` `kind, species, state` (contagem de avistamentos); `lost_pets` `status, expiresAt`; `matches` `lostId, notifiedTutor`.
- Storage: `lost/{uid}/{file}` e `found/{uid}/{file}`: write se `auth.uid == uid`, `size < 10MB`, `contentType` imagem; read `false` (as URLs exibidas são de download token geradas pela função).

- [ ] **Step 1: Write the failing tests:** dono lê seu `lost_pets`, outro usuário não; ninguém lê `found_pets`; cliente não cria `lost_pets` nem `matches`; `foundOwnerId` lê o match; usuário anônimo com uid igual a `lostOwnerId` não lê; upload em `found/{outroUid}/x.jpg` negado; upload 11 MB negado.
- [ ] **Step 2:** → FAIL. **Step 3:** escrever regras e índices. **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat: regras e índices de perdidos/achados`.

### Task 5: Callables `reportLost` e `reportFound` + match

**Files:**
- Create: `functions/src/reports/validate.js`, `functions/src/reports/services.js`, `functions/src/matching/run-match.js`, `functions/src/reports/callables.js`
- Modify: `functions/src/index.js`
- Test: `functions/test/validate.test.js`, `functions/test/callables.test.js` (emulador firestore+storage, serviços stub)

**Interfaces:**
- `createServices(overrides = {})` → `{ embedImage, checkPhoto, compareAnimals, reverseGeocode, forwardGeocode, now: () => new Date() }`; `callables.js` exporta também `makeHandlers(services)` para teste.
- `validateLostInput(data, now): {name, species, lostAt: Date, photoPath, notes, place: {lat,lng}|{address}}` — nome 1–30, espécie ∈ SPECIES, `lostAt` não no futuro (+5 min tolerância) e não > 365 dias, `notes` ≤ 200, `photoPath` começa com `lost/${uid}/`.
- `validateFoundInput(data, uid, now): {kind:'sighting'|'rescue', species|null, photoPath, notes, place, contactType?, contactValue?}` — `rescue` exige usuário não anônimo e contato válido (instagram `^@?[A-Za-z0-9._]{1,30}$`, phone 10–13 dígitos, email simples); `notes` ≤ 140; `photoPath` começa com `found/${uid}/`.
- `reportLost(data) → {lostId, matches: MatchView[], otherSightingsCount: number}` — exige login não anônimo.
- `reportFound(data) → {foundId, matches: MatchView[]}` — `sighting` aceita anônimo; incrementa `report_limits/{uid}` (`{day:'YYYY-MM-DD', count}`) em transação e recusa com `resource-exhausted` acima de 20/dia. Para `sighting` retorna `matches: []` ao cliente (o fotógrafo não vê tutores).
- `runMatch({direction:'lost→found'|'found→lost', sourceRef, sourceData, sourceBuffer}, services): Promise<MatchView[]>` — findNearest com pré-filtros, filtro temporal em memória, `rankCandidates`, `compareAnimals` (baixa a foto de cada candidato do Storage), grava `matches/{lostId}_{foundId}` para `score >= SHOW_SCORE` com `notifiedTutor:false`, `notifiedFinder:false`; retorna os gravados ordenados por `score`.
- `MatchView` (gravado no doc do match e retornado): `{ lostId, lostOwnerId, foundId, foundKind, foundOwnerId|null, score, reason, distanceKm, foundPhotoUrl, lostPhotoUrl, lostName, lostNeighborhood, lostCity, seenAt, foundPlaceLabel, foundContact|null }` — `foundPlaceLabel` = `approxAddress` para sighting, `neighborhood, city` para rescue/adoption; `foundContact` = `{type,value}` de rescue, `{type:'phone', value: listing.phone}` de adoption, `null` para sighting.
- Fluxo comum: baixar foto do Storage → `checkPhoto` (se `ok=false` apaga o arquivo e lança `invalid-argument` com a mensagem de recusa do Global Constraints) → `species` = escolhida pelo usuário ou detectada → geocode (`reverse` se lat/lng, senão `forward`) → `embedImage` → mover foto para `lost/public/` / `found/public/` e gerar URL com `getDownloadURL` do Admin → gravar doc (`lost_pets` com `status:'active'`, `expiresAt = now+60d`, `ownerEmail` do token) → `runMatch`.
- `otherSightingsCount` = `count()` de `found_pets` `kind=='sighting'`, mesma espécie e UF, menos os avistamentos já em `matches`.

- [ ] **Step 1: Write the failing tests:**
  - `validate.test.js`: `lostAt` amanhã → lança; `lostAt` há 400 dias → lança; rescue anônimo → lança; instagram `'@pet.resgate'` ok, `'a b'` lança; sighting sem espécie → `species:null`.
  - `callables.test.js` (stubs: `embedImage` retorna vetores fixos de 1408 posições — mesmo vetor = semelhança 1; `compareAnimals` → `{score:88, reason:'mesma mancha'}`; geocode → SP):
    - reportFound sighting cria doc **sem** `ownerId`/`reporterId`/`uid` em nenhum campo (assert sobre as chaves).
    - `checkPhoto` `ok:false` → erro com a mensagem de recusa e arquivo removido do Storage.
    - geocode lançando "Não conseguimos identificar o estado…" → nenhum doc criado.
    - reportLost depois de um sighting idêntico em SP → 1 match com `score 88`, `foundContact:null`; mesmo sighting em RJ → 0 matches.
    - sighting com `seenAt` 3 dias antes de `lostAt` → 0 matches.
    - 21º sighting do mesmo uid no dia → `resource-exhausted`.
    - reportLost por anônimo → `unauthenticated`.
- [ ] **Step 2:** `npx vitest run test/validate.test.js` e `firebase emulators:exec --only firestore,storage,auth "npx vitest run test/callables.test.js"` → FAIL.
- [ ] **Step 3:** Implementar conforme Interfaces; callables com `{ region: REGION, enforceAppCheck: true, secrets: [MAPS_API_KEY], memory: '512MiB', timeoutSeconds: 120 }`.
- [ ] **Step 4:** → PASS.
- [ ] **Step 5:** Commit `feat(functions): reportLost/reportFound com match visual`.

### Task 6: Espelho dos anúncios de adoção

**Files:**
- Create: `functions/src/triggers/adoption-mirror.js`
- Modify: `functions/src/index.js`
- Test: casos em `functions/test/callables.test.js` (chamando o handler exportado `mirrorAdoption(before, after, listingId, services)`)

**Interfaces:**
- `onDocumentWritten('adoption_listings/{id}')`:
  - Publicado (`isPublished && status=='available'`) e espécie ∈ SPECIES → upsert `found_pets/adoption_{id}`: `kind:'adoption'`, `listingId`, `foundOwnerId: listing.ownerId`, `species`, foto = `photos[0]` (foto original, **não** a arte `photo`), `forwardGeocode(\`${neighborhood}, ${city}, ${state}\`)`, `seenAt = createdAt`, `contactPhone = phone`. Recalcula embedding só se `photos[0]` mudou. Depois `runMatch('found→lost')`.
  - Saiu de available / apagado / espécie `Outro` → apaga `found_pets/adoption_{id}`.

- [ ] **Step 1: Failing tests:** criar listing Cachorro → doc `adoption_{id}` existe com `kind:'adoption'`; listing `status:'adopted'` → doc removido; `species:'Outro'` → nenhum doc; atualizar só `description` → `embedImage` stub não é chamado de novo.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(functions): anúncios de adoção entram como achados`.

### Task 7: Avisos e ciclo de vida

**Files:**
- Create: `functions/src/notify/emails.js`, `functions/src/notify/schedulers.js`
- Modify: `functions/src/reports/callables.js` (+ `notifyTutor`, `renewLostPet`, `markLostPetFound`), `functions/src/index.js`
- Test: `functions/test/emails.test.js`, casos em `callables.test.js`

**Interfaces:**
- `emails.js` (puros, retornam `{to, message:{subject, html}}`; base URL `https://www.conectaipet.com.br`):
  - `tutorDigestEmail(lostPet, matches)` — assunto `"${n} animal(is) parecido(s) com ${name}"`; cada item: foto, "Parece X% com o seu", motivo, `seenAt` formatado `dd/MM às HH:mm` (America/Sao_Paulo), `foundPlaceLabel`, distância; link `#/meus-procurados`.
  - `finderMatchEmail(to, match)` — "Este animal parece X% com um pet procurado" + foto do perdido, bairro/cidade onde sumiu, link `#/meus-matches`. **Não** contém e-mail/telefone do tutor.
  - `tutorContactEmail(lostPet, match, contact)` — "Quem está com um animal parecido com o seu quer falar com você" + contato.
  - `renewalEmail(lostPet)` — link `#/meus-procurados?renovar=${id}`.
- `notifyTutor({matchId})` — só `foundOwnerId == auth.uid`; transação: se `finderContactedTutorAt` já existe, retorna `{alreadySent:true}` sem novo e-mail; senão grava `mail` com `tutorContactEmail` e marca a data.
- `renewLostPet({lostId})` (dono) → `expiresAt = now+60d`, `status:'active'`, `renewalEmailSentAt: null`. `markLostPetFound({lostId})` (dono) → `status:'found'`.
- `runMatch` passa a, para cada match com `foundOwnerId` e `score >= EMAIL_SCORE`, gravar `finderMatchEmail` e `notifiedFinder:true` (e-mail do dono via `admin.auth().getUser`).
- `sendTutorDigests` (`onSchedule('every 60 minutes')`): matches `notifiedTutor==false && score>=EMAIL_SCORE` agrupados por `lostId`; envia só se `lost.status=='active'` e `now - lastEmailAt >= 6h`; grava um `mail` com `tutorDigestEmail`, marca os matches `notifiedTutor:true`, `lastEmailAt=now`.
- `lostPetLifecycle` (`onSchedule('every day 09:00')`, fuso `America/Sao_Paulo`): ativos com `expiresAt - now <= 5d` e sem `renewalEmailSentAt` → `renewalEmail`; ativos com `expiresAt <= now` → `status:'closed'`.
- Instalação: `firebase ext:install firebase/firestore-send-email` com coleção `mail`, SMTP do provedor escolhido pelo dono, remetente `ConectAI Pet <avisos@conectaipet.com.br>` (dono confirma domínio).

- [ ] **Step 1: Failing tests:** `finderMatchEmail` html não contém o `ownerEmail` do tutor; `notifyTutor` chamado 2× → 1 doc em `mail`, segunda resposta `{alreadySent:true}`; `notifyTutor` por quem não é `foundOwnerId` → `permission-denied`; digest com `lastEmailAt` há 2 h → nenhum e-mail; há 7 h com 3 matches → 1 e-mail com 3 itens; lifecycle fecha ativo vencido e envia renovação a quem vence em 4 dias; data formatada `23/11 às 14:05` para `2026-11-23T17:05Z`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(functions): e-mails, digest de 6h e renovação de 60 dias`.

### Task 8: Serviços do cliente + remoção do fluxo antigo

**Files:**
- Modify: `src/services/firebase.js` (+ `getFunctions(app,'southamerica-east1')`, `httpsCallable`, `signInAnonymously`, `initializeAppCheck` com `ReCaptchaEnterpriseProvider(import.meta.env.VITE_RECAPTCHA_SITE_KEY)`, `connectFunctionsEmulator`/`connectAuthEmulator`/`connectFirestoreEmulator`/`connectStorageEmulator` quando `import.meta.env.VITE_USE_EMULATORS === 'true'`), `.env.example` (`VITE_RECAPTCHA_SITE_KEY=`, `VITE_USE_EMULATORS=false`)
- Delete: `src/features/matching/matching-feature.js`
- Modify: `src/features/pets/pets-feature.js` (remover `openLostPetForm`, `findMatchesForLostPet` e o ramo `'lost'`), `src/app/cade-meu-pet-app.js` (remover `withMatching`, estados `flowMode/matches/analysisResult/...` e as seções `#upload`/`#matches` antigas; `onAuthStateChanged` grava `this.currentUser = user?.isAnonymous ? null : user` e guarda `this.authUser = user`)

**Interfaces:**
- Produces: `callFn(name: string, data: object): Promise<any>` em `firebase.js` (wrapper de `httpsCallable`, devolve `.data`); `ensureAnonymousUser(): Promise<User>` — reaproveita o usuário atual (anônimo ou não) ou chama `signInAnonymously`.

- [ ] **Step 1:** `npm run build` → PASS antes de mexer (linha de base).
- [ ] **Step 2:** Aplicar as mudanças.
- [ ] **Step 3:** `npm run build` → PASS, sem referências a `foundPets`, `lostReports`, `matchScore` (`grep -rn "foundPets\|lostReports\|matchScore" src` → vazio).
- [ ] **Step 4 (Review Focus 1):** Com emuladores, no navegador: `await ensureAnonymousUser()` pelo console → cabeçalho continua "Entrar" e `app.currentUser === null`.
- [ ] **Step 5:** Commit `refactor: remove matcher por texto e prepara cliente`.

### Task 9: Telas da página "Perdi meu animal"

**Files:**
- Create: `src/features/lost-found/lost-found-feature.js` (mixin `withLostFound`, mesmo padrão de `withAdoption`)
- Modify: `src/app/cade-meu-pet-app.js` (render da página `lost-pet` e novas páginas `my-lost` → `#/meus-procurados`, `my-matches` → `#/meus-matches`; `pageFromHash` aceita query `?renovar=`), `src/styles.css`

**Interfaces:**
- Consumes: `callFn('reportLost'|'reportFound'|'notifyTutor'|'renewLostPet'|'markLostPetFound', …)`, `ensureAnonymousUser`, `optimizeImage` (de `withAdoption`), regras de leitura da Task 4.
- Estado: `lostFlow: 'choose'|'lost'|'sighting'|'rescue'`, `lostDraft`, `foundDraft`, `lostResults: MatchView[]`, `otherSightingsCount`, `lostBusy`, `lostError`, `geoStatus: 'idle'|'locating'|'ok'|'denied'`.
- Métodos:
  - `startSighting()` — `ensureAnonymousUser()`; dispara `getCurrentPosition({enableHighAccuracy:true, timeout:10000, maximumAge:0})` ao abrir a câmera; sucesso → `geoStatus='ok'`; erro/timeout → `geoStatus='denied'` e exibe campo "Onde você viu?" obrigatório.
  - `submitSighting()`, `submitRescue()`, `submitLost()` — upload para `found/${uid}/${Date.now()}.jpg` ou `lost/${uid}/…`, depois callable; erros da função exibidos como vieram (`error.message`).
  - `contactFinder(matchId)` — `notifyTutor`; botão vira "Tutor avisado".
- Telas (texto conforme spec):
  - Escolha: cards "Perdi meu pet" e "Encontrei um pet" → [ Vi na rua ] [ Está comigo ].
  - Vi na rua: aviso fixo de foto; botão "Fotografar" (`<input type="file" accept="image/*" capture="environment">`); indicador "Localização capturada ✓"/"Informe onde viu"; observação opcional ≤ 140; enviar → "Obrigado! Se um tutor estiver procurando um animal parecido, ele será avisado."
  - Está comigo (login): foto, onde encontrou (localização ou endereço), seletor de contato Instagram/Telefone/E-mail + valor; resultado lista pets procurados com "Avisar o tutor".
  - Perdi meu pet (login): foto, nome, espécie (Cachorro/Gato), data/hora em que sumiu, onde sumiu (localização ou endereço), observações → cards de resultado + "Além destes, temos N outros {cães|gatos} avistados em {UF} que continuamos comparando com o seu." + "Vamos te avisar por e-mail por 60 dias."
  - Card (tutor): foto, "Parece X% com o seu", motivo, "{Visto na rua|Lar temporário|Para adoção} · dd/MM às HH:mm · {foundPlaceLabel} · N km", contato quando houver.
  - `#/meus-procurados`: lista `lost_pets` do usuário com matches (consulta `matches where lostOwnerId == uid`), botões "Encontrei!" e, se `?renovar=ID`, chama `renewLostPet` ao abrir e mostra "Busca renovada por mais 60 dias".
  - `#/meus-matches`: `matches where foundOwnerId == uid`, card com foto do perdido e "Avisar o tutor".

- [ ] **Step 1:** `npm run build` → PASS (linha de base).
- [ ] **Step 2:** Implementar.
- [ ] **Step 3 (verificação no navegador, emuladores + serviços stub via `VITE_USE_EMULATORS=true`, porta 5291 — nunca 5173):**
  - Vi na rua com geolocalização negada (Playwright `context.grantPermissions([])`) → campo de endereço aparece e envio sem endereço é bloqueado. *(Review Focus 2)*
  - Vi na rua com posição simulada (`-23.5617,-46.6826`) → mensagem de obrigado; documento no emulador sem campo de autoria.
  - Perdi meu pet com a mesma foto → card "Parece 88% com o seu" e a frase de outros avistamentos.
  - Largura 375 px: sem rolagem horizontal; capturas em `.playwright-mcp/` apagadas ao final.
- [ ] **Step 4:** Commit `feat: telas de perdido, avistamento e resgate`.

### Task 10: Implantação e calibração (com o dono)

**Pré-requisitos do dono:** plano Blaze; ativar Auth anônimo; criar chave reCAPTCHA Enterprise e registrar App Check para o domínio; ativar APIs Vertex AI e Geocoding; criar a chave Maps restrita à Geocoding API e salvar com `firebase functions:secrets:set MAPS_API_KEY`; conta SMTP para a extensão.

- [ ] **Step 1:** `firebase deploy --only firestore:rules,firestore:indexes,storage` → índices vetoriais em "Ready" no console (`gcloud firestore indexes composite list` mostra os dois `vectorConfig`).
- [ ] **Step 2:** `firebase deploy --only functions` e instalar a extensão de e-mail.
- [ ] **Step 3: Calibração:** com ~10 pares de fotos do mesmo animal e ~10 pares de animais parecidos diferentes (o dono fornece), rodar um script `functions/scripts/calibrate.js` (somente leitura, chama `embedImage`/`compareAnimals`) e imprimir semelhança vetorial e score por par. Ajustar `MIN_SIMILARITY`, `SHOW_SCORE`, `EMAIL_SCORE` em `config.js` se algum par verdadeiro ficar abaixo, e registrar os valores finais no spec.
- [ ] **Step 4:** `npm run build && firebase deploy --only hosting --non-interactive`; conferir que o `index-*.js` em https://www.conectaipet.com.br/ é o mesmo de `dist/assets`.
- [ ] **Step 5:** Teste de ponta a ponta em produção com um celular real (avistamento com GPS → cadastro de perdido → e-mail recebido).
