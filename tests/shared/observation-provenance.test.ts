import { expect, it } from 'bun:test';
import {
  observationLabel, observationModelLabel, observationProvenanceDetails, projectObservationProvenance, withObservationProvenance,
} from '../../src/shared/observation-provenance.js';

it('distinguishes legacy manual routing from evidence of a source', () => {
  const manual = { memory_session_id: 'manual-Skydive-claude', platform_source: 'claude' };
  expect(projectObservationProvenance(manual)).toEqual({});
  expect(projectObservationProvenance({ ...manual, metadata: '{"platformSource":"Claude"}' }))
    .toEqual({ provenance: { platformSource: 'claude' } });
  expect(projectObservationProvenance({ metadata: '{"platformSource":" Skydive "}' }))
    .toEqual({ provenance: { platformSource: 'skydive' } });
  expect(projectObservationProvenance({ platform_source: 'cursor', metadata: '{"platformSource":"codex"}' }))
    .toEqual({ provenance: { platformSource: 'cursor' } });
});

it('preserves unrelated metadata, only exposing validated provenance from stored facts', () => {
  const raw = JSON.stringify({ source: 'memory-file', private: 'hidden', is_error: true, media: [1] });
  const metadata = withObservationProvenance(raw, { producer: 'Skydive', transport: 'Shortcuts', observedModel: 'configured-observer' });
  expect(JSON.parse(metadata!)).toEqual({ ...JSON.parse(raw), cmem_provenance_v1: { producer: 'Skydive', transport: 'Shortcuts' } });
  expect(projectObservationProvenance({ metadata, generated_by_model: 'codex-default', agent_type: ['invalid'] }))
    .toEqual({ provenance: { producer: 'Skydive', transport: 'Shortcuts' } });
  for (const malformed of ['{', 'null', '[]']) {
    expect(withObservationProvenance(malformed, { provider: 'writer' })).toBe(malformed);
    expect(projectObservationProvenance({ metadata: malformed })).toEqual({});
  }
  for (const label of [' unknown ', 'N/A', '\u202efake', 'line\nbreak', '[REDACTED]', 123]) {
    expect(observationLabel(label)).toBeUndefined();
  }
});

it('keeps full model identities in storage and bounds display labels', () => {
  const model = 'local/' + 'model-name-'.repeat(20);
  expect(observationModelLabel(model)).toBe(model);
  expect(projectObservationProvenance({ generated_by_model: model })).toEqual({});
  expect(observationProvenanceDetails({ model, observedModel: model })).toEqual([]);
  for (const value of ['<synthetic>', 'codex-default', 'configured-observer', ' unknown ', '[REDACTED]', 'a\nb', 'a\u202eb']) {
    expect(observationModelLabel(value)).toBeUndefined();
  }
});

it('only reads explicit flat labels on older manual rows', () => {
  const metadata = JSON.stringify({
    platformSource: 'skydive', model: 'original', provider: 'custom', producer: 'legacy', transport: 'internal', observedModel: 'host',
    agentType: 'type', agentId: 'id',
  });
  const manual = { memory_session_id: 'manual-project-skydive', metadata };
  expect(projectObservationProvenance(manual)).toEqual({
    provenance: { platformSource: 'skydive', model: 'original', producer: 'legacy', transport: 'internal' },
  });
  expect(projectObservationProvenance({ metadata })).toEqual({ provenance: { platformSource: 'skydive' } });
  expect(projectObservationProvenance({ memory_session_id: 'session', metadata, generated_by_model: 'requested-alias' }))
    .toEqual({ provenance: { platformSource: 'skydive' } });
});

it('requires a valid producer in a nested object before displaying an automatic writing model', () => {
  const project = (fields: unknown) => projectObservationProvenance({
    memory_session_id: 'session', generated_by_model: 'model-name',
    metadata: JSON.stringify({ cmem_provenance_v1: fields }),
  }).provenance;
  for (const fields of [
    null, [], {}, { unrelated: true }, '{"producer":"observer"}', { producer: 'unknown' },
    { producer: '[REDACTED]' }, { producer: ['observer'] }, { producer: 'x'.repeat(201) },
  ]) expect(project(fields)).toBeUndefined();
  expect(project({ provider: 'example' })).toEqual({ provider: 'example' });
  expect(project({ producer: 'observer' })).toEqual({ producer: 'observer', model: 'model-name' });
});

it('never revives a conflicting flat value over a stored or suppressed label', () => {
  const manual = { memory_session_id: 'manual-project-skydive' };
  const flat = { producer: 'older', transport: 'legacy', model: 'older-model' };
  expect(projectObservationProvenance({ ...manual, generated_by_model: 'writer', metadata: { model: 'old' } }))
    .toEqual({ provenance: { model: 'writer' } });
  expect(projectObservationProvenance({
    ...manual, generated_by_model: 'writer', metadata: { ...flat, cmem_provenance_v1: { producer: 'current' } },
  })).toEqual({ provenance: { producer: 'current', model: 'writer' } });
  for (const marker of [null, '{', {}, { producer: '[REDACTED]' }]) {
    expect(projectObservationProvenance({ ...manual, metadata: { ...flat, cmem_provenance_v1: marker } })).toEqual({});
  }
  for (const value of [[], {}, 'unknown', 'x'.repeat(201), '<redacted type="key"/>', 'two\nlines']) {
    expect(projectObservationProvenance({ ...manual, metadata: { model: value, transport: value, producer: value } })).toEqual({});
    expect(projectObservationProvenance({ ...manual, generated_by_model: value, metadata: { model: 'old' } })).toEqual({});
  }
});

it('does not infer an author, provider or model from the delivery tool', () => {
  const metadata = withObservationProvenance(null, { transport: 'Shortcuts' });
  const { provenance } = projectObservationProvenance({ metadata });
  expect(provenance).toEqual({ transport: 'Shortcuts' });
  expect(observationProvenanceDetails(provenance)).toEqual([['Transport', 'Shortcuts']]);
});
