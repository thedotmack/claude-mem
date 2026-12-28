import { afterEach, expect, spyOn, test } from 'bun:test';
import { openEvalContext, type EvalContext } from '../../scripts/eval/lib/arm.js';
import { prepareProduct } from '../../scripts/eval/lib/product.js';
import { EmbeddingService } from '../../src/services/vector/EmbeddingService.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';

function fixture() {
  return openEvalContext({
    docs: [{ key: 'first', project: 'demo', title: 'Queue tuning', narrative: 'Limit retries', createdAt: Date.now() }],
    queries: [{ key: 'query', project: 'demo', text: 'backoff', relevant: ['first'], group: 'demo' }],
  }, '');
}

let context: EvalContext;
afterEach(() => context.store.close());

test('the product evaluator waits for the real index and ranks a vector-only match', async () => {
  context = fixture();
  const vector = Float32Array.of(1, 0);
  const embed = spyOn(EmbeddingService.prototype, 'embedDocumentBatch').mockResolvedValue([{ vectors: [vector] }]);
  const query = spyOn(EmbeddingService.prototype, 'embedQuery').mockResolvedValue(vector);
  const read = SearchManager.prototype.getMeaningSearchStatus;
  let polls = 0;
  const status = spyOn(SearchManager.prototype, 'getMeaningSearchStatus').mockImplementation(function (this: SearchManager) {
    if (++polls > 6) throw new Error('The evaluator did not observe the completed index');
    return read.call(this);
  });
  try {
    const product = await prepareProduct(context);
    try {
      expect(await product.rank(context.queries[0])).toEqual([context.idByKey.get('first')!]);
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      await product.close();
    }
  } finally {
    status.mockRestore();
    embed.mockRestore();
    query.mockRestore();
  }
});

test('the product evaluator reports an unavailable index immediately', async () => {
  context = fixture();
  const embed = spyOn(EmbeddingService.prototype, 'embedDocumentBatch').mockResolvedValue([{ vectors: [Float32Array.of(1, 0)] }]);
  const status = spyOn(SearchManager.prototype, 'getMeaningSearchStatus')
    .mockResolvedValueOnce({ state: 'unavailable', indexed: 0, total: 1, model: 'fixture', reason: 'fixture index failure' })
    .mockImplementation(() => { throw new Error('unexpected second poll'); });
  try {
    await expect(prepareProduct(context)).rejects.toThrow('fixture index failure');
    expect(status).toHaveBeenCalledTimes(1);
  } finally {
    status.mockRestore();
    embed.mockRestore();
  }
});
