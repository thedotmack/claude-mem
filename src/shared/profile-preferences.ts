// Match the reviewable options in lab/repo/practice.py. Both the worker and
// the viewer accept fixed names only, never arbitrary profile annotations.
export const PROFILE_PREFERENCES: readonly string[] = [
  'Local implementation', 'Empirical validation', 'Visual review', 'Continuing independently',
  'Pull request follow-through', 'Review before changing', 'Concise explanations',
];
