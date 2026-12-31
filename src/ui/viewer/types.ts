import type { ObservationProvenance } from '../../shared/observation-provenance.js';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';

export interface Observation {
  provenance?: ObservationProvenance;
  id: number;
  memory_session_id: string;
  content_session_id: string;
  project: string;
  merged_into_project?: string | null;
  platform_source: string;
  type: string;
  title: string | null;
  subtitle: string | null;
  narrative: string | null;
  text: string | null;
  facts: string | null;
  concepts: string | null;
  files_read: string | null;
  files_modified: string | null;
  prompt_number: number | null;
  created_at: string;
  created_at_epoch: number;
  /** Validated `metadata.cmem_media_v1` refs; absent for image-free rows. Readiness is not in here. */
  media?: ObservationMedia;
  /** Privacy-safe tool-error qualification projected from `observations.metadata`. */
  hasToolError?: boolean;
  validationIssueCount?: number;
  /** The branch the work was learned on, when the session ran in a git checkout on a branch. */
  branch?: string | null;
}

/** Copy of MediaAttachmentRef (src/shared/media-contract.ts): IDs and labels only. */
export interface ObservationMediaRef {
  id: string;
  label: string;
  inspection: 'inspected' | 'uninspected';
}

export interface ObservationMedia {
  version: 1;
  attachments: ObservationMediaRef[];
  /** More refs remain on the source event because the row reached its bound. */
  overflow?: boolean;
}

export interface MediaVariantDescriptor {
  sha256: string;
  width: number;
  height: number;
  byteLength: number;
  mimeType: 'image/webp';
}

/** GET /api/media/:id: safe metadata only (MediaRoutes.safeMetadata). */
export interface MediaMetadataResponse {
  id: string;
  state: 'converting' | 'ready' | 'failed' | 'unresolved_replica';
  recipe: 'screenshot-v1' | 'photo-v1';
  encoderVersion: string | null;
  viewer: MediaVariantDescriptor | null;
  llm: MediaVariantDescriptor | null;
  failureCode: string | null;
  capturedAt: number;
}

/** GET /api/media/:id/details: owner-only, fetched only on explicit request. */
export interface MediaOwnerDetailsResponse {
  id: string;
  platform: string | null;
  sourceShape: string | null;
  sourceLocatorPath: string | null;
  sourceAvailability: 'converted_only' | 'file_present' | 'file_missing';
}

export interface Summary {
  id: number;
  session_id: string;
  project: string;
  merged_into_project?: string | null;
  platform_source: string;
  request?: string;
  investigated?: string;
  learned?: string;
  completed?: string;
  next_steps?: string;
  notes?: string | null;
  created_at_epoch: number;
  /** The branch the work was learned on, when the session ran in a git checkout on a branch. */
  branch?: string | null;
}

export interface UserPrompt {
  id: number;
  content_session_id: string;
  project: string;
  platform_source: string;
  prompt_number: number;
  prompt_text: string;
  created_at_epoch: number;
}

export interface SessionCatalogEntry {
  content_session_id: string;
  project: string;
  /** Filter project when the worker included this session through a whole-project merge. */
  merged_into_project?: string;
  platform_source: string;
  custom_title: string | null;
  /**
   * What the session was about: the request of its newest summary (GET /api/sessions, 16.0+). `null` when the
   * session has no summary yet. Missing (undefined) from an older worker, so the row keeps its 15.x title (G19).
   */
  summary_title?: string | null;
  /**
   * How the session opened: its first prompt, trimmed and cut to 120 characters (GET /api/sessions from the worker and
   * the server runtime; sessionFirstPrompt in src/shared/session-first-prompt.ts). `null` when there is none or it was
   * an image-only send. Missing from a worker older than the Phase 11 design pass (17.0.2 and before). The name of a
   * session with no custom title and no summary.
   */
  first_prompt?: string | null;
  started_at_epoch: number;
  item_count: number;
}

export type FeedItem =
  | (Observation & { itemType: 'observation' })
  | (Summary & { itemType: 'summary' })
  | (UserPrompt & { itemType: 'prompt' });

export type FeedItemType = 'observation' | 'summary' | 'prompt';

export interface StreamEvent {
  type: 'initial_load' | 'new_observation' | 'new_summary' | 'new_prompt' | 'processing_status' | 'item_deleted' | 'session_deleted' | 'sync_status' | 'data_changed';
  /** Missing fields mean every memory kind/project may have changed. */
  kinds?: string[];
  capabilities?: typeof import('../memory-search-contract').MEMORY_SEARCH_CAPABILITY;
  sync?: import('./utils/sync-presentation').SyncStatusForDisplay;
  observations?: Observation[];
  summaries?: Summary[];
  prompts?: UserPrompt[];
  projects?: string[];
  observation?: Observation;
  summary?: Summary;
  prompt?: UserPrompt;
  isProcessing?: boolean;
  itemType?: FeedItemType;
  id?: number;
  /** session_deleted */
  platformSource?: string;
  contentSessionId?: string;
}

export interface ProjectCatalog {
  projects: string[];
  sources: string[];
  projectsBySource: Record<string, string[]>;
}

export type Settings = Partial<Record<keyof SettingsDefaults, string>>;
