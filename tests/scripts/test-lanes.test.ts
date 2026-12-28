import { describe, expect, it } from 'bun:test';
import {
  WINDOWS_COMMAND_LINE_CHARACTER_LIMIT,
  commandLineLength,
  extractShardArgs,
  filesForLane,
  parseShardSpec,
  runTestFilesInBatches,
  selectShardFiles,
  splitTestFilesIntoCommandLineBatches,
} from '../../scripts/test-lanes';

describe('test-lanes command-line batching', () => {
  const commandPrefix = [process.execPath, 'test', '--timeout', '20000'];

  it('includes the My Work store in the root CI test lane', () => {
    expect(filesForLane('fast')).toContain('src/ui/my-work/src/store/store.test.ts');
  });

  it('puts tests/integration and smart-file-read files in the integration lane on every platform', () => {
    const integrationDirectories = /^tests\/(?:integration|services\/smart-file-read)\//;
    const integrationLane = filesForLane('integration');
    expect(filesForLane('fast').filter(path => integrationDirectories.test(path))).toEqual([]);
    expect(integrationLane.some(path => path.startsWith('tests/integration/'))).toBe(true);
    expect(integrationLane.some(path => path.startsWith('tests/services/smart-file-read/'))).toBe(true);
  });

  it('splits the real fast lane into batches that each fit a Windows command line, in order', () => {
    const fastLaneFiles = filesForLane('fast').map(path => `./${path}`);
    // Guard the premise: one command line for the whole lane would be over the limit.
    expect(commandLineLength([...commandPrefix, ...fastLaneFiles])).toBeGreaterThan(WINDOWS_COMMAND_LINE_CHARACTER_LIMIT);

    const batches = splitTestFilesIntoCommandLineBatches(commandPrefix, fastLaneFiles);

    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(batch.length).toBeGreaterThan(0);
      expect(commandLineLength([...commandPrefix, ...batch])).toBeLessThanOrEqual(WINDOWS_COMMAND_LINE_CHARACTER_LIMIT);
    }
    expect(batches.flat()).toEqual(fastLaneFiles);
  });

  it('keeps a short lane in one batch', () => {
    expect(splitTestFilesIntoCommandLineBatches(commandPrefix, ['./tests/a.test.ts', './tests/b.test.ts']))
      .toEqual([['./tests/a.test.ts', './tests/b.test.ts']]);
  });

  it('throws when a single path cannot fit on one command line', () => {
    const tooLongPath = `./tests/${'x'.repeat(WINDOWS_COMMAND_LINE_CHARACTER_LIMIT)}.test.ts`;
    expect(() => splitTestFilesIntoCommandLineBatches(commandPrefix, [tooLongPath])).toThrow(/command line/);
  });

  it('refuses an empty lane, because `bun test` with no paths runs every test', () => {
    expect(() => splitTestFilesIntoCommandLineBatches(commandPrefix, [])).toThrow(/no test files/);
  });

  it('runs every batch and fails when any batch fails', async () => {
    const ranBatches: string[][] = [];
    const exitCode = await runTestFilesInBatches([['./a'], ['./b'], ['./c']], async batch => {
      ranBatches.push(batch);
      return batch[0] === './b' ? 1 : 0;
    });
    expect(ranBatches).toEqual([['./a'], ['./b'], ['./c']]);
    expect(exitCode).toBe(1);
  });

  it('passes when every batch passes', async () => {
    expect(await runTestFilesInBatches([['./a'], ['./b']], async () => 0)).toBe(0);
  });
});

describe('test-lanes sharding', () => {
  it('parses valid --shard=i/n and --shard i/n forms and forwards other bun args', () => {
    expect(parseShardSpec('2/4')).toEqual({ index: 2, total: 4 });
    expect(extractShardArgs(['--shard=1/4', '--timeout', '20000'])).toEqual({
      shard: { index: 1, total: 4 },
      bunArgs: ['--timeout', '20000'],
    });
    expect(extractShardArgs(['--coverage', '--shard', '3/4'])).toEqual({
      shard: { index: 3, total: 4 },
      bunArgs: ['--coverage'],
    });
    expect(extractShardArgs(['--timeout', '20000'])).toEqual({
      shard: null,
      bunArgs: ['--timeout', '20000'],
    });
  });

  it('rejects out-of-range, malformed, or duplicate --shard values', () => {
    expect(() => parseShardSpec('0/4')).toThrow(/invalid --shard/);
    expect(() => parseShardSpec('5/4')).toThrow(/exceeds total/);
    expect(() => parseShardSpec('1/0')).toThrow(/invalid --shard/);
    expect(() => parseShardSpec('abc')).toThrow(/invalid --shard/);
    expect(() => extractShardArgs(['--shard'])).toThrow(/requires a value/);
    expect(() => extractShardArgs(['--shard=1/2', '--shard=2/2'])).toThrow(/duplicate/);
  });

  it('partitions every real fast and integration lane file across 2, 3, and 4 shards with zero overlap or drops', () => {
    for (const lane of ['fast', 'integration'] as const) {
      const allFiles = filesForLane(lane);
      for (const total of [2, 3, 4]) {
        const shards = Array.from({ length: total }, (_, idx) => selectShardFiles(allFiles, { index: idx + 1, total }));
        const combined = shards.flat();

        expect(combined.length).toBe(allFiles.length);
        expect(new Set(combined).size).toBe(allFiles.length);
        expect([...combined].sort()).toEqual(allFiles);
        for (const shard of shards) {
          expect(shard.length).toBeGreaterThan(0);
        }
      }
    }
  });
});
