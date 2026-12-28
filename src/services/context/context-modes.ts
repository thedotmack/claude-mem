import { contextStrings } from '../../shared/context-language.js';
import { ModeManager } from '../domain/ModeManager.js';
import type { ModeConfig } from '../domain/types.js';
import { GSTACK_MODE_ID, isGstackModeId } from '../../shared/gstack-detection.js';

/**
 * `base` with the types and concepts of `extra` it lacks, under base's own id.
 * Each list's guidance comes along, so the mode still validates as one whole.
 * Applying it twice changes nothing.
 */
export function withTypesOf(base: ModeConfig, extra: ModeConfig): ModeConfig {
  const add = <T extends { id: string }>(own: T[], more: T[]) =>
    [...own, ...more.filter(item => !own.some(mine => mine.id === item.id))];
  const join = (own: string, more: string) => (more && !own.includes(more) ? `${own}\n\n${more}` : own);
  return {
    ...base,
    observation_types: add(base.observation_types, extra.observation_types),
    observation_concepts: add(base.observation_concepts, extra.observation_concepts),
    prompts: {
      ...base.prompts,
      type_guidance: join(base.prompts.type_guidance, extra.prompts.type_guidance),
      concept_guidance: join(base.prompts.concept_guidance, extra.prompts.concept_guidance),
    },
  };
}

const widened = new WeakMap<ModeConfig, ModeConfig>();

/**
 * The global mode as startup memory reads it: with the GStack types added,
 * unless it already records them. Ingest switches any session without a
 * project mode to GStack when it runs a GStack command (the same test), so
 * those notes can turn up under any global mode.
 */
export function withGstackTypes(global: ModeConfig): ModeConfig {
  if (isGstackModeId(global.id)) return global;
  const known = widened.get(global);
  if (known) return known;
  const gstack = ModeManager.getInstance().resolveMode(GSTACK_MODE_ID);
  // A GStack mode that didn't build resolves to the global mode: nothing to add.
  const mode = gstack.id === GSTACK_MODE_ID ? withTypesOf(global, gstack) : global;
  widened.set(global, mode);
  return mode;
}

export function activeContextStrings() {
  return contextStrings(ModeManager.getInstance().getActiveMode().language);
}
