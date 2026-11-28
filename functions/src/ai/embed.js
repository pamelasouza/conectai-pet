import { GoogleAuth } from 'google-auth-library';
import { EMBED_DIM, VERTEX_LOCATION } from '../config.js';

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });

export async function embedImage(buffer) {
  const project = process.env.GCLOUD_PROJECT;
  const url = `https://${VERTEX_LOCATION}-aiplatform.googleapis.com/v1/projects/${project}/locations/${VERTEX_LOCATION}`
    + '/publishers/google/models/multimodalembedding@001:predict';
  const client = await auth.getClient();
  const { data } = await client.request({
    url,
    method: 'POST',
    data: {
      instances: [{ image: { bytesBase64Encoded: buffer.toString('base64') } }],
      parameters: { dimension: EMBED_DIM },
    },
  });
  const embedding = data?.predictions?.[0]?.imageEmbedding;
  if (!Array.isArray(embedding) || embedding.length !== EMBED_DIM) {
    throw new Error(`Embedding inesperado (${embedding?.length ?? 'vazio'})`);
  }
  return embedding;
}
