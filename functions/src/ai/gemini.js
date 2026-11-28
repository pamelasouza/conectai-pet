import { GoogleGenAI } from '@google/genai';
import { GEMINI_MODEL } from '../config.js';

const SPECIES_BY_ANSWER = { cachorro: 'Cachorro', cao: 'Cachorro', 'cão': 'Cachorro', gato: 'Gato' };

const CHECK_PROMPT = `Analise a foto e responda somente JSON:
{"hasAnimal": boolean, "species": "cachorro"|"gato"|"outro", "personIsSubject": boolean}
hasAnimal: há um cão ou gato visível o suficiente para ser reconhecido.
personIsSubject: uma pessoa (rosto ou corpo) é o assunto principal da foto, mais destacada que o animal.`;

const COMPARE_PROMPT = `A primeira foto é de um pet perdido. A segunda é de um animal encontrado.
Decida se são o MESMO indivíduo, não apenas a mesma raça ou cor. Compare manchas e padrões da pelagem,
formato e posição das orelhas, cauda, focinho, olhos, coleira e porte. Ignore fundo, luz e ângulo.
Responda somente JSON: {"score": inteiro de 0 a 100 (chance de ser o mesmo animal), "reason": motivo curto em português, até 80 caracteres}`;

let client;
const genai = () => {
  client ??= new GoogleGenAI({ vertexai: true, project: process.env.GCLOUD_PROJECT, location: 'global' });
  return client;
};

const imagePart = (buffer) => ({ inlineData: { data: buffer.toString('base64'), mimeType: 'image/jpeg' } });

async function ask(parts) {
  const response = await genai().models.generateContent({
    model: GEMINI_MODEL,
    contents: [{ role: 'user', parts }],
    config: { responseMimeType: 'application/json', temperature: 0.1 },
  });
  return response.text ?? '';
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function parseCheckPhoto(text) {
  const answer = parseJson(text);
  const species = SPECIES_BY_ANSWER[String(answer?.species ?? '').toLowerCase()] ?? null;
  const ok = answer?.hasAnimal === true && answer?.personIsSubject === false && species !== null;
  return { ok, species };
}

export function parseCompare(text) {
  const answer = parseJson(text);
  const score = Math.round(Math.min(100, Math.max(0, Number(answer?.score) || 0)));
  return { score, reason: String(answer?.reason ?? '').slice(0, 80) };
}

export async function checkPhoto(buffer) {
  return parseCheckPhoto(await ask([{ text: CHECK_PROMPT }, imagePart(buffer)]));
}

export async function compareAnimals(lostBuffer, foundBuffer) {
  return parseCompare(await ask([{ text: COMPARE_PROMPT }, imagePart(lostBuffer), imagePart(foundBuffer)]));
}
