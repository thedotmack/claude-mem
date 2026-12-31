import type { ObservationAttribution } from '../../types/database.js';
import type { BranchScope } from '../git/branch-visibility.js';

export interface ObservationRow extends ObservationAttribution {
  /** Branch-scoped memory: the branch it was learned on, when stamped. */
  branch?: string | null;
  id: number;
  memory_session_id: string;
  project: string;
  text: string | null;
  type: 'decision' | 'bugfix' | 'feature' | 'refactor' | 'discovery' | 'change';
  title: string | null;
  subtitle: string | null;
  facts: string | null; 
  narrative: string | null;
  concepts: string | null; 
  files_read: string | null; 
  files_modified: string | null; 
  prompt_number: number | null;
  discovery_tokens: number; 
  created_at: string;
  created_at_epoch: number;
}

export interface SessionSummaryRow {
  /** Branch-scoped memory: the branch it was learned on, when stamped. */
  branch?: string | null;
  id: number;
  memory_session_id: string;
  project: string;
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  files_read: string | null; 
  files_edited: string | null; 
  notes: string | null;
  prompt_number: number | null;
  discovery_tokens: number; 
  created_at: string;
  created_at_epoch: number;
}

export interface UserPromptRow {
  id: number;
  session_db_id?: number | null;
  content_session_id: string;
  prompt_number: number;
  prompt_text: string;
  created_at: string;
  created_at_epoch: number;
}

export interface DateRange {
  start?: string | number; 
  end?: string | number;   
}

export interface SearchFilters {
  /** Automatic context uses current observations. Explicit recall includes history. */
  excludeSuperseded?: boolean;
  recordId?: number;
  viewerSearch?: boolean;
  project?: string;
  /** Every key a checkout reads; when set, it scopes the search instead of `project` (gate P2-5). */
  projects?: string[];
  platformSource?: string;
  type?: ObservationRow['type'] | ObservationRow['type'][];
  concepts?: string | string[];
  files?: string | string[];
  dateRange?: DateRange;
  hasToolError?: boolean;
  /** Leave out observations and summaries made on another branch's unmerged commits. */
  branchScope?: BranchScope | null;
}

export interface SearchOptions extends SearchFilters {
  limit?: number;
  offset?: number;
  orderBy?: 'relevance' | 'date_desc' | 'date_asc';
  isFolder?: boolean;
}

export interface ObservationSearchResult extends ObservationRow {
  rank?: number; 
  score?: number; 
  hasToolError?: boolean;
  validationIssueCount?: number;
}

export interface SessionSummarySearchResult extends SessionSummaryRow {
  rank?: number; 
  score?: number; 
}

export interface UserPromptSearchResult extends UserPromptRow {
  rank?: number; 
  score?: number; 
}
