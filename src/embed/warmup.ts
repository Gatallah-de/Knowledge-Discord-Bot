// Load the embedding model once and embed a sentence. The Docker build runs this to bake the
// model into the image; CI runs it again without network to prove the image works offline.
import { EMBED_DIM, embedOne, getEmbedder } from "./embedder.js";

const v = await embedOne("warm-up sentence for the embedding model");
if (v.length !== EMBED_DIM) throw new Error(`expected ${EMBED_DIM} dimensions, got ${v.length}`);
console.log(`embedding model ready: ${getEmbedder().name}, ${v.length} dimensions`);
