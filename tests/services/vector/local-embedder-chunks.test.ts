import { describe, expect, it } from 'bun:test';
import { LocalEmbedder } from '../../../src/services/vector/LocalEmbedder.js';
import { EMBEDDING_MODELS } from '../../../src/services/vector/models.js';

/** Records what each forward pass would receive, without the model. */
class RecordingEmbedder extends LocalEmbedder {
  passes: string[][] = [];
  protected override async encode(texts: string[]): Promise<Float32Array[]> {
    this.passes.push(texts);
    return texts.map(() => new Float32Array(this.dims));
  }
}

describe('LocalEmbedder forward passes', () => {
  it('embeds four texts per pass, in order', async () => {
    const embedder = new RecordingEmbedder();
    const texts = Array.from({ length: 10 }, (_, i) => `text ${i}`);
    expect(await embedder.embed(texts)).toHaveLength(10);
    expect(embedder.passes.map(pass => pass.length)).toEqual([4, 4, 2]);
    expect(embedder.passes.flat()).toEqual(texts);
  });

  it('hands the tokenizer at most 32 KB of a text', async () => {
    const embedder = new RecordingEmbedder();
    await embedder.embed(['x'.repeat(1024 * 1024), 'short']);
    expect(embedder.passes[0].map(text => text.length)).toEqual([32 * 1024, 5]);
  });
});

describe('LocalEmbedder document chunks', () => {
  function fakeEmbedder() {
    const tokens = Array.from({ length: 3000 }, (_, id) => `token${id}`);
    const ids = new Map(tokens.map((token, id) => [token, id + 1]));
    ids.set('passage:', 3001);
    const tokenizer = {
      encode: (text: string, options?: { add_special_tokens?: boolean }) => {
        const encoded = text.trim().split(/\s+/).filter(Boolean).map(token => ids.get(token)!);
        return options?.add_special_tokens === false ? encoded : [0, ...encoded, 3002];
      },
      decode: (encoded: number[]) => encoded.map(id => tokens[id - 1]).join(' '),
    };
    const loadTransformers = async () => ({
      AutoTokenizer: { from_pretrained: async () => tokenizer },
      AutoModel: { from_pretrained: async () => ({}) },
    });
    class RecordingEmbedder extends LocalEmbedder {
      inputs: string[] = [];
      protected override async encode(texts: string[]): Promise<Float32Array[]> {
        this.inputs.push(...texts);
        return texts.map(() => new Float32Array(this.dims));
      }
    }
    const embedder = new RecordingEmbedder(
      EMBEDDING_MODELS['multilingual-e5-small'], undefined, { loadTransformers },
    );
    return { embedder, tokens, tokenizer };
  }

  it('splits 3,000 tokens into four inputs with room for prefixes and special tokens', async () => {
    const { embedder, tokens, tokenizer } = fakeEmbedder();
    expect(await embedder.embedDocument(tokens.join(' '))).toHaveLength(4);
    expect(embedder.inputs.map(text => tokenizer.encode(text).length)).toEqual([512, 512, 512, 512]);
    expect(embedder.inputs[1].startsWith('passage: token509 ')).toBe(true);
  });

  it('uses one chunk for a ten-token document and none for blank text', async () => {
    const { embedder, tokens } = fakeEmbedder();
    expect(await embedder.embedDocument(' \n ')).toEqual([]);
    expect(await embedder.embedDocument(tokens.slice(0, 10).join(' '))).toHaveLength(1);
    expect(embedder.inputs).toEqual([`passage: ${tokens.slice(0, 10).join(' ')}`]);
  });
});
