import type { ObservationType } from '../services/domain/types.js';

/**
 * The kinds of observation the conversation observer (TITANS) records: what
 * was said, not what was done. One definition; its prompt, its parse filter,
 * context injection and type icons all derive from this list.
 *
 * Kept out of the modes' own observation_types on purpose: those lists frame
 * the main observer's choices, and adding these there would change what the
 * main observer records for every turn.
 */
export const CONVERSATION_OBSERVATION_TYPES = [
  { id: 'insight', label: 'Insight', description: 'Surprise, delight or an unexpected discovery in the conversation', emoji: '💡', work_emoji: '🧠' },
  { id: 'commitment', label: 'Commitment', description: 'A promise about future behavior ("I\'ll remember this", "won\'t do that again")', emoji: '🤝', work_emoji: '🧠' },
  { id: 'approval', label: 'Approval', description: 'A speaker explicitly grants permission in this exchange', emoji: '✓', work_emoji: '⚖' },
  { id: 'correction', label: 'Correction', description: 'The user corrected the assistant and the assistant acknowledged it', emoji: '📐', work_emoji: '🧠' },
  { id: 'frustration', label: 'Frustration', description: 'User pain, dissatisfaction or a repeated request', emoji: '😤', work_emoji: '🧠' },
  { id: 'pattern_recognition', label: 'Pattern', description: 'Connecting this moment to an earlier one ("this is like...")', emoji: '🔗', work_emoji: '🧠' },
  { id: 'emotional_signal', label: 'Emotional signal', description: 'Strong sentiment in the flow of the conversation', emoji: '💬', work_emoji: '🧠' },
  { id: 'overconfidence', label: 'Overconfidence', description: 'A claim this exchange itself shows to be unsupported', emoji: '⚠️', work_emoji: '🧠' },
] as const satisfies readonly ObservationType[];

export type ConversationObservationTypeId = typeof CONVERSATION_OBSERVATION_TYPES[number]['id'];

export const CONVERSATION_OBSERVATION_TYPE_IDS: readonly ConversationObservationTypeId[] =
  CONVERSATION_OBSERVATION_TYPES.map(type => type.id);

export function isConversationObservationType(type: string): type is ConversationObservationTypeId {
  return (CONVERSATION_OBSERVATION_TYPE_IDS as readonly string[]).includes(type);
}

export function conversationObservationType(typeId: string): ObservationType | undefined {
  return CONVERSATION_OBSERVATION_TYPES.find(type => type.id === typeId);
}
