import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from './platform-source.js';

/** Storage and display distinguish the writer's model from the one it watched. */
export interface ObservationProvenance {
  platformSource?: string;
  provider?: string;
  /** Who authored the content. */
  producer?: string;
  /** How the note reached the worker, independent of its author. */
  transport?: string;
  model?: string;
  observedModel?: string;
  agentType?: string;
  agentId?: string;
}

/** Discard placeholders, control characters and redaction markers before storage or display. */
function cleanLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const label = value.trim();
  if (!label || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(label)) return;
  if (/^(?:unknown|undefined|null|none|n\/a|unspecified|unavailable|-)$/i.test(label)) return;
  if (/(?:<|&lt;)redacted\b|\[redacted\b|\{\{[A-Z_]+_[A-Z2-7]{8}\}\}/i.test(label)) return;
  return label;
}

function displayLabel(label: string | undefined): string | undefined {
  return label && label.length <= 200 ? label : undefined;
}

export function observationLabel(value: unknown): string | undefined {
  return displayLabel(cleanLabel(value));
}

/** Keep a real model identifier intact in storage. Only the display label has a length limit. */
export function observationModelLabel(value: unknown): string | undefined {
  const model = cleanLabel(value);
  return model === '<synthetic>' || model === 'codex-default' || model === 'configured-observer' ? undefined : model;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

// SQLite serializes the outer metadata only. A nested string is never a provenance record.
function metadataRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return; }
  }
  return record(value);
}

type MetadataFields = Pick<ObservationProvenance, 'platformSource' | 'provider' | 'producer' | 'transport' | 'observedModel'>;

/** Keep platformSource in its established slot for manual notes and replica session creation. */
export function withObservationProvenance(
  metadata: string | null | undefined, info: MetadataFields,
): string | null {
  const platform = observationLabel(info.platformSource);
  const fields: MetadataFields = {};
  for (const key of ['provider', 'producer', 'transport', 'observedModel'] as const) {
    const value = key === 'observedModel' ? observationModelLabel(info[key]) : observationLabel(info[key]);
    if (value) fields[key] = value;
  }
  const hasFields = Object.keys(fields).length > 0;
  if (!platform && !hasFields) return metadata ?? null;
  const existing = metadata == null ? {} : metadataRecord(metadata);
  if (!existing) return metadata ?? null;
  if (platform) existing.platformSource = normalizePlatformSource(platform);
  if (hasFields) existing.cmem_provenance_v1 = { ...record(existing.cmem_provenance_v1), ...fields };
  return JSON.stringify(existing);
}

/** Whitelist provenance only. Neither a project name nor a routing default identifies a writer. */
export function projectObservationProvenance(row: object): { provenance?: ObservationProvenance } {
  const input = row as Record<string, unknown>;
  const metadata = metadataRecord(input.metadata);
  const fields = record(metadata?.cmem_provenance_v1);
  const explicit = observationLabel(metadata?.platformSource);
  const session = observationLabel(input.platform_source);
  const manual = typeof input.memory_session_id === 'string' && input.memory_session_id.startsWith('manual-');
  // Older manual saves stored only the caller's flat metadata. A versioned
  // record is authoritative, even if a field was redacted or explicitly omitted.
  const legacy = manual && metadata && !Object.hasOwn(metadata, 'cmem_provenance_v1') ? metadata : undefined;
  // Older automatic rows may contain the requested model in this column.
  // Current automatic writers always record their producer in the versioned object.
  const model = manual || observationLabel(fields?.producer) ? input.generated_by_model ?? legacy?.model : undefined;
  const source = manual && session === DEFAULT_PLATFORM_SOURCE ? explicit : session ?? explicit;
  const provenance: ObservationProvenance = {};
  if (source) provenance.platformSource = normalizePlatformSource(source);
  for (const [key, raw] of Object.entries({
    model,
    agentType: input.agent_type,
    agentId: input.agent_id,
    provider: fields?.provider,
    producer: fields?.producer ?? legacy?.producer,
    transport: fields?.transport ?? legacy?.transport,
    observedModel: fields?.observedModel,
  })) {
    const label = key === 'model' || key === 'observedModel' ? displayLabel(observationModelLabel(raw)) : observationLabel(raw);
    if (label) provenance[key as keyof ObservationProvenance] = label;
  }
  return Object.keys(provenance).length ? { provenance } : {};
}

/** Source is already on the record. Show the remaining known facts in the same order in the viewer and MCP. */
export function observationProvenanceDetails(provenance: unknown): Array<[string, string]> {
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return [];
  const fields = provenance as ObservationProvenance;
  const details: Array<[string, string]> = [];
  for (const [label, value] of [
    ['Producer', observationLabel(fields.producer)], ['Transport', observationLabel(fields.transport)],
    ['Provider', observationLabel(fields.provider)],
    ['Model', displayLabel(observationModelLabel(fields.model))],
    ['Observed model', displayLabel(observationModelLabel(fields.observedModel))],
    ['Agent type', observationLabel(fields.agentType)], ['Agent ID', observationLabel(fields.agentId)],
  ] as const) {
    if (value) details.push([label, value]);
  }
  return details;
}
