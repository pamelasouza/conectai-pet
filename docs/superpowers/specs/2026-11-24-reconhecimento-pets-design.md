# Reconhecimento de pets por foto — Design

Data: 2026-11-24 · Projeto: ConectAI Pet (`cademeupet-2026`) · Página: "Perdi meu animal" (`#/perdi-meu-animal`)

## Intenção

Quem perdeu um animal precisa de um norte de onde procurar. Hoje a página compara textos gerados pela IA ("cachorro, caramelo, SRD"), o que não distingue dois animais parecidos, e nem guarda as fotos. A nova versão compara **foto com foto** e diz ao tutor: *"seu animal parece 87% com este, visto em 23/11 às 14h na Rua X, a 1,2 km de onde sumiu"* — seja um avistamento de alguém que só passou na rua, alguém que resgatou e está como lar temporário, ou um anúncio de adoção de quem já perdeu a esperança de achar o dono.

## Duas classes, sempre cruzadas

| Classe | Origens | Quem publica |
|---|---|---|
| **Perdidos** (`lost_pets`) | tutor que procura o animal | tutor logado |
| **Achados** (`found_pets`) | `sighting` — vi na rua e fotografei · `rescue` — resgatei, está comigo · `adoption` — anúncio de adoção existente | sighting: anônimo · rescue: logado · adoption: espelhado de `adoption_listings` |

A comparação é **sempre entre classes**, nunca dentro da mesma:

- **Entrou um perdido** → busca entre os achados do mesmo estado e mostra os resultados na hora.
- **Entrou um achado** → busca entre os perdidos *ativos* do mesmo estado; se der match forte, avisa o tutor por e-mail.
- **Os dois lados são avisados quando o achado tem dono** (`rescue` ou `adoption`): quem resgatou/anunciou recebe "este animal parece X% com um pet procurado" e um botão **"Avisar o tutor"**. O contato do tutor **nunca** é revelado a terceiros (evita golpe do Pix); o botão dispara um e-mail ao tutor com o contato que o resgatador/anunciante escolheu, e o tutor decide se entra em contato. Avistamentos (`sighting`) não têm dono, então só o tutor é avisado.

Assim a busca do tutor fica "viva" sem varreduras periódicas: cada nova foto de achado é comparada com todos os perdidos no momento em que chega.

## Objetivos

- Reconhecimento visual real (rede neural), não por texto.
- Avistamento anônimo em poucos toques: abrir, fotografar, enviar — local e hora gravados automaticamente.
- Resultado com: foto, % de semelhança, motivo curto ("mesma mancha branca no peito"), data/hora, endereço aproximado, distância, origem (visto na rua / lar temporário / adoção) e contato quando houver (resgate/adoção).
- Aviso por e-mail ao tutor quando um novo achado for parecido, e ao resgatador/anunciante quando o animal dele parecer um pet procurado.
- Mostrar ao tutor, abaixo dos resultados, quantos outros avistamentos existem: *"Além destes, temos N outros cães avistados em SP que continuamos comparando com o seu."* (contagem por espécie + estado, sem fotos).
- Escopo geográfico: no máximo o estado.

## Não-objetivos (por agora)

- WhatsApp e notificação push (e-mail primeiro).
- Busca fora do estado.
- Modelo próprio treinado para reconhecer pets.
- Galeria pública navegável de avistamentos — avistamentos só aparecem como resultado de match para tutores (só a contagem é exibida).

## Anti-objetivos (seria fracasso mesmo funcionando)

- Afirmar "é o seu pet". O texto é sempre "parece X% com".
- Vincular um avistamento à pessoa que fotografou (nenhum uid, nome ou e-mail no documento do avistamento).
- Encher o tutor de e-mails: no máximo um e-mail por perdido a cada 6 h, agrupando os matches novos.
- Exibir a localização exata de um resgatador (pode ser a casa dele). Para `rescue`, mostrar só bairro/cidade + o contato que ele escolheu.
- Revelar o contato do tutor a resgatadores/anunciantes.

## Abordagens consideradas

1. **Embeddings + busca vetorial + conferência pelo Gemini (escolhida).** Cada foto vira um vetor; o Firestore acha os mais parecidos; o Gemini confere os melhores pares lado a lado e dá o % e o motivo. Escala para milhares de registros e separa "parecido" de "o mesmo animal".
2. **Só Gemini comparando com tudo.** Simples, mas custo e tempo crescem com cada registro; inviável após algumas dezenas.
3. **Modelo próprio de re-identificação de pets.** Mais preciso em teoria, mas exige GPU, treino e manutenção, e depende de foto frontal — rara em fotos de rua.

Plataforma: **continuar no Firebase** (o app já usa Auth, Firestore, Storage, Hosting e Gemini). Supabase (pgvector + PostGIS) faria vetor + raio numa só consulta, mas a migração não se paga neste volume. O dono do projeto vai mudar para o plano **Blaze** (necessário para Cloud Functions e Vertex AI).

Escalonar bairro → cidade → estado foi descartado: a busca vetorial custa o mesmo para qualquer área, e parar no bairro pode esconder o animal certo no bairro vizinho. No lugar: **uma busca por espécie + estado, ordenada por semelhança e distância em km**.

## Como funciona

### Pipeline de match (Cloud Functions, Node, 2ª geração, região `southamerica-east1`)

1. Cliente comprime a foto (reusar `optimizeImage`, 1600 px, JPEG) e envia ao Storage.
2. Cliente chama uma função *callable* (`reportLost` ou `reportFound`) com os metadados e o caminho da foto.
3. A função:
   1. valida entrada e autenticação (App Check obrigatório);
   2. pede ao Gemini (`gemini-3.7-flash`, já em uso) uma checagem rápida: há um cão/gato na foto? espécie? há uma pessoa como assunto principal? → rejeita se não houver animal ou se for foto de pessoa, com mensagem clara ao usuário (ex.: "Não encontramos um cão ou gato nesta foto. Fotografe só o animal, sem pessoas em destaque.");
   3. gera o embedding da imagem com **Vertex AI `multimodalembedding@001`** (1408 dimensões);
   4. faz geocodificação reversa (Google Geocoding API) → estado (UF), cidade, bairro, endereço aproximado;
   5. grava o documento com o vetor;
   6. roda o match contra a classe oposta (abaixo) e grava em `matches`;
   7. retorna os matches ao cliente (relevante para o tutor ver na hora).

### Match

- `findNearest` na coleção oposta, distância **COSINE**, `limit: 20`, pré-filtro `species == X` e `state == UF` (e `status == 'active'` quando a busca é em perdidos). Requer índice vetorial composto.
- Filtro de tempo: um achado só serve se `seenAt >= lostAt - 2 dias` (margem para erro de data). Anúncios de adoção usam a data de publicação.
- Descartar candidatos abaixo de um limiar de semelhança vetorial (ponto de partida: 0,70; calibrar).
- Ordenar por `semelhança - penalidade por distância` e mandar **no máximo 5** pares ao Gemini, com as duas fotos, pedindo JSON `{ score: 0-100, reason: string curta pt-BR }` sobre "é o mesmo indivíduo?" (manchas, orelhas, cauda, coleira, porte).
- O % exibido é o `score` do Gemini. Mostrar matches com `score >= 50`; e-mail só com `score >= 70` (limiares a calibrar).

### Aviso por e-mail

Extensão oficial **Trigger Email from Firestore**: a função grava em `mail/` e a extensão envia via SMTP. O dono do projeto precisa criar uma conta num provedor SMTP (ex.: Resend, SendGrid ou Brevo). E-mails:
- **Ao tutor (novo match):** foto do achado, %, data/hora, endereço aproximado, distância, link para a página de matches. Agrupado: no máximo 1 a cada 6 h por perdido.
- **Ao resgatador/anunciante (novo match):** foto do pet procurado, %, bairro/cidade onde sumiu, link para a página com o botão "Avisar o tutor". O e-mail vem do Auth (`ownerId`), nunca exposto.
- **Ao tutor ("Avisar o tutor" clicado):** "Quem está com um animal parecido com o seu quer falar com você" + o contato escolhido pelo resgatador/anunciante (Instagram, telefone ou e-mail; anúncio de adoção usa o telefone do anúncio).
- **Renovação:** perto dos 60 dias, e-mail ao tutor com link "continuar procurando" (+60 dias).

## Dados

**`lost_pets/{id}`** — dono: tutor
`ownerId, ownerEmail, name, species ('Cachorro'|'Gato'), photoPath, embedding (vector 1408), lostAt, lostLocation {lat,lng}, state, city, neighborhood, notes, status ('active'|'found'|'closed'), lastEmailAt, createdAt`

**`found_pets/{id}`**
`kind ('sighting'|'rescue'|'adoption'), species, photoPath, embedding, seenAt, location {lat,lng}, state, city, neighborhood, approxAddress, createdAt`
- `rescue`: + `ownerId, contactType ('instagram'|'phone'|'email'), contactValue, notes` — a pessoa escolhe o tipo de contato
- `adoption`: + `listingId` (gerado por trigger em `adoption_listings`; removido quando o anúncio sai de `available`)
- `sighting`: **nenhum campo de autoria**

**`matches/{lostId_foundId}`** — `lostId, lostOwnerId, foundId, foundKind, foundOwnerId (rescue/adoption), vectorScore, score, reason, distanceKm, createdAt, notifiedTutor, notifiedFinder, finderContactedTutorAt`

**`report_limits/{uid}`** — contador privado (só a função lê/escreve) para limitar avistamentos por aparelho (ex.: 20/dia). Fica separado do avistamento para que este não carregue vínculo.

### Regras de segurança

- `lost_pets`, `found_pets`, `matches`: **escrita só pelas funções** (cliente não escreve). Leitura: tutor lê seus `lost_pets` e os `matches` com `lostOwnerId == uid`; resgatador/anunciante lê os `matches` com `foundOwnerId == uid` (sem dados de contato do tutor); "Avisar o tutor" é uma função callable; o conteúdo do achado exibido vem copiado no match ou via função. Ninguém lista `found_pets` diretamente.
- Storage: `lost/{uid}/…` e `found/{uid}/…`, só imagem, < 10 MB, escrita pelo próprio uid (o uid anônimo só existe no caminho do arquivo, que o cliente não vê nos resultados; a função pode mover para `found/public/…` ao gravar). Leitura das fotos de achados via URL assinada/baixada pela função.
- App Check (reCAPTCHA Enterprise) em todas as funções.

## Telas (página "Perdi meu animal")

```
┌───────────────────────────┐  ┌───────────────────────────┐
│  Perdi meu pet            │  │  Encontrei um pet         │
│  foto + onde/quando sumiu │  │  [ Vi na rua ] [ Está comigo ]
└───────────────────────────┘  └───────────────────────────┘
```

- **Perdi meu pet** (login): foto, nome, espécie, data/hora, onde sumiu (endereço com autocompletar ou "usar minha localização"), observações → mostra resultados na hora → fica salvo em "Meus pets procurados" com botão "Encontrei!".
- **Aviso antes da foto** (em Vi na rua e Está comigo): uma linha fixa acima do botão — "Fotografe só o animal. Fotos sem cão/gato ou com pessoas em destaque são recusadas."
- **Vi na rua** (anônimo, login anônimo do Firebase): botão grande "Fotografar" (`<input accept="image/*" capture="environment">`). Ao tocar, o app pede a localização (`navigator.geolocation`, alta precisão) em paralelo; `seenAt` = hora do envio. Sem permissão de localização → pedir endereço digitado. Uma linha opcional: "estava indo para onde / alguma observação".
- **Está comigo** (login): foto, onde encontrou, contato à escolha (Instagram, telefone ou e-mail). Mostra na hora os pets procurados parecidos, cada um com "Avisar o tutor".
- **Anúncio de adoção:** quando um anúncio parecer um pet procurado, o anunciante recebe e-mail e vê o mesmo card com "Avisar o tutor" (link para uma página "Meus matches").
- **Card de resultado (tutor):** foto, "Parece 87% com o seu", motivo, "Visto na rua · 23/11 às 14h · Rua X, Bairro Y · 1,2 km", e o contato quando `rescue`/`adoption`.
- **Abaixo dos resultados:** "Além destes, temos N outros cães avistados em SP que continuamos comparando com o seu."

## Substitui

`foundPets`, `lostReports`, o matcher por texto (`matchScore` em `matching-feature.js`, `findMatchesForLostPet` em `pets-feature.js`) e os blocos "Achei um pet"/"Possíveis matches" atuais. Dados antigos dessas coleções podem ser descartados (protótipo, sem foto guardada).

## Fica com o builder

- Estrutura do diretório `functions/`, nomes internos, testes.
- Calibração dos limiares (0,70 / 50 / 70) com um conjunto pequeno de fotos rotuladas (mesmo animal em fotos diferentes vs. animais parecidos).
- Prompt exato do Gemini para checagem e comparação.
- Autocompletar de endereço (Google Places) vs. campo simples + geocodificação.

## Decisões confirmadas pelo dono (2026-11-24)

1. Sem galeria pública de avistamentos; mostrar só a contagem dos demais avistamentos.
2. Resgatador aparece só com bairro/cidade + contato que escolher (Instagram, telefone ou e-mail).
3. Os dois lados são avisados; o contato do tutor nunca é revelado ("Avisar o tutor").
4. No máximo um e-mail a cada 6 h por pet procurado.
5. Espécies: só Cachorro e Gato.
6. Fotos sem animal ou com pessoa em destaque são recusadas, com aviso antes e mensagem de erro clara.
7. Busca ativa por 60 dias, renovável por um clique no e-mail.
8. `foundPets`, `lostReports` e o comparador por texto saem; dados antigos descartados.
